import { describe, expect, it, vi } from 'vitest'
import { holdList } from '@/lib/flow/hold-list'
import { react, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows, paperTravellers } from '@/lib/flow/summary'
import { decideParcel, type DecideParcel } from '@/lib/slips/club'
import { CourierError } from '@/lib/couriers/types'
import { addressKey } from '@/lib/slips/dtdc'
import { num } from '@/lib/slips/plan'
import { forget } from '@/lib/slips/paper'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { X1, X2, as, cancelled, onHold, packing, print, rows, scan, swap, words, type World } from './helpers/club-world'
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
/** B3: an order's take-out mark and whether its row has held_at (the watcher then queues its release). */
const mark = (w: World, n: number) => [w.row(n).strip.takenOut ?? null, !!w.row(n).held_at]
const travellersOf = (w: World, n: number) => { const all = rows(w); return paperTravellers(all.find(row => row.order_number === n)!, all, () => true).map(row => row.order_number) }

describe('B1: a held order released in the same request as a new order of the person: one carrier, on paper and in the hand list', () => {
  it('Tirupati: 7402 released carries 7403; both slips, F\'s rule and the hand list say the same', async () => {
    const w = printWorld({ open: [onHold(tirupati(7401)), onHold(tirupati(7402))], decide: decideParcel })
    await print(w) // two HOLD slips
    swap(w, 7402, () => tirupati(7402)) // staff lifted 7402's hold; the watcher queued its release (R4.5)
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); w.state.open.push(tirupati(7403)); await print(w)
    expect([words(w, 7402), words(w, 7403)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401.', 'Goes in 7402\'s parcel. Stays out until staff lift its hold: 7401.'])
    expect([travellersOf(w, 7402), travellersOf(w, 7403)]).toEqual([[7401, 7403], []])
    expect(hand(w)).toEqual([{ order: 'Qimati7402', courier: 'Tirupati', travelsWith: ['Qimati7403'], held: ['Qimati7401'] }])
  })
})

