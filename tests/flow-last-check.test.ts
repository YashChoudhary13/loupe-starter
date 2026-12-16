import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CourierId } from '@/lib/couriers/types'
import { OrderUnavailableError, type DispatchOrderDetail } from '@/lib/dispatch/types'
import { holdListDue, printHoldList, runHoldListCron, type CheckGap, type HoldList, type HoldListDeps, type HoldRow } from '@/lib/flow/hold-list'
import { renderCourierCheck, renderHoldList } from '@/lib/flow/hold-list-render'
import { lastCheck, type CheckDeps, type CheckSlip } from '@/lib/flow/last-check'
import type { AlertInput, PageKind } from '@/lib/flow/types'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { X, X2 } from './helpers/scan-case'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'

// D215, the last check on paper (lead's rulings, 16 Dec): the parcels Loupe booked, checked before the pickup through the scan
// engine on reads only (P3's dryScan), and the orders In progress whose only numbers are cancelled. Every parcel goes through
// the real engine over the in-memory Dispatch, slips and Shopify of the scan tests. Invented orders and numbers only.

const NOW = new Date('2026-12-16T10:10:00Z') // 15:40 IST
const W = '53190000000017'
const X3 = 'X1000000003'
type Page = { order_id: string; kind: PageKind; state: string }
const rowOf = (s: SlipPrintRow, extra: Partial<CheckSlip> = {}): CheckSlip => ({ order_id: s.order_id, order_number: s.order_number, strip: s.strip, printed_at: s.printed_at, window_day: '2026-12-16', settled_at: null, held_at: null, ...extra })
interface Setup { orders: DispatchOrderDetail[]; slips: SlipPrintRow[]; waiting?: Page[]; marks?: Record<number, Partial<CheckSlip>>; clock?: () => number }
function setup({ orders, slips, waiting = [], marks = {}, clock = () => 0 }: Setup) {
  const w = world(orders, slips)
  const alerts: AlertInput[] = [], asked: string[][] = []
  const deps: CheckDeps = {
    slips: async () => slips.map(s => rowOf(s, marks[s.order_number])),
    waiting: async ids => waiting.filter(page => ids.includes(page.order_id)),
    prefetch: async ids => { asked.push([...ids]) },
    scan: w.deps, alert: async input => { alerts.push(input) }, clock,
  }
  return { w, deps, alerts, asked, run: (scope: CourierId | 'all' = 'all', budget = 60_000) => lastCheck(NOW, scope, deps, budget) }
}
/** Each line as the owner asked (16 Dec): the parcel's order number, its tracking number, the reason in fixed words. */
const lines = (rows: { orderName: string; courier: string; reason: string; section: string; number?: string }[]) => rows.map(row => [row.section, row.orderName, row.courier, row.number, row.reason])

