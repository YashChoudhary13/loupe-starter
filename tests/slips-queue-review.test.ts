import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { slipLines } from '@/lib/flow/numbers'
import type { SlipPage } from '@/lib/flow/pages'
import { decideParcel } from '@/lib/slips/club'
import { firstPrintedOf, markRecovered, printSlips } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { SlipOrder } from '@/lib/slips/types'
import { gid, held, order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'

/** review-b's findings on the print queue (rounds 1 to 3) and the lead's rulings after them (points 34, 38, 39). */
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const doc = (outcome: Awaited<ReturnType<typeof printSlips>>) => renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: 't', printedBy: 's', printedAt: outcome.printedAt, backHref: '/' })
const SIX_MIN = 6 * 60_000
/** A page an earlier request was working on when it died: claimed more than 5 minutes ago, with what it had written. */
const stuck = (page: SlipPage, fields: Partial<SlipPage>) => Object.assign(page, { state: 'working', printed_at: null, printed_mark: null, printed_by: null, batch_id: null, claim_token: 'dead', claimed_at: new Date(T0.getTime() - SIX_MIN).toISOString(), ...fields })
const retry = (page: SlipPage) => Object.assign(page, { state: 'queued', red_kind: null, red_reason: null, red_code: null, next_try_at: null, red_since: null, claim_token: null, booking_ref: page.red_kind === 'answer_lost' ? null : page.booking_ref })

describe('hard rule 6 (review-b B2): a booking is recorded only while the page\'s claim is this request\'s', () => {
  it('a request whose claim was taken over never writes its number on the slip: the number is listed cancelled with its cancel queued, and no later print carries it', async () => {
    const w = printWorld({ open: [order(1)] })
    const book = w.dtdc!.book.bind(w.dtdc)
    let slow = true // the first booking is slow enough for another request to take the claim over
    Object.assign(w.dtdc!, { book: async (parcel: Parameters<typeof book>[0]) => { if (slow) Object.assign(w.pagesOf(1)[0]!, { claim_token: 'the request that took it over' }); slow = false; return book(parcel) } })
    await expect(print(w)).resolves.toMatchObject({ printed: 0 })
    expect(w.row(1).strip.tracking).toMatchObject({ number: '', cancelled: ['X9000000001'] })
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X9000000001', reason: 'stale' })]); expect(w.pagesOf(1)[0]!.booked_number).toBeNull()
    // The other request died too: its page comes back, DTDC's lost answer goes to a person, the person presses Retry.
    w.advance(SIX_MIN)
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', booking_ref: 'Qimati1' })
    retry(w.pagesOf(1)[0]!)
    const outcome = await print(w)
    expect(outcome.booked).toEqual({ Qimati1: 'X9000000002' }); expect(doc(outcome)).not.toContain('X9000000001')
  })
  it('the customer\'s claim is renewed before each page; one lost meanwhile leaves the rest to the request that has it', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3)] })
    let claims = 0
    w.store.lockPerson = async () => ++claims === 1
    await print(w)
    expect(w.pagesOf(1)[0]!.state).toBe('printed')
    for (const n of [2, 3]) expect(w.pagesOf(n)[0]).toMatchObject({ state: 'queued', claim_token: null })
    expect(w.dtdc!.calls.book).toHaveLength(1)
  })
})

