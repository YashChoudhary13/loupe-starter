import { guardStops, stoppedOrder, stopWords } from '@/lib/flow/owner-stop'
import { orderScan } from '@/lib/qc/order-scan'
import type { SlipPrintRow } from '@/lib/slips/types'
import { addressKey } from '@/lib/slips/dtdc'
import { num, PAID } from '@/lib/slips/plan'
import { slipLines } from '@/lib/flow/react'
import { againLine, bookedNumbers, leftWith } from '@/lib/flow/parcel-actions'
import { family, handCourier } from '@/lib/flow/summary'
import { normalizeTracking, trackingProblem } from './carrier'
import { audit, guard, pushRow, type NextStep, type PushDeps, type PushResult } from './push'
import { canStillLeave, carryingLine, editedNow, editedSay, editedStop, expectationOf, heldFor, LIFTED, nextStep, packedStatuses, partnerLine, ridesOnOf, sameExpectation, sameNumber, scanCarrier, separateBooking, SENDS, sendPlan, unreleasable, type LinedSlipRow, type ScanExpectation, type ScanKind, type ScanLine } from './scan-plan'
import type { ScanTiming } from './scan-timing'
import { OrderUnavailableError, type Carrier, type DispatchOrderDetail, type ParcelOrderRow } from './types'

/**
 * Scan to fulfil (D191). One scan of the tracking barcode on a packing slip: the slip row whose live number it is names
 * the carrying order, its `with` names the partners, every order is read fresh from Shopify and classified
 * (`scan-plan.ts`), and the parcel is fulfilled through the Dispatch machinery (`pushRow`: row claim, one mutation, a
 * re-read decides). Staff lift an older partner's hold recorded at print (R7.8). The courier job also lifts an older
 * member's hold placed since (D217), through the same sendLine.
 */
export type ScanTone = 'green' | 'amber' | 'red'
export interface ScanOutcomeLine { orderName: string; tone: ScanTone | 'plain'; say: string }
export interface ScanOutcome {
  tone: ScanTone; title: string; say: string; number: string
  order: string | null; lines: ScanOutcomeLine[]; confirm?: ScanExpectation
  bookingStopped?: true
  sends?: number
  fulfilled: number
  /** The server's milliseconds per stage (`scan-timing.ts`); the row shows the total. */
  ms?: ScanTiming
}
/** A Dispatch row as a scan reads it: whole, with its parcel's number and carrier. */
export interface ScanParcelRow extends ParcelOrderRow { tracking_number: string | null; carrier: string | null }
/** A row a scan wrote, and its history row being written alongside; the scan awaits `recorded` before it answers. */
export interface WrittenRow { row: ParcelOrderRow; recorded?: Promise<void> }
export interface ScanDeps extends PushDeps {
  /** D217 only, on both the job's read and its confirm. Never supplied by a staff scan or its confirm sheet. */
  releaseOlder?: boolean
  readOrder(orderId: string): Promise<DispatchOrderDetail>
  /** Slip rows whose live number is this one, with their stored lines (ED2). */
  liveSlips(number: string): Promise<LinedSlipRow[]>
  /** Slip rows that list this number as cancelled. */
  cancelledSlips(number: string): Promise<SlipPrintRow[]>
  ownerCancelNote?(row: SlipPrintRow, number?: string): Promise<{ note: string; members?: number[] } | null>
  /** Slip rows holding this number as a further box or a re-send (D199, R5.5, R5.6), with their stored lines. Asked only
   * when the number is no slip's own and not cancelled, so a parcel of one box never asks it. */
  extraSlips(number: string): Promise<LinedSlipRow[]>
  /** Slip rows holding a live number whose `with` lists this order number. */
  slipsListing(orderNumber: number): Promise<SlipPrintRow[]>
  /** With their stored lines (ED2). */
  slipsByNumbers(orderNumbers: readonly number[]): Promise<LinedSlipRow[]>
  /** Slip rows riding on this number or on this carrying order (`strip.ridesOn.number` / `.order`, R3.3): partners the
   * carrying slip's `with` cannot name. Returned as stored, whether or not `ridesOn` reads cleanly. */
  ridersOf(number: string, carryingOrderNumber: number): Promise<LinedSlipRow[]>
  /** Every Dispatch row of these orders, any status, whole, with its parcel's number and carrier. */
  parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]>
  /** Every open (not fulfilled) Dispatch row in any parcel carrying this number. */
  openRowsWithNumber(number: string): Promise<{ order_id: string; order_name: string; parcel_id: string }[]>
  /** The carrying order's parcel for this number and its row there, created now (the scan found no row of it with this
   * number); a scan creating it at the same moment wins and its parcel is adopted. */
  openParcel(input: { number: string; carrier: Carrier; order: { id: string; name: string }; by: string }): Promise<WrittenRow & { parcelId: string }>
  /** The order's row in this parcel, open first (another scan's, sent or not), else added after the parcel's last row; null
   * when the order is open in another parcel. */
  addRow(parcelId: string, order: { id: string; name: string }, by: string, at: { parcelOf: string; tracking: string }): Promise<WrittenRow | null>
  /** R5.6 (D199): the tracking of an existing fulfilment replaced with a re-send's number. Single attempt; a re-read decides. */
  updateTracking(input: { fulfillmentId: string; company: Carrier; number: string }): Promise<void>
  /** Releases the named holds of these fulfilment orders (R7.8). Single attempt; only a re-read says whether they are free. */
  releaseHolds(holds: readonly { fulfillmentOrderId: string; holdIds: readonly string[] }[]): Promise<void>
  /** The time so far per stage, written into the scan's events row (absent in tests). */
  timing?: () => ScanTiming
}

/** `orders`: every order read for the classification, reused to send it (no second read; the row claim and Shopify's own
 * refusal guard the moment in between). `rows`: each order's row in the anchor parcel, so a scan of a known parcel writes
 * nothing before its claim. */
