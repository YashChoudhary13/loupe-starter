import { describe, expect, it, vi } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import type { DecideParcel, ParcelDecision } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { NewPageQueued, NoSuchSlip, NothingToPrint, printSlips, reprintOne, retryProgress, RETRY_AFTER_MS, select } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { PrintOutcome } from '@/lib/slips/print'
import type { SlipPrintRow } from '@/lib/slips/types'
import { gid, held, order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'

const account = (code = 'NO_SERIES_AVAILABLE') => new CourierError('account', `DTDC has no X numbers left (${code}).`, code)
const refused = (message = 'TAT data not found for source pincode 302004') => new CourierError('order', `DTDC refused this parcel: ${message}`, 'WRONG_INPUT')
const lostAnswer = () => new CourierError('unknown', 'DTDC did not answer in time. The booking may exist.', 'TIMEOUT')
const doc = (outcome: PrintOutcome) => renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: 't', printedBy: 'staff', printedAt: outcome.printedAt, backHref: '/dispatch/print' })
const print = (world: ReturnType<typeof printWorld>, from: number | null = null) => printSlips('staff', from, world.deps)
const FIVE_MIN = 5 * 60_000

describe('the print queue books and prints (D192)', () => {
  it('books a DTDC parcel with its reference and pieces, prints its number and label, marks it In progress, keeps lines and address', async () => {
    const w = printWorld({ open: [order(1)] })
    const outcome = await print(w)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati1: 'X9000000001' }, red: [], marks: { PACK: 1 } })
    expect(w.dtdc!.calls.book).toEqual([{ reference: 'Qimati1', orders: [expect.objectContaining({ name: 'Qimati1' })], pieces: 2 }])
    expect(w.row(1).strip.tracking).toEqual({ number: 'X9000000001', ref: 'Qimati1', courier: 'DTDC', addressKey: addressKey(order(1)), label: expect.objectContaining({ courier: 'DTDC', org: 'Q01' }) })
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'printed', booked_number: 'X9000000001', batch_id: outcome.batchId })
    expect(w.row(1)).toMatchObject({ progress: 'marked', window_day: '2026-12-07', lines: [{ key: 'RS1|Ring|', title: 'Ring', sku: 'RS1', quantity: 2 }], address_key: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(w.state.reported).toEqual(['fo1'])
    const html = doc(outcome)
    expect(html).toContain('<b>X9000000001</b>'); expect(html).toContain('<b>Q01</b>')
    expect(w.state.events.at(-1)).toMatchObject({ event: 'slips.printed', detail: { printed: 1, booked: { Qimati1: 'X9000000001' } } })
  })
  it('R1.6: a booking that fails does not print: the page goes red, the order is not marked, the slip is not on paper', async () => {
    const w = printWorld({ open: [order(1), order(2)], dtdc: { book: [account(), account()] } })
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.order_name)).toEqual(['Qimati2'])
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'account', red_code: 'NO_SERIES_AVAILABLE', next_try_at: new Date(T0.getTime() + FIVE_MIN).toISOString(), red_since: T0.toISOString(), booking_ref: null })
    expect(w.row(1).strip.tracking).toBeUndefined(); expect(w.state.reported).toEqual(['fo2'])
    expect(doc(outcome)).not.toContain('Qimati1')
  })
  it('R1.9: no courier answered: the page waits red and is tried again; CHECK COURIER is on no paper and no screen text', async () => {
    const w = printWorld({ open: [order(1), order(2, {}, { zip: '400002' })], carriers: { '400001': null } })
    const outcome = await print(w)
    expect(outcome.printed).toBe(1)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_reason: expect.stringContaining('No courier answered for pincode 400001') })
    expect(w.dtdc!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati2'])
    // a slip printed before D192 with CHECK COURIER on its strip reprints without it
    const legacy = renderSlipDocument({ rows: [{ order_id: gid(3), order_name: 'Qimati3', order_number: 3, mark: 'PACK', progress: 'marked', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: null } }], orders: [order(3)], title: 't', printedBy: 's', printedAt: T0.toISOString(), backHref: '/' })
    expect(doc(outcome) + legacy).not.toMatch(/CHECK COURIER/i)
    w.advance(FIVE_MIN)
    w.deps.carrierFor = async () => ({ carrier: 'DTDC', dtdc: 'served', delhivery: 'not asked' })
    expect((await print(w)).booked).toEqual({ Qimati1: 'X9000000002' })
  })
  it('an address with no six-digit pincode waits red with what to correct', async () => {
    const w = printWorld({ open: [order(1, {}, { zip: 'S10 2TN' })] })
    expect((await print(w)).printed).toBe(0)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_reason: expect.stringContaining('no six-digit pincode') })
  })
})

