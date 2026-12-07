import { describe, expect, it } from 'vitest'
import { carryingLine, nextStep, partnerLine, sameExpectation, scanCarrier, sendPlan, type ScanLine } from '@/lib/dispatch/scan-plan'
import { addressKey } from '@/lib/slips/dtdc'
import type { DispatchOrderDetail, DispatchFulfillmentOrder } from '@/lib/dispatch/types'

const N = 'X1234567'
const fo = (changes: Partial<DispatchFulfillmentOrder> = {}): DispatchFulfillmentOrder => ({ id: 'fo1', status: 'IN_PROGRESS', canFulfil: true, remaining: 3, locationId: 'loc1', complete: true, ...changes })
const order = (changes: Partial<DispatchOrderDetail> = {}): DispatchOrderDetail => ({
  id: 'gid://shopify/Order/1', name: 'Qimati1', closed: false, cancelledAt: null, fulfillmentOrdersComplete: true, fulfillments: [], fulfillmentOrders: [fo()],
  financialStatus: 'PAID', note: null, tags: [], phone: '+919800000001',
  shippingAddress: { name: 'R. Sharma', phone: '+919800000001', address1: '12 MI Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }, ...changes,
})
const booked = addressKey(order())
const carrying = (o: DispatchOrderDetail, key = booked) => carryingLine(o, N, 'DTDC', key)
const partner = (o: DispatchOrderDetail, facts = {}) => partnerLine(o, N, 'DTDC', { releasedEarlier: false, ...facts })
const fulfilled = (number: string | null, status = 'SUCCESS') => ({ id: 'f1', status, tracking: [{ company: 'DTDC', number }] })
const closedFo = fo({ status: 'CLOSED', canFulfil: false, remaining: 0 })

describe('the carrying order', () => {
  const cases: [string, Partial<DispatchOrderDetail>, ScanLine['kind'], RegExp][] = [
    ['In progress', {}, 'fulfil', /will be fulfilled/],
    ['cancelled', { cancelledAt: '2026-12-07T05:00:00Z' }, 'stop', /cancelled/],
    ['already fulfilled with this number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, 'already', /already fulfilled with this number/],
    ['archived after it was fulfilled with this number', { closed: true, fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, 'already', /already fulfilled/],
    ['archived', { closed: true }, 'stop', /archived/],
    ['on hold in Shopify', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false })] }, 'stop', /on hold in Shopify/],
    ['partly on hold', { fulfillmentOrders: [fo(), fo({ id: 'fo2', status: 'ON_HOLD', canFulfil: false })] }, 'stop', /on hold/],
    ['held by its note', { note: 'Wait for the customer' }, 'stop', /on hold: note says/],
    ['held by a tag', { tags: ['hold'] }, 'stop', /on hold: tag hold/],
    ['not paid', { financialStatus: 'PENDING' }, 'stop', /not paid/],
    ['fulfilled with another number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled('X999')] }, 'stop', /already fulfilled with DTDC X999/],
    ['partly fulfilled with another number', { fulfillments: [fulfilled('X999')] }, 'stop', /X999/],
    ['fulfilled without a number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(null)] }, 'stop', /no tracking number/],
    ['not In progress', { fulfillmentOrders: [fo({ status: 'OPEN' })] }, 'stop', /not In progress/],
    ['too large', { fulfillmentOrdersComplete: false }, 'stop', /too large/],
    ['items at two locations', { fulfillmentOrders: [fo(), fo({ id: 'fo2', locationId: 'loc2' })] }, 'stop', /two locations/],
  ]
  for (const [name, changes, kind, say] of cases) it(name, () => { const line = carrying(order(changes)); expect(line.kind).toBe(kind); expect(line.say).toMatch(say); expect(line.carrying).toBe(true) })
  it('stops a parcel whose delivery address changed after the number was booked', () => {
    expect(carrying(order({ shippingAddress: { ...order().shippingAddress!, address1: '14 MI Road' } }))).toMatchObject({ kind: 'stop', say: expect.stringMatching(/address changed/) })
  })
  it('a cancelled fulfilment with this number does not count as fulfilled', () => { expect(carrying(order({ fulfillments: [fulfilled(N, 'CANCELLED')] })).kind).toBe('fulfil') })
  it('never says "fulfilment order"', () => { for (const [, changes] of cases) expect(carrying(order(changes)).say).not.toMatch(/fulfilment order/i) })
})

describe('a partner', () => {
  const cases: [string, Partial<DispatchOrderDetail>, object, ScanLine['kind'], RegExp][] = [
    ['In progress', {}, {}, 'fulfil', /will be fulfilled/],
    ['on hold: its hold will be released', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false })] }, {}, 'release', /hold will be released/],
    ['open after an earlier scan released its hold', { fulfillmentOrders: [fo({ status: 'OPEN' })] }, { releasedEarlier: true }, 'finish', /released by an earlier scan/],
    ['already fulfilled with this number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled(N)] }, {}, 'already', /this number/],
    ['already fulfilled with another number', { fulfillmentOrders: [closedFo], fulfillments: [fulfilled('X999')] }, {}, 'already', /X999/],
    ['cancelled', { cancelledAt: '2026-12-07T05:00:00Z' }, {}, 'cancelled', /Take its items out/],
    ['partly fulfilled with another number', { fulfillments: [fulfilled('X999')] }, {}, 'skip', /partly fulfilled with DTDC X999/],
    ['archived', { closed: true }, {}, 'skip', /archived/],
    ['not paid', { financialStatus: 'PENDING' }, {}, 'skip', /not paid/],
    ['held by its note', { note: 'pending payment', fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false })] }, {}, 'skip', /cannot release/],
    ['with its own live number', {}, { ownNumber: 'X7777777' }, 'skip', /own number X7777777/],
    ['open, never released by a scan', { fulfillmentOrders: [fo({ status: 'OPEN' })] }, {}, 'skip', /not In progress/],
    ['scheduled', { fulfillmentOrders: [fo({ status: 'SCHEDULED', canFulfil: false })] }, {}, 'skip', /not In progress/],
    ['held, but at two locations', { fulfillmentOrders: [fo({ status: 'ON_HOLD', canFulfil: false }), fo({ id: 'fo2', status: 'ON_HOLD', canFulfil: false, locationId: 'loc2' })] }, {}, 'skip', /two locations/],
  ]
  for (const [name, changes, facts, kind, say] of cases) it(name, () => { const line = partner(order(changes), facts); expect(line.kind).toBe(kind); expect(line.say).toMatch(say); expect(line.carrying).toBe(false) })
})

