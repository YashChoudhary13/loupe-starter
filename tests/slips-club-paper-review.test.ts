import { describe, expect, it, vi } from 'vitest'
import { holdList } from '@/lib/flow/hold-list'
import { handRows, paperTravellers } from '@/lib/flow/summary'
import { decideParcel, type DecideParcel } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { X1, X2, as, cancelled, onHold, print, rows, scan, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, seedRow, T0 } from './helpers/print-world'

/**
 * review-c's findings on flow-bc (7 Dec), as the lead ruled them: B1 and S2 to S7, each through the print queue with C's
 * own `decideParcel`, then the paper read against what the scan, F's hand list and G's hold list do with the same rows.
 * Invented orders only.
 */
const gj = order(7401, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' })
const tirupati = (m: number): SlipOrder => ({ ...order(m), phone: gj.phone, shippingAddress: gj.shippingAddress })
const hand = (w: World) => handRows(w.state.open, rows(w), [...w.state.pages.values()], w.state.now).map(row => ({ order: row.orderName, courier: row.courier, travelsWith: row.travelsWith, held: row.held }))
const holds = (w: World) => holdList('2026-12-07', w.state.open, rows(w).map(row => ({ orderId: row.order_id, orderNumber: row.order_number, mark: row.mark, strip: row.strip, heldAt: (row as { held_at?: string | null }).held_at ?? null })))
/** An edit added a line to the order; the watcher queued its "Order edited, added items" page; the office prints it. */
const edit = async (w: World, n: number) => {
  swap(w, n, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
  await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'added', by: 'watcher' })
  w.advance(60_000)
  expect((await printSlips('staff', null, w.deps)).rows.map(row => row.page?.kind)).toEqual(['added'])
}
const travellersOf = (w: World, n: number) => { const all = rows(w); return paperTravellers(all.find(row => row.order_number === n)!, all).map(row => row.order_number) }

describe('B1: a held order released in the same request as a new order of the person: one carrier, on paper and in the hand list', () => {
  it('Tirupati: 7402 released carries 7403; both slips, F\'s rule and the hand list say the same', async () => {
    const w = printWorld({ open: [onHold(tirupati(7401)), onHold(tirupati(7402))], decide: decideParcel })
    await print(w) // two HOLD slips
    swap(w, 7402, () => tirupati(7402)) // staff lifted 7402's hold; the watcher queued its release (R4.5)
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); w.state.open.push(tirupati(7403))
    await print(w)
    expect([words(w, 7402), words(w, 7403)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401.', 'Goes in 7402\'s parcel. Stays out until staff lift its hold: 7401.'])
    expect([travellersOf(w, 7402), travellersOf(w, 7403)]).toEqual([[7401, 7403], []])
    expect(hand(w)).toEqual([{ order: 'Qimati7402', courier: 'Tirupati', travelsWith: ['Qimati7403'], held: ['Qimati7401'] }])
  })
})

