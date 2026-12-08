import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { SlipCarrier, SlipOrder } from '@/lib/slips/types'
import { ON_HOLD, X1, X2, as, cancelled, fo, onHold, print, rows, scan, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, seedRow, T0 } from './helpers/print-world'

/**
 * The lead's last items. E (from scan-reviewer's final run): an order with paper in a parcel's box that is put on hold after
 * its slip printed (reason Other included) never goes while held; every paper of the parcel says take it out, with the mark
 * (B3); an older order the carrier's slip recorded as held still goes from hold (R7.8). R5.4: a courier change is made on
 * the carrier of a parcel, for the whole parcel. Invented orders only.
 */
const mark = (w: World, n: number) => [w.row(n).strip.takenOut ?? null, !!w.row(n).held_at]
const lines = (o: SlipOrder): SlipOrder => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const watch = (w: World, n: number) => react({ ...w.row(n), riders: [] } as unknown as WatchRow, { ...w.state.open.find(o => num(o.name) === n)!, fulfillments: [], closed: false } as unknown as FlowOrder, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })

describe('item E: a rider held for any reason after its slip printed is taken out of the box', () => {
  it('scan-reviewer\'s sequence: the carrier\'s edit page takes the newer rider out, with the mark and held_at; lifted, its release puts it back', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7324 rides, packed
    swap(w, 7324, onHold) // staff hold it, reason Other, after its slip printed
    swap(w, 7321, lines); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'added', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7321), mark(w, 7324)]).toEqual(['Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X1 }, true]])
    swap(w, 7324, lifted) // staff lift the hold before its release prints
    expect(watch(w, 7324)).toEqual([{ do: 'queue', kind: 'released' }])
    await w.store.queuePage({ orderId: gid(7324), orderNumber: 7324, kind: 'released', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7324), mark(w, 7324)]).toEqual(['Goes in 7321\'s parcel, under 7321\'s number. Put its pieces back in that parcel.', [null, false]])
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7321, 7324])
  })
  it('a fresh decision over the box (the carrier released after its own hold) takes the rider out, never counts it, never sends it', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7324 rides, packed
    swap(w, 7324, onHold); swap(w, 7321, onHold); cancelled(w, 7321); Object.assign(w.row(7321), { held_at: w.state.now.toISOString() })
    swap(w, 7321, lifted); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); await print(w) // 7321 books X2
    expect([words(w, 7321), mark(w, 7324), w.dtdc!.calls.book.at(-1)!.pieces]).toEqual(['Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X2 }, true], 2])
  })
  it('a booked courier change: the rider held since its slip went does not follow with its pieces, and is taken out', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w)
    swap(w, 7324, onHold)
    await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    w.advance(3_600_000); await print(w)
    expect([w.row(7321).strip.tracking?.number, words(w, 7321), mark(w, 7324), w.dtdc!.calls.book.at(-1)!.pieces]).toEqual([X2, 'Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X2 }, true], 2])
  })
  it('stored words (the lead\'s invariant): a page leaves the parcel while a rider held since its slip went is unnamed; the carrier\'s stored words never say it stays out unmarked', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7324 ride, packed
    const before = words(w, 7321)
    swap(w, 7324, onHold) // reason Other; no printed paper names it yet
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    w.advance(3_600_000); await print(w) // 7322 books its own number: it leaves 7321's parcel
    expect([words(w, 7321), w.row(7324).strip.takenOut ?? null]).toEqual([before, null])
  })
  it('R7.8 unharmed: an older order the slip recorded as held goes from hold with a new order and is never marked; one held since its own slip went is', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7316)], decide: decideParcel })
    await print(w) // 7316 books X1 and brings 7315 from hold
    expect([words(w, 7316), mark(w, 7315)]).toEqual(['Carries the number. Also in this parcel: 7315 (bring it from hold).', [null, true]])
    w.advance(3_600_000); w.state.open.push(as(7319)); await print(w) // a new order rides
    expect([words(w, 7319), mark(w, 7315)]).toEqual(['Goes in 7316\'s parcel, under 7316\'s number. Also in it: 7315.', [null, true]])
  })
  it('a parcel numbered by hand: the rider held since its slip went is taken out of the box by the next paper of the parcel', async () => {
    const gj = order(7401, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }), tirupati = (m: number): SlipOrder => ({ ...order(m), phone: gj.phone, shippingAddress: gj.shippingAddress })
    const w = printWorld({ open: [onHold(tirupati(7401))], decide: decideParcel })
    await print(w) // 7401: HOLD slip
    w.advance(3_600_000); w.state.open.push(tirupati(7402), tirupati(7403)); await print(w) // 7402 carries, 7403 goes in it
    expect(words(w, 7403)).toBe('Goes in 7402\'s parcel. Stays out until staff lift its hold: 7401.')
    swap(w, 7403, onHold) // held since its slip went
    swap(w, 7401, () => tirupati(7401)); await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'watcher' })
    w.advance(3_600_000)
    expect((await printSlips('staff', null, w.deps)).rows.map(row => row.order_number)).toEqual([7401])
    expect([words(w, 7401), mark(w, 7403)]).toEqual(['Goes in 7402\'s parcel. Stays out until staff lift its hold: 7403 (take it out of 7402\'s parcel).', [{ order: 7402, number: null }, true]])
  })
  it('a held order pointed at a new parcel while held (R7.9) was never in its box: it stays out plainly, unmarked', async () => {
    const w = printWorld({ open: [as(7321), onHold(as(7322))], decide: decideParcel })
    await print(w) // 7321 books X1; 7322: HOLD slip
    expect([words(w, 7321), mark(w, 7322)]).toEqual(['Carries the number. Stays out: 7322 (on hold).', [null, true]])
    swap(w, 7321, lines); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'added', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7321), w.row(7322).strip.takenOut ?? null]).toEqual(['Carries the number. Stays out: 7322 (on hold).', null])
  })
})