interface Resolved { number: string; carrier: Carrier; anchorId: string | null; lines: ScanLine[]; orders: Map<string, DispatchOrderDetail>; rows: Map<string, ScanParcelRow>
  /** The parcel's further boxes (R5.5): their numbers go on every fulfilment beside `number`. */
  boxes: readonly string[]
  /** A re-send (R5.6): the numbers the parcel left with before; each order's fulfilment that carries one takes `number`. */
  again?: readonly string[] }
interface Early { outcome: ScanOutcome; code: string; parcelId?: string | null; detail?: Record<string, unknown> }
const claimMember = (line: ScanLine) => line.carrying || SENDS.includes(line.kind) || line.kind === 'already'
const bookingStop = (say: string, number: string, order: string): ScanOutcome => ({ ...stop(say, number, order), bookingStopped: true })
const card = (tone: ScanTone, title: string, say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []): ScanOutcome => ({ tone, title, say, number, order, lines, fulfilled: 0 })
const stop = (say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []) => card('red', 'Stop', say, number, order, lines)
const toneOf: Record<ScanKind, ScanOutcomeLine['tone']> = { fulfil: 'plain', release: 'plain', lifted: 'plain', already: 'green', stop: 'red', block: 'red', out: 'red', skip: 'amber' }
const shown = (lines: readonly ScanLine[]): ScanOutcomeLine[] => lines.map(line => ({ orderName: line.orderName, tone: toneOf[line.kind], say: line.say }))
const why = (cause: unknown) => (cause instanceof Error ? cause.message : 'Loupe could not finish.')
const took = (deps: ScanDeps) => (deps.timing ? { ms: deps.timing() } : {})
/** A read started early and awaited only where today's order of checks needs it: an answer that ends the scan before
 * that point never waits for it, and its failure surfaces only there. */
function early<T>(work: Promise<T>): Promise<T> { work.catch(() => undefined); return work }
/** The slips that still claim an order: another slip lists it only while its own parcel can still leave. One whose number
 * is cancelled claims nothing; otherwise its order is read fresh (Shopify, since an order fulfilled in the Shopify app has
 * no Loupe row) and one fulfilled, cancelled or archived claims nothing, nor one Shopify does not return at all (deleted,
 * or too old to read: it cannot still be in the office). Read only when such a slip exists, side by side; a read that
 * fails (network, Shopify down) fails the scan before anything is written ("nothing was sent"), never a guess. */
async function claiming(rows: readonly SlipPrintRow[], deps: ScanDeps): Promise<SlipPrintRow[]> {
  const live = rows.filter(row => !(guardStops() && row.strip.ownerCancel) && !row.strip.tracking?.cancelled?.includes(row.strip.tracking.number))
  const orders = await Promise.all(live.map(row => deps.readOrder(row.order_id).catch(cause => { if (cause instanceof OrderUnavailableError) return null; throw cause })))
  return live.filter((_, i) => { const order = orders[i]; return !!order && canStillLeave(order) })
}
/** At the table the next step is a scan, never the list's Push. */
const SCAN_STEP: NextStep = { again: 'Scan again.', check: 'Check the order in Shopify, then scan again.', unsaved: 'Shopify has it; ask the owner to check Dispatch.' }

/** `signedIn`: the actor, or the sign-in check still running (scan-server starts it beside the reads). Its answer comes
 * first: nothing is written and nothing is answered before it, and a refusal wins over whatever the reads found. */
export async function scanParcel(code: string, signedIn: string | Promise<string>, deps: ScanDeps, confirmed?: ScanExpectation): Promise<ScanOutcome> {
  const number = normalizeTracking(code)
  const found = await resolve(number, deps).catch(async cause => { await signedIn; throw cause })
  const by = await signedIn
  const scanned = async (outcome: ScanOutcome, name: string, parcelId: string | null, detail: Record<string, unknown> = {}) => {
    await audit(deps, parcelId, 'dispatch.scanned', { origin: 'scan', tracking: number, outcome: name, ...detail, ...took(deps) }, by)
    return outcome
  }
  if ('outcome' in found) return scanned(found.outcome, found.code, found.parcelId ?? null, found.detail)
  const { lines, anchorId } = found
  const orders = lines.map(line => ({ order: line.orderName, kind: line.kind }))
  const step = nextStep(lines)
  const order = lines[0].orderName
  if (confirmed && !sameExpectation(confirmed, expectationOf(number, lines))) {
    return scanned(card('red', 'Changed', 'This parcel changed since it was checked. Nothing was sent. Scan it again.', number, order, shown(lines)), 'changed', anchorId, { orders })
  }
  if (step === 'stop') {
    const blocking = lines.find(line => line.kind === 'stop' || line.kind === 'block')!
    // Nothing in a stopped parcel is sent, so no line may still read "will be fulfilled".
    const rest = lines.filter(line => line !== blocking).map((line): ScanOutcomeLine => (SENDS.includes(line.kind) ? { orderName: line.orderName, tone: 'plain', say: 'Not sent: this parcel waits.' } : shown([line])[0]))
    return scanned(stop(blocking.say, number, order, rest), blocking.edited ? 'edited' : 'stop', anchorId, { orders })
  }
  if (step === 'nothing') {
    const notes = lines.some(line => line.kind !== 'already')
    return scanned(card(notes ? 'amber' : 'green', 'Already fulfilled', `Nothing left to fulfil for ${number}.`, number, order, shown(lines)), 'already', anchorId, { orders })
  }
  const extra = guardStops() && [...found.rows.values()].find(row => row.status !== 'fulfilled' && !lines.some(line => line.orderId === row.order_id && claimMember(line)))
  if (extra && extra.position === 0) return scanned(stop(`Ungroup ${order} on the Hand list and clear ${number} from ${extra.order_name}, then scan again.`, number, order), 'typed_elsewhere', anchorId)
  if (extra) return scanned(stop(`${extra.order_name} is still grouped with this parcel on the Hand list. Ungroup it, then scan again.`, number, order), 'typed_elsewhere', anchorId)
  if (step === 'confirm' && !confirmed) {
    const sends = lines.filter(line => SENDS.includes(line.kind)).length
    const outcome: ScanOutcome = { ...card('amber', 'Confirm', `Read each order, then fulfil ${sends} order${sends === 1 ? '' : 's'} with ${number}.`, number, order, shown(lines)), confirm: expectationOf(number, lines), sends }
    return scanned(outcome, 'confirm', anchorId, { orders })
  }
  return found.again ? sendAgain(found, found.again, by, deps) : send(found, by, deps)
}
/** From the number to classified lines, or an answer that ends the scan before anything is written. The reads go out in
 * waves (what needs only the number, then what needs the slip, then the partners), each wave side by side; the checks
 * run in the same order as one by one, with the same answers. */
