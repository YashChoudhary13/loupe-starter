import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { scanParcel, type ScanOutcome } from '@/lib/dispatch/scan'
import { partnerLine } from '@/lib/dispatch/scan-plan'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { holdList } from '@/lib/flow/hold-list'
import { toOrder, type RawOrder } from '@/lib/shopify/slip-orders'
import { handRows, paperTravellers } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { holdReason, num, plan } from '@/lib/slips/plan'
import { printSlips, samePerson } from '@/lib/slips/print'
import { strip as paperStrip } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { gid, order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/**
 * The club words written at print (the lead's ruling and approval of 7 Dec 2026 on flow-c's twin finding B), in flow-c's
 * nine club cases of its twin run on 52c5f70 and the in-between case, through the print queue with C's own
 * `decideParcel`. Each booked case is then scanned with A's live scan as it stands, twice: (a) on the rows this build
 * writes, and (b) on the same rows with the lists a print before this change wrote (`with` and `heldWith` from the
 * packing-list grouping: every open order of the person when its slip printed, the held ones in `heldWith`; no words).
 * Then the parcels Loupe does not book, read with F's rule. Invented orders only.
 */
type World = ReturnType<typeof printWorld>
type Lists = Pick<SlipStrip, 'with' | 'heldWith'>
const P = 7315 // the one customer of a case (R0)
const as = (m: number, changes: Partial<SlipOrder> = {}) => sameAs(P, m, changes)
const fo = (o: SlipOrder, status: string, holdReasons: string[] = [], holdCodes: string[] = []) => [{ id: `fo${num(o.name)}`, status, holdReasons, holdCodes }]
const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: fo(o, 'ON_HOLD', ['other'], ['OTHER']) })
const packing = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: fo(o, 'IN_PROGRESS') })
const swap = (w: World, n: number, change: (o: SlipOrder) => SlipOrder) => { w.state.open = w.state.open.map(o => (num(o.name) === n ? change(o) : o)) }

/** One print request (the button), remembering the lists the code before this change stored for every page it printed
 * (the packing-list lines of that moment), and marking the printed orders In progress, as Shopify would read them next. */
async function print(w: World, old = new Map<number, Lists>()) {
  const planned = new Map(samePerson(plan(w.state.open, () => true), w.state.open).map(row => [num(row.order.name), { with: row.strip.with, heldWith: row.strip.heldWith }]))
  const outcome = await printSlips('staff', null, w.deps)
  for (const row of outcome.rows) if (planned.has(row.order_number)) old.set(row.order_number, planned.get(row.order_number)!)
  for (const row of outcome.rows) if (!holdReason(w.state.open.find(o => o.id === row.order_id)!)) swap(w, row.order_number, packing)
  return outcome
}
const rows = (w: World): SlipPrintRow[] => [...w.state.rows.values()].map(row => structuredClone(row))
/** (b): the same rows as a print before this change left them. */
const before = (w: World, old: Map<number, Lists>): SlipPrintRow[] => rows(w).map(row => {
  const strip: SlipStrip = { ...row.strip, ...(old.get(row.order_number) ?? {}) }
  delete strip.words
  return { ...row, strip }
})
/** The watcher's cancel of the carrying order's number (R4.1, R3.8, R5.3): off the row, into its cancelled list. */
const cancelled = (w: World, n: number) => { const t = w.row(n).strip.tracking!; w.row(n).strip = { ...w.row(n).strip, tracking: { ...t, number: '', cancelled: [t.number] } } }
/** The strip as the paper reads it (`render.ts`), tags out. */
const paper = (row: SlipPrintRow) => paperStrip(row.mark, row.strip).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/\s+/g, ' ').trim()
const words = (w: World, n: number) => w.row(n).strip.words

/** A's scan of one number over Shopify as the store has it now; `tap` sends the confirm sheet back; `left`: orders that
 * left the office, fulfilled with a number. */