describe('S2: the hold list follows BRINGS_HELD (lead): a booked parcel takes a held order off the list, a parcel numbered by hand never does', () => {
  it('booked: an older held order that goes is off the list', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319)); await print(w)
    expect([words(w, 7319), holds(w)]).toEqual(['Carries the number. Also in this parcel: 7315 (bring it from hold).', []])
  })
  it('hand: a held order of a Tirupati club stays out on paper and is listed plainly, under its own courier, no parcel', async () => {
    const w = printWorld({ open: [onHold(tirupati(7415))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(tirupati(7420)); await print(w)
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
    w.advance(3_600_000); await printSlips('owner', null, w.deps)
    expect(w.row(7319).strip).toMatchObject({ carrier: 'Speed Post', tracking: { number: '', cancelled: [X1] }, with: [{ number: 7315, status: 'HOLD' }, { number: 7320, status: 'In progress' }, { number: 7321, status: 'HOLD' }],
      words: 'Carries the parcel. Also in this parcel: 7320. Stays out until staff lift its hold: 7315 (take it out of this parcel). Stays out until it is fully paid: 7321 (take it out of this parcel).' })
    // flow-c: a balance due is not lifted by staff; the unpaid order is named because its pieces are in the box.
    expect(words(w, 7320)).toBe('Goes in 7319\'s parcel. Stays out until staff lift its hold: 7315 (take it out of 7319\'s parcel). Stays out until it is fully paid: 7321 (take it out of 7319\'s parcel).')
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
    expect([mark(w, 7315), mark(w, 7321), mark(w, 7320)]).toEqual([[{ order: 7319, number: null }, true], [{ order: 7319, number: null }, true], [null, false]]) // B3
  })
})

describe('S4: pieces in a box that no longer travels with them are moved out of it (lead\'s words)', () => {
  it('R3.12: the carrier is cancelled; the club page books its oldest rider, whose slip moves both riders out of the old box', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7323 ride
    w.state.open = w.state.open.filter(o => num(o.name) !== 7321); cancelled(w, 7321) // 7321 cancelled; its number with it
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'club', by: 'watcher' }) // R3.12
    w.advance(3_600_000); await print(w)
    expect(w.row(7322).strip).toMatchObject({ tracking: { number: X2 }, with: [{ number: 7323, status: 'In progress' }], words: 'Carries the number. 7322 and 7323 no longer travel with 7321. If their pieces are still in 7321\'s parcel, move them into this one.' }) // 7321 is not open: left or cancelled
    expect(w.row(7323).strip.ridesOn?.number).toBe(X2)
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7322, 7323])
  })
  it('the carrier no longer fully paid: the new order\'s slip moves the rider out of the old box and never names the unpaid order as going', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    swap(w, 7321, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })); cancelled(w, 7321)
    w.advance(3_600_000); w.state.open.push(as(7323)); await print(w)
    expect(w.row(7323).strip).toMatchObject({ with: [{ number: 7322, status: 'In progress' }], heldWith: [], words: 'Carries the number. 7322 no longer travels with 7321: move it out of 7321\'s parcel into this one.' })
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7322, 7323])
  })
  it('the carrier re-addressed (open, another person now): the rider\'s club page books, and its slip moves it out firmly', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 books X1, 7322 rides
    swap(w, 7321, o => ({ ...o, shippingAddress: { ...o.shippingAddress!, address1: '9 Other Lane' } })); cancelled(w, 7321) // R5.1: its number is cancelled
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'club', by: 'watcher' })
    w.advance(3_600_000); await print(w)
    expect([w.row(7322).strip.tracking?.number, words(w, 7322)]).toEqual([X2, 'Carries the number. 7322 no longer travels with 7321: move it out of 7321\'s parcel into this one.'])
  })
  it('a rider of a dead number that now rides on another live parcel: its slip moves it out of the old box', async () => {
    const kept = { ...as(7300), fulfillmentStatus: 'IN_PROGRESS' }, rider = packing(as(7322)), at = new Date(T0.getTime() - 3_600_000).toISOString(), X0 = 'X1000000003'
    const w = printWorld({ open: [kept, rider], decide: decideParcel }) // 7321, which 7322 rode on, was cancelled
    seedRow(w, kept, { carrier: 'DTDC', tracking: { number: X0, addressKey: addressKey(kept), courier: 'DTDC', ref: 'Qimati7300' } }, at)
    seedRow(w, rider, { carrier: 'DTDC', ridesOn: { order: 7321, number: 'X1000000001', courier: 'DTDC' } }, at, 'CLUB')
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'club', by: 'watcher' })
    await print(w)
    expect(w.row(7322).strip).toMatchObject({ ridesOn: { order: 7300, number: X0 }, words: 'Goes in 7300\'s parcel, under 7300\'s number. It no longer travels with 7321. If its pieces are still in 7321\'s parcel, move them out.' })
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
    expect(mark(w, 7315)).toEqual([{ order: 7319, number: X1 }, true]) // B3
  })
  it('already on paper: a rider that turned unpaid keeps its place; the carrier\'s next paper says take it out, and the scan does (scan-reviewer)', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 books X1, 7322 rides, packed
    swap(w, 7322, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    await edit(w, 7321)
    expect([w.row(7321).strip.with, words(w, 7321), w.row(7322).strip.ridesOn?.order]).toEqual([[{ number: 7322, status: 'Unfulfilled' }], 'Carries the number. Stays out until it is fully paid: 7322 (take it out of this parcel).', 7321])
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7321 fulfil', '7322 out'], [7321]])
    expect(mark(w, 7322)).toEqual([{ order: 7321, number: X1 }, true]) // B3: held_at too, though no watcher pass saw it unpaid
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
    w.advance(3_600_000); await print(w)
    expect(words(w, 7319)).toBe('Carries the number. Also in this parcel: 7315 (bring it from hold). Stays out until it is fully paid: 7320 (take it out of this parcel).')
    expect([w.row(7320).strip.ridesOn?.number, w.dtdc!.calls.book.at(-1)!.pieces]).toEqual([X2, 4]) // still riding, on the new number; not counted
    const { shown, sent } = await scan(w, X2, rows(w), true)
    expect([shown, sent]).toEqual([['7319 fulfil', '7315 release', '7320 out'], [7315, 7319]])
    expect([mark(w, 7320), mark(w, 7315)]).toEqual([[{ order: 7319, number: X2 }, true], [null, true]]) // B3: 7315 goes; its held_at is its own HOLD slip's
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
    expect(w.row(7301).strip).toMatchObject({ ridesOn: { order: 7302, number: X1 }, words: 'Goes in 7302\'s parcel, under 7302\'s number. Its own number is cancelled: move its pieces into 7302\'s parcel.' })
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
    w.advance(3_600_000); w.state.open.push(as(7319)); await print(w)
    expect([words(w, 7319), w.row(7319).strip.heldWith, w.row(7315).strip.ridesOn]).toEqual(['Carries the number. Stays out: 7315 (on hold).', [], undefined])
  })
  it('a rider scheduled since (S1) is named by its reason and taken out, never "(undefined)" and never as going', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    swap(w, 7322, o => ({ ...o, fulfillmentOrders: [{ id: 'fo7322', status: 'SCHEDULED', holdReasons: [] }] }))
    w.advance(3_600_000); w.state.open.push(as(7323)); await print(w)
    expect(words(w, 7323)).toBe('Goes in 7321\'s parcel, under 7321\'s number. Stays out: 7322 (fulfil it in Shopify: take it out of 7321\'s parcel).')
  })
})