async function resolve(number: string, deps: ScanDeps): Promise<Resolved | Early> {
  const cancelled = (row: SlipPrintRow, stop: { note: string; members?: number[] }): Early => ({
    code: 'cancelled_number', detail: { order: row.order_name },
    outcome: bookingStop(stopWords(stop.members?.[0] ?? row.strip.ownerCancel?.parcel ?? row.order_number, stop.note, true, (stop.members?.length ?? 1) - 1), number, row.order_name),
  })
  const order = orderScan(number)
  if (order) {
    if (deps.ownerCancelNote) {
      const [row] = await deps.slipsByNumbers([num(order)])
      const note = row && await deps.ownerCancelNote(row)
      if (note) return cancelled(row, note)
    }
    return { code: 'order_barcode', outcome: card('amber', 'Order barcode', 'That is the order barcode. Scan the tracking barcode.', number) }
  }
  // Also what keeps an empty or short scan away from the slip rows whose number is '' (no booking).
  const problem = trackingProblem(number)
  if (problem) return { code: 'not_tracking', outcome: card('amber', 'Not a tracking number', problem, number) }
  // Wave 1: what needs only the number.
  const cancelledP = early(deps.cancelledSlips(number)), foreignP = early(deps.openRowsWithNumber(number))
  const live = await deps.liveSlips(number)
  if (!live.length) {
    const [gone] = await cancelledP
    // R5.5: a further box's number is its parcel's: the scan goes on as the scan of the parcel's own number.
    const extra = gone ? [] : await deps.extraSlips(number)
    const stopped = stoppedOrder(extra)
    if (stopped) return { code: 'cancelled_number', outcome: bookingStop(stopped, number, extra[0].order_name) }
    if (extra.length > 1) return { code: 'two_slips', outcome: stop(`Two orders carry this number: ${extra.map(row => row.order_name).join(' and ')}. Do not send this parcel; ask the owner.`, number) }
    const boxOf = extra.find(row => row.strip.tracking?.boxes?.some(box => box.number === number))
    if (boxOf?.strip.tracking?.number) return resolve(boxOf.strip.tracking.number, deps)
    if (boxOf) return { code: 'box_alone', outcome: stop(`This is a box of ${boxOf.order_name}, whose own number is cancelled. Do not send this parcel; ask the owner.`, number, boxOf.order_name) }
    if (extra.length) return resent(extra[0], number, deps)
    if (!gone) return { code: 'unknown', outcome: card('amber', 'Not a Loupe number', `Loupe did not assign this number. Nothing was fulfilled. For D, Tirupati and India Post parcels, type the number on the Hand list.`, number) }
    if (deps.ownerCancelNote && number.startsWith('X')) {
      const note = await deps.ownerCancelNote(gone, number)
      if (note) return cancelled(gone, note)
    }
    const active = stoppedOrder([gone])
    if (active) return { code: 'cancelled_number', outcome: bookingStop(active, number, gone.order_name) }
    // A cancelled booking is evidence of a separate parcel. Only a real ride can name its new carrier under the guard.
    const rides = ridesOnOf(gone)
    const carrier = rides ? (await deps.slipsByNumbers([rides.order]))[0] : guardStops() ? undefined : (await deps.slipsListing(gone.order_number)).find(row => row.order_id !== gone.order_id)
    const now = rides ? { name: carrier?.order_name ?? `Order ${rides.order}`, number: rides.number } : carrier ? { name: carrier.order_name, number: carrier.strip.tracking!.number } : null
    const travels = now ? ` ${gone.order_name} now travels with ${now.name} (${now.number}).` : ''
    return { code: 'cancelled_number', detail: { order: gone.order_name, travels_with: now?.name ?? null }, outcome: stop('This number was cancelled. Do not send this parcel with this slip.', number, gone.order_name, [{ orderName: gone.order_name, tone: 'red', say: `It was ${gone.order_name}'s number.${travels}` }]) }
  }
  const stopped = stoppedOrder(live)
  if (stopped) return { code: 'cancelled_number', outcome: bookingStop(stopped, number, live[0].order_name) }
  if (live.length > 1) return { code: 'two_slips', outcome: stop(`Two orders carry this number: ${live.map(row => row.order_name).join(' and ')}. Do not send this parcel; ask the owner.`, number) }
  const slip = live[0], tracking = slip.strip.tracking!, name = slip.order_name
  // R5.6: a parcel that came back leaves only on its re-send's number; its old label never reads "already fulfilled".
  if (tracking.resent?.length) {
    const again = tracking.resent.filter(item => !tracking.cancelled?.includes(item.number)).at(-1)
    return { code: 'resent_replaced', outcome: stop(again ? `This parcel was sent again with ${again.number}. Put its new label on it and scan that.` : 'This parcel came back and its new number is cancelled. Do not send it; ask the owner.', number, name) }
  }
  const carrier = scanCarrier(number, tracking.courier)
  if (carrier === 'mismatch') return { code: 'courier_mismatch', detail: { recorded: tracking.courier ?? 'DTDC' }, outcome: stop(`This number does not match the courier on ${name}'s slip. Do not send this parcel; ask the owner.`, number, name) }
  // R7.1: a D-series parcel is meant to leave and is numbered by hand later. Not fulfilled here, and not a stop.
  // ED (lead, 8 Dec): an edited order's box is short, so "send it as usual" must not be said. The flag alone here: this
  // path reads nothing from Shopify, so its lines are not compared (a D number is never on a slip the queue prints).
  if (!carrier && slip.strip.edited === true) return { code: 'edited', detail: { order: name }, outcome: stop(editedSay(name), number, name) }
  if (!carrier) return { code: 'not_x', outcome: card('amber', 'Send as usual', 'Not fulfilled here. Send it as usual; its number goes in the hand list tomorrow.', number, name) }
  if (tracking.error) return { code: 'address_changed', detail: { error: tracking.error }, outcome: stop(`${name}'s address changed after the slip printed. Do not send this parcel; reprint the slip.`, number, name) }
  // Wave 2: what needs the slip, the carrying order's own Shopify read among it.
  const listed = slip.strip.with ?? []
  const listingP = early(deps.slipsListing(slip.order_number))
  const listedP = early(listed.length ? deps.slipsByNumbers(listed.map(item => item.number)) : Promise.resolve([]))
  const ridersP = early(deps.ridersOf(number, slip.order_number))
  const carryingRowsP = early(deps.parcelRowsOf([slip.order_id]))
  const carryingReadP = early(deps.readOrder(slip.order_id))
  // R5.5: a further box's number goes on the fulfilment too, so it is checked as the scanned number is (none: no call).
  const boxes = (tracking.boxes ?? []).map(box => box.number).filter(Boolean)
  const boxRowsP = early(Promise.all(boxes.map(box => deps.openRowsWithNumber(box).then(found => found.map(row => ({ ...row, box }))))))
  // Partners: the orders this slip recorded, and the riders that joined it after it printed (R3.3); nothing else. Each
  // order in `with` got a slip or a baseline row in the same print; a rider is its own slip row. Wave 3 (their rows and
  // Shopify reads, each rider's other slips) starts as soon as their slip rows are in.
  const heldAtPrint = new Set([...(slip.strip.heldWith ?? []), ...listed.filter(item => item.status === 'HOLD').map(item => item.number)])
  const partnersP = early(Promise.all([listedP, ridersP]).then(([listedSlips, riderRows]) => {
    // Every row the database says rides on this number or on this order, readable or not: a rider is never dropped
    // silently, because its items are in the box. One that does not fit this parcel exactly is shown amber below.
    const riders = riderRows.filter((row, i, all) => row.order_id !== slip.order_id && !listed.some(item => item.number === row.order_number) && all.findIndex(other => other.order_id === row.order_id) === i)
    const named = [
      ...listed.map(item => {
        const rows = listedSlips.filter(row => row.order_number === item.number), own = rows.length === 1 ? ridesOnOf(rows[0]) : null
        // A newer order the slip recorded (held, at print) whose own row now rides on exactly this number joined the parcel
        // after its hold was lifted (R4.5): its pieces are in this box, so it is a rider, not "held at print" (review M1).
        // An older one recorded as held keeps the held-at-print path (R7.8), ridesOn or not.
        const joined = !!own && own.order === slip.order_number && own.number === number && item.number > slip.order_number
        return { number: item.number, rows, heldAtPrint: !joined && heldAtPrint.has(item.number), rider: joined }
      }),
      ...riders.map(row => ({ number: row.order_number, rows: [row], heldAtPrint: false, rider: true })),
    ]
    const partners = guardStops() ? named.filter(p => p.rider || p.rows.length !== 1 || !separateBooking(p.rows[0], slip.order_number, number, p.heldAtPrint)) : named
    const ids = partners.flatMap(item => (item.rows.length === 1 ? [item.rows[0].order_id] : []))
    return {
      partners, ids,
      rows: early(ids.length ? deps.parcelRowsOf(ids) : Promise.resolve([])),
      reads: early(Promise.all(ids.map(id => deps.readOrder(id)))),
      riderListings: new Map(partners.filter(item => item.rider).map(item => [item.number, early(deps.slipsListing(item.number))])),
    }
  }))
  const [claimed] = await claiming((await listingP).filter(row => row.order_id !== slip.order_id && row.strip.tracking!.number !== number), deps)
  if (claimed) return { code: 'two_parcels', outcome: stop(`${name} is also on ${claimed.order_name}'s slip, which carries ${claimed.strip.tracking!.number}. Do not send this parcel until the owner says which parcel it is in.`, number, name) }
  const ridingElsewhere = ridesOnOf(slip)
  if (ridingElsewhere) return { code: 'two_parcels', outcome: stop(`${name}'s slip says it rides on order ${ridingElsewhere.order}'s parcel (${ridingElsewhere.number}), yet it carries this number. Do not send this parcel; ask the owner.`, number, name) }
  const { partners, ids: partnerIds, rows: partnerRowsP, reads: partnerReadsP, riderListings } = await partnersP
  const ids = [slip.order_id, ...partnerIds]
  // A number typed by hand in the list below is never pushed over or overwritten: the scan stops until it is cleared.
  const rows = [...await carryingRowsP, ...await partnerRowsP]
  const typed = (orderId: string, anchor: string | null) => rows.find(row => row.order_id === orderId && row.status !== 'fulfilled' && (row.parcel_id !== anchor || row.tracking_number !== number || row.carrier !== carrier))
  const mine = rows.filter(row => row.order_id === slip.order_id)
  const open = mine.find(row => row.status !== 'fulfilled')
  const anchorId = open && open.tracking_number === number && open.carrier === carrier ? open.parcel_id : open ? null : mine.find(row => row.tracking_number === number)?.parcel_id ?? null
  // A row without a number has one way out that always works: the card's "Remove this row" link (F3, 8 Dec).
  const clear = (orderName: string, row: ScanParcelRow) => row.tracking_number
    ? `${orderName} has ${row.tracking_number} typed under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.`
    : `${orderName} has a row without a number under All In progress orders at the foot of the Hand list. Press "Remove this row" on it there, then scan again.`
  if (open && !anchorId) return { code: 'typed_elsewhere', outcome: stop(clear(name, open), number, name) }
  // The scanned number typed against any other order, in any open parcel: once this parcel leaves, that row would push the
  // same number to another customer, and with no open twin left the list's duplicate flag would never fire.
  const foreign = (await foreignP).filter(row => !ids.includes(row.order_id))
  if (foreign.length) return { code: 'typed_elsewhere', parcelId: anchorId, outcome: stop(`This number is also typed for ${[...new Set(foreign.map(row => row.order_name))].join(', ')} under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.`, number, name) }
  const [boxTyped] = (await boxRowsP).flat().filter(row => !ids.includes(row.order_id))
  if (boxTyped) return { code: 'typed_elsewhere', parcelId: anchorId, outcome: stop(`${boxTyped.box}, this parcel's other box, is also typed for ${boxTyped.order_name} under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.`, number, name) }
  const fresh = new Map([await carryingReadP, ...await partnerReadsP].map(order => [order.id, order]))

  const carryingOrder = fresh.get(slip.order_id)!
  // A newer HOLD stays out unless it joined as a rider.
  const newest = deps.releaseOlder ? Math.max(slip.order_number, ...partners.filter(item => !item.heldAtPrint).map(item => item.number)) : 0
  // ED, ED2: the orders edited since their slip printed, by the flag or by their lines as just read against the lines
  // their slip row stored, both off what is already in hand (no read of its own).
  const edited = new Map<string, { order: DispatchOrderDetail; heldAtPrint: boolean }>()
  if (editedNow(slip.strip.edited === true, slip.lines, carryingOrder)) edited.set(carryingOrder.id, { order: carryingOrder, heldAtPrint: false })
  const lines: ScanLine[] = [carryingLine(carryingOrder, number, carrier, tracking.addressKey ?? '', slip.order_number < newest, edited.has(carryingOrder.id))]
  const parcelAddress = addressKey(carryingOrder)
  for (const item of partners) {
    const found = item.rows, blocked = stoppedOrder(found)
    if (found.length !== 1) {
      if (blocked) return { code: 'cancelled_number', outcome: bookingStop(blocked, number, name) }
      lines.push({ orderId: `missing:${item.number}`, orderName: `Order ${item.number}`, carrying: false, kind: 'skip', say: `Order ${item.number} is on the slip, but Loupe has ${found.length ? 'two slips' : 'no slip'} for it. Loupe leaves it unfulfilled; ask the owner.` })
      continue
    }
    const partner = found[0], order = fresh.get(partner.order_id)!
    if (blocked && !item.rider && !partner.strip.ridesOn && partner.strip.parcelOf !== slip.order_number && order.fulfillmentStatus === 'FULFILLED' && !sameNumber(order, number)) continue
    if (blocked) return { code: 'cancelled_number', outcome: bookingStop(blocked, number, name) }
    const flagged = editedNow(partner.strip.edited === true, partner.lines, order)
    if (flagged) edited.set(order.id, { order, heldAtPrint: item.heldAtPrint })
    const elsewhere = typed(partner.order_id, anchorId)
    if (elsewhere) { lines.push({ orderId: order.id, orderName: order.name, carrying: false, kind: 'block', say: clear(order.name, elsewhere) }); continue }
    // A partner rides on exactly this parcel, or on no parcel at all: one recorded as riding elsewhere (another order, or
    // an older number of this one) must never leave on this number, and a record that cannot be read is not guessed.
    const skip = (say: string) => lines.push({ orderId: order.id, orderName: order.name, carrying: false, kind: 'skip', say: `${say} Loupe leaves it unfulfilled; ask the owner.` })
    const rides = ridesOnOf(partner)
    if (item.rider && !rides) { skip(`${order.name}'s slip record of this parcel cannot be read.`); continue }
    if (rides && (rides.order !== slip.order_number || rides.number !== number)) { skip(`${order.name}'s slip says it rides on order ${rides.order}'s parcel (${rides.number}).`); continue }
    if (item.rider) {
      const [other] = await claiming((await riderListings.get(item.number)!).filter(row => row.order_id !== slip.order_id && row.strip.tracking?.number !== number), deps)
      if (other) { skip(`${order.name} is also on ${other.order_name}'s slip, which carries ${other.strip.tracking?.number}.`); continue }
    }
    const own = partner.strip.tracking?.number
    // A listed partner not riding on this parcel whose own slip names another courier family (DTDC X, D tracking and a roll
    // sticker are one): its courier diverged after it was listed (lead, 8 Dec). A slip that names none is untouched.
    const ridesHere = !!rides && rides.order === slip.order_number && rides.number === number
    const itsCourier = ridesHere ? null : handCourier(partner.strip)
    const ownCourier = itsCourier && family(itsCourier) !== (carrier === 'Delhivery' ? 'Delhivery' : 'DTDC') ? itsCourier : undefined
    lines.push(partnerLine(order, number, carrier, { heldAtPrint: item.heldAtPrint, older: item.number < slip.order_number, olderInParcel: item.number < newest, parcelAddress, rider: item.rider, takenOut: !!partner.strip.takenOut, edited: flagged, ...(ownCourier ? { ownCourier } : {}), ...(own && own !== number ? { ownNumber: own } : {}) }))
  }
  const here = new Map<string, ScanParcelRow>()
  if (anchorId) for (const row of rows.filter(item => item.parcel_id === anchorId).sort((a, b) => Number(a.status === 'fulfilled') - Number(b.status === 'fulfilled'))) if (!here.has(row.order_id)) here.set(row.order_id, row)
  return { number, carrier, anchorId, lines: editedStop(lines, edited), orders: fresh, rows: here, boxes }
}

