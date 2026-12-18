import 'server-only'
import { serverEnv } from '@/lib/env'
import { shopifyConfig } from '@/lib/shopify/config'
import { supabaseServer } from '@/lib/supabase/server'
import { pickupWords } from './owner-stop'
import { sendTelegram, telegramHtml, type ChannelOutcome, type Post } from './telegram'
import { ALERT_CHANNELS, type AlertChannel, type AlertInput, type AlertKind } from './types'

/**
 * Order-flow alerts (D198, package H). `raiseAlert` stores the alert under its kind and key (a repeat does nothing) and sends it
 * at once; `/api/cron/alerts` sends again what did not go, after 1, 2 and 5 minutes, then it is failed and shown;
 * `openAlerts` and `resolveAlert` serve Dispatch's red lists. A channel that is not set up is off and says so: the
 * alert is still stored and shown, and nothing fails because a channel is missing.
 *
 * owner → the owner's Telegram bot (`telegram.ts`). team, wallet → the WhatsApp bot's `loupe-alert` door, which keeps
 * the numbers and sends the approved template: Loupe never calls WhatsApp itself and sends the door one line.
 * Alert text carries order numbers, tracking numbers and couriers only. Callers never put a customer's name or address
 * in it; anything shaped like a phone number or an email is removed here before the row is stored.
 */
export const RESEND_MINUTES = [1, 2, 5] as const
const MAX_TRIES = 1 + RESEND_MINUTES.length
/** Waits for an answer: the door takes up to 20 s when WhatsApp is slow (lead, 2026-12-07); Telegram is quick. */
export const DOOR_WAIT_MS = 20_000
export { TELEGRAM_WAIT_MS } from './telegram'
/** Alerts one cron run tries, one after another. */
export const RESEND_LIMIT = 10
/** How long a claimed attempt is the claimer's, from its own claim. One attempt takes at most one 20 s wait (both
 * channels at once) plus the database; 5 minutes is longer even than a whole run at full waits one after another
 * (10 × (8 + 20) s = 280 s), so a slow door or a slow database never lets a second run take the same alert, and a
 * sender that died is taken over at the run after. The first try's lease is the 1-minute resend time, far above 20 s. */
export const LEASE_MS = 5 * 60_000

export interface ChannelState extends ChannelOutcome { at: string }
export type ChannelStates = Partial<Record<AlertChannel, ChannelState>>
export interface AlertRow {
  id: string; kind: AlertKind; key: string; headline: string; lines: string[]; orders: number[]; channels: AlertChannel[]
  sent: ChannelStates; tries: number; next_try_at: string | null; created_at: string; sent_at: string | null
  resolved_at: string | null; resolved_by: string | null; resolution: 'resolved' | 'not_resolved' | null; note: string | null
}
export type NewAlert = Pick<AlertRow, 'kind' | 'key' | 'headline' | 'lines' | 'orders' | 'channels' | 'tries' | 'next_try_at'>
type Settled = Pick<AlertRow, 'sent' | 'next_try_at' | 'sent_at'>
export interface AlertStore {
  /** The new row, or null when this kind already has this key. */
  insert(alert: NewAlert): Promise<AlertRow | null>
  /** Takes the next attempt: tries moves from `tries` to `tries + 1` only if nobody else moved it. */
  claim(id: string, tries: number, now: string, leaseUntil: string): Promise<boolean>
  save(id: string, tries: number, settled: Settled, ownerHeadline?: string): Promise<void>
  due(now: string, limit: number): Promise<AlertRow[]>
  open(kinds: readonly AlertKind[]): Promise<AlertRow[]>
  get(id: string): Promise<AlertRow | null>
  /** True when this call closed it; false when it was closed already. */
  resolve(id: string, resolution: AlertRow['resolution'], by: string, note: string | null, at: string): Promise<boolean>
  record(id: string, event: string, detail: Record<string, unknown>, actor: string): Promise<void>
}
export interface AlertDeps { store: AlertStore; env: Record<string, string | undefined>; post: Post; now: () => Date }
const ACTOR = 'loupe-alerts'

// --- text ------------------------------------------------------------------------------------------------------------

// A mobile number not glued to a letter or digit (so X7011864824 and D9876543210 stay), with +91, 91 or 0 in front and
// spaces, dots or dashes inside. Ambiguous, so removed too: a bare 10-digit number from 6 to 9, e.g. a Delhivery waybill
// that short; callers label numbers ("Delhivery: ...") but the label does not save it.
const PHONE = /(?<![0-9A-Za-z])(?:(?:\+?91|0)[ .-]?)?[6-9](?:[ .-]?\d){9}(?!\d)/g
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g
/** One line, no phone number, no email, at most `max` UTF-16 units (never half an emoji). */
export const clean = (text: string, max: number): string => {
  const flat = text.replace(/\p{Cs}/gu, '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').replace(EMAIL, '[email removed]').replace(PHONE, '[phone removed]').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : flat
}
/** The door's `text`: one line (a template variable takes no line break). A long headline is cut first, so the lines
 * with the numbers still fit. */