describe('R5.4 (the lead): a courier change is the parcel\'s, made on its carrier; a courier page for an order inside it is dropped', () => {
  const courier = (w: World, n: number, to: SlipCarrier) => w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'courier', detail: { courier: to }, by: 'owner' })
  const reason = (n: number, k: number) => `Qimati${n} travels in Qimati${k}'s parcel. Change the courier on Qimati${k}: the whole parcel changes courier.`
  const strips = (w: World) => JSON.stringify(rows(w).map(row => [row.order_number, row.strip]))
  /** 7321 books X1, 7322 rides; `hand`: then the owner changes 7321 to India Post, so 7322 travels in a parcel numbered by hand. */
  const world = async (hand = false) => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    if (hand) { await courier(w, 7321, 'Speed Post'); w.advance(60_000); await print(w) }
    return w
  }
  for (const hand of [false, true]) it(`a rider's courier page alone (${hand ? 'parcel by hand' : 'booked parcel'}): dropped with the reason; no booking, nothing prints, every strip unchanged`, async () => {
    const w = await world(hand), before = strips(w), booked = w.dtdc!.calls.book.length
    await courier(w, 7322, hand ? 'DTDC' : 'Speed Post'); w.advance(60_000)
    expect((await print(w)).rows).toEqual([])
    expect([w.pagesOf(7322).filter(page => page.kind === 'courier').at(-1)?.dropped_reason, strips(w), w.dtdc!.calls.book.length]).toEqual([reason(7322, 7321), before, booked])
  })
  it('the carrier\'s and the rider\'s courier pages in one request: the whole parcel goes by hand, and the rider\'s page follows the parcel\'s change and prints its slip again (twin item 7)', async () => {
    const w = await world()
    await courier(w, 7321, 'Speed Post'); await courier(w, 7322, 'DTDC'); w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind, row.strip.carrier, row.strip.words])).toEqual([[7321, 'courier', 'Speed Post', 'Carries the parcel. Also in this parcel: 7322.'], [7322, 'courier', 'Speed Post', 'Goes in 7321\'s parcel.']])
    expect([w.pagesOf(7322).find(page => page.kind === 'courier')?.state, w.row(7322).strip.ridesOn ?? null]).toEqual(['printed', null])
  })
  it('twin item 7: a courier change of the carrier alone prints the slip of every order riding on it again, in the same request', async () => {
    const w = await world()
    await courier(w, 7321, 'Speed Post'); w.advance(60_000)
    const out = await print(w)
    expect(out.rows.map(row => [row.order_number, row.page?.kind, row.page?.detail.follows ?? null, row.strip.carrier, row.strip.tracking?.number ?? '', row.strip.words]))
      .toEqual([[7321, 'courier', null, 'Speed Post', '', 'Carries the parcel. Also in this parcel: 7322.'], [7322, 'courier', 7321, 'Speed Post', '', 'Goes in 7321\'s parcel.']])
    expect(w.state.cancels.map(c => c.number)).toEqual([X1])
  })
  it('a rider held when its parcel changes courier gets no page that follows; one whose own first page prints here places itself', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel }); await print(w)
    swap(w, 7322, onHold)
    await courier(w, 7321, 'Speed Post'); w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7321, 'courier'], [7323, 'courier']])
    expect(w.pagesOf(7322).filter(page => page.kind === 'courier')).toEqual([])
  })
  it('the rider first (an older rider, S6): the carrier\'s booked change takes the whole parcel to the new number, and the rider\'s slip prints again with it', async () => {
    const released = as(7301), w = printWorld({ open: [released, as(7302)], decide: decideParcel }), at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, released, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(released), courier: 'DTDC', ref: 'Qimati7301', cancelled: ['X1000000001'] } }, at, 'PACK', { held_at: at })
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'released', by: 'watcher' })
    await print(w) // 7302 books X1; 7301, older, rides on it
    await courier(w, 7301, 'Speed Post'); await courier(w, 7302, 'DTDC'); w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind, row.strip.words])).toEqual([[7301, 'courier', 'Goes in 7302\'s parcel, under 7302\'s number.'], [7302, 'courier', 'Carries the number. Also in this parcel: 7301 (its own number is cancelled: move its parcel into this one).']])
    expect([w.pagesOf(7301).find(page => page.kind === 'courier')?.state, w.row(7302).strip.tracking?.number, w.row(7301).strip.ridesOn]).toEqual(['printed', X2, { order: 7302, number: X2, courier: 'DTDC' }])
    expect((await scan(w, X2, rows(w), true)).sent).toEqual([7301, 7302])
  })
  it('the lead, 8 Dec: a parcel numbered by hand that holds another order is not moved to a courier Loupe books; alone, it is', async () => {
    const w = await world(true), before = strips(w), booked = w.dtdc!.calls.book.length // 7321 carries 7322 by India Post
    await courier(w, 7321, 'DTDC'); w.advance(60_000)
    expect((await print(w)).rows).toEqual([])
    expect([w.pagesOf(7321).filter(page => page.kind === 'courier').at(-1)?.dropped_reason, strips(w), w.dtdc!.calls.book.length])
      .toEqual(['Qimati7321 carries Qimati7322 in a parcel numbered by hand. Loupe cannot move that whole parcel to DTDC: send it as it is, or ask the owner.', before, booked])
  })
  it('an order alone in its own parcel still changes courier as before', async () => {
    const w = printWorld({ open: [as(7321)], decide: decideParcel })
    await print(w)
    await courier(w, 7321, 'Speed Post'); w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7321, 'courier']])
    expect([w.row(7321).strip.carrier, w.row(7321).strip.tracking?.number, w.row(7321).strip.tracking?.cancelled]).toEqual(['Speed Post', '', [X1]])
  })
})

