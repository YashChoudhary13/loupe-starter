import { describe, expect, it } from 'vitest'
import { againLine, courierChoices, leftInParcel, parcelView, whyNot, type ParcelFacts } from '@/lib/flow/parcel-actions'
import type { FlowOrder } from '@/lib/flow/react'
import type { PageKind } from '@/lib/flow/types'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { StoredRow } from '@/lib/slips/print'
import type { SlipCarrier, SlipOrder, SlipStrip } from '@/lib/slips/types'
import { print } from './helpers/club-world'
import { order, printWorld, sameAs } from './helpers/print-world'
import { KEY, shopOrder } from './helpers/scan-world'

/** What the owner may do with a parcel, and why not (D199: R5.4, R5.5, R5.6). Invented orders only. */
const X1 = 'X1000000001', B2 = 'X1000000002', R1 = 'X1000000003', W = '53190000000001'
const PRINTED = '2026-12-07T05:00:00Z'
const base = (n = 9801, changes: Partial<SlipOrder> = {}) => order(n, { fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }], ...changes })
const flow = (o: SlipOrder, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [], ...changes })
const sent = (numbers: (string | null)[], company: string | null = 'DTDC', changes: Partial<FlowOrder['fulfillments'][number]> = {}): FlowOrder['fulfillments'][number] => ({ id: `f${numbers}`, status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', tracking: numbers.map(number => ({ company, number })), ...changes })
const gone = (o: SlipOrder, ...fulfillments: FlowOrder['fulfillments'][number][]) => flow({ ...o, fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo', status: 'CLOSED', holdReasons: [] }], lines: o.lines.map(line => ({ ...line, unfulfilledQuantity: 0 })) }, { fulfillments })
const X = { carrier: 'DTDC', tracking: { number: X1, addressKey: 'k' } } satisfies Partial<SlipStrip>
const rowOf = (o: SlipOrder, strip: Partial<SlipStrip> = X, extra: Partial<StoredRow> = {}): StoredRow => ({ id: `r${o.name}`, batch_id: 'b', order_id: o.id, order_name: o.name, order_number: num(o.name), mark: 'PACK', progress: 'marked', progress_error: null, printed_at: PRINTED, firstPrinted: PRINTED, held_at: null, lines: null,
  strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ...strip }, ...extra })
const facts = (o: FlowOrder, strip: Partial<SlipStrip> = X, more: Partial<ParcelFacts> = {}): ParcelFacts => ({ order: o, row: rowOf(o, strip), waiting: [], person: [], books: () => true, ...more })
const open = flow(base())

describe('every action', () => {
  it('is refused on a cancelled or refunded order, also one that left', () => {
    for (const action of ['courier', 'box', 'resend'] as const) {
      expect(whyNot(action, facts({ ...open, cancelledAt: PRINTED }))).toBe('Qimati9801 is cancelled.')
      expect(whyNot(action, facts({ ...gone(base(), sent([X1])), financialStatus: 'REFUNDED' }))).toBe('Qimati9801 is refunded.')
    }
  })
})

describe('Change courier (R5.4)', () => {
  it('is offered on a parcel in the office, to every courier but its own', () => {
    expect(whyNot('courier', facts(open))).toBeNull()
    expect(courierChoices(rowOf(open).strip)).toEqual(['Delhivery', 'Speed Post', 'Tirupati', 'International'])
    expect(parcelView(facts(open)).choices.map(choice => choice.name)).toEqual(['Delhivery', 'India Post', 'Tirupati', 'International'])
    expect(courierChoices(rowOf(open, { carrier: 'Speed Post' }).strip)).not.toContain('Speed Post')
    // D tracking is DTDC too: B would decide D again, so nothing would change.
    expect(courierChoices(rowOf(open, { carrier: 'DTDC', dTracking: true }).strip)).not.toContain('DTDC')
  })
  it('a roll sticker, or a number cancelled before its new slip, may be booked with the same courier again', () => {
    expect(courierChoices(rowOf(open, { carrier: 'DTDC', roll: true }).strip)).toContain('DTDC')
    expect(courierChoices(rowOf(open, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: [X1] } }).strip)).toContain('DTDC')
  })
  it('is the carrying order\'s: an order riding on a booked number is told which order to change', () => {
    expect(whyNot('courier', facts(open, { carrier: 'DTDC', ridesOn: { order: 9800, number: X1, courier: 'DTDC' } }))).toBe("Qimati9801 travels in Qimati9800's parcel. Change the courier on Qimati9800: the whole parcel changes courier.")
  })
  it('the same in a parcel numbered by hand, as the print decided it: the carrier may change, its members are told its number', async () => {
    const w = printWorld({ open: [order(7301), sameAs(7301, 7302)].map(o => ({ ...o, shippingAddress: { ...o.shippingAddress!, provinceCode: 'GJ', zip: '380001' } })), decide: decideParcel })
    await print(w)
    const person = w.state.open.map(o => ({ order: o, row: { ...w.row(num(o.name)), firstPrinted: PRINTED } }))
    const ask = (n: number) => { const self = person.find(p => num(p.order.name) === n)!; return whyNot('courier', { order: flow(self.order), row: self.row, waiting: [], person, books: () => true }) }
    expect(w.row(7301).strip.carrier).toBe('Tirupati')
    expect(ask(7301)).toBeNull()
    expect(ask(7302)).toBe("Qimati7302 travels in Qimati7301's parcel. Change the courier on Qimati7301: the whole parcel changes courier.")
  })
  it('review I: the carrier of a parcel numbered by hand that holds another order is not moved to a courier Loupe books (the print would drop the page)', async () => {
    const w = printWorld({ open: [order(7301), sameAs(7301, 7302)].map(o => ({ ...o, shippingAddress: { ...o.shippingAddress!, provinceCode: 'GJ', zip: '380001' } })), decide: decideParcel })
    await print(w)
    const person = w.state.open.map(o => ({ order: o, row: { ...w.row(num(o.name)), firstPrinted: PRINTED } }))
    const self = person.find(p => num(p.order.name) === 7301)!, ask = (to?: SlipCarrier) => whyNot('courier', { order: flow(self.order), row: self.row, waiting: [], person, books: () => true }, to)
    expect(w.row(7302).strip.parcelOf).toBe(7301)
    for (const to of ['DTDC', 'Delhivery'] as const) expect(ask(to)).toBe(`Qimati7301 carries Qimati7302 in a parcel numbered by hand. Loupe cannot move that whole parcel to ${to}: send it as it is.`)
    for (const to of [undefined, 'Speed Post', 'International'] as const) expect(ask(to)).toBeNull()
    // alone in its parcel, it moves as before
    expect(whyNot('courier', facts(flow(base(7303)), { carrier: 'Tirupati' }), 'DTDC')).toBeNull()
  })
  it('never after the parcel left; a part fulfilled before the slip printed is not this parcel leaving', () => {
    expect(whyNot('courier', facts(gone(base(), sent([X1]))))).toBe('Qimati9801 has left the office with DTDC X1000000001. Its courier cannot change now.')
    expect(whyNot('courier', facts(gone(base(), sent([null], 'By hand'))))).toBe('Qimati9801 has left the office by hand. Its courier cannot change now.')
    expect(whyNot('courier', facts({ ...open, fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sent([X1])] }))).toMatch(/has left the office/)
    expect(whyNot('courier', facts({ ...open, fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sent(['X1099999999'], 'DTDC', { createdAt: '2026-12-01T10:00:00Z' })] }))).toBeNull()
    expect(whyNot('courier', facts({ ...open, fulfillments: [sent([X1], 'DTDC', { status: 'CANCELLED' })] }))).toBeNull()
  })
  it('a held or not fully paid order waits for its release: its number is cancelled and its page would be dropped', () => {
    expect(whyNot('courier', facts({ ...open, note: 'wait for 9810' }))).toBe('Qimati9801 is held (note says "wait for 9810"). Once it is released and its new slip has printed, change its courier.')
    expect(whyNot('courier', facts({ ...open, financialStatus: 'PARTIALLY_PAID' }))).toBe('Qimati9801 is held (not fully paid). Once it is released and its new slip has printed, change its courier.')
    expect(whyNot('courier', facts(open, X, { row: rowOf(open, X, { held_at: PRINTED }) }))).toBe('Qimati9801 has a slip still to print. Print it first, then change its courier.') // lifted, its page not queued yet
  })
  it('one change at a time: a page still to print is named, an "Order edited" page does not stop it', () => {
    const waits = (...waiting: PageKind[]) => whyNot('courier', facts(open, X, { waiting }))
    expect(waits('courier')).toBe('A new slip for Qimati9801 is already waiting to print.')
    for (const kind of ['slip', 'released', 'address', 'club'] as const) expect(waits(kind)).toBe('Qimati9801 has a slip still to print. Print it first, then change its courier.')
    expect(waits('box')).toBe('Qimati9801 has a second box still to print. Print it first, then change its courier.')
    expect(waits('added')).toBeNull()
    expect(whyNot('courier', facts({ ...open, shippingAddress: { ...open.shippingAddress!, address1: null } }, { carrier: undefined }))).toBe('Qimati9801 has no address yet.')
  })
})

