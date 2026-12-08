import { describe, expect, it } from 'vitest'
import { confirmsPush } from '@/lib/dispatch/plan'
import { scanParcel, type ScanDeps } from '@/lib/dispatch/scan'
import { createFulfillment } from '@/lib/shopify/dispatch-orders'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { by, X } from './helpers/scan-case'

/** R5.5 at the scan (D199): a parcel in two boxes. And the LIVE scan (D191) unchanged for a parcel of one box. */
const B2 = 'X2000000002'

/** Counts every call the scan makes through its deps, the store's included. */
function counted(deps: ScanDeps) {
  const count: Record<string, number> = {}
  const wrap = <T extends object>(target: T, prefix = ''): T => Object.fromEntries(Object.entries(target).map(([key, value]) => [key,
    typeof value === 'function' ? (...args: unknown[]) => { count[prefix + key] = (count[prefix + key] ?? 0) + 1; return value(...args) } : value])) as T
  return { deps: { ...wrap(deps), store: wrap(deps.store, 'store.') }, count }
}

describe('a parcel of one box makes the same calls and gets the same answers as before D199', () => {
  it('one order', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })]), { deps, count } = counted(w.deps)
    expect(await scanParcel(X, by, deps)).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 1 })
    expect(count).toEqual({ liveSlips: 1, cancelledSlips: 1, openRowsWithNumber: 1, slipsListing: 1, ridersOf: 1, parcelRowsOf: 1, readOrder: 2, openParcel: 1, now: 3, newId: 1, fulfil: 1,
      'store.claim': 1, 'store.finish': 1, 'store.markPushed': 1, 'store.record': 1 })
    expect(w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X }])
  })
  it('a club with a partner and a rider', async () => {
    const w = world([shopOrder(1), shopOrder(2), shopOrder(3)], [slip(1, { number: X }, [[2, 'CLUB']]), slip(2, null), rider(3, 1, X)]), { deps, count } = counted(w.deps)
    expect(await scanParcel(X, by, deps)).toMatchObject({ tone: 'amber', title: 'Confirm', sends: 3 })
    expect(await scanParcel(X, by, deps, (await scanParcel(X, by, w.deps)).confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 3 })
    expect(count).toEqual({ liveSlips: 2, cancelledSlips: 2, openRowsWithNumber: 2, slipsListing: 4, slipsByNumbers: 2, ridersOf: 2, parcelRowsOf: 4, readOrder: 9, openParcel: 1, addRow: 2, now: 7, newId: 3, fulfil: 3,
      'store.claim': 3, 'store.finish': 3, 'store.markPushed': 1, 'store.record': 2 })
    // the partners go side by side, in either order
    expect(w.fulfil.mock.calls.map(([input]) => input).sort((a, b) => a.fulfillmentOrderIds[0].localeCompare(b.fulfillmentOrderIds[0]))).toEqual([1, 2, 3].map(n => ({ fulfillmentOrderIds: [`fo${n}`], company: 'DTDC', number: X })))
  })
  it('a number Loupe never assigned', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })]), { deps, count } = counted(w.deps)
    expect(await scanParcel('X9999999999', by, deps)).toMatchObject({ title: 'Not a Loupe number' })
    expect(count).toEqual({ liveSlips: 1, cancelledSlips: 1, openRowsWithNumber: 1, extraSlips: 1, 'store.record': 1 })
  })
})

