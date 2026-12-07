import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { notReprinted, printSlips } from '@/lib/slips/print'
import type { SlipStrip } from '@/lib/slips/types'
import { order, printWorld, sameAs } from './helpers/print-world'

/** Design 2.4 points 32 to 37 (after review-b's first round, 7 Dec): what a courier's answer means, how long one print
 * request may work, and how a batch is known to be on paper. */
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const refused = (message: string) => new CourierError('account', `DTDC refused this parcel: ${message}`, 'REFUSED')
const gateway = () => new CourierError('unknown', "DTDC's gateway answered 502; the booking may have been saved.", 'HTTP_502')
/** One customer's four orders: one person, so their pages are worked one by one in order number (point 7). */
const fourOfOne = () => [order(1), sameAs(1, 2), sameAs(1, 3), sameAs(1, 4)]

describe('point 32: a refusal moves the parcel only when it is about the destination; anything else waits at the same courier', () => {
  it('an unknown refusal is red "check" at DTDC with its own words, never Delhivery, never asked again in 10 s, one alert per message and day', async () => {
    const w = printWorld({ open: [order(1), order(2), order(3)], dtdc: { book: [refused('Customer code is blocked'), refused('Customer code is blocked'), refused('Consignment limit reached')] }, delhivery: {} })
    await expect(print(w)).resolves.toMatchObject({ printed: 0 })
    for (const n of [1, 2, 3]) {
      expect(w.pagesOf(n)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'REFUSED', red_reason: expect.stringMatching(/^DTDC refused this parcel: (Customer code is blocked|Consignment limit reached)$/) })
      expect(w.row(n).strip.carrier).toBe('DTDC')
    }
    expect(w.delhivery!.calls.book).toEqual([]); expect(w.state.slept).toEqual([])
    expect(w.state.alerts.map(alert => alert.key).sort()).toEqual([expect.stringMatching(/^courier_down:DTDC:REFUSED:[0-9a-f]{8}:2026-12-07$/), expect.stringMatching(/^courier_down:DTDC:REFUSED:[0-9a-f]{8}:2026-12-07$/)])
    expect(new Set(w.state.alerts.map(alert => alert.key)).size).toBe(2)
  })
  it('three unknown refusals in a row mark DTDC down like account failures (R2.3): the fourth order waits without a call', async () => {
    const w = printWorld({ open: fourOfOne(), dtdc: { book: [refused('Customer code is blocked'), refused('Customer code is blocked'), refused('Customer code is blocked')] } })
    await print(w)
    expect(w.dtdc!.calls.book).toHaveLength(3)
    expect(w.pagesOf(4)[0]).toMatchObject({ state: 'red', red_kind: 'account', red_reason: expect.stringContaining('DTDC is not booking (REFUSED)') })
    expect(w.state.alerts).toHaveLength(1)
  })
})

describe('point 33: a gateway 502 or 504 may hide a saved booking', () => {
  it('the page is answer-lost with its reference kept, and is never sent again by itself', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { book: [gateway()] } })
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', red_code: 'HTTP_502', booking_ref: 'Qimati1', next_try_at: null })
    w.advance(30 * 60_000)
    await print(w).catch(() => undefined)
    expect(w.dtdc!.calls.book).toHaveLength(1)
  })
})

describe('point 34: Loupe\'s own missing data', () => {
  it('is red "check" saying what to correct in Shopify, asks no courier, raises no alert, and books at the same courier once corrected', async () => {
    const w = printWorld({ open: [order(1, { phone: null })], delhivery: {} })
    await print(w)
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'OUR_DATA', red_reason: expect.stringMatching(/ten-digit phone.*Correct it in Shopify/) })
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.delhivery!.calls.book).toEqual([]); expect(w.state.alerts).toEqual([]); expect(w.row(1).strip.carrier).toBe('DTDC')
    w.state.open[0] = order(1)
    w.advance(5 * 60_000 + 1)
    await expect(print(w)).resolves.toMatchObject({ printed: 1, booked: { Qimati1: 'X9000000001' } })
  })
})

