import { describe, expect, it, vi } from 'vitest'
import { daySummaryOf, handRows, paperTravellers, placeOf, redRows, type DayFacts, type DayOrder, type DayPage, type DaySlip, type DaySummary } from '@/lib/flow/summary'
import type { AlertRow } from '@/lib/flow/alerts'
import type { NumberCancel } from '@/lib/flow/cancels'
import type { SlipPage } from '@/lib/flow/pages'
import { NEED_ADDRESS, type Mark, type SlipOrder, type SlipStrip } from '@/lib/slips/types'

// Invented orders and numbers only. Two made-up addresses; no phone at all.
const gid = (n: number) => `gid://shopify/Order/${n}`
const ist = (local: string) => new Date(`${local}+05:30`).toISOString()
const HOME = { name: 'Test Buyer', phone: null, address1: '1 Test Lane', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }
const AWAY = { ...HOME, address1: '9 Other Road' }
/** One shape for both reads: the window's orders (`DayOrder`) and the open orders (`SlipOrder`). */
type Order = DayOrder & SlipOrder
function order(n: number, placed = '2026-12-07T10:00:00', changes: Partial<Order> = {}): Order {
  return { id: gid(n), name: `Qimati${n}`, createdAt: ist(placed), note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100,
    customer: null, shippingAddress: HOME, billingAddress: null, fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }], lines: [], cancelledAt: null, fulfillments: [], ...changes }
}
const sent = (company: string, number: string | null) => ({ fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo', status: 'CLOSED', holdReasons: [] }], fulfillments: [{ status: 'SUCCESS', tracking: [{ company, number }] }] })
const sentBy = (company: string) => sent(company, 'Q1')
const held = { note: 'hold till Friday' }
function slip(n: number, strip: Partial<SlipStrip> = {}, mark: Mark | 'BASELINE' = 'PACK', progress: DaySlip['progress'] = 'marked'): DaySlip {
  return { order_id: gid(n), order_number: n, order_name: `Qimati${n}`, mark, progress, printed_at: ist('2026-12-07T10:05:00'), strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ...strip } }
}
const x = (number: string) => ({ carrier: 'DTDC' as const, tracking: { number, addressKey: 'k' } })
const page = (n: number, kind: DayPage['kind'], state: DayPage['state'], claimed_at: string | null = null): DayPage => ({ order_id: gid(n), kind, state, claimed_at })
const printed = (n: number) => page(n, 'slip', 'printed')
const NOW = new Date(ist('2026-12-07T15:00:00'))

describe('the day summary (R8.1, R8.3)', () => {
  // One mixed window day: every kind of order the lead listed, each in exactly one place.
  const orders: Order[] = [
    order(101), order(102, undefined, sent('DTDC', 'X1000102')), order(103), order(104), order(105), order(106), order(107), order(108),
    order(109, undefined, held), order(110, undefined, { financialStatus: 'PENDING' }), order(111), order(112, undefined, sent('DTDC', 'X1000112')),
    order(113, undefined, sent('By hand', null)), order(114, undefined, sent('By hand', null)), order(115, undefined, { cancelledAt: ist('2026-12-07T11:00:00') }),
    order(116, '2026-12-07T16:29:00'), order(117, '2026-12-07T16:31:00'), order(118, undefined, { shippingAddress: null }), order(119), order(120), order(121),
    order(122, undefined, { fulfillmentOrders: [{ id: 'fo122', status: 'OPEN', holdReasons: [] }] }), order(123), order(124), order(125, undefined, held),
    order(126, undefined, sent('India Post', 'ER100000126IN')), order(127), order(128), order(129), order(130), order(131, undefined, sent('DTDC', 'D1000131')),
    order(100, '2026-12-06T16:30:59'),
  ]
  const slips: DaySlip[] = [
    slip(101, x('X1000101')), slip(102, x('X1000102')), slip(103, { carrier: 'DTDC', dTracking: true }), slip(104, { carrier: 'Tirupati' }),
    slip(105, { carrier: 'Speed Post' }), slip(106, { carrier: 'International' }), slip(107, { carrier: 'DTDC', roll: true }),
    slip(108, { carrier: 'DTDC', ridesOn: { order: 101, number: 'X1000101', courier: 'DTDC' } }, 'CLUB'), slip(109, { carrier: 'DTDC' }, 'HOLD'),
    slip(111, { carrier: 'DTDC' }), slip(112, { carrier: 'DTDC', tracking: { number: 'X1000112', addressKey: 'k', resent: [{ number: 'X1000912', at: ist('2026-12-07T09:00:00') }] } }),
    slip(113, { carrier: 'DTDC', dTracking: true }), slip(115, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000115'] } }),
    slip(118, { flags: [NEED_ADDRESS] }), slip(119, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000119'] } }),
    slip(120, { carrier: 'Delhivery', tracking: { number: '12345678901234', addressKey: 'k', courier: 'Delhivery' } }), slip(121, { carrier: 'Delhivery' }),
    slip(122, x('X1000122'), 'PACK', 'failed'), slip(123, { carrier: 'DTDC', tracking: { number: 'X1000123', addressKey: 'k', boxes: [{ number: 'X2000123' }] } }),
    slip(124, { carrier: 'DTDC' }), slip(125, { carrier: 'DTDC', ridesOn: { order: 101, number: 'X1000101', courier: 'DTDC' } }, 'HOLD'),
    slip(127, x('X1000127')), slip(128, { carrier: 'DTDC' }, 'HOLD'), slip(129, { carrier: 'DTDC' }), slip(130, { carrier: 'DTDC', dTracking: true }, 'BASELINE'),
    slip(131, { carrier: 'DTDC', dTracking: true }),
  ]
  const pages: DayPage[] = [
    ...[101, 102, 103, 104, 105, 106, 107, 108, 112, 113, 115, 118, 119, 120, 121, 122, 123, 128, 131].map(printed),
    page(109, 'slip', 'printed'), page(111, 'slip', 'red'), page(119, 'address', 'queued'), page(124, 'slip', 'question'),
    page(128, 'released', 'queued'), page(129, 'slip', 'working', ist('2026-12-07T14:50:00')), page(123, 'box', 'printed'),
  ]
  const facts: DayFacts = { day: '2026-12-07', orders, slips, pages, handed: new Set([gid(113)]), resent: 1, watchAt: ist('2026-12-07T14:55:00'), complete: true, now: NOW }

  it('counts every R8.1 figure', () => {
    expect(daySummaryOf(facts)).toEqual<DaySummary>({
      day: '2026-12-07', watchLastRun: ist('2026-12-07T14:55:00'), watchStale: false, orders: 30, complete: true,
      // x: 101, 102, 108 (rider), 112 (re-sent), 122 (mark failed), 123 (two boxes), 127 (before the print queue) · d: 103, 131 (fulfilled after typing) · roll: 107
      // held: 109, 110 (unpaid), 125 (held, in 101's parcel) · waiting: 116 (16:29), 128 (released, page queued), 130 (baseline) · red: 111, 124 (question), 129 (stuck page)
      dtdc: { booked: 7, notBooked: 3, x: 7, d: 2, roll: 1, fulfilled: 3, notFulfilled: 7, pickedUp: null },
      delhivery: { booked: 1, notBooked: 1, pickedUp: null, fulfilled: 0, notFulfilled: 2, pickupToday: null },
      indiaPost: 2, tirupati: 1, international: 1, byHand: 2, noCourier: 0,
      held: 3, needAddress: 1, waiting: 3, cancelled: 1, red: { booking: 3, address: 1, mark: 1 }, resent: 1,
      // the Day screen's splits · sent: x 102, 112 · d 131 · India Post 126, and By hand 113, 114 · left to scan: 101, 108, 122, 123, 127 and Delhivery 120
      // left to type: 103 (D), 107 (roll), 121 (Delhivery, not booked), 104, 105, 106
      fulfilled: 6, sent: { x: 2, d: 1, roll: 0, delhivery: 0, indiaPost: 1, tirupati: 0, international: 0, noCourier: 0 }, left: { scan: 6, type: 6 },
      needAddressOrders: ['Qimati118'], names: orders.filter(o => o.id !== gid(117) && o.id !== gid(100)).map(o => o.name),
    })
  })
  it('the Day screen\'s splits add up: what left is the couriers\' sent orders and By hand, what is left is the rest at a courier', () => {
    const s = daySummaryOf(facts), { x, d, roll, ...sent } = s.sent
    expect([x + d + roll, sent.delhivery]).toEqual([s.dtdc.fulfilled, s.delhivery.fulfilled])
    expect(Object.values(s.sent).reduce((a, b) => a + b) + s.byHand).toBe(s.fulfilled)
    const atCourier = s.dtdc.x + s.dtdc.d + s.dtdc.roll + s.delhivery.booked + s.delhivery.notBooked + s.indiaPost + s.tirupati + s.international
    expect(s.left.scan + s.left.type).toBe(atCourier - (s.fulfilled - s.byHand - s.sent.noCourier))
    expect(daySummaryOf({ ...facts, orders: [order(1, undefined, sentBy('Somebody'))], slips: [], pages: [] })).toMatchObject({ fulfilled: 1, noCourier: 1, sent: { noCourier: 1 }, left: { scan: 0, type: 0 } })
  })
  it('passes the courier checks\' answers through, and says nothing when there are none', () => {
    const at = ist('2026-12-08T09:02:00')
    const s = daySummaryOf({ ...facts, picked: { dtdc: { picked: 58, waiting: 12, at }, delhivery: null }, pickupToday: false })
    expect([s.dtdc.pickedUp, s.delhivery.pickedUp, s.delhivery.pickupToday]).toEqual([{ picked: 58, waiting: 12, at }, null, false])
  })
  it('puts every order of the window in exactly one place, and the places add up to the day\'s orders', () => {
    const s = daySummaryOf(facts)
    const places = s.dtdc.x + s.dtdc.d + s.dtdc.roll + s.delhivery.booked + s.delhivery.notBooked + s.indiaPost + s.tirupati + s.international + s.byHand + s.noCourier
      + s.held + s.needAddress + s.waiting + s.cancelled + s.red.booking + s.red.address
    expect(places).toBe(s.orders)
    expect(s.dtdc.booked + s.dtdc.notBooked).toBe(s.dtdc.x + s.dtdc.d + s.dtdc.roll)
    expect(s.dtdc.fulfilled + s.dtdc.notFulfilled).toBe(s.dtdc.x + s.dtdc.d + s.dtdc.roll)
  })
  it('an order placed at 16:29 belongs to its day; one at 16:31 to the next; one at 16:30:59 the day before to that day', () => {
    expect(daySummaryOf({ ...facts, orders: [order(116, '2026-12-07T16:29:00')] }).orders).toBe(1)
    expect(daySummaryOf({ ...facts, orders: [order(117, '2026-12-07T16:31:00')] }).orders).toBe(0)
    expect(daySummaryOf({ ...facts, day: '2026-12-08', orders: [order(117, '2026-12-07T16:31:00')] }).waiting).toBe(1)
    expect(daySummaryOf({ ...facts, orders: [order(100, '2026-12-06T16:30:59')] }).orders).toBe(0)
  })
  it('places: fulfilled wins over held, cancelled over everything, a held traveller stays held, a re-sent order counts once', () => {
    expect(placeOf(order(1, undefined, { ...held, ...sent('DTDC', 'X1') }), slip(1, x('X1')), [printed(1)], false, NOW)).toMatchObject({ place: 'dtdc', fulfilled: true })
    expect(placeOf(order(1, undefined, { cancelledAt: ist('2026-12-07T11:00:00'), ...sent('DTDC', 'X1') }), slip(1, x('X1')), [printed(1)], false, NOW)).toEqual({ place: 'cancelled' })
    expect(placeOf(order(1, undefined, held), slip(1, { carrier: 'DTDC', ridesOn: { order: 2, number: 'X2', courier: 'DTDC' } }, 'HOLD'), [printed(1)], false, NOW)).toEqual({ place: 'held' })
    expect(placeOf(order(1, undefined, sent('DTDC', 'X1')), undefined, [], false, NOW)).toMatchObject({ place: 'dtdc', series: 'x', fulfilled: true })
    expect(placeOf(order(1, undefined, sent('Somebody', 'Q1')), undefined, [], false, NOW)).toEqual({ place: 'noCourier', fulfilled: true })
    // A page queued after a release prints soon: waiting. A working page whose request died 5 minutes ago is red.
    expect(placeOf(order(1), slip(1, { carrier: 'DTDC' }), [page(1, 'slip', 'working', ist('2026-12-07T14:57:00'))], false, NOW)).toEqual({ place: 'waiting' })
    expect(placeOf(order(1), slip(1, { carrier: 'DTDC' }), [page(1, 'slip', 'working', ist('2026-12-07T14:54:00'))], false, NOW)).toEqual({ place: 'redBooking' })
    // Red booking comes before red address: a red address page is a booking that failed.
    expect(placeOf(order(1), slip(1, { carrier: 'DTDC' }), [printed(1), page(1, 'address', 'red')], false, NOW)).toEqual({ place: 'redBooking' })
    expect(placeOf(order(1), slip(1, { carrier: 'DTDC' }), [printed(1), page(1, 'address', 'working', ist('2026-12-07T14:59:00'))], false, NOW)).toEqual({ place: 'redAddress' })
    // R5.2: refunded counts as cancelled. R5.7: a failed mark that is In progress now (set by hand) is no longer red.
    expect(placeOf(order(1, undefined, { financialStatus: 'REFUNDED' }), slip(1, x('X1')), [printed(1)], false, NOW)).toEqual({ place: 'cancelled' })
    expect(placeOf(order(1), slip(1, x('X1'), 'PACK', 'failed'), [printed(1)], false, NOW)).toMatchObject({ place: 'dtdc', markFailed: false })
    // An 'added' page alone does not make an old row (printed before the queue) unprinted.
    expect(placeOf(order(1), slip(1, x('X1')), [page(1, 'added', 'queued')], false, NOW)).toMatchObject({ place: 'dtdc', booked: true })
  })
  it('a stale watcher shows red: no tick in 10 minutes, or none at all', () => {
    expect(daySummaryOf({ ...facts, watchAt: ist('2026-12-07T14:51:00') }).watchStale).toBe(false)
    expect(daySummaryOf({ ...facts, watchAt: ist('2026-12-07T14:49:59') }).watchStale).toBe(true)
    expect(daySummaryOf({ ...facts, watchAt: null })).toMatchObject({ watchStale: true, watchLastRun: null })
    expect(daySummaryOf({ ...facts, watchAt: 'not a time' }).watchStale).toBe(true)
  })
})

describe('the hand list (R6.4)', () => {
  const open = [
    order(201, '2026-12-05T12:00:00'), order(202, '2026-12-06T12:00:00'), order(203), order(204), order(205), order(206), order(207),
    order(208), order(209), order(210, undefined, held), order(211), order(212), order(213, undefined, { fulfillmentOrders: [{ id: 'fo213', status: 'OPEN', holdReasons: [] }] }),
  ]
  const slips = [
    slip(201, { carrier: 'DTDC', dTracking: true }), slip(202, { carrier: 'Tirupati' }), slip(203, { carrier: 'Speed Post' }), slip(204, { carrier: 'International' }),
    slip(205, { carrier: 'DTDC', roll: true }), slip(206, { carrier: 'Delhivery' }), slip(207, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', error: 'not booked' } }),
    slip(208, x('X1000208')), slip(209, { carrier: 'DTDC', ridesOn: { order: 208, number: 'X1000208', courier: 'DTDC' } }), slip(210, { carrier: 'DTDC', dTracking: true }),
    slip(211, { carrier: 'DTDC', dTracking: true }), slip(212, { carrier: 'DTDC', tracking: { number: 'D1000212', addressKey: 'k' } }), slip(213, { carrier: 'Tirupati' }),
  ]
  const pages = [...[201, 202, 203, 204, 205, 206, 208, 209, 210, 212, 213].map(printed), page(211, 'address', 'queued')]

  it('lists every printed parcel without a number the scan takes, not held, oldest window first, then by courier, with its age', () => {
    const rows = handRows(open, slips, pages, NOW)
    expect(rows.map(row => [row.orderName, row.courier, row.windowDay, row.ageDays])).toEqual([
      ['Qimati201', 'D tracking', '2026-12-05', 2], ['Qimati202', 'Tirupati', '2026-12-06', 1],
      ['Qimati212', 'D tracking', '2026-12-07', 0], ['Qimati213', 'Tirupati', '2026-12-07', 0], ['Qimati203', 'India Post', '2026-12-07', 0],
      ['Qimati204', 'International', '2026-12-07', 0], ['Qimati205', 'Roll sticker', '2026-12-07', 0], ['Qimati206', 'Delhivery', '2026-12-07', 0], ['Qimati207', 'DTDC', '2026-12-07', 0],
    ])
    // Left out: 208 (X, the scan), 209 (rides on X), 210 (held), 211 (its new slip waits). 213 is listed but not In progress (R7.12).
    expect(rows.find(row => row.orderName === 'Qimati213')?.inProgress).toBe(false)
    expect(rows.find(row => row.orderName === 'Qimati201')?.inProgress).toBe(true)
    // R6.5: By hand is offered on D rows only (201 a D slip, 212 a D number booked before D186); every other row types its number.
    expect(rows.filter(row => row.byHand).map(row => row.orderName)).toEqual(['Qimati201', 'Qimati212'])
  })
  it('a HOLD slip is not paper to pack from; neither is an order with nothing printed yet, or a new page still to print', () => {
    expect(handRows([order(1)], [slip(1, { carrier: 'Tirupati' }, 'HOLD')], [printed(1)], NOW)).toEqual([])
    expect(handRows([order(1)], [slip(1, { carrier: 'Tirupati' })], [page(1, 'slip', 'red')], NOW)).toEqual([])
    expect(handRows([order(1)], [slip(1, { carrier: 'Tirupati' })], [printed(1), page(1, 'address', 'queued')], NOW)).toEqual([])
    expect(handRows([order(1)], [slip(1, { carrier: 'Tirupati' })], [printed(1), page(1, 'added', 'queued')], NOW)).toHaveLength(1)
  })
  it('an X slip whose number was cancelled before its new slip printed is not in the hand list (the old paper must not leave)', () => {
    expect(handRows([order(1)], [slip(1, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000001'] } })], [printed(1)], NOW)).toEqual([])
    // A courier change to India Post prints a new slip naming it: that one is a hand-list order.
    expect(handRows([order(1)], [slip(1, { carrier: 'Speed Post', tracking: { number: '', addressKey: 'k', cancelled: ['X1000001'] } })], [printed(1)], NOW)).toHaveLength(1)
  })
  it('an order placed after 4:30 pm and printed the same evening is 0 days old, not -1', () => {
    expect(handRows([order(1, '2026-12-07T16:45:00')], [slip(1, { carrier: 'Tirupati' })], [printed(1)], NOW)[0]).toMatchObject({ windowDay: '2026-12-08', ageDays: 0 })
  })
  it('a released hold whose paper now names the newer order travels in that order\'s parcel: one row, never none', () => {
    // 100 was held when 101 printed ("bring from hold: 100"); its hold was lifted and its own page re-planned the club.
    const club = [slip(100, { carrier: 'DTDC', dTracking: true, with: [{ number: 101, status: 'In progress' }] }, 'CLUB'),
      slip(101, { carrier: 'DTDC', dTracking: true, with: [{ number: 100, status: 'HOLD' }], heldWith: [100] }, 'CLUB')]
    expect(handRows([order(100), order(101)], club, [page(100, 'slip', 'printed'), page(100, 'released', 'printed'), printed(101)], NOW))
      .toEqual([expect.objectContaining({ orderName: 'Qimati101', travelsWith: ['Qimati100'], waiting: [], held: [] })])
  })
  it('a traveller that is printed but not In progress waits on the carrying row and is not a row of its own', () => {
    const club = [slip(300, { carrier: 'Tirupati', with: [{ number: 301, status: 'Unfulfilled' }] }, 'CLUB'), slip(301, { carrier: 'Tirupati', with: [{ number: 300, status: 'Unfulfilled' }] }, 'CLUB')]
    const notMarked = order(301, undefined, { fulfillmentOrders: [{ id: 'fo301', status: 'OPEN', holdReasons: [] }] })
    expect(handRows([order(300), notMarked], club, [printed(300), printed(301)], NOW)).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: [], waiting: ['Qimati301'] })])
  })
  it('two carrying slips naming one order: the older row takes it, the other never does', () => {
    const d = { carrier: 'DTDC' as const, dTracking: true }
    const club = [slip(300, { ...d, with: [{ number: 302, status: 'Unfulfilled' }] }, 'CLUB'), slip(301, { ...d, with: [{ number: 302, status: 'Unfulfilled' }] }, 'CLUB'),
      slip(302, { ...d, with: [{ number: 300, status: 'In progress' }, { number: 301, status: 'In progress' }] }, 'CLUB')]
    expect(handRows([order(300), order(301), order(302)], club, [printed(300), printed(301), printed(302)], NOW).map(row => [row.orderName, row.travelsWith]))
      .toEqual([['Qimati300', ['Qimati302']], ['Qimati301', []]])
  })
  it('a traveller with a new page still to print waits', () => {
    const club = [slip(300, { carrier: 'Tirupati', with: [{ number: 301, status: 'Unfulfilled' }] }, 'CLUB'), slip(301, { carrier: 'Tirupati', with: [{ number: 300, status: 'Unfulfilled' }] }, 'CLUB')]
    expect(handRows([order(300), order(301)], club, [printed(300), printed(301), page(301, 'address', 'queued')], NOW)).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: [], waiting: ['Qimati301'] })])
  })
  it('names the orders its slip put in its parcel; a held one apart; a carried order is not a row of its own', () => {
    const club = [
      slip(300, { carrier: 'DTDC', dTracking: true, with: [{ number: 301, status: 'Unfulfilled' }, { number: 302, status: 'HOLD' }], heldWith: [302] }, 'CLUB'),
      slip(301, { carrier: 'DTDC', dTracking: true, with: [{ number: 300, status: 'Unfulfilled' }, { number: 302, status: 'HOLD' }], heldWith: [302] }, 'CLUB'),
      slip(302, { carrier: 'DTDC', dTracking: true }, 'CLUB + HOLD'),
    ]
    const rows = handRows([order(300), order(301), order(302, undefined, held)], club, [printed(300), printed(301), printed(302)], NOW)
    expect(rows).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: ['Qimati301'], waiting: [], held: ['Qimati302'] })])
    // Staff lifted 302's hold: until its "Hold -> In progress" page prints it is not In progress, so it waits (R7.12);
    // the row goes without it.
    const lifted = order(302, undefined, { fulfillmentOrders: [{ id: 'fo302', status: 'OPEN', holdReasons: [] }] })
    expect(handRows([order(300), order(301), lifted], club, [printed(300), printed(301), printed(302)], NOW)).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: ['Qimati301'], waiting: ['Qimati302'], held: [] })])
    // Its page printed and marked it In progress: it goes with the parcel.
    expect(handRows([order(300), order(301), order(302)], club, [printed(300), printed(301), printed(302), page(302, 'released', 'printed')], NOW)).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: ['Qimati301', 'Qimati302'], waiting: [], held: [] })])
  })
  it('no order vanishes: when the carrying order is no longer a row, its travellers are rows of their own', () => {
    const club = [slip(300, { carrier: 'DTDC', dTracking: true, with: [{ number: 301, status: 'Unfulfilled' }] }, 'CLUB'), slip(301, { carrier: 'DTDC', dTracking: true, with: [{ number: 300, status: 'Unfulfilled' }] }, 'CLUB')]
    // 300 was put on hold after print: 301 is nobody's traveller now.
    expect(handRows([order(300, undefined, held), order(301)], club, [printed(300), printed(301)], NOW).map(row => row.orderName)).toEqual(['Qimati301'])
    // 300 was fulfilled (gone from the open orders): 301 is its own row.
    expect(handRows([order(301)], club, [printed(300), printed(301)], NOW).map(row => row.orderName)).toEqual(['Qimati301'])
  })
  it('same person is R0\'s key: a different second address line or city does not split them; a different name does', () => {
    const club = [slip(300, { carrier: 'Tirupati', with: [{ number: 301, status: 'Unfulfilled' }] }, 'CLUB'), slip(301, { carrier: 'Tirupati', with: [{ number: 300, status: 'Unfulfilled' }] }, 'CLUB')]
    const flat = order(301, undefined, { shippingAddress: { ...HOME, address2: 'Flat 2', city: 'Jaipur City' } })
    expect(handRows([order(300), flat], club, [printed(300), printed(301)], NOW)).toEqual([expect.objectContaining({ orderName: 'Qimati300', travelsWith: ['Qimati301'] })])
    const other = order(301, undefined, { shippingAddress: { ...HOME, name: 'Another Buyer' } })
    expect(handRows([order(300), other], club, [printed(300), printed(301)], NOW).map(row => row.orderName)).toEqual(['Qimati300', 'Qimati301'])
  })
  it('an order whose slip names an older parcel that never named it stays its own row; another address never travels', () => {
    const later = [slip(400, { carrier: 'DTDC', dTracking: true }), slip(401, { carrier: 'DTDC', dTracking: true, with: [{ number: 400, status: 'In progress' }] }, 'CLUB')]
    expect(handRows([order(400), order(401)], later, [printed(400), printed(401)], NOW).map(row => [row.orderName, row.travelsWith])).toEqual([['Qimati400', []], ['Qimati401', []]])
    const away = [slip(500, { carrier: 'DTDC', dTracking: true, with: [{ number: 501, status: 'Unfulfilled' }] }, 'CLUB'), slip(501, { carrier: 'DTDC', dTracking: true, with: [{ number: 500, status: 'Unfulfilled' }] }, 'CLUB')]
    expect(handRows([order(500), order(501, undefined, { shippingAddress: AWAY })], away, [printed(500), printed(501)], NOW).map(row => [row.orderName, row.travelsWith])).toEqual([['Qimati500', []], ['Qimati501', []]])
  })
  it('paper travellers: none from a slip that is a hold or not the oldest; never an order with its own number or another courier', () => {
    const carrying = slip(600, { carrier: 'Tirupati', with: [{ number: 601, status: 'Unfulfilled' }, { number: 602, status: 'Unfulfilled' }, { number: 603, status: 'Unfulfilled' }] }, 'CLUB')
    const others = [slip(601, { carrier: 'Tirupati' }), slip(602, x('X1000602')), slip(603, { carrier: 'Speed Post' })]
    const all = () => true, older = { ...carrying, strip: { ...carrying.strip, with: [{ number: 599, status: 'In progress' }, ...carrying.strip.with] } }
    expect(paperTravellers(carrying, others, all).map(row => row.order_number)).toEqual([601])
    expect(paperTravellers({ ...carrying, mark: 'CLUB + HOLD' }, others, all)).toEqual([])
    expect(paperTravellers(older, [slip(599, { carrier: 'Tirupati' }), ...others], all)).toEqual([])
    // H4 (lead): an order that may not travel never carries; a carrier on paper that may not travel hands its parcel, and
    // only its parcel, to the oldest of it that may
    const held599 = slip(599, { carrier: 'Tirupati', with: [{ number: 600, status: 'Unfulfilled' }, { number: 601, status: 'Unfulfilled' }] }, 'CLUB'), not599 = (row: { order_number: number }) => row.order_number !== 599
    expect(paperTravellers(carrying, others, row => row !== carrying)).toEqual([])
    expect(paperTravellers(older, [held599, ...others], not599).map(row => row.order_number)).toEqual([599, 601])
    expect(paperTravellers(older, [slip(599, { carrier: 'Tirupati' }), ...others], not599)).toEqual([]) // 599's slip carried nothing
    expect(paperTravellers(older, others, all)).toEqual([]) // 599 no longer open: its slip is not read, so it still names an older order
    // a held carrier that point 24 put in another parcel (701's slip carried it from hold) hands nothing over (review-c's seed 45)
    const s700 = slip(700, { carrier: 'Tirupati', with: [{ number: 701, status: 'Unfulfilled' }, { number: 702, status: 'Unfulfilled' }] }, 'CLUB')
    const s701 = slip(701, { carrier: 'Tirupati', with: [{ number: 700, status: 'HOLD' }] }, 'CLUB'), s702 = slip(702, { carrier: 'Tirupati', with: [{ number: 700, status: 'Unfulfilled' }, { number: 701, status: 'Unfulfilled' }] }, 'CLUB')
    expect(paperTravellers(s701, [s700, s702], row => row.order_number !== 700).map(row => row.order_number)).toEqual([700])
  })
  it('an order a slip took out of a parcel travels with none until the mark clears: held, it shows under the carrier; clean, it is its own row (B3)', () => {
    const carrying = slip(800, { carrier: 'Tirupati', with: [{ number: 801, status: 'Unfulfilled' }] }, 'CLUB')
    const takenOut = slip(801, { carrier: 'Tirupati', takenOut: { order: 800, number: null } })
    const hand = (later: Order, row = takenOut) => handRows([order(800), later], [carrying, row], [printed(800), printed(801)], NOW).map(r => [r.orderName, r.travelsWith, r.held])
    expect(paperTravellers(carrying, [takenOut], () => true).map(row => row.order_number)).toEqual([801]) // the paper still names it
    expect(hand(order(801))).toEqual([['Qimati800', [], []], ['Qimati801', [], []]]) // clean: its own row, nothing vanishes
    expect(hand(order(801, undefined, { financialStatus: 'PARTIALLY_PAID' }))).toEqual([['Qimati800', [], ['Qimati801']]]) // unpaid: under the carrier's held
    expect(hand(order(801, undefined, { note: 'hold till Friday' }))).toEqual([['Qimati800', [], ['Qimati801']]]) // held: the same
    expect(hand(order(801), { ...takenOut, strip: { ...takenOut.strip, takenOut: { order: 790, number: 'X1000790' } } })).toEqual([['Qimati800', [], []], ['Qimati801', [], []]]) // any mark
    expect(hand(order(801), { ...takenOut, strip: { ...takenOut.strip, takenOut: null } })).toEqual([['Qimati800', ['Qimati801'], []]]) // cleared: travels again
  })
  it('the day summary still counts a marked order where its slip puts it (B3)', () => {
    // 7322 rode on 7321; a courier-change slip moved 7321 to India Post and took 7322 out; 7322's new slip has not printed.
    const carrier = slip(7321, { carrier: 'Speed Post', with: [] })
    const marked = slip(7322, { carrier: 'Speed Post', takenOut: { order: 7321, number: null } })
    const open = [order(7321), order(7322)], pages = [printed(7321), printed(7322)]
    expect(handRows(open, [carrier, marked], pages, NOW).map(row => row.orderName)).toEqual(['Qimati7321', 'Qimati7322'])
    const day = daySummaryOf({ day: '2026-12-07', orders: open, slips: [carrier, marked], pages, handed: new Set(), resent: 0, watchAt: null, complete: true, now: NOW })
    expect(day.orders).toBe(2); expect(day.indiaPost).toBe(2)
  })
})

