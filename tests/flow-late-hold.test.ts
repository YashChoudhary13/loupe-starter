import { afterEach, describe, expect, it, vi } from 'vitest'
import { addressHash, lateCancel as cancelWhen, lateHold, react, slipLines, type Action, type FlowOrder, type WatchContext, type WatchRow } from '@/lib/flow/react'
import { ALERT_CHANNELS } from '@/lib/flow/types'
import type { SlipStrip } from '@/lib/slips/types'

/** D215 (partner round 4, the departure window): with AUTO_FULFIL=on a hold first seen from the window's start (DTDC 15:00,
 * Delhivery 10:45 IST since the owner's times of 16 Dec; never on a Sunday) until 09:00 the next morning, on a number whose page printed before it (or with no print time), keeps its
 * number until that 09:00 and tells the team and the owner at once. Invented orders and numbers; times are IST. */
const ist = (day: number, hhmm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+05:30`)
const OPEN: WatchContext = { compareFrom: '2026-12-01T00:00:00Z', officeClosed: false }
const CLOSED: WatchContext = { ...OPEN, officeClosed: true }
/** The watcher passes the switch (`serverEnv.autoFulfil === 'on'`) in the context; react reads nothing else. */
const ON_OPEN: WatchContext = { ...OPEN, autoFulfil: true }, ON_CLOSED: WatchContext = { ...CLOSED, autoFulfil: true }
const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(9801), name: 'Qimati9801', createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: 'Buyer', phone: null, address1: '1 Main St', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  fulfillmentOrders: [{ id: 'fo', status: 'IN_PROGRESS', holdReasons: [] }],
  lines: [{ title: 'Ring', variantTitle: null, sku: 'RS101', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }],
  cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const onHold = order({ fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo', status: 'ON_HOLD', holdReasons: ['other'] }] })
const DTDC: Partial<SlipStrip> = { carrier: 'DTDC', tracking: { number: 'X100', addressKey: '' } }
const DELHIVERY: Partial<SlipStrip> = { carrier: 'Delhivery', tracking: { number: '53190000000001', addressKey: '', courier: 'Delhivery' } }
/** A row first printed at `printed`, its own number booked by that same page (`booked`, as the watcher reads it with AUTO_FULFIL on). */
const row = (printed: Date, strip: Partial<SlipStrip> = DTDC, changes: Partial<WatchRow> = {}): WatchRow => ({ id: 'row', order_id: gid(9801), order_name: 'Qimati9801', order_number: 9801, mark: 'PACK',
  strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ...strip }, printed_at: printed.toISOString(), held_at: null, address_key: addressHash(order()), lines: slipLines(order()),
  ...(strip.tracking?.number ? { booked: { [strip.tracking.number]: printed.toISOString() } } : {}), ...changes })
/** The state an answer leaves: a cancelled number moves to `cancelled`, the held mark is written. */
function after(r: WatchRow, actions: readonly Action[]): WatchRow {
  let next = { ...r, strip: { ...r.strip } }
  for (const a of actions) {
    if (a.do === 'cancel') { const t = next.strip.tracking!; next.strip = { ...next.strip, tracking: { ...t, number: t.number === a.number ? '' : t.number, cancelled: [...(t.cancelled ?? []), a.number] } } }
    if (a.do === 'held') next = { ...next, held_at: a.at }
  }
  return next
}
const cancel = (number = 'X100'): Action => ({ do: 'cancel', courier: number.startsWith('X') ? 'DTDC' : 'Delhivery', number, reason: 'hold' })
/** What a late hold's wait ends with (review, defect 1b): the watcher asks the courier before any cancel. */
const lateCancel = (number = 'X100'): Action => ({ do: 'ask', courier: number.startsWith('X') ? 'DTDC' : 'Delhivery', numbers: [number] })
const held = (at: Date): Action => ({ do: 'held', at: at.toISOString() })
const late = (key: string, headline: string, last: string): Action => ({ do: 'alert', alert: { kind: 'hold_after_cutoff', key, headline, lines: ['If the parcel is still in the office, take it out.', last], orders: [9801] } })
const PRINTED = ist(7, '10:30')
const DTDC_LATE = late('hold_after_cutoff:9801:2026-12-08:X100', 'Qimati9801 was put on hold after 3:00 pm.', 'Its DTDC number X100 is cancelled tomorrow morning if the courier never scans it.')
afterEach(() => { vi.unstubAllEnvs() })

describe('D215: off, shadow or unset, a hold after print cancels at once (R4.1, R4.8 as today)', () => {
  it('a hold at 16:45 on a slip printed at 10:30', () => {
    for (const ctx of [CLOSED, { ...CLOSED, autoFulfil: false }]) expect(react(row(PRINTED), onHold, ist(7, '16:45'), ctx).map(a => a.do)).toEqual(['cancel', 'alert', 'held'])
    expect(ALERT_CHANNELS.hold_after_cutoff).toEqual(['owner'])
  })
  it('review, defect 1 (a): the switch comes from the watcher\'s context only; the environment alone changes nothing here', () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    expect(react(row(PRINTED), onHold, ist(7, '16:45'), CLOSED).map(a => a.do)).toEqual(['cancel', 'alert', 'held'])
  })
})

describe('D215: AUTO_FULFIL=on, DTDC (from 15:00, partner round 4)', () => {
  it('a hold first seen at 16:45 keeps its number, tells the team and the owner at once, office open or not', () => {
    expect(react(row(PRINTED), onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([DTDC_LATE, held(ist(7, '16:45'))])
    expect(react(row(PRINTED), onHold, ist(7, '16:45'), ON_OPEN)).toEqual([DTDC_LATE, held(ist(7, '16:45'))])
  })
  it('the number waits through the evening and the night; from 09:00 the next morning the courier is asked (the watcher cancels when it has not got it)', () => {
    const seen = after(row(PRINTED), react(row(PRINTED), onHold, ist(7, '16:45'), ON_CLOSED))
    expect(react(seen, onHold, ist(7, '20:00'), ON_CLOSED)).toEqual([])
    expect(react(seen, onHold, ist(8, '08:59'), ON_CLOSED)).toEqual([])
    const morning = react(seen, onHold, ist(8, '09:00'), ON_CLOSED)
    expect(morning).toEqual([lateCancel()])
    expect(react(after(seen, [cancel()]), onHold, ist(8, '09:03'), ON_OPEN)).toEqual([]) // unproven: cancelled, nothing more to do
  })
  it('round 4: from 15:00 sharp it is late, at 14:59 today\'s rule; a slip printed inside the window but before the hold is late too', () => {
    const sharp = late('hold_after_cutoff:9801:2026-12-07:X100', 'Qimati9801 was put on hold after 3:00 pm.', 'Its DTDC number X100 is cancelled tomorrow morning if the courier never scans it.') // 15:00 is still that day's window (R0)
    expect(react(row(PRINTED), onHold, ist(7, '15:00'), ON_OPEN)).toEqual([sharp, held(ist(7, '15:00'))])
    expect(react(row(PRINTED), onHold, ist(7, '14:59'), ON_OPEN)).toEqual([cancel(), held(ist(7, '14:59'))])
    for (const printed of [ist(7, '16:30'), ist(7, '17:00')]) expect(react(row(printed), onHold, ist(7, '18:00'), ON_CLOSED)).toEqual([DTDC_LATE, held(ist(7, '18:00'))])
  })
  it('round 4: a number with no print time (a row from before the print queue) is protected, never a bypass', () => {
    expect(react(row(PRINTED, DTDC, { booked: {} }), onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([DTDC_LATE, held(ist(7, '16:45'))])
  })
  it('a slip printed on an earlier day is late too; a hold first seen the next day from 09:00 is today\'s rule', () => {
    expect(react(row(ist(6, '15:00')), onHold, ist(7, '17:00'), ON_CLOSED)).toEqual([DTDC_LATE, held(ist(7, '17:00'))])
    expect(react(row(PRINTED), onHold, ist(8, '09:30'), ON_OPEN)).toEqual([cancel(), held(ist(8, '09:30'))])
  })
  it('a hold first seen after midnight is late, and its number goes at 09:00 that morning', () => {
    const answer = react(row(PRINTED), onHold, ist(8, '02:30'), ON_CLOSED)
    expect(answer).toEqual([late('hold_after_cutoff:9801:2026-12-08:X100', 'Qimati9801 was put on hold after 3:00 pm.', 'Its DTDC number X100 is cancelled this morning if the courier never scans it.'), held(ist(8, '02:30'))])
    expect(react(after(row(PRINTED), answer), onHold, ist(8, '08:59'), ON_CLOSED)).toEqual([])
    expect(react(after(row(PRINTED), answer), onHold, ist(8, '09:00'), ON_CLOSED)).toEqual([lateCancel()])
  })
  it('lateHold: the 09:00 after a hold seen in the departure window on a number printed before it (or with no print time), or null', () => {
    const at = PRINTED.toISOString()
    expect([lateHold('DTDC', at, ist(7, '15:00')), lateHold('DTDC', at, ist(8, '08:59')), lateHold('DTDC', ist(7, '16:30').toISOString(), ist(7, '20:00'))]).toEqual([ist(8, '09:00'), ist(8, '09:00'), ist(8, '09:00')])
    expect([lateHold('DTDC', at, ist(7, '14:59')), lateHold('DTDC', at, ist(8, '09:00')), lateHold('DTDC', ist(7, '20:00').toISOString(), ist(7, '20:00'))]).toEqual([null, null, null])
    expect([lateHold('DTDC', undefined, ist(7, '15:30')), lateHold('DTDC', undefined, ist(7, '14:00'))]).toEqual([ist(8, '09:00'), null])
    expect([lateHold('Delhivery', at, ist(7, '10:45')), lateHold('Delhivery', ist(7, '09:00').toISOString(), ist(7, '10:44'))]).toEqual([ist(8, '09:00'), null])
  })
})

describe('D215: AUTO_FULFIL=on, Delhivery (from 10:45, it picks up 11:00 to 14:00)', () => {
  it('printed at 10:00 and held at 11:45: not cancelled, told at once; cancelled from 09:00 the next morning', () => {
    const printed = ist(7, '10:00'), answer = react(row(printed, DELHIVERY), onHold, ist(7, '11:45'), ON_OPEN)
    expect(answer).toEqual([late('hold_after_cutoff:9801:2026-12-07:53190000000001', 'Qimati9801 was put on hold after 10:45 am.', 'Its Delhivery number 53190000000001 is cancelled tomorrow morning if the courier never scans it.'), held(ist(7, '11:45'))])
    expect(react(after(row(printed, DELHIVERY), answer), onHold, ist(7, '18:00'), ON_CLOSED)).toEqual([])
    expect(react(after(row(printed, DELHIVERY), answer), onHold, ist(8, '09:00'), ON_OPEN)).toEqual([lateCancel('53190000000001')])
  })
  it('before 10:45: today\'s rule; round 4: a slip printed at 12:00 and held at 13:00 is late too', () => {
    expect(react(row(ist(7, '10:00'), DELHIVERY), onHold, ist(7, '10:44'), ON_OPEN)).toEqual([cancel('53190000000001'), held(ist(7, '10:44'))])
    expect(react(row(ist(6, '14:00'), DELHIVERY), onHold, ist(7, '10:00'), ON_OPEN)).toEqual([cancel('53190000000001'), held(ist(7, '10:00'))])
    expect(react(row(ist(7, '12:00'), DELHIVERY), onHold, ist(7, '13:00'), ON_OPEN).map(a => a.do)).toEqual(['alert', 'held'])
  })
})

describe('D215: AUTO_FULFIL=on leaves everything else as it was', () => {
  it('a parcel with no number of its own and no carrier (D tracking) gets R4.8\'s alert as today', () => {
    const dSeries = row(PRINTED, { carrier: 'DTDC', dTracking: true })
    expect(react(dSeries, onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([
      { do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-08', headline: 'Qimati9801 was put on hold after the 4:30 pm cutoff.', lines: ['Courier: DTDC. No number of its own to cancel.', 'Make sure its parcel does not leave.'], orders: [9801] } },
      held(ist(7, '16:45'))])
  })
  it('a hold first seen before 16:30 whose cancel did not go through yet is asked again after it, as today', () => {
    expect(react(row(PRINTED, DTDC, { held_at: ist(7, '14:00').toISOString() }), onHold, ist(7, '17:00'), ON_CLOSED)).toEqual([cancel()])
  })
  it('a late hold whose parcel then leaves, or whose hold is lifted, follows the rules for those: never a cancel', () => {
    const seen = after(row(PRINTED), react(row(PRINTED), onHold, ist(7, '16:45'), ON_CLOSED))
    const sent = order({ fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f1', status: 'SUCCESS', createdAt: ist(7, '18:10').toISOString(), tracking: [{ company: 'DTDC', number: 'X100' }] }] })
    expect(react(seen, sent, ist(7, '18:15'), ON_CLOSED)).toEqual([{ do: 'settle', at: ist(7, '18:15').toISOString() }])
    const lifted = order({ fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: 'fo', status: 'OPEN', holdReasons: [] }] })
    expect(react(seen, lifted, ist(7, '18:15'), ON_CLOSED)).toEqual([{ do: 'queue', kind: 'released' }]) // R4.5: its page books again at print
  })
})

describe('D215 review, defect 2: each number is judged by its own slip, and each late alert has its own key', () => {
  const R48 = (numbers: string, key = 'hold_after_cutoff:9801:2026-12-08'): Action => ({ do: 'alert', alert: { kind: 'hold_after_cutoff', key, headline: 'Qimati9801 was put on hold after the 4:30 pm cutoff.', lines: [`Its ${numbers} is being cancelled.`, 'Make sure its parcel does not leave.'], orders: [9801] } })
  it('held at 16:40, released and printed again at 17:00 with X200, held again at 17:10: X200 waits too (round 4), told under a new key', () => {
    const first = react(row(PRINTED), onHold, ist(7, '16:40'), ON_CLOSED)
    expect(first).toEqual([DTDC_LATE, held(ist(7, '16:40'))])
    // The released page printed by the button at 17:00: X100 cancelled at print, X200 booked by that page, held_at cleared.
    const again = row(PRINTED, { carrier: 'DTDC', tracking: { number: 'X200', addressKey: '', cancelled: ['X100'] } }, { booked: { X200: ist(7, '17:00').toISOString() } })
    const second = react(again, onHold, ist(7, '17:10'), ON_CLOSED)
    expect(second).toEqual([late('hold_after_cutoff:9801:2026-12-08:X200', 'Qimati9801 was put on hold after 3:00 pm.', 'Its DTDC number X200 is cancelled tomorrow morning if the courier never scans it.'), held(ist(7, '17:10'))])
    expect(first[0]).not.toEqual(second[0]) // two keys: H sends both
  })
  it('round 4: a number whose booking time is not known is protected, never a bypass', () => {
    expect(react(row(PRINTED, DTDC, { booked: undefined }), onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([DTDC_LATE, held(ist(7, '16:45'))])
  })
  it('round 4: a second box booked inside the window but before the hold waits with the first, in one alert', () => {
    const boxed = row(PRINTED, { carrier: 'DTDC', tracking: { number: 'X100', addressKey: '', boxes: [{ number: 'X101' }] } }, { booked: { X100: PRINTED.toISOString(), X101: ist(7, '17:00').toISOString() } })
    expect(react(boxed, onHold, ist(7, '17:10'), ON_CLOSED)).toEqual([late('hold_after_cutoff:9801:2026-12-08:X100,X101', 'Qimati9801 was put on hold after 3:00 pm.', 'Its DTDC number X100, DTDC number X101 is cancelled tomorrow morning if the courier never scans it.'), held(ist(7, '17:10'))])
  })
  it('a hold before the window, office closed or not, is cancelled with R4.8\'s words as before', () => {
    expect(react(row(PRINTED), onHold, ist(7, '14:00'), ON_CLOSED)).toEqual([cancel(), R48('DTDC number X100', 'hold_after_cutoff:9801:2026-12-07'), held(ist(7, '14:00'))])
  })
})

describe('D215 review, defect 1b: a late hold\'s wait ends with the courier being asked, not with a cancel', () => {
  it('only that one: a hold before the pickup time, or a number booked after it, cancels as before; the switch off never marks', () => {
    expect(react(row(PRINTED), onHold, ist(7, '14:59'), ON_OPEN)).toEqual([cancel(), held(ist(7, '14:59'))])
    const seen = after(row(PRINTED), react(row(PRINTED), onHold, ist(7, '16:45'), ON_CLOSED))
    expect(react(seen, onHold, ist(8, '09:30'), CLOSED)).toEqual([cancel()]) // switched off since: today's cancel, no courier read
    expect(react(seen, onHold, ist(9, '10:00'), ON_OPEN)).toEqual([lateCancel()]) // still held the day after: asked again
  })
})

describe('D215 review, defect 1d: with the switch not on, react asks nothing and reads no booking time', () => {
  it('holds every 30 minutes over two days, first seen or seen before, DTDC and Delhivery, booked before or after the cutoff', () => {
    const times = Array.from({ length: 96 }, (_, i) => new Date(ist(7, '00:00').getTime() + i * 30 * 60_000))
    let answers = 0
    for (const strip of [DTDC, DELHIVERY]) for (const printed of [ist(6, '15:00'), ist(7, '10:30'), ist(7, '17:00')]) for (const now of times) for (const heldAt of [null, ist(6, '20:00').toISOString(), ist(7, '16:45').toISOString()]) {
      if (heldAt && Date.parse(heldAt) > now.getTime()) continue
      for (const ctx of [CLOSED, OPEN, { ...CLOSED, autoFulfil: false }]) {
        const answer = react(row(printed, strip, { held_at: heldAt }), onHold, now, ctx)
        expect(answer).toEqual(react(row(printed, strip, { held_at: heldAt, booked: undefined }), onHold, now, ctx))
        expect(answer.some(a => a.do === 'ask' || (a.do === 'alert' && a.alert.key.split(':').length > 3))).toBe(false)
        answers++
      }
    }
    expect(answers).toBeGreaterThan(2000)
  })
})

describe('D215 seam B (partner review 3, failure 4): a parcel of several boxes is asked about as one order', () => {
  it('when the wait ends, one ask names every live number of the order, a box booked later too', () => {
    const boxed = row(PRINTED, { carrier: 'DTDC', tracking: { number: 'X100', addressKey: '', boxes: [{ number: 'X101' }] } }, { booked: { X100: PRINTED.toISOString(), X101: ist(7, '17:00').toISOString() }, held_at: ist(7, '17:10').toISOString() })
    expect(react(boxed, onHold, ist(8, '09:00'), ON_CLOSED)).toEqual([{ do: 'ask', courier: 'DTDC', numbers: ['X100', 'X101'] }])
  })
})

describe('D215 seam D (partner review 3, failure 1): a printed rider put on hold is told at once, at any hour', () => {
  const riding = row(PRINTED, { carrier: 'DTDC', ridesOn: { order: 9800, number: 'X050', courier: 'DTDC' } })
  // Round 4, item 5: inside the departure window (DTDC from 15:00) the parcel may have left, so a second line says what then.
  // Ruling 5 (owner, 16 Dec 22:30): no piece is taken out of a clubbed parcel; its newest order decides, so a held newest rider
  // keeps the whole parcel back. A row whose parcel's orders are not known is told as the newest (never silence).
  const told = (at: Date, gone = at.getTime() >= ist(7, '15:00').getTime()): Action => ({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:9801:${at.getTime() < ist(7, '16:31').getTime() ? '2026-12-07' : '2026-12-08'}:rider`, headline: 'Qimati9801 is on hold and is packed in Qimati9800\'s parcel (X050).', lines: ['Keep the whole parcel back.', ...(gone ? ['If the parcel has already left, tell the owner.'] : [])], orders: [9801] } })
  it('on: at 14:00 with the office open, and at 17:00 in place of R4.8\'s words, one alert; once', () => {
    expect(react(riding, onHold, ist(7, '14:00'), ON_OPEN)).toEqual([told(ist(7, '14:00')), held(ist(7, '14:00'))])
    expect(react(riding, onHold, ist(7, '17:00'), ON_CLOSED)).toEqual([told(ist(7, '17:00')), held(ist(7, '17:00'))])
    expect([react(riding, onHold, ist(7, '14:59'), ON_OPEN)[0], react(riding, onHold, ist(7, '15:00'), ON_OPEN)[0]]).toEqual([told(ist(7, '14:59'), false), told(ist(7, '15:00'), true)])
    expect(react({ ...riding, held_at: ist(7, '14:00').toISOString() }, onHold, ist(7, '17:00'), ON_CLOSED)).toEqual([])
  })
  it('off: as today (nothing in office hours; R4.8\'s words after the cutoff)', () => {
    expect(react(riding, onHold, ist(7, '14:00'), OPEN)).toEqual([held(ist(7, '14:00'))])
    expect(react(riding, onHold, ist(7, '17:00'), CLOSED).map(a => a.do === 'alert' ? a.alert.headline : a.do)).toEqual(['Qimati9801 was put on hold after the 4:30 pm cutoff.', 'held'])
  })
})