describe('no paper with a dead number (review-b B4a, B4b)', () => {
  it('a page found with a number that was cancelled since is decided again and books anew, never printed with the cancelled one', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', courier: 'DTDC', ref: 'Qimati1', cancelled: ['X1000000001'] } })
    stuck(w.pagesOf(1)[0]!, { booking_ref: 'Qimati1', booked_number: 'X1000000001' })
    const outcome = await print(w)
    expect(outcome.booked).toEqual({ Qimati1: 'X9000000001' }); expect(w.dtdc!.calls.book[0]!.reference).toBe('Qimati1-2')
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'printed', booked_number: 'X9000000001' }); expect(doc(outcome)).not.toContain('X1000000001')
  })
  it('a HOLD slip never carries a number: one booked before the request died is cancelled, and the slip prints HOLD without it', async () => {
    const w = printWorld({ open: [held(1)] })
    seedRow(w, held(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC', ref: 'Qimati1' } }, T0.toISOString(), 'PACK')
    stuck(w.pagesOf(1)[0]!, { booking_ref: 'Qimati1', booked_number: 'X1000000001' })
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.mark)).toEqual(['HOLD']); expect(doc(outcome)).not.toContain('X1000000001')
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'hold' })]); expect(w.dtdc!.calls.book).toEqual([])
  })
  it('a HOLD slip whose booking was sent without an answer waits on the Waiting list for a person to look it up; Retry prints it, and the release books the next reference', async () => {
    const w = printWorld({ open: [held(1)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'PACK')
    stuck(w.pagesOf(1)[0]!, { booking_ref: 'Qimati1' })
    await expect(print(w)).resolves.toMatchObject({ printed: 0 })
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', next_try_at: null, red_reason: expect.stringMatching(/^DTDC may hold a booking with reference Qimati1 .*Look Qimati1 up .*press Retry: the HOLD slip prints\.$/) })
    expect(w.row(1).strip.tracking).toMatchObject({ number: '', ref: 'Qimati1' })
    retry(w.pagesOf(1)[0]!)
    await expect(print(w)).resolves.toMatchObject({ printed: 1, rows: [expect.objectContaining({ mark: 'HOLD' })] })
    w.state.open = [order(1)]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    await print(w)
    expect(w.dtdc!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1-2'])
  })
})

describe('review-b round 4', () => {
  const dl = (n: number) => order(n, {}, { phone: `+91 98765 0000${n}` })
  const phones = (...ns: number[]) => ns.map(n => `91987650000${n}`)
  it('a stale request whose late Delhivery answer is the waybill the claim holder already adopted cancels nothing', async () => {
    const w = printWorld({ open: [dl(1)], delhivery: { book: ['53190000000751'] }, delhiveryPhones: phones(1) })
    const book = w.delhivery!.book.bind(w.delhivery)
    Object.assign(w.delhivery!, { book: async (parcel: Parameters<typeof book>[0]) => {
      // While Delhivery is slow, another request takes the claim, finds the waybill under the reference, adopts it and prints it.
      Object.assign(w.pagesOf(1)[0]!, { claim_token: 'the request that adopted it', booked_number: '53190000000751' })
      w.row(1).strip = { ...w.row(1).strip, tracking: { number: '53190000000751', ref: 'Qimati1-L', courier: 'Delhivery', addressKey: 'k' } }
      return book(parcel)
    } })
    await print(w)
    expect(w.state.cancels).toEqual([]); expect(w.row(1).strip.tracking).toMatchObject({ number: '53190000000751' }); expect(w.row(1).strip.tracking?.cancelled).toBeUndefined()
  })
  it('after Loupe cancelled the waybill under a reference, the page says it asks again until a person presses Retry', async () => {
    const w = printWorld({ open: [dl(1)], delhivery: { book: [new CourierError('unknown', 'Duplicate order id', 'REFERENCE_TAKEN')], references: { 'Qimati1-L': '53190000000751' } }, delhiveryPhones: phones(1) })
    seedRow(w, dl(1), { carrier: 'Delhivery', tracking: { number: '', addressKey: 'k', courier: 'Delhivery', cancelled: ['53190000000751'] } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    stuck(w.pagesOf(1).find(page => page.kind === 'released')!, { booking_ref: 'Qimati1-L' }) // its own -L booking, cancelled by Loupe as stale
    await print(w)
    expect(w.delhivery!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1-L'])
    expect(w.pagesOf(1).find(page => page.kind === 'released')).toMatchObject({ state: 'red', red_kind: 'answer_lost', red_reason: 'Delhivery still holds Qimati1-L as 53190000000751, a booking Loupe cancelled. Loupe asks again with the same reference until a person presses Retry, which books the next reference.' })
  })
  it('a batch is closed only after every page settled and every In-progress mark was made', async () => {
    const w = printWorld({ open: [order(1), order(2)] })
    const order_: string[] = []
    const settle = w.store.settle, report = w.deps.reportProgress
    w.store.settle = async (page, token, outcome) => { order_.push(`settle ${page.order_number}`); return settle(page, token, outcome) }
    w.deps.reportProgress = async (id, note) => { order_.push('mark'); return report(id, note) }
    const close = w.store.closeBatch
    w.store.closeBatch = async id => { order_.push('close'); return close(id) }
    await print(w)
    expect(order_.at(-1)).toBe('close'); expect(order_.filter(step => step === 'close')).toHaveLength(1); expect(w.state.batches.at(-1)).toMatchObject({ finished: true, count: 2 })
  })
})

describe('the recovery print marks what the first print did not (the lead, after the twin\'s restart proof)', () => {
  const row = (n: number, kind: string, mark: 'PACK' | 'CLUB' | 'HOLD' = 'PACK') => ({ order_id: gid(n), order_name: `Qimati${n}`, mark, page: { kind: kind as never, detail: {}, firstPrinted: null, number: null } })
  it('first slips, releases and added items of open, paid, unheld orders are marked; the rest are left; a refusal is kept for Retry', async () => {
    const reported: string[] = [], stored: Record<string, string> = {}
    const orders = [order(1), order(2, { fulfillmentOrders: [{ id: 'fo2', status: 'IN_PROGRESS', holdReasons: [] }] }), order(3), order(4, { note: 'hold please' }), order(5, { financialStatus: 'PENDING' }), order(6), order(7), order(8)]
    const rows = [row(1, 'slip'), row(2, 'released'), row(3, 'added', 'CLUB'), row(4, 'slip'), row(5, 'slip'), row(6, 'address'), row(7, 'slip', 'HOLD'), row(8, 'slip')]
    const result = await markRecovered(rows, orders, 'office-pc', {
      rows: async () => { throw new Error('Unexpected stop read') },
      reportProgress: async id => { if (id === 'fo8') throw new Error('Shopify refused.'); reported.push(id) },
      setProgress: async (orderId, progress) => { stored[orderId] = progress },
    })
    expect(reported.sort()).toEqual(['fo1', 'fo3'])
    expect(result).toEqual({ marked: ['Qimati1', 'Qimati3'], failed: [{ name: 'Qimati8', error: 'Shopify refused.' }] })
    expect(stored).toEqual({ [gid(1)]: 'marked', [gid(2)]: 'already', [gid(3)]: 'marked', [gid(8)]: 'failed' })
  })
})

describe('Delhivery: adoption, the switch and the second canBook check (review-b N4, N6, round 2 mutant 4)', () => {
  const dl = (n: number, changes: Partial<SlipOrder> = {}) => order(n, changes, { phone: `+91 98765 0000${n}` })
  const phones = (...ns: number[]) => ns.map(n => `91987650000${n}`)
  it('a booking found under a page\'s reference after a stop is adopted, and the travellers the club rules name ride on it', async () => {
    const older = held(1, { phone: dl(2).phone, shippingAddress: dl(2).shippingAddress })
    const w = printWorld({ open: [older, dl(2)], decide: decideParcel, delhivery: { references: { 'Qimati2-L': '53190000000042' } }, delhiveryPhones: phones(2) })
    seedRow(w, older, { carrier: 'Delhivery' }, T0.toISOString(), 'HOLD')
    seedRow(w, dl(2), { carrier: 'Delhivery' })
    stuck(w.pagesOf(2)[0]!, { booking_ref: 'Qimati2-L' })
    await print(w)
    expect(w.delhivery!.calls.book).toEqual([]); expect(w.row(2).strip.tracking?.number).toBe('53190000000042')
    expect(w.row(1).strip.ridesOn).toEqual({ order: 2, number: '53190000000042', courier: 'Delhivery' })
  })
  it('switch off: a page still holding an unanswered reference waits red; a booking found under it is still adopted', async () => {
    const w = printWorld({ open: [dl(1)], delhivery: {}, delhiveryPhones: phones(1), delhiveryBooking: false })
    seedRow(w, dl(1), { carrier: 'Delhivery' })
    stuck(w.pagesOf(1)[0]!, { booking_ref: 'Qimati1-L' })
    await expect(print(w)).resolves.toMatchObject({ printed: 0 })
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', red_code: 'BOOKING_OFF', booking_ref: 'Qimati1-L' }); expect(w.delhivery!.calls.book).toEqual([])
    w.delhivery!.answers.references['Qimati1-L'] = '53190000000099'
    w.advance(SIX_MIN)
    await expect(print(w)).resolves.toMatchObject({ printed: 1, booked: { Qimati1: '53190000000099' } })
  })
  it('switch off: a parcel DTDC refuses for its destination prints DELHIVERY unbooked; Delhivery is never asked', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: [new CourierError('order', 'TAT data not found for destination pincode 400001', 'WRONG_INPUT')] }, delhivery: {}, delhiveryBooking: false })
    await expect(print(w)).resolves.toMatchObject({ printed: 1, booked: {} })
    expect(w.row(1).strip.carrier).toBe('Delhivery'); expect(w.delhivery!.calls.book).toEqual([])
  })
})