describe('R2: a booking fails', () => {
  it('R2.1: NO_SERIES_AVAILABLE is the account: the order stays DTDC, waits red, one alert goes out, Delhivery is never asked', async () => {
    const w = printWorld({ open: [order(1), order(2)], dtdc: { book: Array.from({ length: 4 }, () => account()) }, delhivery: {} })
    const outcome = await print(w)
    expect(outcome.printed).toBe(0); expect(outcome.red.map(item => item.name)).toEqual(['Qimati1', 'Qimati2'])
    expect([w.row(1).strip.carrier, w.row(2).strip.carrier]).toEqual(['DTDC', 'DTDC']); expect(w.delhivery!.calls.book).toEqual([])
    expect(w.state.alerts).toEqual([expect.objectContaining({ kind: 'courier_down', key: 'courier_down:DTDC:NO_SERIES_AVAILABLE:2026-12-07', orders: [expect.any(Number)] })])
  })
  it('R2.1: a refusal of this one order moves it on: Delhivery where it serves the pincode, then India Post', async () => {
    const toDelhivery = printWorld({ open: [order(1)], dtdc: { book: [refused()] }, delhivery: {} })
    const first = await print(toDelhivery)
    expect(first.booked).toEqual({ Qimati1: '53190000000001' })
    expect(toDelhivery.row(1).strip).toMatchObject({ carrier: 'Delhivery', tracking: { number: '53190000000001', courier: 'Delhivery', ref: 'Qimati1-L' } }) // Delhivery's own reference space (point 22)
    expect(doc(first)).toContain('<div class=c>DELHIVERY</div>')
    const toIndiaPost = printWorld({ open: [order(1)], dtdc: { book: [refused()] }, delhiveryServes: false })
    const second = await print(toIndiaPost)
    expect(second).toMatchObject({ printed: 1, booked: {} }); expect(toIndiaPost.row(1).strip.carrier).toBe('Speed Post'); expect(doc(second)).toContain('<div class=c>INDIA POST</div>')
    const bothRefuse = printWorld({ open: [order(1)], dtdc: { book: [refused()] }, delhivery: { book: [new CourierError('order', 'pincode not serviceable', 'NSZ')] } })
    await print(bothRefuse)
    expect(bothRefuse.row(1).strip.carrier).toBe('Speed Post'); expect(bothRefuse.pagesOf(1)[0].state).toBe('printed')
  })
  it('R2.1: DTDC refused and Delhivery cannot be asked: the page waits red, it never prints without a courier', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: [refused()] }, delhiveryServes: null })
    expect((await print(w)).printed).toBe(0)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'check' })
  })
  it('R2.2: an account failure is tried once more after 10 seconds, and one failed order never stops the others', async () => {
    const w = printWorld({ open: [order(1), order(2)], dtdc: { book: [account('HTTP_503')] } })
    const outcome = await print(w)
    expect(outcome.printed).toBe(2); expect(w.state.slept).toEqual([RETRY_AFTER_MS]); expect(w.dtdc!.calls.book).toHaveLength(3)
  })
  it('R2.3: three account failures in a row mark DTDC down, the rest wait red without a call, Delhivery still prints, and the next request\'s probe brings DTDC back', async () => {
    const dtdcOrders = [1, 2, 3, 4, 5, 6].map(n => order(n))
    const w = printWorld({ open: [...dtdcOrders, order(7, {}, { phone: '+91 98765 00007' })], dtdc: { book: Array.from({ length: 20 }, () => account()) }, delhivery: {}, delhiveryPhones: ['919876500007'] })
    const first = await print(w)
    expect(first.booked).toEqual({ Qimati7: '53190000000001' })
    expect(w.state.health.get('DTDC')).toMatchObject({ down: true, code: 'NO_SERIES_AVAILABLE', failures: expect.any(Number) })
    const called = new Set(w.dtdc!.calls.book.map(parcel => parcel.reference))
    expect(called.size).toBeLessThanOrEqual(4) // the orders after the third failure were never sent
    expect([1, 2, 3, 4, 5, 6].filter(n => !called.has(`Qimati${n}`)).every(n => w.pagesOf(n)[0].state === 'red')).toBe(true)
    // five minutes on, DTDC answers again: the oldest red page asks first, the others follow in the same request
    w.dtdc!.answers.book.length = 0
    w.advance(FIVE_MIN)
    const calls = w.dtdc!.calls.book.length
    const second = await print(w)
    expect(Object.keys(second.booked).sort()).toEqual(['Qimati1', 'Qimati2', 'Qimati3', 'Qimati4', 'Qimati5', 'Qimati6'])
    expect(w.dtdc!.calls.book[calls]!.reference).toBe('Qimati1'); expect(w.state.health.get('DTDC')).toMatchObject({ down: false })
  })
  it('R2.3: while DTDC stays down the probe asks once per request and the other pages wait without a call', async () => {
    const w = printWorld({ open: [order(1), order(2), order(3)], dtdc: { book: Array.from({ length: 20 }, () => account()) } })
    w.state.health.set('DTDC', { down: true, code: 'NO_SERIES_AVAILABLE', failures: 3, since: T0.toISOString() })
    await print(w)
    expect(w.dtdc!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1']); expect(w.state.slept).toEqual([])
    expect([1, 2, 3].map(n => w.pagesOf(n)[0].state)).toEqual(['red', 'red', 'red'])
  })
  it('a page red for 2 days is no longer tried by itself', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: Array.from({ length: 50 }, () => account()) } })
    await print(w)
    w.advance(2 * 86_400_000 + FIVE_MIN)
    await expect(print(w)).rejects.toThrow(NothingToPrint)
  })
})