describe('a parcel in two boxes (R5.5)', () => {
  const twoBoxes = () => world([shopOrder(1)], [slip(1, { number: X, boxes: [{ number: B2 }] })])
  it('the scan of either number fulfils the order once, with both numbers on the one fulfilment', async () => {
    for (const first of [X, B2]) {
      const w = twoBoxes()
      expect(await scanParcel(first, by, w.deps)).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 1, lines: [{ orderName: 'Qimati1', say: `Fulfilled with DTDC ${X} and ${B2}.` }] })
      expect(w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X, numbers: [X, B2] }])
      expect(w.shop.get(gid(1))!.fulfillments).toEqual([{ id: 'f-Qimati1-0', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }, { company: 'DTDC', number: B2 }] }])
      for (const again of [X, B2]) expect(await scanParcel(again, by, w.deps)).toMatchObject({ tone: 'green', title: 'Already fulfilled' })
      expect(w.fulfil).toHaveBeenCalledTimes(1)
      expect(w.parcels).toMatchObject([{ tracking_number: X }])
    }
  })
  it('the orders travelling with it get both numbers too', async () => {
    const w = world([shopOrder(1), shopOrder(3)], [slip(1, { number: X, boxes: [{ number: B2 }] }), rider(3, 1, X)])
    const asked = await scanParcel(B2, by, w.deps)
    expect(await scanParcel(B2, by, w.deps, asked.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    expect(w.fulfil.mock.calls.map(([input]) => input.numbers)).toEqual([[X, B2], [X, B2]])
  })
  it('a fulfilment Shopify shows with one of the numbers only is not confirmed', async () => {
    const w = twoBoxes()
    w.fulfil.mockImplementationOnce(async input => { w.shop.get(gid(1))!.fulfillments.push({ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: input.number }] }); return { id: 'f1' } })
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', title: 'Not finished' })
  })
  it('a box whose parcel number is cancelled stops', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: '', boxes: [{ number: B2 }], cancelled: [X] })])
    expect(await scanParcel(B2, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: "This is a box of Qimati1, whose own number is cancelled. Do not send this parcel; ask the owner." })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('review I: a box number typed for another order in the list stops the scan of either number, as the parcel number does', async () => {
    for (const first of [X, B2]) {
      const w = world([shopOrder(1), shopOrder(5)], [slip(1, { number: X, boxes: [{ number: B2 }] })])
      w.stage(B2, [5])
      expect(await scanParcel(first, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: `${B2}, this parcel's other box, is also typed for Qimati5 under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.` })
      expect(w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('a cancelled box is a cancelled number', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X, cancelled: [B2] })])
    expect(await scanParcel(B2, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: 'This number was cancelled. Do not send this parcel with this slip.' })
  })
})

describe('the Shopify calls (Admin API 2026-07)', () => {
  it('createFulfillment sends `number` for one box and `numbers` for more, never both', async () => {
    const sent: unknown[] = []
    const client = { graphql: async (_: string, variables: { fulfillment: { trackingInfo: unknown } }) => { sent.push(variables.fulfillment.trackingInfo); return { fulfillmentCreate: { fulfillment: { id: 'f' }, userErrors: [] } } } }
    await createFulfillment(client as never, { fulfillmentOrderIds: ['fo'], company: 'DTDC', number: X })
    await createFulfillment(client as never, { fulfillmentOrderIds: ['fo'], company: 'DTDC', number: X, numbers: [X, B2] })
    expect(sent).toEqual([{ company: 'DTDC', number: X }, { company: 'DTDC', numbers: [X, B2] }])
  })
  it('confirmsPush without boxes reads as before; with boxes it wants exactly all the numbers', () => {
    const order = (tracking: { company: string; number: string }[]) => ({ ...shopOrder(1), fulfillments: [{ id: 'f', status: 'SUCCESS', tracking }] })
    expect(confirmsPush(order([{ company: 'DTDC', number: X }]), 'DTDC', X)).toBe('f')
    expect(confirmsPush(order([{ company: 'DTDC', number: X }, { company: 'DTDC', number: B2 }]), 'DTDC', X)).toBeNull()
    expect(confirmsPush(order([{ company: 'DTDC', number: B2 }, { company: 'DTDC', number: X }]), 'DTDC', X, [B2])).toBe('f')
    expect(confirmsPush(order([{ company: 'DTDC', number: X }]), 'DTDC', X, [B2])).toBeNull()
  })
})
