import { istDay } from '@/lib/flow/day'
import { ACTOR, PHOTO_ACTOR, STATE_KEY, type AutoMode, type AutoState } from './auto'
import { DELHIVERY_WAYBILL } from './carrier'
import { SENDS, type ScanKind } from './scan-plan'

/**
 * The owner's evening note on the courier-scan job (D217): moved out of auto.ts, which decides the fulfilments. 21:05 IST,
 * and 21:20 for a channel that did not take it; unless fulfilment checks are off.
 */
const DAY_MS = 86_400_000

/** One event of the day: a fulfilment as Dispatch wrote it (`dispatch.pushed`, `.failed`, `.by_hand`), or the job's own
 * (`auto.would_fulfil`, `auto.skipped`, `auto.after_staff`). */
export interface DayEvent { event: string; actor: string | null; detail: Record<string, unknown> }
export const DAY_EVENTS: readonly string[] = ['dispatch.pushed', 'dispatch.failed', 'dispatch.by_hand', 'auto.would_fulfil', 'auto.skipped', 'auto.after_staff']
export interface ReportFacts { day: string; mode: Exclude<AutoMode, 'off'>; now: Date; events: readonly DayEvent[]; state: Partial<AutoState> | null; held: number | null; alerts: readonly { headline: string; orders: number[] }[] }
type Source = 'courier' | 'photo' | 'hand' | 'would'
const CARRIERS: readonly [string, string][] = [['DTDC', 'DTDC'], ['Delhivery', 'Delhivery'], ['Tirupati Courier', 'Tirupati'], ['India Post', 'India Post'], ['By hand', 'By hand']]
const WORDS: Record<Source, string> = { courier: 'by the courier\'s scan', photo: 'by photo', hand: 'by hand or scan', would: 'the courier\'s scan would have sent' }
const listed = (items: readonly string[], most = 8) => `${items.slice(0, most).join(', ')}${items.length > most ? ` and ${items.length - most} more` : ''}`

/** The shadow trial of one day (lead, 16 Dec), by tracking number, order numbers only. "Staff" is anyone but the job: the
 * scan, the list, a photo, or Shopify admin (no Dispatch event; the job saw it sent). `agree`: the job would send it and
 * staff sent the same number (`differ`: with other orders than the job's); `jobOnly`: the job would send it, staff did not;
 * `refused`: staff sent it, the job would not, by reason; `nobody`: the courier has it (a proof) and nobody sent it;
 * `unseen`: staff sent an X or Delhivery number and the job had no decision on it (no proof read yet, or never looked at). */
export interface Trial { agree: string[]; differ: string[]; jobOnly: string[]; refused: Record<string, string[]>; nobody: string[]; unseen: string[] }
/** A number the job reads: DTDC's X series and Delhivery's waybills; never the hand list's D, Tirupati or India Post. */
const covered = (number: string) => /^X[0-9A-Z]+$/.test(number) || DELHIVERY_WAYBILL.test(number)
const named = (orders: unknown): string[] => (Array.isArray(orders) ? orders : []).map(order => (typeof order === 'number' ? `Qimati${order}` : String(order))).sort()
/** The trial, pure, from the day's events and the job's state: the job would send a number when it ever decided so today (a
 * `would_fulfil`, or a clean check of a parcel staff had sent first); else its verdict on it, else its last reason. */