describe('S2: the hold list follows BRINGS_HELD (lead): a booked parcel takes a held order off the list, a parcel numbered by hand never does', () => {
  it('booked: an older held order that goes is off the list', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319))
    await print(w)
    expect([words(w, 7319), holds(w)]).toEqual(['Carries the number. Also in this parcel: 7315 (bring it from hold).', []])
  })
  it('hand: a held order of a Tirupati club stays out on paper and is listed plainly, under its own courier, no parcel', async () => {
    const w = printWorld({ open: [onHold(tirupati(7415))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(tirupati(7420))
    await print(w)
    expect(words(w, 7420)).toBe('Carries the parcel. Stays out until staff lift its hold: 7415.')
    expect(holds(w)).toEqual([{ orderName: 'Qimati7415', courier: 'TIRUPATI', reason: 'on hold in Shopify', section: 'window' }])
    expect(hand(w)).toEqual([{ order: 'Qimati7420', courier: 'Tirupati', travelsWith: [], held: ['Qimati7415'] }])
  })
})

describe('S3: a courier change to one Loupe does not book keeps the parcel one parcel, numbered by hand (lead)', () => {
  it('7319 to India Post: the carrier carries the parcel, its rider goes with it, the held order comes out; paper and hand list agree', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7319)], decide: decideParcel })
    await print(w) // 7319 books X1, 7315 comes from hold
    w.advance(3_600_000); w.state.open.push(as(7320), as(7321))
    await print(w) // 7320 and 7321 ride on 7319
    swap(w, 7321, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })) // an edit left a balance due: it may not travel, its pieces are in the box
    await w.store.queuePage({ orderId: gid(7319), orderNumber: 7319, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' })
    w.advance(3_600_000)
    await printSlips('owner', null, w.deps)
    expect(w.row(7319).strip).toMatchObject({ carrier: 'Speed Post', tracking: { number: '', cancelled: [X1] }, with: [{ number: 7315, status: 'HOLD' }, { number: 7320, status: 'In progress' }, { number: 7321, status: 'HOLD' }],
      words: 'Carries the parcel. Also in this parcel: 7320. Stays out until staff lift its hold: 7315 (take it out of this parcel). Stays out until it is fully paid: 7321 (take it out of this parcel).' })
    // flow-c: a balance due is not lifted by staff; the unpaid order is named because its pieces are in the box.
    expect(words(w, 7320)).toBe('Goes in 7319\'s parcel. Stays out until staff lift its hold: 7315 (take it out of this parcel). Stays out until it is fully paid: 7321 (take it out of this parcel).')
    expect([words(w, 7315), words(w, 7321)]).toEqual(['On hold in Shopify. Stays out of 7319\'s parcel until staff lift its hold.', 'Not fully paid (partially paid). Stays out of 7319\'s parcel until it is fully paid.'])
    const all = rows(w)
    // 1. No slip says "Carries the number", or "under N's number", without that number live.
    for (const row of all) if (/Carries the number/.test(row.strip.words ?? '')) expect(row.strip.tracking?.number).toBeTruthy()
    for (const row of all) if (/under (\d+)'s number/.test(row.strip.words ?? '')) expect(all.find(r => r.order_number === Number(/under (\d+)'s number/.exec(row.strip.words!)![1]))!.strip.tracking?.number).toBeTruthy()
    // 2. Nothing rides on a cancelled number.
    expect(all.filter(row => row.strip.ridesOn).map(row => row.order_number)).toEqual([])
    // 3 and 4. Every order whose pieces are in the box is in 7319's parcel on the hand list, going or held, and the paper says the same.
    const [row] = hand(w)
    expect(row).toEqual({ order: 'Qimati7319', courier: 'India Post', travelsWith: ['Qimati7320'], held: ['Qimati7315', 'Qimati7321'] })
    expect((await scan(w, X1, all)).out.title).toBe('Stop') // the old DTDC label never sends anything
  })
})

describe('S4: pieces in a box that no longer travels with them are moved out of it (lead\'s words)', () => {
  it('R3.12: the carrier is cancelled; the club page books its oldest rider, whose slip moves both riders out of the old box', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7323 ride
    w.state.open = w.state.open.filter(o => num(o.name) !== 7321); cancelled(w, 7321) // 7321 cancelled; its number with it
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'club', by: 'watcher' }) // R3.12
    w.advance(3_600_000)
    await print(w)
    expect(w.row(7322).strip).toMatchObject({ tracking: { number: X2 }, with: [{ number: 7323, status: 'In progress' }], words: 'Carries the number. 7322 and 7323 no longer travel with 7321: move them out of 7321\'s parcel into this one.' })
    expect(w.row(7323).strip.ridesOn?.number).toBe(X2)
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7322, 7323])
  })
  it('the carrier no longer fully paid: the new order\'s slip moves the rider out of the old box and never names the unpaid order as going', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    swap(w, 7321, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })); cancelled(w, 7321)
    w.advance(3_600_000); w.state.open.push(as(7323))
    await print(w)
    expect(w.row(7323).strip).toMatchObject({ with: [{ number: 7322, status: 'In progress' }], heldWith: [], words: 'Carries the number. 7322 no longer travels with 7321: move it out of 7321\'s parcel into this one.' })
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7322, 7323])
  })
  it('a rider of a dead number that now rides on another live parcel: its slip moves it out of the old box', async () => {
    const kept = { ...as(7300), fulfillmentStatus: 'IN_PROGRESS' }, rider = as(7322), at = new Date(T0.getTime() - 3_600_000).toISOString(), X0 = 'X1000000003'
    const w = printWorld({ open: [kept, rider], decide: decideParcel }) // 7321, which 7322 rode on, was cancelled
    seedRow(w, kept, { carrier: 'DTDC', tracking: { number: X0, addressKey: addressKey(kept), courier: 'DTDC', ref: 'Qimati7300' } }, at)
    seedRow(w, rider, { carrier: 'DTDC', ridesOn: { order: 7321, number: 'X1000000001', courier: 'DTDC' } }, at, 'CLUB')
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'club', by: 'watcher' })
    await print(w)
    expect(w.row(7322).strip).toMatchObject({ ridesOn: { order: 7300, number: X0 }, words: 'Goes in 7300\'s parcel, under 7300\'s number. It no longer travels with 7321: move it out of 7321\'s parcel.' })
    expect((await scan(w, X0, rows(w), true)).sent).toEqual([7300, 7322])
  })
})

