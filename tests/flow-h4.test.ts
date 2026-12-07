import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilByHand, type ByHandDeps } from '@/lib/dispatch/by-hand'
import { react, type Action, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { HAND_WAITS, handRows, WAITING_STATES } from '@/lib/flow/summary'
import { watch, type WatchDeps } from '@/lib/flow/watch'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipCarrier, SlipOrder } from '@/lib/slips/types'
import { onHold, print, rows, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/**
 * H4 (the lead, 8 Dec): in a parcel numbered by hand, an order that may not travel now never carries; the oldest of the
 * parcel that may travel carries it, on paper (B), in the hand list and By hand (F) alike, and the watcher sends that
 * order a `club` page once (E). Invented orders only.
 */
const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }
const couriers: { name: string; place: typeof GJ; carriers?: Record<string, SlipCarrier> }[] = [{ name: 'Tirupati', place: GJ },
  { name: 'India Post', place: { city: 'Bengaluru', provinceCode: 'KA', zip: '560068' }, carriers: { 560068: 'Speed Post' } }, { name: 'D tracking', place: { city: 'New Delhi', provinceCode: 'DL', zip: '110001' } }]
type Courier = (typeof couriers)[number]
const person = (c: Courier) => { const base = order(7400, {}, c.place); return (n: number): SlipOrder => ({ ...order(n), phone: base.phone, shippingAddress: base.shippingAddress }) }
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const unpaid = (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PARTIALLY_PAID' })
const mark = (w: World, n: number) => [w.row(n).strip.takenOut ?? null, !!w.row(n).held_at]
const hand = (w: World) => handRows(w.state.open, rows(w).filter(r => w.state.open.some(o => o.id === r.order_id)) as never, [...w.state.pages.values()] as never, w.state.now)
  .map(h => [h.orderName, [...h.travelsWith, ...h.waiting], h.held])
/** 7401 carries 7402 and 7403, printed together. */
async function parcel(c: Courier = couriers[0]) {
  const mk = person(c), w = printWorld({ open: [mk(7401), mk(7402), mk(7403)], decide: decideParcel, carriers: c.carriers })
  await print(w)
  expect(words(w, 7401)).toBe('Carries the parcel. Also in this parcel: 7402, 7403.')
  return { w, mk }
}
const fresh = (w: World, n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...w.state.open.find(o => num(o.name) === n)!, cancelledAt: null, closed: false, fulfillments: [], ...changes })
/** The row as the watcher's store reads it: a slip by hand with the rows its `with` names (H4), each with its order. */
function watchRow(w: World, n: number): WatchRow {
  const travellers = (w.row(n).strip.with ?? []).flatMap((item): Traveller[] => {
    const r = w.state.rows.get(gid(item.number)), open = w.state.open.some(o => num(o.name) === item.number)
    return r ? [{ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at ?? null, mark: r.mark, strip: r.strip, order: open ? fresh(w, item.number) : null }] : []
  })
  return { ...(w.row(n) as unknown as WatchRow), riders: [], travellers }
}
/** E's pass over `n`'s row, its pages put in B's queue. */
async function tick(w: World, n: number, now: FlowOrder = fresh(w, n)): Promise<string[]> {
  const actions: Action[] = react(watchRow(w, n), now, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  for (const a of actions) {
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, by: 'order-watch' })
    if (a.do === 'held') Object.assign(w.row(n), { held_at: a.at })
  }
  return actions.map(a => (a.do === 'queue' ? `${a.kind} ${a.order?.number ?? n}` : a.do))
}
/** By hand (R6.5) over the slips as printed, the orders as Shopify has them and the pages waiting in Print slips. */
function byHand(print: World, held: number[]) {
  const w = scanWorld([7401, 7402, 7403].map(n => shopOrder(n, held.includes(n) ? 'ON_HOLD' : 'IN_PROGRESS')), rows(print))
  const waiting = [...print.state.pages.values()].filter(page => HAND_WAITS.includes(page.kind) && WAITING_STATES.includes(page.state)).map(page => page.order_id)
  const deps: ByHandDeps = {
    ...w.deps, waitingPages: async ids => new Set(ids.filter(id => waiting.includes(id))), fulfil: input => w.deps.fulfil(input as never),
    store: { ...w.deps.store, markHanded: async () => undefined },
    openParcel: async (o, by) => (await w.deps.openParcel({ number: null as never, carrier: 'By hand' as never, order: o, by })).parcelId,
    addRow: async (parcelId, o, by, parcelOf) => (await w.deps.addRow(parcelId, o, by, { parcelOf, tracking: 'By hand' }))?.row ?? null,
  }
  return { w, deps }
}

