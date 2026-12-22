import type { CourierId } from '@/lib/couriers/types'
import { addressKey } from '@/lib/slips/dtdc'
import { holdReason, PAID } from '@/lib/slips/plan'
import { planPush } from './plan'
import type { SlipPrintRow } from '@/lib/slips/types'
import { lineChanges, slipLines, type StoredLine } from '@/lib/flow/react'
import { DELHIVERY_WAYBILL } from './carrier'
import type { Carrier, DispatchOrderDetail, PushPlan } from './types'

/**
 * Scan to fulfil (D191): what each order of a scanned parcel is, decided from a fresh Shopify read and the owner's rules
 * (order-flow RULES.md section 7, 7 Dec 2026). Pure: no I/O, no clock. The carrying order is the one whose slip carries
 * the scanned number; partners are the orders that slip recorded or that ride on it. Staff lift only an older partner's
 * hold recorded at print (R7.8). The courier job can also send an older member held since print (D217).
 *
 * fulfil · release (an older partner held at print and still held: its hold is released at the tap and it is fulfilled
 * although not In progress, R7.8) · lifted (the same partner whose hold staff already lifted, or a scan released before) ·
 * already · stop (the carrying order is refused) · block (a partner that stops the whole parcel: a number typed for it in
 * the list) · out (red: take its items out) · skip (amber: left unfulfilled, shown for the owner)
 */
export type ScanKind = 'fulfil' | 'release' | 'lifted' | 'already' | 'stop' | 'block' | 'out' | 'skip'
export interface ScanLine { orderId: string; orderName: string; carrying: boolean; kind: ScanKind; say: string
  /** The stop is ED case A: an order edited after its slip printed (lead, 8 Dec). */
  edited?: true }
export const SENDS: readonly ScanKind[] = ['fulfil', 'release', 'lifted']
/** What the confirm sheet showed. The confirm call sends it back; the server classifies again and refuses any difference. */
export interface ScanExpectation { number: string; lines: { orderId: string; kind: ScanKind }[] }

/** The carrier is the courier recorded with the number on the slip (`tracking.courier`, D192; a row printed before it has
 * none and is DTDC), never `strip.carrier`, which can move to another courier while the number stays, nor the number's
 * shape alone (design 2.4 point 26). Only X-series DTDC numbers are fulfilled by a scan (owner, 3 Dec 2026); D-series are
 * numbered by hand at the desk (null). A Delhivery number of any shape but DTDC's is Delhivery's (R7.1, D194).
 * 'mismatch': the recorded courier and a shape Loupe knows disagree (an X or D number recorded as Delhivery, a
 * 14-digit waybill recorded as DTDC), so the parcel stops for the owner. */
export function scanCarrier(number: string, recorded: CourierId = 'DTDC'): Carrier | null | 'mismatch' {
  const dtdcShape = /^[XD][0-9A-Z]+$/.test(number)
  if (recorded === 'Delhivery') return dtdcShape ? 'mismatch' : 'Delhivery'
  if (DELHIVERY_WAYBILL.test(number)) return 'mismatch'
  return number.startsWith('X') && dtdcShape ? 'DTDC' : null
}

/** The statuses that mean the carrying order is being packed. The owner's rule for manually created orders that
 * Shopify will not mark In progress is pending (7 Dec 2026); it changes this function only. */
export function packedStatuses(order: DispatchOrderDetail): readonly string[] { void order; return ['IN_PROGRESS'] }
/** An older partner held at print, once its hold is released (or lifted), reads open (or In progress): the one exception to
 * "fulfil only In progress" (R7.8). */
export const LIFTED: readonly string[] = ['OPEN', 'IN_PROGRESS']
/** What an order would be once its Shopify holds are released: each held fulfilment returns to open (Shopify's release
 * answers OPEN). Planned before the tap, so an order that would be refused anyway is never released. */
export const released = (order: DispatchOrderDetail): DispatchOrderDetail => ({ ...order, fulfillmentOrders: order.fulfillmentOrders.map(item => (item.status === 'ON_HOLD' ? { ...item, status: 'OPEN', canFulfil: true } : item)) })
/** The confirm sheet's words for it: the normal case of a customer who asked to wait for the next order, not a warning. */
export const GOES_WITH = 'Was on hold. Goes with this parcel.'
/** Loupe releases only a Shopify hold whose reason is OTHER, the one staff use (R7.8, lead 7 Dec evening). The other
 * reasons of the order's held fulfilments, in plain words; '' when every hold is OTHER. A held fulfilment whose reasons
 * were not read is never released. */
