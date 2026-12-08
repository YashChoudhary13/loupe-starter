import { describe, expect, it, vi } from 'vitest'
import { decideParcel } from '@/lib/slips/club'
import { slip } from '@/lib/slips/render'
import type { SlipOrder } from '@/lib/slips/types'
import { as, print, swap } from './helpers/club-world'
import { gid, printWorld } from './helpers/print-world'

vi.mock('server-only', () => ({}))

/** review-core probe P5: a booked courier change of a carrier whose rider may not travel but is not held (S1 scheduled, S7
 * too many fulfilment orders): the rider stays on the old number; does its follower print that cancelled number? */
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
const large = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentOrdersComplete: false })
const scheduled = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'SCHEDULED', fulfillmentOrders: [{ id: `fo${o.name.replace(/\D/g, '')}`, status: 'SCHEDULED', holdReasons: [] }] })

describe('review-core P5: a follower of a rider that does not go with the new number', () => {
  for (const [name, change] of [['S7 large', large], ['S1 scheduled', scheduled]] as const) it(`${name}: no printed paper names a cancelled number`, async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 X1, 7322 rides
    swap(w, 7322, change)
    await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' }); w.advance(60_000)
    const out = await print(w), dead = new Set(w.state.cancels.map(c => c.number))
    const papers = out.rows.map(r => ({ n: r.order_number, kind: r.page?.kind, follows: r.page?.detail.follows, html: text(slip(r, out.orders.find(o => o.id === r.order_id))) }))
    console.log(name, [...dead], '\n', papers.map(p => `${p.n} ${p.kind}${p.follows ? `>${p.follows}` : ''}: ${p.html.slice(0, 400)}`).join('\n '))
    expect(papers.filter(p => [...dead].some(x => p.html.includes(x))).map(p => `${p.n} ${p.kind} prints a cancelled number`)).toEqual([])
  })
})
describe('review-core P6: a follower of a rider whose hold staff lifted before its released page printed', () => {
  it('R3.4: the held older order rides in the new parcel; its hold lifted; the carrier changes courier', async () => {
    const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `fo${o.name.replace(/\D/g, '')}`, status: 'ON_HOLD', holdReasons: ['other'], holdCodes: ['OTHER'] }] })
    const w = printWorld({ open: [onHold(as(7321))], decide: decideParcel })
    await print(w) // 7321 HOLD slip
    w.advance(3_600_000); w.state.open.push(as(7322)); await print(w) // 7322 books X1 and brings 7321 from hold (R3.4)
    swap(w, 7321, o => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: 'fo7321', status: 'OPEN', holdReasons: [] }] })) // staff lift the hold; the watcher has not run yet
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' }); w.advance(60_000)
    const out = await print(w)
    console.log(out.rows.map(r => `${r.order_number} ${r.page?.kind}${r.page?.detail.follows ? `>${r.page.detail.follows}` : ''} mark=${r.mark}: ${text(slip(r, out.orders.find(o => o.id === r.order_id))).slice(0, 300)}`).join('\n'), '\n rows', [...w.state.rows.values()].map(r => `${r.order_number} ${r.mark} held_at=${!!r.held_at} rides=${r.strip.ridesOn?.order ?? '-'} of=${r.strip.parcelOf ?? '-'} "${r.strip.words ?? ''}"`).join('\n '))
    expect(out.rows.filter(r => r.mark === 'HOLD' || r.mark === 'CLUB + HOLD').map(r => `${r.order_number} prints ${r.mark} though not held`)).toEqual([])
  })
})
describe('review-core P7: a rider\'s own courier page follows its parcel while its own first page prints in the same request', () => {
  it('the owner clicks Change courier on the carrier and on the rider; the rider\'s address2 was corrected (same person)', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w) // 7321 X1, 7322 rides
    swap(w, 7322, o => ({ ...o, shippingAddress: { ...o.shippingAddress!, address2: 'Near the temple' } }))
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'address', by: 'order-watch' })
    for (const n of [7321, 7322]) await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' })
    w.advance(60_000)
    const out = await print(w)
    console.log(out.rows.map(r => `${r.order_number} ${r.page?.kind}${r.page?.detail.follows ? `>${r.page.detail.follows}` : ''} "${r.strip.words ?? ''}"`).join('\n'))
    expect(out.rows.filter(r => r.order_number === 7322).length).toBe(1)
  })
})
describe('review-core P8: a follower of a rider taken out of the box (B3) whose hold was lifted before its released page', () => {
  it('item E then a courier change to India Post before the watcher queues the release: no paper prints the cancelled number', async () => {
    const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `fo${o.name.replace(/\D/g, '')}`, status: 'ON_HOLD', holdReasons: ['other'], holdCodes: ['OTHER'] }] })
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w) // 7321 X1; 7324 rides
    swap(w, 7324, onHold)
    swap(w, 7321, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'added', by: 'watcher' }); w.advance(60_000); await print(w) // 7324 taken out (mark)
    swap(w, 7324, o => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo7324', status: 'IN_PROGRESS', holdReasons: [] }] })) // staff lift it
    await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'courier', detail: { courier: 'Speed Post' }, by: 'owner' }); w.advance(60_000)
    const out = await print(w), dead = new Set(w.state.cancels.map(c => c.number))
    const papers = out.rows.map(r => ({ n: r.order_number, kind: r.page?.kind, html: text(slip(r, out.orders.find(o => o.id === r.order_id))) }))
    console.log('P8', [...dead], '\n', papers.map(p => `${p.n} ${p.kind}: ${p.html.slice(0, 330)}`).join('\n '))
    expect(papers.filter(p => [...dead].some(x => p.html.includes(x))).map(p => `${p.n} ${p.kind} prints a cancelled number`)).toEqual([])
  })
})