describe('item G (review-c\'s seed 690): an order that leaves a parcel numbered by hand by its own booking', () => {
  const courier = (w: World, n: number, to: SlipCarrier) => w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'courier', detail: { courier: to }, by: 'owner' })
  /** 7301 books X1 with 7302 (and `more`) riding; the owner moves the parcel to India Post; then `before` happens. */
  const handWorld = async (more: number[] = [], before?: (w: World) => void) => {
    const w = printWorld({ open: [as(7301), as(7302), ...more.map(n => as(n))], decide: decideParcel })
    await print(w)
    before?.(w)
    await courier(w, 7301, 'Speed Post'); w.advance(60_000); await print(w)
    return w
  }
  /** 7302's hold is lifted; its release picks DTDC by its pincode and books its own number. */
  const leave = async (w: World) => {
    swap(w, 7302, lifted); Object.assign(w.row(7302), { held_at: w.row(7302).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7302), orderNumber: 7302, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); expect((await print(w)).rows.map(row => row.order_number)).toEqual([7302])
  }
  it('its slip moves it out of that box; the hand carrier\'s stored words drop it', async () => {
    const w = await handWorld()
    expect(words(w, 7301)).toBe('Carries the parcel. Also in this parcel: 7302.')
    swap(w, 7302, onHold); await leave(w)
    expect([w.row(7302).strip.tracking?.number, words(w, 7302), words(w, 7301)]).toEqual([X2, 'Carries the number. 7302 no longer travels with 7301: move it out of 7301\'s parcel into this one.', undefined])
  })
  it('the hand carrier no longer open (left, or cancelled): the conditional sentence', async () => {
    const w = await handWorld()
    swap(w, 7302, onHold); w.state.open = w.state.open.filter(o => num(o.name) !== 7301)
    await leave(w)
    expect(words(w, 7302)).toBe('Carries the number. 7302 no longer travels with 7301. If its pieces are still in 7301\'s parcel, move them into this one.')
  })
  it('taken out of the hand parcel before (B3 mark): its pieces are already out, so no move-out sentence', async () => {
    const w = await handWorld([], w => swap(w, 7302, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })))
    expect(mark(w, 7302)).toEqual([{ order: 7301, number: null }, true]) // the courier change took it out
    swap(w, 7302, o => ({ ...o, financialStatus: 'PAID' })); await leave(w)
    expect([words(w, 7302), mark(w, 7302)]).toEqual([undefined, [null, false]])
  })
  it('item D on a parcel by hand: another member owes a balance no printed paper named; the carrier\'s stored words keep their last form', async () => {
    const w = await handWorld([7303])
    const before = words(w, 7301)
    swap(w, 7303, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })); swap(w, 7302, onHold); await leave(w)
    expect([words(w, 7301), mark(w, 7303)]).toEqual([before, [null, false]])
  })
  it('a parcel by hand reads every open slip of the person, but an order not fully paid that no box holds is never named (flow-c)', async () => {
    const gj = order(7400, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }), tirupati = (m: number): SlipOrder => ({ ...order(m), phone: gj.phone, shippingAddress: gj.shippingAddress })
    const w = printWorld({ open: [onHold(tirupati(7400)), onHold(tirupati(7401))], decide: decideParcel })
    await print(w) // two HOLD slips
    w.advance(3_600_000); w.state.open.push(tirupati(7402)); await print(w) // 7402 carries; its slip names 7400 and 7401 as held
    swap(w, 7400, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })) // held and now owing a balance: never in a box
    swap(w, 7401, () => tirupati(7401)); await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); await print(w)
    expect(words(w, 7401)).toBe('Goes in 7402\'s parcel.')
  })
})

