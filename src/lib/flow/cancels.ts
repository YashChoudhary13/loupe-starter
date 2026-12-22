import 'server-only'
import { randomUUID } from 'node:crypto'
import { custodyReader, sentInShopify } from './custody'
import type { Picked } from '@/lib/couriers/proof'
import { CourierError, type CourierId, type Couriers } from '@/lib/couriers/types'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { istDay } from './day'
import { pickupWords } from './owner-stop'
import { liveNumbers } from './numbers'
import { lastMorning, lateCancel } from './react'
import type { SlipStrip } from '@/lib/slips/types'
import type { AlertInput, CancelReason } from './types'

/**
 * Tracking numbers cancelled at the courier (D192, R4.1, R4.3, R5.1, R5.2, R3.7). `requestCancel` moves the number off the
 * slip row and queues its cancel in one SQL call, so from that moment no scan can send on it; `runDueCancels` (the
 * number-cancels cron, every 3 minutes) does the courier call under a lease. A refusal is tried again every 5 minutes for
 * 2 hours, each time asking the courier whether the parcel was picked up; then the owner gets one alert and Loupe does
 * nothing more (R4.3, hard rule 4). A cancel the courier accepts is followed by one tracking read, because Delhivery
 * may accept a cancel for a parcel already in transit. An unconfirmed cancellation blocks a replacement and
 * alerts the desk after three tracking reads.
 */
export interface CancelInput { orderId: string; orderNumber: number; courier: CourierId; number: string; reason: CancelReason; by: string
  /** D215 seam C: the owner's own button (Change courier, Send again): still subject to pickup checks. */
  deliberate?: true
  note?: string
  resolved?: boolean
  readAt?: string
  members?: Record<string, number>
  checks?: Record<string, 'fulfilled' | 'unfulfilled'>
  /** Re-check 4: the orders riding on this number, named by the kept-number alert. */
  riders?: readonly number[]
  /** Re-check 4: a print request's deadline (epoch ms); `lateChange`'s courier read stops there, as the release's does. */
  until?: number }
