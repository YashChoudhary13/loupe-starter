import type { CourierId } from '@/lib/couriers/types'
import { CUTOFF_IST, istMinutes } from '@/lib/slips/auto'
import { bulky } from '@/lib/slips/bags'
import { personKey } from '@/lib/slips/club'
import { holdReason, mayTravel, PAID, type HoldFacts } from '@/lib/slips/plan'
import type { Mark, SlipOrder, SlipStrip } from '@/lib/slips/types'
import { guardStops } from './owner-stop'
import { istDay, windowDay } from './day'
import { addressHash, assignedNumber, lineChanges, liveNumbers, slipLines, type HeldNumber, type StoredLine } from './numbers'
import { cancelledUnsent, handCourier, openOrder, paperTravellers } from './summary'
import type { AlertInput, CancelReason, PageDetail } from './types'

/**
 * The watcher's rules (D195, order-flow design §2.5): what Loupe does when an order changes after its slip printed.
 * Pure: the slip row as stored, the order as Shopify has it now, the clock. It reads state, never events, so a missed or
 * doubled tick heals: run it again on the state its own actions left and it answers nothing new. It never books, never
 * fulfils, never lifts a hold (R4.4); it cancels numbers, queues pages and raises alerts.
 */

/** A fulfilment as Shopify has it; `tracking` as the scan reads it (D191). */
export interface FlowFulfilment { id: string; status: string; createdAt: string; tracking: readonly { company: string | null; number: string | null }[] }
/** An order read fresh for the watcher: the slip read plus what says it was cancelled or sent. */
export type FlowOrder = SlipOrder & { cancelledAt: string | null; closed: boolean; fulfillments: readonly FlowFulfilment[] }
/** A slip row whose `strip.ridesOn.order` is this order: an order travelling on this order's number. `order` is it as
 * Shopify has it now (the watcher reads riders with their carrying row); null when Shopify did not return it. */
export interface Rider { order_id: string; order_number: number; held_at: string | null; order?: FlowOrder | null }
/** H4 (lead): a row its slip names (`with`), with that row's own slip, when this row's slip is numbered by hand. */
export interface Traveller extends Rider { mark: Mark | 'BASELINE'; strip: SlipStrip }
/** The slip row as the watcher reads it (`slip_prints` with the order-flow columns of §2.9), with its riders, and for a
 * rider the numbers cancelled on the slip of the order it rides on. */
export interface WatchRow {
  id: string; order_id: string; order_name: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip; printed_at: string; window_day?: string | null
  held_at: string | null; address_key: string | null; lines: readonly StoredLine[] | null; riders?: readonly Rider[]; parcelCancelled?: readonly string[]
  settled_at?: string | null
  travellers?: readonly Traveller[]
  /** D215: when the page that booked each live number printed, read only with AUTO_FULFIL on; a number not in it never waits. */
  booked?: Readonly<Record<string, string>>
  /** Ruling 5 (owner, 16 Dec): for a rider, the order numbers of every order of its parcel, its carrier and every rider, itself too. */
  parcelOrders?: readonly number[]
}
/** `compareFrom`: the watcher's first tick (older fulfilments are not compared). `officeClosed`: the office PC has not
 * printed by itself since the last 4:30 pm (R4.8's window, `officeClosed()`). `added`: the orders with an `added` page
 * still to print, read once a tick (ED); unread, no edited flag is cleared. `autoFulfil` (D215): `serverEnv.autoFulfil` is
 * `on`, read by the watcher; only then does the late-hold guard act. */