async function scan(w: World, number: string, stored: SlipPrintRow[], tap = false, left: [SlipOrder, string][] = []) {
  const detail = (o: SlipOrder) => ({ phone: o.phone, financialStatus: o.financialStatus, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null } })
  const shop = scanWorld([...w.state.open.map(o => shopOrder(num(o.name), o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : o.fulfillmentStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'OPEN', detail(o))),
    ...left.map(([o, sent]) => shopOrder(num(o.name), 'CLOSED', { ...detail(o), fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f${o.name}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: sent }] }] }))], stored)
  let out = await scanParcel(number, 'desk', shop.deps)
  const shown = kinds(out)
  if (tap && out.confirm) out = await scanParcel(number, 'desk', shop.deps, out.confirm)
  const sent = [...shop.shop.values()].filter(o => o.fulfillments.some(f => f.tracking.some(t => t.number === number))).map(o => num(o.name)).sort()
  return { out, shown, sent }
}
const kinds = (out: ScanOutcome) => (out.confirm ? out.confirm.lines.map(line => `${num(line.orderId)} ${line.kind}`) : out.lines.map(line => `${num(line.orderName)} ${line.tone}`))
const X1 = 'X9000000001', X2 = 'X9000000002'
const ON_HOLD = 'On hold in Shopify.'