export function unreleasable(order: DispatchOrderDetail): string {
  const reasons = order.fulfillmentOrders.filter(item => item.status === 'ON_HOLD').flatMap(item => (item.holds?.length ? item.holds.map(hold => hold.reason) : ['']))
  return [...new Set(reasons.filter(reason => reason !== 'OTHER'))].map(reason => (reason ? reason.replace(/_/g, ' ').toLowerCase() : 'a reason Loupe could not read')).join(', ')
}
export const heldFor = (name: string, reasons: string) => `${name} is on hold in Shopify for ${reasons}. Take its items out of the parcel; ask the owner.`

const active = (order: DispatchOrderDetail) => order.fulfillments.filter(item => item.status !== 'CANCELLED')
/** The fulfilment that already carries this number: one order is never fulfilled twice with one number. */
export const sameNumber = (order: DispatchOrderDetail, number: string): string | null => active(order).find(item => item.tracking.some(info => info.number === number))?.id ?? null
/** Another fulfilment, described for a packer: its number, or that it has none. */
function otherNumber(order: DispatchOrderDetail, number: string): string | null {
  const other = active(order).find(item => !item.tracking.some(info => info.number === number))
  if (!other) return null
  const info = other.tracking.find(item => item.number)
  return info ? `${info.company ?? ''} ${info.number}`.trim() : 'no tracking number'
}
const hasOpen = (order: DispatchOrderDetail, statuses: readonly string[]) => order.fulfillmentOrders.some(item => statuses.includes(item.status) && item.canFulfil && item.remaining > 0)
const unsent = (order: DispatchOrderDetail) => order.fulfillmentOrders.some(item => item.remaining > 0 && item.status !== 'CLOSED' && item.status !== 'CANCELLED')
/** Whether an order's own parcel can still leave: not cancelled, not archived, something left to send. Another slip that
 * lists an order claims it only while this holds for that slip's order (lead, 7 Dec: a slip whose parcel left long ago
 * names the customer's held order too, and must not stop that order's own parcel later). */
export const canStillLeave = (order: DispatchOrderDetail): boolean => !order.cancelledAt && !order.closed && unsent(order)
const pretty = (status: string) => status.replace(/_/g, ' ').toLowerCase() || 'unknown'
/** Held, by the packing list's own rule (Shopify hold, a hold word in the note, a hold tag, scheduled): one definition. */
const held = (order: DispatchOrderDetail) => holdReason(order)
/** D217 only. A note or tag on an In progress order needs no Shopify release. A scheduled order or a
 * display status alone is not a fulfilment hold we can release. */
const goesAlong = (order: DispatchOrderDetail) => order.fulfillmentStatus !== 'SCHEDULED' &&
  (order.fulfillmentOrders.some(fo => fo.status === 'ON_HOLD') || (order.fulfillmentStatus !== 'ON_HOLD' && hasOpen(order, packedStatuses(order))))

/** The plan for one order at the moment of sending: an order that already carries this number is done, never sent again. */
export function sendPlan(order: DispatchOrderDetail, carrier: Carrier, number: string, statuses: readonly string[]): PushPlan {
  const done = sameNumber(order, number)
  return done ? { kind: 'done', fulfillmentId: done } : planPush(order, carrier, number, statuses)
}

/** `bookedFor` is the address key stored when the number was booked (D184). */
export function carryingLine(order: DispatchOrderDetail, number: string, carrier: Carrier, bookedFor: string, older = false, edited = false): ScanLine {
  const n = order.name, line = (kind: ScanKind, say: string): ScanLine => ({ orderId: order.id, orderName: n, carrying: true, kind, say })
  const stop = (say: string) => line('stop', say)
  if (order.cancelledAt) return stop(`${n} is cancelled. Do not send this parcel.`)
  // Before "archived": Shopify can archive an order once it is fulfilled, and a rescan of a parcel that went must say so.
  if (sameNumber(order, number)) return line('already', `${n} is already fulfilled with this number.`)
  if (order.closed) return stop(`${n} is archived in Shopify. Do not send this parcel; ask the owner.`)
  const hold = held(order)
  if (hold && !(older && goesAlong(order))) return stop(`${n} is on hold (${hold}). Do not send this parcel.`)
  if (!PAID.has(order.financialStatus)) return stop(`${n} is not paid (${pretty(order.financialStatus)}). Do not send this parcel.`)
  const other = otherNumber(order, number)
  if (other) return stop(`${n} is already fulfilled with ${other}. Do not send this parcel with this slip.`)
  if (bookedFor !== addressKey(order)) return stop(`${n}'s address changed after the slip printed. Do not send this parcel; reprint the slip.`)
  if (hold) {
    if (edited) return stop(editedSay(n))
    const reasons = unreleasable(order)
    if (reasons) return stop(`${n} is on hold in Shopify for ${reasons}. Ask the owner.`)
    const plan = planPush(released(order), carrier, number, LIFTED)
    return plan.kind === 'refuse' ? stop(plan.reason) : line('release', GOES_WITH)
  }
  const statuses = packedStatuses(order)
  if (!hasOpen(order, statuses)) return stop(`${n} is not In progress in Shopify, so Loupe will not fulfil it. Ask the owner.`)
  const plan = planPush(order, carrier, number, statuses)
  if (plan.kind === 'refuse') return stop(plan.reason)
  return line('fulfil', `${n} will be fulfilled with this number.`)
}