describe('H3 (review-c\'s seeds 401 and 703; the lead): the papers of a parcel numbered by hand name it as the request leaves it', () => {
  const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }
  const couriers: { name: string; place: typeof GJ; carriers?: Record<string, SlipCarrier> }[] = [{ name: 'Tirupati', place: GJ },
    { name: 'India Post', place: { city: 'Bengaluru', provinceCode: 'KA', zip: '560068' }, carriers: { 560068: 'Speed Post' } }, { name: 'D tracking', place: { city: 'New Delhi', provinceCode: 'DL', zip: '110001' } }]
  type Courier = (typeof couriers)[number]
  const person = (c: Courier) => { const base = order(7400, {}, c.place); return (n: number): SlipOrder => ({ ...order(n), phone: base.phone, shippingAddress: base.shippingAddress }) }
  const world = (c: Courier, open: SlipOrder[]) => printWorld({ open, decide: decideParcel, carriers: c.carriers })
  const release = async (w: World, mk: (n: number) => SlipOrder, n: number) => {
    swap(w, n, () => mk(n)); Object.assign(w.row(n), { held_at: w.row(n).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'released', by: 'watcher' })
  }
  const hand = (w: World) => handRows(w.state.open, rows(w) as never, [...w.state.pages.values()] as never, w.state.now).map(h => [h.orderName, [...h.travelsWith, ...h.waiting], h.held])
  /** 7401 prints HOLD; 7402 carries (with `more` in its box); 7402 and `held` are put on hold; both holds are lifted, and
   * the two released pages print in one request (with a new 7403 when `add`). */
  const flip = async (c: Courier, { more = [] as number[], held = [] as number[], add = true } = {}) => {
    const mk = person(c), w = world(c, [onHold(mk(7401))])
    await print(w); w.advance(60_000); w.state.open.push(mk(7402), ...more.map(mk)); await print(w)
    for (const n of [...held, 7402]) swap(w, n, onHold)
    w.advance(60_000); await release(w, mk, 7401); await release(w, mk, 7402)
    if (add) w.state.open.push(mk(7403))
    w.advance(60_000)
    expect((await print(w)).rows.map(row => row.order_number)).toEqual(add ? [7401, 7402, 7403] : [7401, 7402])
    expect(w.row(7401).strip.carrier).toBe(c.name === 'India Post' ? 'Speed Post' : c.name === 'Tirupati' ? 'Tirupati' : 'DTDC')
    return w
  }
  for (const c of couriers) it(`two releases and a new order in one request: 7401 carries, the others name it, the hand list agrees (${c.name})`, async () => {
    const w = await flip(c)
    expect([7401, 7402, 7403].map(n => words(w, n))).toEqual(['Carries the parcel. Also in this parcel: 7402, 7403.', 'Goes in 7401\'s parcel. Also in it: 7403.', 'Goes in 7401\'s parcel. Also in it: 7402.'])
    expect(hand(w)).toEqual([['Qimati7401', ['Qimati7402', 'Qimati7403'], []]])
  })
  for (const c of couriers) it(`the two released pages alone (${c.name})`, async () => {
    const w = await flip(c, { add: false })
    expect([words(w, 7401), words(w, 7402), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7402.', 'Goes in 7401\'s parcel.', [['Qimati7401', ['Qimati7402'], []]]])
  })
  it('an order held since the old carrier\'s slip put it in its box is taken out of the parcel it now joins, with the mark', async () => {
    const w = await flip(couriers[0], { more: [7404], held: [7404] })
    expect([words(w, 7401), words(w, 7402), mark(w, 7404)]).toEqual(['Carries the parcel. Also in this parcel: 7402, 7403. Stays out until staff lift its hold: 7404 (take it out of this parcel).',
      'Goes in 7401\'s parcel. Also in it: 7403. Stays out until staff lift its hold: 7404 (take it out of 7401\'s parcel).', [{ order: 7401, number: null }, true]])
    expect(hand(w)).toEqual([['Qimati7401', ['Qimati7402', 'Qimati7403'], ['Qimati7404']]])
  })
  it('item E by hand: a carrier released after its own hold takes out an order its box holds, held since its slip went', async () => {
    const mk = person(couriers[0]), w = world(couriers[0], [mk(7401), mk(7402)])
    await print(w) // 7401 carries 7402
    swap(w, 7402, onHold); swap(w, 7401, onHold); w.advance(60_000); await release(w, mk, 7401); w.advance(60_000); await print(w)
    expect([words(w, 7401), mark(w, 7402)]).toEqual(['Carries the parcel. Stays out until staff lift its hold: 7402 (take it out of this parcel).', [{ order: 7401, number: null }, true]])
  })
  it('a HOLD slip printed with the new order that carries names its parcel (before: no words, the carrier\'s slip came later)', async () => {
    const mk = person(couriers[0]), w = world(couriers[0], [onHold(mk(7401)), mk(7402)])
    expect((await print(w)).rows.map(row => row.order_number)).toEqual([7401, 7402])
    expect([words(w, 7401), words(w, 7402)]).toEqual([`${ON_HOLD} Stays out of 7402's parcel until staff lift its hold.`, 'Carries the parcel. Stays out until staff lift its hold: 7401.'])
  })
  it('booked too: an older order on a hold the scan does not release names the parcel booked after it in the same request', async () => {
    const address = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: fo(o, 'ON_HOLD', ['incorrect_address'], ['INCORRECT_ADDRESS']) })
    const w = printWorld({ open: [address(as(7321)), as(7322)], decide: decideParcel })
    await print(w)
    expect([words(w, 7321), w.row(7322).strip.tracking?.number]).toEqual(['On hold in Shopify (incorrect_address). Stays out of 7322\'s parcel until its hold is lifted.', X1])
  })
  for (const c of couriers) it(`a release and the carrier's edit page in one request: the edit page names the parcel as it now is (${c.name})`, async () => {
    const mk = person(c), w = world(c, [onHold(mk(7401))])
    await print(w); w.advance(60_000); w.state.open.push(mk(7402)); await print(w) // 7401: HOLD slip; 7402 carries
    expect(words(w, 7402)).toBe('Carries the parcel. Stays out until staff lift its hold: 7401.')
    await release(w, mk, 7401); swap(w, 7402, lines); await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'added', by: 'watcher' })
    w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7401, 'released'], [7402, 'added']])
    expect([words(w, 7401), words(w, 7402), hand(w)]).toEqual(['Goes in 7402\'s parcel.', 'Carries the parcel. Also in this parcel: 7401.', [['Qimati7402', ['Qimati7401'], []]]])
  })
})

