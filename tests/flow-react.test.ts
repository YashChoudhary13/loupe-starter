import { describe, expect, it } from 'vitest'
import { addressHash, heldReason, lineChanges, officeClosed, react, slipLines, type Action, type FlowOrder, type Rider, type WatchContext, type WatchRow } from '@/lib/flow/react'
import type { SlipStrip } from '@/lib/slips/types'

// Invented orders and numbers; no customer's data. IST = UTC + 5:30, so 11:00Z is 16:30 IST.
const BEFORE_CUTOFF = new Date('2026-12-07T09:00:00Z') // 14:30 IST
const EVENING = new Date('2026-12-07T13:00:00Z') // 18:30 IST

/** The watcher's first tick (fulfilments before it are not compared), with the office printing (OPEN) or not since the
 * last 4:30 pm (CLOSED, R4.8's window). B's real `liveNumbers` and `assignedNumber` read the strips. */
const OPEN: WatchContext = { compareFrom: '2026-12-07T00:00:00Z', officeClosed: false }
const CLOSED: WatchContext = { ...OPEN, officeClosed: true }
type Strip = SlipStrip

const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }],
  lines: [{ title: 'Ring', variantTitle: 'Gold', sku: 'RS101', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }],
  cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const strip = (changes: Partial<Strip> = {}): Strip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X100', addressKey: '' }, ...changes })
/** A PACK slip printed at 10:30 IST for `order(n)` as it is above, carrying X100. */
const row = (n: number, changes: Partial<WatchRow> = {}): WatchRow => ({ id: `row-${n}`, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: strip(), printed_at: '2026-12-07T05:00:00Z', held_at: null, address_key: addressHash(order(n)), lines: slipLines(order(n)), ...changes })
const rider = (n: number, order: FlowOrder | null, held_at: string | null = null): Rider => ({ order_id: gid(n), order_number: n, held_at, order })
const onHold = (n: number, changes: Partial<FlowOrder> = {}) => order(n, { fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'ON_HOLD', holdReasons: ['other'] }], ...changes })
const sentWith = (n: number, numbers: (string | null)[], createdAt = '2026-12-07T10:00:00Z') => ({ id: `gid://shopify/Fulfillment/${n}`, status: 'SUCCESS', createdAt, tracking: numbers.map(number => ({ company: 'DTDC', number })) })
const fulfilled = (n: number, numbers: (string | null)[], changes: Partial<FlowOrder> = {}) => order(n, { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'CLOSED', holdReasons: [] }], fulfillments: [sentWith(n, numbers)], ...changes })
const cancelled = (n: number) => order(n, { cancelledAt: '2026-12-07T08:00:00Z' })
const moved = (n: number, changes: Partial<FlowOrder> = {}) => order(n, { shippingAddress: { ...order(n).shippingAddress!, zip: '110001' }, ...changes })

/** The state an answer leaves, as B's and the watcher's writes leave it: a cancelled number moves to `cancelled`. */
function after(r: WatchRow, actions: readonly Action[]): WatchRow {
  let next = { ...r, strip: { ...r.strip } as Strip }
  for (const a of actions) {
    if (a.do === 'cancel') { const t = next.strip.tracking!; next.strip = { ...next.strip, tracking: { ...t, number: t.number === a.number ? '' : t.number, cancelled: [...(t.cancelled ?? []), a.number] } } }
    if (a.do === 'held') next = { ...next, held_at: a.at }
  }
  return next
}