export const whatsappText = (alert: Pick<AlertRow, 'headline' | 'lines'>): string => {
  const lines = alert.lines.join('; ')
  return clean([clean(alert.headline, Math.max(100, 400 - (lines ? lines.length + 2 : 0))), ...alert.lines].join('; '), 400)
}

/** The door dedupes on (list, key) and Loupe's row on (kind, key): the door's key carries the kind, so two kinds on one
 * list with the same key are two messages. At most 200 characters, the door's limit. */
const doorKey = (alert: Pick<AlertRow, 'kind' | 'key'>): string => `${alert.kind}:${alert.key}`

/** D215: with AUTO_FULFIL on, a late hold's parcel may still be in the office and only the team can take it out: these kinds go
 * to the team as well as to their own channels. */
const WITH_TEAM: ReadonlySet<AlertKind> = new Set<AlertKind>(['hold_after_cutoff', 'picked_up_while_cancelling'])
const channelsOf = (kind: AlertKind, team?: true): AlertChannel[] => [...new Set([...ALERT_CHANNELS[kind], ...((WITH_TEAM.has(kind) || team) && serverEnv.autoFulfil === 'on' ? ['team' as const] : [])])]

function newAlert(input: AlertInput, now: Date): NewAlert | null {
  if (!Object.hasOwn(ALERT_CHANNELS, input.kind)) return null
  // Cleaned like the text, so no phone or email reaches the row, the events or a log through the key either.
  const key = typeof input.key === 'string' ? clean(input.key, 1000) : ''
  const headline = typeof input.headline === 'string' ? clean(input.headline, 300) : ''
  // The door gets kind:key, so one too long is refused, never cut; a headline must say something visible.
  if (!key || doorKey({ kind: input.kind, key }).length > 200 || !/[\p{L}\p{N}]/u.test(headline)) return null
  return {
    kind: input.kind, key, headline, channels: channelsOf(input.kind, input.team === true || undefined), tries: 1,
    lines: (Array.isArray(input.lines) ? input.lines : []).slice(0, 20).map(line => clean(String(line), 300)).filter(Boolean),
    orders: [...new Set((Array.isArray(input.orders) ? input.orders : []).filter(order => Number.isSafeInteger(order) && order > 0 && order < 2 ** 31))].slice(0, 50),
    // The first attempt's lease, and its resend time if it does not go.
    next_try_at: new Date(now.getTime() + RESEND_MINUTES[0] * 60_000).toISOString(),
  }
}

// --- sending ---------------------------------------------------------------------------------------------------------

/**
 * The bot's loupe-alert door: BOT_ALERT_WEBHOOK_URL, or the missing-pieces door's address with `loupe-missing` →
 * `loupe-alert`. The body is `{ list, text, key }`, key = kind:key; the door remembers (list, key) after a send. Its answers: 200 sent
 * (n numbers, maybe `failed: k`), 200 held by its one-a-minute limit and 200 `duplicate: true` (it had sent this key
 * already: an earlier try went but its answer was lost) are all delivered and never resent (a resend would reach
 * someone twice); 400 (with its error) and 403 (the secret) are refused for good; 502, 503, no answer and a timeout are resent on the bounded schedule. Beyond the contract: a gateway answer
 * (504, Cloudflare's 52x, and 408 or 429 before the door) means the door did not run or did not answer, so it is resent; a 500 means the
 * door ran and broke, perhaps after sending, and a 404 that the door is not there: both fail for good and are shown.
 */
