import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { cancelledUnsent, goneSlips, handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { onHold, print, rows, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }
const mk = (n: number): SlipOrder => ({ ...order(n), phone: order(7400, {}, GJ).phone, shippingAddress: order(7400, {}, GJ).shippingAddress })
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: o.fulfillmentStatus === 'FULFILLED' ? [{ id: `f${o.name}`, status: 'SUCCESS', createdAt: T0.toISOString(), tracking: [] }] : [] })
const hand = async (w: World) => {
  const open = rows(w).filter(r => w.state.open.some(o => o.id === r.order_id))
  const gone = await goneSlips(open, new Set(open.map(r => r.order_number)), async named => rows(w).filter(r => named.includes(r.order_number) && w.state.other.some(o => o.id === r.order_id && cancelledUnsent(o))))
  return handRows(w.state.open, [...open, ...gone] as never, [...w.state.pages.values()] as never, w.state.now).map(h => [h.orderName, h.travelsWith, h.waiting, h.held, h.cancelled])
}
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const waiting = (w: World) => [...w.state.pages.values()].filter(p => ['queued', 'red', 'working'].includes(p.state)).map(p => `${p.kind} ${p.order_number}`)
const all = (w: World) => [...w.state.pages.values()].map(p => `${p.kind} ${p.order_number} ${p.state}${p.dropped_reason ? ' (' + p.dropped_reason + ')' : ''}`)
async function tick(w: World, n: number) {
  const all = rows(w), withOf = (m: number) => (all.find(r => r.order_number === m)?.strip.with ?? []).map(i => i.number)
  const find = (m: number) => [...w.state.open, ...w.state.other].find(y => num(y.name) === m)
  const travellers = [...new Set([...withOf(n), ...withOf(n).flatMap(withOf)])].filter(m => m !== n).flatMap((m): Traveller[] => {
    const r = all.find(x => x.order_number === m), y = find(m)
    return r ? [{ order_id: r.order_id, order_number: m, held_at: (r as unknown as { held_at: string | null }).held_at ?? null, mark: r.mark, strip: r.strip, order: y ? flow(y) : null }] : []
  })
  const actions = react({ ...(w.row(n) as unknown as WatchRow), riders: [], travellers }, flow(find(n)!), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  for (const a of actions) {
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, by: 'order-watch' })
    if (a.do === 'held') Object.assign(w.row(n), { held_at: a.at })
  }
  return actions.map(a => (a.do === 'queue' ? `${a.kind} ${a.order?.number ?? n}` : a.do))
}
const cancel = async (w: World, n: number, changes: Partial<SlipOrder> = {}) => { const o = w.state.open.find(y => num(y.name) === n)!; w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString(), ...changes }); return tick(w, n) }
const later = async (w: World) => { w.advance(60_000); return print(w) }

describe('review-ed probe 1: passHandClub on a club page dropped as a duplicate first page', () => {
  it('the heir lifted (released waits) and the carrier cancelled: the heir prints its released page; is the club page passed on?', async () => {
    const w = printWorld({ open: [onHold(mk(7403)), mk(7404), mk(7405)], decide: decideParcel }); await print(w)
    swap(w, 7403, lifted); expect(await tick(w, 7403)).toEqual(['released 7403'])
    expect(await cancel(w, 7404)).toEqual(['drop', 'club 7403', 'settle'])
    const out = await later(w)
    console.log('P1 after print 1', JSON.stringify({ pages: all(w), dropped: out.dropped, w03: words(w, 7403), w05: words(w, 7405), p03: w.row(7403).strip.parcelOf, p05: w.row(7405).strip.parcelOf, hand: await hand(w) }, null, 1))
    expect(all(w).filter(p => p.startsWith('club 7405'))).toEqual([]) // no page for 7405: its parcel did not change
  })
})
