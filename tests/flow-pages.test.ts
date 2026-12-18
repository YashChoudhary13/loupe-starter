import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ queue: [] as { data?: unknown; error?: unknown; count?: number }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'flow-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const next = () => Promise.resolve(db.queue.shift() ?? { data: null, error: null })
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'eq', 'in', 'or', 'lt', 'order', 'limit']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = next; builder.single = next
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
  return builder
} }) }))
import { fakeCourier } from '@/lib/couriers/fake'
import { CourierError } from '@/lib/couriers/types'
import { addressHash, assignedNumber, boxReference, lineChanges, liveNumbers, nextReference, resendReference, slipLines } from '@/lib/flow/numbers'
import { answerPage, dropPages, duePageCount, queuePage, retryPage, rollPage } from '@/lib/flow/pages'
import type { SlipStrip } from '@/lib/slips/types'

const did = (table: string, method: string) => db.calls.filter(call => call.table === table && call.method === method).map(call => call.args)
const page = (state: string, changes: Record<string, unknown> = {}) => ({ id: 'p1', order_id: 'gid://shopify/Order/9', order_number: 9, kind: 'released', detail: {}, state, red_kind: 'answer_lost', red_reason: 'lost', red_code: 'TIMEOUT', tries: 3, next_try_at: null, red_since: '2026-12-07T05:00:00Z', booking_ref: 'Qimati9', booked_number: null, claim_token: null, claimed_at: null, batch_id: null, created_by: 'w', created_at: '2026-12-07T05:00:00Z', printed_by: null, printed_at: null, dropped_reason: null, ...changes })
beforeEach(() => { db.queue.length = 0; db.calls.length = 0 })

describe('queuePage and dropPages, what other packages call (D192)', () => {
  it('queues one page and records it; a second page of the same kind is "already"; an order with no slip row is refused', async () => {
    db.queue.push({ data: { id: 'p1' } }, {})
    expect(await queuePage({ orderId: 'gid://shopify/Order/9', orderNumber: 9, kind: 'released', by: 'watcher' })).toBe('queued')
    expect(did('slip_pages', 'insert')[0]).toEqual([{ shop_domain: 'flow-test.myshopify.com', order_id: 'gid://shopify/Order/9', order_number: 9, kind: 'released', detail: {}, created_by: 'watcher' }])
    expect(did('events', 'insert')[0]).toEqual([{ entity_type: 'slip_page', entity_id: 'p1', event: 'page.queued', detail: { order: 9, kind: 'released', detail: {} }, actor: 'watcher' }])
    db.queue.push({ error: { code: '23505' } })
    expect(await queuePage({ orderId: 'gid://shopify/Order/9', orderNumber: 9, kind: 'released', by: 'watcher' })).toBe('already')
    db.queue.push({ error: { code: '23503' } })
    await expect(queuePage({ orderId: 'gid://shopify/Order/8', orderNumber: 8, kind: 'address', by: 'watcher' })).rejects.toThrow('Qimati8 has no slip from Loupe')
  })
  it('counts the instruction once for this stop while the watcher still sees the old address', async () => {
    db.queue.push({ data: [{ id: 'instruction' }] })
    expect(await queuePage({ orderId: 'gid://shopify/Order/9', orderNumber: 9, kind: 'address', by: 'watcher', stoppedNumber: 'X123456' })).toBe('already')
    expect(did('slip_pages', 'eq')).toContainEqual(['detail->>frozen', 'X123456'])
    expect(did('slip_pages', 'eq')).toContainEqual(['kind', 'address'])
    expect(did('slip_pages', 'insert')).toEqual([])
  })
  it('drops every page that has not printed, a page in a request too, with one event each', async () => {
    db.queue.push({ data: [{ id: 'p1', order_number: 9, kind: 'slip' }, { id: 'p2', order_number: 9, kind: 'added' }] })
    expect(await dropPages('gid://shopify/Order/9', 'the order was cancelled', 'watcher')).toBe(2)
    expect(did('slip_pages', 'update')[0]).toEqual([{ state: 'dropped', dropped_reason: 'the order was cancelled', claim_token: null, next_try_at: null }])
    expect(did('slip_pages', 'in')[0]).toEqual(['state', ['queued', 'working', 'red', 'question']])
    expect(did('events', 'insert').map(args => (args[0] as { event: string }).event)).toEqual(['page.dropped', 'page.dropped'])
  })
  it('counts the pages due now for the office PC: queued, red whose try has come within 2 days, claims older than 5 minutes', async () => {
    db.queue.push({ count: 3, error: null })
    expect(await duePageCount(new Date('2026-12-07T10:00:00Z'))).toBe(3)
    expect(did('slip_pages', 'or')[0]).toEqual(['state.eq.queued,and(state.eq.red,next_try_at.lte.2026-12-07T10:00:00.000Z,red_since.gt.2026-12-05T10:00:00.000Z),and(state.eq.working,claimed_at.lt.2026-12-07T09:55:00.000Z,takeovers.lt.20)'])
  })
})