interface DoorAnswer { ok?: unknown; sent?: unknown; held?: unknown; duplicate?: unknown; failed?: unknown; error?: unknown }
export async function sendDoor(list: 'team' | 'wallet', text: string, key: string, env: AlertDeps['env'], post: Post): Promise<ChannelOutcome> {
  const beside = env.BOT_MISSING_WEBHOOK_URL?.trim() ?? '', secret = env.BOT_WEBHOOK_SECRET?.trim()
  const url = env.BOT_ALERT_WEBHOOK_URL?.trim() || (/\/loupe-missing\/?$/.test(beside) ? beside.replace(/loupe-missing(\/?)$/, 'loupe-alert$1') : '')
  if (!/^https:\/\//.test(url) || !URL.canParse(url) || !secret) return { state: 'off', note: 'WhatsApp is not set up (the bot\'s loupe-alert door, BOT_WEBHOOK_SECRET).' }
  try {
    const response = await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ list, text, key }), signal: AbortSignal.timeout(DOOR_WAIT_MS) })
    const answer = await response.json().catch(() => null) as DoorAnswer | null
    const error = typeof answer?.error === 'string' && answer.error.trim() ? `: ${clean(answer.error, 120)}` : ''
    if (response.ok) {
      if (answer?.ok === false) return { state: 'failed', note: `The WhatsApp bot refused it${error}.` }
      if (answer?.held === true) return { state: 'held', note: 'Held by the bot\'s limit of one message a minute; its next message names it.' }
      if (answer?.duplicate === true) return { state: 'sent', note: 'Duplicate: the bot had sent this key already, so it did not send it again.' }
      const failed = typeof answer?.failed === 'number' && answer.failed > 0 ? `; ${answer.failed} did not take it` : ''
      return typeof answer?.sent === 'number' ? { state: 'sent', note: `Sent to ${answer.sent} number${answer.sent === 1 ? '' : 's'}${failed}.` } : { state: 'sent' }
    }
    // 408 and 429 (the Cloudflare tunnel's) mean the request never reached the door: resent like a gateway answer.
    return { state: response.status === 408 || response.status === 429 || response.status >= 502 ? 'waiting' : 'failed',
      note: response.status === 403 ? 'The WhatsApp bot refused Loupe\'s secret (403).' : `The WhatsApp bot answered ${response.status}${error}.` }
  } catch {
    return { state: 'waiting', note: 'The WhatsApp bot did not answer.' }
  }
}