describe('H4 (lead): a parcel numbered by hand is carried by an order that may travel', () => {
  for (const c of couriers) it(`its carrier held after print: the oldest that may travel carries, on paper, in the hand list and at both doors (${c.name})`, async () => {
    const { w } = await parcel(c)
    swap(w, 7401, onHold)
    expect(hand(w)).toEqual([['Qimati7402', ['Qimati7403'], ['Qimati7401']]]) // F at once: the typed number sends 7402 and 7403
    expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    // the gap before 7402's club page prints: the typed number's row and By hand send 7402 and 7403 once; 7401 is left
    expect(hand(w)).toEqual([['Qimati7402', ['Qimati7403'], ['Qimati7401']]])
    if (c.name === 'D tracking') {
      const gap = byHand(w, [7401]), lines = async () => (await fulfilByHand(gid(7402), 'desk', gap.deps, ['Qimati7403'])).lines.map(line => [line.orderName, line.outcome])
      expect(await lines()).toEqual([['Qimati7402', 'fulfilled'], ['Qimati7401', 'left'], ['Qimati7403', 'fulfilled']])
      expect([await lines(), gap.w.calls]).toEqual([[], ['fulfil fo7402', 'fulfil fo7403']]) // a second click sends nothing
    }
    w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7402, 'club']])
    expect([words(w, 7402), words(w, 7403), mark(w, 7401)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401 (take it out of this parcel).',
      'Goes in 7402\'s parcel. Stays out until staff lift its hold: 7401 (take it out of 7402\'s parcel).', [{ order: 7402, number: null }, true]])
    expect(hand(w)).toEqual([['Qimati7402', ['Qimati7403'], ['Qimati7401']]])
    expect(await tick(w, 7401)).toEqual([]) // its next pass queues nothing more
    if (c.name !== 'D tracking') return
    const door = byHand(w, [7401])
    const outcome = await fulfilByHand(gid(7402), 'desk', door.deps, ['Qimati7403'])
    expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati7402', 'fulfilled'], ['Qimati7401', 'left'], ['Qimati7403', 'fulfilled']])
    expect((await fulfilByHand(gid(7401), 'desk', door.deps, [])).say).toMatch(/^Qimati7401 is on hold/)
    expect(door.w.calls).toEqual(['fulfil fo7402', 'fulfil fo7403'])
  })
  it('an edit page of the new carrier prints the same words, never "Goes in 7401\'s parcel."', async () => {
    const { w } = await parcel()
    swap(w, 7401, onHold); await tick(w, 7401)
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'added', by: 'order-watch' })
    w.advance(60_000); await print(w)
    expect(words(w, 7402)).toBe('Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401 (take it out of this parcel).')
  })
  it('its carrier cancelled: the club page goes with the settle, and the new carrier\'s paper names who is left', async () => {
    const { w } = await parcel()
    const cancelled = fresh(w, 7401, { cancelledAt: w.state.now.toISOString() })
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401)
    expect(await tick(w, 7401, cancelled)).toEqual(['drop', 'club 7402', 'settle'])
    w.advance(60_000); await print(w)
    expect([words(w, 7402), words(w, 7403), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403.', 'Goes in 7402\'s parcel.', [['Qimati7402', ['Qimati7403'], []]]])
  })
  it('its carrier no longer fully paid: the same, with the balance named', async () => {
    const { w } = await parcel()
    swap(w, 7401, unpaid)
    expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    w.advance(60_000); await print(w)
    expect([words(w, 7402), mark(w, 7401), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Stays out until it is fully paid: 7401 (take it out of this parcel).',
      [{ order: 7402, number: null }, true], [['Qimati7402', ['Qimati7403'], ['Qimati7401']]]])
  })
  it('released after 7402\'s club slip printed: point 24, it goes in the parcel of the slip that recorded it held', async () => {
    const { w } = await parcel()
    swap(w, 7401, onHold); await tick(w, 7401); w.advance(60_000); await print(w)
    swap(w, 7401, lifted)
    expect(await tick(w, 7401)).toEqual(['released 7401'])
    w.advance(60_000); await print(w)
    expect([words(w, 7401), mark(w, 7401), words(w, 7402), hand(w)]).toEqual(['Goes in 7402\'s parcel. Also in it: 7403.', [null, false], 'Carries the parcel. Also in this parcel: 7401, 7403.',
      [['Qimati7402', ['Qimati7401', 'Qimati7403'], []]]])
  })
  it('released before 7402\'s club slip printed: 7401 carries by its own slip, and the club slip names it', async () => {
    const { w } = await parcel()
    swap(w, 7401, onHold); await tick(w, 7401)
    swap(w, 7401, lifted)
    expect(await tick(w, 7401)).toEqual(['released 7401'])
    w.advance(60_000)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7401, 'released'], [7402, 'club']])
    expect([words(w, 7401), words(w, 7402), words(w, 7403), mark(w, 7401), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7402, 7403.', 'Goes in 7401\'s parcel. Also in it: 7403.',
      'Goes in 7401\'s parcel. Also in it: 7402.', [null, false], [['Qimati7401', ['Qimati7402', 'Qimati7403'], []]]])
  })
  it('released again after the parcel left: it goes alone', async () => {
    const { w } = await parcel()
    swap(w, 7401, onHold); await tick(w, 7401); w.advance(60_000); await print(w)
    w.state.open = w.state.open.filter(o => num(o.name) === 7401) // 7402 and 7403 left with the number typed
    swap(w, 7401, lifted); await tick(w, 7401); w.advance(60_000); await print(w)
    expect([words(w, 7401), mark(w, 7401), hand(w)]).toEqual([undefined, [null, false], [['Qimati7401', [], []]]])
  })
  it('the new carrier\'s own slip is older than part of the parcel: it still carries all of it (review-c\'s seed 470)', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), mk(7402)], decide: decideParcel })
    await print(w) // 7401 carries 7402; 7402's slip names 7401 only
    swap(w, 7401, onHold); w.advance(60_000); swap(w, 7401, lifted); Object.assign(w.row(7401), { held_at: w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'order-watch' })
    w.state.open.push(mk(7403)); w.advance(60_000); await print(w)
    expect(words(w, 7401)).toBe('Carries the parcel. Also in this parcel: 7402, 7403.')
    swap(w, 7401, onHold)
    expect(hand(w)).toEqual([['Qimati7402', ['Qimati7403'], ['Qimati7401']]])
    expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    w.advance(60_000); await print(w)
    expect(words(w, 7402)).toBe('Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401 (take it out of this parcel).')
  })
  it('an order that was a parcel of its own and joins the new carrier\'s parcel by its club slip: its stored words follow (review-c\'s seed 72)', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), onHold(mk(7402)), mk(7403)], decide: decideParcel })
    await print(w) // 7401 carries 7403, 7402 held out of it
    w.state.open.push(mk(7404)); w.advance(60_000); await print(w)
    expect(words(w, 7404)).toBe('Carries the parcel. Stays out until staff lift its hold: 7402.') // 7401's slip never named it
    swap(w, 7402, lifted); Object.assign(w.row(7402), { held_at: w.row(7402).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'released', by: 'order-watch' })
    w.advance(60_000); await print(w)
    swap(w, 7401, onHold); expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    w.advance(60_000); await print(w)
    expect([words(w, 7402), words(w, 7404), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403, 7404. Stays out until staff lift its hold: 7401 (take it out of this parcel).',
      'Goes in 7402\'s parcel. Also in it: 7403. Stays out until staff lift its hold: 7401 (take it out of 7402\'s parcel).', [['Qimati7402', ['Qimati7403', 'Qimati7404'], ['Qimati7401']]]])
  })
  it('the watcher reads holds when it picks the order for the page: a held slip that recorded the carrier as held takes nothing (review-c\'s seed 635)', () => {
    const strip = (withOrders: [number, string][]) => ({ detail: '', flags: [], how: [], heldWith: [], carrier: 'Tirupati' as const, with: withOrders.map(([number, status]) => ({ number, status })) })
    const flow = (n: number, held = false): FlowOrder => { const o = person(couriers[0])(n); return { ...(held ? onHold(o) : o), cancelledAt: null, closed: false, fulfillments: [] } }
    const row = { id: 'r7401', order_id: gid(7401), order_name: 'Qimati7401', order_number: 7401, mark: 'CLUB', strip: strip([[7402, 'HOLD'], [7403, 'Unfulfilled']]), printed_at: T0.toISOString(), held_at: null, address_key: null, lines: null,
      travellers: [{ order_id: gid(7402), order_number: 7402, held_at: null, mark: 'CLUB', strip: strip([[7401, 'HOLD']]), order: flow(7402, true) },
        { order_id: gid(7403), order_number: 7403, held_at: null, mark: 'CLUB', strip: strip([[7401, 'Unfulfilled'], [7402, 'HOLD']]), order: flow(7403) }] } as WatchRow
    expect(react(row, flow(7401, true), T0, { compareFrom: T0.toISOString(), officeClosed: false })).toEqual([{ do: 'queue', kind: 'club', order: { id: gid(7403), number: 7403 } }, { do: 'held', at: T0.toISOString() }])
  })
  it('a rider no longer fully paid stays in the box its carrier\'s new slip leaves it out of: named to take out, with the mark', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), mk(7402)], decide: decideParcel })
    await print(w) // 7401 carries 7402
    swap(w, 7402, unpaid); swap(w, 7401, onHold); w.advance(60_000); swap(w, 7401, lifted); Object.assign(w.row(7401), { held_at: w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'order-watch' })
    w.advance(60_000); await print(w)
    expect([words(w, 7401), mark(w, 7402)]).toEqual(['Carries the parcel. Stays out until it is fully paid: 7402 (take it out of this parcel).', [{ order: 7401, number: null }, true]])
  })
  it('point 24 stays with the slip that carried as printed: one that carries only because the carrier is held never takes it (review-c\'s seed 72)', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), onHold(mk(7402)), mk(7403)], decide: decideParcel })
    await print(w) // 7401 carries 7403, 7402 held out of it; 7403's slip names 7402 as held
    swap(w, 7402, lifted); Object.assign(w.row(7402), { held_at: w.row(7402).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'released', by: 'order-watch' })
    w.advance(60_000); await print(w)
    expect(words(w, 7402)).toBe('Goes in 7401\'s parcel. Also in it: 7403.')
    swap(w, 7401, onHold)
    expect(hand(w)).toEqual([['Qimati7402', ['Qimati7403'], ['Qimati7401']]])
  })
  it('every order of the parcel may not travel: no row, no page', async () => {
    const { w } = await parcel()
    for (const n of [7401, 7402, 7403]) swap(w, n, onHold)
    expect([await tick(w, 7401), hand(w)]).toEqual([['held'], []])
  })
})

