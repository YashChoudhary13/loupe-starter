import { describe, expect, it } from 'vitest'
import { ACTOR, autoFulfil, PHOTO_ACTOR } from '@/lib/dispatch/auto'
import { BOOKED, NOW, page, PICKED, PRINTED, setup, trail, W, WAITING, type Setup } from './helpers/auto-world'
import { gid, rider, shopOrder, slip } from './helpers/scan-world'
import { X, X2 } from './helpers/scan-case'

/** D229 (owner, 22 Dec 2026: "keep images as final say, since if there's a image then that parcel has been taken
 * definitely"): a parcel's photograph proves it left, as its courier's pickup scan does. Every other check stays. */
const SHOT = '2026-12-07T11:50:00Z' // 17:20 IST, after the 10:30 print
const photographed = (setting: Setup, photos: Record<string, string>) => {
  const s = setup(setting)
  s.deps.photos = async numbers => new Map(numbers.filter(n => photos[n]).map(n => [n, photos[n]]))
  return s
}

describe('a photographed parcel', () => {
  it('is fulfilled though its courier shows no pickup scan, as "partner photo", and the next run sends nothing more', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } }, { [X]: SHOT })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ read: 1, proven: 1, fulfilled: 1, skipped: 0, waiting: 0 })
    expect(s.w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X }])
    expect(s.w.parcels).toMatchObject([{ tracking_number: X, pushed_by: PHOTO_ACTOR }])
    expect(s.named('auto.fulfilled')[0].detail).toMatchObject({ number: X, proof: { at: '2026-12-07T11:50:00.000Z', by: 'photo' } })
    await autoFulfil(NOW, s.deps)
    expect(s.w.fulfil).toHaveBeenCalledTimes(1); expect(s.alertCalls).toEqual([])
  })
  it('does not wait for a courier that is not asked yet or does not answer, and goes for Delhivery too', async () => {
    const noon = new Date('2026-12-07T06:30:00Z') // 12:00 IST: DTDC is read from 16:35
    const s = photographed({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: W, courier: 'Delhivery' }, [], 'Delhivery')] }, { [X]: '2026-12-07T06:20:00Z', [W]: '2026-12-07T06:21:00Z' })
    expect(await autoFulfil(noon, s.deps)).toMatchObject({ fulfilled: 2, read: 0 })
    expect(s.w.fulfil.mock.calls.map(([input]) => [input.company, input.number]).sort()).toEqual([['DTDC', X], ['Delhivery', W]])
  })
  it('keeps the courier\'s own scan as the proof when there is one', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } }, { [X]: SHOT })
    await autoFulfil(NOW, s.deps)
    expect(s.w.parcels).toMatchObject([{ pushed_by: ACTOR }]); expect(s.named('auto.fulfilled')[0].detail).toMatchObject({ proof: { by: 'pickup_completed' } })
  })
  it('one without a photograph still waits for its courier', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } }, { [X2]: SHOT })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ waiting: 1, fulfilled: 0 })
  })
  it('a photograph older than the booking (the number printed again after it) proves nothing', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } }, { [X]: '2026-12-07T04:00:00Z' })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ waiting: 1, fulfilled: 0 })
  })
  it('shadow sends nothing', async () => {
    const s = photographed({ mode: 'shadow', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } }, { [X]: SHOT })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ wouldFulfil: 1, fulfilled: 0 }); expect(s.w.fulfil).not.toHaveBeenCalled()
  })
})

describe('the checks that stay', () => {
  it('a number its courier shows cancelled or returned is told, never sent', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['cancelled', '2026-12-07T09:00:00Z']) } }, { [X]: SHOT })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect(s.alertCalls[0].lines?.[0]).toContain('shows X')
  })
  it('a club goes whole; its newest order on hold stops it', async () => {
    const club = (newest: ReturnType<typeof shopOrder>) => photographed({ orders: [newest, shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: WAITING } }, { [X]: SHOT })
    const s = club(shopOrder(2))
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2 })
    const held = club(shopOrder(2, 'ON_HOLD', { fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo2', status: 'ON_HOLD', canFulfil: false, remaining: 1, locationId: 'loc1', complete: true, holds: [{ reason: 'OTHER', reasonNotes: null }] }] } as never))
    expect(await autoFulfil(NOW, held.deps)).toMatchObject({ fulfilled: 0, skipped: 1 }); expect(held.w.fulfil).not.toHaveBeenCalled()
  })
  it('an order whose page printed after the photograph is named for a person', async () => {
    const pages = [page(2, PRINTED, 'b1', X), page(1, '2026-12-07T11:55:00Z', 'b2')]
    const s = photographed({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: WAITING }, pages }, { [X]: SHOT })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect(s.alertCalls[0].lines?.[0]).toMatch(/Qimati1's page printed at .*, after the parcel's photo at .*; its pieces may not be in the parcel\./)
  })
  it('two boxes: both photographed or scanned, or the parcel waits', async () => {
    const boxes = { orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: WAITING, [X2]: WAITING } } as unknown as Setup
    expect(await autoFulfil(NOW, photographed(boxes, { [X]: SHOT }).deps)).toMatchObject({ fulfilled: 0, waiting: 1 })
    expect(await autoFulfil(NOW, photographed(boxes, { [X]: SHOT, [X2]: SHOT }).deps)).toMatchObject({ fulfilled: 1 })
  })
  it('a kept number, a hold mark and a failed read of the photographs change nothing that was so', async () => {
    const s = photographed({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } }, { [X]: SHOT })
    s.deps.guard = async () => ({ held: [gid(1)], kept: [] })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    const blind = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    blind.deps.photos = async () => { throw new Error('not read') }
    expect(await autoFulfil(NOW, blind.deps)).toMatchObject({ fulfilled: 1 }) // the courier's scan still counts
  })
})