export interface WatchContext { compareFrom: string; officeClosed: boolean; added?: ReadonlySet<string>; autoFulfil?: boolean }
export type Action =
  | { do: 'cancel'; courier: CourierId; number: string; reason: CancelReason }
  | { do: 'drop'; reason: string }
  /** `order`: another order's page (a rider's); absent = this row's order. */
  | { do: 'queue'; kind: 'released' | 'address' | 'added' | 'club' | 'courier'; detail?: PageDetail; order?: { id: string; number: number } }
  | { do: 'alert'; alert: AlertInput }
  | { do: 'held'; at: string }
  | { do: 'settle'; at: string }
  /** ED (lead): `strip.edited` set (true) or removed (false). */
  | { do: 'edited'; on: boolean }
  /** D215 (review, defect 1): a late hold's wait has ended: the watcher asks the courier (P3's strict proof) before any cancel,
   * about every live number of the order at once (seam B: its boxes are one parcel). */
  | { do: 'ask'; courier: CourierId; numbers: string[] }

/** Held, one definition everywhere (RULES §0): the packing list's hold rule, or not fully paid (R1.3). '' = not held. */
export function heldReason(o: HoldFacts & Pick<SlipOrder, 'financialStatus'>): string {
  const unpaid = PAID.has(o.financialStatus) ? '' : `not fully paid (${o.financialStatus.replace(/_/g, ' ').toLowerCase()})`
  return [holdReason(o), unpaid].filter(Boolean).join('; ')
}
// One body for the writer (B) and every reader (the watcher, the doors): `numbers.ts`.
export { addressHash, lineChanges, slipLines, type StoredLine }

const GONE = new Set(['REFUNDED', 'VOIDED'])
const active = (f: FlowFulfilment) => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status)
const clean = (number: string | null | undefined): string => (number ?? '').replace(/\s+/g, '').toUpperCase()
const courierName = (strip: SlipStrip): string => (strip.carrier === 'Speed Post' ? 'India Post' : strip.carrier ?? 'no courier chosen')
const gone = (o: FlowOrder) => !!o.cancelledAt || GONE.has(o.financialStatus)
/** Ruling 5: the newest order of a parcel goes: In progress, not held, not cancelled, not sent. */
const leaves = (o: FlowOrder) => !gone(o) && !heldReason(o) && o.fulfillmentStatus !== 'FULFILLED' && o.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')
/** Fulfilments made at or after `from`: a part fulfilment from before the slip printed is not this parcel leaving. */
const sentSince = (o: FlowOrder, from: number) => o.fulfillments.filter(f => active(f) && Date.parse(f.createdAt) >= from)

/** R4.8's window: from 4:30 pm until the office PC prints by itself again, that is until a print made before 4:30 pm
 * IST on a later day than the last cutoff. A print by the button in the evening does not end it. */
export function officeClosed(now: Date, lastPrintAt: string | null): boolean {
  const cutoff = new Date(now)
  cutoff.setUTCHours(0, CUTOFF_IST - 330, 0, 0) // 16:30 IST is 11:00 UTC
  if (cutoff > now) cutoff.setUTCDate(cutoff.getUTCDate() - 1)
  return !(lastPrintAt && new Date(lastPrintAt) > cutoff && istMinutes(new Date(lastPrintAt)) < CUTOFF_IST)
}

/** D215, the departure window (partner round 4): from these IST times until 09:00 the next morning a courier may hold any parcel
 * printed before. The owner (16 Dec): Delhivery picks up between 11:00 and 14:00, so 10:45; the DTDC partner once came between
 * 15:30 and 16:00, so 15:00 stays. There is never a pickup on Sunday: no window opens that day (`pickupDay`). */
export const DTDC_WINDOW_FROM = 15 * 60, DELHIVERY_WINDOW_FROM = 10 * 60 + 45
const PICKUP_FROM: Readonly<Record<CourierId, { at: number; say: string }>> = { DTDC: { at: DTDC_WINDOW_FROM, say: '3:00 pm' }, Delhivery: { at: DELHIVERY_WINDOW_FROM, say: '10:45 am' } }
const MORNING_IST = 9 * 60 // the 09:00 morning check
const DAY_MS = 86_400_000
const istAt = (day: string, minutes: number): number => Date.parse(`${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00+05:30`)
/** A courier may come that IST day: every day but Sunday (owner, 16 Dec). */
export const pickupDay = (day: string): boolean => new Date(`${day}T12:00:00+05:30`).getUTCDay() !== 0
/** D215 seam C (partner review 3, failure 3): an automatic cancel, asked `now`, of a number whose page printed at `printedAt`: in a
 * night after a pickup the parcel could have gone with, it waits for the 09:00 returned; outside every window, a parcel on paper
 * before the last window that opened closed is asked about first ('ask': by day after such a night, and since no window opens
 * on a Sunday, from Sunday's pickup time to Monday's); null: never exposed to a pickup, as today. */
