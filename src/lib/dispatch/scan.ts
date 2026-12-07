import { orderScan } from '@/lib/qc/order-scan'
import type { SlipPrintRow } from '@/lib/slips/types'
import { addressKey } from '@/lib/slips/dtdc'
import { normalizeTracking, trackingProblem } from './carrier'
import { audit, guard, pushRow, type NextStep, type PushDeps, type PushResult } from './push'
import { carryingLine, expectationOf, LIFTED, nextStep, packedStatuses, partnerLine, ridesOnOf, sameExpectation, sameNumber, scanCarrier, SENDS, sendPlan, type ScanExpectation, type ScanKind, type ScanLine } from './scan-plan'
import type { Carrier, DispatchOrderDetail, ParcelOrderRow, ParcelOrderStatus } from './types'

/**
 * Scan to fulfil (D191). One scan of the tracking barcode on a packing slip: the slip row whose live number it is names
 * the carrying order, its `with` names the partners, every order is read fresh from Shopify and classified
 * (`scan-plan.ts`), and the parcel is fulfilled through the Dispatch machinery (`pushRow`: row claim, one mutation, a
 * re-read decides). The one hold Loupe lifts is an older partner's recorded as held at print, at the tap, after the carrying
 * order went (R7.8). All I/O is behind `deps`, so the sequence is testable without Shopify or a database.
 */
export type ScanTone = 'green' | 'amber' | 'red'
export interface ScanOutcomeLine { orderName: string; tone: ScanTone | 'plain'; say: string }
export interface ScanOutcome {
  tone: ScanTone; title: string; say: string; number: string
  /** The carrying order, shown in big type beside the number. */
  order: string | null
  lines: ScanOutcomeLine[]
  /** Present when one confirm tap is needed; sent back unchanged with "Fulfil N orders". */
  confirm?: ScanExpectation
  sends?: number
  fulfilled: number
}
export interface ScanParcelRow { parcel_id: string; order_id: string; status: ParcelOrderStatus; tracking_number: string | null; carrier: string | null }
export interface ScanDeps extends PushDeps {
  readOrder(orderId: string): Promise<DispatchOrderDetail>
  /** Slip rows whose live number is this one. */
  liveSlips(number: string): Promise<SlipPrintRow[]>
  /** Slip rows that list this number as cancelled. */
  cancelledSlips(number: string): Promise<SlipPrintRow[]>
  /** Slip rows holding a live number whose `with` lists this order number. */
  slipsListing(orderNumber: number): Promise<SlipPrintRow[]>
  slipsByNumbers(orderNumbers: readonly number[]): Promise<SlipPrintRow[]>
  /** Slip rows riding on this number or on this carrying order (`strip.ridesOn.number` / `.order`, R3.3): partners the
   * carrying slip's `with` cannot name. Returned as stored, whether or not `ridesOn` reads cleanly. */
  ridersOf(number: string, carryingOrderNumber: number): Promise<SlipPrintRow[]>
  /** Every Dispatch row of these orders, any status, with its parcel's number and carrier. */
  parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]>
  /** Every open (not fulfilled) Dispatch row in any parcel carrying this number. */
  openRowsWithNumber(number: string): Promise<{ order_id: string; order_name: string; parcel_id: string }[]>
  /** The carrying order's parcel for this number, created with its row when there is none. */
  openParcel(input: { number: string; carrier: Carrier; order: { id: string; name: string }; by: string }): Promise<string>
  /** The order's row in this parcel, added when missing; null when the order is open in another parcel. */
  addRow(parcelId: string, order: { id: string; name: string }, by: string): Promise<ParcelOrderRow | null>
  /** Releases every hold on these fulfilment orders (R7.8). Single attempt; only a re-read says whether they are free. */
  releaseHolds(fulfillmentOrderIds: readonly string[]): Promise<void>
}

