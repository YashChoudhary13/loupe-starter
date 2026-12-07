import { describe, expect, it } from 'vitest'
import { carryingLine, nextStep, partnerLine, sameExpectation, scanCarrier, sendPlan, type PartnerFacts, type ScanLine } from '@/lib/dispatch/scan-plan'
import { planPush } from '@/lib/dispatch/plan'
import { addressKey } from '@/lib/slips/dtdc'
import type { DispatchOrderDetail, DispatchFulfillmentOrder } from '@/lib/dispatch/types'

const N = 'X1234567'
const fo = (changes: Partial<DispatchFulfillmentOrder> = {}): DispatchFulfillmentOrder => ({ id: 'fo1', status: 'IN_PROGRESS', canFulfil: true, remaining: 3, locationId: 'loc1', complete: true, ...changes })
const heldFo = fo({ status: 'ON_HOLD', canFulfil: false, holds: [{ id: 'h1', reason: 'OTHER' }] })
const openFo = fo({ status: 'OPEN' })
const order = (changes: Partial<DispatchOrderDetail> = {}): DispatchOrderDetail => ({
  id: 'gid://shopify/Order/1', name: 'Qimati1', closed: false, cancelledAt: null, fulfillmentOrdersComplete: true, fulfillments: [], fulfillmentOrders: [fo()],
  financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', note: null, tags: [], phone: '+919800000001',
  shippingAddress: { name: 'R. Sharma', phone: '+919800000001', address1: '12 MI Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }, ...changes,
})
const here = addressKey(order())
const carrying = (o: DispatchOrderDetail, key = here) => carryingLine(o, N, 'DTDC', key)
const partner = (o: DispatchOrderDetail, facts: Partial<PartnerFacts> = {}) => partnerLine(o, N, 'DTDC', { heldAtPrint: false, older: true, parcelAddress: here, ...facts })
const fulfilled = (number: string | null, status = 'SUCCESS') => ({ id: 'f1', status, tracking: [{ company: 'DTDC', number }] })
const closedFo = fo({ status: 'CLOSED', canFulfil: false, remaining: 0 })

describe('the carrying order (R7.6)', () => {
  const cases: [string, Partial<DispatchOrderDetail>, ScanLine['kind'], RegExp][] = [
    ['In progress', {}, 'fulfil', /will be fulfilled/],
    ['cancelled', { cancelledAt: '2026-12-07T05:00:00Z' }, 'stop', /cancelled/],
    ['already fulfilled with this number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, 'already', /already fulfilled with this number/],
    ['archived after it was fulfilled with this number', { closed: true, fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, 'already', /already fulfilled/],
    ['archived', { closed: true }, 'stop', /archived/],
    ['on hold in Shopify', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, 'stop', /on hold \(on hold in Shopify\)/],
    ['any part on hold, another part In progress', { fulfillmentOrders: [fo(), { ...heldFo, id: 'fo2' }] }, 'stop', /on hold/],
    ['held by a hold word in its note', { note: 'Wait for the customer' }, 'stop', /note says "Wait for the customer"/],
    ['held by a hold tag', { tags: ['hold'] }, 'stop', /tag hold/],
    ['scheduled', { fulfillmentStatus: 'SCHEDULED' }, 'stop', /scheduled in Shopify/],
    ['not paid', { financialStatus: 'PENDING' }, 'stop', /not paid \(pending\)/],
    ['refunded', { financialStatus: 'REFUNDED' }, 'stop', /not paid/],
    ['fulfilled with another number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled('X999')] }, 'stop', /already fulfilled with DTDC X999/],
    ['partly fulfilled with another number', { fulfillments: [fulfilled('X999')] }, 'stop', /X999/],
    ['fulfilled without a number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(null)] }, 'stop', /no tracking number/],
    ['not In progress', { fulfillmentOrders: [openFo] }, 'stop', /not In progress/],
    ['too large', { fulfillmentOrdersComplete: false }, 'stop', /too large/],
    ['items at two locations', { fulfillmentOrders: [fo(), fo({ id: 'fo2', locationId: 'loc2' })] }, 'stop', /two locations/],
  ]
  for (const [name, changes, kind, say] of cases) it(name, () => { const line = carrying(order(changes)); expect(line.kind).toBe(kind); expect(line.say).toMatch(say); expect(line.carrying).toBe(true) })
  it('stops when the address changed after the number was booked, or no address was recorded with it', () => {
    expect(carrying(order({ shippingAddress: { ...order().shippingAddress!, address1: '14 MI Road' } }))).toMatchObject({ kind: 'stop', say: expect.stringMatching(/address changed after the slip printed[\s\S]*reprint the slip/) })
    expect(carrying(order({ phone: '+919800000002', shippingAddress: { ...order().shippingAddress!, phone: '+919800000002' } })).kind).toBe('stop')
    expect(carrying(order(), '').kind).toBe('stop')
  })
  it('a cancelled fulfilment with this number does not count as fulfilled', () => { expect(carrying(order({ fulfillments: [fulfilled(N, 'CANCELLED')] })).kind).toBe('fulfil') })
  it('never says "fulfilment order"', () => { for (const [, changes] of cases) expect(carrying(order(changes)).say).not.toMatch(/fulfil+ment order/i) })
})

describe('a partner (R7.7 to R7.9)', () => {
  const lifted = { heldAtPrint: true, older: true }
  const cases: [string, Partial<DispatchOrderDetail>, Partial<PartnerFacts>, ScanLine['kind'], RegExp][] = [
    ['In progress', {}, {}, 'fulfil', /will be fulfilled/],
    ['already fulfilled with this number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, {}, 'already', /this number/],
    ['already fulfilled with another number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled('X999')] }, {}, 'already', /X999/],
    ['cancelled', { cancelledAt: '2026-12-07T05:00:00Z' }, {}, 'out', /Take its items out/],
    ['put on hold after the slip printed', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, {}, 'out', /put on hold after the slip printed[\s\S]*Take its items out/],
    ['held by a note word after the slip printed', { note: 'hold for now' }, {}, 'out', /put on hold after the slip printed/],
    ['a rider the slip does not record, on hold in Shopify: its hold may be older than the slip', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, { rider: true }, 'out', /^Qimati1 does not go with this parcel: on hold in Shopify\. If its pieces are in the box, take them out\.$/],
    ['a rider held by a note word', { note: 'hold for now' }, { rider: true }, 'out', /^Qimati1 does not go with this parcel: note says "hold for now"\. If its pieces are in the box, take them out\.$/],
    ['a rider held by a tag', { tags: ['HOLD'] }, { rider: true }, 'out', /^Qimati1 does not go with this parcel: tag HOLD\. If its pieces are in the box, take them out\.$/],
    ['older, held at print, still held in Shopify: goes with the parcel, its hold released at the tap (R7.8)', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, lifted, 'release', /^Was on hold\. Goes with this parcel\.$/],
    ['older, held at print by its note, note still there: goes with the parcel', { note: 'pending payment', fulfillmentOrders: [openFo] }, lifted, 'release', /^Was on hold\. Goes with this parcel\.$/],
    ['older, held at print by a tag, In progress: goes with the parcel', { tags: ['HOLD'] }, lifted, 'release', /Goes with this parcel/],
    ['older, held at print, not fully paid: red, its items out (R7.7)', { financialStatus: 'PARTIALLY_PAID', fulfillmentOrders: [openFo] }, lifted, 'out', /^Qimati1 is no longer fully paid \(partially paid\)\. Take its items out of the parcel\.$/],
    ['older, held at print, still held, not fully paid: never released, its items out', { financialStatus: 'PENDING', fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /no longer fully paid \(pending\)/],
    ['older, held at print, held for fraud risk: never released, its items out (R7.8)', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false, holds: [{ id: 'h1', reason: 'HIGH_RISK_OF_FRAUD' }] })], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /^Qimati1 is on hold in Shopify for high risk of fraud\. Take its items out of the parcel; ask the owner\.$/],
    ['older, held at print, OTHER beside an incorrect-address hold: never released', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false, holds: [{ id: 'h1', reason: 'OTHER' }, { id: 'h2', reason: 'INCORRECT_ADDRESS' }] })], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /for incorrect address\./],
    ['older, held at print, awaiting payment on a second fulfilment: never released', { fulfillmentOrders: [heldFo, fo({ id: 'fo2', status: 'ON_HOLD', canFulfil: false, holds: [{ id: 'h1', reason: 'AWAITING_PAYMENT' }] })], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /for awaiting payment\./],
    ['older, held at print, a hold whose reason was not read: never released', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false })], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /for a reason Loupe could not read/],
    ['older, held at print by its note, a Shopify OTHER hold added since: released with it', { note: 'hold', fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, lifted, 'release', /Goes with this parcel/],
    ['older, held at print, still held, another address: never released', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD', shippingAddress: { ...order().shippingAddress!, zip: '302002' } }, lifted, 'skip', /address differs from the parcel/],
    ['older, held at print, still held, cancelled: red, take its items out', { cancelledAt: '2026-12-07T05:00:00Z', fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, lifted, 'out', /cancelled[\s\S]*Take its items out/],
    ['older, held at print, still held, archived: never released', { closed: true, fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, lifted, 'skip', /archived/],
    ['older, held at print, still held, its own live number: never released', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD' }, { ...lifted, ownNumber: 'X7777777' }, 'skip', /own number X7777777/],
    ['older, held at print, scheduled: nothing Shopify would fulfil once released', { fulfillmentStatus: 'SCHEDULED', fulfillmentOrders: [fo({ status: 'SCHEDULED', canFulfil: false })] }, lifted, 'skip', /does not offer to fulfil/],
    ['older, held at print, held, too large: refused before anything is released', { fulfillmentOrders: [heldFo], fulfillmentStatus: 'ON_HOLD', fulfillmentOrdersComplete: false }, lifted, 'skip', /too large/],
    ['older, held at print, hold lifted, open: leaves with the parcel', { fulfillmentOrders: [openFo], fulfillmentStatus: 'UNFULFILLED' }, lifted, 'lifted', /hold is lifted/],
    ['older, held at print, hold lifted, In progress: leaves with the parcel', {}, lifted, 'lifted', /hold is lifted/],
    ['older, held at print, lifted, but Shopify offers no fulfilment', { fulfillmentOrders: [fo({ status: 'OPEN', canFulfil: false })] }, lifted, 'skip', /does not offer to fulfil/],
    ['older, held at print, lifted, but the address differs', { fulfillmentOrders: [openFo], shippingAddress: { ...order().shippingAddress!, zip: '302002' } }, lifted, 'skip', /address differs from the parcel/],
    ['newer, held at print, still held: amber, the parcel goes on', { fulfillmentOrders: [heldFo] }, { heldAtPrint: true, older: false }, 'skip', /newer than this parcel/],
    ['newer, held at print, lifted since: still not in this parcel', { fulfillmentOrders: [openFo] }, { heldAtPrint: true, older: false }, 'skip', /newer than this parcel/],
    ['open, never held: not In progress', { fulfillmentOrders: [openFo] }, {}, 'skip', /not In progress/],
    ['partly fulfilled with another number', { fulfillments: [fulfilled('X999')] }, {}, 'skip', /partly fulfilled with DTDC X999/],
    ['archived', { closed: true }, {}, 'skip', /archived/],
    ['no longer paid: red, its items out (R7.7)', { financialStatus: 'REFUNDED' }, {}, 'out', /^Qimati1 is no longer fully paid \(refunded\)\. Take its items out of the parcel\.$/],
    ['voided', { financialStatus: 'VOIDED' }, {}, 'out', /no longer fully paid/],
    ['another address', { shippingAddress: { ...order().shippingAddress!, address1: 'Shop 4, Johari Bazaar' } }, {}, 'skip', /address differs from the parcel/],
    ['another phone', { phone: '+919811111111', shippingAddress: { ...order().shippingAddress!, phone: '+919811111111' } }, {}, 'skip', /address differs/],
    ['its own live number', {}, { ownNumber: 'X7777777' }, 'skip', /own number X7777777/],
    ['scheduled', { fulfillmentStatus: 'SCHEDULED', fulfillmentOrders: [fo({ status: 'SCHEDULED', canFulfil: false })] }, {}, 'out', /scheduled/],
  ]
  for (const [name, changes, facts, kind, say] of cases) it(name, () => { const line = partner(order(changes), facts); expect(line.kind).toBe(kind); expect(line.say).toMatch(say); expect(line.carrying).toBe(false) })
  it('only an older partner held at print may be fulfilled when it is not In progress', () => {
    const open = order({ fulfillmentOrders: [openFo] })
    expect(partner(open, { heldAtPrint: true, older: true }).kind).toBe('lifted')
    expect(partner(open, { heldAtPrint: false, older: true }).kind).toBe('skip')
    expect(partner(open, { heldAtPrint: true, older: false }).kind).toBe('skip')
  })
})

describe('what happens next (R7.10)', () => {
  const line = (kind: ScanLine['kind'], carryingOrder = false): ScanLine => ({ orderId: kind, orderName: kind, carrying: carryingOrder, kind, say: '' })
  it('fulfils a plain parcel at once', () => {
    expect(nextStep([line('fulfil', true)])).toBe('now')
    expect(nextStep([line('fulfil', true), line('already')])).toBe('now')
  })
  it('asks for one tap for anything else that sends', () => {
    expect(nextStep([line('fulfil', true), line('fulfil')])).toBe('confirm')
    expect(nextStep([line('fulfil', true), line('out')])).toBe('confirm')
    expect(nextStep([line('fulfil', true), line('skip')])).toBe('confirm')
    expect(nextStep([line('already', true), line('lifted')])).toBe('confirm')
  })
  it('stops on the carrying order or on a partner that blocks, and does nothing when nothing is left', () => {
    expect(nextStep([line('stop', true), line('fulfil')])).toBe('stop')
    expect(nextStep([line('fulfil', true), line('fulfil'), line('block')])).toBe('stop')
    expect(nextStep([line('already', true), line('out'), line('already')])).toBe('nothing')
  })
  it('a confirm matches only the same number and the same verdict for every order', () => {
    const shown = { number: N, lines: [{ orderId: 'a', kind: 'fulfil' as const }, { orderId: 'b', kind: 'lifted' as const }] }
    expect(sameExpectation(shown, structuredClone(shown))).toBe(true)
    expect(sameExpectation(shown, { ...shown, number: 'X7654321' })).toBe(false)
    expect(sameExpectation(shown, { ...shown, lines: [shown.lines[0], { orderId: 'b', kind: 'fulfil' }] })).toBe(false)
    expect(sameExpectation(shown, { ...shown, lines: [shown.lines[0]] })).toBe(false)
  })
})

describe('the carrier and the plan', () => {
  it('only an X-series number is DTDC; D-series and anything else is not fulfilled by a scan', () => {
    expect(scanCarrier('X40000731901')).toBe('DTDC'); expect(scanCarrier('X40000731901', 'DTDC')).toBe('DTDC')
    for (const other of ['D1007316001', '7300013001', '241600000001', '9000000000001', 'ER100731001IN', 'x40000731901', '']) expect(scanCarrier(other)).toBeNull()
  })
  it('takes the courier recorded on the slip, and stops when it and a known shape disagree (D194, design 2.4 point 26)', () => {
    for (const number of ['90000000000017', '900000000017', '9000000000001']) expect(scanCarrier(number, 'Delhivery')).toBe('Delhivery')
    for (const number of ['X40000731901', 'D1007316001']) expect(scanCarrier(number, 'Delhivery')).toBe('mismatch')
    expect(scanCarrier('90000000000017')).toBe('mismatch'); expect(scanCarrier('90000000000017', 'DTDC')).toBe('mismatch')
  })
  it('never plans a second fulfilment with a number the order already carries, even with items left', () => {
    expect(sendPlan(order({ fulfillments: [fulfilled(N)] }), 'DTDC', N, ['IN_PROGRESS'])).toEqual({ kind: 'done', fulfillmentId: 'f1' })
  })
  it('fulfils open items only when asked to; the hand list keeps refusing them (R7.12)', () => {
    const open = order({ fulfillmentOrders: [openFo] })
    expect(planPush(open, 'DTDC', N).kind).toBe('refuse')
    expect(sendPlan(open, 'DTDC', N, ['IN_PROGRESS']).kind).toBe('refuse')
    expect(sendPlan(open, 'DTDC', N, ['OPEN', 'IN_PROGRESS'])).toEqual({ kind: 'fulfil', fulfillmentOrderIds: ['fo1'] })
  })
})