/** What the carrying slip recorded about a partner when it printed, and what the parcel is. */
export interface PartnerFacts {
  /** The carrying slip recorded it as held (its `with` status HOLD, the same hold rule). */
  heldAtPrint: boolean
  /** Its order number is below the carrying order's. */
  older: boolean
  /** Courier job only: older than the newest member, including riders (D217). */
  olderInParcel?: boolean
  /** The carrying order's address key, read fresh. Same person = same name, address, pincode and phone. */
  parcelAddress: string
  /** A live number on the partner's own slip, other than the scanned one. */
  ownNumber?: string
  /** It reaches the parcel as a rider (`ridesOn`), and the carrying slip does not record it: what the slip did not record,
   * it cannot say about (review-c, 7 Dec). */
  rider?: boolean
  /** A slip told the desk to take it out of a parcel (`strip.takenOut`, B3), and its own next page has not printed yet: its
   * pieces are in the office, so no parcel sends it. */
  takenOut?: boolean
  /** Listed, not riding on this parcel, and its own slip names a courier of another family than this parcel's (lead, 8 Dec,
   * defence in depth): its courier diverged after it was listed, and this parcel's number must never go out on it. */
  ownCourier?: string
  /** Its own slip row carries `strip.edited === true` (ED, lead 8 Dec): its lines changed since its last printed page. */
  edited?: boolean
}
const LEFT = 'Loupe leaves it unfulfilled'
export function partnerLine(order: DispatchOrderDetail, number: string, carrier: Carrier, facts: PartnerFacts): ScanLine {
  const line = partnerVerdict(order, number, carrier, facts)
  if (!facts.takenOut || !SENDS.includes(line.kind)) return stopSending(line, order, facts)
  // Taken out by a slip (B3): never sent as a partner. Held now (a release would send it), it is the red take-out line;
  // otherwise amber, left for its own next page.
  const hold = held(order)
  return hold
    ? { ...line, kind: 'out', say: `${order.name} does not go with this parcel: ${hold}. If its pieces are in the box, take them out.` }
    : { ...line, kind: 'skip', say: `${order.name} was taken out of this parcel by a slip. Its new slip has not printed yet. ${LEFT}.` }
}
/** The verdict, then the two rules that only ever stop a line that would send: the take-out mark (B3), and a courier of its
 * own (a wrong tracking number is the worst outcome there is). Neither weakens another verdict. The courier rule never
 * stops a held-at-print `release` (lead, 8 Dec): no page of its own has printed since its HOLD slip (R1.1), so
 * that slip's courier is older than the carrier's decision and says nothing; once lifted, its released page prints where
 * it goes, and a courier on that page is what the rule is for. */
