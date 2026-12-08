import { describe, expect, it } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { react, type Action, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handCourier, handRows, WAITING_STATES } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { holdReason, num } from '@/lib/slips/plan'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { onHold, print, swap, type World } from './helpers/club-world'
import { gid, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/** Review of 2bcd7ae (R1.11 bags) on 5899bb7. Invented orders only. Each `it` asserts what the rule wants. */
const bags = (kind: string, n: number) => [{ title: `Jaipur Bags 001 (${kind})`, variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
const strip = (w: World, n: number) => w.row(n).strip
const brief = (w: World, n: number) => { const s = strip(w, n); return { carrier: s.carrier, d: !!s.dTracking, number: s.tracking?.number ?? '', rides: s.ridesOn ? `${s.ridesOn.order}:${s.ridesOn.number}` : null, parcelOf: s.parcelOf, words: s.words ?? '', hand: handCourier(s) } }
const waiting = (w: World) => [...w.state.pages.values()].filter(p => WAITING_STATES.includes(p.state)).map(p => `${p.order_number} ${p.kind} ${p.state}${p.red_kind ? `/${p.red_kind}` : ''}`).sort()
const cancels = (w: World) => w.state.cancels.map(c => `${c.number} ${c.reason}`)
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [] })
const find = (w: World, m: number) => w.state.open.find(o => num(o.name) === m)!
const watched = (w: World, n: number): Action[] => {
  const rows = [...w.state.rows.values()]
  const riders = rows.filter(r => r.strip.ridesOn?.order === n).map(r => ({ order_id: r.order_id, order_number: r.order_number, held_at: r.held_at, order: find(w, r.order_number) ? flow(find(w, r.order_number)) : null }))
  return react({ ...structuredClone(w.row(n)), riders } as unknown as WatchRow, flow(find(w, n)), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
}
const apply = async (w: World, n: number, actions: readonly Action[]) => {
  for (const a of actions) {
    if (a.do === 'cancel') await w.store.requestCancel({ orderId: gid(n), orderNumber: n, courier: a.courier, number: a.number, reason: a.reason, by: 'order-watch' })
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, ...(a.detail ? { detail: a.detail } : {}), by: 'order-watch' })
    if (a.do === 'held') w.row(n).held_at = a.at
  }
}
const lift = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'OPEN', holdReasons: [] }] })
const hand = (w: World) => handRows(w.state.open, [...w.state.rows.values()] as unknown as SlipPrintRow[], [...w.state.pages.values()], w.state.now)
  .map(r => `${r.orderName} ${r.courier} with [${r.travelsWith.join(',')}] waiting [${r.waiting.join(',')}] held [${r.held.join(',')}]`)
/** A's scan of one number with the confirm tap; which orders Shopify then has fulfilled with it. */
async function scanned(w: World, number: string) {
  const shop = scanWorld(w.state.open.map(o => {
    const st = holdReason(o) && o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : o.fulfillmentStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'OPEN'
    const base = shopOrder(num(o.name), st, { phone: o.phone, financialStatus: o.financialStatus, note: o.note, tags: o.tags, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null } })
    return st === 'ON_HOLD' ? { ...base, fulfillmentOrders: base.fulfillmentOrders.map(f => ({ ...f, holds: [{ id: 'h1', reason: 'OTHER' }] })) } : base
  }), [...w.state.rows.values()].map(r => structuredClone(r)) as unknown as SlipPrintRow[])
  let out = await scanParcel(number, 'desk', shop.deps)
  if (out.confirm) out = await scanParcel(number, 'desk', shop.deps, out.confirm)
  return [...shop.shop.values()].filter(o => o.fulfillments.some(f => f.tracking.some(t => t.number === number))).map(o => num(o.name)).sort()
}