describe('react: one test per row of the design table (§2.5)', () => {
  it('answers nothing for an order that has not changed since its slip printed', () => {
    expect(react(row(9801), order(9801), BEFORE_CUTOFF, OPEN)).toEqual([])
  })

  it('R5.2: a cancelled, refunded or voided order has its numbers cancelled at once, its pages dropped, the row settled', () => {
    const expected: Action[] = [
      { do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'cancelled' }, { do: 'cancel', courier: 'DTDC', number: 'X101', reason: 'cancelled' },
      { do: 'drop', reason: 'cancelled' }, { do: 'settle', at: BEFORE_CUTOFF.toISOString() },
    ]
    const boxed = row(9801, { strip: strip({ tracking: { number: 'X100', addressKey: '', boxes: [{ number: 'X101' }] } }) })
    expect(react(boxed, cancelled(9801), BEFORE_CUTOFF, OPEN)).toEqual(expected)
    expect(react(boxed, order(9801, { financialStatus: 'REFUNDED' }), BEFORE_CUTOFF, OPEN)).toEqual(expected)
    expect(react(boxed, order(9801, { financialStatus: 'VOIDED' }), BEFORE_CUTOFF, OPEN)).toEqual(expected)
    // A part refund is still a paid order going out.
    expect(react(boxed, order(9801, { financialStatus: 'PARTIALLY_REFUNDED' }), BEFORE_CUTOFF, OPEN)).toEqual([])
    // A rider has no number of its own: nothing to cancel, the scan takes its items out (R7.7).
    const riding = row(9802, { strip: strip({ tracking: undefined, ridesOn: { order: 9801, number: 'X100', courier: 'DTDC' } }) })
    expect(react(riding, cancelled(9802), BEFORE_CUTOFF, OPEN)).toEqual(expected.slice(2))
  })

  it('R5.2 (lead): a cancelled carrying order hands its parcel to its oldest rider still going, and settles once none rides on it', () => {
    const club = (n: number): Action => ({ do: 'queue', kind: 'club', order: { id: gid(n), number: n } })
    const cancel: Action = { do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'cancelled' }
    const riders = [rider(9803, order(9803)), rider(9802, onHold(9802), '2026-12-07T08:00:00Z'), rider(9804, order(9804))]
    expect(react(row(9801, { riders }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toEqual([cancel, { do: 'drop', reason: 'cancelled' }, club(9803)])
    expect(react(row(9801, { riders }), order(9801, { financialStatus: 'REFUNDED' }), BEFORE_CUTOFF, OPEN)).toEqual([cancel, { do: 'drop', reason: 'cancelled' }, club(9803)])
    // The oldest rider is cancelled in the same gap, or held in Shopify before the watcher saw it: the next one gets the page.
    expect(react(row(9801, { riders: [rider(9802, cancelled(9802)), ...riders] }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toContainEqual(club(9803))
    expect(react(row(9801, { riders: [rider(9803, onHold(9803)), riders[2]] }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toContainEqual(club(9804))
    // Twin, 8 Dec (R3.12): a rider partly shipped before this slip printed still has pieces in the parcel and takes it
    // over; a rider with a shipment since the slip printed is not chosen.
    const partBefore = order(9803, { fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sentWith(9803, ['T555'], '2026-12-06T10:00:00Z')] })
    const partSince = order(9803, { fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sentWith(9803, ['T555'])] })
    expect(react(row(9801, { riders: [rider(9803, partBefore), riders[2]] }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toContainEqual(club(9803))
    expect(react(row(9801, { riders: [rider(9803, partSince), riders[2]] }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toContainEqual(club(9804))
    // A rider Shopify did not return is judged by what the watcher saw last.
    expect(react(row(9801, { riders: [rider(9803, null)] }), cancelled(9801), BEFORE_CUTOFF, OPEN)).toContainEqual(club(9803))
    // Run again on the state it leaves: the number is cancelled; once B books 9803 the others ride on it, so this order
    // has no rider left and it settles.
    const left = { ...row(9801), strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X100'] } }), riders: [] }
    expect(react(left, cancelled(9801), BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'drop', reason: 'cancelled' }, { do: 'settle', at: BEFORE_CUTOFF.toISOString() }])
    // Every rider held: no page, each waits for its own release (R4.5), and the row settles.
    expect(react(row(9801, { riders: [riders[1]] }), cancelled(9801), BEFORE_CUTOFF, OPEN).map(a => a.do)).toEqual(['cancel', 'drop', 'settle'])
    // A carrying order put on hold keeps R3.8: its number is cancelled and the whole parcel waits; no club page.
    expect(react(row(9801, { riders }), onHold(9801), BEFORE_CUTOFF, OPEN).map(a => a.do)).toEqual(['cancel', 'held'])
  })

  it('a parcel that left with a rider (fulfilled by itself, as in the Shopify app) is never cancelled under its carrying order', () => {
    const gone = [rider(9802, fulfilled(9802, ['X100']))]
    expect(react(row(9801, { riders: gone }), onHold(9801), EVENING, CLOSED)).toEqual([])
    // Cancelled after its parcel left: nothing to cancel; its own waiting pages go and the row settles (review-e note L).
    expect(react(row(9801, { riders: gone }), cancelled(9801), EVENING, OPEN)).toEqual([{ do: 'drop', reason: 'cancelled' }, { do: 'settle', at: EVENING.toISOString() }])
    expect(react(row(9801, { riders: gone }), moved(9801), EVENING, OPEN)).toEqual([])
    // A rider fulfilled with another number, or before this slip printed, says nothing about this parcel.
    expect(react(row(9801, { riders: [rider(9802, fulfilled(9802, ['X999']))] }), onHold(9801), EVENING, OPEN)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
  })

  it('R4.1, R3.8: a hold after print cancels the number (a carrying order too) and records when the hold was seen', () => {
    const carrying = row(9801, { strip: strip({ with: [{ number: 9802, status: 'In progress' }] }) })
    const answer = react(carrying, onHold(9801), BEFORE_CUTOFF, OPEN)
    expect(answer).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' }, { do: 'held', at: BEFORE_CUTOFF.toISOString() }])
    // State, not events: on the state that answer leaves there is nothing more to do, however often it runs.
    expect(react(after(carrying, answer), onHold(9801), EVENING, CLOSED)).toEqual([])
    // A cancel that did not go through is asked again while the order stays held.
    expect(react({ ...carrying, held_at: BEFORE_CUTOFF.toISOString() }, onHold(9801), EVENING, CLOSED)).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' }])
  })

  it('RULES §0, R1.3: held means the packing-list hold rule or not fully paid, one definition', () => {
    const holds = [
      onHold(9801), order(9801, { note: 'please wait for confirmation' }), order(9801, { tags: ['hold'] }),
      order(9801, { fulfillmentStatus: 'SCHEDULED' }), order(9801, { financialStatus: 'PENDING' }), order(9801, { financialStatus: 'PARTIALLY_PAID' }),
    ]
    for (const fresh of holds) {
      expect(heldReason(fresh)).not.toBe('')
      expect(react(row(9801), fresh, BEFORE_CUTOFF, OPEN)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
    }
    expect(heldReason(order(9801, { financialStatus: 'PENDING' }))).toBe('not fully paid (pending)')
    expect(heldReason(order(9801))).toBe('')
  })

  it('R4.8: a hold first seen while the office is closed alerts the owner once per window day, by order and courier, never a customer', () => {
    const answer = react(row(9801), onHold(9801), EVENING, CLOSED)
    expect(answer).toEqual([
      { do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' },
      { do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-08', headline: 'Qimati9801 was put on hold after the 4:30 pm cutoff.', lines: ['Its DTDC number X100 is being cancelled.', 'Make sure its parcel does not leave.'], orders: [9801] } },
      { do: 'held', at: EVENING.toISOString() },
    ])
    expect(JSON.stringify(answer)).not.toMatch(/Buyer|Main St|9000000001/)
    // Seen after midnight, or retried then: the same window day, the same key, so H sends it once.
    const night = react(row(9801), onHold(9801), new Date('2026-12-07T21:00:00Z'), CLOSED).find(a => a.do === 'alert') // 02:30 IST
    expect(night?.do === 'alert' && night.alert.key).toBe('hold_after_cutoff:9801:2026-12-08')
    expect(react(row(9801), onHold(9801), BEFORE_CUTOFF, OPEN).some(a => a.do === 'alert')).toBe(false)
    // Seen once: the next tick finds held_at set and stays quiet.
    expect(react(after(row(9801), answer), onHold(9801), EVENING, CLOSED)).toEqual([])
  })

  it('R4.8: the window runs from 4:30 pm until the office PC prints by itself again', () => {
    const morning = '2026-12-07T04:00:00Z' // 09:30 IST
    expect(officeClosed(new Date('2026-12-07T10:59:00Z'), morning)).toBe(false) // 16:29 IST, printed this morning
    expect(officeClosed(new Date('2026-12-07T11:00:00Z'), morning)).toBe(true) // 16:30 IST
    expect(officeClosed(new Date('2026-12-07T21:00:00Z'), morning)).toBe(true) // 02:30 IST
    expect(officeClosed(new Date('2026-12-08T03:00:00Z'), morning)).toBe(true) // 08:30 IST, not printed yet today
    expect(officeClosed(new Date('2026-12-08T03:00:00Z'), '2026-12-07T12:00:00Z')).toBe(true) // the button at 17:30 IST does not end it
    expect(officeClosed(new Date('2026-12-08T05:00:00Z'), '2026-12-08T04:30:00Z')).toBe(false) // printed at 10:00 IST
    expect(officeClosed(new Date('2026-12-08T05:00:00Z'), null)).toBe(true)
  })

  it('R4.8: only a hold that is new since print alerts; a parcel with no number of its own says so', () => {
    // Printed as HOLD and held ever since: held_at is set (B at print, or the one pass over rows from before B): quiet.
    const heldAtPrint = row(9801, { mark: 'HOLD', strip: strip({ tracking: undefined }), held_at: '2026-12-07T05:00:00Z' })
    expect(react(heldAtPrint, onHold(9801), EVENING, CLOSED)).toEqual([])
    // Printed as HOLD, released and printed again (B cleared held_at), then held again: new, booked or not.
    const rebooked = row(9801, { mark: 'HOLD', strip: strip({ tracking: { number: 'X200', addressKey: '' } }) })
    expect(react(rebooked, onHold(9801), EVENING, CLOSED).map(a => a.do)).toEqual(['cancel', 'alert', 'held'])
    expect(react({ ...rebooked, strip: strip({ tracking: undefined }) }, onHold(9801), EVENING, CLOSED).map(a => a.do)).toEqual(['alert', 'held'])
    // A rider: nothing of its own to cancel, but its items must come out of the parcel.
    const riding = row(9802, { strip: strip({ tracking: undefined, ridesOn: { order: 9801, number: 'X100', courier: 'DTDC' } }) })
    expect(react(riding, onHold(9802), EVENING, CLOSED).map(a => a.do)).toEqual(['alert', 'held'])
    // A D-series parcel has no number to cancel: the alert is all that stops it.
    const dSeries = row(9803, { strip: strip({ tracking: undefined }) })
    const alert = react(dSeries, onHold(9803), EVENING, CLOSED).find(a => a.do === 'alert')
    expect(alert?.do === 'alert' && alert.alert.lines).toEqual(['Courier: DTDC. No number of its own to cancel.', 'Make sure its parcel does not leave.'])
  })

  it('R4.5: a released hold queues only "Hold -> In progress", every tick until it prints; held_at is B\'s to clear; Loupe never lifts a hold', () => {
    const wasHeld = row(9801, { mark: 'HOLD', strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X100'] } }), held_at: BEFORE_CUTOFF.toISOString() })
    const released = order(9801, { fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] })
    expect(react(wasHeld, released, EVENING, OPEN)).toEqual([{ do: 'queue', kind: 'released' }])
    // Held for an address change, the address edited, then released (review-e P1): still the one page, every tick, never
    // an address page beside it, because the released page books from the order as it is when it prints.
    expect(react(wasHeld, moved(9801, { fulfillmentOrders: released.fulfillmentOrders }), EVENING, OPEN)).toEqual([{ do: 'queue', kind: 'released' }])
    const edited = order(9801, { lines: [...order(9801).lines, { ...order(9801).lines[0], sku: 'AK087', title: 'Anklet' }] })
    // ED: the flag (the scan reads no pages); ED-L (lead, 8 Dec): the Order edited page with the released page, whatever the
    // row's last mark (an order printed HOLD only may have been packed from its HOLD slip, R7.8).
    expect(react(wasHeld, edited, EVENING, OPEN)).toEqual([{ do: 'edited', on: true }, { do: 'queue', kind: 'released' }, { do: 'queue', kind: 'added', detail: { added: [{ title: 'Anklet / Gold', sku: 'AK087', quantity: 2 }], removed: [] } }])
    // B prints it and clears held_at, writing address_key and lines from the order as printed: nothing more to do.
    const printed = { ...wasHeld, held_at: null, address_key: addressHash(moved(9801)), lines: slipLines(moved(9801)), strip: strip({ tracking: { number: 'X300', addressKey: '' } }) }
    expect(react(printed, moved(9801), EVENING, OPEN)).toEqual([])
  })

  it('R5.1: a changed address cancels the number and queues "Address changed, new slip"; its riders split off', () => {
    const answer = react(row(9801), moved(9801), BEFORE_CUTOFF, OPEN)
    expect(answer).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'address' }, { do: 'queue', kind: 'address' }])
    // Until the page prints (B rewrites address_key then), the page stays wanted; B answers 'already'.
    expect(react(after(row(9801), answer), moved(9801), BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'queue', kind: 'address' }])
    // A slip without a number (D tracking, Tirupati, India Post) still prints its new first page.
    expect(react(row(9801, { strip: strip({ tracking: undefined }) }), moved(9801), BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'queue', kind: 'address' }])
    // A held order is the hold's business; its release page carries the new address.
    expect(react(row(9801), onHold(9801, { shippingAddress: moved(9801).shippingAddress }), BEFORE_CUTOFF, OPEN).map(a => a.do)).toEqual(['cancel', 'held'])
    // Another address is another person (R0): the oldest rider still going gets a club page; B decides it by person.
    const riders = [rider(9803, order(9803)), rider(9802, onHold(9802))]
    expect(react(row(9801, { riders }), moved(9801), BEFORE_CUTOFF, OPEN)).toEqual([...answer, { do: 'queue', kind: 'club', order: { id: gid(9803), number: 9803 } }])
  })

  it('R1.4, R5.1: a Need Address slip gets its page when the address arrives; a null address_key is not comparable and queues nothing', () => {
    // B hashes a Need Address row from the order with no address, so the address arriving is a change like any other.
    const waiting = row(9801, { address_key: addressHash(order(9801, { shippingAddress: null })), strip: strip({ tracking: undefined, flags: ['Need Address'], carrier: undefined }) })
    expect(react(waiting, order(9801), BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'queue', kind: 'address' }])
    expect(react(waiting, order(9801, { shippingAddress: null }), BEFORE_CUTOFF, OPEN)).toEqual([])
    // Rows printed before B went live keep null (lead, D195): never a page from a null.
    expect(react({ ...waiting, address_key: null }, order(9801), BEFORE_CUTOFF, OPEN)).toEqual([])
    expect(react(row(9801, { address_key: null }), moved(9801), BEFORE_CUTOFF, OPEN)).toEqual([])
  })

  it('R5.3: items added while In progress queue "Order edited, added items"; the number stays; B works the lines out at print', () => {
    const ring = order(9801).lines[0]
    const edited = order(9801, { lines: [{ ...ring, unfulfilledQuantity: 3, quantity: 3 }, { ...ring, title: 'Anklet', variantTitle: null, sku: 'AK087', quantity: 1, unfulfilledQuantity: 1 }] })
    expect(react(row(9801), edited, BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'edited', on: true }, { do: 'queue', kind: 'added', detail: { added: [{ title: 'Ring / Gold', sku: 'RS101', quantity: 1 }, { title: 'Anklet', sku: 'AK087', quantity: 1 }], removed: [] } }])
    // A removal alone prints the page too, so a refunded piece is not packed (lead: "Order edited, removed items" on top).
    const removed = order(9801, { lines: [{ ...ring, unfulfilledQuantity: 0 }] })
    expect(react(row(9801), removed, BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'edited', on: true }, { do: 'queue', kind: 'added', detail: { added: [], removed: [{ title: 'Ring / Gold', sku: 'RS101', quantity: 2 }] } }])
    // Not In progress: its slip will carry the edited items; no page, but the flag (ED), so no door sends it once marked.
    expect(react(row(9801), { ...edited, fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] }, BEFORE_CUTOFF, OPEN)).toEqual([{ do: 'edited', on: true }])
    // A row printed before D195 stored no lines: nothing to compare with.
    expect(react(row(9801, { lines: null }), edited, BEFORE_CUTOFF, OPEN)).toEqual([])
    expect(lineChanges(slipLines(edited), slipLines(edited))).toEqual({ added: [], removed: [] })
  })

  it('R6.3: a fulfilment with the number Loupe assigned settles the row; any other number, a cancelled one or none alerts the team once', () => {
    const settle: Action = { do: 'settle', at: EVENING.toISOString() }
    const mismatch = (headline: string): Action => ({ do: 'alert', alert: { kind: 'mismatch', key: 'mismatch:gid://shopify/Fulfillment/9801', headline, orders: [9801] } })
    expect(react(row(9801), fulfilled(9801, ['X100']), EVENING, OPEN)).toEqual([settle])
    expect(react(row(9801), fulfilled(9801, [' x100 ']), EVENING, OPEN)).toEqual([settle]) // typed by hand
    expect(react(row(9801), fulfilled(9801, ['X999']), EVENING, OPEN)).toEqual([mismatch("Qimati9801 was fulfilled with X999; Loupe's number is X100."), settle])
    expect(react(row(9801), fulfilled(9801, [null]), EVENING, OPEN)).toEqual([mismatch("Qimati9801 was fulfilled without a tracking number; Loupe's number is X100."), settle])
    const cancelledOnSlip = row(9801, { strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X100'] } }) })
    expect(react(cancelledOnSlip, fulfilled(9801, ['X100']), EVENING, OPEN)).toEqual([mismatch('Qimati9801 was fulfilled with X100, a cancelled number.'), settle])
    // For a club the assigned number is the parcel's: a rider fulfilled with the carrying number is right...
    const riding = row(9801, { strip: strip({ tracking: undefined, ridesOn: { order: 9800, number: 'X050', courier: 'DTDC' } }), parcelCancelled: [] })
    expect(react(riding, fulfilled(9801, ['X050']), EVENING, OPEN)).toEqual([settle])
    expect(react(riding, fulfilled(9801, ['X100']), EVENING, OPEN)).toEqual([mismatch("Qimati9801 was fulfilled with X100; Loupe's number is X050."), settle])
    // ...unless the carrying order's number was cancelled (held, address changed) before B moved the rider (review-e P3).
    expect(react({ ...riding, parcelCancelled: ['X050'] }, fulfilled(9801, ['X050']), EVENING, OPEN)).toEqual([mismatch('Qimati9801 was fulfilled with X050, a cancelled number.'), settle])
    // Nothing assigned (D tracking, Tirupati, India Post, By hand): the hand list's number is fine.
    expect(react(row(9801, { strip: strip({ tracking: undefined }) }), fulfilled(9801, ['D12345678']), EVENING, OPEN)).toEqual([settle])
    // A fulfilment made before the watcher's first tick is not compared.
    expect(react(row(9801), fulfilled(9801, ['X999']), EVENING, { ...OPEN, compareFrom: '2026-12-07T12:00:00Z' })).toEqual([settle])
  })

  it('R6.3: a parcel that has left is never cancelled; a part fulfilment is compared and the row stays watched', () => {
    const part = fulfilled(9801, ['X999'], { fulfillmentStatus: 'PARTIALLY_FULFILLED' })
    expect(react(row(9801), part, EVENING, OPEN).map(a => a.do)).toEqual(['alert'])
    expect(react(row(9801), { ...part, note: 'hold', cancelledAt: '2026-12-07T12:00:00Z' }, EVENING, OPEN).some(a => a.do === 'cancel')).toBe(false)
    // A cancelled fulfilment sent nothing: the order is read as unsent again.
    const undone = order(9801, { fulfillments: [{ ...sentWith(9801, ['X100']), status: 'CANCELLED' }] })
    expect(react(row(9801), { ...undone, note: 'hold' }, BEFORE_CUTOFF, OPEN)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
  })

  it('an order part fulfilled before its slip printed keeps every rule: that fulfilment is not this parcel (review-e P9)', () => {
    const before = { fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [sentWith(9801, ['T555'], '2026-12-06T10:00:00Z')] }
    expect(react(row(9801), order(9801, { ...before, note: 'hold' }), BEFORE_CUTOFF, OPEN)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
    expect(react(row(9801), order(9801, { ...before, cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, OPEN)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'cancelled' })
    // Once the rest leaves with Loupe's number, only that fulfilment is compared.
    const done = order(9801, { fulfillmentStatus: 'FULFILLED', fulfillments: [...before.fulfillments, sentWith(9802, ['X100'])] })
    expect(react(row(9801), done, EVENING, OPEN)).toEqual([{ do: 'settle', at: EVENING.toISOString() }])
  })

  it('leaves a baseline row alone: Loupe printed no slip for it', () => {
    expect(react(row(9801, { mark: 'BASELINE' }), onHold(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), EVENING, CLOSED)).toEqual([])
  })
})