describe('the red lists', () => {
  const at = (local: string) => ist(`2026-12-07T${local}`)
  const redPage = (n: number, changes: Partial<SlipPage>): SlipPage => ({ id: `p${n}`, order_id: gid(n), order_number: n, kind: 'slip', detail: {}, state: 'red', red_kind: 'account', red_reason: 'DTDC has no X numbers left.', red_code: 'NO_SERIES_AVAILABLE', tries: 2, next_try_at: null, red_since: at('09:00:00'), booking_ref: null, booked_number: null, claim_token: null, claimed_at: null, batch_id: null, created_by: 'office', created_at: at('08:59:00'), printed_by: null, printed_at: null, dropped_reason: null, ...changes })
  const cancel: NumberCancel = { id: 'c1', order_id: gid(710), order_number: 710, courier: 'DTDC', number: 'X1000710', reason: 'hold', state: 'due', tries: 2, next_try_at: at('10:10:00'), last_error: 'BOOKING_NOT_SYNCED', lease_token: null, created_at: at('10:00:00'), track_tries: 0, done_at: null }
  const alert: AlertRow = { id: 'a1', kind: 'mismatch', key: 'mismatch:f1', headline: 'Qimati720 was fulfilled with X9 but Loupe assigned X1000720.', lines: ['Check the parcel.'], orders: [720], channels: ['team'],
    sent: { team: { state: 'off', at: at('11:00:00'), note: 'WhatsApp is not set up.' } }, tries: 1, next_try_at: null, created_at: at('11:00:00'), sent_at: null, resolved_at: null, resolved_by: null, resolution: null, note: null }
  const owner: AlertRow = { ...alert, id: 'a2', kind: 'left_without_scan', key: 'left:X1', orders: [721, 722], channels: ['owner'], sent: {}, created_at: at('11:30:00') }
  // Four customers, each by a name of its own (the packing list groups by name and pincode).
  const who = (name: string, address1 = HOME.address1) => ({ shippingAddress: { ...HOME, name, address1 } })
  const open = [order(730, undefined, { ...who('Asha Test'), fulfillmentOrders: [{ id: 'fo730', status: 'OPEN', holdReasons: [] }] }), order(731, undefined, who('Bina Test')),
    order(740, undefined, who('Chet Test')), order(741, undefined, who('Chet Test', AWAY.address1)), order(750, undefined, who('Dev Test')), order(751, undefined, who('Dev Test'))]
  const slips = [slip(730, x('X1000730'), 'PACK', 'failed'), slip(731, x('X1000731'), 'PACK', 'failed'), slip(750, { carrier: 'DTDC', dTracking: true }), slip(751, x('X1000751'))]
  const rows = redRows({
    pages: [redPage(700, {}), redPage(701, { red_kind: 'check', red_reason: null, red_since: at('09:01:00') }), redPage(702, { red_kind: 'answer_lost', red_since: at('09:02:00') }),
      redPage(703, { red_kind: 'wait', red_since: at('09:03:00') }), redPage(704, { state: 'question', red_kind: null, detail: { older: 690 }, created_at: at('09:04:00') }),
      redPage(705, { state: 'working', red_kind: null, claimed_at: at('09:05:00') }), redPage(706, { kind: 'address', state: 'queued', red_kind: null, created_at: at('09:06:00') }),
      redPage(707, { kind: 'released', red_since: at('09:07:00') })],
    cancels: [cancel], alerts: [alert, owner], open, slips,
  })

  it('omits a stopped failed mark from Day while preserving the unset list', () => {
    const stopped = slip(730, { ownerCancel: { number: 'X1', note: 'Porter' } }, 'PACK', 'failed')
    const marks = () => redRows({ pages: [], cancels: [], alerts: [], open: [open[0]], slips: [stopped] })
    try {
      vi.stubEnv('OWNER_CANCEL', 'guard')
      expect(marks()).toEqual([])
      vi.stubEnv('OWNER_CANCEL', undefined)
      expect(marks()[0].kind).toBe('mark')
    } finally { vi.unstubAllEnvs() }
  })
  it('D222 never infers DTDC X for a stopped slip without a live number', () => {
    const partner = slip(751, { carrier: 'DTDC', ownerCancel: { number: 'X1000751', note: 'Porter' } })
    const pairs = () => redRows({ pages: [], cancels: [], alerts: [], open: open.slice(-2), slips: [slips[2], partner] })
    try {
      vi.stubEnv('OWNER_CANCEL', 'on')
      expect(pairs()).toEqual([])
      vi.stubEnv('OWNER_CANCEL', undefined)
      expect(pairs()[0].reason).toContain('different courier')
    } finally { vi.unstubAllEnvs() }
  })
  it('gathers every source in one list, longest waiting first', () => {
    expect(rows.map(row => [row.kind, row.orderName, row.actions])).toEqual([
      ['booking', 'Qimati700', ['retry', 'roll']], ['check', 'Qimati701', ['retry', 'roll']], ['answer_lost', 'Qimati702', ['retry']], ['booking', 'Qimati703', []],
      ['question', 'Qimati704', ['answer']], ['booking', 'Qimati705', ['retry']], ['address', 'Qimati706', []], ['booking', 'Qimati707', ['retry', 'roll']],
      // 10:00: the refused cancel and the two pairs (placed then); 10:05 the failed mark; then the alerts.
      ['cancel', 'Qimati710', []], ['different_address', 'Qimati740 + Qimati741', []], ['different_address', 'Qimati750 + Qimati751', []],
      ['mark', 'Qimati730', []], ['mismatch', 'Qimati720', ['resolve']], ['left_without_scan', 'Qimati721, Qimati722', ['resolve']],
    ])
  })
  it('D215 re-check 3, fix 1: a release waiting for the courier\'s status says so, never that a booking failed', () => {
    const waits = redRows({ pages: [redPage(708, { kind: 'released', red_kind: 'check', red_code: 'PROOF_UNREAD', red_reason: 'Waits for the courier\'s status. Loupe asks again by itself.' }),
      redPage(709, { kind: 'released', red_kind: 'check', red_code: 'PROOF_MORNING', red_reason: 'Waits for the courier\'s morning status (from 9:00 am).' })], cancels: [], alerts: [], open: [], slips: [] })
    expect(waits.map(row => [row.kind, row.reason])).toEqual([['check', 'Hold -> In progress: Waits for the courier\'s status. Loupe asks again by itself.'], ['check', 'Hold -> In progress: Waits for the courier\'s morning status (from 9:00 am).']])
    expect(JSON.stringify(waits)).not.toMatch(/booking/i)
  })
  it('says why, in words staff act on', () => {
    const by = (name: string) => rows.find(row => row.orderName === name)!
    expect(by('Qimati700').reason).toBe('DTDC has no X numbers left.')
    expect(by('Qimati704').reason).toBe('Is Qimati690 still in the office? Answer it before this order prints.')
    expect(by('Qimati707').reason).toBe('Hold -> In progress: DTDC has no X numbers left.')
    expect(by('Qimati710').reason).toMatch(/^DTDC has not cancelled X1000710 yet \(BOOKING_NOT_SYNCED\)\. .*no parcel may leave with this number\.$/)
    expect(by('Qimati730').reason).toBe('Shopify did not take its In progress mark. Retry the mark on Print slips.')
    expect(by('Qimati740 + Qimati741').reason).toMatch(/^Same customer, different address\./)
    expect(by('Qimati750 + Qimati751').reason).toMatch(/^Same customer, different courier\./)
  })
  it('shows for each alert whether each channel reached its people', () => {
    expect(rows.find(row => row.alertId === 'a1')).toMatchObject({ lines: ['Check the parcel.'], channels: [{ channel: 'team', state: 'off', note: 'WhatsApp is not set up.' }] })
    expect(rows.find(row => row.alertId === 'a2')?.channels).toEqual([{ channel: 'owner', state: 'waiting', note: null }])
  })
  it('a failed mark that is In progress now, held or gone is not red', () => {
    expect(rows.some(row => row.orderName === 'Qimati731')).toBe(false)
    expect(redRows({ pages: [], cancels: [], alerts: [], open: [order(730, undefined, { ...held, fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] })], slips: [slip(730, x('X1'), 'PACK', 'failed')] })).toEqual([])
    expect(redRows({ pages: [], cancels: [], alerts: [], open: [], slips: [slip(730, x('X1'), 'PACK', 'failed')] })).toEqual([])
  })
})
