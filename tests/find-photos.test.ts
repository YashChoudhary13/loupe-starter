import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { codesOf } from '@/lib/find/decode'
import { BUDGET_MS, judgePhotos, PHOTO_ACTOR, photoMode, photoReport, planPair, splitReport, type PairFacts, type PhotoDeps, type PhotoResult, type Shot } from '@/lib/find/photos'
import type { OrderLive } from '@/lib/find/query'
import { pushParcel, type PushResult } from '@/lib/dispatch/push'
import type { TypedDeps } from '@/lib/dispatch/typed'
import type { ParcelOrderRow, ParcelRow } from '@/lib/dispatch/types'
import type { HandCourier, HandRow } from '@/lib/flow/summary'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { gid, shopOrder, slip, world } from './helpers/scan-world'

/** D218 (P5): exact pairs of decoded barcodes fulfil D and Tirupati parcels through the hand list's engine; everything
 * else is a line for a person. Invented order and sticker numbers only. */

const with_ = (row: SlipPrintRow, strip: Partial<SlipStrip>): SlipPrintRow => ({ ...row, strip: { ...row.strip, ...strip } })
const dSlip = (n: number, going: [number, string][] = []) => with_(slip(n, null, going), { dTracking: true })
const tSlip = (n: number) => slip(n, null, [], 'Tirupati')
const xSlip = (n: number, number: string, more: Partial<NonNullable<SlipStrip['tracking']>> = {}) => slip(n, { number, ...more })
const rollSlip = (n: number) => with_(slip(n, null), { roll: true })
const row = (n: number, courier: HandCourier, more: Partial<HandRow> = {}): HandRow => ({ orderId: gid(n), orderName: `Qimati${n}`, courier, windowDay: '2026-12-16', ageDays: 0, travelsWith: [], waiting: [], held: [], cancelled: [], inProgress: true, byHand: courier === 'D tracking', ...more })
const live = (n: number, more: Partial<OrderLive> = {}): OrderLive => ({ number: n, found: true, cancelled: false, tracking: [], shippedAt: null, ...more })
const shot = (id: string, texts: string[], status: Shot['status'] = 'matched', orders: number[] = []): Shot => ({ id, status, orders, codes: codesOf(texts), problem: null })
const pair = (order: number, number: string) => codesOf([`Qimati${order}`, number])
const facts = (more: Partial<PairFacts>): PairFacts => ({ slip: null, live: live(0), row: null, inRow: null, use: { orders: [], slips: [], cancelled: [] }, ...more })
const plan = (order: number, number: string, more: Partial<PairFacts>, shots: Shot[] = []) => {
  const p = pair(order, number)
  return planPair({ order: p.orders[0], ...p.stickers[0] }, facts({ live: live(order), ...more }), shots)
}

describe('the switch', () => {
  it('is on or shadow only for exactly those words; anything else is off (today\'s behaviour)', () => {
    expect(photoMode('on')).toBe('on')
    expect(photoMode('shadow')).toBe('shadow')
    for (const value of [undefined, '', 'off', 'ON', ' on', 'yes', 'true']) expect(photoMode(value), String(value)).toBe('off')
  })
})