describe('point 35: unknown answers count', () => {
  it('three lost answers in a row mark DTDC down for the rest of the request: each of the three is answer-lost, the fourth waits without a call', async () => {
    const w = printWorld({ open: fourOfOne(), dtdc: { book: [gateway(), gateway(), gateway()] } })
    await print(w)
    expect(w.dtdc!.calls.book).toHaveLength(3)
    for (const n of [1, 2, 3]) expect(w.pagesOf(n)[0]).toMatchObject({ state: 'red', red_kind: 'answer_lost', booking_ref: `Qimati${n}` })
    expect(w.pagesOf(4)[0]).toMatchObject({ state: 'red', red_kind: 'account', booking_ref: null })
    expect(w.state.alerts.map(alert => alert.key)).toEqual(['courier_down:DTDC:NO_ANSWER:2026-12-07'])
  })
})

describe('point 36: a print request is bounded in time', () => {
  it('people not started when the time is up stay queued, untouched; the answer says how many are left and the next post prints them', async () => {
    const w = printWorld({ open: [order(1), order(2), order(3), order(4)] })
    w.deps.workMs = 0 // the time is up at once: one person is always started
    const first = await print(w)
    expect(first).toMatchObject({ printed: 1, left: 3 })
    const queued = [1, 2, 3, 4].map(n => w.pagesOf(n)[0]!).filter(page => page.state === 'queued')
    expect(queued).toHaveLength(3); for (const page of queued) expect(page).toMatchObject({ claim_token: null, booking_ref: null })
    const lefts: number[] = []
    for (let round = 0; round < 3; round++) lefts.push((await print(w)).left)
    expect(lefts).toEqual([2, 1, 0])
    expect(w.dtdc!.calls.book).toHaveLength(4); for (const n of [1, 2, 3, 4]) expect(w.pagesOf(n)[0]!.state).toBe('printed')
  })
  it('books for at most three people at a time', async () => {
    const w = printWorld({ open: [order(1), order(2), order(3), order(4), order(5)] })
    const book = w.dtdc!.book.bind(w.dtdc)
    let now = 0, most = 0
    Object.assign(w.dtdc!, { book: async (parcel: Parameters<typeof book>[0]) => { now++; most = Math.max(most, now); await new Promise(resolve => setTimeout(resolve, 5)); try { return await book(parcel) } finally { now-- } } })
    await expect(print(w)).resolves.toMatchObject({ printed: 5, left: 0 })
    expect(most).toBe(3)
  })
})

describe('point 37: a reprint never books and never prints an order whose new slip waits or whose number is gone', () => {
  const strip = (changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...changes })
  const row = (s: SlipStrip, mark: 'PACK' | 'HOLD' = 'PACK') => ({ order_id: 'o1', mark, strip: s })
  const booking = () => true, none = new Set<string>()
  it('leaves out an order with a new slip waiting, and one whose number was cancelled or lost', () => {
    expect(notReprinted(row(strip({ tracking: { number: 'X1', addressKey: 'k' } })), new Set(['o1']), booking)).toBe('a new slip of it is waiting and prints instead')
    expect(notReprinted(row(strip({ tracking: { number: '', addressKey: 'k', cancelled: ['X1'] } })), none, booking)).toBe('it has no live tracking number now')
    expect(notReprinted(row(strip({ tracking: { number: '', addressKey: 'k', ref: 'Qimati1' } })), none, booking)).toBe('it has no live tracking number now')
  })
  it('reprints a slip that carries its number, or never needed one', () => {
    expect(notReprinted(row(strip({ tracking: { number: 'X1', addressKey: 'k' } })), none, booking)).toBeNull()
    expect(notReprinted(row(strip(), 'HOLD'), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ ridesOn: { order: 2, number: 'X2', courier: 'DTDC' } })), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ roll: true, tracking: { number: '', addressKey: 'k' } })), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ dTracking: true })), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ carrier: 'Speed Post', tracking: { number: '', addressKey: 'k' } })), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ carrier: 'Delhivery', tracking: { number: '', addressKey: 'k' } })), none, id => id === 'DTDC')).toBeNull() // Delhivery's switch is off
  })
  it('reprints a slip printed before the queue as it did: no tracking, or a failed D184 booking (the roll-sticker note)', () => {
    expect(notReprinted(row(strip()), none, booking)).toBeNull()
    expect(notReprinted(row(strip({ tracking: { number: '', addressKey: 'k', error: 'NO_SERIES_AVAILABLE' } })), none, booking)).toBeNull()
  })
})