describe('Add box (R5.5)', () => {
  it('is offered on a live DTDC X or Delhivery number that has not left', () => {
    expect(whyNot('box', facts(open))).toBeNull()
    expect(whyNot('box', facts(open, { carrier: 'Delhivery', tracking: { number: W, courier: 'Delhivery', addressKey: 'k' } }))).toBeNull()
  })
  it('a parcel Loupe did not book has no number to add a box to', () => {
    const none = 'Qimati9801 has no DTDC X or Delhivery number from Loupe. A second box needs one.'
    for (const strip of [{ carrier: 'Tirupati' }, { carrier: 'DTDC', dTracking: true }, { carrier: 'DTDC', roll: true }, { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: [X1] } }, { carrier: 'DTDC', tracking: { number: 'D1000000001', addressKey: 'k' } }] satisfies Partial<SlipStrip>[]) expect(whyNot('box', facts(open, strip))).toBe(none)
  })
  it('is refused on a rider, a parcel that left, a held order, and while a page of it waits', () => {
    expect(whyNot('box', facts(open, { carrier: 'DTDC', ridesOn: { order: 9800, number: X1, courier: 'DTDC' } }))).toBe("Qimati9801 travels in Qimati9800's parcel. Add the box on Qimati9800.")
    expect(whyNot('box', facts(gone(base(), sent([X1]))))).toBe('Qimati9801 has left the office with DTDC X1000000001. A box can only be added before it leaves.')
    expect(whyNot('box', facts({ ...open, tags: ['hold'] }))).toBe('Qimati9801 is held (tag hold). Once it is released and its new slip has printed, add the box.')
    expect(whyNot('box', facts(open, X, { waiting: ['box'] }))).toBe('A second box for Qimati9801 is already waiting to print.')
    expect(whyNot('box', facts(open, X, { waiting: ['courier'] }))).toBe('Qimati9801 has a slip still to print. Print it first, then add the box.')
  })
  it('needs the courier of the parcel to be booking', () => {
    const books = (courier: string) => courier === 'DTDC'
    expect(whyNot('box', facts(open, X, { books }))).toBeNull()
    expect(whyNot('box', facts(open, { carrier: 'Delhivery', tracking: { number: W, courier: 'Delhivery', addressKey: 'k' } }, { books }))).toBe('Loupe is not booking Delhivery now.')
  })
})