describe('a booked parcel\'s paper is written from C\'s decision, and A\'s scan reads it right, new and old', () => {
  it('1. R3.4 + R7.8: an older held order travels in the new order\'s parcel; the scan releases it at the tap', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old) // 7315: HOLD slip, no parcel of the person yet: no words
    w.advance(3_600_000); w.state.open.push(as(7319))
    await print(w, old)
    expect(w.row(7319).strip).toMatchObject({ with: [{ number: 7315, status: 'HOLD' }], heldWith: [7315], words: 'Carries the number. Also in this parcel: 7315 (bring it from hold).' })
    expect([words(w, 7315), w.row(7315).strip.ridesOn]).toEqual([undefined, { order: 7319, number: X1, courier: 'DTDC' }])
    for (const stored of [rows(w), before(w, old)]) {
      const { shown, sent } = await scan(w, X1, stored, true)
      expect(shown).toEqual(['7319 fulfil', '7315 release']); expect(sent).toEqual([7315, 7319])
    }
  })

  it('2. R3.3 + R7.7: the new order rides on a printed live number; its paper says so', async () => {
    const w = printWorld({ open: [as(7319)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old) // 7319 books X1
    w.advance(86_400_000); w.state.open.push(as(7327))
    await print(w, old)
    expect(w.row(7327).strip).toMatchObject({ ridesOn: { order: 7319, number: X1 }, with: [{ number: 7319, status: 'In progress' }], heldWith: [], words: 'Goes in 7319\'s parcel, under 7319\'s number.' })
    for (const stored of [rows(w), before(w, old)]) {
      const { shown, sent } = await scan(w, X1, stored, true)
      expect(shown).toEqual(['7319 fulfil', '7327 fulfil']); expect(sent).toEqual([7319, 7327])
    }
  })

  it('3. R3.1 + R7.9: a newer held order prints HOLD and stays out; both papers say so', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    expect(w.row(7319).strip).toMatchObject({ with: [], heldWith: [], words: 'Carries the number. Stays out: 7328 (on hold).' })
    expect(w.row(7328)).toMatchObject({ mark: 'CLUB + HOLD', strip: { with: [{ number: 7319, status: 'Unfulfilled' }], words: `${ON_HOLD} Stays out of 7319's parcel until its hold is lifted.` } })
    expect(w.row(7328).strip.tracking?.number ?? '').toBe('')
    const now = await scan(w, X1, rows(w))
    expect([now.out.confirm, now.out.fulfilled, now.sent]).toEqual([undefined, 1, [7319]]) // a plain parcel
    // Before this change 7319's slip named 7328 (HOLD, newer): shown amber, never sent, never a stop (R7.9).
    const was = await scan(w, X1, before(w, old), true)
    expect([was.shown, was.sent]).toEqual([['7319 fulfil', '7328 skip'], [7319]])
  })

  it('4. R3.5: two new orders print together: the older is booked, the newer rides', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    expect(w.row(7321).strip).toMatchObject({ with: [{ number: 7322, status: 'Unfulfilled' }], heldWith: [], words: 'Carries the number. Also in this parcel: 7322.' })
    expect(w.row(7322).strip).toMatchObject({ ridesOn: { order: 7321, number: X1 }, with: [{ number: 7321, status: 'Unfulfilled' }], words: 'Goes in 7321\'s parcel, under 7321\'s number.' })
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati7321', pieces: 4 })])
    for (const stored of [rows(w), before(w, old)]) expect((await scan(w, X1, stored, true)).sent).toEqual([7321, 7322])
  })

  it('5. R7.9: a rider put on hold after its slip printed: red, take its items out, the carrier goes alone', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    swap(w, 7322, onHold)
    // A new order riding on 7321 now: 7322 rides there too but is held, and 7321's slip never recorded it as held.
    w.advance(3_600_000); w.state.open.push(as(7323))
    await print(w, old)
    expect(words(w, 7323)).toBe('Goes in 7321\'s parcel, under 7321\'s number. Stays out: 7322 (on hold).')
    for (const stored of [rows(w), before(w, old)]) {
      const { shown, sent } = await scan(w, X1, stored, true)
      expect(shown).toEqual(['7321 fulfil', '7322 out', '7323 fulfil']); expect(sent).toEqual([7321, 7323])
    }
  })

  it('R7.7, R7.9: a held order riding on the carrier that its slip never recorded as held stays out, as the scan takes it out', async () => {
    const carrier = packing(as(7321)), released = onHold(as(7318)), X0 = 'X1000000001'
    const w = printWorld({ open: [released, carrier, as(7323)], decide: decideParcel })
    seedRow(w, carrier, { carrier: 'DTDC', tracking: { number: X0, addressKey: addressKey(carrier), courier: 'DTDC', ref: 'Qimati7321' } }, new Date(T0.getTime() - 3_600_000).toISOString())
    seedRow(w, released, { carrier: 'DTDC', ridesOn: { order: 7321, number: X0, courier: 'DTDC' } }, T0.toISOString(), 'CLUB') // rode once released (R4.5), held again since
    await print(w)
    expect(words(w, 7323)).toBe('Goes in 7321\'s parcel, under 7321\'s number. Stays out: 7318 (on hold).')
    expect((await scan(w, X0, rows(w))).shown).toEqual(['7321 fulfil', '7318 out', '7323 fulfil'])
  })

  it('R3.7: two older live numbers: the new order rides on the oldest, and its slip moves the cancelled number\'s parcel', async () => {
    const X0 = 'X1000000001', X5 = 'X1000000005', first = packing(as(7300)), second = packing(as(7310)), rider = packing(as(7312))
    const w = printWorld({ open: [first, second, rider, as(7320)], decide: decideParcel })
    const at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, first, { carrier: 'DTDC', tracking: { number: X0, addressKey: addressKey(first), courier: 'DTDC', ref: 'Qimati7300' } }, at)
    seedRow(w, second, { carrier: 'DTDC', tracking: { number: X5, addressKey: addressKey(second), courier: 'DTDC', ref: 'Qimati7310' } }, at)
    seedRow(w, rider, { carrier: 'DTDC', ridesOn: { order: 7310, number: X5, courier: 'DTDC' } }, at, 'CLUB')
    await print(w)
    expect(w.state.cancels.map(c => c.number)).toEqual([X5])
    expect(w.row(7320).strip).toMatchObject({ ridesOn: { order: 7300, number: X0 }, heldWith: [],
      words: 'Goes in 7300\'s parcel, under 7300\'s number. Also in it: 7310 (its own number is cancelled: move its parcel into this one), 7312 (its own number is cancelled: move its parcel into this one).' })
    const { shown, sent } = await scan(w, X0, rows(w), true)
    expect(shown).toEqual(['7300 fulfil', '7310 fulfil', '7312 fulfil', '7320 fulfil']); expect(sent).toEqual([7300, 7310, 7312, 7320])
  })

  it('R7.9: a newer held order riding on a dead number is moved to the new carrier, and its paper says it stays out', async () => {
    const released = as(7322), riding = onHold(as(7326)), X5 = 'X1000000005', at = new Date(T0.getTime() - 3_600_000).toISOString()
    const w = printWorld({ open: [released, riding], decide: decideParcel }) // 7325, the carrier 7326 rode on, was cancelled
    seedRow(w, released, { carrier: 'DTDC' }, at, 'HOLD')
    seedRow(w, riding, { carrier: 'DTDC', ridesOn: { order: 7325, number: X5, courier: 'DTDC' } }, at, 'CLUB')
    await w.store.queuePage({ orderId: gid(7322), orderNumber: 7322, kind: 'released', by: 'watcher' }) // 7322's hold was lifted (R4.5)
    await print(w)
    expect(w.row(7322).strip).toMatchObject({ with: [], heldWith: [], words: 'Carries the number. Stays out: 7326 (on hold).' })
    expect([w.row(7326).strip.ridesOn?.order, w.dtdc!.calls.book[0].pieces]).toEqual([7322, 2]) // pointed at the live number, not counted
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7322])
  })

  it('6. R0, R3.11: the same customer at another address: each order books and goes alone, no words', async () => {
    const a = order(7323), b = order(7324, { phone: a.phone }, { name: a.shippingAddress!.name, address1: '99 Other Lane' })
    const w = printWorld({ open: [a, b], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    for (const n of [7323, 7324]) expect([w.row(n).mark, w.row(n).strip.with, words(w, n)]).toEqual(['PACK', [], undefined])
    for (const stored of [rows(w), before(w, old)]) {
      expect((await scan(w, X1, stored)).sent).toEqual([7323]); expect((await scan(w, X2, stored)).sent).toEqual([7324])
    }
  })

  it('7. section 3: a Tirupati club is never decided or booked; F\'s rule finds no parcel together, so no words', async () => {
    const gj = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }, first = order(7316, {}, gj)
    const w = printWorld({ open: [first], decide: decideParcel })
    await print(w)
    w.state.open.push({ ...order(7320), phone: first.phone, shippingAddress: first.shippingAddress })
    await print(w)
    expect(w.row(7320)).toMatchObject({ mark: 'CLUB', strip: { carrier: 'Tirupati', with: [{ number: 7316, status: 'In progress' }], detail: 'same customer: 7316 (in progress)' } })
    expect([w.dtdc!.calls.book, w.row(7320).strip.ridesOn, words(w, 7320)]).toEqual([[], undefined, undefined])
  })

  it('8. R3.8, R4.1, R7.2, R3.4, R7.8: the carrier held after print; the new order books, the held carrier and its rider travel', async () => {
    const w = printWorld({ open: [as(7325), as(7326)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old) // 7325 books X1, 7326 rides
    swap(w, 7325, onHold); cancelled(w, 7325)
    w.advance(7_200_000); w.state.open.push(as(7336))
    await print(w, old)
    expect(w.row(7336).strip).toMatchObject({ with: [{ number: 7325, status: 'HOLD' }, { number: 7326, status: 'In progress' }], heldWith: [7325], words: 'Carries the number. Also in this parcel: 7325 (bring it from hold), 7326.' })
    expect([w.row(7325).strip.ridesOn?.number, w.row(7326).strip.ridesOn?.number]).toEqual([X2, X2])
    for (const stored of [rows(w), before(w, old)]) {
      const gone = await scan(w, X1, stored)
      expect([gone.out.title, gone.out.lines[0].say]).toEqual(['Stop', `It was Qimati7325's number. Qimati7325 now travels with Qimati7336 (${X2}).`])
      const { shown, sent } = await scan(w, X2, stored, true)
      expect(shown).toEqual(['7336 fulfil', '7325 release', '7326 fulfil']); expect(sent).toEqual([7325, 7326, 7336])
    }
  })

  it('9. R1.3, R7.7: an older order no longer fully paid is never named, neither going nor staying', async () => {
    const w = printWorld({ open: [as(7319)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    swap(w, 7319, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' })); cancelled(w, 7319)
    w.state.open.push(as(7323))
    await print(w, old)
    expect([w.row(7323).mark, w.row(7323).strip.with, words(w, 7323)]).toEqual(['PACK', [], undefined])
    for (const stored of [rows(w), before(w, old)]) {
      expect((await scan(w, X2, stored)).sent).toEqual([7323])
      expect((await scan(w, X1, stored)).out.lines[0].say).toBe('It was Qimati7319\'s number.')
    }
  })

  it('the in-between case: an order held after the carrier printed is not its partner (R7.7) and stays out on the rider\'s paper', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7319)], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old) // 7315 HOLD, 7319 books X1 and 7315 travels in it
    w.advance(7_200_000); w.state.open.push(onHold(as(7325)))
    await print(w, old) // 7325: HOLD slip, placed after 7319 printed
    expect(words(w, 7325)).toBe(`${ON_HOLD} Stays out of 7319's parcel until its hold is lifted.`)
    w.advance(7_200_000); w.state.open.push(as(7327))
    await print(w, old)
    // 7315 went into 7319's parcel when 7319's slip printed, which told its packer: a fact here, never a second errand (flow-c).
    expect(w.row(7327).strip).toMatchObject({ ridesOn: { order: 7319, number: X1 }, with: [{ number: 7319, status: 'In progress' }, { number: 7315, status: 'HOLD' }], heldWith: [],
      words: 'Goes in 7319\'s parcel, under 7319\'s number. Also in it: 7315. Stays out: 7325 (on hold).' })
    expect(paper(w.row(7327))).toBe('CLUB → 7319 In progress 7315 HOLD Goes in 7319\'s parcel, under 7319\'s number. Also in it: 7315. Stays out: 7325 (on hold).')
    for (const stored of [rows(w), before(w, old)]) {
      const { shown, sent } = await scan(w, X1, stored, true)
      expect(shown).toEqual(['7319 fulfil', '7315 release', '7327 fulfil']); expect(sent).toEqual([7315, 7319, 7327]) // never 7325
    }
  })

  it('(b) with the scan\'s claim fix: a newer held order an old slip named, released after that parcel left, scans on its own number', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old) // 7319 books X1; 7328 prints HOLD (the old code listed it on 7319's slip)
    const carrier = w.state.open.find(o => num(o.name) === 7319)!
    w.state.open = [as(7328)] // 7319 left; staff lifted 7328's hold
    await w.store.queuePage({ orderId: gid(7328), orderNumber: 7328, kind: 'released', by: 'watcher' })
    w.advance(86_400_000)
    await print(w, old)
    expect([w.row(7328).strip.tracking?.number, old.get(7319)?.with]).toEqual([X2, [{ number: 7328, status: 'HOLD' }]])
    for (const stored of [rows(w), before(w, old)]) expect((await scan(w, X2, stored, true, [[carrier, X1]])).sent).toEqual([7328])
  })

  it('a carrier with an older held order that goes and a newer one that stays: the plan\'s exact words, on paper', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7319), onHold(as(7328)))
    await print(w)
    expect(paper(w.row(7319))).toBe('CLUB → 7315 HOLD Carries the number. Also in this parcel: 7315 (bring it from hold). Stays out: 7328 (on hold).')
    expect(paper(w.row(7328))).toBe(`CLUB + HOLD → 7315 HOLD 7319 Unfulfilled ${ON_HOLD} Stays out of 7319's parcel until its hold is lifted.`)
  })
})