interface Resolved { number: string; carrier: Carrier; anchorId: string | null; lines: ScanLine[] }
interface Early { outcome: ScanOutcome; code: string; parcelId?: string | null; detail?: Record<string, unknown> }
const card = (tone: ScanTone, title: string, say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []): ScanOutcome => ({ tone, title, say, number, order, lines, fulfilled: 0 })
const stop = (say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []) => card('red', 'Stop', say, number, order, lines)
const toneOf: Record<ScanKind, ScanOutcomeLine['tone']> = { fulfil: 'plain', release: 'plain', lifted: 'plain', already: 'green', stop: 'red', block: 'red', out: 'red', skip: 'amber' }
const shown = (lines: readonly ScanLine[]): ScanOutcomeLine[] => lines.map(line => ({ orderName: line.orderName, tone: toneOf[line.kind], say: line.say }))
const why = (cause: unknown) => (cause instanceof Error ? cause.message : 'Loupe could not finish.')
/** At the table the next step is a scan, never the list's Push. */
const SCAN_STEP: NextStep = { again: 'Scan again.', check: 'Check the order in Shopify, then scan again.', unsaved: 'Shopify has it; ask the owner to check Dispatch.' }

export async function scanParcel(code: string, by: string, deps: ScanDeps, confirmed?: ScanExpectation): Promise<ScanOutcome> {
  const number = normalizeTracking(code)
  const found = await resolve(number, deps)
  const scanned = async (outcome: ScanOutcome, name: string, parcelId: string | null, detail: Record<string, unknown> = {}) => {
    await audit(deps, parcelId, 'dispatch.scanned', { origin: 'scan', tracking: number, outcome: name, ...detail }, by)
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
    return scanned(stop(blocking.say, number, order, rest), 'stop', anchorId, { orders })
  }
  if (step === 'nothing') {
    const notes = lines.some(line => line.kind !== 'already')
    return scanned(card(notes ? 'amber' : 'green', 'Already fulfilled', `Nothing left to fulfil for ${number}.`, number, order, shown(lines)), 'already', anchorId, { orders })
  }
  if (step === 'confirm' && !confirmed) {
    const sends = lines.filter(line => SENDS.includes(line.kind)).length
    const outcome: ScanOutcome = { ...card('amber', 'Confirm', `Read each order, then fulfil ${sends} order${sends === 1 ? '' : 's'} with ${number}.`, number, order, shown(lines)), confirm: expectationOf(number, lines), sends }
    return scanned(outcome, 'confirm', anchorId, { orders })
  }
  return send(found, by, deps)
}