describe('the last check: one parcel at a time, through the scan engine on reads only', () => {
  it('a plain parcel is not on the paper, and nothing is written anywhere', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })] })
    expect(await s.run()).toMatchObject({ rows: [], unchecked: 0, parcels: 1 })
    expect([s.w.fulfil.mock.calls, s.w.parcels, s.w.rows, s.w.events, s.alerts]).toEqual([[], [], [], [], []])
  })
  it('Keep back: the carrying order cancelled, on hold, unpaid, its address changed or edited (the fixed words, no name or address)', async () => {
    const cases: [DispatchOrderDetail, Partial<NonNullable<SlipPrintRow['strip']['tracking']>>, Partial<SlipPrintRow['strip']>, string][] = [
      [shopOrder(1, 'IN_PROGRESS', { cancelledAt: '2026-12-16T09:00:00Z' }), {}, {}, 'cancelled'],
      [shopOrder(1, 'ON_HOLD'), {}, {}, 'on hold'],
      [shopOrder(1, 'IN_PROGRESS', { financialStatus: 'PENDING' }), {}, {}, 'unpaid'],
      [shopOrder(1), { addressKey: 'someone|else' }, {}, 'address changed'],
      [shopOrder(1), {}, { edited: true }, 'edited'],
    ]
    for (const [order, tracking, strip, reason] of cases) {
      const row = slip(1, { number: X, ...tracking })
      const s = setup({ orders: [order], slips: [{ ...row, strip: { ...row.strip, ...strip } }] })
      expect(lines((await s.run()).rows)).toEqual([['keep', 'Qimati1', 'DTDC', X, reason]])
      expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('a partner cancelled after the slip printed: the whole parcel comes out of the stack; an older partner held goes with it (ruling 5)', async () => {
    const s = setup({ orders: [shopOrder(2), shopOrder(1, 'ON_HOLD'), shopOrder(3, 'IN_PROGRESS', { cancelledAt: '2026-12-16T09:00:00Z' })], slips: [slip(2, { number: X }, [[1, 'In progress'], [3, 'In progress']]), slip(1, null), slip(3, null)] })
    expect(lines((await s.run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '3 cancelled']])
    // The newest (3) cancelled does not go, so nothing leaves with it: every reason is named. A newer one that goes (4) carries 1 along.
    const riders = (extra: DispatchOrderDetail[], also: SlipPrintRow[]) => setup({ orders: [shopOrder(2), shopOrder(1, 'ON_HOLD'), shopOrder(3, 'IN_PROGRESS', { cancelledAt: '2026-12-16T09:00:00Z' }), ...extra], slips: [slip(2, { number: X }), rider(1, 2, X), rider(3, 2, X), ...also] })
    expect(lines((await riders([], []).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '1 on hold, 3 cancelled']])
    expect(lines((await riders([shopOrder(4)], [rider(4, 2, X)]).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '3 cancelled']])
  })
  it('no "Check first" (owner, 16 Dec): a parcel that may go is never on the paper, an R7.8 partner or one the scan leaves out included', async () => {
    const r78 = setup({ orders: [shopOrder(2), shopOrder(1, 'ON_HOLD')], slips: [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)] })
    expect((await r78.run()).rows).toEqual([])
    const elsewhere = setup({ orders: [shopOrder(2), shopOrder(1, 'IN_PROGRESS', { shippingAddress: { name: 'Another', phone: null, address1: '1 Lane', address2: null, city: 'Agra', provinceCode: 'UP', zip: '282001', country: 'India' } })], slips: [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)] })
    expect((await elsewhere.run()).rows).toEqual([])
  })
  it('Keep back names the partner that stops the whole parcel (edited after its slip printed), and the parcel it is in', async () => {
    const partner = slip(1, null)
    const s = setup({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), { ...partner, strip: { ...partner.strip, edited: true } }] })
    expect(lines((await s.run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '1 edited']])
  })
  it('a parcel the engine would send at once is not on the paper, a partner already sent with another number too (no Check first)', async () => {
    const sent = shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X2 }] }] })
    const s = setup({ orders: [shopOrder(2), sent], slips: [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)] })
    expect((await s.run()).rows).toEqual([])
  })
  it('Pages not printed yet: a parcel in the stack with a page of one of its orders still to print, by its top line; a parcel kept back is listed once', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2), shopOrder(4, 'ON_HOLD'), shopOrder(6), shopOrder(5)], slips: [slip(1, { number: X }), slip(2, { number: X2 }), slip(4, { number: X3 }), slip(6, { number: 'X1000000006' }, [[5, 'In progress']]), slip(5, null)],
      waiting: [{ order_id: gid(1), kind: 'address', state: 'queued' }, { order_id: gid(2), kind: 'slip', state: 'red' }, { order_id: gid(4), kind: 'address', state: 'queued' }, { order_id: gid(5), kind: 'added', state: 'queued' }] })
    expect(lines((await s.run()).rows)).toEqual([['keep', 'Qimati4', 'DTDC', X3, 'on hold'], ['pages', 'Qimati1', 'DTDC', X, 'Address changed, new slip'], ['pages', 'Qimati2', 'DTDC', X2, 'Packing slip'], ['pages', 'Qimati6', 'DTDC', 'X1000000006', '5 Order edited, added items']])
  })
  it('a held order\'s parcel sits with the hold parcels, not in the stack: its release page still to print, or its hold mark, is not on the paper', async () => {
    expect((await setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], waiting: [{ order_id: gid(1), kind: 'released', state: 'queued' }] }).run()).rows).toEqual([])
    expect((await setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], marks: { 1: { held_at: '2026-12-16T09:00:00Z' } } }).run()).rows).toEqual([])
  })
  it('sorted by section, then courier (DTDC before Delhivery), then order number; each courier\'s check holds only its own parcels', async () => {
    const orders = [shopOrder(5, 'ON_HOLD'), shopOrder(3, 'ON_HOLD'), shopOrder(4, 'ON_HOLD')]
    const slips = [slip(5, { number: X }), slip(3, { number: W, courier: 'Delhivery' }, [], 'Delhivery'), slip(4, { number: X2 })]
    expect(lines((await setup({ orders, slips }).run()).rows)).toEqual([['keep', 'Qimati4', 'DTDC', X2, 'on hold'], ['keep', 'Qimati5', 'DTDC', X, 'on hold'], ['keep', 'Qimati3', 'DELHIVERY', W, 'on hold']])
    expect(lines((await setup({ orders, slips }).run('DTDC')).rows).map(line => line[1])).toEqual(['Qimati4', 'Qimati5'])
    expect(lines((await setup({ orders, slips }).run('Delhivery')).rows).map(line => line[1])).toEqual(['Qimati3'])
  })
  it('reads the parcels\' orders ahead in one go (25 a call in the store) before the engine asks for them', async () => {
    const s = setup({ orders: [shopOrder(2), shopOrder(1), shopOrder(7)], slips: [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null), slip(7, { number: X2 })] })
    await s.run()
    expect(s.asked.map(ids => [...ids].sort())).toEqual([[gid(1), gid(2), gid(7)].sort()])
  })
})

