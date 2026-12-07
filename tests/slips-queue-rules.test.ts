import { describe, expect, it, vi } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { scanParcel } from '@/lib/dispatch/scan'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { addressHash, slipLines } from '@/lib/flow/numbers'
import { decideParcel, type DecideParcel } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { printSlips, select } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { gid, held, order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/** Design 2.4 as amended on 7 Dec (points 1 to 31): what the print queue owes the club rules (C), the watcher (E), the
 * scan (A), Delhivery (D) and the hold list (G). The club decision here is C's real `decideParcel`. */
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const doc = (outcome: Awaited<ReturnType<typeof printSlips>>) => renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: 't', printedBy: 's', printedAt: outcome.printedAt, backHref: '/' })
const live = (w: ReturnType<typeof printWorld>, n: number) => w.row(n).strip.tracking?.number || null
/** The scan's invariants (point 6): no row both rides and has a live number; no rider is listed in another live slip's `with`. */
function invariants(w: ReturnType<typeof printWorld>) {
  const rows = [...w.state.rows.values()]
  for (const row of rows) {
    if (row.strip.ridesOn) expect(row.strip.tracking?.number || '').toBe('')
    const rides = row.strip.ridesOn
    if (rides) for (const other of rows) if (other.strip.tracking?.number && other.order_number !== rides.order) expect(other.strip.with.map(item => item.number)).not.toContain(row.order_number)
  }
}

describe('points 1, 4 and 7: one person, one claim, one parcel', () => {
  it('two requests at once over one customer\'s two new orders book exactly one number; the newer rides on it', async () => {
    for (let round = 0; round < 6; round++) {
      const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideParcel })
      await Promise.allSettled([print(w), print(w)])
      w.advance(6 * 60_000)
      await print(w).catch(() => undefined) // whatever the first two left (a page the person's other request held) prints now
      expect(w.dtdc!.calls.book).toHaveLength(1)
      expect(live(w, 1)).toBe('X9000000001'); expect(w.row(2).strip.ridesOn).toEqual({ order: 1, number: 'X9000000001', courier: 'DTDC' })
      invariants(w)
    }
  })
  it('a person another request is working on is left alone: the pages go back to the queue unbooked', async () => {
    const w = printWorld({ open: [order(1)], decide: decideParcel })
    w.state.locks.set('held-by-other', 'x')
    w.store.lockPerson = async () => false
    await expect(print(w)).resolves.toMatchObject({ printed: 0, booked: {} })
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'queued', claim_token: null }); expect(w.dtdc!.calls.book).toEqual([])
  })
  it('R3.4 with travellers: the held and number-less older orders ride on the new number; a held newer one is pointed but not counted', async () => {
    const older = held(1, { phone: order(2).phone, shippingAddress: order(2).shippingAddress }), newer = held(3, { phone: order(2).phone, shippingAddress: order(2).shippingAddress })
    const w = printWorld({ open: [older, order(2), newer], decide: decideParcel })
    seedRow(w, older, { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
    seedRow(w, newer, { carrier: 'DTDC', ridesOn: { order: 9, number: 'X0000000009', courier: 'DTDC' } }, T0.toISOString(), 'HOLD')
    await print(w)
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati2', pieces: 4 })]) // 2 + the older held 1; the held newer 3 does not count (R7.9)
    expect(w.row(1).strip.ridesOn).toEqual({ order: 2, number: 'X9000000001', courier: 'DTDC' })
    expect(w.row(3).strip.ridesOn).toEqual({ order: 2, number: 'X9000000001', courier: 'DTDC' })
    invariants(w)
  })
  it('R3.5: orders printing together: the oldest books with the newer one\'s pieces, the newer rides on it', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideParcel })
    await print(w)
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati1', pieces: 4 })]); expect(w.row(2).strip.ridesOn?.number).toBe('X9000000001')
  })
  it('R3.7: two older live numbers: the oldest is kept, the other is cancelled in the step that points its order at the kept one', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3)], decide: decideParcel })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } }, '2026-12-06T05:00:00Z')
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', tracking: { number: 'X1000000002', addressKey: 'k', courier: 'DTDC' } }, '2026-12-06T06:00:00Z')
    await print(w)
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000002', reason: 'club' })])
    expect([2, 3].map(n => w.row(n).strip.ridesOn?.number)).toEqual(['X1000000001', 'X1000000001'])
    invariants(w)
  })
})

