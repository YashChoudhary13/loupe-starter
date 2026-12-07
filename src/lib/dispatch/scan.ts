import { orderScan } from '@/lib/qc/order-scan'
import type { SlipPrintRow } from '@/lib/slips/types'
import { normalizeTracking, trackingProblem } from './carrier'
import { audit, CHECK, guard, pushRow, type PushDeps, type PushResult } from './push'
import { carryingLine, expectationOf, nextStep, packedStatuses, partnerLine, RELEASED, sameExpectation, scanCarrier, SENDS, sendPlan, type ScanExpectation, type ScanKind, type ScanLine } from './scan-plan'
import type { Carrier, DispatchOrderDetail, ParcelOrderRow, ParcelOrderStatus } from './types'

/**
 * Scan to fulfil (D191). One scan of the tracking barcode on a packing slip: the slip row that carries the number names
 * the carrying order, its `with` names the partners, every order is read fresh from Shopify and classified
 * (`scan-plan.ts`), and the parcel is fulfilled through the Dispatch machinery (`pushRow`: row claim, one mutation,
 * a re-read decides). All I/O is behind `deps`, so the sequence is testable without Shopify or a database.
 */
export type ScanTone = 'green' | 'amber' | 'red'
export interface ScanOutcomeLine { orderName: string; tone: ScanTone | 'plain'; say: string }
export interface ScanOutcome {
  tone: ScanTone; title: string; say: string; number: string
  /** The carrying order, shown in big type beside the number. */
  order: string | null
  lines: ScanOutcomeLine[]
  /** Present when the confirm sheet must be shown; sent back unchanged with "Fulfil N orders". */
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
  /** Every Dispatch row of these orders, any status, with its parcel's number and carrier. */
  parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]>
  /** Orders whose hold a scan released for this parcel (`dispatch.hold_releasing`). */
  releasedIn(parcelId: string): Promise<Set<string>>
  /** The carrying order's parcel for this number, created with its row when there is none. */
  openParcel(input: { number: string; carrier: Carrier; order: { id: string; name: string }; by: string }): Promise<string>
  /** The order's row in this parcel, added when missing; null when the order is open in another parcel. */
  addRow(parcelId: string, order: { id: string; name: string }, by: string): Promise<ParcelOrderRow | null>
  /** Single attempt; only a re-read says whether the hold is gone. */
  releaseHolds(fulfillmentOrderIds: readonly string[]): Promise<void>
}

interface Resolved { number: string; carrier: Carrier; anchorId: string | null; lines: ScanLine[] }
interface Early { outcome: ScanOutcome; code: string; parcelId?: string | null; detail?: Record<string, unknown> }
const card = (tone: ScanTone, title: string, say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []): ScanOutcome => ({ tone, title, say, number, order, lines, fulfilled: 0 })
const stop = (say: string, number: string, order: string | null = null, lines: ScanOutcomeLine[] = []) => card('red', 'Stop', say, number, order, lines)
const toneOf: Record<ScanKind, ScanOutcomeLine['tone']> = { fulfil: 'plain', release: 'plain', finish: 'plain', already: 'green', stop: 'red', cancelled: 'red', skip: 'amber' }
const shown = (lines: readonly ScanLine[]): ScanOutcomeLine[] => lines.map(line => ({ orderName: line.orderName, tone: toneOf[line.kind], say: line.say }))
const why = (cause: unknown) => (cause instanceof Error ? cause.message : 'Loupe could not finish.')
const SCAN_CHECK = 'Check the order in Shopify, then scan again.'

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
    return scanned(card('red', 'Changed', 'This parcel changed since the sheet was shown. Nothing was sent. Scan it again.', number, order, shown(lines)), 'changed', anchorId, { orders })
  }
  if (step === 'stop') return scanned(stop(lines[0].say, number, order, shown(lines.slice(1))), 'stop', anchorId, { orders })
  if (step === 'nothing') {
    const notes = lines.some(line => line.kind !== 'already')
    return scanned(card(notes ? 'amber' : 'green', 'Already fulfilled', `Nothing left to fulfil for ${number}.`, number, order, shown(lines)), 'already', anchorId, { orders })
  }
  if (step === 'confirm' && !confirmed) {
    const sends = lines.filter(line => SENDS.includes(line.kind)).length
    const outcome: ScanOutcome = { ...card('amber', 'Check, then confirm', `Read each order, then fulfil ${sends} order${sends === 1 ? '' : 's'} with ${number}.`, number, order, shown(lines)), confirm: expectationOf(number, lines), sends }
    return scanned(outcome, 'confirm', anchorId, { orders })
  }
  return send(found, by, deps)
}