describe('D215 seam C (partner review 3, failure 3): when an automatic cancel of a number Loupe booked may go', () => {
  it('DTDC, its page printed at 10:30: as today before 15:00; from 15:00 and through the night it waits for 09:00; by day after, the courier first', () => {
    const printed = ist(7, '10:30').toISOString()
    expect([cancelWhen('DTDC', printed, ist(7, '14:59')), cancelWhen('DTDC', printed, ist(7, '15:00')), cancelWhen('DTDC', printed, ist(8, '02:00'))]).toEqual([null, ist(8, '09:00'), ist(8, '09:00')])
    expect([cancelWhen('DTDC', printed, ist(8, '09:05')), cancelWhen('DTDC', printed, ist(9, '14:59')), cancelWhen('DTDC', printed, ist(9, '15:00'))]).toEqual(['ask', 'ask', ist(10, '09:00')])
  })
  it('round 4: a page printed inside the window (17:00) is covered from then; one printed this morning is as today until 15:00', () => {
    const printed = ist(7, '17:00').toISOString()
    expect([cancelWhen('DTDC', printed, ist(7, '16:59')), cancelWhen('DTDC', printed, ist(7, '18:00')), cancelWhen('DTDC', printed, ist(8, '09:05'))]).toEqual([null, ist(8, '09:00'), 'ask'])
    expect([cancelWhen('DTDC', ist(8, '09:30').toISOString(), ist(8, '10:00')), cancelWhen('DTDC', ist(8, '09:30').toISOString(), ist(8, '15:00'))]).toEqual([null, ist(9, '09:00')])
  })
  it('round 4: no print time is protected, never a bypass', () => {
    expect([cancelWhen('DTDC', undefined, ist(7, '15:30')), cancelWhen('DTDC', undefined, ist(8, '10:00')), cancelWhen('Delhivery', undefined, ist(8, '10:00'))]).toEqual([ist(8, '09:00'), 'ask', 'ask'])
  })
  it('Delhivery, printed at 10:00: from its 10:45 window', () => {
    const printed = ist(7, '10:00').toISOString()
    expect([cancelWhen('Delhivery', printed, ist(7, '10:44')), cancelWhen('Delhivery', printed, ist(7, '12:00')), cancelWhen('Delhivery', printed, ist(8, '10:00'))]).toEqual([null, ist(8, '09:00'), 'ask'])
  })
})