/** From the number to classified lines, or an answer that ends the scan before anything is written. */
async function resolve(number: string, deps: ScanDeps): Promise<Resolved | Early> {
  if (orderScan(number)) return { code: 'order_barcode', outcome: card('amber', 'Order barcode', 'That is the order barcode. Scan the tracking barcode.', number) }
  // Also what keeps an empty or short scan away from the slip rows whose number is '' (no booking).
  const problem = trackingProblem(number)
  if (problem) return { code: 'not_tracking', outcome: card('amber', 'Not a tracking number', problem, number) }
  const live = await deps.liveSlips(number)
  if (!live.length) {
    const [gone] = await deps.cancelledSlips(number)
    if (!gone) return { code: 'unknown', outcome: card('amber', 'Not a Loupe number', `Loupe did not assign this number. Nothing was fulfilled. For D, Tirupati and India Post parcels, type the number against the order in the list below.`, number) }
    // Where the order went: the parcel it rides on (R3.3), else a live slip whose `with` lists it.
    const rides = ridesOnOf(gone)
    const carrier = rides ? (await deps.slipsByNumbers([rides.order]))[0] : (await deps.slipsListing(gone.order_number)).find(row => row.order_id !== gone.order_id)
    const now = rides ? { name: carrier?.order_name ?? `Order ${rides.order}`, number: rides.number } : carrier ? { name: carrier.order_name, number: carrier.strip.tracking!.number } : null
    const travels = now ? ` ${gone.order_name} now travels with ${now.name} (${now.number}).` : ''
    return { code: 'cancelled_number', detail: { order: gone.order_name, travels_with: now?.name ?? null }, outcome: stop('This number was cancelled. Do not send this parcel with this slip.', number, gone.order_name, [{ orderName: gone.order_name, tone: 'red', say: `It was ${gone.order_name}'s number.${travels}` }]) }
  }
  if (live.length > 1) return { code: 'two_slips', outcome: stop(`Two orders carry this number: ${live.map(row => row.order_name).join(' and ')}. Do not send this parcel; ask the owner.`, number) }
  const slip = live[0], tracking = slip.strip.tracking!, name = slip.order_name
  const carrier = scanCarrier(number)
  // R7.1: a D-series parcel is meant to leave and is numbered by hand later. Not fulfilled here, and not a stop.
  if (!carrier) return { code: 'not_x', outcome: card('amber', 'Send as usual', 'Not fulfilled here. Send it as usual; its number goes in the hand list tomorrow.', number, name) }
  if (tracking.error) return { code: 'address_changed', detail: { error: tracking.error }, outcome: stop(`${name}'s address changed after the slip printed. Do not send this parcel; reprint the slip.`, number, name) }
  const [claimed] = (await deps.slipsListing(slip.order_number)).filter(row => row.order_id !== slip.order_id && row.strip.tracking!.number !== number)
  if (claimed) return { code: 'two_parcels', outcome: stop(`${name} is also on ${claimed.order_name}'s slip, which carries ${claimed.strip.tracking!.number}. Do not send this parcel until the owner says which parcel it is in.`, number, name) }
  const ridingElsewhere = ridesOnOf(slip)
  if (ridingElsewhere) return { code: 'two_parcels', outcome: stop(`${name}'s slip says it rides on order ${ridingElsewhere.order}'s parcel (${ridingElsewhere.number}), yet it carries this number. Do not send this parcel; ask the owner.`, number, name) }

  // Partners: the orders this slip recorded, and the riders that joined it after it printed (R3.3); nothing else. Each
  // order in `with` got a slip or a baseline row in the same print; a rider is its own slip row.
  const listed = slip.strip.with ?? []
  const listedSlips = listed.length ? await deps.slipsByNumbers(listed.map(item => item.number)) : []
  const heldAtPrint = new Set([...(slip.strip.heldWith ?? []), ...listed.filter(item => item.status === 'HOLD').map(item => item.number)])
  // Every row the database says rides on this number or on this order, readable or not: a rider is never dropped
  // silently, because its items are in the box. One that does not fit this parcel exactly is shown amber below.
  const riders = (await deps.ridersOf(number, slip.order_number)).filter((row, i, all) => row.order_id !== slip.order_id && !listed.some(item => item.number === row.order_number) && all.findIndex(other => other.order_id === row.order_id) === i)
  const partners: { number: number; rows: SlipPrintRow[]; heldAtPrint: boolean; rider: boolean }[] = [
    ...listed.map(item => ({ number: item.number, rows: listedSlips.filter(row => row.order_number === item.number), heldAtPrint: heldAtPrint.has(item.number), rider: false })),
    ...riders.map(row => ({ number: row.order_number, rows: [row], heldAtPrint: false, rider: true })),
  ]
  const ids = [slip.order_id, ...partners.flatMap(item => (item.rows.length === 1 ? [item.rows[0].order_id] : []))]

  // A number typed by hand in the list below is never pushed over or overwritten: the scan stops until it is cleared.
  const rows = await deps.parcelRowsOf(ids)
  const typed = (orderId: string, anchor: string | null) => rows.find(row => row.order_id === orderId && row.status !== 'fulfilled' && (row.parcel_id !== anchor || row.tracking_number !== number || row.carrier !== carrier))
  const mine = rows.filter(row => row.order_id === slip.order_id)
  const open = mine.find(row => row.status !== 'fulfilled')
  const anchorId = open && open.tracking_number === number && open.carrier === carrier ? open.parcel_id : open ? null : mine.find(row => row.tracking_number === number)?.parcel_id ?? null
  const clear = (orderName: string, row: ScanParcelRow) => `${orderName} has ${row.tracking_number ? `${row.tracking_number} typed` : 'a parcel without a number'} in the list below. Clear it there first, then scan again.`
  if (open && !anchorId) return { code: 'typed_elsewhere', outcome: stop(clear(name, open), number, name) }
  // The scanned number typed against any other order, in any open parcel: once this parcel leaves, that row would push the
  // same number to another customer, and with no open twin left the list's duplicate flag would never fire.
  const foreign = (await deps.openRowsWithNumber(number)).filter(row => !ids.includes(row.order_id))
  if (foreign.length) return { code: 'typed_elsewhere', parcelId: anchorId, outcome: stop(`This number is also typed for ${[...new Set(foreign.map(row => row.order_name))].join(', ')} in the list below. Clear it there first, then scan again.`, number, name) }
  const fresh = new Map((await Promise.all(ids.map(id => deps.readOrder(id)))).map(order => [order.id, order]))

  const carryingOrder = fresh.get(slip.order_id)!
  const lines: ScanLine[] = [carryingLine(carryingOrder, number, carrier, tracking.addressKey ?? '')]
  const parcelAddress = addressKey(carryingOrder)
  for (const item of partners) {
    const found = item.rows
    if (found.length !== 1) {
      lines.push({ orderId: `missing:${item.number}`, orderName: `Order ${item.number}`, carrying: false, kind: 'skip', say: `Order ${item.number} is on the slip, but Loupe has ${found.length ? 'two slips' : 'no slip'} for it. Loupe leaves it unfulfilled; ask the owner.` })
      continue
    }
    const partner = found[0], order = fresh.get(partner.order_id)!
    const elsewhere = typed(partner.order_id, anchorId)
    if (elsewhere) { lines.push({ orderId: order.id, orderName: order.name, carrying: false, kind: 'block', say: clear(order.name, elsewhere) }); continue }
    // A partner rides on exactly this parcel, or on no parcel at all: one recorded as riding elsewhere (another order, or
    // an older number of this one) must never leave on this number, and a record that cannot be read is not guessed.
    const skip = (say: string) => lines.push({ orderId: order.id, orderName: order.name, carrying: false, kind: 'skip', say: `${say} Loupe leaves it unfulfilled; ask the owner.` })
    const rides = ridesOnOf(partner)
    if (item.rider && !rides) { skip(`${order.name}'s slip record of this parcel cannot be read.`); continue }
    if (rides && (rides.order !== slip.order_number || rides.number !== number)) { skip(`${order.name}'s slip says it rides on order ${rides.order}'s parcel (${rides.number}).`); continue }
    if (item.rider) {
      const other = (await deps.slipsListing(partner.order_number)).find(row => row.order_id !== slip.order_id && row.strip.tracking?.number !== number)
      if (other) { skip(`${order.name} is also on ${other.order_name}'s slip, which carries ${other.strip.tracking?.number}.`); continue }
    }
    const own = partner.strip.tracking?.number
    lines.push(partnerLine(order, number, carrier, { heldAtPrint: item.heldAtPrint, older: item.number < slip.order_number, parcelAddress, ...(own && own !== number ? { ownNumber: own } : {}) }))
  }
  return { number, carrier, anchorId, lines }
}

