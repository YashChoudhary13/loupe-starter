import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import { handRows } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import type { SlipCarrier, SlipOrder } from '@/lib/slips/types'
import { X1, X2, as, cancelled, onHold, print, rows, scan, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

/**
 * The lead's last items. E (from scan-reviewer's final run): an order with paper in a parcel's box that is put on hold after
 * its slip printed (reason Other included) never goes while held; every paper of the parcel says take it out, with the mark
 * (B3); an older order the carrier's slip recorded as held still goes from hold (R7.8). F: a rider's own courier change
 * makes it the carrier of a parcel of its own. Invented orders only.
 */
const mark = (w: World, n: number) => [w.row(n).strip.takenOut ?? null, !!w.row(n).held_at]
const lines = (o: SlipOrder): SlipOrder => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const watch = (w: World, n: number) => react({ ...w.row(n), riders: [] } as unknown as WatchRow, { ...w.state.open.find(o => num(o.name) === n)!, fulfillments: [], closed: false } as unknown as FlowOrder, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })

describe('item E: a rider held for any reason after its slip printed is taken out of the box', () => {
  it('scan-reviewer\'s sequence: the carrier\'s edit page takes the newer rider out, with the mark and held_at; lifted, its release puts it back', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7324 rides, packed
    swap(w, 7324, onHold) // staff hold it, reason Other, after its slip printed
    swap(w, 7321, lines); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'added', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7321), mark(w, 7324)]).toEqual(['Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X1 }, true]])
    swap(w, 7324, lifted) // staff lift the hold before its release prints
    expect(watch(w, 7324)).toEqual([{ do: 'queue', kind: 'released' }])
    await w.store.queuePage({ orderId: gid(7324), orderNumber: 7324, kind: 'released', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7324), mark(w, 7324)]).toEqual(['Goes in 7321\'s parcel, under 7321\'s number. Put its pieces back in that parcel.', [null, false]])
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7321, 7324])
  })
  it('a fresh decision over the box (the carrier released after its own hold) takes the rider out, never counts it, never sends it', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7324 rides, packed
    swap(w, 7324, onHold); swap(w, 7321, onHold); cancelled(w, 7321); Object.assign(w.row(7321), { held_at: w.state.now.toISOString() })
    swap(w, 7321, lifted); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'released', by: 'watcher' })
    w.advance(3_600_000); await print(w) // 7321 books X2
    expect([words(w, 7321), mark(w, 7324), w.dtdc!.calls.book.at(-1)!.pieces]).toEqual(['Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X2 }, true], 2])
  })
  it('a booked courier change: the rider held since its slip went does not follow with its pieces, and is taken out', async () => {
    const w = printWorld({ open: [as(7321), as(7324)], decide: decideParcel })
    await print(w)
    swap(w, 7324, onHold)
    await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    w.advance(3_600_000); await print(w)
    expect([w.row(7321).strip.tracking?.number, words(w, 7321), mark(w, 7324), w.dtdc!.calls.book.at(-1)!.pieces]).toEqual([X2, 'Carries the number. Stays out until staff lift its hold: 7324 (take it out of this parcel).', [{ order: 7321, number: X2 }, true], 2])
  })
  it('stored words (the lead\'s invariant): a page leaves the parcel while a rider held since its slip went is unnamed; the carrier\'s stored words never say it stays out unmarked', async () => {
    const w = printWorld({ open: [as(7321), as(7322), as(7324)], decide: decideParcel })
    await print(w) // 7321 books X1; 7322 and 7324 ride, packed
    const before = words(w, 7321)
    swap(w, 7324, onHold) // reason Other; no printed paper names it yet
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    w.advance(3_600_000); await print(w) // 7322 books its own number: it leaves 7321's parcel
    expect([words(w, 7321), w.row(7324).strip.takenOut ?? null]).toEqual([before, null])
  })
  it('R7.8 unharmed: an older order the slip recorded as held goes from hold with a new order and is never marked; one held since its own slip went is', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7316)], decide: decideParcel })
    await print(w) // 7316 books X1 and brings 7315 from hold
    expect([words(w, 7316), mark(w, 7315)]).toEqual(['Carries the number. Also in this parcel: 7315 (bring it from hold).', [null, true]])
    w.advance(3_600_000); w.state.open.push(as(7319)); await print(w) // a new order rides
    expect([words(w, 7319), mark(w, 7315)]).toEqual(['Goes in 7316\'s parcel, under 7316\'s number. Also in it: 7315.', [null, true]])
  })
  it('a parcel numbered by hand: the rider held since its slip went is taken out of the box by the next paper of the parcel', async () => {
    const gj = order(7401, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }), tirupati = (m: number): SlipOrder => ({ ...order(m), phone: gj.phone, shippingAddress: gj.shippingAddress })
    const w = printWorld({ open: [onHold(tirupati(7401))], decide: decideParcel })
    await print(w) // 7401: HOLD slip
    w.advance(3_600_000); w.state.open.push(tirupati(7402), tirupati(7403)); await print(w) // 7402 carries, 7403 goes in it
    expect(words(w, 7403)).toBe('Goes in 7402\'s parcel. Stays out until staff lift its hold: 7401.')
    swap(w, 7403, onHold) // held since its slip went
    swap(w, 7401, () => tirupati(7401)); await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'released', by: 'watcher' })
    w.advance(3_600_000)
    expect((await printSlips('staff', null, w.deps)).rows.map(row => row.order_number)).toEqual([7401])
    expect([words(w, 7401), mark(w, 7403)]).toEqual(['Goes in 7402\'s parcel. Stays out until staff lift its hold: 7403 (take it out of 7402\'s parcel).', [{ order: 7402, number: null }, true]])
  })
  it('a held order pointed at a new parcel while held (R7.9) was never in its box: it stays out plainly, unmarked', async () => {
    const w = printWorld({ open: [as(7321), onHold(as(7322))], decide: decideParcel })
    await print(w) // 7321 books X1; 7322: HOLD slip
    expect([words(w, 7321), mark(w, 7322)]).toEqual(['Carries the number. Stays out: 7322 (on hold).', [null, true]])
    swap(w, 7321, lines); await w.store.queuePage({ orderId: gid(7321), orderNumber: 7321, kind: 'added', by: 'watcher' })
    w.advance(60_000); await print(w)
    expect([words(w, 7321), w.row(7322).strip.takenOut ?? null]).toEqual(['Carries the number. Stays out: 7322 (on hold).', null])
  })
})