/** The watcher's two moves the new cases need: a hold lifted in Shopify (its release page queued), and the owner's courier change. */
const lift = async (w: World, n: number) => {
  swap(w, n, o => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${n}`, status: 'OPEN', holdReasons: [] }] }))
  Object.assign(w.row(n), { held_at: w.row(n).held_at ?? w.state.now.toISOString() })
  await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'released', by: 'watcher' })
}
const toPost = (w: World, n: number) => w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' })
/** review-c's property: every order of the old parcel reads one carrier on paper, in F's rule and on the hand list. */
const oneParcel = (w: World, members: number[]) => {
  const list = hand(w), carrierOf = (n: number) => { const said = /^Goes in (\d+)'s parcel/.exec(words(w, n) ?? ''); return said ? Number(said[1]) : n }
  for (const n of members) {
    const row = list.find(r => r.order === `Qimati${n}` || r.travelsWith.includes(`Qimati${n}`))
    expect([n, row?.order]).toEqual([n, `Qimati${carrierOf(n)}`])
  }
  const k = carrierOf(members[0])
  expect(travellersOf(w, k)).toEqual(members.filter(n => n !== k))
  expect(list.filter(r => members.some(n => r.order === `Qimati${n}`))).toHaveLength(1)
}

describe('S3a and S3b (review-c\'s seeds 550 and 736, the lead\'s rulings): a courier change writes the parcel as F reads it', () => {
  it('S3a, seed 550: the oldest order that goes carries; every member reads that carrier on paper, in F\'s rule and on the hand list', async () => {
    const w = printWorld({ open: [onHold(as(7301))], decide: decideParcel })
    await print(w) // HOLD slip
    w.advance(3_600_000); w.state.open.push(as(7302), as(7303), as(7304))
    await print(w) // 7302 books X1 and brings 7301 from hold; 7303 and 7304 ride
    await lift(w, 7301); await toPost(w, 7302)
    w.advance(3_600_000); await print(w) // one request: 7301's release, then 7302's change to India Post
    expect([7301, 7302, 7303, 7304].map(n => words(w, n))).toEqual(['Carries the parcel. Also in this parcel: 7302, 7303, 7304.',
      'Goes in 7301\'s parcel. Also in it: 7303, 7304.', 'Goes in 7301\'s parcel. Also in it: 7302, 7304.', 'Goes in 7301\'s parcel. Also in it: 7302, 7303.'])
    oneParcel(w, [7301, 7302, 7303, 7304])
    expect(hand(w)).toEqual([{ order: 'Qimati7301', courier: 'India Post', travelsWith: ['Qimati7302', 'Qimati7303', 'Qimati7304'], held: [] }])
  })
  it('S3b, seed 736: a rider whose own page prints in the same request leaves the parcel; its page moves it; one parcel holds it, and that scan sends it once', async () => {
    const w = printWorld({ open: [as(7301)], decide: decideParcel })
    await print(w) // 7301 books X1
    w.advance(3_600_000); w.state.open.push(as(7302), as(7303))
    await print(w) // both ride on 7301
    swap(w, 7303, onHold); await toPost(w, 7301); await lift(w, 7303)
    w.state.open.push(onHold(as(7304)), as(7305)); w.advance(3_600_000); await print(w)
    expect(words(w, 7301)).toBe('Carries the parcel. Also in this parcel: 7302. 7303 leaves this parcel: its own slip says where it goes. Stays out until staff lift its hold: 7304.')
    expect(words(w, 7303)).toBe('Goes in 7305\'s parcel, under 7305\'s number. It no longer travels with 7301: move it out of 7301\'s parcel. Also in it: 7304.')
    expect([w.row(7301).strip.with.map(item => item.number), w.row(7303).strip.ridesOn?.order, hand(w)]).toEqual([[7302], 7305, [{ order: 'Qimati7301', courier: 'India Post', travelsWith: ['Qimati7302'], held: [] }]])
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7303, 7304, 7305])
    expect(w.row(7303).strip.takenOut ?? null).toBeNull() // "leaves this parcel" marks nothing (B3, point 4)
  })
  it('S3b: its own page goes red; the sentence stays true, and no parcel numbered by hand takes it', async () => {
    let crash = false
    const w = printWorld({ open: [as(7301)], decide: (self, ...rest) => { if (crash && self.number === 7303) throw new Error('decide crashed'); return decideParcel(self, ...rest) } })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7302), as(7303))
    await print(w) // both ride on 7301
    swap(w, 7303, onHold); await toPost(w, 7301); await lift(w, 7303); w.advance(3_600_000)
    crash = true
    await print(w)
    expect(words(w, 7301)).toBe('Carries the parcel. Also in this parcel: 7302. 7303 leaves this parcel: its own slip says where it goes.')
    expect([w.pagesOf(7303).find(page => page.kind === 'released')?.state, hand(w).flatMap(row => [row.order, ...row.travelsWith])]).toEqual(['red', ['Qimati7301', 'Qimati7302']])
  })
})

describe('the lead\'s three questions: the may-travel rule wherever paper is written', () => {
  it('(a) a taken-over first slip: an order whose own slip printed riding on it keeps its place, is named to take out, and the scan takes it out', async () => {
    const w = printWorld({ open: [as(7319)], decide: decideParcel })
    w.state.crashOnPrint = true
    await expect(printSlips('staff', null, w.deps)).rejects.toThrow('the server stopped') // 7319 booked X1, never on paper
    w.state.crashOnPrint = false; w.state.open.push(as(7320)); w.advance(60_000)
    await print(w) // 7319's page still belongs to the stopped request; 7320's slip prints, riding on X1
    expect(words(w, 7320)).toBe('Goes in 7319\'s parcel, under 7319\'s number.')
    swap(w, 7320, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    w.advance(6 * 60_000)
    expect((await print(w)).rows.map(row => row.order_number)).toEqual([7319]) // taken over
    expect([words(w, 7319), w.row(7320).strip.ridesOn?.order]).toEqual(['Carries the number. Stays out until it is fully paid: 7320 (take it out of this parcel).', 7319])
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7319 fulfil', '7320 out'], [7319]])
    expect(mark(w, 7320)).toEqual([{ order: 7319, number: X1 }, true]) // B3
  })
  it('(b) S6\'s second pass writes the same rule: an order in the released order\'s old box that may no longer travel is named to take out', async () => {
    const released = as(7301), w = printWorld({ open: [released, as(7302), { ...as(7300), fulfillmentStatus: 'IN_PROGRESS', financialStatus: 'PARTIALLY_PAID' }], decide: decideParcel })
    const at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, released, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(released), courier: 'DTDC', ref: 'Qimati7301', cancelled: ['X1000000001'] } }, at, 'PACK', { held_at: at })
    seedRow(w, as(7300), { carrier: 'DTDC', ridesOn: { order: 7301, number: 'X1000000001', courier: 'DTDC' } }, at, 'CLUB') // packed in 7301's box, a balance due since
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7301, 'released'], [7302, 'slip']])
    expect(words(w, 7301)).toBe('Goes in 7302\'s parcel, under 7302\'s number. Its own number is cancelled: move its pieces into 7302\'s parcel. Stays out until it is fully paid: 7300 (take it out of 7302\'s parcel).')
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7302 fulfil', '7301 fulfil', '7300 out'], [7301, 7302]])
    expect(mark(w, 7300)).toEqual([{ order: 7302, number: X1 }, true]) // B3, written in the second pass
  })
  it('(c) a new rider after earlier riders turned unpaid and got a non-Other hold: both named to take out, never as going; the 4:30 list has the unpaid one', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7323 ride, packed
    swap(w, 7322, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    swap(w, 7323, o => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7323', status: 'ON_HOLD', holdReasons: ['incorrect address'], holdCodes: ['INCORRECT_ADDRESS'] }] }))
    w.advance(3_600_000); w.state.open.push(as(7324)); await print(w)
    expect(words(w, 7324)).toBe('Goes in 7321\'s parcel, under 7321\'s number. Stays out until staff lift its hold: 7323 (take it out of 7321\'s parcel). Stays out until it is fully paid: 7322 (take it out of 7321\'s parcel).')
    const { shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7321 fulfil', '7322 out', '7323 out', '7324 fulfil'], [7321, 7324]])
    expect(holds(w).map(row => [row.orderName, row.section, row.parcel])).toEqual([['Qimati7323', 'window', 7321], ['Qimati7322', 'unpaid', 7321]])
    expect([mark(w, 7322), mark(w, 7323)]).toEqual([[{ order: 7321, number: X1 }, true], [{ order: 7321, number: X1 }, true]]) // B3
  })
  it('(c) review-c\'s seed 143: a released order riding over a box that holds an order no longer fully paid names it to take out', async () => {
    const w = printWorld({ open: [as(7301), as(7302)], decide: decideParcel })
    await print(w) // 7301 books X1, 7302 rides
    swap(w, 7301, onHold); cancelled(w, 7301); Object.assign(w.row(7301), { held_at: w.state.now.toISOString() })
    w.advance(3_600_000); w.state.open.push(as(7303)); await print(w) // 7303 books X2, brings 7301 from hold; 7302 moves in
    swap(w, 7302, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    swap(w, 7301, o => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo7301', status: 'IN_PROGRESS', holdReasons: [] }] }))
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); await print(w)
    expect([words(w, 7301), mark(w, 7302)]).toEqual(['Goes in 7303\'s parcel, under 7303\'s number. Stays out until it is fully paid: 7302 (take it out of 7303\'s parcel).', [{ order: 7303, number: X2 }, true]])
  })
  it('(c) review-c\'s seed 170: a rider brought from hold that turned unpaid leaves its carrier\'s heldWith at the next rider\'s page, so the 4:30 list has it', async () => {
    const w = printWorld({ open: [{ ...as(7301), note: 'please hold' }], decide: decideParcel })
    await print(w) // HOLD slip
    w.advance(3_600_000); w.state.open.push(as(7302))
    await print(w) // 7302 books X1 and brings 7301 from hold
    expect(w.row(7302).strip.heldWith).toEqual([7301])
    swap(w, 7301, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    w.advance(3_600_000); w.state.open.push(as(7303)); await print(w)
    expect([words(w, 7303), w.row(7302).strip.heldWith]).toEqual(['Goes in 7302\'s parcel, under 7302\'s number. Stays out until it is fully paid: 7301 (take it out of 7302\'s parcel).', []])
    expect(holds(w).map(row => [row.orderName, row.section, row.parcel])).toEqual([['Qimati7301', 'unpaid', 7302]])
  })
})

describe('strict In progress (the lead): Shopify reads an order In progress only when the request reported it', () => {
  it('Shopify refuses 7301\'s In progress in the second pass: the page prints, the scan shows 7301 amber and sends only 7302', async () => {
    const released = as(7301), w = printWorld({ open: [released, as(7302)], decide: decideParcel }), at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, released, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(released), courier: 'DTDC', ref: 'Qimati7301', cancelled: ['X1000000001'] } }, at, 'PACK', { held_at: at })
    w.state.refuseProgress.add('fo7301')
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
    const outcome = await print(w)
    expect([outcome.rows.map(row => row.order_number), outcome.failed.map(item => item.name), w.state.reported]).toEqual([[7301, 7302], ['Qimati7301'], ['fo7302']])
    const { out, shown, sent } = await scan(w, X1, rows(w), true)
    expect([shown, sent]).toEqual([['7302 fulfil', '7301 skip'], [7302]])
    expect(out.lines.find(line => num(line.orderName) === 7301)?.tone).toBe('amber')
  })
})

describe('B3 (lead, scan-reviewer): the take-out lives in the data; the order\'s own next page clears it and says where its pieces go', () => {
  const unpaid = (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PARTIALLY_PAID' }), repaid = (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PAID' })
  /** The watcher's next pass over a row (`react`), the order read fresh. */
  const watch = (w: World, n: number) => react({ ...w.row(n), riders: [] } as unknown as WatchRow, { ...w.state.open.find(o => num(o.name) === n)!, fulfillments: [], closed: false } as unknown as FlowOrder, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  /** 7321 books X1 and 7322 rides, packed; 7322 owes a balance; a new 7323's slip takes 7322 out, with no watcher pass between. */
  const takenOutWorld = async (release = true) => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    swap(w, 7322, unpaid); w.advance(3_600_000); w.state.open.push(as(7323)); await print(w)
    expect([words(w, 7323), mark(w, 7322)]).toEqual(['Goes in 7321\'s parcel, under 7321\'s number. Stays out until it is fully paid: 7322 (take it out of 7321\'s parcel).', [{ order: 7321, number: X1 }, true]])
    swap(w, 7322, repaid) // paid at once: the watcher never saw it unpaid
    expect(watch(w, 7322)).toEqual([{ do: 'queue', kind: 'released' }]) // held_at came with the mark
    if (release) await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'released', by: 'watcher' })
    return w
  }
  it('rides again on the same parcel: "Put its pieces back in that parcel."; the mark and held_at clear; the scan sends it with the parcel', async () => {
    const w = await takenOutWorld()
    w.advance(3_600_000); await print(w)
    expect([words(w, 7322), mark(w, 7322)]).toEqual(['Goes in 7321\'s parcel, under 7321\'s number. Put its pieces back in that parcel. Also in it: 7323.', [null, false]])
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7321, 7322, 7323])
  })
  it('the carrier\'s stored words follow both pages, unprinted (a reprint is the newest paper): the take-out, then the return', async () => {
    const w = await takenOutWorld()
    expect(words(w, 7321)).toBe('Carries the number. Also in this parcel: 7323. Stays out until it is fully paid: 7322 (take it out of this parcel).')
    w.advance(3_600_000)
    expect((await print(w)).rows.map(row => row.order_number)).toEqual([7322]) // nothing prints for 7321
    expect(words(w, 7321)).toBe('Carries the number. Also in this parcel: 7322, 7323.')
  })
  it('item D: a page leaves the parcel while a rider there owes a balance no printed paper named: the carrier\'s stored words take nobody out', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7323 ride, packed
    const before = words(w, 7321)
    swap(w, 7323, unpaid) // no watcher pass; no printed paper names it
    swap(w, 7322, o => ({ ...o, shippingAddress: { ...o.shippingAddress!, address1: '9 Other Lane' } })) // R5.1: a new address, another person
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'address', by: 'watcher' })
    w.advance(3_600_000); expect((await print(w)).rows.map(row => row.order_number)).toEqual([7322]) // 7322 books its own number: it leaves 7321's parcel
    expect([w.row(7322).strip.ridesOn ?? null, words(w, 7321), mark(w, 7323)]).toEqual([null, before, [null, false]])
  })
  it('the parcel left without it: its release books its own number, with no sentence moving pieces out of a parcel that is gone', async () => {
    const w = await takenOutWorld()
    w.state.open = w.state.open.filter(o => num(o.name) === 7322) // 7321 and 7323 left on X1 (the scan refuses a marked order: scan-builder's side)
    w.advance(3_600_000); await print(w)
    expect([w.row(7322).strip.tracking?.number, words(w, 7322), mark(w, 7322)]).toEqual([X2, undefined, [null, false]])
  })
  it('lands in another parcel: its carrier held meanwhile, it rides on a new order\'s number, with no sentence moving it out of the old box', async () => {
    const w = await takenOutWorld()
    swap(w, 7321, o => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7321', status: 'ON_HOLD', holdReasons: ['incorrect address'], holdCodes: ['INCORRECT_ADDRESS'] }] })); cancelled(w, 7321)
    w.state.open.push(as(7324)); w.advance(3_600_000); await print(w)
    expect(words(w, 7324)).toBe('Carries the number. 7323 no longer travels with 7321: move it out of 7321\'s parcel into this one. Stays out: 7321 (on hold).')
    expect([w.row(7322).strip.ridesOn?.order, words(w, 7322), mark(w, 7322)]).toEqual([7324, 'Goes in 7324\'s parcel, under 7324\'s number. Also in it: 7323. Stays out: 7321 (on hold).', [null, false]])
  })
  it('while it waits for its release, no paper names it as going: a new rider\'s slip, the carrier\'s edit page, its own edit page', async () => {
    const w = await takenOutWorld(false)
    w.state.open.push(as(7324))
    for (const n of [7321, 7322]) {
      swap(w, n, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
      await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'added', by: 'watcher' })
    }
    w.advance(3_600_000); await print(w)
    expect([7321, 7322, 7324].map(n => words(w, n))).toEqual(['Carries the number. Also in this parcel: 7323, 7324.', 'Stays out of 7321\'s parcel: its next slip says where it goes.',
      'Goes in 7321\'s parcel, under 7321\'s number. Also in it: 7323.'])
    expect(mark(w, 7322)).toEqual([{ order: 7321, number: X1 }, true]) // only its own placing page clears it
  })
  it('a page that does not print marks nothing: the booking\'s answer is lost, the page waits red, its take-out paper never prints', async () => {
    const w = printWorld({ open: [as(7319), as(7320)], decide: decideParcel, dtdc: { book: [X1, new CourierError('unknown', 'DTDC did not answer in time. The booking may exist.', 'TIMEOUT')] } })
    await print(w) // 7319 books X1, 7320 rides
    swap(w, 7319, onHold); cancelled(w, 7319); Object.assign(w.row(7319), { held_at: w.state.now.toISOString() })
    swap(w, 7320, unpaid); swap(w, 7319, o => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo7319', status: 'IN_PROGRESS', holdReasons: [] }] }))
    await w.store.queuePage({ orderId: gid(7319), orderNumber: 7319, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); expect((await printSlips('staff', null, w.deps)).rows).toEqual([]) // red: no number
    expect(mark(w, 7320)).toEqual([null, false])
  })
  it('forgetting is per person: three people are worked at once', () => {
    const a = as(7320), b = order(7400), ctx = { open: new Map([[a.id, a], [b.id, b]]), rows: new Map(), strips: new Map(), marks: new Map([[a.id, 7319], [b.id, 7401]]) }
    expect([forget(ctx, { order_id: a.id }), [...ctx.marks.keys()]]).toEqual([null, [b.id]])
  })
})

describe('NA (lead): a page that decides nothing names its order\'s parcel as the request leaves it', () => {
  it('review-c\'s seed 705: a rider\'s edit page while its carrier is held after print, its number cancelled, waits in that parcel', async () => {
    const w = printWorld({ open: [as(7301), as(7302)], decide: decideParcel })
    await print(w) // 7301 books X1, 7302 rides
    swap(w, 7301, onHold); cancelled(w, 7301); Object.assign(w.row(7301), { held_at: w.state.now.toISOString() })
    await edit(w, 7302)
    expect([words(w, 7302), w.row(7302).strip.ridesOn?.order]).toEqual(['Waits in 7301\'s parcel: 7301 is on hold and its number is cancelled. Do not send it; a new slip will say where it goes.', 7301])
  })
  it('a carrier that owes a balance is never "on hold" on paper, and its number is called cancelled only once the watcher has cancelled it', async () => {
    const w = printWorld({ open: [as(7301), as(7302)], decide: decideParcel })
    await print(w)
    swap(w, 7301, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })) // no watcher pass yet: X1 is still live
    await edit(w, 7302)
    expect(words(w, 7302)).toBe('Waits in 7301\'s parcel: 7301 is not fully paid. Do not send it; a new slip will say where it goes.')
  })
  it('a later edit page of the carrier says the parcel as it is, and does not move a box that the last paper moved already', async () => {
    const released = as(7301), w = printWorld({ open: [released, as(7302)], decide: decideParcel }), at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, released, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(released), courier: 'DTDC', ref: 'Qimati7301', cancelled: ['X1000000001'] } }, at, 'PACK', { held_at: at })
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
    await print(w) // S6: 7302 carries; 7301's own box moves into it
    await edit(w, 7302)
    expect(words(w, 7302)).toBe('Carries the number. Also in this parcel: 7301.')
  })
  it('an edit page of a carrier that brought an order from hold: it still goes and is never marked (review-c\'s seed 807, through the scan\'s reading side)', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319)); await print(w) // 7319 books X1 and brings 7315 from hold
    await edit(w, 7319)
    expect([words(w, 7319), w.row(7315).strip.takenOut ?? null]).toEqual(['Carries the number. Also in this parcel: 7315 (bring it from hold).', null])
  })
  it('review-c\'s probe: 7303\'s edit page and 7304\'s release that moves it print in one batch, and both put it in 7304\'s parcel', async () => {
    const w = printWorld({ open: [as(7302), as(7303), onHold(as(7304))], decide: decideParcel })
    await print(w) // 7302 books X1, 7303 rides, 7304 HOLD slip
    swap(w, 7302, onHold); cancelled(w, 7302)
    swap(w, 7304, o => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: 'fo7304', status: 'OPEN', holdReasons: [] }] }))
    await w.store.queuePage({ orderId: gid(7304), orderNumber: 7304, kind: 'released', by: 'watcher' })
    swap(w, 7303, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await w.store.queuePage({ orderId: gid(7303), orderNumber: 7303, kind: 'added', by: 'watcher' })
    w.advance(3_600_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7303, 'added'], [7304, 'released']])
    expect([words(w, 7303), words(w, 7304), w.row(7303).strip.ridesOn?.order]).toEqual(['Goes in 7304\'s parcel, under 7304\'s number. Also in it: 7302.', 'Carries the number. Also in this parcel: 7302 (bring it from hold), 7303.', 7304])
  })
})