describe('S5: the may-travel rule applies whenever paper is written (lead)', () => {
  it('unpaid between a stopped request\'s booking and its print: the taken-over slip never names it, and it stops riding', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7319)], decide: decideParcel })
    w.state.crashOnPrint = true
    await expect(printSlips('staff', null, w.deps)).rejects.toThrow('the server stopped') // 7319 booked with 7315, never on paper
    expect(w.row(7315).strip.ridesOn?.order).toBe(7319)
    swap(w, 7315, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    w.state.crashOnPrint = false; w.advance(6 * 60_000)
    await print(w)
    expect([w.row(7319).strip.with, w.row(7319).strip.heldWith, words(w, 7319), w.row(7315).strip.ridesOn]).toEqual([[], [], undefined, undefined])
    expect((await scan(w, X1, rows(w))).sent).toEqual([7319])
    expect(holds(w).map(row => [row.orderName, row.section])).toEqual([['Qimati7315', 'unpaid']])
  })
  it('already on paper (an edit\'s added items): an order held since for a reason the scan does not release keeps its place, and both papers say take it out', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319))
    await print(w) // 7315 travels in 7319's parcel, packed from hold
    swap(w, 7315, o => ({ ...o, fulfillmentOrders: [{ id: 'fo7315', status: 'ON_HOLD', holdReasons: ['incorrect address'], holdCodes: ['INCORRECT_ADDRESS'] }] }))
    await edit(w, 7319)
    expect([w.row(7319).strip.with, w.row(7319).strip.heldWith, words(w, 7319), w.row(7315).strip.ridesOn?.order]).toEqual([[{ number: 7315, status: 'HOLD' }], [], 'Carries the number. Stays out until staff lift its hold: 7315 (take it out of this parcel).', 7319])
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7319 fulfil', '7315 out'], [7319]]) // red: take its items out; never sent
    expect(holds(w).map(row => [row.orderName, row.parcel])).toEqual([['Qimati7315', 7319]]) // on the 4:30 list, in 7319's parcel: take it out
  })
  it('already on paper: a rider that turned unpaid keeps its place; the carrier\'s next paper says take it out, and the scan does (scan-reviewer)', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 books X1, 7322 rides, packed
    swap(w, 7322, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    await edit(w, 7321)
    expect([w.row(7321).strip.with, words(w, 7321), w.row(7322).strip.ridesOn?.order]).toEqual([[{ number: 7322, status: 'Unfulfilled' }], 'Carries the number. Stays out until it is fully paid: 7322 (take it out of this parcel).', 7321])
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7321 fulfil', '7322 out'], [7321]])
  })
})