describe('ruling 5 (owner, 16 Dec 22:30): the newest order of a clubbed parcel decides for it all', () => {
  // 2 carries X; 3 and 4, the same customer, joined it later (riders, R3.3).
  it('an older order held while the newest goes: not on the paper, the parcel goes complete', async () => {
    expect((await setup({ orders: [shopOrder(2, 'ON_HOLD'), shopOrder(3)], slips: [slip(2, { number: X }), rider(3, 2, X)] }).run()).rows).toEqual([])
    expect((await setup({ orders: [shopOrder(2), shopOrder(3, 'ON_HOLD'), shopOrder(4)], slips: [slip(2, { number: X }), rider(3, 2, X), rider(4, 2, X)] }).run()).rows).toEqual([])
  })
  it('holds only (lead, 16 Dec): an older order not fully paid still puts the parcel on the paper (R1.3: it does not ship)', async () => {
    expect(lines((await setup({ orders: [shopOrder(2, 'IN_PROGRESS', { financialStatus: 'PENDING' }), shopOrder(3)], slips: [slip(2, { number: X }), rider(3, 2, X)] }).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, 'unpaid']])
    expect(lines((await setup({ orders: [shopOrder(2, 'ON_HOLD', { financialStatus: 'PENDING' }), shopOrder(3)], slips: [slip(2, { number: X }), rider(3, 2, X)] }).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, 'on hold']])
  })
  it('the newest held: the whole parcel comes out, by its carrier and number', async () => {
    expect(lines((await setup({ orders: [shopOrder(2), shopOrder(3, 'ON_HOLD')], slips: [slip(2, { number: X }), rider(3, 2, X)] }).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '3 on hold']])
  })
  it('a cancelled rider\'s pieces must not ship, whichever is the newest', async () => {
    const cancelled = shopOrder(3, 'IN_PROGRESS', { cancelledAt: '2026-12-16T09:00:00Z' })
    expect(lines((await setup({ orders: [shopOrder(2), cancelled, shopOrder(4)], slips: [slip(2, { number: X }), rider(3, 2, X), rider(4, 2, X)] }).run()).rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, '3 cancelled']])
  })
})