describe('what happens next', () => {
  const line = (kind: ScanLine['kind'], carryingOrder = false): ScanLine => ({ orderId: kind, orderName: kind, carrying: carryingOrder, kind, say: '' })
  it('fulfils a plain parcel at once', () => {
    expect(nextStep([line('fulfil', true)])).toBe('now')
    expect(nextStep([line('fulfil', true), line('already')])).toBe('now')
  })
  it('asks first for anything else that sends', () => {
    expect(nextStep([line('fulfil', true), line('fulfil')])).toBe('confirm')
    expect(nextStep([line('fulfil', true), line('cancelled')])).toBe('confirm')
    expect(nextStep([line('fulfil', true), line('skip')])).toBe('confirm')
    expect(nextStep([line('already', true), line('release')])).toBe('confirm')
  })
  it('stops on the carrying order and does nothing when nothing is left', () => {
    expect(nextStep([line('stop', true), line('fulfil')])).toBe('stop')
    expect(nextStep([line('already', true), line('cancelled'), line('already')])).toBe('nothing')
  })
  it('a confirm matches only the same number and the same verdict for every order', () => {
    const shown = { number: N, lines: [{ orderId: 'a', kind: 'fulfil' as const }, { orderId: 'b', kind: 'release' as const }] }
    expect(sameExpectation(shown, structuredClone(shown))).toBe(true)
    expect(sameExpectation(shown, { ...shown, number: 'X7654321' })).toBe(false)
    expect(sameExpectation(shown, { ...shown, lines: [shown.lines[0], { orderId: 'b', kind: 'fulfil' }] })).toBe(false)
    expect(sameExpectation(shown, { ...shown, lines: [shown.lines[0]] })).toBe(false)
  })
})

describe('the carrier and the plan', () => {
  it('maps only DTDC', () => { expect(scanCarrier('DTDC')).toBe('DTDC'); for (const other of ['Delhivery', 'Tirupati', 'Speed Post', null, undefined]) expect(scanCarrier(other)).toBeNull() })
  it('never plans a second fulfilment with a number the order already carries, even with items left', () => {
    expect(sendPlan(order({ fulfillments: [fulfilled(N)] }), 'DTDC', N, ['IN_PROGRESS'])).toEqual({ kind: 'done', fulfillmentId: 'f1' })
  })
  it('fulfils open items only when asked to', () => {
    const open = order({ fulfillmentOrders: [fo({ status: 'OPEN' })] })
    expect(sendPlan(open, 'DTDC', N, ['IN_PROGRESS']).kind).toBe('refuse')
    expect(sendPlan(open, 'DTDC', N, ['OPEN', 'IN_PROGRESS'])).toEqual({ kind: 'fulfil', fulfillmentOrderIds: ['fo1'] })
  })
})