function stopSending(line: ScanLine, order: DispatchOrderDetail, facts: PartnerFacts): ScanLine {
  if (facts.ownCourier && SENDS.includes(line.kind) && !(line.kind === 'release' && facts.heldAtPrint)) return { ...line, kind: 'skip', say: `${order.name} has its own courier (${facts.ownCourier}) on its slip. ${LEFT}.` }
  return line
}
function partnerVerdict(order: DispatchOrderDetail, number: string, carrier: Carrier, facts: PartnerFacts): ScanLine {
  const n = order.name, line = (kind: ScanKind, say: string): ScanLine => ({ orderId: order.id, orderName: n, carrying: false, kind, say })
  const skip = (say: string) => line('skip', say)
  if (order.cancelledAt) return line('out', `${n} is cancelled. Take its items out of the parcel.`)
  if (sameNumber(order, number)) return line('already', `${n} is already fulfilled with this number.`)
  const other = otherNumber(order, number)
  if (other && !unsent(order)) return line('already', `${n} is already fulfilled with ${other}.`)
  const hold = held(order), paid = PAID.has(order.financialStatus)
  if (heldApart(facts.heldAtPrint, facts.older)) return skip(`${n} was on hold when this slip printed and is newer than this parcel; it has its own slip. ${LEFT}.`)
  // A partner the slip recorded as not held was put on hold after it printed. A rider's hold may be older than this slip
  // (it rode on a number since cancelled, or on a carrier that now rides itself), and its pieces may not be in the box.
  if (hold && !facts.heldAtPrint && !(facts.olderInParcel && goesAlong(order))) return line('out', facts.rider
    ? `${n} does not go with this parcel: ${hold}. If its pieces are in the box, take them out.`
    : `${n} was put on hold after the slip printed (${hold}). Take its items out of the parcel.`)
  const reasons = hold ? unreleasable(order) : ''
  if (reasons) return line('out', heldFor(n, reasons))
  if (order.closed) return skip(`${n} is archived in Shopify. ${LEFT}; ask the owner.`)
  if (other) return skip(`${n} is partly fulfilled with ${other}. ${LEFT}; ask the owner.`)
  // Not fully paid counts as held (R1.3), and it became so after the slip printed: its items must not leave (R7.7, R7.9).
  if (!paid) return line('out', `${n} is no longer fully paid (${pretty(order.financialStatus)}). Take its items out of the parcel.`)
  // ED case B, one more R7.8 exception beside a balance due (lead, 8 Dec): held now and edited, it gets no page until its
  // release, so it is never released here; it is left and the rest of the parcel goes.
  if (hold && facts.edited) return line('out', `${n} was edited while on hold. Loupe leaves it; take its items out of this parcel. It goes when staff lift its hold.`)
  if (addressKey(order) !== facts.parcelAddress) return skip(`${n}'s address differs from the parcel. ${LEFT}; ask the owner.`)
  if (facts.ownNumber) return skip(`${n} still has its own number ${facts.ownNumber} on its slip. ${LEFT}; ask the owner which parcel it is in.`)
  // Older, paid, same address and held at print (R7.8) or since (D217 only). Plan as released before the confirm.
  if (hold) {
    const free = released(order)
    if (!hasOpen(free, LIFTED)) return skip(`Shopify does not offer to fulfil ${n} yet. ${LEFT}; ask the owner.`)
    const plan = planPush(free, carrier, number, LIFTED)
    if (plan.kind === 'refuse') return skip(`${plan.reason} ${LEFT}.`)
    return line('release', GOES_WITH)
  }
  const statuses = facts.heldAtPrint ? LIFTED : ['IN_PROGRESS']
  if (!hasOpen(order, statuses)) return skip(facts.heldAtPrint ? `Shopify does not offer to fulfil ${n} yet. ${LEFT}; ask the owner.` : `${n} is not In progress in Shopify. ${LEFT}.`)
  const plan = planPush(order, carrier, number, statuses)
  if (plan.kind === 'refuse') return skip(`${plan.reason} ${LEFT}.`)
  return facts.heldAtPrint
    ? line('lifted', `${n} was on hold when the slip printed; its hold is lifted. It will be fulfilled with this number.`)
    : line('fulfil', `${n} will be fulfilled with this number.`)
}

/** A slip row as the doors read it: with the lines its last first slip or Order edited page wrote (absent on old rows). */
export type LinedSlipRow = SlipPrintRow & { lines?: readonly StoredLine[] | null; settled_at?: string | null; waitingBooking?: boolean }

const heldApart = (heldAtPrint: boolean, older: boolean) => heldAtPrint && !older

/** Only a ride can put a separately booked order back into a historical listing. */
export function separateBooking(row: LinedSlipRow, carrier: number, number: string, heldAtPrint: boolean): boolean {
  const { strip } = row
  const ride = ridesOnOf(row)
  if (!ride && (strip.tracking?.cancelled?.length || row.waitingBooking)) return true
  if (!strip.ownerCancel) return false
  if (strip.ridesOn) return !!ride && ride.order !== carrier && ride.number !== number
  if (strip.parcelOf === carrier) return false
  if (row.settled_at) return true
  const own = strip.tracking
  return !!(own?.number && own.number !== number)
    || heldApart(heldAtPrint, row.order_number < carrier) || (heldAtPrint && (!!strip.apart?.includes(carrier) || strip.parcelOf === row.order_number))
}
/** ED2 (lead, 8 Dec), the watcher's own rule at every door: edited when the slip row carries `edited: true`, or the order's
 * lines as just read differ from the lines its slip stored (`lineChanges` over `slipLines`, as the watcher compares them).
 * This closes the gap before the watcher's pass, and holds when the watcher is down. Never compared: a row without stored
 * lines (old code), lines not read or incomplete (the page cap separately stops fulfilment). A cancelled order's own rule ranks first at
 * every door (the scan's cancelled line, `planPush` at the typed push), so what this says about it is never used. */