describe('D215 partner round 5, item e: a printed rider cancelled in Shopify is told at once, not dropped in silence', () => {
  // His replay: a cancelled rider dropped and settled without a warning. With AUTO_FULFIL on there is no hand-over scan to stop it.
  const riding = row(PRINTED, { carrier: 'DTDC', ridesOn: { order: 9800, number: 'X050', courier: 'DTDC' } })
  const cancelled = order({ cancelledAt: '2026-12-07T11:30:00Z', fulfillmentStatus: 'UNFULFILLED' })
  // Ruling 5 (c): a cancelled order's pieces must not ship, and no piece is taken out at the stack: the whole parcel is kept back.
  const told = (key: string, gone: boolean): Action => ({ do: 'alert', alert: { kind: 'hold_after_cutoff', key, headline: 'Qimati9801 was cancelled and is packed in Qimati9800\'s parcel (X050).', lines: ['Keep the whole parcel back.', ...(gone ? ['If the parcel has already left, tell the owner.'] : []), 'Ask the owner.'], orders: [9801] } })
  it('on, inside the window (17:00): the pieces alert with the window line, then the drop and the settle as before', () => {
    expect(react(riding, cancelled, ist(7, '17:00'), ON_CLOSED)).toEqual([{ do: 'drop', reason: 'cancelled' }, told('hold_after_cutoff:9801:2026-12-08:cancelled', true), { do: 'settle', at: expect.any(String) }])
  })
  it('on, before the window (11:00): the same alert in one line; not on: as today, a silent drop and settle', () => {
    expect(react(riding, cancelled, ist(7, '11:00'), ON_OPEN)[1]).toEqual(told('hold_after_cutoff:9801:2026-12-07:cancelled', false))
    expect(react(riding, cancelled, ist(7, '17:00'), CLOSED).map(a => a.do)).toEqual(['drop', 'settle'])
  })
})