describe('B2 (lead): an order printed paper already put in the box is never dropped silently, at any paper', () => {
  it('a fresh decision for a parcel already packed (its carrier released after a hold, R3.8): the unpaid rider keeps riding, adds no pieces, is named to take out', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7319), as(7320)], decide: decideParcel })
    await print(w) // 7319 books X1, 7315 from hold, 7320 joins: all packed in 7319's box
    swap(w, 7319, onHold); cancelled(w, 7319); Object.assign(w.row(7319), { held_at: w.state.now.toISOString() }) // held after print; the watcher cancels X1
    swap(w, 7320, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })) // an edit left a balance due
    swap(w, 7319, o => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo7319', status: 'IN_PROGRESS', holdReasons: [] }] })) // staff lifted the hold
    await w.store.queuePage({ orderId: gid(7319), orderNumber: 7319, kind: 'released', by: 'watcher' })
    w.advance(3_600_000)
    await print(w)
    expect(words(w, 7319)).toBe('Carries the number. Also in this parcel: 7315 (bring it from hold). Stays out until it is fully paid: 7320 (take it out of this parcel).')
    expect([w.row(7320).strip.ridesOn?.number, w.dtdc!.calls.book.at(-1)!.pieces]).toEqual([X2, 4]) // still riding, on the new number; not counted
    const { shown, sent } = await scan(w, X2, rows(w), true)
    expect([shown, sent]).toEqual([['7319 fulfil', '7315 release', '7320 out'], [7315, 7319]])
  })
})

describe('S6: a page that waited on a booking made later in the same request is decided once more (lead; point 8)', () => {
  /** 7301 printed earlier with its own number, was held (the number cancelled) and released; a new 7302 of the person. */
  const world = (decide: DecideParcel = decideParcel) => {
    const released = as(7301), w = printWorld({ open: [released, as(7302)], decide }), at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, released, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(released), courier: 'DTDC', ref: 'Qimati7301', cancelled: ['X1000000001'] } }, at, 'PACK', { held_at: at })
    return w
  }
  const release = (w: World) => w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
  it('one request prints 7302 and 7301\'s page, 7301 riding on 7302\'s number; the scan sends both', async () => {
    const w = world()
    await release(w)
    const outcome = await print(w)
    expect(outcome.rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7301, 'released'], [7302, 'slip']])
    expect(words(w, 7302)).toBe('Carries the number. Also in this parcel: 7301 (its own number is cancelled: move its parcel into this one).')
    expect(w.row(7301).strip).toMatchObject({ ridesOn: { order: 7302, number: X1 }, words: 'Goes in 7302\'s parcel, under 7302\'s number. Its own number is cancelled: move its parcel into this one.' })
    expect(w.state.reported).toEqual(expect.arrayContaining(['fo7301', 'fo7302'])) // both In progress in this request
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7301, 7302])
  })
  it('the same at 17:00 IST, through the Print button', async () => {
    const w = world()
    w.state.now = new Date('2026-12-07T11:30:00Z')
    await release(w)
    expect((await printSlips('staff', null, w.deps)).rows.map(row => row.order_number)).toEqual([7301, 7302])
  })
  it('a second pass that fails leaves the page red, to be tried in 5 minutes, and prints 7302 as before', async () => {
    const w = world(), claim = w.store.claimWaiting.bind(w.store)
    let calls = 0
    w.store.claimWaiting = async (ids, token) => { if (++calls === 2) throw new Error('the database did not answer'); return claim(ids, token) }
    await release(w)
    expect((await printSlips('staff', null, w.deps)).rows.map(row => row.order_number)).toEqual([7302])
    expect(w.pagesOf(7301).find(page => page.kind === 'released')).toMatchObject({ state: 'red', red_kind: 'wait', next_try_at: expect.any(String) })
  })
  it('no page is decided more than twice in a request', async () => {
    const decide = vi.fn(decideParcel), w = world(decide)
    await release(w)
    await printSlips('staff', null, w.deps)
    expect(decide.mock.calls.map(([self]) => self.number)).toEqual([7301, 7302, 7301])
  })
})

describe('S7: an order with more fulfilment orders than the read takes never travels; the words say it stays out', () => {
  it('an older held order whose fulfilment list was cut short stays out of the new parcel', async () => {
    const w = printWorld({ open: [{ ...onHold(as(7315)), fulfillmentOrdersComplete: false }], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319))
    await print(w)
    expect([words(w, 7319), w.row(7319).strip.heldWith, w.row(7315).strip.ridesOn]).toEqual(['Carries the number. Stays out: 7315 (on hold).', [], undefined])
  })
})