describe('review of 2bcd7ae: R1.11 bags', () => {
  it('B1 R3.4: two older held orders (hold Other) of one tote each and a new jewellery order: never one X parcel of 6 points', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401, { lines: bags('Tote Bag', 1) })), onHold(sameAs(7401, 7402, { lines: bags('Tote Bag', 1) }))], decide: decideParcel })
    await print(w); w.advance(3_600_000)
    w.state.open.push(sameAs(7401, 7403)); await print(w)
    const s = strip(w, 7403)
    const sent = s.tracking?.number ? await scanned(w, s.tracking.number) : []
    // R1.11: the parcel the X number leaves with holds at most 3 points of bags
    expect(sent.filter(n => n !== 7403)).toEqual([])
  })

  it('B2 a rider held, edited to two totes, released: one D parcel, the rider in it, nothing riding on the dead X number', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }); await print(w)
    const x = strip(w, 7401).tracking!.number
    expect(strip(w, 7402).ridesOn?.order).toBe(7401)
    swap(w, 7402, o => onHold({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] })); w.advance(60_000)
    await apply(w, 7402, watched(w, 7402)); await apply(w, 7401, watched(w, 7401))
    swap(w, 7402, lift); w.advance(60_000)
    await apply(w, 7402, watched(w, 7402)); await apply(w, 7401, watched(w, 7401))
    for (let i = 0; i < 4; i++) { w.advance(6 * 60_000); try { await print(w) } catch { /* nothing to print */ } }
    expect(cancels(w)).toContain(`${x} courier`)
    expect(strip(w, 7402).ridesOn ?? null).toBeNull()
    expect(hand(w)).toEqual(['Qimati7401 D tracking with [Qimati7402] waiting [] held []'])
  })

  it('B3 a legacy D number (main, GROUND EXPRESS) on an older Delhi order: a new order of the person is not held up and the D number is not cancelled', async () => {
    const delhi = { city: 'New Delhi', provinceCode: 'DL', zip: '110001' }
    const old = { ...sameAs(7401, 7401), shippingAddress: { ...sameAs(7401, 7401).shippingAddress!, ...delhi } }
    const w = printWorld({ open: [old], decide: decideParcel })
    seedRow(w, old, { carrier: 'DTDC', tracking: { number: 'D7000000001', addressKey: '', courier: 'DTDC' } }, new Date(T0.getTime() - 3_600_000).toISOString())
    w.state.open.push({ ...sameAs(7401, 7402), shippingAddress: old.shippingAddress }); await print(w)
    w.advance(6 * 60_000); try { await print(w) } catch { /* nothing */ }
    expect(cancels(w)).toEqual([])
  })

  it('B4 the known edge: an older bag order released onto a newer X number: one D parcel', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401, { lines: bags('Tote Bag', 2) }))], decide: decideParcel }); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7402)); await print(w)
    swap(w, 7401, lift); w.advance(60_000); await apply(w, 7401, watched(w, 7401))
    for (let i = 0; i < 4; i++) { w.advance(6 * 60_000); try { await print(w) } catch { /* nothing */ } }
    expect(hand(w)).toHaveLength(1)
  })

  it('B5 a club page (R3.12) whose rider goes D with a new bag order: it rides on no dead number and is on the hand list', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], decide: decideParcel }); await print(w)
    const x = strip(w, 7401).tracking!.number
    // the carrier is cancelled (R5.2, R3.12): the watcher cancels its number and queues the club page of 7402
    const carrier = find(w, 7401)
    const acts = react({ ...structuredClone(w.row(7401)), riders: [{ order_id: gid(7402), order_number: 7402, held_at: null, order: flow(find(w, 7402)) }] } as unknown as WatchRow, { ...flow(carrier), cancelledAt: T0.toISOString() }, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
    await apply(w, 7401, acts)
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401)
    w.state.open.push(sameAs(7401, 7403, { lines: bags('Tote Bag', 2) })); w.advance(60_000)
    for (let i = 0; i < 3; i++) { try { await print(w) } catch { /* nothing */ } w.advance(6 * 60_000) }
    expect(strip(w, 7402).ridesOn?.number).not.toBe(x)
    expect(hand(w).join(' ')).toContain('Qimati7402')
  })

  it('B6 main path: after the conversion the hand list shows one D parcel and the old X number scans as cancelled', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    const x = strip(w, 7401).tracking!.number
    w.state.open.push(sameAs(7401, 7402, { lines: bags('Tote Bag', 2) })); w.advance(60_000); await print(w)
    w.advance(60_000); await print(w)
    expect(hand(w)).toEqual(['Qimati7401 D tracking with [Qimati7402] waiting [] held []'])
    expect(await scanned(w, x)).toEqual([])
  })

  it('B7 a newer order of the person going by India Post (tag) while the X parcel turns D: the D paper does not name it', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    swap(w, 7401, o => ({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] }))
    await apply(w, 7401, watched(w, 7401))
    w.state.open.push(sameAs(7401, 7402, { tags: ['india-post'] })); w.advance(60_000); await print(w)
    expect(brief(w, 7401).words).not.toContain('7402')
  })

  it('B8 an X carrier with a rider, held, edited past 3 points, released: the rider is not left on the dead X number', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401, { lines: bags('Tote Bag', 1) }), sameAs(7401, 7402)], decide: decideParcel }); await print(w)
    const x = strip(w, 7401).tracking!.number
    expect(strip(w, 7402).ridesOn?.order).toBe(7401)
    swap(w, 7401, o => onHold({ ...o, lines: [...o.lines, ...bags('Cosmetic Pouch', 1)] })); w.advance(60_000)
    await apply(w, 7401, watched(w, 7401))
    swap(w, 7401, lift); w.advance(60_000); await apply(w, 7401, watched(w, 7401))
    for (let i = 0; i < 3; i++) { w.advance(6 * 60_000); try { await print(w) } catch { /* nothing */ } }
    expect(strip(w, 7402).ridesOn?.number).not.toBe(x)
    expect(hand(w)).toEqual(['Qimati7401 D tracking with [Qimati7402] waiting [] held []'])
  })

  it('B9 R3.12 with two riders, the heir going D with a new bag order: no rider is left on the dead number', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402), sameAs(7401, 7404)], decide: decideParcel }); await print(w)
    const riders = [7402, 7404].map(n => ({ order_id: gid(n), order_number: n, held_at: null, order: flow(find(w, n)) }))
    await apply(w, 7401, react({ ...structuredClone(w.row(7401)), riders } as unknown as WatchRow, { ...flow(find(w, 7401)), cancelledAt: T0.toISOString() }, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false }))
    w.state.open = w.state.open.filter(o => num(o.name) !== 7401)
    w.state.open.push(sameAs(7401, 7405, { lines: bags('Tote Bag', 2) })); w.advance(60_000)
    for (let i = 0; i < 3; i++) { try { await print(w) } catch { /* nothing */ } w.advance(6 * 60_000) }
    expect([7402, 7404].map(n => strip(w, n).ridesOn?.number ?? null)).toEqual([null, null])
    expect(hand(w)).toHaveLength(1)
  })

  it('B10 (rule question) a bag D parcel printed earlier and still open: a later jewellery order of the person', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401, { lines: bags('Tote Bag', 2) })], decide: decideParcel }); await print(w)
    w.advance(20 * 3_600_000); w.state.open.push(sameAs(7401, 7402)); await print(w)
  })

  it('B11 an older held traveller (R3.4) edited to two totes while held, released; the watcher sees both rows: one D parcel', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401))], decide: decideParcel }); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7402), sameAs(7401, 7403)); await print(w)
    expect([strip(w, 7401).ridesOn?.order, strip(w, 7403).ridesOn?.order]).toEqual([7402, 7402])
    swap(w, 7401, o => onHold({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] })); w.advance(60_000)
    await apply(w, 7401, watched(w, 7401)); await apply(w, 7402, watched(w, 7402))
    swap(w, 7401, lift); w.advance(60_000); await apply(w, 7401, watched(w, 7401)); await apply(w, 7402, watched(w, 7402))
    for (let i = 0; i < 3; i++) { w.advance(6 * 60_000); try { await print(w) } catch { /* nothing */ } }
    expect([7401, 7402, 7403].map(n => strip(w, n).ridesOn ?? null)).toEqual([null, null, null])
    expect(hand(w)).toHaveLength(1)
  })

  it('B12 the same, but the release is printed before the watcher reads the carrier (toD converts it)', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401))], decide: decideParcel }); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7402), sameAs(7401, 7403)); await print(w)
    swap(w, 7401, o => onHold({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)] })); w.advance(60_000)
    await apply(w, 7401, watched(w, 7401))
    swap(w, 7401, lift); w.advance(60_000); await apply(w, 7401, watched(w, 7401))
    for (let i = 0; i < 3; i++) { w.advance(6 * 60_000); try { await print(w) } catch { /* nothing */ } }
    expect([7401, 7402, 7403].map(n => strip(w, n).ridesOn ?? null)).toEqual([null, null, null])
    expect(hand(w)).toHaveLength(1)
  })

  it('B13 R3.4 then R3.3: a held older order (one tote) travels in an X parcel; a new order with a cosmetic pouch: never 4 points on X', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401, { lines: bags('Tote Bag', 1) }))], decide: decideParcel }); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7402)); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7403, { lines: bags('Cosmetic Pouch', 1) }))
    for (let i = 0; i < 3; i++) { try { await print(w) } catch { /* nothing */ } w.advance(6 * 60_000) }
    const live = [7401, 7402, 7403].map(n => strip(w, n).tracking?.number).find(n => n && /^X/.test(n)) ?? ''
    const sent = live ? await scanned(w, live) : []
    expect(sent.length > 0 && sent.includes(7401) && sent.includes(7403)).toBe(false)
  })

  it('B14 the watcher: an X parcel with a held older traveller (one tote) and a rider edited to add a cosmetic pouch: the number goes', async () => {
    const w = printWorld({ open: [onHold(sameAs(7401, 7401, { lines: bags('Tote Bag', 1) }))], decide: decideParcel }); await print(w)
    w.advance(60_000); w.state.open.push(sameAs(7401, 7402), sameAs(7401, 7403)); await print(w)
    swap(w, 7403, o => ({ ...o, lines: [...o.lines, ...bags('Cosmetic Pouch', 1)] }))
    const acts = watched(w, 7402)
    expect(acts.some(a => a.do === 'cancel')).toBe(true)
  })

  it('W2 the watcher at go-live: a Delhi parcel of two totes that main booked as GROUND EXPRESS (a D number): its D number stays', async () => {
    const delhi = { ...sameAs(7401, 7401).shippingAddress!, city: 'New Delhi', provinceCode: 'DL', zip: '110001' }
    const o = { ...sameAs(7401, 7401, { lines: bags('Tote Bag', 2) }), shippingAddress: delhi }, w = printWorld({ open: [o], decide: decideParcel })
    seedRow(w, o, { carrier: 'DTDC', tracking: { number: 'D7000000001', addressKey: '' } }, new Date(T0.getTime() - 20 * 3_600_000).toISOString())
    const acts = watched(w, 7401)
    expect(acts).toEqual([])
  })

  it('W3 the watcher: a rider edited past 3 points AND re-addressed, its address page red (no courier answers): the carrier is not booked again and again', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402)], carriers: { '400001': 'DTDC', '795001': null }, decide: decideParcel }); await print(w)
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, ...bags('Tote Bag', 2)], shippingAddress: { ...o.shippingAddress!, zip: '795001', address1: '1 New Road' } }))
    for (let i = 0; i < 5; i++) { w.advance(6 * 60_000); await apply(w, 7402, watched(w, 7402)); await apply(w, 7401, watched(w, 7401)); try { await print(w) } catch { /* nothing */ } }
    expect(w.dtdc!.calls.book.length).toBeLessThanOrEqual(2)
  })

  it('B15 R3.6: the X parcel printed 4 days ago and still open, then an order of two totes: Loupe asks first, it cancels nothing', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    w.advance(4 * 86_400_000); w.state.open.push(sameAs(7401, 7405, { lines: bags('Tote Bag', 2) }))
    for (let i = 0; i < 3; i++) { try { await print(w) } catch { /* nothing */ } w.advance(6 * 60_000) }
    expect(cancels(w)).toEqual([])
    expect(waiting(w)).toEqual(['7405 slip question'])
  })

  it('B15b the same with a jewellery order (the club path): it asks (how it is today)', async () => {
    const w = printWorld({ open: [sameAs(7401, 7401)], decide: decideParcel }); await print(w)
    w.advance(4 * 86_400_000); w.state.open.push(sameAs(7401, 7405))
    try { await print(w) } catch { /* nothing */ }
    expect(waiting(w)).toEqual(['7405 slip question'])
  })
})