export function editedNow(flag: boolean, stored: readonly StoredLine[] | null | undefined, fresh: DispatchOrderDetail): boolean {
  if (flag) return true
  if (!stored || !fresh.lines || !fresh.linesComplete) return false
  const changes = lineChanges(stored, slipLines({ lines: fresh.lines }))
  return changes.added.length > 0 || changes.removed.length > 0
}
/** One sentence at every door: the scan reads no pages, and the page may not be queued yet (the watcher's next pass). */
export const editedSay = (name: string, again: 'scan' | 'push' | 'try' = 'scan') => `${name} was edited after its slip printed. Its new slip has not printed yet. Open Print slips and press Print, then ${again} again. If nothing prints, wait 3 minutes and press Print again.`
/** What changed on an older held order since the job checked it, or '' : read just before its hold is lifted and again after
 * (22 Dec), so a refund, a cancellation, a new address or an edit in between never sends it. */
export function changedSince(before: DispatchOrderDetail, now: DispatchOrderDetail): string {
  if (now.cancelledAt) return `${now.name} was cancelled.`
  if (!PAID.has(now.financialStatus)) return `${now.name} is no longer fully paid.`
  if (addressKey(now) !== addressKey(before)) return `${now.name}'s address changed.`
  return before.linesComplete && before.lines && editedNow(false, slipLines({ lines: before.lines }), now) ? editedSay(now.name) : ''
}
/** ED case A (lead, 8 Dec): an order whose slip row carries `edited: true` stops the whole parcel through the stop path
 * (the carrier's line `stop`, a partner's `block`), the LAST of the stops: only when the parcel would otherwise send. Never
 * for an order cancelled, held or not fully paid now (its own line leaves it, R1.3), nor one with nothing left to send
 * here; nor one not In progress and not held at print, which gets no page until it is In progress, so a stop naming
 * Print would never clear (its own line leaves it). Any other line, sent or left, stops the parcel: Print clears it. */
export function editedStop(lines: readonly ScanLine[], edited: ReadonlyMap<string, { order: DispatchOrderDetail; heldAtPrint: boolean }>): ScanLine[] {
  const step = nextStep(lines)
  const at = step === 'now' || step === 'confirm' ? lines.findIndex(line => {
    const flagged = edited.get(line.orderId)
    return !!flagged && line.kind !== 'already' && line.kind !== 'out' && !held(flagged.order) && PAID.has(flagged.order.financialStatus) && (flagged.heldAtPrint || flagged.order.fulfillmentOrders.some(item => item.status === 'IN_PROGRESS'))
  }) : -1
  return lines.map((line, i) => (i === at ? { ...line, kind: line.carrying ? 'stop' : 'block', say: editedSay(line.orderName), edited: true } : line))
}

/** stop: the carrying order is refused or a partner stops the parcel · nothing: nothing left to send · now: a plain
 * parcel, fulfilled on the scan · confirm: anything else that sends waits for one confirm tap. */
export function nextStep(lines: readonly ScanLine[]): 'stop' | 'nothing' | 'now' | 'confirm' {
  const [carrying, ...partners] = lines
  if (carrying.kind === 'stop' || partners.some(line => line.kind === 'block')) return 'stop'
  if (!lines.some(line => SENDS.includes(line.kind))) return 'nothing'
  return carrying.kind === 'fulfil' && partners.every(line => line.kind === 'already') ? 'now' : 'confirm'
}

/** A rider's `strip.ridesOn` (R3.3, written by order-flow package B; nothing on main writes it yet): read through this
 * narrow local shape and checked field by field, never trusted. */
export interface RidesOn { order: number; number: string }
export function ridesOnOf(row: Pick<SlipPrintRow, 'strip'>): RidesOn | null {
  const value = (row.strip as { ridesOn?: unknown }).ridesOn as { order?: unknown; number?: unknown } | null | undefined
  if (!value || typeof value !== 'object') return null
  const { order, number } = value
  return typeof order === 'number' && Number.isSafeInteger(order) && order > 0 && typeof number === 'string' && number ? { order, number } : null
}

export const expectationOf = (number: string, lines: readonly ScanLine[]): ScanExpectation => ({ number, lines: lines.map(line => ({ orderId: line.orderId, kind: line.kind })) })
export function sameExpectation(a: ScanExpectation, b: ScanExpectation): boolean {
  return a.number === b.number && a.lines.length === b.lines.length && a.lines.every((line, i) => line.orderId === b.lines[i].orderId && line.kind === b.lines[i].kind)
}