export function trialOf(events: readonly DayEvent[], state: Partial<AutoState> | null): Trial {
  const staff = new Map<string, Set<string>>(), job = new Map<string, { send?: string[]; reason?: string; proven: boolean; after?: true }>()
  const mine = (number: string) => { const one = job.get(number) ?? { proven: false }; job.set(number, one); return one }
  for (const e of events) {
    const number = String(e.detail.number ?? e.detail.tracking ?? '')
    if (!number) continue
    if (e.event === 'auto.would_fulfil') { const one = mine(number); one.send ??= named(e.detail.orders); one.proven = true }
    else if (e.event === 'auto.after_staff') { const one = mine(number); one.proven = true; one.after = true; if (e.detail.verdict === 'send') one.send ??= named(e.detail.orders); else one.reason = String(e.detail.verdict) }
    else if (e.event === 'auto.skipped') { const one = mine(number); one.reason = String(e.detail.reason); one.proven ||= !!e.detail.proof }
    else if ((e.event === 'dispatch.pushed' || e.event === 'dispatch.failed') && e.actor !== ACTOR) {
      for (const item of (Array.isArray(e.detail.orders) ? e.detail.orders : []) as { order?: unknown; kind?: unknown; status?: unknown }[]) {
        if (item?.status === 'fulfilled' && (item.kind === undefined || SENDS.includes(item.kind as ScanKind)) && typeof item.order === 'string') staff.set(number, (staff.get(number) ?? new Set()).add(item.order))
      }
    }
  }
  for (const [number, entry] of Object.entries(state?.numbers ?? {})) if (entry.proof) mine(number).proven = true
  const out: Trial = { agree: [], differ: [], jobOnly: [], refused: {}, nobody: [], unseen: [] }
  for (const number of [...new Set([...job.keys(), ...staff.keys()])].sort()) {
    // Judged after the fact (`after_staff`), someone had sent it: with no Dispatch event, in Shopify admin (re-check 4, defect 3).
    const one = job.get(number), sent = staff.get(number) ?? (one?.after ? new Set<string>() : undefined)
    if (one?.send && sent) { out.agree.push(number); if (sent.size && one.send.join() !== [...sent].sort().join()) out.differ.push(`${number} (job ${one.send.join(' ')}; staff ${[...sent].sort().join(' ')})`) }
    else if (one?.send) out.jobOnly.push(number)
    else if (one?.reason && sent) (out.refused[one.reason] ??= []).push(number)
    if (one?.proven && !sent) out.nobody.push(number)
    if (sent && !one?.send && !one?.reason && covered(number)) out.unseen.push(number)
  }
  return out
}
/** The trial's lines in the 21:05 note (shadow). The full lists: scripts/auto-trial.ts. */
export function trialLines(t: Trial): string[] {
  const reasons = Object.entries(t.refused).sort(([a], [b]) => a.localeCompare(b)), refused = reasons.reduce((sum, [, numbers]) => sum + numbers.length, 0)
  return [
    `Trial: the courier's scan would have sent ${t.agree.length + t.jobOnly.length}; staff sent ${t.agree.length} of them with the same number.`,
    ...(t.differ.length ? [`With other orders than the job's: ${t.differ.length} (${listed(t.differ, 3)}).`] : []),
    `Would have sent, staff did not: ${t.jobOnly.length}${t.jobOnly.length ? ` (${listed(t.jobOnly)})` : ''}.`,
    `Staff sent, the courier's scan would not: ${refused}${refused ? ` (${reasons.map(([reason, numbers]) => `${reason} ${numbers.length}`).join(', ')})` : ''}.`,
    `With the courier, sent by nobody: ${t.nobody.length}${t.nobody.length ? ` (${listed(t.nobody)})` : ''}.`,
    `Staff sent, no courier scan read by the job yet: ${t.unseen.length}.`,
  ]
}

/** The owner's evening note, pure: by courier, what left and how, what still waits for its courier's scan, held, and the
 * alerts of the day not resolved. Order numbers and tracking numbers only. */