describe('an answer that never came (design §5, risk 3)', () => {
  it('DTDC: the page waits red for a person, is not tried again by itself, and the next booking takes a new reference', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: [lostAnswer()] } })
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', next_try_at: null, booking_ref: 'Qimati1', red_reason: expect.stringContaining('Look Qimati1 up') })
    expect(w.row(1).strip.tracking).toMatchObject({ number: '', ref: 'Qimati1' })
    w.advance(60 * 60_000)
    await expect(print(w)).rejects.toThrow(NothingToPrint)
    Object.assign(w.pagesOf(1)[0], { state: 'queued', booking_ref: null }) // Retry, after the person checked DTDC
    await print(w)
    expect(w.dtdc!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati1', 'Qimati1-2'])
  })
  it('Delhivery: asked by reference first; a booking it holds is used, never booked twice', async () => {
    const w = printWorld({ open: [order(1, {}, { phone: '+91 98765 00001' })], delhivery: { book: [new CourierError('unknown', 'timeout', 'TIMEOUT')], references: { 'Qimati1-L': '53190000000099' } }, delhiveryPhones: ['919876500001'] })
    const outcome = await print(w)
    expect(outcome.booked).toEqual({ Qimati1: '53190000000099' }); expect(w.delhivery!.calls.book).toHaveLength(1); expect(w.delhivery!.calls.find).toEqual(['Qimati1-L'])
  })
})

