import { describe, expect, it } from 'vitest'
import { react, type Action, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { WAITING_STATES } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { print, swap, type World } from './helpers/club-world'
import { gid, printWorld, sameAs, T0 } from './helpers/print-world'

/**
 * R1.11 (owner, 8 Dec 2026): a parcel whose bags pass 3 points (tote or sling 3, hair tool bag or set of 3 pouches 1.5,
 * cosmetic pouch 1) goes as D tracking, never X: the customer's orders together, an X parcel printed before changes
 * courier, and an edit that tips it over does too. Invented orders only.
 */
const bags = (kind: string, n: number) => [{ title: `Jaipur Bags 001 (${kind})`, variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
const paper = (w: World, n: number) => { const s = w.row(n).strip; return [s.carrier, !!s.dTracking, s.tracking?.number ?? '', s.words ?? ''] }
const waiting = (w: World) => [...w.state.pages.values()].filter(p => WAITING_STATES.includes(p.state)).map(p => `${p.order_number} ${p.kind}`).sort()
const cancels = (w: World) => w.state.cancels.map(c => `${c.number} ${c.reason}`)
const flow = (o: SlipOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }], cancelledAt: null, closed: false, fulfillments: [] })
/** The watcher's answer for a printed row, with its riders as Shopify has them now. */
const watched = (w: World, n: number): Action[] => {
  const rows = [...w.state.rows.values()], find = (m: number) => w.state.open.find(o => num(o.name) === m)!
  const riders = rows.filter(r => r.strip.ridesOn?.order === n).map(r => ({ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at, order: flow(find(r.order_number)) }))
  return react({ ...structuredClone(w.row(n)), riders } as unknown as WatchRow, flow(find(n)), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
}
const apply = async (w: World, n: number, actions: readonly Action[]) => {
  for (const a of actions) {
    if (a.do === 'cancel') await w.store.requestCancel({ orderId: gid(n), orderNumber: n, courier: a.courier, number: a.number, reason: a.reason, by: 'order-watch' })
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, ...(a.detail ? { detail: a.detail } : {}), by: 'order-watch' })
  }
}
const said = (actions: readonly Action[]) => actions.map(a => (a.do === 'queue' ? `queue ${a.kind}` : a.do === 'cancel' ? `cancel ${a.reason}` : a.do))

describe('R1.11 (owner, 8 Dec): a customer\'s parcel of many bags goes as D tracking', () => {
  it('an X parcel printed before, then an order of two totes: the X parcel changes courier to D tracking and the new order joins it', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    expect(paper(w, 7401)).toEqual(['DTDC', false, 'X9000000001', ''])
    w.state.open.push(sameAs(7401, 7402, { lines: bags('Tote Bag', 2) })); w.advance(60_000)
    await print(w) // 7402 waits; 7401 gets its courier page
    expect([waiting(w), paper(w, 7401), cancels(w)]).toEqual([['7401 courier', '7402 slip'], ['DTDC', false, 'X9000000001', ''], []])
    w.advance(60_000); const out = await print(w) // both, one request: 7401 first
    expect(out.rows.map(r => `${r.order_number} ${r.page?.kind}`)).toEqual(['7401 courier', '7402 slip'])
    expect([paper(w, 7401), paper(w, 7402), cancels(w), waiting(w)]).toEqual([['DTDC', true, '', 'Carries the parcel. Also in this parcel: 7402.'], ['DTDC', true, '', 'Goes in 7401\'s parcel.'], ['X9000000001 courier'], []])
    expect(w.dtdc!.calls.book).toHaveLength(1) // only 7401's first X
  })
  it('one tote (3 points) with jewellery stays X and rides as before', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402, { lines: bags('Tote Bag', 1) })], decide: decideParcel }); await print(w)
    expect([paper(w, 7401)[1], w.row(7402).strip.ridesOn?.order]).toEqual([false, 7401])
  })
  it('the watcher: an X parcel edited past 3 points cancels its number and queues its courier page (D); 3 points does nothing', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    swap(w, 7401, o => ({ ...o, lines: [...o.lines, ...bags('Cosmetic Pouch', 3)] }))
    expect(said(watched(w, 7401))).not.toContain('cancel courier')
    swap(w, 7401, o => ({ ...o, lines: [...o.lines, ...bags('Cosmetic Pouch', 1)] }))
    const actions = watched(w, 7401)
    expect(said(actions)).toEqual(['cancel courier', 'edited', 'queue courier', 'queue added'])
    expect(actions.find(a => a.do === 'queue' && a.kind === 'courier')).toMatchObject({ detail: { courier: 'DTDC' } })
  })
  it('the watcher: a rider edited to two totes turns its carrier\'s X parcel to D; the courier page boxes them both', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }); await print(w)
    expect(w.row(7402).strip.ridesOn?.order).toBe(7401)
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] }))
    const actions = watched(w, 7401)
    expect(said(actions)).toEqual(['cancel courier', 'queue courier'])
    await apply(w, 7401, actions); w.advance(60_000); await print(w)
    expect([paper(w, 7401), paper(w, 7402), w.row(7402).strip.ridesOn ?? null, cancels(w)]).toEqual([['DTDC', true, '', 'Carries the parcel. Also in this parcel: 7402.'], ['DTDC', true, '', 'Goes in 7401\'s parcel.'], null, ['X9000000001 courier']])
  })
})