/** R5.6: a parcel that came back goes again on its latest re-send's number. The orders that left with one of its earlier
 * numbers are its orders now: the carrying order and every order its slip names or that rides on it (`againLine`). Only
 * the latest re-send sends; an older one was replaced. Nothing is written in the Dispatch list: the orders are fulfilled. */
async function resent(slip: LinedSlipRow, number: string, deps: ScanDeps): Promise<Resolved | Early> {
  const t = slip.strip.tracking!, name = slip.order_name, sent = t.resent ?? [], latest = sent.at(-1)!
  if (latest.number !== number) return { code: 'resent_replaced', outcome: stop(`This number was replaced by ${latest.number}. Do not send this parcel with this slip.`, number, name) }
  const carrier = scanCarrier(number, latest.courier ?? t.courier)
  if (!carrier || carrier === 'mismatch') return { code: 'courier_mismatch', outcome: stop(`This number does not match the courier on ${name}'s slip. Do not send this parcel; ask the owner.`, number, name) }
  const went = bookedNumbers(slip.strip).filter(item => item !== number), listed = (slip.strip.with ?? []).map(item => item.number)
  const [carryingOrder, listedRows, riderRows] = await Promise.all([deps.readOrder(slip.order_id), listed.length ? deps.slipsByNumbers(listed) : Promise.resolve([]), deps.ridersOf(number, slip.order_number)])
  const partners = [...listedRows, ...riderRows].filter((row, i, all) => row.order_id !== slip.order_id && all.findIndex(other => other.order_id === row.order_id) === i)
  const reads = await Promise.all(partners.map(row => deps.readOrder(row.order_id).catch(cause => { if (cause instanceof OrderUnavailableError) return null; throw cause })))
  const others = reads.filter((order): order is DispatchOrderDetail => !!order)
  // R7.8: an older order the slip recorded as held left with the parcel on the hold word the scan let go; it goes again.
  const heldAtPrint = new Set([...(slip.strip.heldWith ?? []), ...(slip.strip.with ?? []).filter(item => item.status === 'HOLD').map(item => item.number)])
  const lines = [againLine(carryingOrder, number, went, { bookedFor: latest.addressKey })!, ...reads.map((order, i) => order && againLine(order, number, went, null, heldAtPrint.has(partners[i].order_number))).filter((line): line is ScanLine => !!line)]
  const stopped = stoppedOrder(partners.filter(row => lines.some(line => line.orderId === row.order_id)))
  if (stopped) return { code: 'cancelled_number', outcome: bookingStop(stopped, number, name) }
  return { number, carrier, anchorId: null, lines, orders: new Map([carryingOrder, ...others].map(order => [order.id, order])), rows: new Map(), boxes: [], again: went }
}
/** Each order of a re-sent parcel: the fulfilment it left with takes the new number (one call, the customer told), and a
 * re-read decides. The carrying order first, the others once it went. One `dispatch.sent_again` event: the day's count. */