/** Sends every channel not settled yet. */
async function attempt(row: AlertRow, deps: AlertDeps): Promise<ChannelStates> {
  const at = deps.now().toISOString()
  const states = await Promise.all(row.channels.map(async (channel): Promise<[AlertChannel, ChannelState]> => {
    const before = row.sent[channel]
    if (before && before.state !== 'waiting') return [channel, before]
    // A pickup correction needs a new door key. Share it with the live cancel job's team warning.
    const key = row.kind === 'owner_cancel_late' && row.headline === pickupWords(row.orders[0])
      ? doorKey({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:DTDC:${row.key.split(':')[1]}` }) : doorKey(row)
    const outcome = channel === 'owner' ? await sendTelegram(telegramHtml(row), deps.env, deps.post) : await sendDoor(channel, whatsappText(row), key, deps.env, deps.post)
    return [channel, { ...outcome, at }]
  }))
  return Object.fromEntries(states)
}

/** After attempt number `tries`: what still waits goes again after 1, 2 and 5 minutes; after the fourth it failed. */
export function settle(sent: ChannelStates, tries: number, now: Date): Settled {
  const states = Object.values(sent)
  if (states.some(state => state.state === 'waiting') && tries < MAX_TRIES) {
    return { sent, next_try_at: new Date(now.getTime() + RESEND_MINUTES[tries - 1] * 60_000).toISOString(), sent_at: null }
  }
  const final: ChannelStates = Object.fromEntries(Object.entries(sent).map(([channel, state]) => [channel, state.state === 'waiting' ? { ...state, state: 'failed' } : state]))
  const all = Object.values(final)
  const delivered = all.some(state => state.state === 'sent' || state.state === 'held') && all.every(state => state.state !== 'failed')
  return { sent: final, next_try_at: null, sent_at: delivered ? now.toISOString() : null }
}

const summary = (sent: ChannelStates) => Object.fromEntries(Object.entries(sent).map(([channel, state]) => [channel, state.state]))
async function quietly(work: () => Promise<void>, what: string): Promise<void> {
  try { await work() } catch (cause) { console.error(`flow alert: ${what}:`, cause instanceof Error ? cause.message : String(cause)) }
}
/** A channel that is off or failed is also said in the server log (channel and the fixed note, never a value), so a
 * mis-set token is seen even before Dispatch shows it. */
function warnUnsent(row: AlertRow, settled: Settled): void {
  for (const [channel, state] of Object.entries(settled.sent)) {
    if ((state.state === 'off' || state.state === 'failed') && row.sent[channel as AlertChannel]?.state !== state.state) console.warn(`flow alert ${row.key}: ${channel} ${state.state}: ${state.note ?? ''}`)
  }
}
async function deliver(row: AlertRow, tries: number, deps: AlertDeps): Promise<Settled> {
  const settled = settle(await attempt(row, deps), tries, deps.now())
  warnUnsent(row, settled)
  await quietly(() => deps.store.save(row.id, tries, settled, row.kind === 'owner_cancel_late' ? row.headline : undefined), `${row.key} could not be saved`)
  await quietly(() => deps.store.record(row.id, 'flow.alert_attempt', { kind: row.kind, key: row.key, tries, channels: summary(settled.sent), next_try_at: settled.next_try_at }, ACTOR), `${row.key} attempt not recorded`)
  return settled
}

// --- the module's offers ---------------------------------------------------------------------------------------------

// A stop can retire or edit dispatch instructions between insert/claim and delivery.
const currentAlert = (row: AlertRow, deps: AlertDeps) => row.kind === 'owner_cancel_late' || serverEnv.ownerCancel &&
  ['still_in_office', 'left_without_scan', 'fulfilled_still_here', 'picked_up_while_cancelling'].includes(row.kind)
  ? deps.store.get(row.id) : row

/** Stores and sends. Never throws: 'failed' means it could not be stored (bad input or the database). */
export async function raise(input: AlertInput, deps: AlertDeps): Promise<'raised' | 'already' | 'failed'> {
  let alert: NewAlert | null = null
  try { alert = newAlert(input, deps.now()) } catch { /* not an AlertInput at all */ }
  if (!alert) { console.error('flow alert refused: its kind, key or headline is missing or not allowed'); return 'failed' }
  let row: AlertRow | null
  try { row = await deps.store.insert(alert) } catch (cause) {
    console.error(`flow alert ${alert.key} could not be stored:`, cause instanceof Error ? cause.message : String(cause))
    return 'failed'
  }
  if (!row) return 'already'
  const stored = row
  await quietly(() => deps.store.record(stored.id, 'flow.alert_raised', { kind: stored.kind, key: stored.key, orders: stored.orders, channels: stored.channels }, ACTOR), `${stored.key} raise not recorded`)
  try {
    const current = await currentAlert(stored, deps)
    if (current && !current.resolved_at) await deliver(current, 1, deps)
  } catch (cause) { console.error(`flow alert ${stored.key} not sent now, the cron will:`, cause instanceof Error ? cause.message : String(cause)) }
  return 'raised'
}

/** The cron's work: each due alert is tried once more by exactly one caller; one whose last try died is failed. */
export async function resendDue(deps: AlertDeps, limit = RESEND_LIMIT): Promise<{ due: number; tried: number; sent: number; failed: number }> {
  const now = deps.now()
  const rows = await deps.store.due(now.toISOString(), limit)
  const counts = { due: rows.length, tried: 0, sent: 0, failed: 0 }
  for (const row of rows) {
    try {
      let settled: Settled
      if (row.tries >= MAX_TRIES) { // the fourth attempt's sender died before it saved: no fifth
        const stopped: ChannelStates = Object.fromEntries(row.channels.map(channel => [channel, row.sent[channel] ?? { state: 'waiting', at: now.toISOString(), note: 'The sender stopped before it answered.' }]))
        settled = settle(stopped, row.tries, now)
        warnUnsent(row, settled)
        await deps.store.save(row.id, row.tries, settled, row.kind === 'owner_cancel_late' ? row.headline : undefined)
        await quietly(() => deps.store.record(row.id, 'flow.alert_attempt', { kind: row.kind, key: row.key, tries: row.tries, channels: summary(settled.sent), next_try_at: null }, ACTOR), `${row.key} not recorded`)
      } else {
        const at = deps.now() // each alert's lease starts at its own claim, not at the run's start
        if (!(await deps.store.claim(row.id, row.tries, at.toISOString(), new Date(at.getTime() + LEASE_MS).toISOString()))) continue
        // Pickup can replace a queued owner instruction after the due read.
        const current = await currentAlert(row, deps)
        if (!current || current.resolved_at) continue
        counts.tried++
        settled = await deliver(current, row.tries + 1, deps)
      }
      if (settled.sent_at) counts.sent++
      else if (!settled.next_try_at) counts.failed++
    } catch (cause) { console.error(`flow alert ${row.key} was not resent:`, cause instanceof Error ? cause.message : String(cause)) }
  }
  return counts
}

/** R6.6: the owner marks a still-in-office alert; any operator marks the others. Throws a sentence for the screen. */
export async function resolve(input: { id: string; resolved: boolean; by: string; note: string | null; admin: boolean }, deps: AlertDeps): Promise<'resolved' | 'already'> {
  const sentence = <T>(work: Promise<T>): Promise<T> => work.catch((cause: unknown) => {
    console.error('flow alert resolve:', cause instanceof Error ? cause.message : String(cause))
    throw new Error('The alert could not be marked. Try again.')
  })
  const row = await sentence(deps.store.get(input.id))
  if (!row) throw new Error('That alert was not found. Reload Dispatch.')
  if (row.kind === 'still_in_office' && !input.admin) throw new Error('Only the owner marks this one.')
  if (row.resolved_at) return 'already'
  const resolution = input.resolved ? 'resolved' : 'not_resolved'
  const note = typeof input.note === 'string' ? clean(input.note, 300) || null : null // staff will type a phone number here
  if (!(await sentence(deps.store.resolve(row.id, resolution, input.by, note, deps.now().toISOString())))) return 'already'
  await quietly(() => deps.store.record(row.id, 'flow.alert_resolved', { kind: row.kind, key: row.key, resolution }, input.by), `${row.key} resolve not recorded`)
  return 'resolved'
}

// --- Supabase and the live wiring ------------------------------------------------------------------------------------

const COLUMNS = 'id,kind,key,headline,lines,orders,channels,sent,tries,next_try_at,created_at,sent_at,resolved_at,resolved_by,resolution,note'
const shop = () => shopifyConfig().storeDomain
const fail = (what: string, error: { message: string } | null) => { if (error) throw new Error(`flow_alerts ${what}: ${error.message}`) }

export function supabaseAlertStore(): AlertStore {
  const table = () => supabaseServer().from('flow_alerts')
  return {
    async insert(alert) {
      const { data, error } = await table().upsert({ ...alert, shop_domain: shop() }, { onConflict: 'shop_domain,kind,key', ignoreDuplicates: true }).select(COLUMNS)
      fail('insert', error)
      return (data?.[0] as AlertRow | undefined) ?? null
    },
    async claim(id, tries, now, leaseUntil) {
      const { data, error } = await table().update({ tries: tries + 1, next_try_at: leaseUntil })
        .eq('id', id).eq('shop_domain', shop()).eq('tries', tries).lte('next_try_at', now).is('resolved_at', null).select('id')
      fail('claim', error)
      return (data?.length ?? 0) === 1
    },
    async save(id, tries, settled, ownerHeadline) {
      const write = table().update(settled).eq('id', id).eq('shop_domain', shop()).eq('tries', tries)
      // An in-flight generic send must not close the correction, even if its try count matches.
      if (ownerHeadline) write.eq('headline', ownerHeadline)
      const { error } = await (serverEnv.ownerCancel ? write.is('resolved_at', null) : write)
      fail('save', error)
    },
    async due(now, limit) {
      const { data, error } = await table().select(COLUMNS).eq('shop_domain', shop()).is('resolved_at', null).lte('next_try_at', now).order('next_try_at').limit(limit)
      fail('due', error)
      return (data ?? []) as AlertRow[]
    },
    async open(kinds) {
      const { data, error } = await table().select(COLUMNS).eq('shop_domain', shop()).is('resolved_at', null).in('kind', [...kinds]).order('created_at', { ascending: false }).limit(200)
      fail('open', error)
      return (data ?? []) as AlertRow[]
    },
    async get(id) {
      const { data, error } = await table().select(COLUMNS).eq('id', id).eq('shop_domain', shop()).maybeSingle()
      fail('read', error)
      return (data as AlertRow | null) ?? null
    },
    async resolve(id, resolution, by, note, at) {
      const { data, error } = await table().update({ resolution, resolved_by: by, resolved_at: at, note, next_try_at: null })
        .eq('id', id).eq('shop_domain', shop()).is('resolved_at', null).select('id')
      fail('resolve', error)
      return (data?.length ?? 0) === 1
    },
    async record(id, event, detail, actor) {
      const { error } = await supabaseServer().from('events').insert({ entity_type: 'flow_alert', entity_id: id, event, detail, actor })
      fail('event', error)
    },
  }
}

const live = (): AlertDeps => ({ store: supabaseAlertStore(), env: process.env, post: fetch, now: () => new Date() })
/** The function every package is handed as `deps.alert`. Build keys from ids and tracking numbers, never a bare 10-digit
 * number from 6 to 9: the key is cleaned like the text, so such a number reads as a phone and two keys could merge. */
export const raiseAlert = (input: AlertInput): Promise<'raised' | 'already' | 'failed'> => raise(input, live())
export const resendDueAlerts = () => resendDue(live())
/** Unresolved alerts of these kinds, newest first: Dispatch's red lists. */
export const openAlerts = (kinds: readonly AlertKind[]): Promise<AlertRow[]> => live().store.open(kinds)
export const resolveAlert = (input: Parameters<typeof resolve>[0]) => resolve(input, live())