describe('HF (review-c, the lead): the fallback of a parcel numbered by hand never picks an order the slip recorded as HOLD', () => {
  const gj = order(7400, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }), mk = (n: number): SlipOrder => ({ ...order(n), phone: gj.phone, shippingAddress: gj.shippingAddress })
  /** 7401 is no longer open (cancelled, or its parcel left); 7402's address moves to Mumbai, so its address page books DTDC. */
  const away = async (w: World) => {
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401)
    swap(w, 7402, o => ({ ...o, shippingAddress: { ...o.shippingAddress!, city: 'Mumbai', provinceCode: 'MH', zip: '400001' } }))
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'address', by: 'watcher' })
    w.advance(60_000); expect((await print(w)).rows.map(row => row.order_number)).toEqual([7402])
  }
  it('HF: 7402 carried its own Tirupati parcel while 7401 stayed out on hold: no move-out sentence once 7401 is cancelled', async () => {
    const w = printWorld({ open: [onHold(mk(7401))], decide: decideParcel })
    await print(w); w.advance(60_000); w.state.open.push(mk(7402)); await print(w)
    expect(words(w, 7402)).toBe('Carries the parcel. Stays out until staff lift its hold: 7401.')
    await away(w)
    expect([w.row(7402).strip.tracking?.number, words(w, 7402)]).toEqual([X1, undefined])
  })
  it('HF2: 7402 went in 7401\'s parcel and 7401 left: the conditional sentence', async () => {
    const w = printWorld({ open: [mk(7401), mk(7402)], decide: decideParcel })
    await print(w)
    expect(words(w, 7402)).toBe('Goes in 7401\'s parcel.')
    await away(w)
    expect([w.row(7402).strip.tracking?.number, words(w, 7402)]).toEqual([X1, 'Carries the number. 7402 no longer travels with 7401. If its pieces are still in 7401\'s parcel, move them into this one.'])
  })
})