describe('point 13: who is in the club group', () => {
  it('a same-person order on India Post, D tracking or another courier is left out; a held one only when its own courier is this one', async () => {
    const decide = vi.fn<DecideParcel>(() => ({ kind: 'book' }))
    const post = { ...sameAs(1, 2), tags: ['india-post'] }, heldPost = { ...held(3, { tags: ['india-post'] }), phone: order(1).phone, shippingAddress: order(1).shippingAddress }
    const heldDtdc = { ...held(4), phone: order(1).phone, shippingAddress: order(1).shippingAddress }
    const w = printWorld({ open: [order(1), post, heldPost, heldDtdc, sameAs(1, 5)], decide })
    seedRow(w, post, { carrier: 'Speed Post' }); seedRow(w, heldPost, {}, T0.toISOString(), 'HOLD'); seedRow(w, heldDtdc, {}, T0.toISOString(), 'HOLD')
    seedRow(w, sameAs(1, 5), { carrier: 'DTDC', dTracking: true })
    await print(w)
    const group = decide.mock.calls.find(call => call[0].number === 1)![1]
    expect(group.map(m => m.number)).toEqual([4])
  })
})

describe('point 2: printedAt counts from the first page that could leave', () => {
  it('a HOLD-only order has none; a released order\'s HOLD slip never counts; a row from before this build counts unless it printed HOLD', async () => {
    const decide = vi.fn<DecideParcel>(() => ({ kind: 'book' }))
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3), sameAs(1, 4)], decide })
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC' }, '2026-12-01T05:00:00Z', 'HOLD')
    seedRow(w, sameAs(1, 3), { carrier: 'DTDC' }, '2026-12-02T05:00:00Z', 'PACK'); w.state.pages.delete('seedpageQimati3') // printed before D192: no pages
    seedRow(w, sameAs(1, 4), { carrier: 'DTDC' }, '2026-12-03T05:00:00Z', 'HOLD'); w.state.pages.delete('seedpageQimati4')
    await print(w)
    const group = decide.mock.calls[0]![1]
    expect(Object.fromEntries(group.map(m => [m.number, m.printedAt]))).toEqual({ 2: null, 3: '2026-12-02T05:00:00Z', 4: null })
    expect(decide.mock.calls[0]![0]).toMatchObject({ number: 1, printedAt: null, printingNow: true })
  })
})

describe('points 6, 12 and 29: riders and live numbers', () => {
  it('a rider booked on its own loses its ridesOn in the same write that gives it its number', async () => {
    const w = printWorld({ open: [order(1)], decide: decideParcel })
    seedRow(w, order(1), { carrier: 'DTDC', ridesOn: { order: 9, number: 'X0000000009', courier: 'DTDC' } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
    const writes: Record<string, unknown>[] = []
    const book = w.store.book
    w.store.book = async input => { writes.push({ tracking: input.tracking, patch: input.patch }); return book(input) }
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    await print(w)
    expect(writes).toEqual([{ tracking: expect.objectContaining({ number: 'X9000000001' }), patch: { ridesOn: null, roll: null } }])
    expect(w.row(1).strip.ridesOn).toBeUndefined(); invariants(w)
  })
  it('an address page cancels the order\'s own number before it is decided, and the order may then ride on its partner', async () => {
    const before = order(1, {}, { address1: 'Old Road' }), now = sameAs(2, 1)
    const w = printWorld({ open: [now, order(2)], decide: decideParcel })
    seedRow(w, before, { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: addressKey(before), courier: 'DTDC', ref: 'Qimati1' } })
    seedRow(w, order(2), { carrier: 'DTDC', tracking: { number: 'X1000000002', addressKey: addressKey(order(2)), courier: 'DTDC', ref: 'Qimati2' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'watcher' })
    await print(w)
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'address' })])
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.row(1).strip.ridesOn).toEqual({ order: 2, number: 'X1000000002', courier: 'DTDC' })
    invariants(w)
  })
  it('the owner\'s courier change moves only the same customer\'s riders, in the booking\'s own statement (point 6, review-b N7)', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2), order(5)], decide: decideParcel })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'], courier: 'DTDC', ref: 'Qimati1' } })
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    seedRow(w, order(5), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } }) // its address changed: another customer now
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    await w.store.queuePage({ orderId: gid(5), orderNumber: 5, kind: 'box', by: 'owner' }) // 5 prints in the same request, so its row is read too
    const book = vi.spyOn(w.store, 'book')
    await print(w)
    expect(book).toHaveBeenCalledWith(expect.objectContaining({ orderId: gid(1), number: 'X9000000001', riders: [gid(2)], rides: { order: 1, number: 'X9000000001', courier: 'DTDC' } }))
    expect(w.row(2).strip.ridesOn?.number).toBe('X9000000001'); expect(w.row(5).strip.ridesOn?.number).toBe('X1000000001')
  })
})