/** 'morning', 'unread' (D215 seam C): not cancelled, nothing moved; the page that wanted it waits (`WAITS`, react.ts). */
export type CancelAnswer = 'requested' | 'already' | 'unknown' | 'kept' | 'morning' | 'unread' | 'busy' | 'printing' | 'sent' | 'reconciled' | `verify:${string}` | `reference:${string}` | `${'busy' | 'sent' | 'printing' | 'changed'}:${number}`
const WHY: Readonly<Record<CancelReason, string>> = { address: 'its address changed', courier: 'its courier changed', cancelled: 'it was cancelled in Shopify', club: 'a club rule moved it', rebook: 'a club rule moved it', hold: 'it was put on hold', stale: 'its booking was replaced', owner: 'the owner cancelled its DTDC booking' }
export function ownerNote(value: unknown): string | null {
  const note = typeof value === 'string' ? value.replace(/^ +| +$/g, '') : ''
  return /^[A-Za-z '.,-]{1,40}$/.test(note) ? note : null
}
export type CancelState = 'due' | 'working' | 'tracking' | 'done' | 'picked_up' | 'gave_up'
/** `done_at` set while the row is claimed: the courier cancelled it and its tracking read is still owed (`track_tries` so far). */
export interface NumberCancel { owner_pickup?: boolean; id: string; order_id: string; order_number: number; courier: CourierId; number: string; reason: CancelReason; note?: string | null; state: CancelState; tries: number; track_tries: number; next_try_at: string; last_error: string | null; lease_token: string | null; created_at: string; done_at: string | null }
export const RETRY_MS = 5 * 60_000
export const GIVE_UP_MS = 2 * 60 * 60_000
const TRACK_READS = 3
const BUDGET_MS = 40_000
const shop = () => new ShopifyClient().config.storeDomain
const record = async (cancelId: string | null, event: string, detail: Record<string, unknown>, by: string) => {
  const { error } = await supabaseServer().from('events').insert({ entity_type: 'number_cancel', entity_id: cancelId, event, detail, actor: by })
  if (error) console.error('number cancel event not written', event, error.message)
}

/** D215 (review, defect 1): a number found with the courier after a late hold: a `picked_up` row (R4.3's state) that never
 * cancelled it, so the number stays live and P3 fulfils it. `isKept` reads it, `keepPicked` writes it once. */
export async function isKept(courier: CourierId, number: string): Promise<boolean> {
  const { data, error } = await supabaseServer().from('number_cancels').select('id').eq('shop_domain', shop()).eq('courier', courier).eq('number', number).eq('state', 'picked_up').limit(1)
  if (error) throw new Error('The cancels could not be read.')
  return (data ?? []).length > 0
}
export async function keepPicked(input: CancelInput): Promise<void> {
  const { error } = await supabaseServer().from('number_cancels').upsert({ shop_domain: shop(), order_id: input.orderId, order_number: input.orderNumber, courier: input.courier, number: input.number, reason: input.reason, state: 'picked_up', created_by: input.by, done_at: new Date().toISOString(), last_error: 'the courier has the parcel: a late hold, not cancelled' }, { onConflict: 'shop_domain,courier,number', ignoreDuplicates: true })
  if (error) throw new Error('The number could not be kept as picked up.')
}

/** Queues the cancel and takes the number off the row (tracking.number or a box → tracking.cancelled) in one statement.
 * 'already' when this number was queued before; the row is still made safe. 'unknown': the row never held this number
 * (review-b N2), so nothing is queued. 'kept' (all modes): the courier has the parcel; nothing is cancelled or
 * moved, and the owner and the team are told once; a page that wanted it gone stops rather than books a second number. */
export async function requestCancel(input: CancelInput): Promise<CancelAnswer> {
  if (input.reason === 'owner' && (!serverEnv.allowOwnerCancel || !input.deliberate || input.courier !== 'DTDC' || !/^X[0-9A-Z]+$/.test(input.number) || !ownerNote(input.note))) return 'unknown'
  const late = (await isKept(input.courier, input.number)) ? 'kept' : await lateChange(input)
  const riding = input.riders?.length ? [`Also in that parcel: ${input.riders.map(n => `Qimati${n}`).join(', ')}.`] : []
  // Re-check 5: one key per order, so the boxes of one parcel (and a "mixed" answer, which is told under it) make one alert.
  if (late === 'kept') await raiseAlert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${input.courier}:${input.orderNumber}:kept`, headline: `Qimati${input.orderNumber}'s parcel is already with ${input.courier} (${input.number}).`, lines: ['Loupe changed nothing.', ...riding, 'Ask the owner.'], orders: [input.orderNumber, ...(input.riders ?? [])] })
  return late === 'mixed' ? 'kept' : late ?? queue(input)
}
async function queue(input: CancelInput): Promise<CancelAnswer> {
  const { data, error } = await supabaseServer().rpc('flow_request_cancel', { p_shop: shop(), p_order_id: input.orderId, p_order_number: input.orderNumber, p_courier: input.courier, p_number: input.number, p_reason: input.reason, p_by: input.by, ...(input.reason === 'owner' ? {
    p_note: ownerNote(input.note), p_members: input.members, p_read_at: input.readAt, p_resolved: input.resolved === true, p_checks: input.checks ?? {},
  } : {}) })
  if (!error && input.reason === 'owner' && (data === 'busy' || data === 'printing' || data === 'sent' ||
    (typeof data === 'string' && /^((busy|sent|printing|changed):\d+$|reference:.+|verify:\{)/.test(data)))) return data as CancelAnswer
  const reconciled = input.reason === 'owner' && data === 'reconciled'
  if (error || (!reconciled && data !== 'requested' && data !== 'already' && data !== 'unknown')) throw new Error(`The cancel of ${input.number} could not be queued. Try again.`)
  if (input.reason !== 'owner' && data === 'requested') await record(null, 'cancel.requested', { order: input.orderNumber, courier: input.courier, number: input.number, reason: input.reason }, input.by)
  return data
}

/** D215 seam C (partner review 3, failure 3): the one place every automatic cancel passes (an address change, Reprint, the bag rule's
 * courier change, a club rule, an order cancelled in Shopify; the late hold's own wait is the watcher's). A number whose page printed
 * before a pickup it could have gone with is not cancelled in the night after it ('morning'; the owner and the team are told once,
 * with the reason); by day the courier is asked first: proven keeps it ('kept'), not read waits ('unread'), unproven goes on (null). */
async function lateChange(input: CancelInput): Promise<'kept' | 'mixed' | 'morning' | 'unread' | 'already' | null> {
  // Round 4, item 3: the parcel is decided whole, every live number of the order's slip together (rule B); a number already off
  // its slip has nothing left to protect, and an order with no slip row read is that number alone.
  const { data: rows, error: rowError } = await supabaseServer().from('slip_prints').select('strip').eq('shop_domain', shop()).eq('order_id', input.orderId).limit(1)
  if (rowError) throw new Error('The slip row could not be read.')
  const strip = ((rows ?? [])[0] as { strip?: SlipStrip } | undefined)?.strip, numbers = strip ? liveNumbers(strip).map(n => n.number) : [input.number]
  if (!numbers.includes(input.number)) {
    // A previous iteration may already have queued every box together. Never
    // turn an absent/stale label into permission to book another parcel.
    const { data: prior, error: failed } = await supabaseServer().from('number_cancels').select('state')
      .eq('shop_domain', shop()).eq('order_id', input.orderId).eq('courier', input.courier).eq('number', input.number).limit(1)
    if (failed) throw new Error('Could not verify the earlier request.')
    if (prior?.[0] && ['due', 'working', 'tracking', 'done'].includes(prior[0].state)) return 'already'
    if (!strip?.tracking?.resent?.some(r => r.number === input.number)) return 'unread'
    numbers.splice(0, numbers.length, input.number)
  }
  const { data, error } = await supabaseServer().from('slip_pages').select('booked_number,printed_at').eq('shop_domain', shop()).in('booked_number', numbers).not('printed_at', 'is', null)
  if (error) throw new Error('The slip pages could not be read.')
  const booked = new Map<string, number>()
  for (const page of (data ?? []) as { booked_number: string; printed_at: string }[]) booked.set(page.booked_number, Math.min(booked.get(page.booked_number) ?? Infinity, Date.parse(page.printed_at)))
  const now = new Date(), lates = numbers.map(n => lateCancel(input.courier, booked.has(n) ? new Date(booked.get(n)!).toISOString() : undefined, now)) // round 4: none known is protected
  const until = lates.find((late): late is Date => late instanceof Date), all = numbers.join(', '), many = numbers.length > 1
  if (until && input.reason !== 'owner') {
    await raiseAlert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${input.orderNumber}:${istDay(until)}:${numbers.join(',')}:${input.reason}`, headline: `Qimati${input.orderNumber} changed after the pickup time: ${WHY[input.reason]}.`, lines: [`Its ${input.courier} number${many ? 's' : ''} ${all} ${many ? 'are' : 'is'} not cancelled, and no new number is booked.`, `If the parcel is still in the office, keep it back. Loupe asks ${input.courier} from 9:00 am.`], orders: [input.orderNumber] })
    return 'morning'
  }
  const answers = await custodyReader()(input.courier, numbers, booked, Math.min(input.until ?? Infinity, Date.now() + 8_000)).catch(() => new Map<string, Picked>())
  const picked = numbers.map(n => answers.get(n) ?? { state: 'unknown' as const, why: 'not read' })
  if (picked.every(answer => answer.state === 'unproven')) { // every box goes, from this one answer (no second read can split them)
    // The owner's own cancel has its answer 'sent' from the SQL (D222); every other one asks Shopify last.
    const sent = input.reason === 'owner' ? false : await sentInShopify(input.orderId, numbers).catch(() => null)
    if (sent !== false) { await raiseAlert(notCancelled(input.orderNumber, input.courier, numbers, input.reason, sent, now)); return 'unread' }
    for (const number of numbers) if (number !== input.number && input.reason !== 'owner') await queue({ ...input, number })
    return null
  }
  if (picked.some(answer => answer.state === 'unknown')) { // re-check 4: told once a day, to the owner and the team
    await raiseAlert({ kind: 'cancel_failed', key: `cancel_failed:${input.courier}:${input.number}:unread:${istDay(now)}`, headline: `Qimati${input.orderNumber}'s ${input.courier} number${many ? 's' : ''} ${all} could not be read from ${input.courier}; nothing was cancelled.`, lines: [`It was to be cancelled: ${WHY[input.reason]}.`, 'Loupe asks again by itself.'], orders: [input.orderNumber], team: true })
    return 'unread'
  }
  for (const number of numbers) await keepPicked({ ...input, number })
  const not = numbers.filter((_, at) => picked[at]!.state !== 'proven')
  if (not.length) await raiseAlert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${input.courier}:${input.orderNumber}:kept`, headline: `Qimati${input.orderNumber} changed after the pickup time (${WHY[input.reason]}): one box is with the courier, one is not.`, lines: [`${input.courier} has ${numbers.filter(n => !not.includes(n)).join(', ')}; not ${not.join(', ')}.`, 'Nothing is cancelled. Ask the owner.'], orders: [input.orderNumber] })
  return not.length ? 'mixed' : 'kept'
}

/** The owner and the team, when Shopify shows the number as sent (once) or cannot be read (once a day). */
const notCancelled = (order: number, courier: CourierId, numbers: readonly string[], reason: CancelReason, sent: boolean | null, now: Date): AlertInput => ({
  kind: 'cancel_failed', key: `cancel_failed:${courier}:${numbers.join(',')}:${sent ? 'sent' : `shopify:${istDay(now)}`}`, orders: [order], team: true,
  headline: sent ? `Qimati${order} was already sent with ${courier} ${numbers.join(', ')}; nothing was cancelled.` : `Shopify could not be read for Qimati${order}; nothing was cancelled.`,
  lines: [`It was to be cancelled: ${WHY[reason]}.`, sent ? 'If the parcel is still in the office, keep it back and ask the owner.' : 'Loupe asks again by itself.'] })

export interface CancelDeps {
  /** At most `limit` cancels due now, each leased to this run for 120 s. */
  claim(token: string, limit: number): Promise<NumberCancel[]>
  /** Writes the outcome while the lease is still this run's; false when another run took the row. */
  settle(id: string, token: string, fields: { state: CancelState; owner_pickup?: true; next_try_at?: string; last_error?: string | null; done_at?: string | null; track_tries?: number }): Promise<boolean>
  couriers: Couriers
  alert(input: AlertInput): Promise<unknown>
  record(cancelId: string, event: string, detail: Record<string, unknown>): Promise<void>
  newToken(): string
  /** D215 round 4, item 2 (all modes): P3's strict proof for these numbers, read before a cancel is sent. */
  proof(courier: CourierId, numbers: readonly string[], booked?: ReadonlyMap<string, number>): Promise<Map<string, Picked>>
  /** Whether Shopify shows one of these numbers as sent on the order (`sentInShopify`): such a number is never cancelled. */
  sent?(orderId: string, numbers: readonly string[]): Promise<boolean>
  /** D215 partner round 5, item b (with `proof`): every cancel row of the order, to decide on its parcel as one. */
  orderCancels?(orderId: string): Promise<{ number: string; state: CancelState; done_at: string | null }[]>
  /** D215 partner round 5, item c (with `proof`): when the page that booked each number printed (none known is protected). */
  booked?(numbers: readonly string[]): Promise<Map<string, string>>
  /** D215 re-check 7, item 2 (with `proof`): the order's live numbers on its slip now (a replacement page may have booked one). */
  liveOf?(orderId: string): Promise<string[]>
  /** How long one run works (40 s: the cron's call goes through Cloudflare's 100 s). Tests shorten it. */
  budgetMs?: number
}
export interface CancelRun { due: number; done: number; retried: number; pickedUp: number; gaveUp: number }
const why = (cause: unknown) => (cause instanceof Error ? cause.message : 'The courier did not answer.').slice(0, 300)

export async function runDueCancels(now: Date, deps: CancelDeps): Promise<CancelRun> {
  const token = deps.newToken(), started = Date.now(), budget = deps.budgetMs ?? BUDGET_MS
  const run: CancelRun = { due: 0, done: 0, retried: 0, pickedUp: 0, gaveUp: 0 }
  const owner = (c: NumberCancel) => serverEnv.ownerCancel && c.reason === 'owner'
  const evidenceFor = (c: NumberCancel) => owner(c) ? 'owner' as const : undefined
  const pickup = (c: NumberCancel) => deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${c.courier}:${c.number}`,
    headline: pickupWords(c.order_number), orders: [c.order_number] })

  // review-b N5: one row at a time, each leased 120 s (a cancel and a tracking read take at most 60 s), inside the run's
  // budget, so on a slow courier day no lease runs out on a row the run has not reached, and no cancel is sent twice.
  while (Date.now() - started < budget) {
    const [cancel] = await deps.claim(token, 1)
    if (!cancel) break
    run.due++
    await one(cancel)
  }
  return run

  async function one(cancel: NumberCancel): Promise<void> {
    const courier = deps.couriers[cancel.courier]
    const at = now.toISOString(), what = { order: cancel.order_number, courier: cancel.courier, number: cancel.number, reason: cancel.reason, tries: cancel.tries }
    // D215 round 4, item 2: the last line before any cancel goes to a courier, automatic, queued before the window, or the owner's
    // own button: the courier is asked once; proven is never cancelled, only a clear pre-pickup trail can authorize a send. Round 5, item b:
    // about the order's whole parcel: every number of it not sent yet, and one already kept keeps the rest (one alert).
    if (!cancel.done_at) {
      const rows = deps.orderCancels ? await deps.orderCancels(cancel.order_id) : []
      const numbers = [...new Set([cancel.number, ...rows.filter(row => !row.done_at && (row.state === 'due' || row.state === 'working')).map(row => row.number)])]
      let kept = !!cancel.owner_pickup || rows.some(row => row.state === 'picked_up')
      // Round 5, item c: the departure window holds a queued cancel as it holds a new request: inside it no cancel goes (a parcel
      // may have left while the courier reads it as booked), from 09:00 only an unproven read sends it.
      const booked = deps.booked ? await deps.booked(numbers).catch(() => new Map<string, string>()) : new Map<string, string>()
      const lates = numbers.map(n => lateCancel(cancel.courier, booked.get(n), now)), until = lates.find((late): late is Date => late instanceof Date), list = numbers.join(', ')
      // D222: pickup proof calls a cancelled trail unknown. Check DTDC before the overnight wait or unread alert.
      if (!kept && cancel.reason === 'owner' && serverEnv.ownerCancel && courier && (until || lates.includes('ask'))) {
        const status = await courier.track([cancel.number], evidenceFor(cancel)).then(found => found.get(cancel.number)?.state, () => undefined)
        if (status === 'picked_up' || status === 'delivered' || status === 'returned') kept = true
        if (status === 'cancelled') {
          if (await deps.settle(cancel.id, token, { state: 'done', last_error: null, done_at: at })) { run.done++; await deps.record(cancel.id, 'cancel.done', what) }
          return
        }
      }
      if (!kept && until) {
        if (!(await deps.settle(cancel.id, token, { state: 'due', next_try_at: until.toISOString(), last_error: 'waits for the courier\'s morning status (asked inside the departure window)' }))) return
        run.retried++
        await deps.record(cancel.id, 'cancel.waits', what)
        if (owner(cancel) && cancel.owner_pickup) { await pickup(cancel); return }
        await deps.alert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${cancel.order_number}:${istDay(until)}:${numbers.join(',')}:${cancel.reason}`, headline: `Qimati${cancel.order_number} changed before the pickup time (${WHY[cancel.reason]}), but its cancel reached the courier after it.`, lines: [`Its ${cancel.courier} number${numbers.length > 1 ? 's' : ''} ${list} ${numbers.length > 1 ? 'are' : 'is'} not cancelled yet.`, `If the parcel is still in the office, keep it back. Loupe asks ${cancel.courier} from 9:00 am.`], orders: [cancel.order_number] })
        return
      }
      const answers = kept ? null : await deps.proof?.(cancel.courier, numbers, new Map([...booked].map(([n, at]) => [n, Date.parse(at)]))).catch(() => null)
      if (!kept && !numbers.every(n => answers?.get(n)?.state === 'unproven') && !numbers.some(n => answers?.get(n)?.state === 'proven')) {
        if (!(await deps.settle(cancel.id, token, { state: 'due', next_try_at: new Date(now.getTime() + RETRY_MS).toISOString(), last_error: `${cancel.courier} could not be read: not sent` }))) return
        run.retried++
        if (owner(cancel) && cancel.owner_pickup) { await pickup(cancel); return }
        await deps.alert({ kind: 'cancel_failed', key: `cancel_failed:${cancel.courier}:${cancel.number}:unread:${istDay(now)}`, headline: `Qimati${cancel.order_number}'s ${cancel.courier} number${numbers.length > 1 ? 's' : ''} ${list} could not be read from ${cancel.courier}; nothing was cancelled.`, lines: [`It was to be cancelled: ${WHY[cancel.reason]}.`, 'Loupe asks again by itself.'], orders: [cancel.order_number], team: true })
        return
      }
      if (kept || numbers.some(n => answers?.get(n)?.state === 'proven')) {
        if (!(await deps.settle(cancel.id, token, { state: 'picked_up', ...(owner(cancel) ? { owner_pickup: true } : {}), done_at: at, last_error: 'the courier has the parcel: not cancelled' }))) return
        run.pickedUp++
        await deps.record(cancel.id, 'cancel.kept', what)
        if (owner(cancel)) { await pickup(cancel); return }
        // Re-check 7, item 2: the request took these numbers off the slip, so Loupe's hand list refuses them; until a guarded write
        // can put them back (a migration), the owner is told exactly what to do, naming a booking a replacement page made.
        const kept = rows.filter(row => row.state === 'picked_up').map(row => row.number), left = [...new Set([...kept, ...numbers])], many = left.length > 1
        // Partner round 6: a parcel only partly with the courier (a box not proven, or not read) is never told to be fulfilled.
        const away = left.filter(n => kept.includes(n) || answers?.get(n)?.state === 'proven'), here = left.filter(n => !away.includes(n)), why = `Why it was to be cancelled: ${WHY[cancel.reason]}.`
        const key = `picked_up_while_cancelling:${cancel.courier}:${cancel.order_number}:not_sent`
        if (here.length) {
          await deps.alert({ kind: 'picked_up_while_cancelling', key, headline: away.length === 1 && here.length === 1 ? `One box of Qimati${cancel.order_number} is with ${cancel.courier} (${away[0]}), the other is not (${here[0]}).` : `Some boxes of Qimati${cancel.order_number} are with ${cancel.courier} (${away.join(', ')}), the others are not (${here.join(', ')}).`, lines: ['Nothing was cancelled.', why, 'Ask the owner.'], orders: [cancel.order_number] })
          return
        }
        const unused = (deps.liveOf ? await deps.liveOf(cancel.order_id).catch(() => []) : []).filter(n => !left.includes(n))
        await deps.alert({ kind: 'picked_up_while_cancelling', key, headline: `Qimati${cancel.order_number}'s parcel is already with ${cancel.courier} on ${left.join(', ')} (${many ? 'the labels that left' : 'the label that left'}).`,
          lines: [`${many ? 'Their cancels were' : 'Its cancel was'} not sent.`, why,
            cancel.reason === 'address' || cancel.reason === 'courier' ? `Verify the original label and contents against Shopify.${unused.length ? ` Keep ${unused.join(', ')} back for review.` : ''} Do not cancel or resend.` : 'Ask the owner.'], orders: [cancel.order_number] })
        return
      }
      // Sent in Shopify since the cancel was queued: never cancelled. Shopify not read: nothing is sent, asked again.
      const sent = deps.sent && cancel.reason !== 'owner' ? await deps.sent(cancel.order_id, numbers).catch(() => null) : false
      if (sent !== false) {
        if (!(await deps.settle(cancel.id, token, sent ? { state: 'picked_up', done_at: at, last_error: 'sent in Shopify: not cancelled' } : { state: 'due', next_try_at: new Date(now.getTime() + RETRY_MS).toISOString(), last_error: 'Shopify could not be read: not sent' }))) return
        if (sent) { run.pickedUp++; await deps.record(cancel.id, 'cancel.kept', what) } else run.retried++
        await deps.alert(notCancelled(cancel.order_number, cancel.courier, numbers, cancel.reason, sent, now))
        return
      }
    }
    let error: string
    try {
      if (!courier) throw new Error(`${cancel.courier} is not set up in Loupe, so the number cannot be cancelled from here.`)
      if (!cancel.done_at) {
        await courier.cancel(cancel.number, evidenceFor(cancel))
        await deps.record(cancel.id, 'cancel.done', what)
      }
    } catch (cause) { error = why(cause); await refused(cancel, error, cause instanceof CourierError && cause.kind === 'order'); return }
    // Point 23: cancelled at the courier; one read says whether the parcel had already left.
    const reads = cancel.track_tries + 1, read = await courier!.track([cancel.number], evidenceFor(cancel)).then(found => { const one = found.get(cancel.number); return one && one.state !== 'unknown' ? one : `no status (${one?.raw ?? 'not in the answer'})` }, (cause: unknown) => why(cause)) // an unknown read is not read (flow-j, 8 Dec): never "picked up"
    if (typeof read === 'string' || read.state === 'booked') {
      const last = reads >= TRACK_READS
      if (await deps.settle(cancel.id, token, { state: last ? 'gave_up' : 'tracking', done_at: cancel.done_at ?? at, track_tries: reads, last_error: `tracking not read: ${typeof read === 'string' ? read : 'still booked'}`, ...(last ? {} : { next_try_at: new Date(now.getTime() + RETRY_MS).toISOString() }) })) {
        if (!last) run.retried++
        else {
          run.gaveUp++
          await deps.alert({kind: 'cancel_failed', key: `unconfirmed:${cancel.courier}:${cancel.number}`, orders: [cancel.order_number],
            headline: `Qimati${cancel.order_number}: ${cancel.courier} has not confirmed cancellation of ${cancel.number}.`,
            lines: ['Check with the courier. No replacement until the original is accounted for.']})
        }
      }
      return
    }
    const left = read.state !== 'cancelled'
    if (!(await deps.settle(cancel.id, token, { state: left ? 'picked_up' : 'done', done_at: cancel.done_at ?? at, track_tries: reads, last_error: null,
      ...(owner(cancel) && left ? { owner_pickup: true } : {}) }))) return
    run.done++
    if (!left) return
    run.pickedUp++
    await deps.record(cancel.id, 'cancel.left', { ...what, tracked: read.state, raw: read.raw })
    if (owner(cancel)) { await pickup(cancel); return }
    await deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} cancelled ${cancel.number} (Qimati${cancel.order_number}), but its parcel reads "${read.raw}": it may have left with a cancelled number.`, lines: [`Why it was cancelled: ${cancel.reason}.`, 'Check the parcel with the courier; Loupe does nothing more.'], orders: [cancel.order_number] })
  }

  async function refused(cancel: NumberCancel, error: string, refusedByCourier: boolean): Promise<void> {
    const evidence = owner(cancel) && (refusedByCourier || cancel.owner_pickup) ? { owner_pickup: true as const } : {}
    const courier = deps.couriers[cancel.courier]
    const at = now.toISOString(), what = { order: cancel.order_number, courier: cancel.courier, number: cancel.number, reason: cancel.reason, tries: cancel.tries }
    // R4.3: refused. Has the courier got the parcel? Then the owner is told once and Loupe does nothing more.
    const state = courier ? await courier.track([cancel.number], evidenceFor(cancel)).then(found => found.get(cancel.number)?.state, () => undefined) : undefined
    // review-b N5: a refusal of a number the courier reads as cancelled (a second send, or a cancel done by hand) is done.
    if (state === 'cancelled') {
      if (await deps.settle(cancel.id, token, { ...evidence, state: 'done', last_error: error, done_at: at })) { run.done++; await deps.record(cancel.id, 'cancel.done', { ...what, note: `refused (${error}), already cancelled` }) }
      return
    }
    if (state === 'picked_up' || state === 'delivered' || state === 'returned') {
      if (!(await deps.settle(cancel.id, token, { state: 'picked_up', last_error: error, done_at: at }))) return
      run.pickedUp++
      await deps.record(cancel.id, 'cancel.picked_up', { ...what, error, tracked: state })
      if (owner(cancel)) { await pickup(cancel); return }
      await deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} has picked up Qimati${cancel.order_number}'s parcel, but its number ${cancel.number} was meant to be cancelled.`, lines: [`Why it was cancelled: ${cancel.reason}.`, `The courier said: ${error}`, 'Loupe does nothing more; check the parcel with the courier.'], orders: [cancel.order_number] })
      return
    }
    // D215 re-check 7: every attempt inside a departure window is held (no send), so a row requested before the
    // last 09:00 and still due after it was released then: its 2 hours of refusals run from that 09:00 (no column needed).
    if (now.getTime() - Math.max(Date.parse(cancel.created_at), lastMorning(now)) >= GIVE_UP_MS) {
      if (!(await deps.settle(cancel.id, token, { ...evidence, state: 'gave_up', last_error: error, done_at: at }))) return
      run.gaveUp++
      await deps.record(cancel.id, 'cancel.gave_up', { ...what, error })
      if (evidence.owner_pickup) { await pickup(cancel); return }
      await deps.alert({ kind: 'cancel_failed', key: `cancel_failed:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} would not cancel ${cancel.number} (Qimati${cancel.order_number}) for 2 hours.`, lines: [`Why it was cancelled: ${cancel.reason}.`, `The courier said: ${error}`, 'Verify custody with the courier before any change. Loupe has stopped trying.'], orders: [cancel.order_number] })
      return
    }
    if (await deps.settle(cancel.id, token, { ...evidence, state: 'due', next_try_at: new Date(now.getTime() + RETRY_MS).toISOString(), last_error: error })) { run.retried++; await deps.record(cancel.id, 'cancel.refused', { ...what, error }) }
  }
}