async function sendAgain(p: Resolved, went: readonly string[], by: string, deps: ScanDeps): Promise<ScanOutcome> {
  const [carrying, ...partners] = p.lines, results = new Map<string, PushResult>()
  if (deps.store.claimTracking) {
    const answer = await deps.store.claimTracking({ item: null, requestId: null, now: deps.now(), source: carrying.orderId,
      members: p.lines.map(line => line.orderId), carrier: p.carrier, number: p.number, boxes: [] })
    if (answer !== 'claimed') return stop(answer === 'busy' ? 'Check this parcel again.' : answer.blocked, p.number, carrying.orderName)
  }
  const one = async (line: ScanLine): Promise<PushResult> => {
    const result = (status: PushResult['status'], message: string): PushResult => ({ orderId: line.orderId, orderName: line.orderName, status, message })
    let failure = ''
    try { await deps.updateTracking({ fulfillmentId: leftWith(p.orders.get(line.orderId)!.fulfillments, went)[0].id, company: p.carrier, number: p.number }) } catch (cause) { failure = why(cause) }
    try { if (sameNumber(await deps.readOrder(line.orderId), p.number)) return result('fulfilled', `Sent again with ${p.carrier} ${p.number}.`) } catch { failure ||= 'Shopify could not be read after the change.' }
    return result('failed', `${failure || 'Shopify does not show the new number.'} ${SCAN_STEP.check}`)
  }
  if (carrying.kind === 'fulfil') results.set(carrying.orderId, await one(carrying))
  if (carrying.kind === 'already' || results.get(carrying.orderId)?.status === 'fulfilled') for (const result of await Promise.all(partners.filter(line => line.kind === 'fulfil').map(one))) results.set(result.orderId, result)
  await audit(deps, null, 'dispatch.sent_again', { origin: 'scan', tracking: p.number, carrier: p.carrier, was: went, orders: p.lines.map(line => ({ order: line.orderName, kind: line.kind, status: results.get(line.orderId)?.status ?? null })), ...took(deps) }, by)
  const lines = p.lines.map((line): ScanOutcomeLine => {
    const result = results.get(line.orderId)
    if (result) return { orderName: line.orderName, tone: result.status === 'fulfilled' ? 'green' : 'red', say: result.message }
    return line.kind === 'fulfil' ? { orderName: line.orderName, tone: 'amber', say: `Not sent: ${carrying.orderName} was not sent again first.` } : shown([line])[0]
  })
  const done = [...results.values()].filter(result => result.status === 'fulfilled').length, todo = p.lines.filter(line => line.kind === 'fulfil').length
  if (done < todo) return { ...card('red', 'Not finished', `${done} of ${todo} order${todo === 1 ? '' : 's'} sent again with ${p.number}. Read each order below.`, p.number, carrying.orderName, lines), fulfilled: done }
  return { ...card(lines.some(line => line.tone === 'red' || line.tone === 'amber') ? 'amber' : 'green', 'Sent again', `Done. Put it with the ${p.carrier} parcels.`, p.number, carrying.orderName, lines), fulfilled: done }
}