/** From the number to classified lines, or an answer that ends the scan before anything is written. */
async function resolve(number: string, deps: ScanDeps): Promise<Resolved | Early> {
  if (orderScan(number)) return { code: 'order_barcode', outcome: card('amber', 'Order barcode', 'That is the order barcode. Scan the tracking barcode.', number) }
  const problem = trackingProblem(number)
  if (problem) return { code: 'not_tracking', outcome: card('amber', 'Not a tracking number', problem, number) }
  const live = await deps.liveSlips(number)
  if (!live.length) {
    const [gone] = await deps.cancelledSlips(number)
    if (!gone) return { code: 'unknown', outcome: card('amber', 'Not a Loupe number', 'Loupe did not assign this number. Nothing was fulfilled. For D, Tirupati and India Post parcels, type the number against the order in the list below.', number) }
    const [now] = (await deps.slipsListing(gone.order_number)).filter(row => row.order_id !== gone.order_id)
    const travels = now ? ` ${gone.order_name} now travels with ${now.order_name} (${now.strip.tracking!.number}).` : ''
    return { code: 'cancelled_number', detail: { order: gone.order_name, travels_with: now?.order_name ?? null }, outcome: stop('This number was cancelled. Do not send this parcel with this slip.', number, gone.order_name, [{ orderName: gone.order_name, tone: 'red', say: `It was ${gone.order_name}'s number.${travels}` }]) }
  }
  if (live.length > 1) return { code: 'two_slips', outcome: stop(`This number is on two slips: ${live.map(row => row.order_name).join(' and ')}. Do not send this parcel; ask the owner.`, number) }
  const slip = live[0], tracking = slip.strip.tracking!, name = slip.order_name
  const carrier = scanCarrier(slip.strip.carrier)
  if (!carrier) return { code: 'carrier', outcome: stop(`This slip's courier is ${slip.strip.carrier ?? 'not set'}, and a scan fulfils only DTDC numbers Loupe booked. Do not send this parcel; ask the owner.`, number, name) }
  if (tracking.error) return { code: 'address_changed', outcome: stop(`${name}'s address changed after this number was booked, and the number was not cancelled (${tracking.error}). Do not send this parcel with this slip; reprint the slip.`, number, name) }
  const [claimed] = (await deps.slipsListing(slip.order_number)).filter(row => row.order_id !== slip.order_id && row.strip.tracking!.number !== number)
  if (claimed) return { code: 'two_parcels', outcome: stop(`${name} is also on ${claimed.order_name}'s slip, which carries ${claimed.strip.tracking!.number}. Do not send this parcel until the owner says which parcel it is in.`, number, name) }

  // Partners: the orders this slip lists, and nothing else. Each got a slip or a baseline row in the same print.
  const partners = slip.strip.with ?? []
  const partnerSlips = partners.length ? await deps.slipsByNumbers(partners.map(item => item.number)) : []
  const slipOf = (n: number) => partnerSlips.filter(row => row.order_number === n)
  const ids = [slip.order_id, ...partners.flatMap(item => (slipOf(item.number).length === 1 ? [slipOf(item.number)[0].order_id] : []))]

  const rows = await deps.parcelRowsOf(ids)
  const mine = rows.filter(row => row.order_id === slip.order_id)
  const open = mine.find(row => row.status !== 'fulfilled')
  if (open && (open.tracking_number !== number || open.carrier !== carrier)) return { code: 'staged_elsewhere', outcome: stop(`${name} is staged in the list below with ${open.tracking_number ?? 'no number'}. Clear it there, then scan again.`, number, name) }
  const anchorId = open?.parcel_id ?? mine.find(row => row.tracking_number === number)?.parcel_id ?? null
  if (anchorId) {
    const parcel = await deps.store.loadParcel(anchorId)
    const foreign = (parcel?.orders ?? []).filter(row => row.status !== 'fulfilled' && !ids.includes(row.order_id))
    if (foreign.length) return { code: 'staged_by_hand', parcelId: anchorId, outcome: stop(`This number is also staged by hand for ${foreign.map(row => row.order_name).join(', ')} in the list below. Clear it there, then scan again.`, number, name) }
  }
  const released = anchorId ? await deps.releasedIn(anchorId) : new Set<string>()
  const fresh = new Map((await Promise.all(ids.map(id => deps.readOrder(id)))).map(order => [order.id, order]))

  const lines: ScanLine[] = [carryingLine(fresh.get(slip.order_id)!, number, carrier, tracking.addressKey ?? '')]
  for (const item of partners) {
    const found = slipOf(item.number)
    const skip = (orderName: string, say: string, orderId = `missing:${item.number}`): ScanLine => ({ orderId, orderName, carrying: false, kind: 'skip', say })
    if (found.length !== 1) { lines.push(skip(`Order ${item.number}`, `Order ${item.number} is on the slip, but Loupe has ${found.length ? 'two slips' : 'no slip'} for it. Loupe leaves it unfulfilled; ask the owner.`)); continue }
    const partner = found[0], order = fresh.get(partner.order_id)!
    const elsewhere = rows.find(row => row.order_id === partner.order_id && row.status !== 'fulfilled' && row.parcel_id !== anchorId)
    if (elsewhere) { lines.push(skip(order.name, `${order.name} is staged in the list below with ${elsewhere.tracking_number ?? 'no number'}. Loupe leaves it unfulfilled; clear it there and scan again.`, order.id)); continue }
    const own = partner.strip.tracking?.number
    lines.push(partnerLine(order, number, carrier, { releasedEarlier: released.has(order.id), ...(own && own !== number ? { ownNumber: own } : {}) }))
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
  if (carrying.kind === 'fulfil') results.set(carrying.orderId, await sendLine(parcelId, carrying, null, p, by, deps))
  const carried = carrying.kind === 'already' || results.get(carrying.orderId)?.status === 'fulfilled'
  if (carried) for (const line of partners) if (SENDS.includes(line.kind)) results.set(line.orderId, await sendLine(parcelId, line, line.kind === 'fulfil' ? ['IN_PROGRESS'] : RELEASED, p, by, deps))
  const sent = [...results.values()]
  if (sent.some(result => result.status === 'fulfilled')) await guard('dispatch markPushed write failed', () => deps.store.markPushed(parcelId, by, deps.now(), { carrier: p.carrier, number: p.number }))
  await audit(deps, parcelId, sent.every(result => result.status === 'fulfilled') ? 'dispatch.pushed' : 'dispatch.failed', { origin: 'scan', tracking: p.number, carrier: p.carrier, orders: p.lines.map(line => ({ order: line.orderName, kind: line.kind, status: results.get(line.orderId)?.status ?? null })) }, by)

  const lines: ScanOutcomeLine[] = p.lines.map(line => {
    const result = results.get(line.orderId)
    if (!result) return SENDS.includes(line.kind) ? { orderName: line.orderName, tone: 'amber', say: `Not sent: ${carrying.orderName} was not fulfilled first.` } : { orderName: line.orderName, tone: toneOf[line.kind], say: line.say }
    if (result.status === 'busy') return { orderName: line.orderName, tone: 'amber', say: `Another phone is fulfilling ${line.orderName} right now. Wait a moment, then scan again.` }
    return { orderName: line.orderName, tone: result.status === 'fulfilled' ? 'green' : 'red', say: result.message.replace(CHECK, SCAN_CHECK) }
  })
  const fulfilled = sent.filter(result => result.status === 'fulfilled').length
  const todo = p.lines.filter(line => SENDS.includes(line.kind)).length
  if (sent.some(result => result.status === 'failed')) return { ...card('red', 'Not finished', `${fulfilled} of ${todo} order${todo === 1 ? '' : 's'} fulfilled with ${p.number}. Read each order below.`, p.number, carrying.orderName, lines), fulfilled }
  if (sent.some(result => result.status === 'busy')) return { ...card('amber', 'Busy', 'Another phone is fulfilling this parcel. Wait a moment, then scan again.', p.number, carrying.orderName, lines), fulfilled }
  const notes = lines.some(line => line.tone === 'red' || line.tone === 'amber')
  return { ...card(notes ? 'amber' : 'green', 'Fulfilled', `${fulfilled} order${fulfilled === 1 ? '' : 's'} fulfilled with DTDC ${p.number}. Shopify tells the customer.`, p.number, carrying.orderName, lines), fulfilled }
}

/** One order: its row in the parcel, a held partner's hold released (recorded first), then the shared push of one row.
 * `statuses` null = the carrying order's own. */
async function sendLine(parcelId: string, line: ScanLine, statuses: readonly string[] | null, p: Resolved, by: string, deps: ScanDeps): Promise<PushResult> {
  const name = line.orderName
  const result = (status: PushResult['status'], message: string): PushResult => ({ orderId: line.orderId, orderName: name, status, message })
  let row: ParcelOrderRow | null
  try { row = await deps.addRow(parcelId, { id: line.orderId, name }, by) }
  catch { return result('failed', `Loupe could not add ${name} to this parcel, so nothing was sent for it. Scan again.`) }
  if (!row) return result('failed', `${name} is staged in the list below with another number, so nothing was sent for it.`)
  if (row.status === 'fulfilled') return result('fulfilled', `Already fulfilled with ${p.carrier} ${p.number}.`)
  const target = row
  const failRow = (message: string) => guard('dispatch fail write failed', () => deps.store.fail(target.id, message))

  if (line.kind === 'release') {
    let order: DispatchOrderDetail
    try { order = await deps.readOrder(line.orderId) } catch { return result('failed', `Shopify could not be read, so the hold of ${name} was not touched. Scan again.`) }
    const held = order.fulfillmentOrders.filter(item => item.status === 'ON_HOLD').map(item => item.id)
    if (held.length) {
      // Recorded before the release: the record is what lets a rescan finish a released partner whose fulfilment failed.
      try { await deps.store.record(parcelId, 'dispatch.hold_releasing', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number }, by) }
      catch { return result('failed', `Loupe could not record the release, so the hold of ${name} was not touched and nothing was sent for it. Scan again.`) }
      let refusal = ''
      try { await deps.releaseHolds(held) } catch (cause) { refusal = `: ${why(cause)}` }
      let after: DispatchOrderDetail
      try { after = await deps.readOrder(line.orderId) }
      catch { const message = `Loupe asked Shopify to release the hold of ${name} but could not check it, so nothing was sent for it. Scan this parcel again to finish it.`; await failRow(message); return result('failed', message) }
      if (after.fulfillmentOrders.some(item => item.status === 'ON_HOLD')) { const message = `Shopify did not release the hold of ${name}${refusal}, so nothing was sent for it.`; await failRow(message); return result('failed', message) }
      await audit(deps, parcelId, 'dispatch.hold_released', { origin: 'scan', order_id: line.orderId, order: name, tracking: p.number }, by)
    }
  }
  let plan
  try { const order = await deps.readOrder(line.orderId); plan = sendPlan(order, p.carrier, p.number, statuses ?? packedStatuses(order)) }
  catch { return result('failed', `Shopify could not be read, so nothing was sent for ${name}. Scan again.`) }
  let outcome: PushResult
  if (plan.kind === 'refuse') { await failRow(plan.reason); outcome = result('failed', plan.reason) }
  else outcome = await pushRow(target, plan, p.carrier, p.number, deps)
  if (outcome.status === 'failed' && (line.kind === 'release' || line.kind === 'finish')) outcome = { ...outcome, message: `${name}'s hold was released, but it was not fulfilled: ${outcome.message.replace(CHECK, '').trim()} Scan this parcel again to finish it.` }
  return outcome
}