describe('Send again (R5.6)', () => {
  const back = (...numbers: string[]) => gone(base(), sent(numbers))
  it('is offered on an order that left whole with a number Loupe booked: its own, a box, an earlier re-send', () => {
    expect(whyNot('resend', facts(back(X1)))).toBeNull()
    expect(whyNot('resend', facts(back(X1, B2), { ...X, tracking: { ...X.tracking, boxes: [{ number: B2 }] } }))).toBeNull()
    expect(whyNot('resend', facts(back(R1), { ...X, tracking: { ...X.tracking, resent: [{ number: R1, at: PRINTED }] } }))).toBeNull()
    expect(whyNot('resend', facts(back(' x1000000001 ')))).toBeNull() // typed in the Shopify app
  })
  it('is refused on an order still here, partly sent, by hand, or sent with a number Loupe did not book', () => {
    const own = 'not with a number Loupe booked for it. Send it by hand and change its number in Shopify.'
    expect(whyNot('resend', facts(open))).toBe('Qimati9801 has not left yet. Send again is for a parcel that came back.')
    expect(whyNot('resend', facts({ ...open, fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sent([X1])] }))).toBe('Qimati9801 still has items to send. Send again is for an order that left whole.')
    expect(whyNot('resend', facts(gone(base(), sent([null], 'By hand'))))).toBe(`Qimati9801 left by hand, ${own}`)
    expect(whyNot('resend', facts(gone(base(), sent(['99887766'], 'Tirupati Courier')), { carrier: 'Tirupati' }))).toBe(`Qimati9801 left with Tirupati Courier 99887766, ${own}`)
    expect(whyNot('resend', facts(gone(base(), sent([X1]), sent([B2])), { ...X, tracking: { ...X.tracking, boxes: [{ number: B2 }] } }))).toBe('Qimati9801 left in 2 parcels. Send it by hand and change its number in Shopify.')
  })
  it('a rider\'s parcel goes again on its carrying order', () => {
    expect(whyNot('resend', facts(back(X1), { carrier: 'DTDC', ridesOn: { order: 9800, number: X1, courier: 'DTDC' } }))).toBe("Qimati9801 went in Qimati9800's parcel. Send Qimati9800 again: the whole parcel goes.")
  })
  it('one at a time, not while held, not as D tracking, and only with a courier that is booking', () => {
    expect(whyNot('resend', facts(back(X1), X, { waiting: ['resend'] }))).toBe('A new number for Qimati9801 is already waiting to print.')
    expect(whyNot('resend', facts({ ...back(X1), note: 'hold till Friday' }))).toBe('Qimati9801 is held (note says "hold till Friday"). Lift the hold first.')
    expect(whyNot('resend', facts({ ...back(X1), shippingAddress: { ...open.shippingAddress!, provinceCode: 'DL', zip: '110001' } }))).toBe('Qimati9801 goes as D tracking now, which Loupe does not book. Send it by hand and change its number in Shopify.')
    expect(whyNot('resend', facts(back(X1), X, { books: () => false }))).toBe('Loupe is not booking DTDC now.')
  })
})

