import { describe, expect, it } from 'vitest'
import type { CourierId } from '@/lib/couriers/types'
import { addressHash, heldReason, lineChanges, react, slipLines, type Action, type FlowOrder, type ReactContext, type WatchRow } from '@/lib/flow/react'
import type { SlipStrip, SlipTracking } from '@/lib/slips/types'

// Invented orders and numbers; no customer's data. IST = UTC + 5:30, so 11:00Z is 16:30 IST.
const BEFORE_CUTOFF = new Date('2026-12-07T09:00:00Z') // 14:30 IST
const AT_CUTOFF = new Date('2026-12-07T11:00:00Z') // 16:30 IST
const EVENING = new Date('2026-12-07T13:00:00Z') // 18:30 IST

/** B's strip as the design grows it (§2.9); stand-ins for B's `liveNumbers` and `assignedNumber` until B lands. */
type Strip = SlipStrip & { ridesOn?: { order: number; number: string; courier: CourierId }; tracking?: SlipTracking & { courier?: CourierId; boxes?: { number: string }[] } }
const liveNumbers = (strip: Strip) => { const t = strip.tracking; return t ? [t.number, ...(t.boxes ?? []).map(box => box.number)].filter(Boolean).map(number => ({ courier: t.courier ?? 'DTDC' as CourierId, number })) : [] }
const assignedNumber = (strip: Strip) => strip.tracking?.number || strip.ridesOn?.number || null
const ctx: ReactContext = { liveNumbers, assignedNumber, compareFrom: '2026-12-07T00:00:00Z' }

const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }],
  lines: [{ title: 'Ring', variantTitle: 'Gold', sku: 'RS101', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }],
  cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const strip = (changes: Partial<Strip> = {}): Strip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X100', addressKey: '' }, ...changes })