describe('one exact pair (planPair)', () => {
  it('fulfils a D sticker on a D slip that is In progress on the hand list, with the orders its row sends', () => {
    const r = row(10306, 'D tracking', { travelsWith: ['Qimati10307'] })
    expect(plan(10306, 'D1029635237', { slip: dSlip(10306, [[10307, 'PACK']]), row: r })).toEqual({ act: 'fulfil', orderId: gid(10306), travelsWith: ['Qimati10307'], held: [], waiting: [] })
  })
  it('fulfils a Tirupati sticker on a Tirupati slip', () => {
    expect(plan(10299, '241600516470', { slip: tSlip(10299), row: row(10299, 'Tirupati') })).toMatchObject({ act: 'fulfil', orderId: gid(10299) })
  })
  it('confirms an X or Delhivery sticker that is the booked number, a box\'s or a re-send\'s, and sends nothing', () => {
    expect(plan(10200, 'X1011864850', { slip: xSlip(10200, 'X1011864850') })).toEqual({ act: 'booked' })
    expect(plan(10200, 'X1011864851', { slip: xSlip(10200, 'X1011864850', { boxes: [{ number: 'X1011864851' }] }) })).toEqual({ act: 'booked' })
    expect(plan(10200, 'X1011864852', { slip: xSlip(10200, 'X1011864850', { resent: [{ number: 'X1011864852', at: 'now' }] }) })).toEqual({ act: 'booked' })
    expect(plan(10210, '53192010000722', { slip: slip(10210, { number: '53192010000722', courier: 'Delhivery' }, [], 'Delhivery') })).toEqual({ act: 'booked' })
  })
  it('never fulfils a V sticker on an X slip: the booked X number is unused (the lead\'s example)', () => {
    expect(plan(10200, 'V1005407418', { slip: xSlip(10200, 'X1011864850') })).toEqual({ act: 'person', say: 'Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.' })
    expect(plan(10200, 'D1029635235', { slip: xSlip(10200, 'X1011864850') })).toMatchObject({ act: 'person', say: expect.stringContaining('not on its booked X1011864850') })
    expect(plan(10200, 'X1011864859', { slip: xSlip(10200, 'X1011864850') })).toMatchObject({ act: 'person', say: expect.stringContaining('left on X1011864859, not on its booked X1011864850') })
  })
  it('takes a D slip printed with its own D number only on that number', () => {
    const booked = with_(slip(10240, { number: 'D1029600001' }), { dTracking: true })
    expect(plan(10240, 'D1029600001', { slip: booked, row: row(10240, 'D tracking'), use: { orders: [], slips: ['Qimati10240'], cancelled: [] } })).toMatchObject({ act: 'fulfil' })
    expect(plan(10240, 'D1029600002', { slip: booked, row: row(10240, 'D tracking') })).toMatchObject({ say: 'Qimati10240 left on D1029600002, not on its booked D1029600001, which is unused. Ask the owner.' })
  })
  it('stops on a sticker that was cancelled on this slip, or a slip whose number was cancelled', () => {
    expect(plan(10200, 'X1011864850', { slip: slip(10200, { number: '', cancelled: ['X1011864850'] }) })).toMatchObject({ say: 'Qimati10200 left on X1011864850, which was cancelled. Ask the owner.' })
    expect(plan(10200, 'D1029635235', { slip: slip(10200, { number: '', cancelled: ['X1011864850'] }) })).toMatchObject({ say: expect.stringContaining('its number was cancelled and its new slip has not printed') })
  })
  it('sends a sticker of another shape to the hand list only where the row takes exactly that shape', () => {
    // An X or D roll sticker on a roll-sticker slip: staff type it, as today.
    expect(plan(10220, 'X1011864870', { slip: rollSlip(10220), row: row(10220, 'Roll sticker') })).toMatchObject({ say: 'Type X1011864870 for Qimati10220 on the hand list.' })
    expect(plan(10220, 'D1029635299', { slip: rollSlip(10220), row: row(10220, 'Roll sticker') })).toMatchObject({ say: 'Type D1029635299 for Qimati10220 on the hand list.' })
    // A D sticker on a Tirupati slip, or an X on a D slip: the hand list would only warn or refuse, so the owner decides.
    expect(plan(10230, 'D1029635298', { slip: tSlip(10230), row: row(10230, 'Tirupati') })).toMatchObject({ say: "Qimati10230's photo shows D1029635298, but its slip says Tirupati. Ask the owner." })
    expect(plan(10231, 'X1011864871', { slip: dSlip(10231), row: row(10231, 'D tracking') })).toMatchObject({ say: "Qimati10231's photo shows X1011864871, but its slip says D tracking · DTDC. Ask the owner." })
    expect(plan(10232, 'V1005407400', { slip: rollSlip(10232), row: row(10232, 'Roll sticker') })).toMatchObject({ act: 'person', say: expect.stringContaining('Ask the owner.') })
  })
  it('follows Shopify: cancelled, already fulfilled with this number, with another, or no such order', () => {
    const d = { slip: dSlip(10291), row: row(10291, 'D tracking') }
    expect(plan(10291, 'D1029635239', { ...d, live: live(10291, { cancelled: true }) })).toMatchObject({ act: 'person', say: expect.stringContaining('is cancelled') })
    expect(plan(10291, 'D1029635239', { ...d, live: live(10291, { shippedAt: 'now', tracking: [{ carrier: 'DTDC', number: 'D1029635239', url: null }] }) })).toEqual({ act: 'already' })
    expect(plan(10291, 'D1029635239', { ...d, live: live(10291, { shippedAt: 'now', tracking: [{ carrier: 'DTDC', number: 'D1029635000', url: null }] }) })).toMatchObject({ say: 'Qimati10291 is already fulfilled with D1029635000, but its photo shows D1029635239. Ask the owner.' })
    expect(plan(10291, 'D1029635239', { ...d, live: live(10291, { shippedAt: 'now' }) })).toMatchObject({ say: expect.stringContaining('no number (By hand)') })
    expect(plan(10291, 'D1029635239', { ...d, live: live(10291, { found: false }) })).toMatchObject({ say: expect.stringContaining('not an order in Shopify') })
    // Shopify did not answer: the engine reads again before it sends.
    expect(plan(10291, 'D1029635239', { ...d, live: null })).toMatchObject({ act: 'fulfil' })
  })
  it('needs a slip, a row of its own, and In progress', () => {
    expect(plan(10291, 'D1029635239', {})).toMatchObject({ say: expect.stringContaining('has no slip from Loupe') })
    expect(plan(10292, 'D1029635250', { slip: dSlip(10292), inRow: row(10291, 'D tracking', { travelsWith: ['Qimati10292'] }) })).toMatchObject({ say: 'Qimati10292 travels in Qimati10291\'s parcel. Check it, then type D1029635250 for Qimati10291 on the hand list.' })
    expect(plan(10292, 'D1029635250', { slip: dSlip(10292), inRow: row(10291, 'D tracking', { held: ['Qimati10292'] }) })).toMatchObject({ say: expect.stringContaining('is on hold') })
    expect(plan(10292, 'D1029635250', { slip: dSlip(10292) })).toMatchObject({ say: expect.stringContaining('is not on the hand list') })
    expect(plan(10292, 'D1029635250', { slip: dSlip(10292), row: row(10292, 'D tracking', { inProgress: false }) })).toMatchObject({ say: expect.stringContaining('is not In progress') })
  })
  it('never takes a number another order holds, or one that was cancelled; its own parcel\'s orders may share it', () => {
    const d = { slip: dSlip(10294, [[10295, 'PACK']]), row: row(10294, 'D tracking', { travelsWith: ['Qimati10295'] }) }
    expect(plan(10294, 'D1029635242', { ...d, use: { orders: ['Qimati10100'], slips: [], cancelled: [] } })).toMatchObject({ say: 'D1029635242 is already on Qimati10100. Check the sticker on Qimati10294\'s parcel.' })
    expect(plan(10294, 'D1029635242', { ...d, use: { orders: [], slips: ['Qimati10101'], cancelled: [] } })).toMatchObject({ say: expect.stringContaining('already on Qimati10101') })
    expect(plan(10294, 'D1029635242', { ...d, use: { orders: [], slips: [], cancelled: ['Qimati10102'] } })).toMatchObject({ say: expect.stringContaining('was cancelled (Qimati10102)') })
    expect(plan(10294, 'D1029635242', { ...d, use: { orders: ['Qimati10295', 'Qimati10294'], slips: [], cancelled: [] } })).toMatchObject({ act: 'fulfil' })
  })
  it('stops when the window\'s photos tie the sticker to another parcel, or the parcel to another sticker', () => {
    const d = { slip: dSlip(10294, [[10295, 'PACK']]), row: row(10294, 'D tracking', { travelsWith: ['Qimati10295'] }) }
    const twice = [shot('a', ['Qimati10294', 'D1029635242']), shot('b', ['Qimati10400', 'D1029635242'])]
    expect(plan(10294, 'D1029635242', d, twice)).toMatchObject({ say: 'D1029635242 is on the photos of Qimati10294 and Qimati10400. Check them, then type the number on the hand list.' })
    const two = [shot('a', ['Qimati10294', 'D1029635242']), shot('b', ['Qimati10295', 'D1029635243'])]
    expect(plan(10294, 'D1029635242', d, two)).toMatchObject({ say: "The photos of Qimati10294's parcel show D1029635242 and D1029635243. Check them, then type the right number on the hand list." })
    const held = [shot('a', ['Qimati10294', 'D1029635242']), shot('b', ['Qimati10296', 'Qimati10294', 'D1029635242'])]
    expect(plan(10294, 'D1029635242', { ...d, row: row(10294, 'D tracking', { travelsWith: ['Qimati10295'], held: ['Qimati10296'] }) }, held)).toMatchObject({ act: 'person' })
    // Its own traveller photographed with the same sticker is the same parcel.
    const same = [shot('a', ['Qimati10294', 'D1029635242']), shot('b', ['Qimati10295', 'D1029635242'])]
    expect(plan(10294, 'D1029635242', d, same)).toMatchObject({ act: 'fulfil' })
  })
  it('stops when an order of the parcel is on a photo without its number: a traveller that left on its own sticker, or another box', () => {
    const d = { slip: dSlip(10294, [[10295, 'PACK']]), row: row(10294, 'D tracking', { travelsWith: ['Qimati10295'] }) }
    const mine = shot('a', ['Qimati10294', 'D1029635242'])
    expect(plan(10294, 'D1029635242', d, [mine, shot('b', ['Qimati10295'])])).toMatchObject({ say: 'A photo of Qimati10295 shows no courier barcode, so it may be another parcel. Check it, then type D1029635242 for Qimati10294 on the hand list.' })
    // The parcel's own order on a second photo without a sticker: perhaps a second box; a person looks.
    expect(plan(10294, 'D1029635242', d, [mine, shot('b', ['Qimati10294'])])).toMatchObject({ act: 'person' })
    expect(plan(10294, 'D1029635242', d, [mine, shot('b', ['D1029635242'], 'review')])).toMatchObject({ say: 'D1029635242 is also on a photo without an order barcode. Check it, then type D1029635242 for Qimati10294 on the hand list.' })
    // Claude filed a photo without barcodes under the traveller: it stops the fulfilment.
    expect(plan(10294, 'D1029635242', d, [mine, { id: 'b', status: 'matched', orders: [10295], codes: null, problem: null }])).toMatchObject({ say: "A photo without an order barcode looks like Qimati10295 (Claude's guess). Check it, then type D1029635242 for Qimati10294 on the hand list." })
    expect(plan(10294, 'D1029635242', d, [mine, shot('b', ['Qimati10295', 'Qimati10500'])])).toMatchObject({ say: 'One photo shows Qimati10295 and Qimati10500 together. Check it, then type D1029635242 for Qimati10294 on the hand list.' })
    // Photographs of other parcels change nothing.
    expect(plan(10294, 'D1029635242', d, [mine, shot('c', ['Qimati10500', 'D1029635299']), shot('e', ['Qimati10501']), { id: 'f', status: 'matched', orders: [10502], codes: null, problem: null }])).toMatchObject({ act: 'fulfil' })
  })
})

