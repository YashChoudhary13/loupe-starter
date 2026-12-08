import { describe, expect, it } from 'vitest'
import { react, type Action, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { slip } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { onHold, packing, print, swap, type World } from './helpers/club-world'
import { gid, printWorld, sameAs, T0 } from './helpers/print-world'

/**
 * STATUS line 169 (twin item 7) on 5899bb7: when the carrier of a booked club changes courier, do its riders' SLIPS print again,
 * and do the papers on the desk name one carrier, the hand list's? Looks at what PRINTED (`outcome.rows`, rendered as the desk
 * gets it), never at the stored strips. Invented orders only.
 */
const bags = (kind: string, n: number) => [{ title: `Jaipur Bags 001 (${kind})`, variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
/** What the desk holds: for each order the last paper that printed for it. */
type Desk = Map<number, { request: number; kind: string; courier: string; header: string; words: string }>
async function request(w: World, desk: Desk, at: { n: number }) {
  at.n++
  const out = await print(w)
  for (const row of out.rows) {
    const html = slip(row, out.orders.find(o => o.id === row.order_id))
    desk.set(row.order_number, { request: at.n, kind: row.page?.kind ?? 'slip', courier: text(/<div class=c>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''), header: text(/<div class=track>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''), words: text(/<div class=say>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '') })
  }
  return out.rows.map(r => `${r.order_number} ${r.page?.kind}`)
}
const hand = (w: World) => handRows(w.state.open, [...w.state.rows.values()] as unknown as SlipPrintRow[], [...w.state.pages.values()], w.state.now)
/** Every order in the hand list's row of a parcel, with the carrier the hand list names. */
const carrierByHand = (w: World) => new Map(hand(w).flatMap(r => [r.orderName, ...r.travelsWith, ...r.waiting].map((n): [number, number] => [num(n), num(r.orderName)])))
const carrierOnPaper = (n: number, words: string) => Number(/^(?:Goes|Waits) in (\d+)'s parcel/.exec(words)?.[1] ?? n)
/** The faults of the papers on the desk: a cancelled number in type, and a carrier that is not the hand list's. */
function faults(w: World, desk: Desk): string[] {
  const dead = new Set(w.state.cancels.map(c => c.number)), by = carrierByHand(w)
  return [...desk].sort((a, b) => a[0] - b[0]).flatMap(([n, p]) => {
    if (!w.state.open.some(o => num(o.name) === n)) return []
    const number = /\b(X\d+)\b/.exec(p.header)?.[1], on = carrierOnPaper(n, p.words), want = by.get(n)
    return [...(number && dead.has(number) ? [`${n}'s paper (request ${p.request}, ${p.kind}) prints the cancelled ${number}`] : []),
      ...(want !== undefined && want !== on ? [`${n}'s paper (request ${p.request}, ${p.kind}) says carrier ${on}, the hand list says ${want}`] : [])]
  })
}
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [] })
const find = (w: World, m: number) => w.state.open.find(o => num(o.name) === m)!
const watched = (w: World, n: number): Action[] => {
  const riders = [...w.state.rows.values()].filter(r => r.strip.ridesOn?.order === n).map(r => ({ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at, order: flow(find(w, r.order_number)) }))
  return react({ ...structuredClone(w.row(n)), riders } as unknown as WatchRow, flow(find(w, n)), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
}
const apply = async (w: World, n: number, actions: readonly Action[]) => {
  for (const a of actions) {
    if (a.do === 'cancel') await w.store.requestCancel({ orderId: gid(n), orderNumber: n, courier: a.courier, number: a.number, reason: a.reason, by: 'order-watch' })
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, ...(a.detail ? { detail: a.detail } : {}), by: 'order-watch' })
    if (a.do === 'held') w.row(n).held_at = a.at
  }
}

describe('STATUS line 169 on paper: a courier change of a booked club', () => {
  it('C1 R1.11 at print: 7401 (X) with the rider 7402, then 7403 of two totes', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }
    await request(w, desk, at)
    w.state.open.push(sameAs(7401, 7403, { lines: bags('Tote Bag', 2) })); w.advance(60_000)
    await request(w, desk, at).catch(() => ['nothing printed']); w.advance(60_000)
    await request(w, desk, at)
    expect(faults(w, desk)).toEqual([])
  })
  it('C2 R1.11 by the watcher: 7402 edited to two totes, 7403 another rider', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402), sameAs(7401, 7403)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }
    await request(w, desk, at)
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] })); w.advance(60_000)
    await apply(w, 7402, watched(w, 7402)); await apply(w, 7401, watched(w, 7401))
    await request(w, desk, at)
    expect(faults(w, desk)).toEqual([])
  })
  it('C3 R1.11 with an OLDER rider: 7401 released onto 7402\'s X number (R4.5), then 7403 of two totes: who carries on paper?', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401)), sameAs(7401, 7402)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }
    await request(w, desk, at)
    swap(w, 7401, o => ({ ...packing(o) })); w.advance(60_000); await apply(w, 7401, watched(w, 7401))
    await request(w, desk, at).catch(() => ['nothing printed'])
    w.state.open.push(sameAs(7401, 7403, { lines: bags('Tote Bag', 2) })); w.advance(60_000)
    await request(w, desk, at).catch(() => ['nothing printed']); w.advance(60_000)
    await request(w, desk, at)
    expect(faults(w, desk)).toEqual([])
  })
  it('C4 the twin\'s item 7, a plain change to India Post: 7341 carries, the older 7331 and 7332 ride', async () => {
    const w = printWorld({ open: [onHold(sameAs(7331, 7331)), onHold(sameAs(7331, 7332)), sameAs(7331, 7341)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }
    await request(w, desk, at)
    for (const n of [7331, 7332]) { swap(w, n, o => packing(o)); await apply(w, n, watched(w, n)) }
    w.advance(60_000); await request(w, desk, at)
    await w.store.queuePage({ orderId: gid(7341), orderNumber: 7341, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' }); w.advance(60_000)
    await request(w, desk, at)
    expect(faults(w, desk)).toEqual([])
  })
  it('C5 a plain change to India Post with a newer rider: 7401 carries, 7402 rides', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }
    await request(w, desk, at)
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' }); w.advance(60_000)
    await request(w, desk, at)
    expect(faults(w, desk)).toEqual([])
  })
})
