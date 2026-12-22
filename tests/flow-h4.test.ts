import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilByHand, type ByHandDeps } from '@/lib/dispatch/by-hand'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { react, type Action, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { cancelledUnsent, carrierNumbers, HAND_WAITS, handRows, WAITING_STATES } from '@/lib/flow/summary'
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
/** The hand list as Dispatch loads it: the open orders' slips, and the slips of cancelled orders they name whose parcel has
 * not left, of those that can be a carrier (GAP3, ASK 1, ASK 2). */
const hand = (w: World) => {
  const open = rows(w).filter(r => w.state.open.some(o => o.id === r.order_id)), named = carrierNumbers(open, new Set(open.map(r => r.order_number)))
  const gone = rows(w).filter(r => named.includes(r.order_number) && w.state.other.some(o => o.id === r.order_id && cancelledUnsent(o)))
  return handRows(w.state.open, [...open, ...gone] as never, [...w.state.pages.values()] as never, w.state.now).map(h => [h.orderName, [...h.travelsWith, ...h.waiting], h.held])
}
const world = (c: Courier, open: SlipOrder[]) => printWorld({ open, decide: decideParcel, carriers: c.carriers })
/** 7401 carries 7402 and 7403, printed together. */
async function parcel(c: Courier = couriers[0]) {
  const mk = person(c), w = world(c, [mk(7401), mk(7402), mk(7403)])
  await print(w)
  expect(words(w, 7401)).toBe('Carries the parcel. Also in this parcel: 7402, 7403.')
  return { w, mk }
}
const fresh = (w: World, n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...w.state.open.find(o => num(o.name) === n)!, cancelledAt: null, closed: false, fulfillments: [], ...changes })
/** The row as the watcher's store reads it: a slip by hand with the rows its `with` names and the rows theirs name (H4,
 * H4b), each with its order as Shopify has it (`gone`: cancelled, so no longer open). */