/** Dispatch's parcels in memory and a push that answers as told, as in dispatch-typed.test.ts: the real `fulfilTyped`
 * runs on top of them. */
function engine(slips: SlipPrintRow[], answer: (parcel: ParcelRow) => PushResult['status'] = () => 'fulfilled') {
  const parcels: ParcelRow[] = []
  let next = 0
  const row = (parcelId: string, orderId: string, orderName: string, position: number): ParcelOrderRow =>
    ({ id: `r${++next}`, parcel_id: parcelId, order_id: orderId, order_name: orderName, position, status: 'staged', fulfillment_id: null, error: null, push_started_at: null, finished_at: null })
  const open = (orderId: string) => parcels.find(p => p.orders.some(o => o.order_id === orderId && o.status !== 'fulfilled'))
  const push = vi.fn(async (parcelId: string, by: string, expected: { carrier: string; tracking: string; orderIds: string[] }): Promise<PushResult[]> => {
    const parcel = parcels.find(p => p.id === parcelId)!, how = answer(parcel)
    return parcel.orders.filter(o => expected.orderIds.includes(o.order_id)).map(o => {
      if (how === 'fulfilled') Object.assign(o, { status: 'fulfilled', push_started_at: 'now' })
      return { orderId: o.order_id, orderName: o.order_name, status: how, message: how === 'fulfilled' ? `Fulfilled by ${by}.` : `${o.order_name} is on hold (Other). Do not send it. If its parcel has already left, tell the owner.` }
    })
  })
  const stage = vi.fn(async (input: { orderId: string; orderName: string; tracking: string; carrier: string; by: string }) => {
    const p = open(input.orderId)
    if (p) { p.tracking_number = input.tracking; p.carrier = input.carrier as ParcelRow['carrier']; return }
    const id = `p${++next}`
    parcels.push({ id, tracking_number: input.tracking, carrier: input.carrier as ParcelRow['carrier'], carrier_source: 'manual', staged_by: input.by, staged_at: 'now', pushed_by: null, pushed_at: null, orders: [row(id, input.orderId, input.orderName, 0)] })
  })
  const typed: TypedDeps = {
    slipsOf: async ids => slips.filter(s => ids.includes(s.order_id)),
    slipsByNumbers: async ns => slips.filter(s => ns.includes(s.order_number)),
    liveSlips: async () => [], cancelledSlips: async () => [],
    ordersWith: async number => parcels.filter(p => p.tracking_number === number).flatMap(p => p.orders),
    samePerson: async () => [],
    parcelRowsOf: async ids => parcels.flatMap(p => p.orders.filter(o => ids.includes(o.order_id)).map(o => ({ ...o, tracking_number: p.tracking_number, carrier: p.carrier }))),
    loadParcel: async id => parcels.find(p => p.id === id) ?? null,
    stage,
    group: vi.fn(async input => { const p = open(input.primaryOrderId)!; p.orders.push(row(p.id, input.orderId, input.orderName, p.orders.length)) }),
    discard: vi.fn(async ({ parcelId }) => { parcels.splice(parcels.findIndex(p => p.id === parcelId), 1) }),
    push,
  }
  return { typed, push, stage, parcels }
}

