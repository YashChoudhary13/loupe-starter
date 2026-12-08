import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilTyped, type TypedDeps } from '@/lib/dispatch/typed'
import type { PushResult } from '@/lib/dispatch/push'
import type { ParcelOrderRow, ParcelRow } from '@/lib/dispatch/types'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { gid, slip } from './helpers/scan-world'

/** A number typed on the hand list and fulfilled in one press (D196, R6.4; the lead's ruling 1). Dispatch's parcels in
 * memory; the push is a fake that answers as told. Invented order and tracking numbers only. */
const d = (n: number, withOrders: [number, string][] = []): SlipPrintRow => { const row = slip(n, null, withOrders); return { ...row, strip: { ...row.strip, dTracking: true } as SlipStrip } }
const of = (n: number, carrier: SlipStrip['carrier']): SlipPrintRow => slip(n, null, [], carrier)

function setup(slips: SlipPrintRow[], answer: (parcel: ParcelRow) => PushResult['status'] | 'throws' | 'started' = () => 'fulfilled', customer: (orderId: string) => string = id => id) {
  const parcels: ParcelRow[] = []
  let next = 0
  const row = (parcelId: string, orderId: string, orderName: string, position: number): ParcelOrderRow =>
    ({ id: `r${++next}`, parcel_id: parcelId, order_id: orderId, order_name: orderName, position, status: 'staged', fulfillment_id: null, error: null, push_started_at: null, finished_at: null })
  const open = (orderId: string) => parcels.find(p => p.orders.some(o => o.order_id === orderId && o.status !== 'fulfilled'))
  const push = vi.fn(async (parcelId: string, _by: string, expected: { carrier: string; tracking: string; orderIds: string[] }): Promise<PushResult[]> => {
    const parcel = parcels.find(p => p.id === parcelId)!
    const how = answer(parcel)
    if (how === 'throws') throw new Error('This parcel changed since the list was read. Reload Dispatch and check it again.')
    return parcel.orders.filter(o => expected.orderIds.includes(o.order_id)).map(o => {
      if (how === 'fulfilled') Object.assign(o, { status: 'fulfilled', push_started_at: 'now' })
      if (how === 'started' || how === 'busy') o.push_started_at = 'now' // the claim was taken: the answer may be lost
      return { orderId: o.order_id, orderName: o.order_name, status: how === 'started' ? 'failed' : how, message: how === 'fulfilled' ? 'Fulfilled.' : how === 'started' ? 'Shopify timed out. Check the order in Shopify, then push again.' : 'Refused.' }
    })
  })
  const deps: TypedDeps = {
    slipsOf: async ids => slips.filter(s => ids.includes(s.order_id)),
    slipsByNumbers: async ns => slips.filter(s => ns.includes(s.order_number)),
    liveSlips: async () => [], cancelledSlips: async () => [],
    ordersWith: async number => parcels.filter(p => p.tracking_number === number).flatMap(p => p.orders),
    samePerson: async (orderId, others) => others.filter(id => customer(id) === customer(orderId)),
    parcelRowsOf: async ids => parcels.flatMap(p => p.orders.filter(o => ids.includes(o.order_id)).map(o => ({ ...o, tracking_number: p.tracking_number, carrier: p.carrier }))),
    loadParcel: async id => parcels.find(p => p.id === id) ?? null,
    stage: vi.fn(async input => {
      const p = open(input.orderId)
      if (p) { p.tracking_number = input.tracking; p.carrier = input.carrier as ParcelRow['carrier']; return }
      const id = `p${++next}`
      parcels.push({ id, tracking_number: input.tracking, carrier: input.carrier as ParcelRow['carrier'], carrier_source: 'manual', staged_by: input.by, staged_at: 'now', pushed_by: null, pushed_at: null, orders: [row(id, input.orderId, input.orderName, 0)] })
    }),
    group: vi.fn(async input => { const p = open(input.primaryOrderId)!; p.orders.push(row(p.id, input.orderId, input.orderName, p.orders.length)) }),
    discard: vi.fn(async ({ parcelId }) => { parcels.splice(parcels.findIndex(p => p.id === parcelId), 1) }),
    push,
  }
  return { deps, parcels, push }
}