describe('two requests and a crash', () => {
  it('two requests at once print every page once', async () => {
    const w = printWorld({ open: Array.from({ length: 10 }, (_, i) => order(i + 1)) })
    const both = await Promise.allSettled([print(w), print(w)])
    const printed = both.flatMap(result => (result.status === 'fulfilled' ? result.value.rows.map(row => row.order_name) : []))
    expect(printed.sort()).toEqual(Array.from({ length: 10 }, (_, i) => `Qimati${i + 1}`).sort())
    expect(w.dtdc!.calls.book).toHaveLength(10)
    expect([...w.state.pages.values()].every(page => page.state === 'printed')).toBe(true)
  })
  it('a request that died after booking: five minutes on the page is taken back and prints with its number, booked once', async () => {
    const w = printWorld({ open: [order(1)] })
    w.state.crashOnPrint = true
    await expect(print(w)).rejects.toThrow('the server stopped')
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'working', booking_ref: 'Qimati1' })
    w.state.crashOnPrint = false
    w.advance(6 * 60_000)
    const outcome = await print(w)
    expect(outcome.rows.map(row => row.order_name)).toEqual(['Qimati1']); expect(w.dtdc!.calls.book).toHaveLength(1)
    expect(w.row(1).strip.tracking?.number).toBe('X9000000001')
  })
  it('a request that died between DTDC\'s answer and saving it: the page never books blindly again, it waits for a person', async () => {
    const w = printWorld({ open: [order(1)] })
    const book = w.store.book
    w.store.book = vi.fn(async () => { throw new Error('the database went away') })
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', booking_ref: 'Qimati1' })
    w.store.book = book
    w.advance(FIVE_MIN)
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', booking_ref: 'Qimati1' }); expect(w.dtdc!.calls.book).toHaveLength(1)
  })
})