describe('a parcel Loupe does not book: lists as today, words from F\'s rule, a held order always stays out', () => {
  const slipsOf = (w: World) => rows(w).map(row => ({ ...row, strip: row.strip }))
  it('a Tirupati club with an older held order: the paper says it stays out, the hand list shows it under held', async () => {
    const gj = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }, held = onHold(order(7315, {}, gj))
    const same = (m: number) => ({ ...order(m), phone: held.phone, shippingAddress: held.shippingAddress })
    const w = printWorld({ open: [held], decide: decideParcel })
    await print(w) // 7315: HOLD slip, Tirupati
    w.advance(3_600_000); w.state.open.push(same(7320), onHold(same(7325)))
    await print(w)
    expect(w.row(7320).strip).toMatchObject({ carrier: 'Tirupati', with: [{ number: 7315, status: 'HOLD' }, { number: 7325, status: 'HOLD' }], heldWith: [7315, 7325],
      words: 'Carries the parcel. Stay out until staff lift their holds: 7315, 7325.' })
    expect(words(w, 7325)).toBe(`${ON_HOLD} Stays out of 7320's parcel until staff lift its hold.`)
    expect(w.dtdc!.calls.book).toEqual([])
    const pages = [...w.state.pages.values()]
    expect(handRows(w.state.open, slipsOf(w), pages, w.state.now).map(row => [row.orderName, row.courier, row.travelsWith, row.held]))
      .toEqual([['Qimati7320', 'Tirupati', [], ['Qimati7315', 'Qimati7325']]])
  })

  it('a D-tracking club of two clear orders: the carrier and the member read as F\'s rule pairs them', async () => {
    const dl = { city: 'New Delhi', provinceCode: 'DL', zip: '110001' }, first = order(7321, {}, dl)
    const w = printWorld({ open: [first, { ...order(7322), phone: first.phone, shippingAddress: first.shippingAddress }], decide: decideParcel })
    await print(w)
    expect([w.row(7321).strip.dTracking, words(w, 7321), words(w, 7322)]).toEqual([true, 'Carries the parcel. Also in this parcel: 7322.', 'Goes in 7321\'s parcel.'])
    const slips = slipsOf(w), slip = (n: number) => slips.find(row => row.order_number === n)!
    expect([paperTravellers(slip(7321), slips).map(row => row.order_number), paperTravellers(slip(7322), slips)]).toEqual([[7322], []])
    expect(handRows(w.state.open, slips, [...w.state.pages.values()], w.state.now).map(row => [row.orderName, row.travelsWith])).toEqual([['Qimati7321', ['Qimati7322']]])
    expect(w.dtdc!.calls.book).toEqual([])
  })
})