/** A PACK slip printed for `order(n)` as it is above, carrying X100. */
const row = (n: number, changes: Partial<WatchRow> = {}): WatchRow => ({ order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: strip(), held_at: null, address_key: addressHash(order(n)), lines: slipLines(order(n)), ...changes })
const onHold = (n: number, changes: Partial<FlowOrder> = {}) => order(n, { fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'ON_HOLD', holdReasons: ['other'] }], ...changes })
const fulfilled = (n: number, numbers: (string | null)[], changes: Partial<FlowOrder> = {}) => order(n, { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'CLOSED', holdReasons: [] }], fulfillments: [{ id: `gid://shopify/Fulfillment/${n}`, status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', tracking: numbers.map(number => ({ company: 'DTDC', number })) }], ...changes })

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
    expect(react(row(9801), order(9801), BEFORE_CUTOFF, ctx)).toEqual([])
  })

  it('R5.2: a cancelled, refunded or voided order has its numbers cancelled at once, its pages dropped, the row settled', () => {
    const expected: Action[] = [
      { do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'cancelled' }, { do: 'cancel', courier: 'DTDC', number: 'X101', reason: 'cancelled' },
      { do: 'drop', reason: 'cancelled' }, { do: 'settle', at: BEFORE_CUTOFF.toISOString() },
    ]
    const boxed = row(9801, { strip: strip({ tracking: { number: 'X100', addressKey: '', boxes: [{ number: 'X101' }] } }) })
    expect(react(boxed, order(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, ctx)).toEqual(expected)
    expect(react(boxed, order(9801, { financialStatus: 'REFUNDED' }), BEFORE_CUTOFF, ctx)).toEqual(expected)
    expect(react(boxed, order(9801, { financialStatus: 'VOIDED' }), BEFORE_CUTOFF, ctx)).toEqual(expected)
    // A part refund is still a paid order going out.
    expect(react(boxed, order(9801, { financialStatus: 'PARTIALLY_REFUNDED' }), BEFORE_CUTOFF, ctx)).toEqual([])
    // A rider has no number of its own: nothing to cancel, the scan takes its items out (R7.7).
    const rider = row(9802, { strip: strip({ tracking: undefined, ridesOn: { order: 9801, number: 'X100', courier: 'DTDC' } }) })
    expect(react(rider, order(9802, { cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, ctx)).toEqual(expected.slice(2))
  })

  it('R5.2 (lead): a cancelled carrying order queues a club page for its oldest rider not held; the riders move in B, not here', () => {
    const riders = [{ order_id: gid(9803), order_number: 9803, held_at: null }, { order_id: gid(9802), order_number: 9802, held_at: '2026-12-07T08:00:00Z' }, { order_id: gid(9804), order_number: 9804, held_at: null }]
    const carrying = row(9801, { riders })
    const club: Action = { do: 'queue', kind: 'club', order: { id: gid(9803), number: 9803 } }
    const expected: Action[] = [{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'cancelled' }, { do: 'drop', reason: 'cancelled' }, club, { do: 'settle', at: BEFORE_CUTOFF.toISOString() }]
    expect(react(carrying, order(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, ctx)).toEqual(expected)
    expect(react(carrying, order(9801, { financialStatus: 'REFUNDED' }), BEFORE_CUTOFF, ctx)).toEqual(expected)
    // Run again on the state it leaves: the number is cancelled, and once B books 9803 the others ride on it, so this
    // order has no riders left and nothing more happens.
    expect(react(after({ ...carrying, riders: [] }, expected), order(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, ctx).map(a => a.do)).toEqual(['drop', 'settle'])
    // Every rider held: no page; each waits for its own release (R4.5).
    expect(react(row(9801, { riders: [riders[1]] }), order(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), BEFORE_CUTOFF, ctx).some(a => a.do === 'queue')).toBe(false)
    // A carrying order put on hold keeps R3.8: its number is cancelled and the whole parcel waits; no club page.
    expect(react(carrying, onHold(9801), BEFORE_CUTOFF, ctx).map(a => a.do)).toEqual(['cancel', 'held'])
  })

  it('R4.1, R3.8: a hold after print cancels the number (a carrying order too) and records when the hold was seen', () => {
    const carrying = row(9801, { strip: strip({ with: [{ number: 9802, status: 'In progress' }] }) })
    const answer = react(carrying, onHold(9801), BEFORE_CUTOFF, ctx)
    expect(answer).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' }, { do: 'held', at: BEFORE_CUTOFF.toISOString() }])
    // State, not events: on the state that answer leaves there is nothing more to do, however often it runs.
    expect(react(after(carrying, answer), onHold(9801), EVENING, ctx)).toEqual([])
    // A cancel that did not go through is asked again while the order stays held.
    expect(react({ ...carrying, held_at: BEFORE_CUTOFF.toISOString() }, onHold(9801), EVENING, ctx)).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' }])
  })

  it('RULES §0, R1.3: held means the packing-list hold rule or not fully paid, one definition', () => {
    const holds = [
      onHold(9801), order(9801, { note: 'please wait for confirmation' }), order(9801, { tags: ['hold'] }),
      order(9801, { fulfillmentStatus: 'SCHEDULED' }), order(9801, { financialStatus: 'PENDING' }), order(9801, { financialStatus: 'PARTIALLY_PAID' }),
    ]
    for (const fresh of holds) {
      expect(heldReason(fresh)).not.toBe('')
      expect(react(row(9801), fresh, BEFORE_CUTOFF, ctx)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
    }
    expect(heldReason(order(9801, { financialStatus: 'PENDING' }))).toBe('not fully paid (pending)')
    expect(heldReason(order(9801))).toBe('')
  })

  it('R4.8: a hold first seen at or after 4:30 pm alerts the owner once, by order and courier, never a customer', () => {
    const answer = react(row(9801), onHold(9801), AT_CUTOFF, ctx)
    expect(answer).toEqual([
      { do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' },
      { do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-07', headline: 'Qimati9801 was put on hold after 4:30 pm.', lines: ['Its DTDC number X100 is being cancelled.', 'Make sure its parcel does not leave.'], orders: [9801] } },
      { do: 'held', at: AT_CUTOFF.toISOString() },
    ])
    expect(JSON.stringify(answer)).not.toMatch(/Buyer|Main St|9000000001/)
    expect(react(row(9801), onHold(9801), new Date('2026-12-07T10:59:59Z'), ctx).some(a => a.do === 'alert')).toBe(false) // 16:29:59 IST
    // Seen once: the next tick finds held_at set and stays quiet.
    expect(react(after(row(9801), answer), onHold(9801), EVENING, ctx)).toEqual([])
  })

  it('R4.8: only a hold that is new since print alerts; a parcel with no number of its own says so', () => {
    // Printed as HOLD and held ever since (a row from before D195 has no held_at): not a new hold.
    const heldAtPrint = row(9801, { mark: 'HOLD', strip: strip({ tracking: undefined }) })
    expect(react(heldAtPrint, onHold(9801), EVENING, ctx)).toEqual([{ do: 'held', at: EVENING.toISOString() }])
    // Printed as HOLD, released and booked, then held again: new.
    const rebooked = row(9801, { mark: 'HOLD', strip: strip({ tracking: { number: 'X200', addressKey: '' } }) })
    expect(react(rebooked, onHold(9801), EVENING, ctx).map(a => a.do)).toEqual(['cancel', 'alert', 'held'])
    // A rider: nothing of its own to cancel, but its items must come out of the parcel.
    const rider = row(9802, { strip: strip({ tracking: undefined, ridesOn: { order: 9801, number: 'X100', courier: 'DTDC' } }) })
    expect(react(rider, onHold(9802), EVENING, ctx).map(a => a.do)).toEqual(['alert', 'held'])
    // A D-series parcel has no number to cancel: the alert is all that stops it.
    const dSeries = row(9803, { strip: strip({ tracking: undefined }) })
    const alert = react(dSeries, onHold(9803), EVENING, ctx).find(a => a.do === 'alert')
    expect(alert?.do === 'alert' && alert.alert.lines).toEqual(['Courier: DTDC. No number of its own to cancel.', 'Make sure its parcel does not leave.'])
  })

  it('R4.5: a released hold queues the "Hold -> In progress" page first, then clears held_at; Loupe never lifts a hold itself', () => {
    const wasHeld = row(9801, { mark: 'HOLD', strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X100'] } }), held_at: BEFORE_CUTOFF.toISOString() })
    const answer = react(wasHeld, order(9801, { fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] }), EVENING, ctx)
    expect(answer).toEqual([{ do: 'queue', kind: 'released' }, { do: 'held', at: null }])
    // The released page books from the order as it is then, so an address changed while held adds no page of its own.
    const moved = order(9801, { shippingAddress: { ...order(9801).shippingAddress!, address1: '7 New Rd' } })
    expect(react(wasHeld, moved, EVENING, ctx)).toEqual(answer)
    expect(react(after(wasHeld, answer), order(9801), EVENING, ctx)).toEqual([])
    expect(answer.some(a => a.do === 'cancel')).toBe(false)
  })

  it('R5.1: a changed address cancels the number and queues "Address changed, new slip"', () => {
    const moved = order(9801, { shippingAddress: { ...order(9801).shippingAddress!, zip: '110001' } })
    const answer = react(row(9801), moved, BEFORE_CUTOFF, ctx)
    expect(answer).toEqual([{ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'address' }, { do: 'queue', kind: 'address' }])
    // Until the page prints (B rewrites address_key then), the page stays wanted; B answers 'already'.
    expect(react(after(row(9801), answer), moved, BEFORE_CUTOFF, ctx)).toEqual([{ do: 'queue', kind: 'address' }])
    // A slip without a number (D tracking, Tirupati, India Post) still prints its new first page.
    expect(react(row(9801, { strip: strip({ tracking: undefined }) }), moved, BEFORE_CUTOFF, ctx)).toEqual([{ do: 'queue', kind: 'address' }])
    // A held order is the hold's business; its release page carries the new address.
    expect(react(row(9801), onHold(9801, { shippingAddress: moved.shippingAddress }), BEFORE_CUTOFF, ctx).map(a => a.do)).toEqual(['cancel', 'held'])
  })

  it('R1.4, R5.1: a Need Address slip gets its page when the address arrives; a null address_key is not comparable and queues nothing', () => {
    // B hashes a Need Address row from the order with no address, so the address arriving is a change like any other.
    const waiting = row(9801, { address_key: addressHash(order(9801, { shippingAddress: null })), strip: strip({ tracking: undefined, flags: ['Need Address'], carrier: undefined }) })
    expect(react(waiting, order(9801), BEFORE_CUTOFF, ctx)).toEqual([{ do: 'queue', kind: 'address' }])
    expect(react(waiting, order(9801, { shippingAddress: null }), BEFORE_CUTOFF, ctx)).toEqual([])
    // Rows printed before B went live keep null (lead, D195): never a page from a null.
    expect(react({ ...waiting, address_key: null }, order(9801), BEFORE_CUTOFF, ctx)).toEqual([])
    expect(react(row(9801, { address_key: null }), order(9801, { shippingAddress: { ...order(9801).shippingAddress!, zip: '110001' } }), BEFORE_CUTOFF, ctx)).toEqual([])
  })

  it('R5.3: items added while In progress queue "Order edited, added items" with what was added and removed; the number stays', () => {
    const ring = order(9801).lines[0]
    const edited = order(9801, { lines: [{ ...ring, unfulfilledQuantity: 3, quantity: 3 }, { ...ring, title: 'Anklet', variantTitle: null, sku: 'AK087', quantity: 1, unfulfilledQuantity: 1 }] })
    expect(react(row(9801), edited, BEFORE_CUTOFF, ctx)).toEqual([{ do: 'queue', kind: 'added', detail: { added: [{ title: 'Ring / Gold', sku: 'RS101', quantity: 1 }, { title: 'Anklet', sku: 'AK087', quantity: 1 }], removed: [] } }])
    // A removed piece is listed as "Removed, do not pack" (B prints it); a removal alone prints the page too (lead's default, D195).
    const removed = order(9801, { lines: [{ ...ring, unfulfilledQuantity: 0 }] })
    expect(react(row(9801), removed, BEFORE_CUTOFF, ctx)).toEqual([{ do: 'queue', kind: 'added', detail: { added: [], removed: [{ title: 'Ring / Gold', sku: 'RS101', quantity: 2 }] } }])
    // Not In progress: its slip will carry the edited items; nothing extra.
    expect(react(row(9801), { ...edited, fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] }, BEFORE_CUTOFF, ctx)).toEqual([])
    // A row printed before D195 stored no lines: nothing to compare with.
    expect(react(row(9801, { lines: null }), edited, BEFORE_CUTOFF, ctx)).toEqual([])
    expect(lineChanges(slipLines(edited), slipLines(edited))).toEqual({ added: [], removed: [] })
  })

  it('R6.3: a fulfilment with the number Loupe assigned settles the row; any other number, a cancelled one or none alerts the team once', () => {
    const settle: Action = { do: 'settle', at: EVENING.toISOString() }
    const mismatch = (headline: string): Action => ({ do: 'alert', alert: { kind: 'mismatch', key: 'mismatch:gid://shopify/Fulfillment/9801', headline, orders: [9801] } })
    expect(react(row(9801), fulfilled(9801, ['X100']), EVENING, ctx)).toEqual([settle])
    expect(react(row(9801), fulfilled(9801, [' x100 ']), EVENING, ctx)).toEqual([settle]) // typed by hand
    expect(react(row(9801), fulfilled(9801, ['X999']), EVENING, ctx)).toEqual([mismatch("Qimati9801 was fulfilled with X999; Loupe's number is X100."), settle])
    expect(react(row(9801), fulfilled(9801, [null]), EVENING, ctx)).toEqual([mismatch("Qimati9801 was fulfilled without a tracking number; Loupe's number is X100."), settle])
    const cancelledOnSlip = row(9801, { strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X100'] } }) })
    expect(react(cancelledOnSlip, fulfilled(9801, ['X100']), EVENING, ctx)).toEqual([mismatch('Qimati9801 was fulfilled with X100, a cancelled number.'), settle])
    // For a club the assigned number is the parcel's: a rider fulfilled with the carrying number is right.
    const rider = row(9801, { strip: strip({ tracking: undefined, ridesOn: { order: 9800, number: 'X050', courier: 'DTDC' } }) })
    expect(react(rider, fulfilled(9801, ['X050']), EVENING, ctx)).toEqual([settle])
    expect(react(rider, fulfilled(9801, ['X100']), EVENING, ctx)).toEqual([mismatch("Qimati9801 was fulfilled with X100; Loupe's number is X050."), settle])
    // Nothing assigned (D tracking, Tirupati, India Post, By hand): the hand list's number is fine.
    expect(react(row(9801, { strip: strip({ tracking: undefined }) }), fulfilled(9801, ['D12345678']), EVENING, ctx)).toEqual([settle])
    // A fulfilment made before the watcher's first tick is not compared.
    expect(react(row(9801), fulfilled(9801, ['X999']), EVENING, { ...ctx, compareFrom: '2026-12-07T12:00:00Z' })).toEqual([settle])
  })

  it('R6.3: a parcel that has left is never cancelled; a part fulfilment is compared and the row stays watched', () => {
    const part = fulfilled(9801, ['X999'], { fulfillmentStatus: 'PARTIALLY_FULFILLED' })
    expect(react(row(9801), part, EVENING, ctx).map(a => a.do)).toEqual(['alert'])
    expect(react(row(9801), { ...part, note: 'hold', cancelledAt: '2026-12-07T12:00:00Z' }, EVENING, ctx).some(a => a.do === 'cancel')).toBe(false)
    // A cancelled fulfilment sent nothing: the order is read as unsent again.
    const undone = order(9801, { fulfillments: [{ id: 'f', status: 'CANCELLED', createdAt: '2026-12-07T10:00:00Z', tracking: [{ company: 'DTDC', number: 'X100' }] }] })
    expect(react(row(9801), { ...undone, note: 'hold' }, BEFORE_CUTOFF, ctx)[0]).toEqual({ do: 'cancel', courier: 'DTDC', number: 'X100', reason: 'hold' })
  })

  it('leaves a baseline row alone: Loupe printed no slip for it', () => {
    expect(react(row(9801, { mark: 'BASELINE' }), onHold(9801, { cancelledAt: '2026-12-07T08:00:00Z' }), EVENING, ctx)).toEqual([])
  })
})
