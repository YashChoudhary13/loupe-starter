import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilByHand, type ByHandDeps } from '@/lib/dispatch/by-hand'
import { pushParcel, type HandPushDeps, type PushStore } from '@/lib/dispatch/push'
import type { DispatchOrderDetail, ParcelOrderRow, ParcelRow } from '@/lib/dispatch/types'
import { react, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { cancelledUnsent, goneSlips, HAND_WAITS, handRows, WAITING_STATES } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { onHold, print, rows, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

// The lead's H4 door run on a DTDC D-series parcel numbered by hand (New Delhi), so By hand applies. Each scenario keeps one
// ledger of fulfilments across every door; an order fulfilled leaves the open list, as it does in Shopify. Invented orders.
const base = order(7400, {}, { city: 'New Delhi', provinceCode: 'DL', zip: '110001' })
const mk = (n: number): SlipOrder => ({ ...order(n), phone: base.phone, shippingAddress: base.shippingAddress })
const free = (n: number) => (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const unpaid = (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PARTIALLY_PAID' })
const heldAt = (w: World, n: number) => (w.row(n) as unknown as { held_at: string | null }).held_at
type Ledger = { w: World; sent: string[]; cancelled: Set<number> }
const hand = (w: World) => handRows(w.state.open, rows(w).filter(r => w.state.open.some(o => o.id === r.order_id)), [...w.state.pages.values()], w.state.now).map(r => ({ order: r.orderName, travelsWith: r.travelsWith, waiting: r.waiting, held: r.held }))
const shopOf = (w: World): DispatchOrderDetail[] => w.state.open.map(o => shopOrder(num(o.name), o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : 'IN_PROGRESS', { phone: o.phone, financialStatus: o.financialStatus, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null } }))
const flow = (o: SlipOrder, cancelled = false) => ({ ...o, cancelledAt: cancelled ? '2026-12-07T06:00:00Z' : null, closed: false, fulfillments: [] }) as unknown as FlowOrder

/** The watcher's pass over `n` (react); its queue actions go into B's queue, held_at as it writes it. */
async function watcher(l: Ledger, n: number) {
  const { w } = l
  const travellers = (w.row(n).strip.with ?? []).flatMap((item): Traveller[] => {
    const r = w.state.rows.get(gid(item.number)), o = w.state.open.find(x => num(x.name) === item.number)
    return r ? [{ order_id: r.order_id, order_number: r.order_number, held_at: (r as unknown as { held_at: string | null }).held_at ?? null, mark: r.mark, strip: r.strip, order: o ? flow(o) : l.cancelled.has(item.number) ? flow(mk(item.number), true) : null }] : []
  })
  const self = w.state.open.find(o => num(o.name) === n) ?? mk(n)
  const actions = react({ ...(w.row(n) as unknown as WatchRow), riders: [], travellers }, flow(self, l.cancelled.has(n)), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  for (const a of actions) {
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, by: 'order-watch' })
    if (a.do === 'held') Object.assign(w.row(n), { held_at: heldAt(w, n) ?? a.at })
  }
  return actions.map(a => (a.do === 'queue' ? `queue ${a.kind} ${a.order?.number ?? n}` : a.do)).join(',')
}
const leave = (l: Ledger, calls: string[]) => { for (const c of calls) { const n = Number(c.replace('fulfil fo', '')); l.sent.push(`fo${n}`); l.w.state.open = l.w.state.open.filter(o => num(o.name) !== n) } }
async function byHand(l: Ledger, n: number, expected?: string[]) {
  const { w } = l, row = hand(w).find(r => r.order === `Qimati${n}`)
  const gone = [...l.cancelled].map(c => shopOrder(c, 'CLOSED', { cancelledAt: '2026-12-07T06:00:00Z', phone: base.phone, shippingAddress: { ...base.shippingAddress!, address2: null, provinceCode: base.shippingAddress!.provinceCode ?? null } }))
  const sw = scanWorld([...shopOf(w), ...gone], rows(w)), pending = new Set([...w.state.pages.values()].filter(p => HAND_WAITS.includes(p.kind) && WAITING_STATES.includes(p.state as never)).map(p => p.order_id))
  const deps: ByHandDeps = { ...sw.deps, waitingPages: async ids => new Set(ids.filter(id => pending.has(id))), fulfil: input => sw.deps.fulfil(input as never), store: { ...sw.deps.store, markHanded: async () => {} },
    openParcel: async (o, by) => (await sw.deps.openParcel({ number: null as never, carrier: 'By hand' as never, order: o, by })).parcelId,
    addRow: async (p, o, by, of) => (await sw.deps.addRow(p, o, by, { parcelOf: of, tracking: 'By hand' }))?.row ?? null }
  const out = await fulfilByHand(gid(n), 'desk', deps, expected ?? row?.travelsWith ?? [])
  const calls = sw.calls.filter(c => c.startsWith('fulfil')); leave(l, calls)
  return { say: out.say, lines: out.lines.map(x => `${x.orderName.replace('Qimati', '')} ${x.outcome}${x.outcome === 'left' ? `: ${x.say}` : ''}`), calls }
}
async function typed(l: Ledger, n: number) { return typedRow(l, n, hand(l.w).find(r => r.order === `Qimati${n}`)!.travelsWith) }
async function typedRow(l: Ledger, n: number, travelsWith: readonly string[]) {
  const { w } = l, members = [n, ...travelsWith.map(x => num(x))]
  const shop = new Map(shopOf(w).map(o => [o.id, o])), calls: string[] = []
  const parcel = { id: 'p1', tracking_number: `D${n}`, carrier: 'DTDC', carrier_source: 'manual', staged_by: 'desk', staged_at: w.state.now.toISOString(), pushed_by: null, pushed_at: null,
    orders: members.map((m, i): ParcelOrderRow => ({ id: `r${m}`, parcel_id: 'p1', order_id: gid(m), order_name: `Qimati${m}`, position: i, status: 'staged', fulfillment_id: null, error: null, push_started_at: null, finished_at: null })) } as ParcelRow
  const store: PushStore = { loadParcel: async () => parcel, markPushed: async () => {}, record: async () => {},
    claim: async id => { const r = parcel.orders.find(x => x.id === id)!; if (r.status === 'fulfilled' || r.status === 'pushing') return false; r.status = 'pushing'; return true },
    fail: async (id, message) => { Object.assign(parcel.orders.find(x => x.id === id)!, { status: 'failed', error: message }) },
    finish: async (id, _q, result) => { Object.assign(parcel.orders.find(x => x.id === id)!, 'fulfillmentId' in result ? { status: 'fulfilled', fulfillment_id: result.fulfillmentId } : { status: 'failed', error: result.error }) } }
  let q = 0
  const deps = { store, now: () => w.state.now, newId: () => `q${++q}`,
    marksOf: async (ids: readonly string[]) => new Map(rows(w).filter(r => ids.includes(r.order_id)).map(r => [r.order_id, { takenOut: r.strip.takenOut ?? null, edited: r.strip.edited === true, lines: (r as unknown as { lines?: never }).lines ?? null }])),
    readOrder: async (id: string) => structuredClone(shop.get(id)!),
    fulfil: async (input: { fulfillmentOrderIds: readonly string[] }) => { calls.push(`fulfil ${input.fulfillmentOrderIds.join('+')}`); for (const o of shop.values()) if (o.fulfillmentOrders.some(f => input.fulfillmentOrderIds.includes(f.id))) Object.assign(o, { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: o.fulfillmentOrders.map(f => ({ ...f, status: 'CLOSED', remaining: 0 })), fulfillments: [{ id: `f${o.name}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: `D${n}` }] }] }); return { id: `f${calls.length}` } } } as unknown as HandPushDeps
  const results = await pushParcel('p1', 'desk', deps, { carrier: 'DTDC', tracking: `D${n}`, orderIds: members.map(m => gid(m)) })
  leave(l, calls)
  return { results: results.map(r => `${r.orderName.replace('Qimati', '')} ${r.status}`), calls }
}
const release = async (l: Ledger, n: number) => { swap(l.w, n, free(n)); Object.assign(l.w.row(n), { held_at: heldAt(l.w, n) ?? l.w.state.now.toISOString() }); await l.w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'released', by: 'watcher' }) }
const state = (l: Ledger, ns: number[]) => ns.map(n => `${n}: ${l.w.state.open.some(o => num(o.name) === n) ? '' : '[gone] '}${words(l.w, n)}${l.w.row(n).strip.takenOut ? ` {mark ${l.w.row(n).strip.takenOut!.order}}` : ''}`).join(' | ')
const once = (l: Ledger) => { const counts = new Map<string, number>(); for (const s of l.sent) counts.set(s, (counts.get(s) ?? 0) + 1); return [...counts].filter(([, c]) => c > 1) }


/** The hand list as Dispatch loads it (`goneSlips`), with each row's cancelled orders. */
const handNow = async (l: Ledger) => {
  const { w } = l, open = rows(w).filter(r => w.state.open.some(o => o.id === r.order_id))
  const gone = await goneSlips(open, new Set(open.map(r => r.order_number)), async named => rows(w).filter(r => named.includes(r.order_number) && l.cancelled.has(r.order_number)))
  return handRows(w.state.open, [...open, ...gone], [...w.state.pages.values()], w.state.now).map(r => ({ order: r.orderName, travelsWith: r.travelsWith, waiting: r.waiting, held: r.held, cancelled: r.cancelled }))
}
describe('review-ed probe 5: By hand in the seed-154 gap (D-series)', () => {
  it('7404 carries 7405, 7403 held at print; 7403 lifted; 7404 cancelled: the row of 7405 and By hand on 7405', async () => {
    const w = printWorld({ open: [onHold(mk(7403)), mk(7404), mk(7405)], decide: decideParcel }); await print(w)
    const l: Ledger = { w, sent: [], cancelled: new Set<number>() }
    await release(l, 7403)
    l.cancelled.add(7404); { const o = w.state.open.find(y => num(y.name) === 7404)!; w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString() }) }
    console.log('P5 watcher on 7404 cancelled:', await watcher(l, 7404))
    const rowsNow = await handNow(l)
    console.log('P5 hand list:', JSON.stringify(rowsNow))
    const r = await byHand(l, 7405, rowsNow.find(x => x.order === 'Qimati7405')?.travelsWith ?? [])
    console.log('P5 By hand on 7405:', JSON.stringify(r))
    expect([r.say, r.lines]).toEqual(['1 order fulfilled by hand. Read each order below.', ['7405 fulfilled', '7404 left: Qimati7404 is cancelled. Take its items out of the parcel.']])
    await l.w.store.queuePage({ orderId: gid(7403), orderNumber: 7403, kind: 'released', by: 'watcher' }).catch(() => null)
    w.advance(60_000); await print(w)
    console.log('P5 after print:', state(l, [7403, 7405]), JSON.stringify(await handNow(l)))
  })
})