function window(slips: SlipPrintRow[], rows: HandRow[], more: Partial<PhotoDeps> & { answer?: (parcel: ParcelRow) => PushResult['status'] } = {}) {
  const e = engine(slips, more.answer)
  const records: { ids: readonly string[]; detail: Record<string, unknown> }[] = []
  const deps: PhotoDeps = {
    typed: e.typed,
    slips: async numbers => slips.filter(s => numbers.includes(s.order_number)),
    handList: async () => rows,
    live: async n => live(n),
    record: async (ids, detail) => { records.push({ ids, detail }) },
    courierScan: true,
    now: () => 0,
    ...more,
  }
  return { deps, records, ...e }
}
const URL = 'https://loupe.example/find/parcels'

describe('a window of photographs (judgePhotos)', () => {
  const slips = [dSlip(10306), dSlip(10291, [[10292, 'PACK']]), dSlip(10292), tSlip(10299), xSlip(10200, 'X1011864850'), xSlip(10201, 'X1011864860')]
  const rows = [row(10306, 'D tracking'), row(10291, 'D tracking', { travelsWith: ['Qimati10292'] }), row(10299, 'Tirupati')]
  const shots = [
    shot('s1', ['Qimati10306', 'D1029635237']), shot('s2', ['D1029635239', 'Qimati10291']), shot('s3', ['Qimati10299', '241600516470']),
    shot('s4', ['Qimati10200', 'V1005407418']), shot('s5', ['Qimati10201', 'X1011864860']),
  ]
  it('on: fulfils each D and Tirupati pair through the hand list\'s engine as "partner photo", confirms X, and lists the rest', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos(shots, 'on', w.deps, URL)
    expect(w.push).toHaveBeenCalledTimes(3)
    expect(w.push.mock.calls.map(([, by, expected]) => [by, expected])).toEqual(expect.arrayContaining([
      [PHOTO_ACTOR, { carrier: 'DTDC', tracking: 'D1029635237', orderIds: [gid(10306)] }],
      [PHOTO_ACTOR, { carrier: 'DTDC', tracking: 'D1029635239', orderIds: [gid(10291), gid(10292)] }],
      [PHOTO_ACTOR, { carrier: 'Tirupati Courier', tracking: '241600516470', orderIds: [gid(10299)] }],
    ]))
    expect(PHOTO_ACTOR).toBe('partner photo')
    expect(result).toMatchObject({ photos: 5, filed: 5, fulfilled: 4, would: [], taken: [10201], waiting: [], already: 0, person: ['Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.'] })
    expect(w.records.find(r => r.ids.includes('s2'))?.detail).toMatchObject({ mode: 'on', order: 10291, number: 'D1029635239', outcome: 'fulfilled', fulfilled: 2 })
    expect(w.records.find(r => r.ids.includes('s5'))?.detail).toMatchObject({ outcome: 'booked' })
  })
  it('shadow: the same decisions, nothing staged and nothing sent, and the report names what it would fulfil', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos(shots, 'shadow', w.deps, URL)
    expect(w.push).not.toHaveBeenCalled()
    expect(w.stage).not.toHaveBeenCalled()
    expect(result.would).toEqual(expect.arrayContaining(['Qimati10306 D1029635237', 'Qimati10291 + Qimati10292 D1029635239', 'Qimati10299 241600516470']))
    expect(result.fulfilled).toBe(0)
    const text = photoReport(result, 'shadow', URL).join('\n')
    expect(text).toContain('(trial: nothing was sent to Shopify)')
    expect(text).toContain('🧪 Would fulfil from the photos: 3 (')
    expect(w.records.every(r => r.detail.mode === 'shadow')).toBe(true)
  })
  it('fulfils a parcel once when it is photographed twice, or its traveller is photographed with the same sticker', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos([shot('a', ['Qimati10291', 'D1029635239']), shot('b', ['Qimati10291', 'D1029635239']), shot('c', ['Qimati10292', 'D1029635239'])], 'on', w.deps, URL)
    expect(w.push).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ fulfilled: 2, person: [] })
    expect(w.records.find(r => r.ids.includes('a'))?.ids).toEqual(['a', 'b'])
  })
  it('sends nothing for a sticker seen on two parcels\' photos, and says so for both', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237']), shot('b', ['Qimati10291', 'D1029635237'])], 'on', w.deps, URL)
    expect(w.push).not.toHaveBeenCalled()
    expect(result.person).toHaveLength(2)
    expect(result.person[0]).toContain('D1029635237 is on the photos of')
  })
  it('reports the engine\'s refusal as the line, and counts nothing', async () => {
    const w = window(slips, rows, { answer: () => 'failed' })
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', w.deps, URL)
    expect(result.fulfilled).toBe(0)
    expect(result.person).toEqual(['Qimati10306, D1029635237: Qimati10306 is on hold (Other). Do not send it. If its parcel has already left, tell the owner.'])
    expect(result.toCheck).toEqual([['a', 'Qimati10306, D1029635237: Qimati10306 is on hold (Other). Do not send it. If its parcel has already left, tell the owner.']])
    expect(w.parcels).toHaveLength(0) // the engine took its staged number back
  })
  it('starts no fulfilment past the time budget, counted from when the window\'s finish began', async () => {
    const w = window(slips, rows, { now: () => 0 })
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', w.deps, URL, -BUDGET_MS - 1)
    expect(w.push).not.toHaveBeenCalled()
    expect(result.person).toEqual(['Not fulfilled in time: type D1029635237 for Qimati10306 on the hand list.'])
    expect((await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', w.deps, URL, -BUDGET_MS + 1000)).fulfilled).toBe(1)
    expect(BUDGET_MS).toBeLessThanOrEqual(60_000) // the report goes before Cloudflare's 100 s
  })
  it('fulfils nothing when the hand list cannot be read, or a check throws', async () => {
    const w = window(slips, rows, { handList: async () => { throw new Error('Shopify did not answer') } })
    expect((await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', w.deps, URL)).person).toEqual(['Loupe could not read the hand list, so Qimati10306 was not fulfilled. Type D1029635237 for it on the hand list.'])
    const v = window(slips, rows)
    v.typed.ordersWith = async () => { throw new Error('Dispatch could not be read.') }
    expect((await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', v.deps, URL)).person).toEqual(['Loupe could not check Qimati10306 (Dispatch could not be read.), so nothing was sent. Type D1029635237 for it on the hand list.'])
    expect(w.push).not.toHaveBeenCalled()
    expect(v.push).not.toHaveBeenCalled()
  })
  it('turns photographs that are not a pair into lines, and never fulfils an order without a slip of that courier', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos([
      shot('g', ['D1029635235'], 'matched', [10286]), // no order barcode, and Claude's order has no slip: a guess
      shot('u', [], 'review'), shot('n', [], 'review'), { id: 'x', status: 'review', orders: [], codes: null, problem: null },
      shot('two', ['Qimati10306', 'Qimati10307', 'D1029635237']),
      shot('bare', ['Qimati10306']), // a D order whose sticker did not decode
      shot('xbare', ['Qimati10201']), // an X order: the courier's scan fulfils it
      shot('dbl', ['Qimati10299', '241600516470', '241600516471']),
    ], 'on', w.deps, URL)
    expect(w.push).not.toHaveBeenCalled()
    expect(result.waiting).toEqual([10201])
    expect(result.person).toEqual([
      `One photo shows Qimati10306 and Qimati10307 with D1029635237. Check it at ${URL}.`,
      'Qimati10306: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.',
      "Qimati10299's photo shows two numbers, 241600516470 and 241600516471. Ask the owner which one it left on.",
      "1 photo without an order barcode; Claude's guess: Qimati10286 with D1029635235. Check it in Find.",
    ])
    // The photographs Claude could not file are today's "To check by hand".
    expect(result.check).toEqual({ photos: 3, problems: [['Not read.', 3]] })
  })
  it('sends a parcel to a person when an order of it is photographed without its number, or its number without an order barcode', async () => {
    const box = [dSlip(10291, [[10292, 'PACK']]), dSlip(10292)], boxRows = [row(10291, 'D tracking', { travelsWith: ['Qimati10292'] })]
    // The review's case: the traveller photographed alone, its own sticker not decoded; it may have left on that sticker.
    const alone = window(box, boxRows)
    const result = await judgePhotos([shot('a', ['Qimati10291', 'D1029635239']), shot('b', ['Qimati10292'])], 'on', alone.deps, URL)
    expect(alone.push).not.toHaveBeenCalled()
    expect(result.person).toContain('A photo of Qimati10292 shows no courier barcode, so it may be another parcel. Check it, then type D1029635239 for Qimati10291 on the hand list.')
    // The number on a photo whose order barcode did not decode: perhaps another parcel's sticker beside this slip.
    const beside = window(box, boxRows)
    expect((await judgePhotos([shot('a', ['Qimati10291', 'D1029635239']), shot('b', ['D1029635239'], 'review')], 'on', beside.deps, URL)).person).toContain('D1029635239 is also on a photo without an order barcode. Check it, then type D1029635239 for Qimati10291 on the hand list.')
    expect(beside.push).not.toHaveBeenCalled()
  })
  it('sends a parcel naming a cancelled order to a person in the hand list\'s words, and names a held one that stays behind', async () => {
    const cancelled = window(slips, [row(10306, 'D tracking', { cancelled: ['Qimati10305'] })])
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', cancelled.deps, URL)
    expect(cancelled.push).not.toHaveBeenCalled()
    expect(result.person).toEqual(['Qimati10306 was not fulfilled: Qimati10305 is cancelled. Take its items out of this parcel, then type D1029635237 for Qimati10306 on the hand list.'])
    // A held order its parcel names stays behind, as on the hand list; the report says so, in a trial too.
    const held = window(slips, [row(10306, 'D tracking', { held: ['Qimati10305'] })])
    const sent = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', held.deps, URL)
    expect(held.push).toHaveBeenCalledTimes(1)
    expect(sent.person).toEqual(["Qimati10305 is on hold. It does not go with D1029635237 (Qimati10306's parcel)."])
    const trial = window(slips, [row(10306, 'D tracking', { held: ['Qimati10305'] })])
    expect((await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'shadow', trial.deps, URL)).person).toEqual(["Qimati10305 is on hold. It does not go with D1029635237 (Qimati10306's parcel)."])
    expect(trial.push).not.toHaveBeenCalled()
  })
  it('records a parcel\'s traveller photographed on the same sticker as carried with it, and says nothing more', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos([shot('a', ['Qimati10291', 'D1029635239']), shot('c', ['Qimati10292', 'D1029635239'])], 'on', w.deps, URL)
    expect(result).toMatchObject({ fulfilled: 2, person: [] })
    expect(w.records.find(r => r.ids.includes('c'))?.detail).toMatchObject({ mode: 'on', order: 10292, number: 'D1029635239', outcome: 'carried' })
  })
  it('decides the same in shadow as on for the same window, and the trial report says what only a real send checks', async () => {
    const on = window(slips, rows), shadow = window(slips, rows)
    const sent = await judgePhotos(shots, 'on', on.deps, URL), trial = await judgePhotos(shots, 'shadow', shadow.deps, URL)
    // The same parcels, on the same numbers, with the same orders; the same lines for a person.
    expect(trial.would.map(item => item.split(' ').at(-1)).sort()).toEqual(on.push.mock.calls.map(([, , expected]) => expected.tracking).sort())
    expect(trial.would.flatMap(item => item.split(' ').filter(word => word.startsWith('Qimati'))).sort()).toEqual(on.push.mock.calls.flatMap(([, , expected]) => expected.orderIds.map(id => `Qimati${id.split('/').at(-1)}`)).sort())
    expect(trial.person).toEqual(sent.person)
    expect([trial.taken, trial.waiting]).toEqual([sent.taken, sent.waiting])
    expect(photoReport(trial, 'shadow', URL).join('\n')).toContain("Not checked in a trial: Loupe checks each order again on Shopify only when it sends, so a few of these may still be refused.")
    expect(photoReport(sent, 'on', URL).join('\n')).not.toContain('Not checked in a trial')
  })
  it('gives a line for a second photo of an X order that shows another number too, never waiting in silence (review 2 item 2)', async () => {
    const w = window(slips, rows)
    const result = await judgePhotos([shot('a', ['Qimati10200', 'X1011864850']), shot('b', ['Qimati10200', 'X1011864850', 'V1005407418'])], 'on', w.deps, URL)
    expect([result.taken, result.waiting]).toEqual([[], []])
    expect(result.person).toEqual([
      "The photos of Qimati10200's parcel show X1011864850 and V1005407418. Ask the owner which one it left on.",
      "Qimati10200's photo shows two numbers, X1011864850 and V1005407418. Ask the owner which one it left on.",
    ])
    // The second photo reading only the V number is a pair of its own: its line, and the booked one's.
    const v = await judgePhotos([shot('a', ['Qimati10200', 'X1011864850']), shot('b', ['Qimati10200', 'V1005407418'])], 'on', window(slips, rows).deps, URL)
    expect(v.person).toContain('Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.')
    expect([v.taken, v.waiting]).toEqual([[], []])
    // A second box of the same order on its own booked number is the same parcel.
    const boxes = [slip(10210, { number: 'X1011864880', boxes: [{ number: 'X1011864881' }] })]
    const both = await judgePhotos([shot('a', ['Qimati10210', 'X1011864880']), shot('b', ['Qimati10210', 'X1011864881'])], 'on', window(boxes, []).deps, URL)
    expect(both).toMatchObject({ taken: [10210], waiting: [], person: [] })
  })
  it('gives each order of the parcel not In progress yet its line, to type the number once it is (review 2 item 5)', async () => {
    for (const mode of ['on', 'shadow'] as const) {
      const w = window(slips, [row(10306, 'D tracking', { waiting: ['Qimati10305'] })])
      const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], mode, w.deps, URL)
      expect(result.person, mode).toEqual(['Type D1029635237 for Qimati10305 on the hand list once it is In progress.'])
    }
  })
  it('counts an order Shopify already holds as fulfilled, from a pair or a bare order barcode', async () => {
    const w = window(slips, rows, { live: async n => live(n, { shippedAt: 'now', tracking: [{ carrier: 'DTDC', number: n === 10306 ? 'D1029635237' : 'D1', url: null }] }) })
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237']), shot('b', ['Qimati10291'])], 'on', w.deps, URL)
    expect(w.push).not.toHaveBeenCalled()
    expect(result).toMatchObject({ already: 2, person: [] })
  })
})

