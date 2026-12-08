import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { cancelledUnsent, goneSlips, handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { onHold, print, rows, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

/**
 * H4c (the lead, 8 Dec): a cancelled order of a parcel numbered by hand whose parcel has not left has its items in the box:
 * the carrier's next page names it ("Cancelled: 7401 (take it out of this parcel).") and the hand list row shows it under
 * `cancelled`, as `held`. Invented orders only.
 */
const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' } // Tirupati: a parcel numbered by hand
const mk = (n: number): SlipOrder => ({ ...order(n), phone: order(7400, {}, GJ).phone, shippingAddress: order(7400, {}, GJ).shippingAddress })
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: o.fulfillmentStatus === 'FULFILLED' ? [{ id: `f${o.name}`, status: 'SUCCESS', createdAt: T0.toISOString(), tracking: [] }] : [] })
/** The hand list as Dispatch loads it (`goneSlips`, level by level), with each row's cancelled orders. */
const hand = async (w: World) => {
  const open = rows(w).filter(r => w.state.open.some(o => o.id === r.order_id))
  const gone = await goneSlips(open, new Set(open.map(r => r.order_number)), async named => rows(w).filter(r => named.includes(r.order_number) && w.state.other.some(o => o.id === r.order_id && cancelledUnsent(o))))
  return handRows(w.state.open, [...open, ...gone] as never, [...w.state.pages.values()] as never, w.state.now).map(h => [h.orderName, h.travelsWith, h.held, h.cancelled])
}
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const waiting = (w: World) => [...w.state.pages.values()].filter(p => ['queued', 'red', 'working'].includes(p.state)).map(p => `${p.kind} ${p.order_number}`)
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
const edit = async (w: World, n: number) => { swap(w, n, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: `ER${n}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })); return tick(w, n) }
const later = async (w: World) => { w.advance(60_000); return print(w) }
/** 7401 carries 7402 and 7403, printed together. */
async function parcel(open = [mk(7401), mk(7402), mk(7403)]) { const w = printWorld({ open, decide: decideParcel }); await print(w); return w }

describe('H4c (lead): a cancelled order still in the box is named on the carrier\'s page and on the hand list row', () => {
  it('a plain traveller cancelled: no page; the row names it under cancelled; the carrier\'s next page names it last', async () => {
    const w = await parcel()
    expect(await cancel(w, 7403)).toEqual(['drop', 'settle']) // no new page for a cancel
    expect(await hand(w)).toEqual([['Qimati7401', ['Qimati7402'], [], ['Qimati7403']]])
    await edit(w, 7401); await later(w) // the carrier's next page (an Order edited page)
    expect([words(w, 7401), w.row(7401).strip.with.map(i => `${i.number} ${i.status}`)]).toEqual(['Carries the parcel. Also in this parcel: 7402. Cancelled: 7403 (take it out of this parcel).', ['7402 In progress', '7403 Cancelled']])
    expect(words(w, 7402)).toBe('Goes in 7401\'s parcel.') // a traveller's words never name a cancelled order
  })
  it('a carrier whose only traveller is cancelled still says it carries', async () => {
    const w = await parcel([mk(7401), mk(7402)])
    await cancel(w, 7402); await edit(w, 7401); await later(w)
    expect(words(w, 7401)).toBe('Carries the parcel. Cancelled: 7402 (take it out of this parcel).')
  })
  it('two cancelled: "Cancelled: 7402, 7403 (take them out of this parcel)."', async () => {
    const w = await parcel([mk(7401), mk(7402), mk(7403), mk(7404)])
    await cancel(w, 7402); await cancel(w, 7403); await edit(w, 7401); await later(w)
    expect([words(w, 7401), await hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7404. Cancelled: 7402, 7403 (take them out of this parcel).', [['Qimati7401', ['Qimati7404'], [], ['Qimati7402', 'Qimati7403']]]])
  })
  it('the cancelled (and refunded) carrier: the heir\'s club page names it, the row shows it under cancelled, its own words stay', async () => {
    const w = await parcel(), own = words(w, 7401)
    expect(await cancel(w, 7401, { financialStatus: 'REFUNDED' })).toEqual(['drop', 'club 7402', 'settle'])
    expect(await hand(w)).toEqual([['Qimati7402', ['Qimati7403'], [], ['Qimati7401']]])
    await later(w)
    expect([words(w, 7402), await hand(w), words(w, 7401)]).toEqual(['Carries the parcel. Also in this parcel: 7403. Cancelled: 7401 (take it out of this parcel).', [['Qimati7402', ['Qimati7403'], [], ['Qimati7401']]], own])
  })
  it('an order held when the slip printed, then cancelled: its items stayed out, so it is not named', async () => {
    const w = await parcel([mk(7401), onHold(mk(7402)), mk(7403)])
    await cancel(w, 7402); await edit(w, 7401); await later(w)
    expect([words(w, 7401), await hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7403.', [['Qimati7401', ['Qimati7403'], [], []]]])
  })
  it('a carrier fulfilled, then refunded: its parcel left, nothing is named', async () => {
    const w = await parcel()
    const o = w.state.open.find(y => num(y.name) === 7401)!
    w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, fulfillmentStatus: 'FULFILLED', financialStatus: 'REFUNDED' })
    await edit(w, 7402); await later(w)
    expect([words(w, 7402)?.includes('Cancelled') ?? false, await hand(w)]).toEqual([false, [['Qimati7402', [], [], []], ['Qimati7403', [], [], []]]])
  })
})

describe('H4c (lead, 8 Dec): a cancelled carrier\'s own cancelled travellers, and a held heir (review-c\'s seeds 298 and 154)', () => {
  it('a traveller cancelled, then its carrier: the heir\'s row and page name both (each reader reads level by level)', async () => {
    const w = await parcel([mk(7401), mk(7402), mk(7403), mk(7404)])
    await cancel(w, 7403); await cancel(w, 7401)
    expect([waiting(w), await hand(w)]).toEqual([['club 7402'], [['Qimati7402', ['Qimati7404'], [], ['Qimati7401', 'Qimati7403']]]])
    await later(w)
    expect([words(w, 7402), await hand(w)]).toEqual(['Carries the parcel. Also in this parcel: 7404. Cancelled: 7401, 7403 (take them out of this parcel).', [['Qimati7402', ['Qimati7404'], [], ['Qimati7401', 'Qimati7403']]]])
  })
  it('a chain: the heir\'s page printed, then a traveller and the heir cancelled: the next page names every cancelled order of the box', async () => {
    const w = await parcel([mk(7401), mk(7402), mk(7403), mk(7404)])
    await cancel(w, 7401); await later(w); await cancel(w, 7404); await cancel(w, 7402)
    // 7401 again too: the box has not left, and the row named it all along (Loupe cannot know it was taken out)
    expect([waiting(w), await hand(w)]).toEqual([['club 7403'], [['Qimati7403', [], [], ['Qimati7401', 'Qimati7402', 'Qimati7404']]]])
    await later(w)
    expect(words(w, 7403)).toBe('Carries the parcel. Cancelled: 7401, 7402, 7404 (take them out of this parcel).')
  })
  it('the heir is held again before its page prints: the row names the cancelled carrier; Print slips passes the club page on', async () => {
    const w = printWorld({ open: [onHold(mk(7403)), mk(7404), mk(7405)], decide: decideParcel }); await print(w) // 7404 carries 7405; 7403 stays out
    swap(w, 7403, lifted); expect(await tick(w, 7403)).toEqual(['released 7403'])
    expect(await cancel(w, 7404)).toEqual(['drop', 'club 7403', 'settle']) // F's heir: 7403, lifted
    expect(await hand(w)).toEqual([['Qimati7405', [], [], ['Qimati7404']]]) // 7403's pages wait, so 7405 shows alone: with the box's cancelled carrier
    swap(w, 7403, onHold); expect(await tick(w, 7403)).toEqual([]) // queued once: the watcher does not come back
    expect(await hand(w)).toEqual([['Qimati7405', [], ['Qimati7403'], ['Qimati7404']]]) // the box's cancelled carrier, while no page of 7405 waits
    await later(w); expect(waiting(w)).toEqual(['club 7405']) // 7403's pages drop (held); its club page passes on
    await later(w)
    expect([words(w, 7405), words(w, 7403), await hand(w)]).toEqual(['Carries the parcel. Stays out until staff lift its hold: 7403. Cancelled: 7404 (take it out of this parcel).',
      'On hold in Shopify. Stays out of 7405\'s parcel until staff lift its hold.', [['Qimati7405', [], ['Qimati7403'], ['Qimati7404']]]])
  })
  it('the old carrier is lifted again: a held heir\'s dropped club page is not passed on; the carrier keeps its box', async () => {
    const w = await parcel([mk(7401), mk(7402), mk(7403)])
    swap(w, 7401, onHold); expect(await tick(w, 7401)).toEqual(['club 7402', 'held'])
    swap(w, 7401, lifted); expect(await tick(w, 7401)).toEqual(['released 7401'])
    swap(w, 7402, onHold); await tick(w, 7402)
    await later(w)
    expect([waiting(w), words(w, 7401), words(w, 7403)]).toEqual([[], 'Carries the parcel. Also in this parcel: 7403. Stays out until staff lift its hold: 7402 (take it out of this parcel).', 'Goes in 7401\'s parcel. Stays out until staff lift its hold: 7402 (take it out of 7401\'s parcel).'])
  })
})