describe('H4 (lead): the watcher sends the club page once', () => {
  const t = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
  /** The watcher's store in memory over a parcel 7401 printed by hand with 7402 and 7403; a page is unique per order and kind. */
  async function store() {
    const { w } = await parcel()
    const shop = new Map([7401, 7402, 7403].map(n => [gid(n), { order: fresh(w, n), at: t(-60).toISOString() }]))
    const settled = new Set<string>(), queued: string[] = []
    const rowsOf = (ids: readonly string[]) => ids.flatMap(id => (w.state.rows.has(id) && !settled.has(id) ? [watchRow(w, num(w.state.rows.get(id)!.order_name))] : []))
    const deps = {
      claim: async () => true, free: async () => undefined, oldHoldRows: async () => [], lastPrintAt: async () => null, sweepRows: async () => [],
      updatedSince: async (since: string) => [...shop.values()].filter(s => s.at >= since).map(s => s.order.id),
      readOrders: async (ids: readonly string[]) => ids.flatMap(id => (shop.has(id) ? [shop.get(id)!.order] : [])),
      rowsOf: async (ids: readonly string[]) => rowsOf(ids),
      saveRow: async (id: string, patch: { held_at?: string; settled_at?: string }) => { if (patch.held_at) Object.assign(w.state.rows.get(id)!, { held_at: patch.held_at }); if (patch.settled_at) settled.add(id) },
      record: async () => undefined, stamp: async () => null, setStamp: async () => undefined,
      queuePage: async (input: { orderNumber: number; kind: string }) => { const key = `${input.kind} ${input.orderNumber}`; if (queued.includes(key)) return 'already' as const; queued.push(key); return 'queued' as const },
      dropPages: async () => 0, requestCancel: async () => 'unknown' as const, raiseAlert: async () => 'raised' as const,
    } as unknown as WatchDeps
    const change = (n: number, at: Date, edit: (o: FlowOrder) => FlowOrder) => { const s = shop.get(gid(n))!; s.order = edit(s.order); s.at = at.toISOString() }
    return { w, deps, queued, settled, change }
  }
  it('a hold: queued in the pass that marks it held, never again', async () => {
    const s = await store()
    s.change(7401, t(1), o => onHold(o) as FlowOrder)
    await watch(t(3), s.deps)
    expect(s.queued).toEqual(['club 7402'])
    s.queued.length = 0 // B printed it: a page of the same kind may be queued anew
    s.change(7401, t(4), o => o)
    await watch(t(6), s.deps)
    expect(s.queued).toEqual([])
  })
  it('a cancel: queued with the settle, so no later pass reads the row', async () => {
    const s = await store()
    s.change(7401, t(1), o => ({ ...o, cancelledAt: t(1).toISOString() }))
    await watch(t(3), s.deps)
    expect([s.queued, s.settled.has(gid(7401))]).toEqual([['club 7402'], true])
    s.queued.length = 0; s.change(7401, t(4), o => o)
    await watch(t(6), s.deps)
    expect(s.queued).toEqual([])
  })
})
