import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { codesOf } from '@/lib/find/decode'
import { judgePhotos, photoReport, type PhotoDeps, type Shot } from '@/lib/find/photos'
import type { TypedDeps } from '@/lib/dispatch/typed'
import type { HandCourier, HandRow } from '@/lib/flow/summary'
import type { SlipPrintRow } from '@/lib/slips/types'
import { gid, slip } from './helpers/scan-world'

/** D229 (owner, 22 Dec 2026: the photograph has the final say): a photograph on which only one of the two barcodes read
 * still names its parcel when Loupe's own booking, or Claude's reading with Shopify's PIN code, says the other. Invented
 * numbers only. */
const URL = 'https://loupe.example/find/parcels'
const X = 'X1011864850', D = 'D1029635237'
const xSlip = (n: number, number: string) => slip(n, { number })
const dSlip = (n: number): SlipPrintRow => { const row = slip(n, null); return { ...row, strip: { ...row.strip, dTracking: true } } }
const handRow = (n: number, courier: HandCourier): HandRow => ({ orderId: gid(n), orderName: `Qimati${n}`, courier, windowDay: '2026-12-16', ageDays: 0, travelsWith: [], waiting: [], held: [], cancelled: [], inProgress: true, byHand: courier === 'D tracking' })
const shot = (texts: string[], more: Partial<Shot> = {}): Shot => ({ id: 's', status: 'review', orders: [], codes: codesOf(texts), problem: 'No order number could be read from this photo.', ...more })
const claude = (...orders: number[]): Partial<Shot> => ({ status: 'matched', orders, problem: null })

function window(slips: SlipPrintRow[], rows: HandRow[] = [], more: Partial<PhotoDeps> = {}) {
  const records: Record<string, unknown>[] = [], stage = vi.fn(async () => {})
  const typed = {
    slipsOf: async (ids: string[]) => slips.filter(s => ids.includes(s.order_id)), slipsByNumbers: async (ns: number[]) => slips.filter(s => ns.includes(s.order_number)),
    liveSlips: async (number: string) => slips.filter(s => s.strip.tracking?.number === number), cancelledSlips: async () => [], ordersWith: async () => [], samePerson: async () => [],
    parcelRowsOf: async () => (stage.mock.calls.length ? [{ parcel_id: 'p1', status: 'staged', tracking_number: D, order_id: rows[0]?.orderId }] : []), loadParcel: async () => null, stage, group: vi.fn(), discard: vi.fn(),
    push: vi.fn(async (_id: string, _by: string, expected: { orderIds: string[] }) => expected.orderIds.map(orderId => ({ orderId, orderName: `Qimati${orderId.split('/').at(-1)}`, status: 'fulfilled' as const, message: 'Fulfilled.' }))),
  }
  const deps: PhotoDeps = {
    typed: typed as unknown as TypedDeps, slips: async ns => slips.filter(s => ns.includes(s.order_number)), handList: async () => rows,
    live: async n => ({ number: n, found: true, cancelled: false, tracking: [], shippedAt: null }), record: async (_ids, detail) => { records.push(detail) }, courierScan: true, now: () => 0, ...more,
  }
  return { deps, records, push: typed.push }
}
const judge = (shots: Shot[], w: ReturnType<typeof window>) => judgePhotos(shots, 'on', w.deps, URL)