describe('the scan (A) reads what the queue writes', () => {
  const detail = (o: SlipOrder): Partial<DispatchOrderDetail> => ({ phone: o.phone, shippingAddress: { name: o.shippingAddress!.name, phone: o.shippingAddress!.phone, address1: o.shippingAddress!.address1, address2: o.shippingAddress!.address2, city: o.shippingAddress!.city, provinceCode: o.shippingAddress!.provinceCode, zip: o.shippingAddress!.zip, country: o.shippingAddress!.country } })
  it('a rider the queue wrote is found by A\'s rider lookup when its carrying number is scanned, and a number the queue cancelled stops the scan', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3)], decide: decideParcel })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: addressKey(order(1)), courier: 'DTDC' } }, '2026-12-06T05:00:00Z')
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', tracking: { number: 'X1000000002', addressKey: addressKey(order(1)), courier: 'DTDC' } }, '2026-12-06T06:00:00Z')
    await print(w)
    const rows = [1, 2, 3].map(n => w.row(n) as SlipPrintRow)
    const a = scanWorld([1, 2, 3].map(n => shopOrder(n, 'IN_PROGRESS', detail(n === 1 ? order(1) : sameAs(1, n)))), rows)
    const scan = await scanParcel('X1000000001', 'desk', a.deps)
    expect(scan.lines.map(line => line.orderName)).toEqual(['Qimati1', 'Qimati2', 'Qimati3']) // the carrying order, then both riders
    const cancelled = await scanParcel('X1000000002', 'desk', a.deps)
    expect(cancelled).toMatchObject({ tone: 'red', say: 'This number was cancelled. Do not send this parcel with this slip.' })
  })
})

describe('points 8, 9 and 18: club pages and waiting riders', () => {
  it('a club page for a rider that never carried a number books it, and the other riders of the cancelled number follow it', async () => {
    const w = printWorld({ open: [sameAs(1, 2), sameAs(1, 3)], decide: decideParcel })
    for (const n of [2, 3]) seedRow(w, sameAs(1, n), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(2), orderNumber: 2, kind: 'club', by: 'watcher' })
    const outcome = await print(w)
    expect(outcome.booked).toEqual({ Qimati2: 'X9000000001' }); expect(w.dtdc!.calls.book[0]).toMatchObject({ reference: 'Qimati2', pieces: 4 })
    expect(w.row(2).strip.ridesOn).toBeUndefined(); expect(w.row(3).strip.ridesOn).toEqual({ order: 2, number: 'X9000000001', courier: 'DTDC' })
    expect(doc(outcome)).toContain('<div class=topline>Club, new number</div>'); invariants(w)
  })
  it('a club page whose order is held passes to the next rider that is not held, the held one marked held', async () => {
    const w = printWorld({ open: [{ ...held(2), phone: order(1).phone, shippingAddress: order(1).shippingAddress }, sameAs(1, 3)], decide: decideParcel })
    for (const n of [2, 3]) seedRow(w, sameAs(1, n), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(2), orderNumber: 2, kind: 'club', by: 'watcher' })
    await print(w)
    expect(w.pagesOf(2).find(page => page.kind === 'club')).toMatchObject({ state: 'dropped' }); expect(w.row(2).held_at).not.toBeNull()
    expect(w.pagesOf(3).find(page => page.kind === 'club')).toMatchObject({ state: 'queued' })
  })
  it('a rider waiting on a red carrying order is decided again in the request that books it', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideParcel, dtdc: { book: [new CourierError('account', 'down', 'HTTP_503'), new CourierError('account', 'down', 'HTTP_503')] } })
    await print(w)
    expect(w.pagesOf(2)[0]).toMatchObject({ state: 'red', red_kind: 'wait' })
    w.advance(5 * 60_000)
    w.pagesOf(2)[0]!.next_try_at = new Date(T0.getTime() + 60 * 60_000).toISOString() // its own next try is later
    await print(w)
    expect(w.pagesOf(2)[0]!.state).toBe('printed'); expect(w.row(2).strip.ridesOn?.number).toBe('X9000000001')
  })
})

