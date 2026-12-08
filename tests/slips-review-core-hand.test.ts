import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { react, type Action, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { holdReason, num } from '@/lib/slips/plan'
import type { SlipCarrier, SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { as, print, swap, type World } from './helpers/club-world'
import { gid, printWorld, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

vi.mock('server-only', () => ({}))

/** review-core probe P2: a parcel numbered by hand (the owner's India Post) with a traveller; its carrier's address2 is
 * corrected (same person, R0): the watcher's address page re-chooses by pincode. Does a booked number carry the box,
 * while its traveller stays stated in it by hand (seed 806's harm, by another path)? Invented orders only. */
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [] })
const find = (w: World, m: number) => w.state.open.find(o => num(o.name) === m)!
const watched = (w: World, n: number): Action[] => {
  const riders = [...w.state.rows.values()].filter(r => r.strip.ridesOn?.order === n).map(r => ({ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at, order: flow(find(w, r.order_number)) }))
  const withOf = (m: number) => (w.state.rows.get(gid(m))?.strip.with ?? []).map(item => item.number)
  const travellers = [...new Set([...withOf(n), ...withOf(n).flatMap(withOf)])].filter(m => m !== n).flatMap(m => { const r = w.state.rows.get(gid(m)); return r ? [{ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at ?? null, mark: r.mark, strip: r.strip, order: find(w, m) ? flow(find(w, m)) : null }] : [] })
  return react({ ...structuredClone(w.row(n)), riders, travellers } as unknown as WatchRow, flow(find(w, n)), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
}
const apply = async (w: World, n: number, actions: readonly Action[]) => {
  for (const a of actions) {
    if (a.do === 'cancel') await w.store.requestCancel({ orderId: gid(n), orderNumber: n, courier: a.courier, number: a.number, reason: a.reason, by: 'order-watch' })
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, ...(a.detail ? { detail: a.detail } : {}), by: 'order-watch' })
    if (a.do === 'held') w.row(n).held_at = a.at
  }
}
const courier = (w: World, n: number, to: SlipCarrier) => w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'courier', detail: { courier: to }, by: 'owner' })
async function scanned(w: World, number: string) {
  const shop = scanWorld(w.state.open.map(o => {
    const st = holdReason(o) && o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : o.fulfillmentStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'OPEN'
    return shopOrder(num(o.name), st, { phone: o.phone, financialStatus: o.financialStatus, note: o.note, tags: o.tags, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null } })
  }), [...w.state.rows.values()].map(r => structuredClone(r)) as unknown as SlipPrintRow[])
  let out = await scanParcel(number, 'desk', shop.deps)
  if (out.confirm) out = await scanParcel(number, 'desk', shop.deps, out.confirm)
  return [...shop.shop.values()].filter(o => o.fulfillments.some(f => f.tracking.some(t => t.number === number))).map(o => num(o.name)).sort()
}
const hand = (w: World) => handRows(w.state.open, [...w.state.rows.values()] as unknown as SlipPrintRow[], [...w.state.pages.values()], w.state.now).map(h => `${h.orderName} ${h.courier} [${h.travelsWith.join(',')}]`)
const brief = (w: World) => [...w.state.rows.values()].map(r => `${r.order_number} ${r.strip.carrier} #${r.strip.tracking?.number ?? ''} rides=${r.strip.ridesOn?.order ?? '-'} of=${r.strip.parcelOf ?? '-'} with=${r.strip.with.map(i => i.number)} "${r.strip.words ?? ''}"`)

describe('review-core P2: the hand-to-booked refusal by another path', () => {
  it('the hand carrier\'s address page books an X number: its traveller stated by hand is left out of the scan', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 X1, 7322 rides
    await courier(w, 7321, 'Speed Post'); w.advance(60_000); await print(w) // the owner: the parcel goes India Post by hand
    const was = brief(w), list = hand(w)
    swap(w, 7321, o => ({ ...o, shippingAddress: { ...o.shippingAddress!, address2: 'Near the temple' } })); w.advance(60_000) // same person (R0), new address hash
    await apply(w, 7321, watched(w, 7321))
    const out = await print(w)
    const x = w.row(7321).strip.tracking?.number ?? ''
    console.log(was.join('\n'), '\n', list, '\n', out.rows.map(r => `${r.order_number} ${r.page?.kind} "${r.strip.words ?? ''}"`), '\n', brief(w).join('\n'), '\n', hand(w), '\n', x ? await scanned(w, x) : 'no number')
    // R7.7 / seed 806: the box the desk packed (7322 is in it by its slip) must leave whole: either both on the number, or both by hand
    expect(x ? await scanned(w, x) : [7321, 7322]).toEqual([7321, 7322])
  })
  it('P3 club page: the D carrier (the bags) is held; its heir\'s club page books X while the box still holds another traveller', async () => {
    const bags = (kind: string, n: number) => [{ title: `Jaipur Bags 001 (${kind})`, variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
    const w = printWorld({ open: [as(7321, { lines: bags('Tote Bag', 2) }), as(7322), as(7323)], decide: decideParcel })
    await print(w) // one D parcel by hand: 7321 carries 7322, 7323
    const was = brief(w), list = hand(w)
    swap(w, 7321, o => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7321', status: 'ON_HOLD', holdReasons: ['other'], holdCodes: ['OTHER'] }] })); w.advance(60_000)
    const acts = watched(w, 7321); await apply(w, 7321, acts)
    const out = await print(w)
    const x = w.row(7322).strip.tracking?.number ?? ''
    console.log('P3', was.join('\n'), '\n', list, '\n', JSON.stringify(acts), '\n', out.rows.map(r => `${r.order_number} ${r.page?.kind} "${r.strip.words ?? ''}"`), '\n', brief(w).join('\n'), '\n', hand(w), '\n', x ? await scanned(w, x) : 'no number')
    expect(x ? await scanned(w, x) : []).toEqual([7322]) // the heir leaves the D box by its own X slip (item G); 7323 stays by hand
  })
  it('P4 released page: the owner\'s India Post parcel; its carrier held, then released before the heir\'s club page printed', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w)
    await courier(w, 7321, 'Speed Post'); w.advance(60_000); await print(w)
    const was = brief(w)
    swap(w, 7321, o => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7321', status: 'ON_HOLD', holdReasons: ['other'], holdCodes: ['OTHER'] }] })); w.advance(60_000)
    const a1 = watched(w, 7321); await apply(w, 7321, a1)
    swap(w, 7321, o => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo7321', status: 'IN_PROGRESS', holdReasons: [] }] })); w.advance(60_000)
    const a2 = watched(w, 7321); await apply(w, 7321, a2)
    const out = await print(w)
    const xs = [...w.state.rows.values()].map(r => r.strip.tracking?.number ?? '').filter(Boolean)
    console.log('P4', was.join('\n'), '\n', JSON.stringify(a1), JSON.stringify(a2), '\n', out.rows.map(r => `${r.order_number} ${r.page?.kind} "${r.strip.words ?? ''}"`), '\n', brief(w).join('\n'), '\n', hand(w), '\n', await Promise.all(xs.map(x => scanned(w, x))))
    // the carrier keeps its box by hand (its traveller is not orphaned); an X number sends only an order whose own slip moved it out
    expect([hand(w), await Promise.all(xs.map(x => scanned(w, x)))]).toEqual([['Qimati7321 India Post [Qimati7323]'], [[7322]]])
  })
})