describe('the actions on a waiting page', () => {
  it('Retry puts a red page back in the queue; only an "answer lost" page forgets its booking reference; a page no longer waiting is refused', async () => {
    db.queue.push({ data: page('red') }, { data: [{ id: 'p1' }], error: null }, {})
    expect((await retryPage('p1', 'staff')).order_number).toBe(9)
    expect(did('slip_pages', 'update')[0]).toEqual([{ state: 'queued', red_kind: null, red_reason: null, red_code: null, next_try_at: null, red_since: null, claim_token: null, booking_ref: null }])
    expect(did('events', 'insert')[0]![0]).toMatchObject({ event: 'page.retry', detail: { lostRef: 'Qimati9' }, actor: 'staff' })
    db.calls.length = 0
    db.queue.push({ data: page('red', { red_kind: 'check' }) }, { data: [{ id: 'p1' }], error: null }, {}) // a request died mid-booking: the reference stays for recover()
    await retryPage('p1', 'staff')
    expect(did('slip_pages', 'update')[0]![0]).not.toHaveProperty('booking_ref')
    db.queue.push({ data: page('printed') })
    await expect(retryPage('p1', 'staff')).rejects.toThrow('not waiting any more')
  })
  it('Retry and the roll sticker take a page stuck in a print only once its request is dead, never one a live request is booking (review-b B3)', async () => {
    db.queue.push({ data: page('working', { red_kind: null, claimed_at: new Date().toISOString() }) }, { data: [], error: null })
    await expect(retryPage('p1', 'staff')).rejects.toThrow('being printed right now')
    expect(did('slip_pages', 'lt')[0]![0]).toBe('claimed_at'); expect(Date.parse(did('slip_pages', 'lt')[0]![1] as string)).toBeLessThan(Date.now() - 4 * 60_000)
    db.calls.length = 0
    db.queue.push({ data: page('working', { red_kind: null, claimed_at: new Date().toISOString() }) }, { data: [], error: null })
    await expect(rollPage('p1', 'owner')).rejects.toThrow('being printed right now')
    expect(did('slip_pages', 'lt')).toHaveLength(1)
  })
  it('roll sticker queues the page to print without a number, keeping its booking reference for the row', async () => {
    db.queue.push({ data: page('red') }, { data: [{ id: 'p1' }], error: null }, {})
    await rollPage('p1', 'owner')
    expect(did('slip_pages', 'update')[0]![0]).toMatchObject({ state: 'queued', detail: { roll: true } }); expect(did('slip_pages', 'update')[0]![0]).not.toHaveProperty('booking_ref')
  })
  it('an answer to "still in the office?" goes on the page and queues it again; only a question takes an answer', async () => {
    db.queue.push({ data: page('question', { detail: { older: 5 } }) }, { error: null }, {})
    await answerPage('p1', 'left', 'staff')
    expect(did('slip_pages', 'update')[0]).toEqual([{ state: 'queued', detail: { older: 5, answers: { 5: 'left' } } }])
    db.queue.push({ data: page('red') })
    await expect(answerPage('p1', 'here', 'staff')).rejects.toThrow('answered already')
  })
})