export function lateCancel(courier: CourierId, printedAt: string | undefined, now: Date): Date | 'ask' | null {
  const late = lateHold(courier, printedAt, now)
  if (late) return late
  let closed = lastMorning(now) // the 09:00 that closed the last window that opened: the window of a Sunday never did
  while (!pickupDay(istDay(new Date(closed - DAY_MS)))) closed -= DAY_MS
  return printedAt === undefined || Date.parse(printedAt) < closed ? 'ask' : null
}
/** The most recent 09:00 IST at or before `now` (epoch ms): where every departure window ends. */
export const lastMorning = (now: Date): number => { const today = istAt(istDay(now), MORNING_IST); return now.getTime() >= today ? today : today - DAY_MS }
/** The words of a page whose cancel `requestCancel` holds back (seam C). */
export const WAITS = { morning: 'Changed after the pickup time. Waits for the courier\'s morning status (from 9:00 am).', unread: 'Waits for the courier\'s status. Loupe asks again by itself.' } as const
/** D215: a hold or change first seen (`seen`) inside the departure window, on a number whose page printed before it (`printedAt`,
 * when the page that booked it printed; none known is protected, round 4), may find the parcel with the courier: its cancel waits
 * until the next 09:00, the moment returned. null: R4.1, cancelled at once; no window opens on a Sunday. */
export function lateHold(courier: CourierId, printedAt: string | undefined, seen: Date): Date | null {
  const minutes = istMinutes(seen)
  if ((minutes >= MORNING_IST && minutes < PICKUP_FROM[courier].at) || (printedAt !== undefined && Date.parse(printedAt) >= seen.getTime())) return null
  if (!pickupDay(istDay(minutes < MORNING_IST ? new Date(seen.getTime() - DAY_MS) : seen))) return null // the window would have opened on a Sunday
  return new Date(istAt(istDay(minutes < MORNING_IST ? seen : new Date(seen.getTime() + DAY_MS)), MORNING_IST))
}

/** R6.3: each fulfilment made since the slip printed and since the watcher started, against the number Loupe assigned.
 * One alert per fulfilment (H keys it); a number Loupe never assigned is the hand list's (D tracking, Tirupati) and is
 * fine; a number cancelled on this slip or on the slip of the order it rides on is dead. */
function compare(row: WatchRow, fresh: FlowOrder, from: number): Action[] {
  const assigned = clean(assignedNumber(row.strip)?.number)
  const fine = new Set([assigned, ...liveNumbers(row.strip).map(live => clean(live.number))].filter(Boolean))
  const cancelled = new Set([...(row.strip.tracking?.cancelled ?? []), ...(row.parcelCancelled ?? [])].map(clean))
  if (guardStops() && row.strip.ownerCancel) cancelled.add(clean(row.strip.ownerCancel.number))
  return sentSince(fresh, from).flatMap((f): Action[] => {
    const used = f.tracking.map(info => clean(info.number)).filter(Boolean)
    const dead = used.find(number => cancelled.has(number))
    const say = dead ? `was fulfilled with ${dead}, a cancelled number.`
      : !assigned || used.some(number => fine.has(number)) ? null
      : used.length ? `was fulfilled with ${used.join(', ')}; Loupe's number is ${assigned}.`
      : `was fulfilled without a tracking number; Loupe's number is ${assigned}.`
    return say ? [{ do: 'alert', alert: { kind: 'mismatch', key: `mismatch:${f.id}`, headline: `${row.order_name} ${say}`, orders: [row.order_number] } }] : []
  })
}