describe('item F: a rider\'s own courier change makes it the carrier of a parcel of its own', () => {
  /** 7321 books X1; 7322 and 7323 ride; the owner changes 7322's courier; one request prints its page. */
  const change = async (courier: SlipCarrier, gone = false) => {
    const w = printWorld({ open: [as(7321), as(7322), as(7323)], decide: decideParcel })
    await print(w)
    if (gone) { w.state.open = w.state.open.filter(o => num(o.name) !== 7321); cancelled(w, 7321) }
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'courier', detail: { courier }, by: 'owner' })
    w.advance(3_600_000); expect((await print(w)).rows.map(row => row.order_number)).toEqual([7322])
    return w
  }
  it('booked: 7322 carries X2 alone, no ride, nobody in its `with`; 7321\'s stored words drop it, its `with` is left as printed', async () => {
    const w = await change('DTDC')
    expect(w.row(7322).strip).toMatchObject({ tracking: { number: X2 }, with: [], heldWith: [], words: 'Carries the number. 7322 no longer travels with 7321: move it out of 7321\'s parcel into this one.' })
    expect([w.row(7322).strip.ridesOn ?? null, words(w, 7321), w.row(7321).strip.with.map(item => item.number)]).toEqual([null, 'Carries the number. Also in this parcel: 7323.', [7322, 7323]])
  })
  it('by hand (India Post): its own parcel numbered by hand, its own row on the hand list', async () => {
    const w = await change('Speed Post')
    expect(w.row(7322).strip).toMatchObject({ carrier: 'Speed Post', with: [], heldWith: [], words: 'Carries the parcel. 7322 no longer travels with 7321: move it out of 7321\'s parcel into this one.' })
    expect([w.row(7322).strip.ridesOn ?? null, words(w, 7321)]).toEqual([null, 'Carries the number. Also in this parcel: 7323.'])
    expect(handRows(w.state.open, rows(w), [...w.state.pages.values()], w.state.now).map(row => [row.orderName, row.courier, row.travelsWith])).toEqual([['Qimati7322', 'India Post', []]])
  })
  it('its old carrier no longer open (left, or cancelled): the conditional sentence', async () => {
    const w = await change('DTDC', true)
    expect(words(w, 7322)).toBe('Carries the number. 7322 no longer travels with 7321. If its pieces are still in 7321\'s parcel, move them into this one.')
  })
})
