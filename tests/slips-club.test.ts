import { describe, expect, it } from 'vitest'
import { decideParcel, decideWith, personKey, travellers, type ClubMember, type ParcelDecision } from '@/lib/slips/club'
import type { SlipOrder } from '@/lib/slips/types'

/** R3 of the order-flow rules (7 Dec 2026): which order's slip carries the club's tracking number. Every name, address,
 * phone and number below is invented. Order numbers grow with age: 100 is older than 101. */
const NOW = new Date('2026-12-07T06:00:00Z') // 11:30 IST
const ago = (days: number, minutes = 0) => new Date(NOW.getTime() - days * 86_400_000 - minutes * 60_000).toISOString()
const SAME = 'testbuyer|1mainstreet|302001|9800000001'
const M = (number: number, o: Partial<ClubMember> = {}): ClubMember => ({ number, person: SAME, held: false, printedAt: null, printingNow: false, live: null, ridesOn: null, roll: false, ...o })
const dtdc = (number: string) => ({ courier: 'DTDC' as const, number })
const delhivery = (number: string) => ({ courier: 'Delhivery' as const, number })
/** A slip printed yesterday that carries a live number. */
const booked = (number: number, live: ClubMember['live'] = dtdc(`X9000${number}`)) => M(number, { printedAt: ago(1), live })
/** R3.9's Delhivery re-booking is off in Loupe (lead, 7 Dec); these tests keep its path proven with it on. */
const decide = (self: ClubMember, group: ClubMember[], answers: Record<number, 'here' | 'left'> = {}) => decideWith(true)(self, group, NOW, answers)
const BOOK: ParcelDecision = { kind: 'book' }
const ride = (on: number, cancel: number[] = [], rebook = false): ParcelDecision => ({ kind: 'ride', on, cancel, rebook })