/** The carrying order first; partners only once it is fulfilled, now or earlier with this number, then side by side, each
 * under its own claim. Never throws once anything was sent: every order's result is on the card. The history rows written
 * alongside are awaited before the answer. */
async function send(p: Resolved, by: string, deps: ScanDeps): Promise<ScanOutcome> {
  const [carrying, ...partners] = p.lines
  const recorded: Promise<void>[] = []
  let parcelId: string, carryingRow: ParcelOrderRow
  const known = p.rows.get(carrying.orderId)
  if (known) { parcelId = known.parcel_id; carryingRow = known }
  else {
    try { const opened = await deps.openParcel({ number: p.number, carrier: p.carrier, order: { id: carrying.orderId, name: carrying.orderName }, by }); parcelId = opened.parcelId; carryingRow = opened.row; if (opened.recorded) recorded.push(opened.recorded) }
    catch (cause) {
      await audit(deps, null, 'dispatch.scanned', { origin: 'scan', tracking: p.number, outcome: 'not_started', error: why(cause), ...took(deps) }, by)
      return stop(`Nothing was sent: ${why(cause)}`, p.number, carrying.orderName, shown(p.lines))
    }
  }
  const results = new Map<string, PushResult>()
  const plainParcel = !partners.some(line => SENDS.includes(line.kind))
  let marked = false, audited = false
  const markPushed = () => { marked = true; return guard('dispatch markPushed write failed', () => deps.store.markPushed(parcelId, by, deps.now(), { carrier: p.carrier, number: p.number })) }
  const history = (status: (line: ScanLine) => PushResult['status'] | null) => {
    audited = true
    const statuses = p.lines.map(status), sent = p.lines.filter(line => SENDS.includes(line.kind)).map(status).filter(item => item !== null)
    return audit(deps, parcelId, sent.every(item => item === 'fulfilled') ? 'dispatch.pushed' : 'dispatch.failed', { origin: 'scan', tracking: p.number, carrier: p.carrier, orders: p.lines.map((line, i) => ({ order: line.orderName, kind: line.kind, status: statuses[i] })), ...took(deps) }, by)
  }
  const going = partners.filter(line => SENDS.includes(line.kind))
  let partnersRun: Promise<unknown> | null = null
  /** The partners, side by side, each under its own claim; started once, as soon as the carrying order is known fulfilled. */
  const sendPartners = () => (partnersRun ??= Promise.all(going.map(async line => {
    let row: ParcelOrderRow | undefined = p.rows.get(line.orderId)
    if (!row) {
      let added: WrittenRow | null
      try { added = await deps.addRow(parcelId, { id: line.orderId, name: line.orderName }, by, { parcelOf: carrying.orderName, tracking: p.number }) }
      catch { results.set(line.orderId, { orderId: line.orderId, orderName: line.orderName, status: 'failed', message: `Loupe could not add ${line.orderName} to this parcel, so nothing was sent for it. Scan again.` }); return }
      if (!added) { results.set(line.orderId, { orderId: line.orderId, orderName: line.orderName, status: 'failed', message: `${line.orderName} has another number typed under All In progress orders at the foot of the Hand list, so nothing was sent for it. Clear it there first.` }); return }
      row = added.row
      if (added.recorded) recorded.push(added.recorded)
    }
    results.set(line.orderId, await sendLine(line, row, line.kind === 'fulfil' ? ['IN_PROGRESS'] : LIFTED, p, by, deps, recorded))
  })))
  // What depends only on the carrying order's outcome goes out beside its row's result: the partners, the parcel's pushed
  // mark, and for a parcel with no partner to send, its history row.
  const beside = (status: 'fulfilled' | 'failed') => {
    if (status === 'fulfilled' && going.length) void sendPartners()
    return Promise.all([status === 'fulfilled' ? markPushed() : null, plainParcel ? history(line => (line === carrying ? status : null)) : null])
  }
  // An already-fulfilled carrying order goes through too, so its row in this parcel is settled (sendPlan: done) and the
  // list never shows a shipped order as staged.
  results.set(carrying.orderId, await sendLine(carrying, carryingRow, carrying.kind === 'release' ? LIFTED : null, p, by, deps, recorded, beside))
  const first = results.get(carrying.orderId)!
  const carried = !first.blocked && (carrying.kind === 'already' || first.status === 'fulfilled')
  if (carried && going.length) await sendPartners()
  // What this scan sent; an already-fulfilled carrying order's row settlement is bookkeeping, not a fulfilment.
  const sent = p.lines.filter(line => SENDS.includes(line.kind) && results.has(line.orderId)).map(line => results.get(line.orderId)!)
  // The writes after the fulfilments do not depend on each other: they go out together, and all land before the answer.
  await Promise.all([
    ...recorded,
    !marked && sent.some(result => result.status === 'fulfilled') ? markPushed() : null,
    audited ? null : history(line => results.get(line.orderId)?.status ?? null),
  ])

  if (first.blocked) return bookingStop(first.message, p.number, carrying.orderName)
  const lines: ScanOutcomeLine[] = p.lines.map(line => {
    const result = SENDS.includes(line.kind) ? results.get(line.orderId) : undefined
    if (!result) return SENDS.includes(line.kind) ? { orderName: line.orderName, tone: 'amber', say: `Not sent: ${carrying.orderName} was not fulfilled first.` } : { orderName: line.orderName, tone: toneOf[line.kind], say: line.say }
    if (result.status === 'busy') return { orderName: line.orderName, tone: 'amber', say: `An earlier scan is fulfilling ${line.orderName} right now. Wait a moment, then scan again.` }
    return { orderName: line.orderName, tone: result.status === 'fulfilled' ? 'green' : 'red', say: result.message }
  })
  const fulfilled = sent.filter(result => result.status === 'fulfilled').length
  const todo = p.lines.filter(line => SENDS.includes(line.kind)).length
  if (sent.some(result => result.status === 'failed')) return { ...card('red', 'Not finished', `${fulfilled} of ${todo} order${todo === 1 ? '' : 's'} fulfilled with ${p.number}. Read each order below.`, p.number, carrying.orderName, lines), fulfilled }
  if (sent.some(result => result.status === 'busy')) return { ...card('amber', 'Busy', 'An earlier scan, on this phone or another, is fulfilling this parcel. Wait a moment, then scan again.', p.number, carrying.orderName, lines), fulfilled }
  const notes = lines.some(line => line.tone === 'red' || line.tone === 'amber')
  // What to do with the parcel now (lead, 7 Dec): the order, courier and number are already on the plate above it.
  const done = p.lines.length > 1 ? `Done, ${fulfilled} order${fulfilled === 1 ? '' : 's'} sent. Put it with the ${p.carrier} parcels.` : `Done. Put it with the ${p.carrier} parcels.`
  return { ...card(notes ? 'amber' : 'green', 'Fulfilled', done, p.number, carrying.orderName, lines), fulfilled }
}