describe('the owner\'s times (16 Dec): Delhivery from 10:45, DTDC from 15:00, never a pickup on Sunday', () => {
  // 12 Dec 2026 is a Saturday, 13 Dec a Sunday, 14 Dec a Monday.
  it('Delhivery\'s window opens at 10:45 (it picks up 11:00 to 14:00)', () => {
    const at = ist(9, '09:00').toISOString()
    expect([lateHold('Delhivery', at, ist(9, '10:44')), lateHold('Delhivery', at, ist(9, '10:45'))]).toEqual([null, ist(10, '09:00')])
    expect([cancelWhen('Delhivery', at, ist(9, '10:44')), cancelWhen('Delhivery', at, ist(9, '10:45'))]).toEqual([null, ist(10, '09:00')])
  })
  it('no window opens on a Sunday: a hold seen Sunday afternoon or that night on a parcel printed on Sunday is cancelled at once', () => {
    const sunday = ist(13, '10:00').toISOString()
    expect([lateHold('DTDC', sunday, ist(13, '16:00')), lateHold('DTDC', sunday, ist(14, '02:00')), lateHold('Delhivery', sunday, ist(13, '12:00'))]).toEqual([null, null, null])
    expect([cancelWhen('DTDC', sunday, ist(13, '16:00')), cancelWhen('DTDC', sunday, ist(14, '02:00')), cancelWhen('DTDC', sunday, ist(14, '10:00'))]).toEqual([null, null, null])
  })
  it('Saturday\'s window still runs to Sunday 09:00, and a parcel printed before it is asked about until a window that existed is past it', () => {
    const saturday = ist(12, '10:30').toISOString()
    expect([lateHold('DTDC', saturday, ist(12, '16:00')), lateHold('DTDC', saturday, ist(13, '08:00'))]).toEqual([ist(13, '09:00'), ist(13, '09:00')])
    // It may have gone with Saturday's van: on Sunday, that night and on Monday by day the courier is asked first, never a blind cancel.
    expect([cancelWhen('DTDC', saturday, ist(13, '10:00')), cancelWhen('DTDC', saturday, ist(13, '16:00')), cancelWhen('DTDC', saturday, ist(14, '02:00')), cancelWhen('DTDC', saturday, ist(14, '10:00'))]).toEqual(['ask', 'ask', 'ask', 'ask'])
    expect(cancelWhen('DTDC', undefined, ist(13, '16:00'))).toBe('ask') // no print time is protected, Sundays too
  })
  it('the watcher: a hold seen on Sunday at 16:00 on a slip printed that morning cancels at once and tells no late hold', () => {
    expect(react(row(ist(13, '10:00')), onHold, ist(13, '16:00'), ON_OPEN)).toEqual([cancel(), held(ist(13, '16:00'))])
  })
})