export function dayReport(f: ReportFacts): { headline: string; lines: string[] } {
  const sent = new Map<string, Record<Source, Set<string>>>()
  const add = (carrier: string, source: Source, order: unknown) => {
    if (typeof order !== 'string' || !order) return
    const one = sent.get(carrier) ?? { courier: new Set(), photo: new Set(), hand: new Set(), would: new Set() }
    one[source].add(order); sent.set(carrier, one)
  }
  for (const e of f.events) {
    const orders = (Array.isArray(e.detail.orders) ? e.detail.orders : []) as unknown[]
    if (e.event === 'auto.would_fulfil') { for (const order of orders) add(String(e.detail.courier ?? ''), 'would', order); continue }
    const source: Source = e.actor === ACTOR ? 'courier' : e.actor === PHOTO_ACTOR ? 'photo' : 'hand'
    for (const item of orders as { order?: unknown; kind?: unknown; status?: unknown; outcome?: unknown }[]) {
      const went = e.event === 'dispatch.by_hand' ? item?.outcome === 'fulfilled' : item?.status === 'fulfilled' && (item.kind === undefined || SENDS.includes(item.kind as ScanKind))
      if (went) add(e.event === 'dispatch.by_hand' ? 'By hand' : String(e.detail.carrier ?? 'Other'), source, item.order)
    }
  }
  const total = (source: Source) => [...sent.values()].reduce((sum, one) => sum + one[source].size, 0)
  const lines: string[] = []
  for (const [carrier, name] of [...CARRIERS, ...[...sent.keys()].filter(key => !CARRIERS.some(([known]) => known === key)).map(key => [key, key] as [string, string])]) {
    const one = sent.get(carrier)
    // A hand-over (R6.5) is its own carrier: its count alone says it.
    const parts = one ? (['courier', 'photo', 'hand', 'would'] as const).filter(source => one[source].size).map(source => (source === 'would' ? `${WORDS.would} ${one.would.size}` : carrier === 'By hand' ? `${one[source].size}` : `${one[source].size} ${WORDS[source]}`)) : []
    if (parts.length) lines.push(`${name}: ${parts.join(', ')}.`)
  }
  // A number decided `wait` with a proof is picked up and goes at the next run (the run's time ran out, or it changed).
  const waiting = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => entry.decision === 'wait' && !entry.proof && !entry.boxes?.length)
  for (const courier of ['DTDC', 'Delhivery'] as const) {
    const mine = waiting.filter(([, entry]) => entry.courier === courier).map(([number]) => number)
    if (mine.length) lines.push(`Waiting for ${courier}'s scan: ${mine.length} (${listed(mine)}).`)
  }
  // A parcel of boxes with a scan on some and not all (partner round 4, failure 7).
  const boxes = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => (entry.decision === 'wait' || entry.decision === 'unread') && entry.boxes?.length).map(([number, entry]) => `${number} (${entry.boxes!.join(', ')} not scanned)`)
  if (boxes.length) lines.push(`Waiting for a box's scan: ${boxes.length} (${listed(boxes, 5)}).`)
  const pending = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => entry.decision === 'wait' && entry.proof).map(([number]) => number)
  if (pending.length) lines.push(`Picked up, to be fulfilled at the next run: ${pending.length} (${listed(pending)}).`)
  for (const courier of ['DTDC', 'Delhivery'] as const) {
    const unread = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => entry.decision === 'unread' && entry.courier === courier).map(([number]) => number)
    if (unread.length) lines.push(`Could not be read from ${courier}: ${unread.length} (${listed(unread)}).`)
  }
  const failed = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => entry.decision === 'error').map(([number]) => number)
  if (failed.length) lines.push(`Could not be fulfilled (error): ${failed.length} (${listed(failed)}).`)
  const old = waiting.filter(([, entry]) => f.now.getTime() - Date.parse(entry.booked) > DAY_MS).map(([number, entry]) => `${number} Qimati${entry.orders[0]}`)
  if (old.length) lines.push(`No courier scan for more than a day: ${old.length} (${listed(old, 5)}).`)
  if (f.held !== null) lines.push(`Held: ${f.held}.`)
  if (f.alerts.length) lines.push(`Alerts from today still open: ${f.alerts.length} (${listed([...new Set(f.alerts.flatMap(alert => alert.orders))].map(order => `Qimati${order}`))}).`)
  if (f.mode === 'shadow') lines.push(...trialLines(trialOf(f.events, f.state)))
  if (!lines.length) lines.push('Nothing was fulfilled today and nothing waits.')
  const date = new Date(`${f.day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  if (f.mode === 'pilot') return { headline: `DTDC X pilot · ${date} · ${total('courier')} orders fulfilled automatically.`, lines }
  return { headline: f.mode === 'on' ? `Day report ${date}: ${total('courier')} orders fulfilled from the courier's scan${total('photo') ? ` and ${total('photo')} from the parcel photos` : ''}.` : `Day report ${date} (trial): the courier's scan would have fulfilled ${total('would')} orders.`, lines }
}

export type ReportChannel = 'owner' | 'team'
export interface ReportDeps {
  mode: AutoMode
  /** Today's fulfilment events (see DayEvent), from `since`. */
  events(since: string): Promise<DayEvent[]>
  state(key: string): Promise<unknown>
  save(key: string, value: unknown): Promise<void>
  /** Held orders of today's window (R8.1), or null when it could not be read. */
  held(day: string): Promise<number | null>
  /** Alerts raised since `since` and not resolved. */
  alerts(since: string): Promise<{ headline: string; orders: number[] }[]>
  /** To these of the owner's bot and the team's WhatsApp door; each one's outcome (sent, held, waiting, off, failed). */
  send(report: { headline: string; lines: string[] }, key: string, channels: readonly ReportChannel[]): Promise<Partial<Record<ReportChannel, string>>>
  record(event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
/** A channel that took the report, or never will (not set up, refused for good); `waiting` goes again at the next run. */
const CHANNELS: Readonly<Record<Exclude<AutoMode, 'off'>, readonly ReportChannel[]>> = { shadow: ['owner', 'team'], pilot: ['owner', 'team'], on: ['owner', 'team'] }
/** D230: the job fulfils until 23:50 now, so each report counts from the last one (21:05 the evening before), and none is left out. */
const AFTER_REPORT_MS = (24 * 60 - (21 * 60 + 5)) * 60_000
/** 21:05 IST, and 21:20 for a channel that did not take it; unless fulfilment checks are off. `auto:report:<day>` keeps each channel's
 * outcome, written after the send (review 7). */
export async function sendDayReport(now: Date, deps: ReportDeps): Promise<Record<string, unknown>> {
  const day = istDay(now)
  if (deps.mode === 'off') return { mode: 'off', day }
  const key = `auto:report:${day}`, before = ((await deps.state(key)) as { channels?: Partial<Record<ReportChannel, string>> } | null)?.channels ?? {}
  const due = CHANNELS[deps.mode].filter(channel => before[channel] !== 'sent' && !(channel === 'owner' && before.owner === 'off'))
  if (!due.length) return { mode: deps.mode, day, sent: 'already' }
  const since = new Date(`${day}T00:00:00+05:30`).toISOString()
  const [events, state, held, alerts] = await Promise.all([deps.events(new Date(Date.parse(since) - AFTER_REPORT_MS).toISOString()), deps.state(STATE_KEY), deps.held(day), deps.alerts(since)])
  const report = dayReport({ day, mode: deps.mode, now, events, state: state as Partial<AutoState> | null, held, alerts })
  const channels = { ...before, ...await deps.send(report, `day_report:${day}`, due) }
  await deps.save(key, { at: now.toISOString(), channels })
  await deps.record('auto.day_report', { day, ...report, channels }, ACTOR)
  return { mode: deps.mode, day, ...report, channels }
}