describe('what the card shows', () => {
  it('the courier, every number and how it left', () => {
    expect(parcelView(facts(open, { ...X, tracking: { ...X.tracking, boxes: [{ number: B2 }] } }))).toMatchObject({ order: 'Qimati9801', courier: 'DTDC', numbers: [X1, `${B2} (box 2)`], left: null, live: [X1, B2], unused: null, why: { courier: null, box: null, resend: expect.stringContaining('has not left yet') } })
    expect(parcelView(facts(gone(base(), sent([X1, B2]))))).toMatchObject({ left: 'with DTDC X1000000001 and X1000000002' })
    expect(parcelView(facts(open, { carrier: 'DTDC', dTracking: true }))).toMatchObject({ courier: 'D tracking', numbers: [], live: [] })
    expect(parcelView(facts(open, { carrier: 'DTDC', ridesOn: { order: 9800, number: X1, courier: 'DTDC' } }))).toMatchObject({ courier: 'DTDC', numbers: [`${X1} (Qimati9800's parcel)`], live: [] })
    expect(parcelView(facts(open, { carrier: undefined }))).toMatchObject({ courier: 'None yet' })
  })
  it('a re-send\'s number not scanned yet is the one a second Send again cancels; a used or cancelled one is not', () => {
    const strip = (cancelled: string[] = []) => ({ ...X, tracking: { ...X.tracking, resent: [{ number: R1, at: PRINTED }], cancelled } })
    expect(parcelView(facts(gone(base(), sent([X1])), strip()))).toMatchObject({ numbers: [X1, `${R1} (sent again)`], unused: R1, why: { resend: null } })
    expect(parcelView(facts(gone(base(), sent([R1])), strip()))).toMatchObject({ unused: null, left: `with DTDC ${R1}` })
    expect(parcelView(facts(gone(base(), sent([X1])), strip([R1])))).toMatchObject({ numbers: [X1], unused: null })
  })
})