describe('a number typed on the hand list and fulfilled in one press (R6.4)', () => {
  it('stages the number, groups the orders the row showed, and pushes them as one parcel', async () => {
    const w = setup([d(9701, [[9702, 'GO']]), d(9702)])
    const outcome = await fulfilTyped({ orderId: gid(9701), number: 'd123 4567 890', travelsWith: ['Qimati9702'] }, 'desk', w.deps)
    expect(outcome).toMatchObject({ ok: true, fulfilled: 2, say: '2 orders are fulfilled with DTDC D1234567890. Shopify tells the customer.' })
    expect(w.push).toHaveBeenCalledWith(w.parcels[0].id, 'desk', { carrier: 'DTDC', tracking: 'D1234567890', orderIds: [gid(9701), gid(9702)] })
  })
  it('names each courier\'s carrier: Tirupati, and International as staff chose it (preset India Post)', async () => {
    const t = setup([of(9711, 'Tirupati')])
    await fulfilTyped({ orderId: gid(9711), number: '123456789012', travelsWith: [] }, 'desk', t.deps)
    expect(t.push.mock.calls[0][2]).toMatchObject({ carrier: 'Tirupati Courier' })
    const preset = setup([of(9712, 'International')])
    await fulfilTyped({ orderId: gid(9712), number: 'EE123456789IN', travelsWith: [] }, 'desk', preset.deps)
    expect(preset.push.mock.calls[0][2]).toMatchObject({ carrier: 'India Post' })
    const chosen = setup([of(9713, 'International')])
    await fulfilTyped({ orderId: gid(9713), number: '12345678901234', travelsWith: [], carrier: 'Delhivery' }, 'desk', chosen.deps)
    expect(chosen.push.mock.calls[0][2]).toMatchObject({ carrier: 'Delhivery' })
    // Only International reads the choice: a Tirupati row stays Tirupati whatever the browser sends.
    const ignored = setup([of(9714, 'Tirupati')])
    await fulfilTyped({ orderId: gid(9714), number: '123456789012', travelsWith: [], carrier: 'DTDC' }, 'desk', ignored.deps)
    expect(ignored.push.mock.calls[0][2]).toMatchObject({ carrier: 'Tirupati Courier' })
  })
  it('(b) refuses when an order the row showed is no longer of this parcel, and never groups an order the person did not see', async () => {
    const w = setup([d(9721, [[9722, 'GO']]), d(9722), d(9723)])
    const say = 'This parcel changed since the list was read. Reload Dispatch and check it again. Nothing was sent.'
    expect(await fulfilTyped({ orderId: gid(9721), number: 'D1234567890', travelsWith: ['Qimati9723'] }, 'desk', w.deps)).toMatchObject({ ok: false, say })
    expect(await fulfilTyped({ orderId: gid(9721), number: 'D1234567890', travelsWith: ['Qimati9722', 'Qimati9723'] }, 'desk', w.deps)).toMatchObject({ ok: false, say })
    expect([w.deps.stage, w.deps.group, w.push].map(fn => (fn as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([0, 0, 0])
    // The row showed none going with it (Qimati9722 was not In progress yet): only Qimati9721 goes; 9722 gets the same
    // number later as a row of its own.
    expect(await fulfilTyped({ orderId: gid(9721), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: true, fulfilled: 1 })
    expect(w.deps.group).not.toHaveBeenCalled()
  })
  it('(a) a refusal before anything went to Shopify takes the typed number back, so it never stays to stop a scan', async () => {
    const refused = setup([d(9731)], () => 'failed')
    expect(await fulfilTyped({ orderId: gid(9731), number: 'D1234567890', travelsWith: [] }, 'desk', refused.deps)).toMatchObject({ ok: false, fulfilled: 0 })
    expect(refused.parcels).toEqual([])
    const thrown = setup([d(9732)], () => 'throws')
    expect(await fulfilTyped({ orderId: gid(9732), number: 'D1234567890', travelsWith: [] }, 'desk', thrown.deps)).toMatchObject({ ok: false, say: expect.stringMatching(/Nothing was sent\.$/) })
    expect(thrown.parcels).toEqual([])
  })
  it('(a) the row stays when an order was fulfilled, or the answer is not known (timeout, lost answer, busy)', async () => {
    for (const how of ['started', 'busy'] as const) {
      const w = setup([d(9741)], () => how)
      expect(await fulfilTyped({ orderId: gid(9741), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: false, fulfilled: 0 })
      expect([how, w.parcels.length, w.deps.discard]).toEqual([how, 1, expect.any(Function)])
      expect(w.deps.discard).not.toHaveBeenCalled()
    }
    const done = setup([d(9742)])
    await fulfilTyped({ orderId: gid(9742), number: 'D1234567890', travelsWith: [] }, 'desk', done.deps)
    expect(done.parcels).toHaveLength(1)
    // Pressed again: nothing is sent twice.
    expect(await fulfilTyped({ orderId: gid(9742), number: 'D1234567890', travelsWith: [] }, 'desk', done.deps)).toMatchObject({ ok: true, fulfilled: 0, say: 'Qimati9742 was already fulfilled with DTDC D1234567890. Nothing changed.' })
    expect(done.push).toHaveBeenCalledTimes(1)
  })
  it('the owner, 8 Dec: two parcels by hand of ONE customer clubbed at the desk take one number; another customer\'s number is still refused', async () => {
    const w = setup([d(9751), d(9752), d(9753)], () => 'fulfilled', id => (id === gid(9753) ? 'other' : 'one'))
    await fulfilTyped({ orderId: gid(9751), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)
    expect(await fulfilTyped({ orderId: gid(9752), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: true, fulfilled: 1 })
    expect(await fulfilTyped({ orderId: gid(9753), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: false, say: 'D1234567890 is already on Qimati9751 and Qimati9752. Check the number on this receipt. Nothing was sent.' })
  })
  it('refuses a number already on another order\'s parcel, by name, and an X number on a D parcel', async () => {
    const w = setup([d(9751), d(9752)])
    await fulfilTyped({ orderId: gid(9751), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)
    expect(await fulfilTyped({ orderId: gid(9752), number: 'D1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: false, say: 'D1234567890 is already on Qimati9751. Check the number on this receipt. Nothing was sent.' })
    expect(await fulfilTyped({ orderId: gid(9752), number: 'X1234567890', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: false, say: 'That is an X number. X numbers are scanned at the table, not typed here. Nothing was sent.' })
  })
  it('takes a number that only looks unusual: shapes warn on the screen, never refuse (ruling 5)', async () => {
    const w = setup([of(9761, 'Tirupati')])
    expect(await fulfilTyped({ orderId: gid(9761), number: '55128700', travelsWith: [] }, 'desk', w.deps)).toMatchObject({ ok: true, fulfilled: 1 })
  })
})