describe('the scan\'s own stop for a cancelled number (lead, item 4: Qimati10200, scanned twice on 15 Dec)', () => {
  // In progress, printed, its only number cancelled at the courier, no new slip: no live number, so no parcel to scan.
  const gone = slip(10200, { number: '', cancelled: [X] })
  it('is kept back as "cancelled number" on every check until it is resolved, the next day too', async () => {
    const s = setup({ orders: [shopOrder(10200)], slips: [gone] })
    // The line carries the number on its label, the cancelled one: that is what staff find in the stack.
    expect(lines((await s.run()).rows)).toEqual([['keep', 'Qimati10200', 'DTDC', X, 'cancelled number']])
    expect(lines((await lastCheck(new Date('2026-12-17T05:45:00Z'), 'DTDC', s.deps, 60_000)).rows)).toEqual([['keep', 'Qimati10200', 'DTDC', X, 'cancelled number']])
  })
  it('with its new page still to print it is a page not printed yet; fulfilled, cancelled or held it is not on this check', async () => {
    expect(lines((await setup({ orders: [shopOrder(10200)], slips: [gone], waiting: [{ order_id: gid(10200), kind: 'address', state: 'queued' }] }).run()).rows)).toEqual([['pages', 'Qimati10200', 'DTDC', X, 'Address changed, new slip']])
    // Its hold lifted, its release page still to print: the parcel is with the hold parcels, not in the stack.
    expect((await setup({ orders: [shopOrder(10200)], slips: [gone], waiting: [{ order_id: gid(10200), kind: 'released', state: 'queued' }] }).run()).rows).toEqual([])
    for (const order of [shopOrder(10200, 'CLOSED', { fulfillmentStatus: 'FULFILLED' }), shopOrder(10200, 'IN_PROGRESS', { cancelledAt: '2026-12-16T09:00:00Z' }), shopOrder(10200, 'ON_HOLD')]) {
      expect((await setup({ orders: [order], slips: [gone] }).run()).rows).toEqual([])
    }
  })
  it('refunded but still In progress (R5.2: a refund is read as a cancel): kept back as cancelled', async () => {
    expect(lines((await setup({ orders: [shopOrder(10200, 'IN_PROGRESS', { financialStatus: 'REFUNDED' })], slips: [gone] }).run()).rows)).toEqual([['keep', 'Qimati10200', 'DTDC', X, 'cancelled']])
  })
  it('Shopify no longer returns the order: it cannot still be in the office, and nothing is counted as not checked', async () => {
    const s = setup({ orders: [], slips: [gone] })
    expect(await s.run()).toMatchObject({ rows: [], unchecked: 0 })
  })
  it('a parcel numbered by hand (D tracking, a roll sticker) has no Loupe number to begin with and is never listed', async () => {
    const d = slip(10201, { number: '', cancelled: [X] }), roll = slip(10202, { number: '', cancelled: [X2] })
    const s = setup({ orders: [shopOrder(10201), shopOrder(10202)], slips: [{ ...d, strip: { ...d.strip, dTracking: true } }, { ...roll, strip: { ...roll.strip, roll: true } }] })
    expect((await s.run()).rows).toEqual([])
  })
})

describe('never a silent short list (lead, item 3)', () => {
  it('out of time: what was checked is listed, the rest is counted, and one alert goes to the owner and the team', async () => {
    let t = 0
    const s = setup({ orders: [shopOrder(1, 'ON_HOLD'), shopOrder(2), shopOrder(3)], slips: [slip(1, { number: X }), slip(2, { number: X2 }), slip(3, { number: X3 })], clock: () => t })
    const scan = s.deps.scan.liveSlips
    s.deps.scan = { ...s.deps.scan, liveSlips: async number => { t += 40_000; return scan(number) } }
    const check = await lastCheck(NOW, 'DTDC', { ...s.deps, scanAtOnce: 1 }, 60_000)
    expect(check).toMatchObject({ unchecked: 1 }); expect(lines(check.rows)).toEqual([['keep', 'Qimati1', 'DTDC', X, 'on hold']])
    expect(s.alerts).toEqual([{ kind: 'hold_list_unchecked', key: 'hold_list_unchecked:check:DTDC:2026-12-16', team: true, orders: [3],
      headline: 'The check before the DTDC pickup could not be completed: 1 parcel not checked.',
      lines: ['Its paper lists what was checked. Check the other parcels at the table before they go.'] }])
  })
  it('a read that never answers is a parcel not checked once the time is up: the check never outlives its route', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], clock: Date.now })
    s.deps.scan = { ...s.deps.scan, liveSlips: () => new Promise(() => {}) }
    const check = await lastCheck(NOW, 'all', s.deps, 50)
    expect(check).toMatchObject({ rows: [], unchecked: 1 }); expect(s.alerts.map(alert => alert.orders)).toEqual([[1]])
  })
  it('a parcel whose reads fail is counted as not checked, never left out quietly', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2, 'ON_HOLD')], slips: [slip(1, { number: X }), slip(2, { number: X2 })] })
    const read = s.deps.scan.readOrder
    s.deps.scan = { ...s.deps.scan, readOrder: async id => { if (id === gid(1)) throw new Error('Shopify did not answer.'); return read(id) } }
    const check = await s.run()
    expect(check).toMatchObject({ unchecked: 1 }); expect(lines(check.rows)).toEqual([['keep', 'Qimati2', 'DTDC', X2, 'on hold']])
    expect(s.alerts.map(alert => [alert.key, alert.headline, alert.orders])).toEqual([['hold_list_unchecked:check:all:2026-12-16', 'The check on today\'s hold list could not be completed: 1 parcel not checked.', [1]]])
  })
  it('the slip rows cannot be read: nothing is listed, the paper says so, and one alert goes', async () => {
    const s = setup({ orders: [], slips: [] })
    s.deps.slips = async () => { throw new Error('The courier check could not read its rows.') }
    const check = await s.run('Delhivery')
    expect(check).toMatchObject({ rows: [], unchecked: 0, unread: true })
    expect(s.alerts.map(alert => alert.headline)).toEqual(['The check before the Delhivery pickup could not be completed: Loupe could not read the parcels.'])
  })
  it('an order of the parcel Shopify does not return stops the scan too: the parcel comes out for the owner, never a failed read', async () => {
    const s = setup({ orders: [shopOrder(2)], slips: [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)] })
    const read = s.deps.scan.readOrder
    s.deps.scan = { ...s.deps.scan, readOrder: async id => { if (id === gid(1)) throw new OrderUnavailableError(); return read(id) } }
    const check = await s.run()
    expect(check).toMatchObject({ unchecked: 0 }); expect(lines(check.rows)).toEqual([['keep', 'Qimati2', 'DTDC', X, 'ask the owner']])
    expect(s.alerts).toEqual([])
  })
})

