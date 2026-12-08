import { describe, expect, it, vi } from 'vitest'
import { react, type Action, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { slip } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { print, swap, type World } from './helpers/club-world'
import { gid, printWorld, sameAs, T0 } from './helpers/print-world'

vi.mock('server-only', () => ({}))

/** review-core probe P1: a carrier's courier page that went red-wait in toD (R1.11) prints later through `again()`:
 * does every rider's slip print again with it (twin item 7)? Invented orders only. */
const bags = (kind: string, n: number) => [{ title: `Jaipur Bags 001 (${kind})`, variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
type Desk = Map<number, { request: number; kind: string; header: string; words: string }>
async function request(w: World, desk: Desk, at: { n: number }) {
  at.n++
  const out = await print(w)
  for (const row of out.rows) {
    const html = slip(row, out.orders.find(o => o.id === row.order_id))
    desk.set(row.order_number, { request: at.n, kind: row.page?.kind ?? 'slip', header: text(/<div class=track>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''), words: text(/<div class=say>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '') })
  }
  return out.rows.map(r => `${r.order_number} ${r.page?.kind}${r.page?.detail.follows ? `>${r.page.detail.follows}` : ''}`)
}
const hand = (w: World) => handRows(w.state.open, [...w.state.rows.values()] as unknown as SlipPrintRow[], [...w.state.pages.values()], w.state.now)
const carrierOnPaper = (n: number, words: string) => Number(/^(?:Goes|Waits) in (\d+)'s parcel/.exec(words)?.[1] ?? n)
function faults(w: World, desk: Desk): string[] {
  const dead = new Set(w.state.cancels.map(c => c.number)), by = new Map(hand(w).flatMap(r => [r.orderName, ...r.travelsWith, ...r.waiting].map((n): [number, number] => [num(n), num(r.orderName)])))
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

describe('review-core P1: a courier page worked by again() (red-wait in toD)', () => {
  it('two X parcels of one customer; a rider of the first passes 3 points: every slip of the first parcel prints again', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }), desk: Desk = new Map(), at = { n: 0 }, log: string[] = []
    log.push(...await request(w, desk, at)) // 7401 X1, 7402 rides
    w.advance(4 * 86_400_000); w.state.open.push(sameAs(7401, 7403))
    log.push(...await request(w, desk, at)) // asks about 7401
    const q = [...w.state.pages.values()].find(p => p.order_number === 7403 && p.state === 'question')!
    Object.assign(q, { state: 'queued', detail: { older: 7401, answers: { 7401: 'left' } } }) // the desk's answer (wrong, or 7401 left unscanned)
    w.advance(60_000); log.push(...await request(w, desk, at)) // 7403 X2 alone
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] })); w.advance(60_000)
    await apply(w, 7402, watched(w, 7402)); await apply(w, 7401, watched(w, 7401))
    log.push('|', ...await request(w, desk, at).catch(() => ['nothing'])) // 7401's courier page waits for 7403's
    w.advance(3 * 60_000); log.push('|', ...await request(w, desk, at).catch(() => ['nothing']))
    w.advance(3 * 60_000); log.push('|', ...await request(w, desk, at).catch(() => ['nothing']))
    const strips = [...w.state.rows.values()].map(r => `${r.order_number} ${r.strip.carrier}${r.strip.dTracking ? ' D' : ''} #${r.strip.tracking?.number ?? ''} rides=${r.strip.ridesOn?.order ?? '-'} of=${r.strip.parcelOf ?? '-'} "${r.strip.words ?? ''}"`)
    const pages = [...w.state.pages.values()].filter(p => p.kind === 'courier').map(p => `${p.order_number} ${p.state} ${p.detail.follows ?? ''} ${p.red_reason ?? p.dropped_reason ?? ''}`)
    console.log(log.join(' '), '\n', strips.join('\n '), '\n', pages.join('\n '), '\n', [...desk].map(([n, p]) => `${n} r${p.request} ${p.kind} [${p.header}] ${p.words}`).join('\n '))
    console.log('HAND', JSON.stringify(hand(w).map(h => [h.orderName, h.courier, h.travelsWith, h.waiting])))
    // PAPERS: the pages of one request put no order in two parcels
    const placed = new Map<number, Set<number>>(), last = Math.max(...[...desk.values()].map(p => p.request))
    for (const [n, p] of desk) if (p.request === last) { const k = carrierOnPaper(n, p.words); placed.set(n, (placed.get(n) ?? new Set()).add(k)); for (const m of [...(/Also in (?:this parcel|it): ([^.]*)\./.exec(p.words)?.[1] ?? '').matchAll(/\b(\d{4})\b/g)].map(x => Number(x[1]))) placed.set(m, (placed.get(m) ?? new Set()).add(k)) }
    expect([...placed].filter(([, ks]) => ks.size > 1).map(([n, ks]) => `${n} in ${[...ks].join(' and ')}`)).toEqual([])
    expect(faults(w, desk)).toEqual([])
  })
})