describe('points 15, 16, 17 and 28: what the watcher compares', () => {
  it('a HOLD row has held_at from the statement that records it; a printed release clears it', async () => {
    const w = printWorld({ open: [held(1)] })
    const claimNew = w.store.claimNew
    w.store.claimNew = async (...args) => { const ids = await claimNew(...args); expect(w.row(1).held_at).toBe(T0.toISOString()); return ids }
    await print(w)
    w.state.open = [order(1)]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    await print(w)
    expect(w.row(1).held_at).toBeNull()
  })
  it('address_key and lines are E\'s functions; an added page keeps the address key', async () => {
    const w = printWorld({ open: [order(1)] })
    await print(w)
    expect(w.row(1)).toMatchObject({ address_key: addressHash(order(1)), lines: slipLines(order(1)) })
    const edited = order(1, { lines: [...order(1).lines, { title: 'Anklet', variantTitle: null, sku: 'AK9', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }, { address1: 'Moved Street' })
    w.state.open = [edited]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    await print(w)
    expect(w.row(1).address_key).toBe(addressHash(order(1))); expect(w.row(1).lines).toEqual(slipLines(edited))
  })
  it('an added page is worked out at print: nothing changed drops it; only removed pieces says so on top', async () => {
    const w = printWorld({ open: [order(1)] })
    await print(w)
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', detail: { added: [{ title: 'stale', sku: 'X', quantity: 9 }] }, by: 'watcher' })
    expect(await print(w)).toMatchObject({ printed: 0, dropped: [{ name: 'Qimati1', reason: 'nothing added or removed since the slip printed' }] })
    w.state.open = [order(1, { lines: [{ ...order(1).lines[0]!, unfulfilledQuantity: 1 }] })]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    const html = doc(await print(w))
    expect(html).toContain('<div class=topline>Order edited, removed items</div>'); expect(html).toContain('<b>Removed, do not pack</b>')
  })
  it('one first page per order: a release and an address page waiting together print one page, the other drops', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'watcher' })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.page?.kind)).toEqual(['released']); expect(w.pagesOf(1).find(page => page.kind === 'address')?.state).toBe('dropped')
  })
  it('a second release whose row has no held_at any more drops (point 28)', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    expect(await print(w)).toMatchObject({ printed: 0, dropped: [{ name: 'Qimati1', reason: 'the release already printed' }] })
  })
})

describe('point 27: the paper names only the same person', () => {
  it('two open orders of one account at two addresses print as two plain slips, neither naming the other, and the page lists the pair', async () => {
    const elsewhere = { ...order(2), phone: order(1).phone }
    const w = printWorld({ open: [order(1), elsewhere] })
    const selection = await select(w.deps, null)
    expect(selection.pairs).toEqual([['Qimati1', 'Qimati2']]); expect(selection.rows.map(row => row.mark)).toEqual(['PACK', 'PACK'])
    const outcome = await print(w)
    expect(outcome.rows.map(row => [row.order_name, row.mark, row.strip.with])).toEqual([['Qimati1', 'PACK', []], ['Qimati2', 'PACK', []]])
    expect(w.dtdc!.calls.book).toHaveLength(2)
  })
})