describe('with the switch not on, the hold list paper is byte for byte today\'s', () => {
  const list: HoldList = { id: 'l1', day: '2026-12-16', printedAt: '2026-12-16T11:01:00Z', printedBy: 'pc@example.test', autoPrintedAt: null, checkedAt: null, checkedBy: null, rows: [
    { orderName: 'Qimati10300', courier: 'D tracking - DTDC', reason: 'on hold in Shopify', section: 'brought', parcel: 10302 },
    { orderName: 'Qimati10310', courier: 'DTDC', reason: 'on hold in Shopify', section: 'window' },
    { orderName: 'Qimati10311', courier: 'DELHIVERY', reason: 'hold tag', section: 'window', parcel: 10315 },
    { orderName: 'Qimati10250', courier: 'TIRUPATI', reason: 'hold word in note', section: 'older' },
    { orderName: 'Qimati10320', courier: 'DTDC', reason: 'pending', section: 'unpaid' },
  ] }
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
  it('as printed late by the office PC, and as opened plainly from Dispatch', () => {
    expect(renderHoldList(list, true)).toBe(fixture('hold-list-paper-late.html'))
    expect(renderHoldList({ ...list, printedAt: null, printedBy: null, rows: list.rows.slice(1, 3) }, false, '/dispatch?tab=hold')).toBe(fixture('hold-list-paper-plain.html'))
  })
})