describe('F1 (lead): a slip never shows in its header a number its own words say not to use', () => {
  type Outcome = Awaited<ReturnType<typeof print>>
  /** The header of `n`'s slip as this print renders it: the "Travels with" block, or none. */
  const header = (out: Outcome, n: number) => {
    const html = renderSlipDocument({ rows: out.rows.filter(row => row.order_number === n), orders: out.orders, title: 'slips', printedBy: 'staff', printedAt: out.printedAt, backHref: '/' })
    return /<div class=track><small>Travels with<\/small><b>(Qimati\d+)<\/b><span>(\w+ \w+)<\/span>/.exec(html)?.slice(1) ?? (html.includes(X1) ? 'number elsewhere' : null)
  }
  const edit = async (w: World, n: number) => {
    swap(w, n, lines); await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'added', by: 'watcher' })
    w.advance(60_000); return print(w)
  }
  it('a rider waiting in its held carrier\'s parcel: no number before the cancel or after it; an ordinary rider keeps it', async () => {
    const w = printWorld({ open: [as(7331), as(7332)], decide: decideParcel })
    expect(header(await print(w), 7332)).toEqual(['Qimati7331', `DTDC ${X1}`]) // 7331 books X1, 7332 rides
    swap(w, 7331, onHold); Object.assign(w.row(7331), { held_at: w.state.now.toISOString() })
    const before = await edit(w, 7332)
    expect([words(w, 7332), header(before, 7332), w.row(7332).strip.ridesOn?.number]).toEqual(['Waits in 7331\'s parcel: 7331 is on hold. Do not send it; a new slip will say where it goes.', null, X1])
    cancelled(w, 7331)
    const after = await edit(w, 7332)
    expect([words(w, 7332), header(after, 7332)]).toEqual(['Waits in 7331\'s parcel: 7331 is on hold and its number is cancelled. Do not send it; a new slip will say where it goes.', null])
  })
  it('once other words are written for it, its header shows its number again', async () => {
    const w = printWorld({ open: [as(7331), as(7332)], decide: decideParcel })
    await print(w)
    swap(w, 7331, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
    expect(header(await edit(w, 7332), 7332)).toBe(null)
    swap(w, 7331, o => ({ ...o, financialStatus: 'PAID' }))
    expect([header(await edit(w, 7332), 7332), w.row(7332).strip.waits]).toEqual([['Qimati7331', `DTDC ${X1}`], undefined])
  })
})