describe('a number Loupe booked names its parcel', () => {
  it('is taken when only the courier barcode read, whether Claude read the order or not, and is filed under it', async () => {
    const w = window([xSlip(10201, X)]), result = await judge([shot([X])], w)
    expect(result).toMatchObject({ taken: [10201], waiting: [], person: [], toCheck: [], toFile: [['s', 10201]], filed: 1, check: { photos: 0, problems: [] } })
    expect(w.records).toEqual([{ mode: 'on', order: 10201, kind: 'X', number: X, outcome: 'booked', read: 'number' }])
    const both = window([xSlip(10201, X)])
    expect(await judge([shot([X], claude(10201))], both)).toMatchObject({ taken: [10201], person: [], toFile: [] })
    expect(both.records).toMatchObject([{ outcome: 'booked' }])
  })
  it('is taken when only Claude read the number, if it is the very number Loupe booked for that order', async () => {
    expect(await judge([shot(['Qimati10201'], { sticker: X })], window([xSlip(10201, X)]))).toMatchObject({ taken: [10201], waiting: [], person: [] })
    expect(await judge([shot([], { ...claude(10201), sticker: X })], window([xSlip(10201, X)]))).toMatchObject({ taken: [10201], waiting: [], person: [] })
    // Another number, or none: the photograph does not show that this booking left; the courier's scan decides.
    const other = window([xSlip(10201, X)])
    expect(await judge([shot(['Qimati10201'], { sticker: 'X1011864851' })], other)).toMatchObject({ taken: [], waiting: [10201] })
    expect(await judge([shot(['Qimati10201'])], other)).toMatchObject({ taken: [], waiting: [10201] })
    expect(other.records).toEqual([])
    // Nothing read by the machine and no order confirmed: a person.
    expect(await judge([shot([], { sticker: X })], window([xSlip(10201, X)]))).toMatchObject({ taken: [], toFile: [], check: { photos: 1 } })
  })
  it('goes to a person when Claude read another order, or the number is not one Loupe booked', async () => {
    const w = window([xSlip(10201, X), xSlip(10202, 'X1011864860')])
    expect(await judge([shot([X], claude(10202))], w)).toMatchObject({ taken: [], person: [`1 photo without an order barcode; Claude's guess: Qimati10202 with ${X}. Check it in Find.`] })
    expect(await judge([shot([X], { orders: [10202] })], w)).toMatchObject({ taken: [], toFile: [], check: { photos: 1 } }) // PIN right, sticker not that order's
    expect(await judge([shot(['X2311887420'])], w)).toMatchObject({ taken: [], toFile: [], check: { photos: 1 } })
    expect(w.records).toEqual([])
  })
  it('with the courier job off it is the desk\'s, as before', async () => {
    expect(await judge([shot([X])], window([xSlip(10201, X)], [], { courierScan: false }))).toMatchObject({ taken: [], notFulfilled: [10201] })
  })
})

describe('a D or Tirupati number has no booking behind it', () => {
  it('is fulfilled on the order Claude read, confirmed by its PIN code, when the courier barcode itself was read', async () => {
    const w = window([dSlip(10306)], [handRow(10306, 'D tracking')])
    expect(await judge([shot([D], claude(10306))], w)).toMatchObject({ fulfilled: 1, person: [], notFulfilled: [] })
    expect(w.push).toHaveBeenCalledTimes(1); expect(w.records).toMatchObject([{ order: 10306, number: D, outcome: 'fulfilled', read: 'number' }])
  })
  it('never on a number only Claude read: the line shows it, a person checks it', async () => {
    const w = window([dSlip(10306)], [handRow(10306, 'D tracking')])
    expect((await judge([shot(['Qimati10306'], { sticker: D })], w)).person).toEqual([`Qimati10306: no courier barcode was read from its photo. Claude reads ${D}. Check it in Find, then type it on the hand list.`])
    expect(w.push).not.toHaveBeenCalled()
  })
  it('never on an order whose slip is another courier\'s, or that Claude did not confirm', async () => {
    const w = window([slip(10299, null, [], 'Tirupati'), dSlip(10306)], [handRow(10299, 'Tirupati'), handRow(10306, 'D tracking')])
    await judge([shot([D], claude(10299))], w); await judge([shot([D], { orders: [10306] })], w)
    expect(w.push).not.toHaveBeenCalled()
  })
})

it('the report says which parcels are taken and that Loupe fulfils them', async () => {
  const text = photoReport(await judge([shot([X])], window([xSlip(10201, X)])), 'on', URL).join('\n')
  expect(text).toContain('🚚 Taken, Loupe fulfils them at its next run (1): Qimati10201')
  expect(text).toContain('Nothing needs a person.')
  expect(text).not.toContain('Waiting for the courier')
})