describe('a page that decides nothing never rewrites the parcel\'s lines; the words name only paid orders', () => {
  it('a first slip a stopped request booked prints with the parcel\'s lines, not the packing-list grouping', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel })
    w.state.crashOnPrint = true
    await expect(printSlips('staff', null, w.deps)).rejects.toThrow('the server stopped') // booked, never on paper
    w.state.crashOnPrint = false; w.advance(6 * 60_000)
    await printSlips('staff', null, w.deps) // the page taken over: its number stands, nothing decided again
    expect(w.dtdc!.calls.book).toHaveLength(1)
    expect(w.row(7319).strip).toMatchObject({ with: [], heldWith: [], words: 'Carries the number. Stays out: 7328 (on hold).', tracking: { number: X1 } })
  })

  it('an edit\'s added items print with the lines and words the parcel already has', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel })
    await print(w)
    swap(w, 7319, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await w.store.queuePage({ orderId: gid(7319), orderNumber: 7319, kind: 'added', by: 'watcher' })
    const outcome = await printSlips('staff', null, w.deps)
    expect(outcome.rows.map(row => row.page?.kind)).toEqual(['added'])
    expect(w.row(7319).strip).toMatchObject({ with: [], heldWith: [], words: 'Carries the number. Stays out: 7328 (on hold).' })
  })

  it('a booking adopted after a lost answer (Delhivery, point 22) carries the parcel\'s lines too', async () => {
    const dl = (m: number) => ({ ...order(m), phone: '+91 98765 00001', shippingAddress: order(7319).shippingAddress })
    const w = printWorld({ open: [dl(7319), onHold(dl(7328))], delhivery: { book: [new CourierError('unknown', 'timeout', 'NO_ANSWER')] }, delhiveryPhones: ['919876500001'], decide: decideParcel })
    await printSlips('staff', null, w.deps)
    expect(w.pagesOf(7319)[0]).toMatchObject({ state: 'red', booking_ref: 'Qimati7319-L' })
    w.delhivery!.answers.references['Qimati7319-L'] = '53190000000777'; w.advance(5 * 60_000)
    await printSlips('staff', null, w.deps)
    expect(w.row(7319).strip).toMatchObject({ with: [], heldWith: [], words: 'Carries the number. Stays out: 7328 (on hold).', tracking: { number: '53190000000777' } })
  })

  it('a refusal that moves a decided parcel to India Post prints it with the packing-list lines and the parcel words', async () => {
    const w = printWorld({ open: [onHold(as(7315)), as(7319), onHold(as(7328))], decide: decideParcel, dtdc: { book: [new CourierError('order', 'DTDC refused this parcel: pincode not served', 'WRONG_INPUT')] }, delhiveryServes: false })
    await print(w)
    expect(w.row(7319).strip).toMatchObject({ carrier: 'Speed Post', with: [{ number: 7315, status: 'HOLD' }, { number: 7328, status: 'HOLD' }], heldWith: [7315, 7328], words: 'Carries the parcel. Stay out until staff lift their holds: 7315, 7328.' })
    expect(w.row(7315).strip.ridesOn).toBeUndefined()
  })

  it('a held order not fully paid is never named as staying out (R1.3; owner: never one with a balance due)', async () => {
    const w = printWorld({ open: [as(7319), { ...onHold(as(7328)), financialStatus: 'PARTIALLY_PAID' }, onHold(as(7330))], decide: decideParcel })
    await printSlips('staff', null, w.deps)
    expect(words(w, 7319)).toBe('Carries the number. Stays out: 7330 (on hold).')
  })
})