describe('numbers on a slip row (flow/numbers.ts)', () => {
  const strip = (changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], ...changes })
  it('live numbers are the own number and the boxes; the assigned number is a re-send, the own number, or the parcel ridden on', () => {
    expect(liveNumbers(strip({ tracking: { number: 'X1', addressKey: 'k', boxes: [{ number: 'X2' }] } }))).toEqual([{ courier: 'DTDC', number: 'X1' }, { courier: 'DTDC', number: 'X2' }])
    expect(liveNumbers(strip({ tracking: { number: '', addressKey: 'k', cancelled: ['X1'] }, ridesOn: { order: 1, number: 'X9', courier: 'DTDC' } }))).toEqual([])
    expect(assignedNumber(strip({ tracking: { number: '53190000000001', addressKey: 'k', courier: 'Delhivery' } }))).toEqual({ courier: 'Delhivery', number: '53190000000001' })
    expect(assignedNumber(strip({ ridesOn: { order: 1, number: 'X9', courier: 'DTDC' } }))).toEqual({ courier: 'DTDC', number: 'X9' })
    expect(assignedNumber(strip({ tracking: { number: 'X1', addressKey: 'k', resent: [{ number: 'X5', at: 'a' }, { number: 'X6', at: 'b' }] } }))).toEqual({ courier: 'DTDC', number: 'X6' })
    expect(assignedNumber(strip({ tracking: { number: '', addressKey: 'k', cancelled: ['X1'] } }))).toBeNull(); expect(assignedNumber(strip())).toBeNull()
  })
  it('references: the order name first, then -2, -3; never one a courier may hold; boxes and re-sends their own', () => {
    expect(nextReference('Qimati9801', strip())).toBe('Qimati9801')
    expect(nextReference('Qimati9801', strip({ tracking: { number: 'X1', addressKey: 'k', ref: 'Qimati9801' } }))).toBe('Qimati9801-2')
    expect(nextReference('Qimati9801', strip({ tracking: { number: '', addressKey: 'k', ref: 'Qimati9801-2', cancelled: ['X1', 'X2'] } }))).toBe('Qimati9801-3')
    expect(nextReference('Qimati9801', strip({ tracking: { number: '', addressKey: 'k', cancelled: ['X1'] } }))).toBe('Qimati9801-2') // D184 row: booked with the plain name
    expect(nextReference('Qimati9801', strip(), 'Qimati9801')).toBe('Qimati9801-2') // a booking whose answer was lost
    expect(boxReference('Qimati9801', strip({ tracking: { number: 'X1', addressKey: 'k', boxes: [{ number: 'X2' }] } }))).toBe('Qimati9801-B3')
    expect(resendReference('Qimati9801', strip())).toBe('Qimati9801-R1')
  })
  it('Delhivery has its own space (design 2.4 point 22): -L, -L2, -L3; boxes -LB2; re-sends -LR1; DTDC numbers do not count there', () => {
    expect(nextReference('Qimati9801', strip(), null, 'Delhivery')).toBe('Qimati9801-L')
    expect(nextReference('Qimati9801', strip({ tracking: { number: 'X1', addressKey: 'k', ref: 'Qimati9801' } }), null, 'Delhivery')).toBe('Qimati9801-L')
    expect(nextReference('Qimati9801', strip({ tracking: { number: '', addressKey: 'k', courier: 'Delhivery', ref: 'Qimati9801-L', cancelled: ['53190000000001'] } }), null, 'Delhivery')).toBe('Qimati9801-L2')
    expect(nextReference('Qimati9801', strip(), 'Qimati9801-L2', 'Delhivery')).toBe('Qimati9801-L3')
    expect(nextReference('Qimati9801', strip({ tracking: { number: '', addressKey: 'k', courier: 'Delhivery', ref: 'Qimati9801-L', cancelled: ['53190000000001', 'X1'] } }))).toBe('Qimati9801-2') // one DTDC number held before
    expect(boxReference('Qimati9801', strip(), 'Delhivery')).toBe('Qimati9801-LB2'); expect(resendReference('Qimati9801', strip(), 'Delhivery')).toBe('Qimati9801-LR1')
  })
  it('E\'s three functions: the address hash is pinned, lines merge by SKU, title and variant, changes count units both ways', () => {
    expect(addressHash({ phone: '+91 90000 00001', shippingAddress: { name: 'Buyer 1', phone: null, address1: '1 Main Road', address2: null, city: 'Mumbai', provinceCode: 'MH', zip: '400001', country: 'India' } }))
      .toBe('4b758ff8f11575aa58b59a4f8c602a86796e186ee697a8ff5189da7db6bab20c') // sha256 of 'buyer1|1mainroad||mumbai|400001|9000000001'
    const line = (sku: string, quantity: number, variantTitle: string | null = null) => ({ title: 'Ring', variantTitle, sku, quantity, unfulfilledQuantity: quantity, requiresShipping: true, imageUrl: null })
    const before = slipLines({ lines: [line('RS1', 2), line('RS1', 1), line('RS2', 1, 'Red'), { ...line('TIP', 1), requiresShipping: false }] })
    expect(before).toEqual([{ key: 'RS1|Ring|', title: 'Ring', sku: 'RS1', quantity: 3 }, { key: 'RS2|Ring|Red', title: 'Ring / Red', sku: 'RS2', quantity: 1 }])
    expect(lineChanges(before, slipLines({ lines: [line('RS1', 1), line('AK9', 2)] }))).toEqual({ added: [{ title: 'Ring', sku: 'AK9', quantity: 2 }], removed: [{ title: 'Ring', sku: 'RS1', quantity: 2 }, { title: 'Ring / Red', sku: 'RS2', quantity: 1 }] })
  })
})

describe('the fake courier every package tests with', () => {
  it('answers from its script in order, throws scripted failures, then mints numbers; every call is recorded', async () => {
    const dtdc = fakeCourier('DTDC', { book: [new CourierError('account', 'NO_SERIES_AVAILABLE', 'NO_SERIES_AVAILABLE'), 'X1234567890'], track: { X1: 'picked_up' }, references: { Qimati1: 'X7' } })
    const parcel = { reference: 'Qimati1', orders: [], pieces: 1 }
    await expect(dtdc.book(parcel)).rejects.toMatchObject({ kind: 'account', code: 'NO_SERIES_AVAILABLE' })
    expect(await dtdc.book(parcel)).toBe('X1234567890'); expect(await dtdc.book(parcel)).toBe('X9000000001')
    expect((await dtdc.track(['X1', 'X2'])).get('X1')?.state).toBe('picked_up'); expect(await dtdc.findByReference('Qimati1')).toBe('X7')
    expect(dtdc.calls.book).toHaveLength(3); expect(await fakeCourier('Delhivery').book(parcel)).toBe('53190000000001'); expect(await fakeCourier('Delhivery').balance!()).toBe(5000)
  })
})
