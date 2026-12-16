import { istDay } from '@/lib/flow/day'
import { ACTOR, PHOTO_ACTOR, STATE_KEY, type AutoMode, type AutoState } from './auto'
import { SENDS, type ScanKind } from './scan-plan'

/**
 * The owner's evening note on the courier-scan job (D217): moved out of auto.ts, which decides the fulfilments. 21:05 IST,
 * and 21:20 for a channel that did not take it; only in shadow or on.
 */
const DAY_MS = 86_400_000

/** One fulfilment event of the day as Dispatch wrote it (`dispatch.pushed`, `.failed`, `.by_hand`), or `auto.would_fulfil`. */
export interface DayEvent { event: string; actor: string | null; detail: Record<string, unknown> }
export interface ReportFacts { day: string; mode: 'shadow' | 'on'; now: Date; events: readonly DayEvent[]; state: Partial<AutoState> | null; held: number | null; alerts: readonly { headline: string; orders: number[] }[] }
type Source = 'courier' | 'photo' | 'hand' | 'would'
const CARRIERS: readonly [string, string][] = [['DTDC', 'DTDC'], ['Delhivery', 'Delhivery'], ['Tirupati Courier', 'Tirupati'], ['India Post', 'India Post'], ['By hand', 'By hand']]
const WORDS: Record<Source, string> = { courier: 'by the courier\'s scan', photo: 'by photo', hand: 'by hand or scan', would: 'the courier\'s scan would have sent' }
const listed = (items: readonly string[], most = 8) => `${items.slice(0, most).join(', ')}${items.length > most ? ` and ${items.length - most} more` : ''}`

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
  const boxes = Object.entries(f.state?.numbers ?? {}).filter(([, entry]) => entry.decision === 'wait' && entry.boxes?.length).map(([number, entry]) => `${number} (${entry.boxes!.join(', ')} not scanned)`)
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
  if (!lines.length) lines.push('Nothing was fulfilled today and nothing waits.')
  const date = new Date(`${f.day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return { headline: f.mode === 'on' ? `Day report ${date}: ${total('courier')} orders fulfilled from the courier's scan.` : `Day report ${date} (trial): the courier's scan would have fulfilled ${total('would')} orders.`, lines }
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
const SETTLED: ReadonlySet<string> = new Set(['sent', 'held', 'off', 'failed'])
/** 21:05 IST, and 21:20 for a channel that did not take it; only in shadow or on. `auto:report:<day>` keeps each channel's
 * outcome, written after the send (review 7). */
export async function sendDayReport(now: Date, deps: ReportDeps): Promise<Record<string, unknown>> {
  const day = istDay(now)
  if (deps.mode === 'off') return { mode: 'off', day }
  const key = `auto:report:${day}`, before = ((await deps.state(key)) as { channels?: Partial<Record<ReportChannel, string>> } | null)?.channels ?? {}
  const due = (['owner', 'team'] as const).filter(channel => !SETTLED.has(before[channel] ?? ''))
  if (!due.length) return { mode: deps.mode, day, sent: 'already' }
  const since = new Date(`${day}T00:00:00+05:30`).toISOString()
  const [events, state, held, alerts] = await Promise.all([deps.events(since), deps.state(STATE_KEY), deps.held(day), deps.alerts(since)])
  const report = dayReport({ day, mode: deps.mode, now, events, state: state as Partial<AutoState> | null, held, alerts })
  const channels = { ...before, ...await deps.send(report, `day_report:${day}`, due) }
  await deps.save(key, { at: now.toISOString(), channels })
  await deps.record('auto.day_report', { day, ...report, channels }, ACTOR)
  return { mode: deps.mode, day, ...report, channels }
}