/** The cancel queue in Supabase, for the cron route. */
export function supabaseCancelDeps(couriers: Couriers, alert: CancelDeps['alert']): CancelDeps {
  const read = custodyReader(8_000)
  return {
    couriers, alert, newToken: randomUUID, sent: sentInShopify,
    proof: (courier: CourierId, numbers: readonly string[], booked = new Map()): Promise<Map<string, Picked>> => read(courier, numbers, booked, Date.now() + 10_000),
    orderCancels: async (orderId: string) => {
      const { data, error } = await supabaseServer().from('number_cancels').select('number,state,done_at').eq('shop_domain', shop()).eq('order_id', orderId)
      if (error) throw new Error('The cancels could not be read.')
      return (data ?? []) as { number: string; state: CancelState; done_at: string | null }[]
    },
    liveOf: async (orderId: string) => {
      const { data, error } = await supabaseServer().from('slip_prints').select('strip').eq('shop_domain', shop()).eq('order_id', orderId).limit(1)
      if (error) throw new Error('The slip row could not be read.')
      const strip = ((data ?? [])[0] as { strip?: SlipStrip } | undefined)?.strip
      return strip ? liveNumbers(strip).map(n => n.number) : []
    },
    booked: async (numbers: readonly string[]) => {
      const { data, error } = await supabaseServer().from('slip_pages').select('booked_number,printed_at').eq('shop_domain', shop()).in('booked_number', [...numbers]).not('printed_at', 'is', null)
      if (error) throw new Error('The slip pages could not be read.')
      const out = new Map<string, string>()
      for (const page of (data ?? []) as { booked_number: string; printed_at: string }[]) if (!out.has(page.booked_number) || Date.parse(page.printed_at) < Date.parse(out.get(page.booked_number)!)) out.set(page.booked_number, page.printed_at)
      return out
    },
    claim: async (token, limit) => {
      const { data, error } = await supabaseServer().rpc('flow_claim_cancels', { p_shop: shop(), p_token: token, p_lease_seconds: 120, p_limit: limit })
      if (error) throw new Error('The cancels due could not be read.')
      return ((data ?? []) as NumberCancel[]).map(row => ({ ...row }))
    },
    settle: async (id, token, fields) => {
      const { data, error } = await supabaseServer().from('number_cancels').update({ ...fields, lease_token: null, lease_until: null }).eq('id', id).eq('lease_token', token).select('id')
      if (error) { console.error('number cancel not settled', id, error.message); return false }
      return (data ?? []).length === 1
    },
    record: (cancelId, event, detail) => record(cancelId, event, detail, 'loupe'),
  }
}