describe('ruling 5 (owner, 16 Dec 22:30): the newest order of a clubbed parcel decides for the whole parcel', () => {
  // 9800 carries X050; 9801 and 9802, the same customer, joined it later (riders). Printed at 10:30 IST.
  const rider = (n: number, members = [9800, 9801, 9802]): WatchRow => ({ ...row(PRINTED, { carrier: 'DTDC', ridesOn: { order: 9800, number: 'X050', courier: 'DTDC' } }), order_id: gid(n), order_name: `Qimati${n}`, order_number: n, parcelOrders: members })
  const going = order({ id: gid(9802), name: 'Qimati9802' }), heldToo = { ...onHold, id: gid(9802), name: 'Qimati9802' }
  const carrier = (newest: FlowOrder | null): WatchRow => ({ ...row(PRINTED, { carrier: 'DTDC', tracking: { number: 'X050', addressKey: '' } }), order_id: gid(9800), order_name: 'Qimati9800', order_number: 9800,
    riders: [{ order_id: gid(9801), order_number: 9801, held_at: null, order: order({ id: gid(9801), name: 'Qimati9801' }) }, { order_id: gid(9802), order_number: 9802, held_at: null, order: newest }] })
  const club = (n: number, late: boolean): Action => ({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${n}:2026-12-07:rider`,
    headline: `Qimati${n} is on hold and is packed in Qimati9800's parcel (X050).`, lines: ['Keep the whole parcel back.', ...(late ? ['If the parcel has already left, tell the owner.'] : [])], orders: [n] } })
  it('(a) the newest rider held: owner and team are told at once, at any hour, to keep the whole parcel back', () => {
    expect(react(rider(9802), onHold, ist(7, '11:00'), ON_OPEN)).toEqual([club(9802, false), held(ist(7, '11:00'))])
    expect(react(rider(9802), onHold, ist(7, '15:30'), ON_OPEN)[0]).toEqual(club(9802, true))
  })
  it('(b) an older rider held while a newer one goes: no alert and no hold mark, the parcel goes complete (P3 releases and fulfils)', () => {
    expect(react(rider(9801), onHold, ist(7, '11:00'), ON_OPEN)).toEqual([])
    expect(react(rider(9801), onHold, ist(7, '17:00'), ON_CLOSED)).toEqual([]) // nor R4.8's words after the cutoff
  })
  it('(b) the carrier held, older than a rider In progress and not held: its number is not cancelled, nothing is told or marked', () => {
    expect(react(carrier(going), onHold, ist(7, '11:00'), ON_OPEN)).toEqual([])
    expect(react(carrier(going), onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([])
  })
  it('the carrier held while the newest is held too, or cancelled: the number goes as R3.8 says; the newest\'s own row speaks, not the carrier\'s', () => {
    expect(react(carrier(heldToo), onHold, ist(7, '11:00'), ON_OPEN)).toEqual([cancel('X050'), held(ist(7, '11:00'))])
    expect(react(carrier(order({ id: gid(9802), name: 'Qimati9802', cancelledAt: '2026-12-07T05:30:00Z' })), onHold, ist(7, '11:00'), ON_OPEN)).toEqual([cancel('X050'), held(ist(7, '11:00'))])
  })
  it('(a) a carrier that is its parcel\'s newest (older held orders packed with it, R3.4): told with the parcel kept back, its number as before', () => {
    const r34 = row(PRINTED, { carrier: 'DTDC', tracking: { number: 'X100', addressKey: '' }, heldWith: [9799], with: [{ number: 9799, status: 'HOLD' }] })
    expect(react(r34, onHold, ist(7, '11:00'), ON_OPEN)).toEqual([cancel(), { do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-07:club',
      headline: 'Qimati9801 is on hold; Qimati9799 is packed in its parcel (X100).', lines: ['Keep the whole parcel back.'], orders: [9801] } }, held(ist(7, '11:00'))])
    // Inside the window its number waits for the morning: the same alert says so.
    expect(react(r34, onHold, ist(7, '16:45'), ON_CLOSED)).toEqual([{ do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-08:club', headline: 'Qimati9801 is on hold; Qimati9799 is packed in its parcel (X100).',
      lines: ['Keep the whole parcel back.', 'If the parcel has already left, tell the owner.', 'Its DTDC number X100 is cancelled tomorrow morning if the courier never scans it.'], orders: [9801] } }, held(ist(7, '16:45'))])
  })
  it('(b) is for holds only (lead, 16 Dec): an older order not fully paid does not ship, its parcel handled exactly as before', () => {
    const unpaid = order({ financialStatus: 'PENDING' }), heldUnpaid = { ...onHold, financialStatus: 'PENDING' }
    expect(react(carrier(going), unpaid, ist(7, '11:00'), ON_OPEN)).toEqual([cancel('X050'), held(ist(7, '11:00'))])
    expect(react(carrier(going), heldUnpaid, ist(7, '11:00'), ON_OPEN)).toEqual([cancel('X050'), held(ist(7, '11:00'))])
    expect(react(carrier(going), unpaid, ist(7, '16:45'), ON_CLOSED).map(a => (a.do === 'alert' ? a.alert.headline : a.do))).toEqual(['Qimati9800 was put on hold after 3:00 pm.', 'held'])
    expect(react(rider(9801), unpaid, ist(7, '11:00'), ON_OPEN)).toEqual([{ do: 'alert', alert: { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-07:rider', headline: 'Qimati9801 was put on hold.', lines: ['Take its pieces out of Qimati9800\'s parcel (X050).'], orders: [9801] } }, held(ist(7, '11:00'))])
  })
  it('switch not on: as today', () => {
    expect(react(carrier(going), onHold, ist(7, '11:00'), OPEN)).toEqual([cancel('X050'), held(ist(7, '11:00'))])
    expect(react(rider(9801), onHold, ist(7, '11:00'), OPEN)).toEqual([held(ist(7, '11:00'))])
  })
})