/** The real engine under the window: `fulfilTyped`, then `pushParcel` with `handPlan`, on the scan tests' in-memory
 * Dispatch and Shopify. Only staging is written here, as `stageTracking`, `groupOrder` and `discardParcel` would. */
function realEngine(orders: Parameters<typeof world>[0], slips: SlipPrintRow[]): { w: ReturnType<typeof world>; typed: TypedDeps } {
  const w = world(orders, slips)
  const openRow = (orderId: string) => w.rows.find(r => r.order_id === orderId && r.status !== 'fulfilled')
  const typed: TypedDeps = {
    slipsOf: async ids => slips.filter(s => ids.includes(s.order_id)),
    slipsByNumbers: async ns => slips.filter(s => ns.includes(s.order_number)),
    liveSlips: w.deps.liveSlips, cancelledSlips: w.deps.cancelledSlips,
    ordersWith: async number => w.rows.filter(r => w.parcels.find(p => p.id === r.parcel_id)?.tracking_number === number).map(r => ({ order_id: r.order_id, order_name: r.order_name })),
    samePerson: async () => [],
    parcelRowsOf: w.deps.parcelRowsOf,
    loadParcel: w.deps.store.loadParcel,
    stage: async input => {
      const open = openRow(input.orderId)
      if (open) { Object.assign(w.parcels.find(p => p.id === open.parcel_id)!, { tracking_number: input.tracking, carrier: input.carrier }); return }
      const parcel = { id: `staged${w.parcels.length + 1}`, tracking_number: input.tracking, carrier: input.carrier as ParcelRow['carrier'], carrier_source: 'manual' as const, staged_by: input.by, staged_at: 'now', pushed_by: null, pushed_at: null }
      w.parcels.push(parcel)
      w.insertRow(parcel.id, { id: input.orderId, name: input.orderName })
    },
    group: async input => { w.insertRow(openRow(input.primaryOrderId)!.parcel_id, { id: input.orderId, name: input.orderName }) },
    discard: async ({ parcelId }) => {
      w.parcels.splice(w.parcels.findIndex(p => p.id === parcelId), 1)
      for (let at = w.rows.length - 1; at >= 0; at--) if (w.rows[at].parcel_id === parcelId) w.rows.splice(at, 1)
    },
    push: (parcelId, by, expected) => pushParcel(parcelId, by, { store: w.deps.store, readOrder: w.deps.readOrder, fulfil: w.deps.fulfil, now: w.deps.now, newId: w.deps.newId, marksOf: async () => new Map() }, expected),
  }
  return { w, typed }
}