describe('a cancelled number with no new slip behind it is never silent (lead, 8 Dec)', () => {
  const cut = { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: [X1] } } satisfies Partial<SlipStrip>
  it('the card says the number is cancelled and what to press; Change courier stays open, to the same courier too', () => {
    expect(parcelView(facts(open, cut))).toMatchObject({ stranded: `${X1} is cancelled and no new slip is waiting. Press Change courier to print one.`, why: { courier: null }, live: [] })
    expect(courierChoices(rowOf(open, cut).strip)).toContain('DTDC')
  })
  it('not while its new slip waits, while it is held, or after it left', () => {
    expect(parcelView(facts(open, cut, { waiting: ['courier'] })).stranded).toBeNull()
    expect(parcelView(facts(open, cut, { waiting: ['address'] })).stranded).toBeNull()
    expect(parcelView(facts({ ...open, tags: ['hold'] }, cut)).stranded).toBeNull()
    expect(parcelView(facts(gone(base(), sent([X1])), cut)).stranded).toBeNull()
    expect(parcelView(facts(open)).stranded).toBeNull()
  })
})

describe('Send again names the other orders that left in the parcel', () => {
  it('those whose fulfilment carries one of its numbers, and no other', () => {
    const strip = rowOf(open, { ...X, tracking: { ...X.tracking, boxes: [{ number: B2 }] } }).strip
    expect(leftInParcel(strip, [gone(base(9802), sent([X1])), gone(base(9803), sent([B2])), gone(base(9804), sent(['X1099999999'])), flow(base(9805))])).toEqual(['Qimati9802', 'Qimati9803'])
  })
})

describe('a re-send at the scan: one order of the parcel', () => {
  const was = (number: string | null, changes = {}) => shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }], ...changes })
  const line = (order = was(X1), carrying: Parameters<typeof againLine>[3] = { bookedFor: undefined }) => againLine(order, R1, [X1], carrying)
  it('the carrying order goes again; scanned before, it is already sent', () => {
    expect(line()).toMatchObject({ kind: 'fulfil', carrying: true, say: 'Qimati1 will be sent again with this number.' })
    expect(line(was(R1))).toMatchObject({ kind: 'already', say: 'Qimati1 is already sent with this number.' })
  })
  it('stops when the carrying order is cancelled, refunded, held, or Shopify does not show it sent once with the old number', () => {
    expect(line(was(X1, { cancelledAt: PRINTED }))).toMatchObject({ kind: 'stop', say: 'Qimati1 is cancelled. Do not send this parcel.' })
    expect(line(was(X1, { financialStatus: 'REFUNDED' }))).toMatchObject({ kind: 'stop', say: 'Qimati1 is refunded. Do not send this parcel.' })
    expect(line(was(X1, { tags: ['hold'] }))).toMatchObject({ kind: 'stop', say: 'Qimati1 is on hold (tag hold). Do not send this parcel.' })
    expect(line(was(X1, { financialStatus: 'PARTIALLY_PAID' }))).toMatchObject({ kind: 'stop', say: 'Qimati1 is not paid (partially paid). Do not send this parcel.' })
    expect(line(was('X5'))).toMatchObject({ kind: 'stop', say: "Shopify does not show Qimati1 sent with this parcel's old number. Do not send this parcel; ask the owner." })
    expect(line(was(X1, { fulfillments: ['f1', 'f2'].map(id => ({ id, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X1 }] })) }))).toMatchObject({ kind: 'stop', say: 'Shopify shows Qimati1 sent in 2 parcels. Do not send this parcel; ask the owner.' })
  })
  it('stops when the address changed after the re-send was booked; an entry that kept none cannot say', () => {
    expect(line(was(X1), { bookedFor: KEY })).toMatchObject({ kind: 'fulfil' })
    expect(line(was(X1), { bookedFor: 'another address' })).toMatchObject({ kind: 'stop', say: "Qimati1's address changed after this slip printed. Do not send this parcel; ask the owner to press Send again." })
  })
  it('a partner goes when it left with the old number; one that did not was never in this parcel', () => {
    expect(line(was(X1), null)).toMatchObject({ kind: 'fulfil', carrying: false })
    expect(line(was('X5'), null)).toBeNull()
    expect(line(was(X1, { cancelledAt: PRINTED }), null)).toMatchObject({ kind: 'out', say: 'Qimati1 is cancelled. Take its items out of the parcel.' })
  })
})