describe('point 34\'s added line: our own data never says a courier is down', () => {
  it('three orders the adapter finds incomplete wait red one by one; the fourth still books', async () => {
    const ours = () => new CourierError('account', 'The order has no ten-digit phone. Correct it in Shopify.', 'OUR_DATA')
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3), sameAs(1, 4)], dtdc: { book: [ours(), ours(), ours()] } })
    const outcome = await print(w)
    for (const n of [1, 2, 3]) expect(w.pagesOf(n)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'OUR_DATA' })
    expect(outcome.booked).toEqual({ Qimati4: 'X9000000001' }); expect(w.state.alerts).toEqual([]); expect(w.state.health.get('DTDC')?.down ?? false).toBe(false)
  })
})

describe('point 39: an edit\'s added items are marked In progress when their page prints', () => {
  const ring = { title: 'Anklet', variantTitle: null, sku: 'AK9', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }
  const edited = (fulfillmentOrders: SlipOrder['fulfillmentOrders']) => order(1, { lines: [...order(1).lines, ring], fulfillmentOrders })
  it('a new open fulfilment order the edit made is marked; one Shopify refuses shows as the usual failed mark', async () => {
    const w = printWorld({ open: [edited([{ id: 'fo1', status: 'IN_PROGRESS', holdReasons: [] }, { id: 'fo1-edit', status: 'OPEN', holdReasons: [] }])] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } }, T0.toISOString(), 'PACK', { lines: slipLines(order(1)) })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    await print(w)
    expect(w.state.reported).toEqual(['fo1-edit']); expect(w.row(1).progress).toBe('marked')
    const refused = printWorld({ open: [edited([{ id: 'fo1-edit', status: 'OPEN', holdReasons: [] }])] })
    refused.state.refuseProgress.add('fo1-edit')
    seedRow(refused, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } }, T0.toISOString(), 'PACK', { lines: slipLines(order(1)) })
    await refused.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    await expect(print(refused)).resolves.toMatchObject({ printed: 1, failed: [{ name: 'Qimati1', error: 'Shopify refused.' }] })
  })
  it('lines added to the fulfilment order already In progress need no mark (the other shape Shopify may use)', async () => {
    const w = printWorld({ open: [edited([{ id: 'fo1', status: 'IN_PROGRESS', holdReasons: [] }])] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } }, T0.toISOString(), 'PACK', { lines: slipLines(order(1)) })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    await expect(print(w)).resolves.toMatchObject({ printed: 1, failed: [] })
    expect(w.state.reported).toEqual([]); expect(w.row(1).progress).toBe('already')
  })
})