describe('through the real engine (fulfilTyped, pushParcel, handPlan) on an in-memory Shopify', () => {
  const slips = [dSlip(10306, [[10307, 'PACK']]), dSlip(10307)]
  const deps = (typed: TypedDeps, rows: HandRow[]): PhotoDeps => ({ typed, slips: async ns => slips.filter(s => ns.includes(s.order_number)), handList: async () => rows, live: async n => live(n), record: async () => undefined, courierScan: true, now: () => 0 })
  it('fulfils the parcel and its traveller in Shopify with DTDC and the photographed number', async () => {
    const { w, typed } = realEngine([shopOrder(10306), shopOrder(10307)], slips)
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', deps(typed, [row(10306, 'D tracking', { travelsWith: ['Qimati10307'] })]), URL)
    expect(result).toMatchObject({ fulfilled: 2, person: [] })
    for (const n of [10306, 10307]) expect(w.shop.get(gid(n))!.fulfillments).toEqual([expect.objectContaining({ status: 'SUCCESS', tracking: [{ company: 'DTDC', number: 'D1029635237' }] })])
  })
  it('refuses, in the engine\'s own words, an order Shopify put on hold after the hand list was read', async () => {
    const { w, typed } = realEngine([shopOrder(10306, 'ON_HOLD')], [dSlip(10306)])
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237'])], 'on', deps(typed, [row(10306, 'D tracking')]), URL)
    expect(result).toMatchObject({ fulfilled: 0, person: ['Qimati10306, D1029635237: Qimati10306 is on hold in Shopify.'] })
    expect(w.fulfil).not.toHaveBeenCalled()
    expect(w.parcels).toEqual([]) // the number it staged was taken back
  })
})