describe('the 4:30 pm hold list carries the last check on top (AUTO_FULFIL on)', () => {
  const DAY = '2026-12-16', IST = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`)
  const held = (n: number): SlipOrder => ({ id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-16T05:00:00Z', note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'ON_HOLD', total: 100,
    customer: null, billingAddress: null, shippingAddress: null, fulfillmentOrders: [{ id: `fo${n}`, status: 'ON_HOLD', holdReasons: [] }], lines: [] })
  const keep = (n: number, reason = 'on hold'): HoldRow => ({ orderName: `Qimati${n}`, courier: 'DTDC', reason, section: 'keep' })
  /** The hold list's store in memory; `check` given as the store gives it with the switch on, its gap read back with the list. */
  function listWorld(orders: SlipOrder[], check?: { rows: HoldRow[]; gap?: CheckGap }) {
    const lists = new Map<string, HoldList>(), alerts: AlertInput[] = []
    const withGap = (list: HoldList): HoldList => (check?.gap ? { ...list, check: check.gap } : list)
    const deps: HoldListDeps & { alert(input: AlertInput): Promise<void> } = {
      load: async day => (lists.has(day) ? withGap({ ...lists.get(day)! }) : null),
      save: async (day, rows) => {
        if (!lists.has(day)) { lists.set(day, { id: `list-${day}`, day, rows: [...rows], printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null }); return { list: withGap({ ...lists.get(day)! }), made: true } }
        return { list: withGap({ ...lists.get(day)! }), made: false }
      },
      markPrinted: async () => true, markAutoPrinted: async () => true, markChecked: async () => true, record: async () => {},
      openOrders: async () => ({ orders, truncated: false }), slips: async () => [], alert: async input => { alerts.push(input) },
      ...(check ? { check: async () => ({ rows: check.rows }) } : {}),
    }
    return { deps, lists, alerts }
  }
  it('puts the check\'s lines on top of today\'s sections; an order already on today\'s sections stays there, once', async () => {
    const w = listWorld([held(10310)], { rows: [keep(10305), keep(10310), { orderName: 'Qimati10301', courier: 'DELHIVERY', reason: 'cancelled number', section: 'keep' }] })
    const list = await printHoldList(IST('16:31'), 'pc@example.test', w.deps)
    expect(list.rows.map(row => [row.section, row.orderName])).toEqual([['keep', 'Qimati10305'], ['keep', 'Qimati10301'], ['window', 'Qimati10310']])
  })
  it('with the switch not on (no check given) the list is today\'s, row for row', async () => {
    const off = await printHoldList(IST('16:31'), 'pc@example.test', listWorld([held(10310)]).deps)
    expect(off.rows).toEqual([{ orderName: 'Qimati10310', courier: 'No slip', reason: 'on hold in Shopify', section: 'window' }]); expect(off.check).toBeUndefined()
  })
  it('a check that could not be completed prints even with no line, its paper says so, and no "Hold list: none today" goes', async () => {
    const w = listWorld([], { rows: [], gap: { unchecked: 12 } })
    expect(await runHoldListCron(IST('16:31'), w.deps)).toMatchObject({ held: 0 }); expect(w.alerts).toEqual([])
    expect(holdListDue(IST('16:35'), { rows: [], autoPrintedAt: null, check: { unchecked: 12 } }, false)).toBe(true)
    const html = renderHoldList(await printHoldList(IST('16:40'), 'pc@example.test', w.deps, { auto: true }))
    expect(html).toContain('The check could not be completed: 12 parcels not checked.')
    const none = listWorld([], { rows: [] })
    await runHoldListCron(IST('16:31'), none.deps); expect(none.alerts.map(alert => alert.kind)).toEqual(['hold_list_none'])
  })
  it('with the switch on the office PC waits for the list the 16:31 cron makes, so the check never runs twice at once', () => {
    expect(holdListDue(IST('16:31'), null, false)).toBe(false)
    expect(holdListDue(IST('16:33'), { rows: [keep(1)], autoPrintedAt: null }, false)).toBe(true)
    expect(holdListDue(IST('16:31'), null)).toBe(true) // switch off: as today
  })
  it('on paper (owner, 16 Dec): each line the order number, the tracking number, the reason, and the one action; today\'s lines as they were', () => {
    const PULL_LINE = '<small>Take it out of the packed stack. Put it with the hold parcels.</small>'
    const list: HoldList = { id: 'l1', day: DAY, printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null, check: { unchecked: 1 }, rows: [
      { ...keep(10305), number: 'X1000010305' }, { orderName: 'Qimati10306', courier: 'DTDC', reason: '10307 cancelled', section: 'keep', number: 'X1000010306' },
      { orderName: 'Qimati10309', courier: 'DELHIVERY', reason: 'Address changed, new slip', section: 'pages', number: '53190000010309' },
      { orderName: 'Qimati10310', courier: 'DTDC', reason: 'on hold in Shopify', section: 'window', parcel: 10311 }] }
    const html = renderHoldList(list)
    expect(html).toContain('<strong>4 to check</strong>')
    expect(html).toContain('The check could not be completed: 1 parcel not checked.')
    expect(html.indexOf('Keep back · 2')).toBeLessThan(html.indexOf('Pages not printed yet · 1')); expect(html.indexOf('Pages not printed yet · 1')).toBeLessThan(html.indexOf("Today's orders on hold · 1"))
    expect(html).toContain(`<td class=no>10305</td><td class=co>DTDC<small>X1000010305 · on hold</small>${PULL_LINE}</td>`)
    expect(html).toContain(`<td class=no>10306</td><td class=co>DTDC<small>X1000010306 · 10307 cancelled</small>${PULL_LINE}</td>`)
    expect(html).toContain(`<td class=no>10309</td><td class=co>DELHIVERY<small>53190000010309 · Address changed, new slip</small>${PULL_LINE}</td>`)
    expect(html).toContain('<td class=no>10310</td><td class=co>DTDC<small>in 10311&#39;s parcel: lift the hold or take it out</small></td>')
    expect(html).not.toMatch(/Check first|Take out ·|Test Buyer|Lane|\+91/)
  })
  it('a courier\'s check on paper names the courier and "before the pickup"', () => {
    const html = renderCourierCheck({ id: 'check', day: DAY, printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null, rows: [keep(10305)] }, 'DTDC')
    expect(html).toContain('<b>DTDC · BEFORE THE PICKUP</b>'); expect(html).toContain('<title>Qimati check before the DTDC pickup 2026-12-16</title>'); expect(html).toContain('<strong>1 to check</strong>')
    expect(html).not.toContain('HOLD LIST'); expect(html).not.toContain('Hold list checked')
  })
})
