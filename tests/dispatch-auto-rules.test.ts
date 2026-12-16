import { describe, expect, it } from 'vitest'
import { beforeScan, latePage, LEAVES_FROM, leftFrom, parcelsOf, plainOf, type AutoParcel, type DryAnswer, type PageFact } from '@/lib/dispatch/auto'
import type { MorningSlip } from '@/lib/flow/morning'
import type { SlipPrintRow } from '@/lib/slips/types'
import { BOOKED, DLV_PICKED, ms, page, PICKED, PRINTED, trail, W, WAITING } from './helpers/auto-world'
import { gid, rider, shopOrder, slip } from './helpers/scan-world'
import { X, X2 } from './helpers/scan-case'

// D217: the courier-scan job's pure rules, one by one (moved from dispatch-auto.test.ts, under 500 lines).
describe('the rules, one by one', () => {
  const parcel = (more: Partial<AutoParcel> = {}): AutoParcel => ({ number: X, courier: 'DTDC', read: 'DTDC', mismatch: false, boxes: [], order: 1, orderId: gid(1), orders: [1], printed: PRINTED, ...more })
  const booked = new Map([[X, ms(PRINTED)]])
  it('beforeScan: read and proven, or why not', () => {
    const at = ms('2026-12-07T11:54:00Z')
    expect(beforeScan(parcel(), new Map(), booked)).toEqual({ kind: 'wait' })
    expect(beforeScan(parcel(), new Map([[X, WAITING]]), booked)).toEqual({ kind: 'wait' })
    expect(beforeScan(parcel(), new Map([[X, PICKED]]), booked)).toEqual({ kind: 'scan', at, by: 'pickup_completed' })
    expect(beforeScan(parcel({ number: W, read: 'Delhivery', courier: 'Delhivery' }), new Map([[W, { status: 'RT', events: DLV_PICKED.events }]]), booked)).toMatchObject({ kind: 'alert', reason: 'returned' })
    expect(beforeScan(parcel({ number: W, read: 'Delhivery', courier: 'Delhivery' }), new Map([[W, { status: 'CN', events: [] }]]), booked)).toMatchObject({ kind: 'alert', reason: 'cancelled' })
    expect(beforeScan(parcel(), new Map([[X, trail(...BOOKED, ['pickup_rescheduled', '2026-12-07T11:00:00Z'])]]), booked)).toEqual({ kind: 'wait', unknown: ['pickup_rescheduled'] })
    expect(beforeScan(parcel(), new Map([[X, trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z'], ['manifest_at_hub', '2026-12-07T11:58:00Z'])]]), booked)).toEqual({ kind: 'wait', unknown: ['manifest_at_hub'] })
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED]]), booked)).toEqual({ kind: 'wait', boxes: [X2], first: at }) // the second box not read: a box waiting too
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, WAITING]]), booked)).toEqual({ kind: 'wait', boxes: [X2], first: at }) // every box proven, or it waits
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, WAITING], [X2, PICKED]]), booked)).toEqual({ kind: 'wait', boxes: [X], first: at })
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, PICKED]]), booked)).toEqual({ kind: 'scan', at, by: 'pickup_completed' })
    expect(beforeScan(parcel({ mismatch: true, courier: 'Delhivery' }), new Map([[X, PICKED]]), booked)).toMatchObject({ kind: 'alert', reason: 'courier_mismatch', at, by: 'pickup_completed' })
    // No booking page (a slip before the print queue): the slip row's own print stands in.
    expect(beforeScan(parcel({ printed: '2026-12-07T11:55:00Z' }), new Map([[X, PICKED]]), new Map())).toMatchObject({ kind: 'alert', reason: 'early_proof' })
  })
  it('plainOf: only a direct fulfilment or a confirm of In progress partners is plain', () => {
    const carrying = { id: gid(1), name: 'Qimati1', number: X, courier: 'DTDC' as const }
    const card = (title: string, confirm?: DryAnswer['outcome']['confirm'], lines: DryAnswer['outcome']['lines'] = []): DryAnswer['outcome'] => ({ tone: 'amber', title, say: `${title} said.`, number: X, order: 'Qimati1', lines, fulfilled: 0, ...(confirm ? { confirm } : {}) })
    const confirmOf = (...kinds: [number, string][]): DryAnswer => ({ outcome: card('Confirm', { number: X, lines: kinds.map(([n, kind]) => ({ orderId: gid(n), kind: kind as never })) }, kinds.map(([n]) => ({ orderName: `Qimati${n}`, tone: 'plain' as const, say: `Qimati${n} line.` }))), wrote: null })
    expect(plainOf({ outcome: card('Stop'), wrote: 'send' }, carrying)).toEqual({ kind: 'fulfil', send: [{ id: gid(1), name: 'Qimati1' }], release: [], confirm: { number: X, lines: [{ orderId: gid(1), kind: 'fulfil' }] } })
    expect(plainOf({ outcome: card('Not finished'), wrote: 'update' }, carrying)).toMatchObject({ kind: 'alert', reason: 'resent' })
    expect(plainOf({ outcome: card('Stop'), wrote: 'release' }, carrying)).toMatchObject({ kind: 'alert', reason: 'partner' })
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'fulfil']), carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(2), name: 'Qimati2' }, { id: gid(1), name: 'Qimati1' }], confirm: { number: X } })
    const sent = (n: number, number = X) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
    expect(plainOf({ ...confirmOf([2, 'already'], [1, 'fulfil']), orders: new Map([[gid(2), sent(2)]]) }, carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(1), name: 'Qimati1' }] })
    // Already sent, but with another number (partner round 4, failure 6): the whole parcel is a person's.
    expect(plainOf({ ...confirmOf([1, 'fulfil'], [2, 'already']), orders: new Map([[gid(2), sent(2, 'X1000000099')]]) }, carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati2: Qimati2 line.' })
    for (const kind of ['out', 'skip', 'block']) expect(plainOf(confirmOf([2, 'fulfil'], [1, kind]), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati1: Qimati1 line.' })
    // R7.8, an older order held at print, the newest order free (owner, 16 Dec): it goes; a hold still on is released by the engine.
    const second = { ...carrying, id: gid(2), name: 'Qimati2' }, lines = (kind: string) => [{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind }]
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'release']), second)).toEqual({ kind: 'fulfil', send: [{ id: gid(2), name: 'Qimati2' }, { id: gid(1), name: 'Qimati1' }], release: [{ id: gid(1), name: 'Qimati1' }], confirm: { number: X, lines: lines('release') } })
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'lifted']), second)).toEqual({ kind: 'fulfil', send: [{ id: gid(2), name: 'Qimati2' }, { id: gid(1), name: 'Qimati1' }], release: [], confirm: { number: X, lines: lines('lifted') } })
    expect(plainOf({ ...confirmOf([1, 'already'], [2, 'already']), orders: new Map([[gid(2), sent(2)]]) }, carrying)).toEqual({ kind: 'done' })
    expect(plainOf({ outcome: card('Already fulfilled'), wrote: null }, carrying)).toEqual({ kind: 'done' })
    for (const title of ['Stop', 'Not a Loupe number', 'Send as usual']) expect(plainOf({ outcome: card(title), wrote: null }, carrying)).toEqual({ kind: 'alert', reason: 'stop', say: `${title} said.` })
  })
  it('plainOf with the guard\'s marks: the newest order decides (owner, 16 Dec); a hold on it first, then a kept number, then any other order\'s reason', () => {
    // Qimati2 carries the number; Qimati1 is older, Qimati3 a newer rider: the newest is Qimati3, by its order number.
    const carrying = { id: gid(2), name: 'Qimati2', number: X, courier: 'DTDC' as const }
    const confirm = (lines: [number, string][], orders: [number, string][] = []): DryAnswer => ({ wrote: null, orders: new Map(orders.map(([n, status]) => [gid(n), shopOrder(n, status)])),
      outcome: { tone: 'amber', title: 'Confirm', say: '', number: X, order: 'Qimati2', fulfilled: 0, confirm: { number: X, lines: lines.map(([n, kind]) => ({ orderId: gid(n), kind: kind as never })) }, lines: lines.map(([n]) => ({ orderName: `Qimati${n}`, tone: 'plain' as const, say: `Qimati${n} line.` })) } })
    const mark = (held: number[], kept: string[] = []) => ({ held: held.map(gid), kept })
    const pending = (n: number) => ({ kind: 'alert', reason: 'held', say: `Qimati${n} was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.`, next: [`Check whether Qimati${n}'s pieces went in the parcel. Ask the owner.`] })
    const back = (n: number) => ({ kind: 'alert', reason: 'held', say: `Qimati${n} is on hold and is packed in Qimati2's parcel (${X}).`, next: ['Keep the whole parcel back.'], team: true })
    const three: [number, string][] = [[2, 'fulfil'], [1, 'release'], [3, 'fulfil']]
    expect(plainOf(confirm(three), carrying, mark([1]))).toMatchObject({ kind: 'fulfil', release: [{ id: gid(1) }] }) // its HOLD slip's own mark
    expect(plainOf(confirm(three), carrying, mark([2]))).toMatchObject({ kind: 'fulfil' }) // the carrying order is older than Qimati3
    expect(plainOf(confirm(three), carrying, mark([3]))).toMatchObject({ kind: 'alert', reason: 'held', say: expect.stringMatching(/^Qimati3 /) })
    expect(plainOf(confirm(three), carrying, { held: [], kept: [], noticed: [{ id: gid(1), at: 0 }] })).toMatchObject({ kind: 'fulfil' })
    expect(plainOf(confirm(three), carrying, { held: [], kept: [], noticed: [{ id: gid(3), at: 0 }] })).toMatchObject({ kind: 'alert', reason: 'held' })
    expect(plainOf(confirm([[2, 'fulfil'], [3, 'fulfil']]), carrying, mark([3]))).toEqual(back(3)) // the partner's failure 1: the whole parcel waits
    expect(plainOf(confirm([[2, 'fulfil'], [1, 'lifted']]), carrying, mark([1]))).toMatchObject({ kind: 'fulfil', release: [] }) // lifted, its release page waits
    expect(plainOf(confirm([[2, 'fulfil'], [3, 'out']], [[3, 'ON_HOLD']]), carrying)).toEqual(back(3)) // a hold after print the watcher has not seen
    // An older order on hold that the engine leaves: it releases only a hold the slip recorded at print.
    expect(plainOf(confirm([[2, 'fulfil'], [1, 'out']], [[1, 'ON_HOLD']]), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati1 is on hold (on hold in Shopify), and the courier\'s scan cannot release this hold.' })
    expect(plainOf(confirm([[2, 'fulfil'], [3, 'fulfil']]), carrying, mark([], [X]))).toEqual({ kind: 'alert', reason: 'kept', say: `Its number ${X} was kept live after a late hold.` })
    expect(plainOf(confirm([[2, 'fulfil'], [1, 'skip'], [3, 'fulfil']]), carrying, mark([3], [X]))).toMatchObject({ reason: 'held', say: expect.stringMatching(/^Qimati3 /) })
    expect(plainOf(confirm([[2, 'fulfil'], [1, 'release'], [3, 'skip']]), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati3: Qimati3 line.' })
    expect(plainOf(confirm([[2, 'already'], [3, 'fulfil']]), carrying, mark([2]))).toMatchObject({ kind: 'fulfil', send: [{ id: gid(3) }] }) // already sent with this number
    // The newest already left with this number: a mark on it stops nothing (it went), the older order follows it.
    const left = shopOrder(3, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f3', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    expect(plainOf({ ...confirm([[2, 'fulfil'], [3, 'already']]), orders: new Map([[gid(3), left]]) }, carrying, mark([3]))).toMatchObject({ kind: 'fulfil', send: [{ id: gid(2) }] })
    // A newer order the slip recorded as held at print, not riding on it, keeps its own slip: never the newest.
    expect(plainOf(confirm([[2, 'fulfil'], [3, 'skip']], [[3, 'ON_HOLD']]), { ...carrying, outside: [3] })).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati3: Qimati3 line.' })
    // No confirm: the carrying order alone, or a stop with the orders the engine read.
    const single = { ...carrying, id: gid(1), name: 'Qimati1' }
    const card = (title: string, wrote: DryAnswer['wrote'], orders: [number, string][] = [], members?: number[]): DryAnswer => ({ wrote, orders: new Map(orders.map(([n, status]) => [gid(n), shopOrder(n, status)])), ...(members ? { members: members.map(gid) } : {}), outcome: { tone: 'red', title, say: `${title} said.`, number: X, order: 'Qimati1', lines: [], fulfilled: 0 } })
    expect(plainOf(card('Busy', 'send'), single, mark([1]))).toEqual(pending(1))
    expect(plainOf(card('Busy', 'send'), single, mark([], [X]))).toMatchObject({ reason: 'kept' })
    expect(plainOf(card('Stop', null, [[1, 'ON_HOLD']]), single, mark([1], [X]))).toEqual({ ...pending(1), say: 'Qimati1 is on hold (on hold in Shopify).' })
    expect(plainOf(card('Stop', null, [[1, 'ON_HOLD'], [2, 'IN_PROGRESS']], [1, 2]), single)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati1 is on hold (on hold in Shopify), and the courier\'s scan cannot release this hold.' })
    expect(plainOf(card('Stop', null, [[1, 'IN_PROGRESS'], [2, 'ON_HOLD']], [1, 2]), single)).toEqual({ ...back(2), say: `Qimati2 is on hold and is packed in Qimati1's parcel (${X}).` })
    expect(plainOf(card('Stop', null, [[1, 'IN_PROGRESS'], [2, 'ON_HOLD'], [3, 'IN_PROGRESS']], [2, 1, 3]), { ...carrying, id: gid(3), name: 'Qimati3' }, mark([3]))).toEqual({ ...back(3), say: `Qimati3 is on hold, and Qimati2 and Qimati1 are packed in its parcel (${X}).` })
    expect(plainOf(card('Already fulfilled', null), single, mark([1]))).toEqual({ kind: 'done' })
  })
  it('leftFrom: the first moment the parcel could have left, DTDC from 15:00, Delhivery from 10:45 (the owner, 16 Dec), or its slip printed inside the window', () => {
    expect([leftFrom('DTDC', ms('2026-12-07T05:00:00Z')), leftFrom('DTDC', ms('2026-12-07T10:30:00Z')), leftFrom('Delhivery', ms('2026-12-07T05:00:00Z')), leftFrom('Delhivery', ms('2026-12-07T06:30:00Z'))].map(t => new Date(t).toISOString()))
      .toEqual(['2026-12-07T09:30:00.000Z', '2026-12-07T10:30:00.000Z', '2026-12-07T05:15:00.000Z', '2026-12-07T06:30:00.000Z']) // 15:00, 16:00, 10:45, 12:00 IST
    expect(LEAVES_FROM).toEqual({ DTDC: 900, Delhivery: 645 })
  })
  it('latePage: a page waiting, or printed in another, later print than the booking at or after the parcel could have left, near the proof or after it', () => {
    // Booked at 10:30 IST (05:00Z): DTDC could take it from 15:00 (09:30Z). Pickup scan 17:24 (11:54Z).
    const at = ms('2026-12-07T11:54:00Z'), proof = { at, by: 'pickup_completed' }, one = [{ id: gid(1), name: 'Qimati1', printed: PRINTED }], booked = ms(PRINTED)
    const booking = page(2, PRINTED, 'b1', X), said = (found: ReturnType<typeof latePage>) => found?.say ?? null
    const late = (...pages: PageFact[]) => said(latePage([booking, ...pages], X, one, proof, 'DTDC', booked))
    expect(late(page(1, PRINTED, 'b1'))).toBeNull()
    expect(late(page(1, '2026-12-07T11:00:00Z', 'b1'))).toBeNull() // printed with the booking
    expect(late(page(1, '2026-12-07T04:00:00Z', 'b0'))).toBeNull() // before the booking
    // The partner's round 4, failure 2: 16:45 is more than 2 hours before an 18:50 proof, but after 15:00.
    expect(said(latePage([booking, page(1, '2026-12-07T11:15:00Z', 'b2')], X, one, { at: ms('2026-12-07T13:20:00Z'), by: 'pickup_completed' }, 'DTDC', booked))).toMatch(/^Qimati1's page printed at 7 Dec, 04:45 pm, after the parcel could have left \(from 7 Dec, 03:00 pm\); its pieces may not be in the parcel\.$/)
    expect(late(page(1, '2026-12-07T09:31:00Z', 'b2'))).toMatch(/after the parcel could have left/) // 15:01
    expect(late(page(1, '2026-12-07T11:00:00Z', null))).toBeNull() // a quiet page put no paper in the office: never late
    expect(late(page(1, '2026-12-07T09:29:00Z', 'b2'))).toBeNull() // 14:59, and more than 2 hours before the scan
    expect(late(page(1, '2026-12-07T12:00:00Z', 'b2'))).toMatch(/after DTDC's pickup scan at 7 Dec, 05:24 pm/)
    expect(late(page(1, null, null, null, 'red'))).toBe('Qimati1 has a page waiting to print; its pieces may not be in the parcel.')
    expect(late(page(1, PRINTED, 'b1'), page(1, null, null, null, 'queued'))).toMatch(/waiting to print/)
    // Before 15:00, a page under 2 hours before a pickup scan (here 16:00 IST), 4 before a later first scan.
    expect(said(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, one, { at: ms('2026-12-07T10:30:00Z'), by: 'pickup_completed' }, 'DTDC', booked))).toMatch(/at 7 Dec, 02:30 pm, less than 2 hours before DTDC's pickup scan/)
    expect(latePage([booking, page(1, '2026-12-07T08:29:00Z', 'b2')], X, one, { at: ms('2026-12-07T10:30:00Z'), by: 'pickup_completed' }, 'DTDC', booked)).toBeNull()
    for (const by of ['booked_at_hub', 'intransittohub', 'UD:X-PIOM']) {
      expect(said(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, one, { at, by }, 'DTDC', booked))).toMatch(/less than 4 hours before DTDC's first scan/)
      expect(latePage([booking, page(1, '2026-12-07T07:50:00Z', 'b2')], X, one, { at, by }, 'DTDC', booked)).toBeNull()
    }
    // Delhivery from 10:45 (05:15Z).
    expect(said(latePage([booking, page(1, '2026-12-07T06:15:00Z', 'b2')], X, one, { at: ms('2026-12-07T08:00:00Z'), by: 'UD:X-PPOM' }, 'Delhivery', booked))).toMatch(/after the parcel could have left \(from 7 Dec, 10:45 am\)/)
    expect(latePage([booking, page(1, '2026-12-07T05:10:00Z', 'b2')], X, one, { at: ms('2026-12-07T08:00:00Z'), by: 'UD:X-PPOM' }, 'Delhivery', booked)).toBeNull()
    // Booked inside the window (15:30): from its own print. Booked the day before: from that day's 15:00.
    const inside = page(2, '2026-12-07T10:00:00Z', 'b5', X)
    expect(latePage([inside, page(1, '2026-12-07T09:50:00Z', 'b4')], X, one, proof, 'DTDC', ms('2026-12-07T10:00:00Z'))).toBeNull()
    expect(said(latePage([inside, page(1, '2026-12-07T10:10:00Z', 'b6')], X, one, proof, 'DTDC', ms('2026-12-07T10:00:00Z')))).toMatch(/from 7 Dec, 03:30 pm/)
    expect(said(latePage([page(2, '2026-12-06T05:00:00Z', 'b0', X), page(1, '2026-12-07T04:00:00Z', 'b2')], X, one, proof, 'DTDC', ms('2026-12-06T05:00:00Z')))).toMatch(/from 6 Dec, 03:00 pm/)
    expect(said(latePage([booking], X, [{ ...one[0], printed: null }], proof, 'DTDC', booked))).toBe('Loupe cannot tell when Qimati1\'s slip printed.')
    expect(said(latePage([], X, [{ ...one[0], printed: '2026-12-07T11:30:00Z' }], proof, 'DTDC', booked))).toMatch(/^Qimati1's page printed at/) // before the print queue: its row
  })
  it('parcelsOf: the live numbers unsettled rows wait on, read by their shape; never a D number or a cancelled one', () => {
    const row = (r: SlipPrintRow, settled = false): MorningSlip => ({ order_id: r.order_id, order_number: r.order_number, strip: r.strip, printed_at: r.printed_at, window_day: null, settled_at: settled ? PRINTED : null })
    const found = parcelsOf([
      row(slip(2, { number: X }, [[5, 'HOLD']]), true), row(rider(1, 2, X)), // carried earlier, a rider still open
      row(slip(3, { number: 'D1017550054' })), row(slip(4, { number: '', cancelled: [X2] })),
      row(slip(6, { number: W, courier: 'Delhivery', boxes: [{ number: '53190000000018' }] }, [], 'Delhivery')),
      row(slip(7, { number: 'X1000000007' }), true), row(slip(8, { number: 'X1000000008', courier: 'Delhivery' })),
      row(slip(9, { number: X })), // a second slip on X
      row(slip(10, { number: 'X1000000010', cancelled: ['X1000000010'] })), // its own number cancelled, the slip not yet rewritten
      row(slip(11, { number: 'X1000000011', boxes: [{ number: 'X1000000012' }], cancelled: ['X1000000012'] })), // a cancelled box
    ])
    expect(found.map(p => [p.number, p.read, p.mismatch, p.order, p.orders, p.boxes])).toEqual([
      [X, 'DTDC', false, 2, [1, 2, 5], []], [W, 'Delhivery', false, 6, [6], ['53190000000018']], ['X1000000008', 'DTDC', true, 8, [8], []],
      ['X1000000011', 'DTDC', false, 11, [11], []],
    ])
  })
})