describe('points 19, 22 and 31: Delhivery behind its switch, in its own reference space', () => {
  const dl = (n: number) => order(n, {}, { phone: `+91 98765 0000${n}` })
  const phones = (...ns: number[]) => ns.map(n => `91987650000${n}`)
  it('switch off: a Delhivery order prints naming the courier with no number; nothing is booked and nothing goes red', async () => {
    const w = printWorld({ open: [dl(1)], delhivery: {}, delhiveryPhones: phones(1), delhiveryBooking: false })
    const outcome = await print(w)
    expect(outcome).toMatchObject({ printed: 1, red: [] }); expect(w.delhivery!.calls.book).toEqual([])
    expect(w.row(1).strip.carrier).toBe('Delhivery'); expect(doc(outcome)).toContain('<div class=c>DELHIVERY</div>')
  })
  it('point 38: a taken reference is looked up first, whatever came before; the page\'s own booking is adopted; else it waits on the same reference, never the next', async () => {
    const taken = () => new CourierError('unknown', 'Duplicate order id', 'REFERENCE_TAKEN')
    // A 500 that had saved the booking, then the duplicate on R2.2's try: one booking, adopted, no second reference (review-d).
    const saved = printWorld({ open: [dl(1)], delhivery: { book: [new CourierError('account', 'Delhivery answered 500', 'HTTP_500'), taken()], references: { 'Qimati1-L': '53190000000077' } }, delhiveryPhones: phones(1) })
    await print(saved)
    expect(saved.delhivery!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1-L', 'Qimati1-L']); expect(saved.delhivery!.calls.find).toEqual(['Qimati1-L'])
    expect(live(saved, 1)).toBe('53190000000077'); expect(saved.pagesOf(1)[0]).toMatchObject({ state: 'printed', booked_number: '53190000000077' })
    // Taken and nothing found: red on the same reference, asked again on the red schedule, never -L2.
    const definite = printWorld({ open: [dl(1)], delhivery: { book: [taken(), taken()] }, delhiveryPhones: phones(1) })
    await print(definite)
    expect(definite.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', booking_ref: 'Qimati1-L', next_try_at: expect.any(String) })
    definite.advance(5 * 60_000)
    await print(definite)
    expect(definite.delhivery!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1-L', 'Qimati1-L']); expect(live(definite, 1)).toBeNull()
    const unanswered = printWorld({ open: [dl(1)], delhivery: { book: [new CourierError('unknown', 'timeout', 'NO_ANSWER'), taken()] }, delhiveryPhones: phones(1) })
    await print(unanswered)
    expect(unanswered.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', booking_ref: 'Qimati1-L', next_try_at: expect.any(String) })
    unanswered.advance(5 * 60_000)
    await print(unanswered)
    expect(unanswered.delhivery!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1-L', 'Qimati1-L']) // the same reference, never -L2
    expect(unanswered.pagesOf(1)[0]).toMatchObject({ state: 'red', booking_ref: 'Qimati1-L' })
    unanswered.delhivery!.answers.references['Qimati1-L'] = '53190000000777'
    unanswered.advance(5 * 60_000)
    await print(unanswered)
    expect(live(unanswered, 1)).toBe('53190000000777'); expect(unanswered.delhivery!.calls.book).toHaveLength(2)
  })
  it('a waybill found under the reference is never adopted when the row itself cancelled it', async () => {
    const w = printWorld({ open: [dl(1)], delhivery: { book: [new CourierError('unknown', 'timeout', 'NO_ANSWER')], references: { 'Qimati1-L2': '53190000000555' } }, delhiveryPhones: phones(1) })
    seedRow(w, dl(1), { carrier: 'Delhivery', tracking: { number: '', addressKey: 'k', courier: 'Delhivery', ref: 'Qimati1-L', cancelled: ['53190000000555'] } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    await print(w)
    expect(w.delhivery!.calls.book[0]!.reference).toBe('Qimati1-L2'); expect(live(w, 1)).toBeNull(); expect(w.pagesOf(1).find(page => page.kind === 'released')).toMatchObject({ state: 'red' })
  })
})