describe('every club decision is carried out (R3, decided by C)', () => {
  const decideAs = (decision: ParcelDecision) => vi.fn(() => decision)
  it('ride (R3.3): no booking; the slip names the order and number it travels with, never its barcode', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideAs({ kind: 'ride', on: 1, cancel: [], rebook: false }) })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: addressKey(order(1)), courier: 'DTDC', ref: 'Qimati1' } })
    const outcome = await print(w)
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.row(2).strip.ridesOn).toEqual({ order: 1, number: 'X1000000001', courier: 'DTDC' })
    const html = doc(outcome)
    expect(html).toContain('<small>Travels with</small><b>Qimati1</b><span>DTDC X1000000001</span>'); expect(html).not.toContain('class=tbar')
    expect(w.state.reported).toEqual(['fo2'])
    const [self, group] = (w.deps.decide as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(self).toMatchObject({ number: 2, printedAt: null, printingNow: true, live: null, held: false })
    expect(group).toEqual([expect.objectContaining({ number: 1, printedAt: T0.toISOString(), live: { courier: 'DTDC', number: 'X1000000001' }, printingNow: false })])
  })
  it('ride with cancel (R3.7): the other older number is cancelled at once and its order rides too', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2), sameAs(1, 3)], decide: decideAs({ kind: 'ride', on: 1, cancel: [2], rebook: false }) })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } })
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', tracking: { number: 'X1000000002', addressKey: 'k', courier: 'DTDC' } })
    await print(w)
    expect(w.state.cancels).toEqual([expect.objectContaining({ orderId: gid(2), number: 'X1000000002', reason: 'club', courier: 'DTDC' })])
    expect(w.row(2).strip).toMatchObject({ tracking: { number: '', cancelled: ['X1000000002'] }, ridesOn: { order: 1, number: 'X1000000001' } })
    expect(w.row(3).strip.ridesOn).toEqual({ order: 1, number: 'X1000000001', courier: 'DTDC' })
  })
  it('the club page books the carrying order again with the riders\' pieces and moves the riders to the new number', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], delhivery: {}, delhiveryPhones: [] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC', ref: 'Qimati1' } })
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'club', by: 'staff' })
    const outcome = await print(w)
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati1-2', pieces: 4 })])
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'rebook' })])
    expect(w.row(2).strip.ridesOn).toEqual({ order: 1, number: 'X9000000001', courier: 'DTDC' })
    expect(doc(outcome)).toContain('<div class=topline>Club, new number</div>')
  })
  it('ask (R3.6): the page waits as a question and does not print; the answer is passed back to the decision', async () => {
    const decide = vi.fn<DecideParcel>(() => ({ kind: 'ask', older: 1 }))
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k' } }, '2026-12-03T05:00:00Z')
    const outcome = await print(w)
    expect(outcome.printed).toBe(0); expect(outcome.questions).toEqual(['Is Qimati1 still in the office? (for Qimati2)'])
    expect(w.pagesOf(2)[0]).toMatchObject({ state: 'question', detail: { older: 1 } })
    Object.assign(w.pagesOf(2)[0], { state: 'queued', detail: { older: 1, answers: { 1: 'left' } } })
    decide.mockReturnValue({ kind: 'book' })
    await print(w)
    expect(decide.mock.calls[1]![3]).toEqual({ 1: 'left' }); expect(w.pagesOf(2)[0].state).toBe('printed')
  })
  it('wait: a rider whose carrying order is red waits red with it', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideAs({ kind: 'wait', on: 1 }) })
    seedRow(w, order(1), { carrier: 'DTDC' })
    await print(w)
    expect(w.pagesOf(2)[0]).toMatchObject({ state: 'red', red_kind: 'wait', red_reason: expect.stringContaining('Qimati1') })
  })
  it('book (R3.4): the older orders without a number, held ones too, travel in the parcel and count in its pieces', async () => {
    const w = printWorld({ open: [held(1, { phone: order(2).phone, shippingAddress: order(2).shippingAddress }), order(2)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
    await print(w)
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati2', pieces: 4 })])
  })
})

describe('what prints without a booking (R1.2, R1.4, R1.7, R1.8)', () => {
  it('a held order prints HOLD naming its courier, is never booked and never marked In progress; held_at is kept', async () => {
    const w = printWorld({ open: [held(1), held(2, {}), held(3)], carriers: { '400001': 'DTDC' } })
    w.state.open[1] = { ...w.state.open[1]!, shippingAddress: { ...w.state.open[1]!.shippingAddress!, provinceCode: 'GJ', zip: '395003' } }
    w.state.open[2] = { ...w.state.open[2]!, shippingAddress: { ...w.state.open[2]!.shippingAddress!, zip: '400009' } }
    w.deps.carrierFor = async pin => ({ carrier: pin === '400009' ? null : 'DTDC', dtdc: 'served', delhivery: 'not asked' })
    const outcome = await print(w)
    expect(outcome).toMatchObject({ printed: 3, marks: { HOLD: 3 } }); expect(w.dtdc!.calls.book).toEqual([]); expect(w.state.reported).toEqual([])
    expect([1, 2, 3].map(n => w.row(n).strip.carrier)).toEqual(['DTDC', 'Tirupati', undefined]) // no answer: the HOLD slip still prints
    expect(w.row(1).held_at).toBe(T0.toISOString()); expect(w.row(1).progress).toBe('not_needed')
  })
  it('an order with no address prints Need Address with no courier, whatever its tags or phone (R1.4)', async () => {
    const w = printWorld({ open: [order(1, { tags: ['india-post'], shippingAddress: null })] })
    const outcome = await print(w)
    expect(outcome.printed).toBe(1); expect(w.state.pins).toEqual([]); expect(w.row(1).strip.carrier).toBeUndefined()
    expect(doc(outcome)).toContain('<em>Need Address</em>')
  })
  it('D186: Delhi, NCR and Rajasthan go by DTDC D series: never booked, the strip says D tracking - DTDC', async () => {
    const w = printWorld({ open: [order(1, {}, { city: 'Delhi', provinceCode: 'DL', zip: '110030' })] })
    const outcome = await print(w)
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.row(1).strip).toMatchObject({ carrier: 'DTDC', dTracking: true })
    expect(doc(outcome)).toContain('<div class=c>D tracking - DTDC</div>')
  })
  it('owner, 8 Dec: an order of many bags anywhere goes as D tracking too: never booked; Delhivery where DTDC does not serve', async () => {
    const totes = (n: number) => [{ title: `Jaipur Bags 00${n} (Tote Bag)`, variantTitle: null, sku: `JBG00${n}`, quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }]
    const w = printWorld({ open: [order(1, { lines: totes(1) }), order(2, { lines: totes(2) }, { zip: '400009' }), order(3)] })
    w.deps.carrierFor = async pin => ({ carrier: pin === '400009' ? 'Delhivery' : 'DTDC', dtdc: pin === '400009' ? 'not served' : 'served', delhivery: 'served' })
    const outcome = await print(w)
    expect([1, 2, 3].map(n => [w.row(n).strip.carrier, !!w.row(n).strip.dTracking])).toEqual([['DTDC', true], ['Delhivery', false], ['DTDC', false]])
    expect(w.dtdc!.calls.book).toHaveLength(1) // order 3 only: X
    expect(doc(outcome)).toContain('<div class=c>D tracking - DTDC</div>')
  })
  it('R1.11: the same customer\'s small order and an order of two totes print together: one D parcel, nothing booked', async () => {
    const totes = [{ title: 'Jaipur Bags 001 (Tote Bag)', variantTitle: null, sku: 'JBG001', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }]
    const w = printWorld({ open: [sameAs(7401, 7401), sameAs(7401, 7402, { lines: totes })] })
    await print(w)
    expect([7401, 7402].map(n => [w.row(n).strip.carrier, !!w.row(n).strip.dTracking, w.row(n).strip.words])).toEqual([['DTDC', true, 'Carries the parcel. Also in this parcel: 7402.'], ['DTDC', true, 'Goes in 7401\'s parcel.']])
    expect(w.dtdc!.calls.book).toEqual([])
  })
  it('the india-post tag, an address abroad and Gujarat name their courier and are not booked', async () => {
    const w = printWorld({ open: [order(1, { tags: ['India Post'] }), order(2, {}, { country: 'New Zealand', countryCode: 'NZ', zip: '1010', provinceCode: null }), order(3, {}, { provinceCode: 'GJ', zip: '395003' })] })
    const html = doc(await print(w))
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.state.pins).toEqual([])
    expect([1, 2, 3].map(n => w.row(n).strip.carrier)).toEqual(['Speed Post', 'International', 'Tirupati'])
    for (const word of ['INDIA POST', 'INTERNATIONAL', 'TIRUPATI']) expect(html).toContain(`<div class=c>${word}</div>`)
  })
  it('a courier not set up in Loupe: the slip names it and prints without a number, as before D184', async () => {
    const w = printWorld({ open: [order(1)], dtdc: null })
    const outcome = await print(w)
    expect(outcome.printed).toBe(1); expect(w.row(1).strip).toMatchObject({ carrier: 'DTDC' }); expect(w.row(1).strip.tracking).toBeUndefined()
  })
  it('R2.4: a page the owner sends with a roll sticker prints ROLL STICKER and no number', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: [account(), account()] } })
    await print(w)
    Object.assign(w.pagesOf(1)[0], { state: 'queued', detail: { roll: true } })
    const outcome = await print(w)
    expect(outcome.printed).toBe(1); expect(w.dtdc!.calls.book).toHaveLength(2); expect(w.row(1).strip.roll).toBe(true)
    expect(doc(outcome)).toContain('<div class=c>ROLL STICKER</div>'); expect(doc(outcome)).not.toContain('class=tbar')
  })
})