/** H4 and H4b (lead): a parcel numbered by hand has no number to wait for. When an order of it newly may not travel (a
 * hold, a balance due, a cancel), whoever it is on paper (the carrier, a traveller, or the order a `club` page waits for),
 * the order F's rule now names as the parcel's carrier gets a `club` page, unless the paper as printed names it already
 * (a page already waiting is not queued twice). B prints that page as the parcel's carrier. */
function handOver(row: WatchRow): Action[] {
  if (!handCourier(row.strip) || row.strip.ridesOn) return []
  // ASK 1 (lead): F reads what the hand list reads: the open orders, and the cancelled ones whose parcel has not left.
  const read = (row.travellers ?? []).filter(t => !!t.order && (openOrder(t.order) || cancelledUnsent(t.order)))
  const self: Traveller = { order_id: row.order_id, order_number: row.order_number, held_at: row.held_at, mark: row.mark, strip: row.strip }, slips = [self, ...read]
  // Twin, 8 Dec (R3.12): a part shipped before this slip printed does not take an order out of the parcel; one since does.
  const may = (t: Traveller) => t !== self && !!t.order && !gone(t.order) && !heldReason(t.order) && t.order.fulfillmentStatus !== 'FULFILLED' && !sentSince(t.order, Date.parse(row.printed_at)).length
  // The parcel's carrier: the oldest slip whose parcel holds this order, or this order's own when it carries one.
  const carrier = (travels: (t: Traveller) => boolean) => slips.filter(s => (s === self ? paperTravellers(s, slips, travels).length > 0 : paperTravellers(s, slips, travels).includes(self)))
    .sort((a, b) => a.order_number - b.order_number)[0]
  const printed = carrier(() => true), now = carrier(may)
  return now && now !== printed ? [{ do: 'queue', kind: 'club', order: { id: now.order_id, number: now.order_number } }] : []
}

/** ED (lead): the flag says the order's lines differ from the lines its last printed page wrote. Set in the pass that sees
 * it, ahead of any page queued for it; removed once they match and no `added` page waits (a stale one, which B drops at
 * print). A row from before B stored `lines` is never flagged. */
function edits(row: WatchRow, fresh: FlowOrder, ctx: WatchContext): Action[] {
  if (!row.lines) return []
  const changes = lineChanges(row.lines, slipLines(fresh)), differ = changes.added.length > 0 || changes.removed.length > 0, on = row.strip.edited === true
  return differ && !on ? [{ do: 'edited', on: true }] : !differ && on && ctx.added && !ctx.added.has(row.order_id) ? [{ do: 'edited', on: false }] : []
}

/** The design's table (§2.5), first match wins. Order inside each answer matters: the watcher applies the actions in
 * turn and stops at the first that fails, so a number is cancelled before anything else, and the row's own mark
 * (`held_at`, `settled_at`) is written last, after the work it stands for. */