/** One order and its row in the parcel: the order as the classification read it, a held partner's hold released (R7.8),
 * then the shared push of one row. `statuses` null = the carrying order's own (`packedStatuses`). */
async function sendLine(line: ScanLine, row: ParcelOrderRow, statuses: readonly string[] | null, p: Resolved, by: string, deps: ScanDeps, recorded: Promise<void>[], beside?: (status: 'fulfilled' | 'failed') => Promise<unknown>): Promise<PushResult> {
  const name = line.orderName, parcelId = row.parcel_id
  const result = (status: PushResult['status'], message: string): PushResult => ({ orderId: line.orderId, orderName: name, status, message })
  if (row.status === 'fulfilled') {
    // Loupe's row says fulfilled. Only Shopify can say whether that is still true: a fulfilment cancelled in Admin
    // leaves the row behind, and a carrying order that is not really fulfilled must not send its partners.
    try { if (sameNumber(await deps.readOrder(line.orderId), p.number)) return result('fulfilled', `Already fulfilled with ${p.carrier} ${p.number}.`) }
    catch { return result('failed', `Shopify could not be read, so nothing was sent for ${name}. Scan again.`) }
    return result('failed', `Loupe's record says ${name} was fulfilled with ${p.number}, but Shopify does not show it. Nothing was sent; ask the owner.`)
  }
  const failRow = async (message: string) => { await guard('dispatch fail write failed', () => deps.store.fail(row.id, message)); return result('failed', message) }
  let order = p.orders.get(line.orderId)!
  let releasedNow = false
  const onHold = line.kind === 'release' ? order.fulfillmentOrders.filter(item => item.status === 'ON_HOLD') : []
  const held = onHold.map(item => item.id)
  if (held.length) {
    // Only a hold whose reason is OTHER is ever released (R7.8), checked again on the order this send uses.
    const reasons = unreleasable(order)
    if (reasons) return failRow(heldFor(name, reasons))
    // A hold that is only a note word or a tag has nothing to release in Shopify. A lost answer is normal: the re-read decides,
    // and a rescan finds the order released (lifted) and finishes it.
    let refusal = ''
    // Only the OTHER holds read a moment ago are named: a hold of another reason placed since is never freed, and leaves the
    // order on hold, so nothing is sent for it.
    try { await deps.releaseHolds(onHold.map(item => ({ fulfillmentOrderId: item.id, holdIds: (item.holds ?? []).filter(hold => hold.reason === 'OTHER').map(hold => hold.id) }))) } catch (cause) { refusal = why(cause) }
    try { order = await deps.readOrder(line.orderId) }
    catch {
      await audit(deps, parcelId, 'dispatch.hold_release_failed', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number, fulfillment_orders: held, error: refusal || null, checked: false }, by)
      return failRow(`Loupe asked Shopify to release the hold of ${name} but could not check it, so nothing was sent for it. Scan this parcel again to finish it.`)
    }
    if (order.fulfillmentOrders.some(item => item.status === 'ON_HOLD')) {
      await audit(deps, parcelId, 'dispatch.hold_release_failed', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number, fulfillment_orders: held, error: refusal || null, checked: true }, by)
      return failRow(`Shopify did not release the hold of ${name}${refusal ? ` (${refusal})` : ''}, so nothing was sent for it. Scan this parcel again.`)
    }
    releasedNow = true
    recorded.push(audit(deps, parcelId, 'dispatch.hold_released', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number, fulfillment_orders: held }, by))
  }
  // Released, but not sent: say so, so the line never reads as sent and the rescan (the order now reads lifted) finishes it.
  // A job that lost the claim after release must alert too: the next run may see only OPEN.
  const unsent = (outcome: PushResult): PushResult => (releasedNow && !outcome.blocked && (outcome.status === 'failed' || (deps.releaseOlder && outcome.status === 'busy'))
    ? { ...outcome, status: 'failed', message: `${name}'s hold was released, but it was not fulfilled: ${outcome.message.replace(SCAN_STEP.check, '').replace(SCAN_STEP.again, '').trim()} Scan this parcel again to finish it.` } : outcome)
  if (releasedNow && deps.releaseOlder) {
    const before = p.orders.get(line.orderId)!
    if (!PAID.has(order.financialStatus)) return unsent(await failRow(`${name} is no longer fully paid.`))
    if (addressKey(order) !== addressKey(before)) return unsent(await failRow(`${name}'s address changed.`))
    if (before.linesComplete && before.lines && editedNow(false, slipLines({ lines: before.lines }), order)) return unsent(await failRow(editedSay(name)))
  }
  const plan = sendPlan(order, p.carrier, p.number, statuses ?? packedStatuses(order))
  if (plan.kind === 'refuse') return unsent(await failRow(plan.reason))
  const members = p.lines.filter(claimMember).map(l => l.orderId)
  return unsent(await pushRow(row, plan, p.carrier, p.number, deps, { members, boxes: p.boxes, source: p.lines[0].orderId }, SCAN_STEP, beside))
}