describe('pages after the first slip', () => {
  it('a released hold is decided again, booked, printed with "Hold -> In progress" and marked In progress (R4.5)', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    const outcome = await print(w)
    expect(outcome.booked).toEqual({ Qimati1: 'X9000000001' }); expect(w.state.reported).toEqual(['fo1'])
    expect(doc(outcome)).toContain('<div class=topline>Hold -&gt; In progress</div>')
  })
  it('a released hold of a carrying order moves its riders to the new number', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'], ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() }) // R3.8: put on hold after print, the watcher noticed
    seedRow(w, sameAs(1, 2), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'watcher' })
    await print(w)
    expect(w.dtdc!.calls.book[0]!.reference).toBe('Qimati1-2'); expect(w.row(2).strip.ridesOn?.number).toBe('X9000000001')
  })
  it('a page whose order went on hold again, or was cancelled, is dropped with the reason', async () => {
    const w = printWorld({ open: [held(1)], other: [{ ...order(2), cancelledAt: '2026-12-07T04:00:00Z' }] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k' } })
    seedRow(w, order(2), { carrier: 'DTDC' })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'watcher' })
    await w.store.queuePage({ orderId: gid(2), orderNumber: 2, kind: 'address', by: 'watcher' })
    const outcome = await print(w)
    expect(outcome.printed).toBe(0); expect(outcome.dropped).toEqual(expect.arrayContaining([{ name: 'Qimati1', reason: expect.stringContaining('held') }, { name: 'Qimati2', reason: 'the order was cancelled' }]))
  })
  it('a changed address: the old number is cancelled first, the new one booked with the next reference (R5.1)', async () => {
    const before = order(1), now = order(1, {}, { address1: '9 New Road', zip: '400045' })
    const w = printWorld({ open: [now] })
    seedRow(w, before, { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: addressKey(before), courier: 'DTDC', ref: 'Qimati1' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'watcher' })
    const outcome = await print(w)
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'address' })])
    expect(w.row(1).strip.tracking).toMatchObject({ number: 'X9000000001', ref: 'Qimati1-2', addressKey: addressKey(now), cancelled: ['X1000000001'] })
    expect(doc(outcome)).toContain('Address changed, new slip'); expect(w.state.reported).toEqual([])
  })
  it('added items: nothing is booked, the number stays, only the added and removed lines print', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: addressKey(order(1)) } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', detail: { added: [{ title: 'Anklet', sku: 'AK9', quantity: 3 }], removed: [{ title: 'Ring', sku: 'RS1', quantity: 1 }] }, by: 'watcher' })
    const html = doc(await print(w))
    expect(w.dtdc!.calls.book).toEqual([]); expect(html).toContain('<b>X1000000001</b>')
    expect(html).toContain('<div>Anklet</div><div>AK9</div>'); expect(html).toContain('<b>Removed, do not pack</b>')
  })
  it('a second box books another number at the parcel\'s courier and prints it (R5.5)', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'box', by: 'owner' })
    const html = doc(await print(w))
    expect(w.dtdc!.calls.book[0]!.reference).toBe('Qimati1-B2'); expect(w.row(1).strip.tracking?.boxes).toEqual([{ number: 'X9000000001', label: expect.any(Object) }])
    expect(html).toContain('<b>X9000000001</b>'); expect(html).toContain('Second box')
  })
})