describe('the report keeps every check of today\'s report', () => {
  it('lists X parcels taken by their photo, and today\'s Shopify checks for every photographed order', async () => {
    const slips = [xSlip(10201, 'X1011864860')]
    const w = window(slips, [], { live: async n => (n === 10500 ? null : live(n, n === 10400 ? { cancelled: true } : n === 10700 ? { shippedAt: 'now' } : {})) })
    const filedByClaude = (id: string, order: number): Shot => ({ id, status: 'matched', orders: [order], codes: null, problem: null })
    const unread = (id: string): Shot => ({ id, status: 'review', orders: [], codes: null, problem: 'Claude could not read this photo.' })
    const result = await judgePhotos([
      shot('x', ['Qimati10201', 'X1011864860']), // booked number confirmed, not fulfilled yet: normal now
      filedByClaude('g', 10400), filedByClaude('u', 10500), filedByClaude('t1', 10600), filedByClaude('t2', 10600), filedByClaude('h', 10700),
      unread('r1'), unread('r2'),
    ], 'on', w.deps, URL)
    const text = photoReport(result, 'on', URL).join('\n')
    expect(text).toContain('📦 *Tracking window*: 8 parcel photos, 6 filed in Find.')
    expect(text).toContain('🚚 Taken, Loupe fulfils them at its next run (1): Qimati10201')
    expect(text).toContain('⚠️ Fulfilled, but no tracking number (1): Qimati10700')
    expect(text).toContain('❌ *Cancelled order, but packed* (1): Qimati10400')
    expect(text).toContain('❓ Shopify did not answer for (1): Qimati10500')
    expect(text).toContain('📷 Photographed twice (1): Qimati10600')
    expect(text).toContain(`👀 *To check by hand*: 2 photos at ${URL}\n• Claude could not read this photo. (2 photos)`)
    expect(text).not.toContain('Qimati10201 left') // a taken parcel is not an alarm
  })
})

describe('an X or Delhivery parcel on its booked number (review 2 item 4)', () => {
  const xs = [xSlip(10201, 'X1011864860'), xSlip(10202, 'X1011864870')]
  const shots = [shot('a', ['Qimati10201', 'X1011864860']), shot('b', ['Qimati10202'])] // a pair, and one whose label did not decode
  it('is taken when its photo shows the number, and waits for the courier\'s scan when it does not, only when AUTO_FULFIL is on (the job then fulfils it)', async () => {
    const text = [photoReport(await judgePhotos(shots, 'on', window(xs, [], { courierScan: true }).deps, URL), 'on', URL)].flat().join('\n')
    expect(text).toContain('🚚 Taken, Loupe fulfils them at its next run (1): Qimati10201')
    expect(text).toContain("⏳ Waiting for the courier's scan (1): Qimati10202")
    expect(text).not.toContain('Not fulfilled in Shopify')
  })
  it('otherwise is today\'s "Not fulfilled in Shopify": the desk\'s scan should have fulfilled it before it left', async () => {
    const text = [photoReport(await judgePhotos(shots, 'on', window(xs, [], { courierScan: false }).deps, URL), 'on', URL)].flat().join('\n')
    expect(text).toContain('⚠️ *Not fulfilled in Shopify* (2): Qimati10201, Qimati10202')
    expect(text).not.toContain('Waiting for the courier')
    // Shopify did not answer: not called unfulfilled, but named as today's report names it.
    const silent = [photoReport(await judgePhotos(shots, 'on', window(xs, [], { courierScan: false, live: async () => null }).deps, URL), 'on', URL)].flat().join('\n')
    expect(silent).toContain('❓ Shopify did not answer for (2): Qimati10201, Qimati10202')
  })
})

describe('photos with no barcode read keep today\'s Shopify check (review 2 item 3)', () => {
  it('checks the orders Claude filed like barcode ones, and says first when the barcode reader did not run', async () => {
    const shipped = { shippedAt: 'now', tracking: [{ carrier: 'DTDC', number: 'D1029600099', url: null }] }
    const w = window([dSlip(10400), xSlip(10401, 'X1011864900')], [], { live: async n => live(n, n === 10402 ? { cancelled: true } : n === 10403 ? shipped : {}) })
    const filed = (id: string, order: number): Shot => ({ id, status: 'matched', orders: [order], codes: null, problem: null })
    const result = await judgePhotos([filed('a', 10400), filed('b', 10401), filed('c', 10402), filed('d', 10403)], 'on', w.deps, URL)
    const text = [photoReport(result, 'on', URL)].flat().join('\n')
    expect(text.startsWith('The barcode reader did not run. Nothing was fulfilled from photos.')).toBe(true)
    expect(text).toContain('⚠️ *Not fulfilled in Shopify* (1): Qimati10400')
    expect(text).toContain("⏳ Waiting for the courier's scan (1): Qimati10401")
    expect(text).toContain('❌ *Cancelled order, but packed* (1): Qimati10402')
    expect(text).toContain('✔️ Already fulfilled: 1 order')
    // One photograph decoded is enough to say the reader ran.
    const ran = await judgePhotos([filed('a', 10400), shot('e', [], 'review')], 'on', window([dSlip(10400)], []).deps, URL)
    expect([photoReport(ran, 'on', URL)].flat().join('\n')).not.toContain('did not run')
  })
})