describe('point 39 for B: a traveller\'s release never prints once the scan fulfilled it', () => {
  it('the "Hold -> In progress" page of an order the scan already fulfilled drops', async () => {
    const sent = { ...held(1), fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo1', status: 'CLOSED', holdReasons: [] }] }
    const w = printWorld({ open: [order(2)], other: [sent] })
    seedRow(w, held(1), { carrier: 'DTDC', ridesOn: { order: 2, number: 'X1000000002', courier: 'DTDC' } }, T0.toISOString(), 'HOLD')
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'staff' })
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.order_name)).not.toContain('Qimati1'); expect(outcome.dropped).toContainEqual({ name: 'Qimati1', reason: 'the order is fulfilled' })
  })
})

describe('what review-b\'s surviving mutants changed (rounds 2 and 3)', () => {
  it('the order\'s other first pages drop once one prints, also one not due in this request', async () => {
    const w = printWorld({ open: [order(1)] })
    await w.store.claimNew('b0', [{ orderId: gid(1), orderName: 'Qimati1', orderNumber: 1, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, windowDay: null }], 'staff')
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'club', by: 'watcher' })
    Object.assign(w.pagesOf(1).find(page => page.kind === 'club')!, { state: 'red', red_kind: 'check', red_since: T0.toISOString(), next_try_at: new Date(T0.getTime() + SIX_MIN).toISOString() })
    await print(w)
    expect(w.pagesOf(1).find(page => page.kind === 'club')).toMatchObject({ state: 'dropped', dropped_reason: 'another first page of Qimati1 printed' })
  })
  it('a page of an order no longer fully paid is dropped, never booked (R1.3)', async () => {
    const w = printWorld({ open: [order(1, { financialStatus: 'PARTIALLY_PAID' })] })
    seedRow(w, order(1), { carrier: 'DTDC' })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'watcher' })
    await expect(print(w)).resolves.toMatchObject({ printed: 0, dropped: [{ name: 'Qimati1', reason: 'payment partially paid' }] })
    expect(w.dtdc!.calls.book).toEqual([])
  })
  it('a page dropped by another hand before its booking is never booked', async () => {
    const w = printWorld({ open: [order(1)] })
    w.store.markPage = async () => false
    await print(w)
    expect(w.dtdc!.calls.book).toEqual([])
  })
  it('a page whose settle is refused stays off the paper', async () => {
    const w = printWorld({ open: [order(1)] })
    const settle = w.store.settle
    w.store.settle = async (page, token, outcome) => (outcome.state === 'printed' ? false : settle(page, token, outcome))
    await expect(print(w)).resolves.toMatchObject({ printed: 0, rows: [] })
  })
  it('an order held by a note word keeps its open fulfilment order and is never marked In progress', async () => {
    const w = printWorld({ open: [order(1, { note: 'please hold, adding pieces' })] })
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.mark)).toEqual(['HOLD']); expect(w.state.reported).toEqual([])
  })
  it('printedAt counts from the first page that could leave: never a HOLD slip; a row before the queue from its own print unless HOLD', () => {
    const page = (printed_at: string, printed_mark: string, state = 'printed') => ({ state, printed_at, printed_mark })
    expect(firstPrintedOf({ mark: 'PACK', printed_at: 't0' }, [page('t1', 'HOLD'), page('t2', 'CLUB'), page('t3', 'PACK')])).toBe('t2')
    expect(firstPrintedOf({ mark: 'HOLD', printed_at: 't0' }, [page('t1', 'CLUB + HOLD'), page('t2', 'PACK', 'red')])).toBeNull()
    expect(firstPrintedOf({ mark: 'PACK', printed_at: 't0' }, [])).toBe('t0'); expect(firstPrintedOf({ mark: 'HOLD', printed_at: 't0' }, [])).toBeNull()
  })
})