describe('select, baseline, nothing to print, In progress', () => {
  it('the preview lists Need Address orders and the same customer at different addresses', async () => {
    const twin = { ...order(4), phone: order(3).phone, shippingAddress: { ...order(3).shippingAddress!, address1: 'Another Street' } }
    const w = printWorld({ open: [order(1, { shippingAddress: null }), order(3), twin] })
    seedRow(w, order(1, { shippingAddress: null }), {})
    const selection = await select(w.deps, null)
    expect(selection.needAddress).toEqual(['Qimati1']); expect(selection.pairs).toEqual([['Qimati3', 'Qimati4']])
  })
  it('the preview lists facts only, never the old club instruction, also where another address is left off (lead, 7 Dec 2026)', async () => {
    const other = { ...order(4), phone: order(1).phone, shippingAddress: { ...order(1).shippingAddress!, address1: 'Another Street' } }
    const w = printWorld({ open: [held(1, { phone: order(1).phone }), sameAs(1, 2), other, { ...held(3), phone: order(1).phone, shippingAddress: order(1).shippingAddress }] })
    const said = Object.fromEntries((await select(w.deps, null)).rows.map(row => [row.order.name, row.strip.detail]))
    expect(said).toEqual({ Qimati1: 'on hold in Shopify; same customer: 2 (unfulfilled), 3 (hold)', Qimati2: 'same customer: 1 (hold), 3 (hold)', Qimati3: 'on hold in Shopify; same customer: 1 (hold), 2 (unfulfilled)', Qimati4: '' })
  })
  it('records orders below the start number as baseline, with no page', async () => {
    const w = printWorld({ open: [order(5), order(6)] })
    const outcome = await print(w, 6)
    expect(outcome).toMatchObject({ printed: 1, baseline: 1 }); expect(w.pagesOf(5)).toEqual([]); expect(w.row(5).mark).toBe('BASELINE')
  })
  it('nothing new and nothing due: NothingToPrint, naming unpaid orders; an incomplete list prints nothing', async () => {
    const w = printWorld({ open: [order(1, { financialStatus: 'PENDING' })] })
    await expect(print(w)).rejects.toThrow(/Qimati1 \(pending\)/)
    w.deps.listOpenOrders = async () => ({ orders: [order(2)], truncated: true })
    await expect(print(w)).rejects.toThrow(/incomplete/); expect(w.state.batches).toEqual([])
  })
  it('a Shopify refusal of In progress is kept on the row and in the outcome', async () => {
    const w = printWorld({ open: [order(1), order(2)] })
    w.state.refuseProgress.add('fo1')
    const outcome = await print(w)
    expect(outcome.failed).toEqual([{ name: 'Qimati1', error: 'Shopify refused.' }]); expect(w.row(1)).toMatchObject({ progress: 'failed', progress_error: 'Shopify refused.' })
    const again = await retryProgress('b', [{ order_id: gid(1), order_name: 'Qimati1', mark: 'PACK', progress: 'failed' }], 'staff', { ...w.deps, store: w.store })
    expect(again).toEqual({ fixed: 0, failed: [{ name: 'Qimati1', error: 'Shopify refused.' }] })
  })
})