export function react(row: WatchRow, fresh: FlowOrder, now: Date, ctx: WatchContext): Action[] {
  const stopped = guardStops() && row.strip.ownerCancel
  if (row.mark === 'BASELINE' && !stopped) return [] // printed before Loupe: no slip, no number of Loupe's
  const at = now.toISOString(), printed = Date.parse(row.printed_at)
  // At either first:10 boundary another hold or cancelled-X fulfilment could be hidden.
  if (stopped && (fresh.fulfillmentOrdersComplete === false || fresh.fulfillmentOrders.length >= 10 || fresh.fulfillments.length >= 10)) return []
  // A later Shopify edit can reverse fulfilment. Only compare new evidence, never reopen work.
  if (stopped && row.settled_at) return compare(row, fresh, Math.max(printed, Date.parse(ctx.compareFrom)))
  // The parcel has left (RULES §0): never cancel its number now; only check the number it left with.
  if (stopped && fresh.cancelledAt) return [{ do: 'drop', reason: 'cancelled' },
    ...compare(row, fresh, Math.max(printed, Date.parse(ctx.compareFrom))), { do: 'settle', at }]
  if (fresh.fulfillmentStatus === 'FULFILLED' || sentSince(fresh, printed).length) {
    const alerts = compare(row, fresh, Math.max(printed, Date.parse(ctx.compareFrom)))
    if (fresh.fulfillmentStatus !== 'FULFILLED') return alerts
    if (stopped) alerts.unshift({ do: 'drop', reason: 'fulfilled' })
    return [...alerts, { do: 'settle', at }]
  }
  if (stopped && gone(fresh)) return [{ do: 'drop', reason: 'cancelled' }]
  const live = liveNumbers(row.strip), riders = stopped ? [] : row.riders ?? []
  // A rider already fulfilled with this parcel's number (the Shopify app, one order at a time): the parcel has left too.
  const leftWith = new Set(riders.flatMap(r => (r.order ? sentSince(r.order, printed) : []).flatMap(f => f.tracking.map(info => clean(info.number)))))
  if (live.some(n => leftWith.has(clean(n.number)))) return gone(fresh) ? [{ do: 'drop', reason: 'cancelled' }, { do: 'settle', at }] : []
  const cancel = (reason: CancelReason): Action[] => live.map(({ courier, number }) => ({ do: 'cancel', courier, number, reason }))
  // Its riders must not wait on a number that goes (lead, D195): the oldest one still going gets a `club` page, which B
  // decides at print (it books, or rides again) and moves the other riders onto. Held riders wait for their release.
  const next = riders.filter(r => (r.order ? !gone(r.order) && !heldReason(r.order) && r.order.fulfillmentStatus !== 'FULFILLED' && !sentSince(r.order, printed).length : !r.held_at))
    .sort((a, b) => a.order_number - b.order_number)[0]
  const club: Action[] = next ? [{ do: 'queue', kind: 'club', order: { id: next.order_id, number: next.order_number } }] : []
  // R5.2. Settled only once no rider still going rides on it, so a rider cancelled before its page printed hands it on.
  // D215 partner round 5, item e: with AUTO_FULFIL on there is no hand-over scan to say "Cancelled, take its items out" (R7.7), so
  // a printed rider cancelled before it left is told at once, at any hour (inside the departure window with the line for a parcel gone).
  // Ruling 5 (c, owner, 16 Dec): no piece is taken out of a clubbed parcel, and a cancelled order's pieces must not ship: the whole parcel waits.
  const rides = !stopped && row.strip.ridesOn, told: Action[] = ctx.autoFulfil && rides && !live.length && cancelledUnsent(fresh) ? [{ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${windowDay(now)}:cancelled`, headline: `${row.order_name} was cancelled and is packed in Qimati${rides.order}'s parcel (${rides.number}).`, lines: ['Keep the whole parcel back.', ...(lateHold(rides.courier, undefined, now) ? ['If the parcel has already left, tell the owner.'] : []), 'Ask the owner.'], orders: [row.order_number] } }] : []
  if (gone(fresh)) return [...cancel('cancelled'), { do: 'drop', reason: 'cancelled' }, ...club, ...(cancelledUnsent(fresh) ? handOver(row) : []), ...told, ...(club.length ? [] : [{ do: 'settle', at } as Action])]
  if (heldReason(fresh)) { // R4.1, R3.8: a carrying order too; its riders wait with it
    // Ruling 5 (owner, 16 Dec 22:30), AUTO_FULFIL on: no piece is taken out of a clubbed parcel; its newest order (the highest order
    // number among its carrier and riders) decides for it all. An older order held while the newest goes is cancelled, told and
    // marked in nothing: the parcel goes complete, P3's job releasing that hold. A rider's parcel unknown: it is told as the newest.
    // Holds only (lead, 16 Dec): an order not fully paid does not ship (R1.3) and keeps the rules from before, the alerts too.
    const on = !stopped && row.strip.ridesOn, rider = !!on && !live.length, hold = !!holdReason(fresh) && PAID.has(fresh.financialStatus)
    const clubbed = !!ctx.autoFulfil && hold && (rider || (live.length > 0 && (riders.length > 0 || row.strip.with.length > 0)))
    const top = Math.max(...(rider ? row.parcelOrders ?? [row.order_number] : [row.order_number, ...riders.map(r => r.order_number)]))
    if (clubbed && top > row.order_number) {
      const newest = riders.find(r => r.order_number === top)?.order
      if (rider || (newest && leaves(newest))) return edits(row, fresh, ctx) // an older rider: the newest order's own row speaks
    }
    // D215: with AUTO_FULFIL on, a number whose own slip printed before the pickup time keeps its number until 09:00 the next
    // morning when the hold is first seen late (`lateHold`), as its parcel may be in the van; from then on, R4.1 as before.
    const seen = row.held_at ? new Date(row.held_at) : now
    const due = (n: HeldNumber) => (ctx.autoFulfil ? lateHold(n.courier, row.booked?.[n.number], seen) : null)
    const wait = (n: HeldNumber) => { const until = due(n); return until && now < until ? until : null }
    const late = live.filter(n => wait(n)), going = live.filter(n => !late.includes(n))
    // Review, defect 1: once that wait has ended the courier is asked first (`ask`), never cancelled blind.
    const out: Action[] = [...(going.some(n => due(n)) ? [{ do: 'ask', courier: going[0]!.courier, numbers: going.map(n => n.number) } as Action] : going.map(({ courier, number }): Action => ({ do: 'cancel', courier, number, reason: 'hold' }))), ...edits(row, fresh, ctx)] // ED: no page while held; once released, an Order edited page
    if (row.held_at) return out
    const numbers = (some: readonly HeldNumber[]) => some.map(n => `${n.courier} number ${n.number}`).join(', ')
    const cancelledWhen = () => `Its ${numbers(late)} is cancelled ${istDay(wait(late[0])!) === istDay(now) ? 'this' : 'tomorrow'} morning if the courier never scans it.`
    // Ruling 5 (a), D215 seam D: the newest order of a clubbed parcel held, switch on: told at once to the owner and the team, at any
    // hour (no hand-over scan now), to keep the whole parcel back; inside the departure window it may have left (round 4, item 5:
    // its release then waits for the morning read, so its hold mark stays and P3 leaves the parcel to a person). A carrier that is
    // not the newest says nothing: the newest's own row does.
    if (clubbed) {
      if (top <= row.order_number) {
        const number = rider ? on!.number : live[0].number, others = [...new Set([...row.strip.with.map(item => item.number), ...riders.map(r => r.order_number)])].filter(n => n !== row.order_number)
        const headline = rider ? `${row.order_name} is on hold and is packed in Qimati${on!.order}'s parcel (${number}).` : `${row.order_name} is on hold; ${others.map(n => `Qimati${n}`).join(', ')} ${others.length === 1 ? 'is' : 'are'} packed in its parcel (${number}).`
        const lines = ['Keep the whole parcel back.', ...(lateHold(rider ? on!.courier : live[0].courier, undefined, now) ? ['If the parcel has already left, tell the owner.'] : []), ...(late.length ? [cancelledWhen()] : [])]
        out.push({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${windowDay(now)}:${rider ? 'rider' : 'club'}`, headline, lines, orders: [row.order_number] } })
      }
      return [...out, ...handOver(row), { do: 'held', at }]
    }
    // D215: told at once, office open or not, under a key that names the numbers (a later hold with another number is told too).
    if (late.length) {
      const lines = ['If the parcel is still in the office, take it out.', cancelledWhen()]
      out.push({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${windowDay(now)}:${late.map(n => n.number).join(',')}`, headline: `${row.order_name} was put on hold after ${PICKUP_FROM[late[0].courier].say}.`, lines, orders: [row.order_number] } })
    }
    // R4.8: a new hold while the office is closed. A row held at print has held_at (B at print, or the one pass over rows
    // from before B), so a null held_at here is a hold placed since: also on a released D-series slip, which has no number.
    // D215 seam D, a printed rider not fully paid (the holds are ruling 5's, above): told at once, at any hour, as before.
    if (ctx.autoFulfil && rider) out.push({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${windowDay(now)}:rider`, headline: `${row.order_name} was put on hold.`, lines: [`Take its pieces out of Qimati${on!.order}'s parcel (${on!.number}).`, ...(lateHold(on!.courier, undefined, now) ? ['If the parcel has already left, tell the owner.'] : [])], orders: [row.order_number] } })
    else if (ctx.officeClosed && (going.length || !live.length)) {
      const lines = [going.length ? `Its ${numbers(going)} is being cancelled.` : `Courier: ${courierName(row.strip)}. No number of its own to cancel.`, 'Make sure its parcel does not leave.']
      out.push({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${windowDay(now)}`, headline: `${row.order_name} was put on hold after the 4:30 pm cutoff.`, lines, orders: [row.order_number] } })
    }
    return [...out, ...handOver(row), { do: 'held', at }] // H4: with the held mark, so once
  }
  // R4.5: held_at stays set until the released page prints (B clears it then, with address_key and lines), so the
  // released page, which books from the order as it is then, is the only page while it waits (lead, D195).
  // ED: the flag (the scan reads no pages). ED-L (lead): an order edited since its last page printed gets its Order edited page
  // with the released page, so one request prints both, released first: whatever its last mark, since an order printed HOLD
  // only may have been packed from its HOLD slip (R7.8); its released page alone would mark nothing changed.
  if (row.held_at) {
    const changes = row.lines ? lineChanges(row.lines, slipLines(fresh)) : null
    return [...edits(row, fresh, ctx), { do: 'queue', kind: 'released' }, ...(changes && (changes.added.length || changes.removed.length) ? [{ do: 'queue', kind: 'added', detail: changes } as Action] : [])]
  }
  // A null `address_key` or `lines` (a row printed before B went live) is not comparable: no page from it (lead, D195).
  // R5.1; its riders are another person now (R0) and split off (lead, D195). ED: the flag after the cancel, before the pages.
  const moved = row.address_key !== null && row.address_key !== addressHash(fresh)
  // R1.11 (owner, 8 Dec): a DTDC X parcel whose bags now pass 3 points (an edit of it or of a rider) goes D: its number is
  // cancelled and a courier page queued, as when the owner changes the courier; its riders follow it into the box (S3).
  // Only an X number (a D number is what it should have: main booked those), and only what leaves with it, as the print weighs it
  // (`customerParcel`): a rider still the same person, and a held one the slip brings from hold (R3.4, R7.8).
  const goes = (r: Rider) => !!r.order && openOrder(r.order) && personKey(r.order) === personKey(fresh) && (!heldReason(r.order) || (row.strip.heldWith.includes(r.order_number) && mayTravel(r.order)))
  const heavy = !moved && !row.strip.ridesOn && live.some(n => n.courier === 'DTDC' && /^X/.test(n.number)) && bulky([fresh, ...riders.filter(goes).map(r => r.order!)])
  const out: Action[] = [...(moved ? cancel('address') : heavy ? cancel('courier') : []), ...edits(row, fresh, ctx),
    ...(moved ? [{ do: 'queue', kind: 'address' } as Action, ...club] : heavy ? [{ do: 'queue', kind: 'courier', detail: { courier: 'DTDC' } } as Action] : [])]
  if (row.lines && fresh.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')) { // R5.3; B works out the lines at print
    const changes = lineChanges(row.lines, slipLines(fresh))
    if (changes.added.length || changes.removed.length) out.push({ do: 'queue', kind: 'added', detail: changes })
  }
  return out
}