describe('an older held order travels only when A\'s scan would send it (review-c; lead: one may-travel rule, R3.4 with R7.8)', () => {
  type RawFo = RawOrder['fulfillmentOrders']['nodes'][number]
  /** One Shopify answer for 7315, read the way the print reads it (`toOrder`) and the way the scan reads it
   * (`readDispatchOrder` keeps each hold's id and reason), so the two rules meet on the same data. */
  const shopify = (status: string, fos: Omit<RawFo, 'id'>[], changes: { note?: string; tags?: string[] } = {}) => {
    const base = as(7315), a = base.shippingAddress!
    const nodes: RawFo[] = fos.map((fo, i) => ({ ...fo, id: `fo7315-${i}` }))
    const print = toOrder({ id: base.id, name: base.name, createdAt: base.createdAt, cancelledAt: null, note: changes.note ?? null, tags: changes.tags ?? [], email: null, phone: base.phone,
      displayFinancialStatus: 'PAID', displayFulfillmentStatus: status, currentTotalPriceSet: { shopMoney: { amount: '1000' } }, customer: null, billingAddress: null,
      shippingAddress: { name: a.name, phone: a.phone, address1: a.address1, address2: a.address2, city: a.city, provinceCode: a.provinceCode, zip: a.zip, country: a.country, countryCodeV2: 'IN' },
      fulfillmentOrders: { nodes }, lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ title: 'Ring', variantTitle: null, sku: 'RS7315', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, image: null }] } })
    const scan: DispatchOrderDetail = shopOrder(7315, 'OPEN', { phone: base.phone, note: changes.note ?? null, tags: changes.tags ?? [], fulfillmentStatus: status, shippingAddress: { ...a, address2: a.address2 ?? null, provinceCode: a.provinceCode ?? null },
      fulfillmentOrders: nodes.map(fo => ({ id: fo.id, status: fo.status, canFulfil: fo.status === 'OPEN' || fo.status === 'IN_PROGRESS', remaining: 2, locationId: 'loc1', complete: true, holds: (fo.fulfillmentHolds ?? []).map((hold, i) => ({ id: `${fo.id}-h${i}`, reason: hold.reason })) })) })
    return { print, scan }
  }
  const hold = (...reasons: string[]) => ({ status: 'ON_HOLD', fulfillmentHolds: reasons.map(reason => ({ reason, reasonNotes: null })) })
  const cases: [string, ReturnType<typeof shopify>, boolean][] = [
    ['Other', shopify('ON_HOLD', [hold('OTHER')]), true],
    ['Other with a typed note', shopify('ON_HOLD', [{ status: 'ON_HOLD', fulfillmentHolds: [{ reason: 'OTHER', reasonNotes: 'customer asked to wait' }] }]), true],
    ['incorrect address', shopify('ON_HOLD', [hold('INCORRECT_ADDRESS')]), false],
    ['high risk of fraud', shopify('ON_HOLD', [hold('HIGH_RISK_OF_FRAUD')]), false],
    ['reasons not read', shopify('ON_HOLD', [{ status: 'ON_HOLD', fulfillmentHolds: null }]), false],
    ['on hold, its fulfilment orders not read', shopify('ON_HOLD', []), false],
    ['scheduled in Shopify', shopify('SCHEDULED', [{ status: 'SCHEDULED', fulfillmentHolds: [] }]), false],
    ['a note word only', shopify('UNFULFILLED', [{ status: 'OPEN', fulfillmentHolds: [] }], { note: 'hold till Monday' }), true],
    ['a tag only', shopify('UNFULFILLED', [{ status: 'OPEN', fulfillmentHolds: [] }], { tags: ['hold'] }), true],
    ['Other, and another reason on a second fulfilment order', shopify('ON_HOLD', [hold('OTHER'), hold('INVENTORY_OUT_OF_STOCK')]), false],
  ]
  it('a rider\'s slip names an older held order its carrier recorded as staying out when the scan would take it out (a slip printed before)', async () => {
    const carrier = packing(as(7319)), wrong = { ...as(7315), fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7315', status: 'ON_HOLD', holdReasons: ['incorrect address'], holdCodes: ['INCORRECT_ADDRESS'] }] }
    const w = printWorld({ open: [wrong, carrier, as(7327)], decide: decideParcel }), at = new Date(T0.getTime() - 3_600_000).toISOString()
    seedRow(w, wrong, { carrier: 'DTDC' }, at, 'HOLD')
    seedRow(w, carrier, { carrier: 'DTDC', with: [{ number: 7315, status: 'HOLD' }], heldWith: [7315], tracking: { number: 'X1000000001', addressKey: addressKey(carrier), courier: 'DTDC', ref: 'Qimati7319' } }, at, 'CLUB')
    await print(w)
    expect(words(w, 7327)).toBe('Goes in 7319\'s parcel, under 7319\'s number. Stays out: 7315 (on hold).')
  })

  for (const [name, order7315, goes] of cases) {
    it(`${name}: ${goes ? 'brought from hold and released at the scan' : 'stays out, and the scan never meets it'}`, async () => {
      const w = printWorld({ open: [order7315.print], decide: decideParcel })
      await print(w) // 7315's HOLD slip
      w.advance(3_600_000); w.state.open.push(as(7319))
      await print(w)
      expect(words(w, 7319)).toBe(goes ? 'Carries the number. Also in this parcel: 7315 (bring it from hold).' : 'Carries the number. Stays out: 7315 (on hold).')
      expect([w.row(7319).strip.heldWith, w.row(7315).strip.ridesOn?.order, w.dtdc!.calls.book[0].pieces]).toEqual(goes ? [[7315], 7319, 4] : [[], undefined, 2])
      // The scan's own verdict on 7315 had the paper put it in, held at print and older: the paper brings it exactly then.
      const line = partnerLine(order7315.scan, X1, 'DTDC', { heldAtPrint: true, older: true, parcelAddress: addressKey(order7315.scan) })
      expect(['release', 'lifted'].includes(line.kind)).toBe(goes)
      const shop = scanWorld([shopOrder(7319, 'IN_PROGRESS', { phone: as(7319).phone, shippingAddress: { ...as(7319).shippingAddress!, address2: null, provinceCode: 'MH' } }), order7315.scan], rows(w))
      const first = await scanParcel(X1, 'desk', shop.deps), out = first.confirm ? await scanParcel(X1, 'desk', shop.deps, first.confirm) : first
      expect(kinds(first)).toEqual(goes ? ['7319 fulfil', `7315 ${line.kind}`] : ['7319 green']) // staying out, 7319 is a plain parcel: sent on the scan
      expect([...shop.shop.values()].filter(o => o.fulfillments.length).map(o => num(o.name)).sort()).toEqual(goes ? [7315, 7319] : [7319])
      expect(out.lines.some(l => num(l.orderName) === 7315 && l.tone === 'red')).toBe(false) // never "take its items out" of a parcel it was never put in
      // R4.7: an order that goes leaves the hold list; one that stays out is on it.
      const slips = rows(w).map(row => ({ orderId: row.order_id, orderNumber: row.order_number, mark: row.mark, strip: row.strip, heldAt: (row as { held_at?: string | null }).held_at ?? null }))
      expect(holdList('2026-12-07', w.state.open, slips).map(row => row.orderName)).toEqual(goes ? [] : ['Qimati7315'])
    })
  }
})