describe('Reprint one order never books (D181, D192)', () => {
  const stored = (strip: SlipPrintRow['strip'], mark: SlipPrintRow['mark'] = 'PACK'): SlipPrintRow => ({ id: 'r1', batch_id: 'b1', order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark, strip, progress: 'marked', progress_error: null, printed_at: T0.toISOString() })
  const deps = (row: SlipPrintRow | null, current = order(1)) => ({ loadRow: async () => row, readOrders: async () => [current], requestCancel: vi.fn(async () => 'requested' as const), queuePage: vi.fn(async () => 'queued' as const) })
  it('renders the stored slip when nothing changed', async () => {
    const d = deps(stored({ detail: '', flags: [], how: [], heldWith: [], with: [], tracking: { number: 'X1000000001', addressKey: addressKey(order(1)) } }))
    expect((await reprintOne(1, 'staff', d)).row.id).toBe('r1'); expect(d.queuePage).not.toHaveBeenCalled()
  })
  it('an address that changed queues a new slip and cancels the old number instead of reprinting it', async () => {
    const d = deps(stored({ detail: '', flags: [], how: [], heldWith: [], with: [], tracking: { number: 'X1000000001', addressKey: 'old address', courier: 'DTDC' } }))
    await expect(reprintOne(1, 'staff', d)).rejects.toBeInstanceOf(NewPageQueued)
    expect(d.requestCancel).toHaveBeenCalledWith(expect.objectContaining({ number: 'X1000000001', reason: 'address' })); expect(d.queuePage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'address' }))
  })
  it('a Need Address slip whose address arrived queues its new slip', async () => {
    const d = deps(stored({ detail: '', flags: ['Need Address'], how: [], heldWith: [], with: [] }))
    await expect(reprintOne(1, 'staff', d)).rejects.toThrow(/address arrived/); expect(d.requestCancel).not.toHaveBeenCalled()
  })
  it('a HOLD slip whose hold was lifted is not printed again: its In progress page is queued (D212); still held, it reprints', async () => {
    const hold = stored({ detail: '', flags: [], how: [], heldWith: [], with: [] }, 'HOLD')
    const lifted = deps(hold) // order(1) is not on hold now
    await expect(reprintOne(1, 'staff', lifted)).rejects.toThrow(/no longer on hold.*Print one/)
    expect(lifted.queuePage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'released', orderNumber: 1 })); expect(lifted.requestCancel).not.toHaveBeenCalled()
    const held = deps(hold, { ...order(1), fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo1', status: 'ON_HOLD', holdReasons: ['other'], holdCodes: ['OTHER'] }] })
    expect((await reprintOne(1, 'staff', held)).row.mark).toBe('HOLD'); expect(held.queuePage).not.toHaveBeenCalled()
  })
  it('refuses an order with no slip and a baseline row', async () => {
    await expect(reprintOne(1, 'staff', deps(null))).rejects.toBeInstanceOf(NoSuchSlip)
    await expect(reprintOne(1, 'staff', deps(stored({ detail: '', flags: [], how: [], heldWith: [], with: [] }, 'BASELINE')))).rejects.toThrow('has no slip printed from Loupe')
  })
})