function watchRow(w: World, n: number, gone: Record<number, FlowOrder> = {}): WatchRow {
  const withOf = (m: number) => (w.state.rows.get(gid(m))?.strip.with ?? []).map(item => item.number)
  const travellers = [...new Set([...withOf(n), ...withOf(n).flatMap(withOf)])].filter(m => m !== n).flatMap((m): Traveller[] => {
    const r = w.state.rows.get(gid(m)), open = w.state.open.some(o => num(o.name) === m)
    return r ? [{ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at ?? null, mark: r.mark, strip: r.strip, order: open ? fresh(w, m) : gone[m] ?? null }] : []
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
function byHand(print: World, held: number[], cancelled: number[] = [], changes: Record<number, Partial<DispatchOrderDetail>> = {}) {
  const w = scanWorld([7401, 7402, 7403].map(n => shopOrder(n, held.includes(n) ? 'ON_HOLD' : 'IN_PROGRESS', { ...(cancelled.includes(n) ? { cancelledAt: T0.toISOString() } : {}), ...changes[n] })), rows(print))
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
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401); w.state.other.push(cancelled) // Shopify still returns it
    expect(await tick(w, 7401, cancelled)).toEqual(['drop', 'club 7402', 'settle'])
    w.advance(60_000); await print(w)
    expect([words(w, 7402), words(w, 7403), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Cancelled: 7401 (take it out of this parcel).', 'Goes in 7402\'s parcel.', [['Qimati7402', ['Qimati7403'], []]]]) // H4c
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
  it('boxes never merge: an order printed as a parcel of its own stays one when the new carrier\'s club slip prints (review-c\'s seed 72)', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), onHold(mk(7402)), mk(7403)], decide: decideParcel })
    await print(w) // 7401 carries 7403, 7402 held out of it
    w.state.open.push(mk(7404)); w.advance(60_000); await print(w)
    expect(words(w, 7404)).toBe('Carries the parcel. Stays out until staff lift its hold: 7402. Same customer as 7401 and 7403. If those parcels are still here, send all in one parcel.') // 7401's slip never named it: its own box
    swap(w, 7402, lifted); Object.assign(w.row(7402), { held_at: w.row(7402).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7402), orderNumber: 7402, kind: 'released', by: 'order-watch' })
    w.advance(60_000); await print(w)
    swap(w, 7401, onHold); expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    w.advance(60_000); await print(w)
    expect([words(w, 7402), words(w, 7404), hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7401 (take it out of this parcel). Same customer as 7404. If that parcel is still here, send both in one parcel.',
      'Carries the parcel. Stays out until staff lift its hold: 7402. Same customer as 7401 and 7403. If those parcels are still here, send all in one parcel.', [['Qimati7402', ['Qimati7403'], ['Qimati7401']], ['Qimati7404', [], []]]])
  })
  it('boxes never merge: a released carrier\'s page does not pull in boxes printed apart (review-c\'s seed 263)', async () => {
    const mk = person(couriers[0]), w = printWorld({ open: [mk(7401), mk(7402)], decide: decideParcel })
    await print(w) // box A: 7401 carries 7402
    w.state.open.push(mk(7403)); w.advance(60_000); await print(w) // 7403 alone: its own box
    w.state.open.push(mk(7404)); swap(w, 7401, onHold); swap(w, 7402, onHold); w.advance(60_000); await print(w)
    expect(words(w, 7404)).toBe('Carries the parcel. Stay out until staff lift their holds: 7401, 7402. Same customer as 7403. If that parcel is still here, send both in one parcel.') // its own box
    const before = [words(w, 7403), words(w, 7404)]
    w.state.open.push(onHold(mk(7405))); swap(w, 7401, lifted); Object.assign(w.row(7401), { held_at: w.row(7401).held_at ?? w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'order-watch' })
    w.advance(60_000); await print(w)
    expect([words(w, 7401), words(w, 7405), [words(w, 7403), words(w, 7404)], hand(w)]).toEqual(['Carries the parcel. Stay out until staff lift their holds: 7402 (take it out of this parcel), 7405. Same customer as 7403 and 7404. If those parcels are still here, send all in one parcel.',
      'On hold in Shopify. Stays out of 7401\'s parcel until staff lift its hold.', before, [['Qimati7401', [], ['Qimati7402', 'Qimati7405']], ['Qimati7403', [], []], ['Qimati7404', [], []]]]) // 7405, named held on 7401's slip, under its held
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
    const settled = new Set<string>(), queued: string[] = [], fail = { queue: 0 }
    const rowsOf = (ids: readonly string[]) => ids.flatMap(id => (w.state.rows.has(id) && !settled.has(id) ? [watchRow(w, num(w.state.rows.get(id)!.order_name))] : []))
    const deps = {
      claim: async () => true, free: async () => undefined, oldHoldRows: async () => [], lastPrintAt: async () => null, sweepRows: async () => [],
      updatedSince: async (since: string) => [...shop.values()].filter(s => s.at >= since).map(s => s.order.id),
      readOrders: async (ids: readonly string[]) => ids.flatMap(id => (shop.has(id) ? [shop.get(id)!.order] : [])),
      rowsOf: async (ids: readonly string[]) => rowsOf(ids),
      saveRow: async (id: string, patch: { held_at?: string; settled_at?: string }) => { if (patch.held_at) Object.assign(w.state.rows.get(id)!, { held_at: patch.held_at }); if (patch.settled_at) settled.add(id) },
      record: async () => undefined, stamp: async () => null, setStamp: async () => undefined,
      queuePage: async (input: { orderNumber: number; kind: string }) => {
        if (fail.queue && fail.queue--) throw new Error('database down')
        const key = `${input.kind} ${input.orderNumber}`; if (queued.includes(key)) return 'already' as const; queued.push(key); return 'queued' as const
      },
      dropPages: async () => 0, requestCancel: async () => 'unknown' as const, raiseAlert: async () => 'raised' as const,
      addedPages: async () => ({ waiting: [], printed: [] }), editedRows: async () => [], markEdited: async () => undefined, // no edits here (ED)
    } as unknown as WatchDeps
    const change = (n: number, at: Date, edit: (o: FlowOrder) => FlowOrder) => { const s = shop.get(gid(n))!; s.order = edit(s.order); s.at = at.toISOString() }
    return { w, deps, queued, settled, change, fail }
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
  it('H4b: the first queue write fails: the held mark waits with it, and the next pass queues the page once', async () => {
    const s = await store()
    s.fail.queue = 1; s.change(7401, t(1), o => onHold(o) as FlowOrder)
    await watch(t(3), s.deps)
    expect([s.queued, !!s.w.row(7401).held_at]).toEqual([[], false])
    await watch(t(6), s.deps); await watch(t(9), s.deps)
    expect([s.queued, !!s.w.row(7401).held_at]).toEqual([['club 7402'], true])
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

describe('H4b (lead): whoever of a parcel by hand newly may not travel, the order F now names as carrier gets the page', () => {
  /** After every print: one slip of the parcel says it carries, every other names it, and the hand list reads the same. */
  const one = (w: World) => {
    const open = w.state.open.filter(o => !onHoldNow(o)).map(o => num(o.name)), says = open.map(n => [n, words(w, n) ?? ''] as const)
    const carriers = says.filter(([, t]) => t.startsWith('Carries the parcel')).map(([n]) => n), named = says.flatMap(([, t]) => /^Goes in (\d+)'s parcel/.exec(t)?.[1] ?? []).map(Number)
    return [carriers, [...new Set(named)], hand(w).map(h => h[0])]
  }
  const onHoldNow = (o: SlipOrder) => o.fulfillmentStatus === 'ON_HOLD' || o.financialStatus !== 'PAID'
  /** 7401 carries 7402 and 7403 (and `more`); 7401 is held and the watcher queues 7402's club page; before it prints, `then`. */
  const gap = async (c: Courier, more: number[] = []) => {
    const mk = person(c), w = world(c, [7401, 7402, 7403, ...more].map(mk))
    await print(w)
    swap(w, 7401, onHold); expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    return { w, mk }
  }
  for (const c of couriers) it(`7402 held before its club page prints: 7403's page comes at the watcher's pass and prints the parcel (${c.name})`, async () => {
    const { w } = await gap(c)
    swap(w, 7402, onHold); expect(await tick(w, 7402)).toEqual(['club 7403', 'held'])
    expect(hand(w)).toEqual([['Qimati7403', [], ['Qimati7401', 'Qimati7402']]])
    if (c.name === 'D tracking') { // By hand in the gap sends 7403 and leaves the two held
      const door = byHand(w, [7401, 7402])
      expect((await fulfilByHand(gid(7403), 'desk', door.deps, [])).lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati7403', 'fulfilled'], ['Qimati7401', 'left'], ['Qimati7402', 'left']])
    }
    w.advance(60_000); const out = await print(w)
    expect([out.rows.map(row => [row.order_number, row.page?.kind]), out.dropped.map(d => d.name)]).toEqual([[[7403, 'club']], ['Qimati7402']])
    expect([words(w, 7403), mark(w, 7401), mark(w, 7402), hand(w)]).toEqual(['Carries the parcel. Stay out until staff lift their holds: 7401 (take it out of this parcel), 7402 (take it out of this parcel).',
      [{ order: 7403, number: null }, true], [{ order: 7403, number: null }, true], [['Qimati7403', [], ['Qimati7401', 'Qimati7402']]]])
  })
  it('7402 cancelled before its club page prints: 7403 gets the page and carries what is left', async () => {
    const { w } = await gap(couriers[0])
    const cancelled = fresh(w, 7402, { cancelledAt: w.state.now.toISOString() })
    w.state.open = w.state.open.filter(o => num(o.name) !== 7402); w.state.other.push(cancelled)
    expect(await tick(w, 7402, cancelled)).toEqual(['drop', 'club 7403', 'settle'])
    w.advance(60_000); await print(w)
    expect([words(w, 7403), hand(w)]).toEqual(['Carries the parcel. Stays out until staff lift its hold: 7401 (take it out of this parcel). Cancelled: 7402 (take it out of this parcel).', [['Qimati7403', [], ['Qimati7401']]]]) // H4c: both, each with its words
  })
  it('By hand in that gap: on 7403 it sends 7403 alone and says to take the held one and the cancelled one out (D tracking)', async () => {
    const { w } = await gap(couriers[2])
    const cancelled = fresh(w, 7402, { cancelledAt: w.state.now.toISOString() })
    w.state.open = w.state.open.filter(o => num(o.name) !== 7402); w.state.other.push(cancelled)
    expect([await tick(w, 7402, cancelled), hand(w)]).toEqual([['drop', 'club 7403', 'settle'], [['Qimati7403', [], ['Qimati7401']]]])
    const lines = (await fulfilByHand(gid(7403), 'desk', byHand(w, [7401], [7402]).deps, [])).lines.map(line => [line.orderName, line.outcome, line.say])
    expect(lines).toEqual([['Qimati7403', 'fulfilled', 'Qimati7403 is fulfilled by hand. Shopify tells the customer.'],
      ['Qimati7401', 'left', 'Qimati7401 is on hold (on hold in Shopify). Take its items out; it stays until staff lift its hold in Shopify.'],
      ['Qimati7402', 'left', 'Qimati7402 is cancelled. Take its items out of the parcel.']])
  })
  it('7402 no longer fully paid before its club page prints: 7403 gets the page, and the balance is named', async () => {
    const { w } = await gap(couriers[0])
    swap(w, 7402, unpaid); expect(await tick(w, 7402)).toEqual(['club 7403', 'held'])
    w.advance(60_000); await print(w)
    expect([words(w, 7403), mark(w, 7402)]).toEqual(['Carries the parcel. Stays out until staff lift its hold: 7401 (take it out of this parcel). Stays out until it is fully paid: 7402 (take it out of this parcel).',
      [{ order: 7403, number: null }, true]])
  })
  it('7402\'s slip does not name 7403 (printed before it): 7403 still gets the page', async () => {
    const mk = person(couriers[0]), w = world(couriers[0], [mk(7401), mk(7402)])
    await print(w) // 7401 carries 7402; 7402's slip names 7401 only
    swap(w, 7401, onHold); w.advance(60_000); swap(w, 7401, lifted); Object.assign(w.row(7401), { held_at: w.state.now.toISOString() })
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'order-watch' })
    w.state.open.push(mk(7403)); w.advance(60_000); await print(w)
    expect(words(w, 7401)).toBe('Carries the parcel. Also in this parcel: 7402, 7403.')
    swap(w, 7401, onHold); expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    swap(w, 7402, onHold); expect(await tick(w, 7402)).toEqual(['club 7403', 'held'])
  })
  it('a third hold, on 7403 too: no row, no page, nothing sent', async () => {
    const { w } = await gap(couriers[2])
    swap(w, 7402, onHold); await tick(w, 7402)
    swap(w, 7403, onHold); expect([await tick(w, 7403), hand(w)]).toEqual([['held'], []])
    expect((await fulfilByHand(gid(7403), 'desk', byHand(w, [7401, 7402, 7403]).deps, [])).say).toMatch(/^Qimati7403 is on hold/)
  })
  it('a hold on a plain traveller while its carrier travels queues nothing, as before', async () => {
    const { w } = await parcel()
    swap(w, 7403, onHold); expect(await tick(w, 7403)).toEqual(['held'])
  })
  it('a hold on a plain traveller while the new carrier\'s club page waits: no second page', async () => {
    const { w } = await gap(couriers[0], [7404])
    swap(w, 7404, onHold); await tick(w, 7404)
    expect([...w.state.pages.values()].filter(p => p.state === 'queued').map(p => `${p.kind} ${p.order_number}`)).toEqual(['club 7402'])
  })
  for (const order of [[7401, 7402], [7402, 7401]]) it(`released afterwards, ${order.join(' then ')}: one slip carries, the others name it, as the hand list reads`, async () => {
    const { w, mk } = await gap(couriers[0])
    swap(w, 7402, onHold); await tick(w, 7402); w.advance(60_000); await print(w) // 7403 carries; 7401 and 7402 held
    for (const n of order) {
      swap(w, n, () => lifted(mk(n))); expect(await tick(w, n)).toEqual([`released ${n}`])
      w.advance(60_000); await print(w)
      const [carriers, named, rows] = one(w)
      expect([carriers.length, named.length <= 1 && (!named.length || named[0] === carriers[0]), rows]).toEqual([1, true, [`Qimati${carriers[0]}`]])
    }
  })
})

describe('GAP3 (lead): a cancelled carrier counts like one that may not travel, at once, at every reader', () => {
  /** 7401 carries 7402 and 7403; 7401 is cancelled (no longer open; Shopify still returns it). No club page has printed. */
  const cancel = async (c: Courier = couriers[0]) => {
    const { w } = await parcel(c)
    const gone = { ...w.state.open.find(o => num(o.name) === 7401)!, cancelledAt: w.state.now.toISOString() }
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401); w.state.other.push(gone)
    return w
  }
  it('the hand list: one row, 7402 carrying 7403, before any page prints', async () => {
    expect(hand(await cancel())).toEqual([['Qimati7402', ['Qimati7403'], []]])
  })
  it('By hand on 7402 sends 7402 and 7403 and says to take the cancelled one\'s items out', async () => {
    const w = await cancel(couriers[2])
    const lines = (await fulfilByHand(gid(7402), 'desk', byHand(w, [], [7401]).deps, ['Qimati7403'])).lines.map(line => [line.orderName, line.outcome, line.say])
    expect(lines).toEqual([['Qimati7402', 'fulfilled', 'Qimati7402 is fulfilled by hand. Shopify tells the customer.'], ['Qimati7401', 'left', 'Qimati7401 is cancelled. Take its items out of the parcel.'],
      ['Qimati7403', 'fulfilled', 'Qimati7403 is fulfilled by hand. Shopify tells the customer.']])
  })
  it('a page of the parcel printing in the gap names 7402 as its carrier', async () => {
    const w = await cancel()
    swap(w, 7403, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await w.store.queuePage({ orderId: gid(7403), orderNumber: 7403, kind: 'added', by: 'order-watch' })
    w.advance(60_000); await print(w)
    expect(words(w, 7403)).toBe('Goes in 7402\'s parcel.')
  })
  it('ASK 1: a carrier fulfilled and then refunded hands nothing over: two rows, no page, the same paper as a carrier only fulfilled', async () => {
    const left = async (refunded: boolean) => {
      const { w } = await parcel()
      const sent = { ...w.state.open.find(o => num(o.name) === 7401)!, fulfillmentStatus: 'FULFILLED', ...(refunded ? { financialStatus: 'REFUNDED' } : {}) }
      const now: FlowOrder = { ...sent, cancelledAt: null, closed: false, fulfillments: [{ id: 'f7401', status: 'SUCCESS', createdAt: w.state.now.toISOString(), tracking: [] }] }
      w.state.open = w.state.open.filter(o => num(o.name) !== 7401); w.state.other.push(sent) // its parcel left; Shopify still returns it
      const settled = await tick(w, 7401, now)
      swap(w, 7403, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
      await w.store.queuePage({ orderId: gid(7403), orderNumber: 7403, kind: 'added', by: 'order-watch' })
      w.advance(60_000); await print(w)
      const listed = hand(w)
      swap(w, 7402, onHold) // the watcher, reading 7401 as Shopify has it, picks no new carrier
      const held = react(watchRow(w, 7402, { 7401: now }), fresh(w, 7402), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false }).map(a => a.do)
      return [settled, listed, words(w, 7403), held]
    }
    const refunded = await left(true)
    expect(refunded).toEqual(await left(false))
    expect([refunded[0], refunded[1], refunded[3]]).toEqual([['settle'], [['Qimati7402', [], []], ['Qimati7403', [], []]], ['held']])
  })
  it('ASK 1: By hand does not read a cancelled carrier part of which left: 7402 goes alone, as the hand list shows it (D tracking)', async () => {
    const { w } = await parcel(couriers[2])
    const partly = { ...w.state.open.find(o => num(o.name) === 7401)!, cancelledAt: w.state.now.toISOString(), fulfillmentStatus: 'PARTIALLY_FULFILLED' }
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401); w.state.other.push(partly)
    expect(hand(w)).toEqual([['Qimati7402', [], []], ['Qimati7403', [], []]])
    const before: FlowOrder = { ...partly, closed: false, fulfillments: [{ id: 'f7401', status: 'SUCCESS', createdAt: '2026-12-06T05:00:00Z', tracking: [] }] } // part sent before its slip
    expect(await tick(w, 7401, before)).toEqual(['drop', 'settle']) // the watcher hands nothing over either
    const door = byHand(w, [], [7401], { 7401: { fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [{ id: 'f7401', status: 'SUCCESS', tracking: [] }] } })
    expect((await fulfilByHand(gid(7402), 'desk', door.deps, [])).lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati7402', 'fulfilled']])
  })
})

describe('ASK 2 (lead): a print request reads for GAP3 only what can be a cancelled carrier', () => {
  it('a slip by hand naming an older order not held when it printed and not open: read; a carrier naming a member no longer open (H4c): read; booked, recorded held or open: no read', async () => {
    const who = (base: number, place: Partial<typeof GJ> = GJ) => (n: number): SlipOrder => ({ ...order(n), phone: order(base, {}, place).phone, shippingAddress: order(base, {}, place).shippingAddress })
    const [p1, p2, p3, p4, p5] = [who(7400), who(7500, {}), who(7600), who(7700), who(7800)] // p2: Mumbai, a booked DTDC number
    const w = printWorld({ open: [p1(7401), p1(7402), p2(7501), p2(7502), onHold(p3(7601)), p3(7602), p4(7701), p4(7702), p5(7801), p5(7802)], decide: decideParcel })
    await print(w)
    const leave = (n: number, change: Partial<SlipOrder>) => { w.state.other.push({ ...w.state.open.find(o => num(o.name) === n)!, ...change }); w.state.open = w.state.open.filter(o => num(o.name) !== n) }
    leave(7401, { fulfillmentStatus: 'FULFILLED' }); leave(7501, { fulfillmentStatus: 'FULFILLED' }); leave(7601, { cancelledAt: w.state.now.toISOString() }); leave(7702, { fulfillmentStatus: 'FULFILLED' })
    for (const n of [7402, 7502, 7602, 7701, 7802]) {
      swap(w, n, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: `ER${n}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
      await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'added', by: 'order-watch' })
    }
    const reads: string[] = [], { readOrders } = w.deps, { rowsByNumbers } = w.store
    w.deps.readOrders = async ids => { reads.push(`shopify ${ids.map(id => num(id)).join(',')}`); return readOrders(ids) }
    w.store.rowsByNumbers = async numbers => { reads.push(`slips ${numbers.join(',')}`); return rowsByNumbers(numbers) }
    w.advance(60_000)
    expect((await print(w)).rows.map(row => row.order_number)).toEqual([7402, 7502, 7602, 7701, 7802])
    expect(reads.sort()).toEqual(['shopify 7401', 'shopify 7702', 'slips 7401', 'slips 7702']) // 7702 left apart from 7701, which carries it
  })
})