describe('a report too long for one message (review 2 item 1)', () => {
  const many = (n: number) => Array.from({ length: n }, (_, at) => `Qimati${10000 + at}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`)
  const result = (person: string[]): PhotoResult => ({ photos: 90, filed: 80, fulfilled: 12, would: [], taken: [], waiting: [10201], already: 3, readerOff: false, notFulfilled: [], noTracking: [], cancelled: [10400], unknown: [], twice: [10600], person, check: { photos: 2, problems: [['Claude could not read this photo.', 2]] }, toCheck: [], toFile: [] })
  it('fills a message up to exactly 3,900 characters, and no further', () => {
    expect(splitReport(['a'.repeat(1950), 'b'.repeat(1949)])).toHaveLength(1) // 3,900 with the line break
    expect(splitReport(['a'.repeat(1950), 'b'.repeat(1950)])).toHaveLength(2) // 3,901
    expect(splitReport(['c'.repeat(3900)])).toEqual(['c'.repeat(3900)])
  })
  it('is several messages, split between lines: counts first, then the lines for a person, then the rest', () => {
    const parts = photoReport(result(many(60)), 'on', URL)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.length).toBeLessThanOrEqual(5)
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(3900)
    const lines = parts.join('\n').split('\n')
    expect(lines[0]).toBe('📦 *Tracking window*: 90 parcel photos, 80 filed in Find.')
    expect(parts[0]).toContain('✅ Fulfilled from the photos: 12 orders')
    for (const line of many(60)) expect(lines).toContain(`• ${line}`) // every line whole, none cut
    expect(lines.indexOf('👀 *For a person* (60):')).toBeLessThan(lines.indexOf('❌ *Cancelled order, but packed* (1): Qimati10400'))
    expect(lines.at(-1)).toBe('• Claude could not read this photo. (2 photos)')
  })
  it('sends at most five, the last saying how many lines are left and where they are', () => {
    const parts = photoReport(result(many(400)), 'on', URL)
    expect(parts).toHaveLength(5)
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(3900)
    expect(parts[4]).toMatch(/\n… and \d+ more lines: open Find → To check\.$/)
    const shown = parts.join('\n').split('\n').filter(line => line.startsWith('• Qimati')).length
    expect(shown + Number(/and (\d+) more lines/.exec(parts[4])![1])).toBe(400 + 3 + 1) // the person lines, the rest's 3 lines, its 1 bullet
  })
  it('puts the photo of every line for a person back in "To check" with that line, unless it was a fulfilled pair', async () => {
    const slips = [dSlip(10306), tSlip(10299), xSlip(10200, 'X1011864850'), xSlip(10201, 'X1011864860')]
    const w = window(slips, [row(10306, 'D tracking'), row(10299, 'Tirupati')], { live: async n => live(n, { cancelled: n === 10400 }) })
    const result = await judgePhotos([
      shot('ok', ['Qimati10306', 'D1029635237']), // fulfilled: stays filed
      shot('x', ['Qimati10201', 'X1011864860']), // taken: stays filed
      shot('v', ['Qimati10200', 'V1005407418']), // a line
      shot('bare', ['Qimati10299']), // a line: no courier barcode on a Tirupati parcel
      shot('g', ['D1029635235'], 'matched', [10286]), // Claude's guess
      { id: 'c', status: 'matched', orders: [10400], codes: null, problem: null }, // cancelled, but packed
    ], 'on', w.deps, URL)
    const reasons = new Map(result.toCheck)
    expect([...reasons.keys()].sort()).toEqual(['bare', 'c', 'g', 'v'])
    expect(reasons.get('v')).toBe('Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.')
    expect(reasons.get('bare')).toBe('Qimati10299: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.')
    expect(reasons.get('g')).toBe("No order barcode was read. Claude's guess: Qimati10286 with D1029635235.")
    expect(reasons.get('c')).toBe('Qimati10400 is cancelled, but its parcel was photographed. Ask the owner.')
  })
})

describe('photos the barcode reader did not read in time (review 2 item 6)', () => {
  it('are a line and go back to "To check": nothing was fulfilled from them', async () => {
    const result = await judgePhotos([shot('a', ['Qimati10306', 'D1029635237']), { id: 'late', status: 'review', orders: [], codes: null, problem: null, unread: true }], 'on', window([dSlip(10306)], [row(10306, 'D tracking')]).deps, URL)
    expect(result.person).toContain('1 photo not read by the barcode reader in time: nothing was fulfilled from it. It is in To check.')
    expect(new Map(result.toCheck).get('late')).toBe('Not read by the barcode reader in time; nothing was fulfilled from it.')
  })
})

describe('the report after END (photoReport)', () => {
  const base: PhotoResult = { photos: 42, filed: 40, fulfilled: 18, would: [], taken: [10203], waiting: [10201, 10202], already: 4, readerOff: false, notFulfilled: [], noTracking: [], cancelled: [], unknown: [], twice: [], person: ['Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.'], check: { photos: 0, problems: [] }, toCheck: [], toFile: [] }
  it('gives the counts first, then only the lines for a person', () => {
    expect(photoReport(base, 'on', URL).join('\n')).toBe([
      '📦 *Tracking window*: 42 parcel photos, 40 filed in Find.',
      '',
      '✅ Fulfilled from the photos: 18 orders',
      '🚚 Taken, Loupe fulfils them at its next run (1): Qimati10203',
      "⏳ Waiting for the courier's scan (2): Qimati10201, Qimati10202",
      '✔️ Already fulfilled: 4 orders',
      '👀 *For a person* (1):',
      '• Qimati10200 left on V1005407418, not on its booked X1011864850, which is unused. Ask the owner.',
    ].join('\n'))
  })
  it('says so when nothing needs a person, and when nothing arrived', () => {
    expect(photoReport({ ...base, already: 0, person: [] }, 'on', URL).join('\n')).toContain('Nothing needs a person.')
    expect(photoReport({ ...base, already: 0, person: [] }, 'on', URL).join('\n')).not.toContain('Already fulfilled')
    expect(photoReport({ ...base, photos: 0 }, 'on', URL)).toEqual(['📦 *Tracking window*: no parcel photo reached Loupe in this window.'])
  })
  it('shows at most 30 of the parcels it would fulfil, so the lines for a person still fit', () => {
    const would = Array.from({ length: 45 }, (_, n) => `Qimati${10000 + n} D10296${String(n).padStart(5, '0')}`)
    const text = photoReport({ ...base, would }, 'shadow', URL).join('\n')
    expect(text).toContain('🧪 Would fulfil from the photos: 45 (Qimati10000 D1029600000, ')
    expect(text).toContain('Qimati10029 D1029600029 and 15 more)')
    expect(text).not.toContain('Qimati10030 ')
    expect(text).toContain('• Qimati10200 left on V1005407418')
  })
  it('fits WhatsApp: every message under its limit', () => {
    for (const part of photoReport({ ...base, person: Array.from({ length: 300 }, (_, n) => `Qimati${10000 + n}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`) }, 'on', URL)) expect(part.length).toBeLessThanOrEqual(3900)
  })
})