describe('R0: a club is the same person (name, address, pincode, phone)', () => {
  const order = (address1: string, phone: string, name = 'Test Buyer'): SlipOrder => ({
    id: 'gid://shopify/Order/1', name: 'Qimati1', createdAt: '2026-12-07T05:00:00Z', note: null, tags: [], email: null, phone: null,
    financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 100, customer: null, billingAddress: null,
    shippingAddress: { name, phone, address1, address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
    fulfillmentOrders: [], lines: [],
  })
  it('matches the same person written with other case, spacing, punctuation and +91', () => {
    expect(personKey(order('1, Main Street', '+91 98000 00001'))).toBe(personKey(order('1 main street', '9800000001', 'TEST  buyer')))
  })
  it('tells another address, another name or another phone apart', () => {
    const one = personKey(order('1 Main Street', '9800000001'))
    expect(personKey(order('2 Main Street', '9800000001'))).not.toBe(one)
    expect(personKey(order('1 Main Street', '9800000001', 'Other Buyer'))).not.toBe(one)
    expect(personKey(order('1 Main Street', '9800000002'))).not.toBe(one)
  })
  it('never rides on the same customer at another address: the new order is booked alone', () => {
    expect(decide(M(102), [booked(101, dtdc('X900101'))].map(m => ({ ...m, person: 'testbuyer|2mainstreet|302001|9800000001' })))).toEqual(BOOK)
  })
  it('ignores the order itself when the group lists it', () => {
    expect(decide(M(102), [M(102, { live: dtdc('X900102') })])).toEqual(BOOK)
  })
})

describe('R3.1: the new order is itself held: HOLD slip, nothing is sent', () => {
  it('is never decided here: the print pipeline prints HOLD and never asks', () => {
    expect(() => decide(M(102, { held: true }), [booked(101)])).toThrow(/held/)
  })
  it('a newer held order changes nothing for the older one: it is booked alone', () => {
    expect(decide(M(101), [M(102, { held: true, printingNow: true })])).toEqual(BOOK)
  })
  it('a newer held order is never ridden, even with a number not yet cancelled', () => {
    expect(decide(M(101), [M(102, { held: true, printedAt: ago(1), live: dtdc('X900102') })])).toEqual(BOOK)
  })
})

describe('R3.2: the older order has already left: the new order goes alone with its own number', () => {
  it('a fulfilled order is not open, so the group is empty and the new order is booked', () => {
    expect(decide(M(102), [])).toEqual(BOOK)
  })
  it('an older order the desk said has left counts the same, live number or not', () => {
    expect(decide(M(102), [M(101, { printedAt: ago(4), live: dtdc('X900101') })], { 101: 'left' })).toEqual(BOOK)
  })
})

describe('R3.3: an older printed slip carries a live number and has not left: the new order rides on it', () => {
  it('rides on a DTDC number with nothing cancelled and nothing booked again', () => {
    expect(decide(M(102), [booked(101)])).toEqual(ride(101))
  })
  it('rides on the carrying order, never on an older order that itself rides', () => {
    expect(decide(M(102), [booked(100), M(101, { printedAt: ago(1), ridesOn: 100 })])).toEqual(ride(100))
  })
  it('rides even when a held older order is in the same parcel (it went in under R3.4)', () => {
    expect(decide(M(102), [M(100, { held: true, printedAt: ago(1) }), booked(101)])).toEqual(ride(101))
  })
})

describe('R3.4: the older order is held, or printed without a number: the new order is booked and they go in its parcel', () => {
  it('an older held order: the new order is booked', () => {
    expect(decide(M(102), [M(101, { held: true, printedAt: ago(1) })])).toEqual(BOOK)
  })
  it('an older order printed without a number (its booking failed): the new order is booked', () => {
    expect(decide(M(102), [M(101, { printedAt: ago(1) })])).toEqual(BOOK)
  })
  it('an older order printed with a roll sticker, said to be still here (R3.10): the new order is booked', () => {
    expect(decide(M(102), [M(101, { printedAt: ago(1), roll: true })], { 101: 'here' })).toEqual(BOOK)
  })
  it('held and number-less older orders together: the new order is booked', () => {
    expect(decide(M(103), [M(100, { held: true, printedAt: ago(2) }), M(101, { printedAt: ago(1) }), M(102, { held: true, printedAt: ago(1) })])).toEqual(BOOK)
  })
})

describe('R3.5: club orders that print together, none printed before: the oldest order that is not held is booked', () => {
  const together = [M(101, { held: true, printingNow: true }), M(102, { printingNow: true }), M(103, { printingNow: true })]
  it('the oldest not held is booked, the held oldest goes in its parcel', () => {
    expect(decide(together[1], together)).toEqual(BOOK)
  })
  it('once it has its number, the newer order rides on it, not booked again even on Delhivery (booked with the club)', () => {
    const afterBooking = [together[0], { ...together[1], live: delhivery('DL000000000102') }, together[2]]
    expect(decide(together[2], afterBooking)).toEqual(ride(102))
  })
  it('until it has its number the newer order waits for it, never books a second number', () => {
    expect(decide(together[2], together)).toEqual({ kind: 'wait', on: 102 })
  })
})

describe('R3.6: an older order printed more than 3 days ago, neither held nor fulfilled: ask "Is this order still in the office?"', () => {
  const old = M(101, { printedAt: ago(4), live: dtdc('X900101') })
  it('asks before clubbing', () => {
    expect(decide(M(102), [old])).toEqual({ kind: 'ask', older: 101 })
  })
  it('"Still here": decided again with the answer, it rides on the older number', () => {
    expect(decide(M(102), [old], { 101: 'here' })).toEqual(ride(101))
  })
  it('"It has left": the new order is booked alone', () => {
    expect(decide(M(102), [old], { 101: 'left' })).toEqual(BOOK)
  })
  it('more than 3 days means more: exactly 3 days does not ask, 3 days and a minute does', () => {
    expect(decide(M(102), [{ ...old, printedAt: ago(3) }])).toEqual(ride(101))
    expect(decide(M(102), [{ ...old, printedAt: ago(3, 1) }])).toEqual({ kind: 'ask', older: 101 })
  })
  it('a held older order is not asked about: it is set aside, and the new order is booked (R3.4)', () => {
    expect(decide(M(102), [M(101, { held: true, printedAt: ago(5) })])).toEqual(BOOK)
  })
  it('asks about the oldest first, then the next once that is answered', () => {
    const group = [M(100, { printedAt: ago(6) }), old]
    expect(decide(M(102), group)).toEqual({ kind: 'ask', older: 100 })
    expect(decide(M(102), group, { 100: 'here' })).toEqual({ kind: 'ask', older: 101 })
    expect(decide(M(102), group, { 100: 'here', 101: 'here' })).toEqual(ride(101))
  })
  it('a stale order that has left drops out; a fresher live number is still ridden', () => {
    expect(decide(M(102), [M(100, { printedAt: ago(6), live: dtdc('X900100') }), booked(101)], { 100: 'left' })).toEqual(ride(101))
  })
  it('a HOLD slip is not a slip that could leave: an order released after its HOLD slip is never asked about, and it carries', () => {
    expect(decide(M(102, { printingNow: true }), [M(101)])).toEqual({ kind: 'wait', on: 101 }) // 101: HOLD slip only, printedAt null
  })
  it('a rider is not asked about, its carrying order is, and the answer covers both: one parcel, one answer', () => {
    const parcel = [M(100, { printedAt: ago(5), live: dtdc('X900100') }), M(101, { printedAt: ago(5), ridesOn: 100 })]
    expect(decide(M(102), parcel)).toEqual({ kind: 'ask', older: 100 })
    expect(decide(M(102), parcel, { 100: 'here' })).toEqual(ride(100))
    expect(decide(M(102), parcel, { 100: 'left' })).toEqual(BOOK)
    expect(travellers(M(102), parcel, { 100: 'left' }, BOOK)).toEqual([])
  })
})

describe('R3.10 (lead): a roll-sticker order is never carried silently: its parcel has most likely left, so the desk is asked', () => {
  const roll = M(101, { printedAt: ago(0, 60), roll: true }) // printed an hour ago with a sticker from the roll
  it('asks about it whatever its age', () => {
    expect(decide(M(102), [roll])).toEqual({ kind: 'ask', older: 101 })
  })
  it('"Still here": printed without a number (R3.4), so the new order is booked and the roll order travels in it', () => {
    expect(decide(M(102), [roll], { 101: 'here' })).toEqual(BOOK)
    expect(travellers(M(102), [roll], { 101: 'here' }, BOOK)).toEqual([101])
  })
  it('"It has left": the new order is booked and the roll order is left out', () => {
    expect(decide(M(102), [roll], { 101: 'left' })).toEqual(BOOK)
    expect(travellers(M(102), [roll], { 101: 'left' }, BOOK)).toEqual([])
  })
  it('a held roll order is not asked about: it is set aside, and the new order is booked (R3.4)', () => {
    expect(decide(M(102), [{ ...roll, held: true }])).toEqual(BOOK)
  })
})

describe('R3.7: two older orders both carry live numbers: the oldest number is kept, the others are cancelled', () => {
  it('keeps the oldest, cancels the other, and that order rides too', () => {
    expect(decide(M(102), [booked(101), booked(100)])).toEqual(ride(100, [101]))
  })
  it('cancels every newer live number when there are three', () => {
    expect(decide(M(103), [booked(100), booked(101), booked(102)])).toEqual(ride(100, [101, 102]))
  })
  it('a held order\'s number is never in the cancel list (the watcher cancels it, R4.1)', () => {
    expect(decide(M(103), [booked(100), { ...booked(101), held: true }, booked(102)])).toEqual(ride(100, [102]))
  })
  it('"Still here" for a stale oldest keeps its number over a fresher one', () => {
    expect(decide(M(102), [M(100, { printedAt: ago(6), live: dtdc('X900100') }), booked(101)], { 100: 'here' })).toEqual(ride(100, [101]))
  })
})

describe('R3.8: the carrying order is put on hold before the parcel leaves: the whole parcel waits for the release', () => {
  // Its number is cancelled by the watcher; its riders stay printed without a number of their own.
  const parcel = [M(100, { held: true, printedAt: ago(1) }), M(101, { printedAt: ago(1), ridesOn: 100 })]
  it('the held carrier is never ridden, even before its number is cancelled', () => {
    expect(decide(M(102), [{ ...parcel[0], live: dtdc('X900100') }, parcel[1]])).toEqual(BOOK)
  })
  it('a new order then is booked and the held parcel goes in it (R3.4, owner)', () => {
    expect(decide(M(102), parcel)).toEqual(BOOK)
  })
  it('released, the carrier rides on that new number (R4.5), not booked again: it was counted in that booking', () => {
    expect(decide(M(100, { printedAt: ago(1) }), [parcel[1], M(102, { printedAt: ago(0), live: delhivery('DL000000000102') })])).toEqual(ride(102))
  })
})

describe('R3.9, with the Delhivery re-booking on: DTDC keeps the number and the desk weighs; Delhivery is booked again with the joint weight', () => {
  it('DTDC: no re-booking', () => {
    expect(decide(M(102), [booked(101, dtdc('X900101'))])).toEqual(ride(101, [], false))
  })
  it('Delhivery printed before: booked again', () => {
    expect(decide(M(102), [booked(101, delhivery('DL000000000101'))])).toEqual(ride(101, [], true))
  })
  it('Delhivery kept over a cancelled DTDC number: booked again with the cancelled order\'s pieces', () => {
    expect(decide(M(102), [M(100, { printedAt: ago(0), live: delhivery('DL000000000100') }), booked(101, dtdc('X900101'))])).toEqual(ride(100, [101], true))
  })
  it('Delhivery booked in this request for the club printing together: not booked again (R3.5)', () => {
    expect(decide(M(102), [M(101, { printingNow: true, live: delhivery('DL000000000101') })])).toEqual(ride(101, [], false))
  })
})

describe('R3.9 as set today (lead, 7 Dec): Delhivery keeps its number like DTDC until the owner answers', () => {
  it('rides on a Delhivery number printed before without booking it again', () => {
    expect(decideParcel(M(102), [booked(101, delhivery('DL000000000101'))], NOW, {})).toEqual(ride(101, [], false))
    expect(decideParcel(M(102), [M(100, { printedAt: ago(0), live: delhivery('DL000000000100') }), booked(101)], NOW, {})).toEqual(ride(100, [101], false))
  })
  it('decides everything else as with the re-booking on', () => {
    expect(decideParcel(M(102), [M(101, { printedAt: ago(4), live: delhivery('DL000000000101') })], NOW, {})).toEqual({ kind: 'ask', older: 101 })
    expect(decideParcel(M(102, { printingNow: true }), [M(101)], NOW, {})).toEqual({ kind: 'wait', on: 101 })
  })
})

describe('R4.5: a hold is released: ride on an order already booked; if none, it is booked', () => {
  // A released order whose only paper is its HOLD slip has printedAt null: a HOLD slip never leaves the office.
  it('rides on an older booked order, and a Delhivery number is booked again with its pieces', () => {
    expect(decide(M(102), [booked(101, dtdc('X900101'))])).toEqual(ride(101))
    expect(decide(M(102), [booked(101, delhivery('DL000000000101'))])).toEqual(ride(101, [], true))
  })
  it('rides on a newer order booked while it was held (R3.4), without booking it again', () => {
    expect(decide(M(101), [M(102, { printedAt: ago(1), live: delhivery('DL000000000102') })])).toEqual(ride(102))
  })
  it('asks about a newer carrier printed more than 3 days ago, as about an older one (R3.6)', () => {
    expect(decide(M(101), [M(102, { printedAt: ago(4), live: delhivery('DL000000000102') })])).toEqual({ kind: 'ask', older: 102 })
  })
  it('a newer Delhivery number kept over a cancelled one is booked again: the cancelled order was never counted in it', () => {
    expect(decide(M(101), [M(102, { printedAt: ago(1), live: delhivery('DL000000000102') }), booked(103)])).toEqual(ride(102, [103], true))
  })
  it('no booked partner: it is booked', () => {
    expect(decide(M(101), [])).toEqual(BOOK)
  })
  it('other held orders of the customer stay held: never ridden, and it is booked', () => {
    expect(decide(M(101), [M(100, { held: true, printedAt: ago(2), live: dtdc('X900100') }), M(102, { held: true, printedAt: ago(1) })])).toEqual(BOOK)
  })
  it('released together with a newer first slip: the released order is the older, so it is booked and the newer rides on it', () => {
    expect(decide(M(101, { printingNow: true }), [M(102, { printingNow: true })])).toEqual(BOOK)
    expect(decide(M(102, { printingNow: true }), [M(101, { printingNow: true, live: dtdc('X900101') })])).toEqual(ride(101))
  })
  it('a slip that printed with a number (cancelled on the hold) cannot print again: it waits for a newer order due to carry', () => {
    expect(decide(M(101, { printedAt: ago(1) }), [M(102, { printingNow: true })])).toEqual({ kind: 'wait', on: 102 })
  })
})

describe('One parcel, one fate: the carrying order is red, so its club waits with it', () => {
  it('waits on a red older order rather than booking a second number', () => {
    expect(decide(M(102, { printingNow: true }), [M(101)])).toEqual({ kind: 'wait', on: 101 })
  })
  it('waits on the oldest, not on an order that is waiting itself', () => {
    expect(decide(M(103, { printingNow: true }), [M(101), M(102)])).toEqual({ kind: 'wait', on: 101 })
  })
  it('waits on an order riding without a slip yet (a crash between its decision and the print): it is decided again first', () => {
    expect(decide(M(102, { printingNow: true }), [M(100, { held: true, printedAt: ago(1) }), M(101, { ridesOn: 100 })])).toEqual({ kind: 'wait', on: 101 })
  })
  it('a red older order that is held is not waited for: the new order is booked (R3.4)', () => {
    expect(decide(M(102, { printingNow: true }), [M(101, { held: true })])).toEqual(BOOK)
  })
})

describe('Riders follow their parcel (design 2.4 points 4 and 6): nobody is left riding on a cancelled number', () => {
  it('book: the held and number-less older orders travel in it (R3.4); a held newer one only if it rode on a cancelled number', () => {
    const group = [M(100, { held: true, printedAt: ago(2) }), M(101, { printedAt: ago(1) }), M(102, { held: true }), M(104, { held: true, ridesOn: 100 }), M(105, { held: true })]
    expect(travellers(M(103), group, {}, BOOK)).toEqual([100, 101, 102, 104])
  })
  it('book: an order with a live number of its own never travels: a held one\'s is cancelled by the watcher first', () => {
    expect(travellers(M(102), [M(101, { held: true, printedAt: ago(1), live: dtdc('X900101') })], {}, BOOK)).toEqual([])
  })
  it('a carrier held, a rider left on its cancelled number, then a release: every order ends on one live number', () => {
    // 102 held, HOLD slip; 103 is booked and 102 travels in it (R3.4).
    expect(decide(M(103), [M(102, { held: true })])).toEqual(BOOK)
    expect(travellers(M(103), [M(102, { held: true })], {}, BOOK)).toEqual([102])
    // 104 rides on 103 (R3.3).
    expect(decide(M(104), [M(102, { held: true, ridesOn: 103 }), booked(103)])).toEqual(ride(103))
    // 103 is held: its number is cancelled (R3.8). 102 is released: it is booked, and 104 moves to it.
    const before = [M(103, { held: true, printedAt: ago(1) }), M(104, { printedAt: ago(1), ridesOn: 103 })]
    expect(decide(M(102, { ridesOn: 103 }), before)).toEqual(BOOK)
    expect(travellers(M(102, { ridesOn: 103 }), before, {}, BOOK)).toEqual([104])
    // 103 is released: it rides on 102, and nobody is left on 103's cancelled number.
    const after = [M(102, { printedAt: ago(0), live: dtdc('X900102') }), M(104, { printedAt: ago(1), ridesOn: 102 })]
    expect(decide(M(103, { printedAt: ago(1) }), after)).toEqual(ride(102, [], false))
    expect(travellers(M(103, { printedAt: ago(1) }), after, {}, ride(102))).toEqual([])
  })
  it('R3.7: the cancelled order and the orders riding on it move to the kept number', () => {
    const group = [booked(100), booked(101), M(102, { printedAt: ago(1), ridesOn: 101 })]
    expect(decide(M(104), group)).toEqual(ride(100, [101]))
    expect(travellers(M(104), group, {}, ride(100, [101]))).toEqual([101, 102])
  })
  it('ride: the orders riding on this one follow it to the kept number', () => {
    expect(travellers(M(103, { printedAt: ago(1) }), [booked(100), M(104, { printedAt: ago(1), ridesOn: 103 })], {}, ride(100))).toEqual([104])
  })
  it('ask and wait move nobody; another person never travels', () => {
    expect(travellers(M(102), [M(101, { printedAt: ago(1) })], {}, { kind: 'wait', on: 101 })).toEqual([])
    expect(travellers(M(102), [M(101, { printedAt: ago(1) })], {}, { kind: 'ask', older: 101 })).toEqual([])
    expect(travellers(M(102), [{ ...M(101, { printedAt: ago(1) }), person: 'otherbuyer|9side|302001|9800000009' }], {}, BOOK)).toEqual([])
  })
})