/** The carrying order first; partners only once it is fulfilled, now or earlier with this number. Never throws once
 * anything was sent: every order's result is on the card. */
async function send(p: Resolved, by: string, deps: ScanDeps): Promise<ScanOutcome> {
  const [carrying, ...partners] = p.lines
  let parcelId: string
  try { parcelId = await deps.openParcel({ number: p.number, carrier: p.carrier, order: { id: carrying.orderId, name: carrying.orderName }, by }) }
  catch (cause) {
    await audit(deps, null, 'dispatch.scanned', { origin: 'scan', tracking: p.number, outcome: 'not_started', error: why(cause) }, by)
    return stop(`Nothing was sent: ${why(cause)}`, p.number, carrying.orderName, shown(p.lines))
  }
  const results = new Map<string, PushResult>()
  // An already-fulfilled carrying order goes through too, so its row in this parcel is settled (sendPlan: done) and the
  // list never shows a shipped order as staged.
  results.set(carrying.orderId, await sendLine(parcelId, carrying, null, p, by, deps))
  const carried = carrying.kind === 'already' || results.get(carrying.orderId)?.status === 'fulfilled'
  if (carried) for (const line of partners) if (SENDS.includes(line.kind)) results.set(line.orderId, await sendLine(parcelId, line, line.kind === 'fulfil' ? ['IN_PROGRESS'] : LIFTED, p, by, deps))
  // What this scan sent; an already-fulfilled carrying order's row settlement is bookkeeping, not a fulfilment.
  const sent = p.lines.filter(line => SENDS.includes(line.kind) && results.has(line.orderId)).map(line => results.get(line.orderId)!)
  if (sent.some(result => result.status === 'fulfilled')) await guard('dispatch markPushed write failed', () => deps.store.markPushed(parcelId, by, deps.now(), { carrier: p.carrier, number: p.number }))
  await audit(deps, parcelId, sent.every(result => result.status === 'fulfilled') ? 'dispatch.pushed' : 'dispatch.failed', { origin: 'scan', tracking: p.number, carrier: p.carrier, orders: p.lines.map(line => ({ order: line.orderName, kind: line.kind, status: results.get(line.orderId)?.status ?? null })) }, by)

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

/** One order: its row in the parcel, a fresh read, a held partner's hold released (R7.8), then the shared push of one row.
 * `statuses` null = the carrying order's own (`packedStatuses`). */
async function sendLine(parcelId: string, line: ScanLine, statuses: readonly string[] | null, p: Resolved, by: string, deps: ScanDeps): Promise<PushResult> {
  const name = line.orderName
  const result = (status: PushResult['status'], message: string): PushResult => ({ orderId: line.orderId, orderName: name, status, message })
  let row: ParcelOrderRow | null
  try { row = await deps.addRow(parcelId, { id: line.orderId, name }, by) }
  catch { return result('failed', `Loupe could not add ${name} to this parcel, so nothing was sent for it. Scan again.`) }
  if (!row) return result('failed', `${name} has another number typed in the list below, so nothing was sent for it. Clear it there first.`)
  if (row.status === 'fulfilled') {
    // Loupe's row says fulfilled. Only Shopify can say whether that is still true: a fulfilment cancelled in Admin
    // leaves the row behind, and a carrying order that is not really fulfilled must not send its partners.
    try { if (sameNumber(await deps.readOrder(line.orderId), p.number)) return result('fulfilled', `Already fulfilled with ${p.carrier} ${p.number}.`) }
    catch { return result('failed', `Shopify could not be read, so nothing was sent for ${name}. Scan again.`) }
    return result('failed', `Loupe's record says ${name} was fulfilled with ${p.number}, but Shopify does not show it. Nothing was sent; ask the owner.`)
  }
  const target = row
  const failRow = async (message: string) => { await guard('dispatch fail write failed', () => deps.store.fail(target.id, message)); return result('failed', message) }
  let order: DispatchOrderDetail
  try { order = await deps.readOrder(line.orderId) }
  catch { return result('failed', `Shopify could not be read, so nothing was sent for ${name}. Scan again.`) }
  let releasedNow = false
  const held = line.kind === 'release' ? order.fulfillmentOrders.filter(item => item.status === 'ON_HOLD').map(item => item.id) : []
  if (held.length) {
    // A hold that is only a note word or a tag has nothing to release in Shopify. A lost answer is normal: the re-read decides,
    // and a rescan finds the order released (lifted) and finishes it.
    let refusal = ''
    try { await deps.releaseHolds(held) } catch (cause) { refusal = why(cause) }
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
    await audit(deps, parcelId, 'dispatch.hold_released', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number, fulfillment_orders: held }, by)
  }
  // Released, but not sent: say so, so the line never reads as sent and the rescan (the order now reads lifted) finishes it.
  const unsent = (outcome: PushResult): PushResult => (releasedNow && outcome.status === 'failed'
    ? { ...outcome, message: `${name}'s hold was released, but it was not fulfilled: ${outcome.message.replace(SCAN_STEP.check, '').replace(SCAN_STEP.again, '').trim()} Scan this parcel again to finish it.` } : outcome)
  const plan = sendPlan(order, p.carrier, p.number, statuses ?? packedStatuses(order))
  if (plan.kind === 'refuse') return unsent(await failRow(plan.reason))
  return unsent(await pushRow(target, plan, p.carrier, p.number, deps, SCAN_STEP))
}
