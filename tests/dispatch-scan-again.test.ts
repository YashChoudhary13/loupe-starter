import { describe, expect, it } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { updateFulfilmentTracking } from '@/lib/shopify/dispatch-orders'
import { gid, KEY, rider, shopOrder, slip, world } from './helpers/scan-world'
import { by, X } from './helpers/scan-case'

/** R5.6 at the scan (D199): a parcel that came back goes again on its re-send's number. Invented orders only. */
const R1 = 'X3000000003', R2 = 'X3000000004'
const went = (n: number, number = X) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', closed: true, fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
const resentSlip = (resent = [{ number: R1, at: '2026-12-08T05:00:00Z', courier: 'DTDC' as const, addressKey: KEY }], more = {}) => slip(1, { number: X, resent, ...more })

describe('Send again at the scan (R5.6)', () => {
  it('replaces the number on the fulfilment it left with, writes no Dispatch row, and counts as sent again', async () => {
    const w = world([went(1)], [resentSlip()])
    expect(await scanParcel(R1, by, w.deps)).toMatchObject({ tone: 'green', title: 'Sent again', number: R1, order: 'Qimati1', fulfilled: 1, say: 'Done. Put it with the DTDC parcels.', lines: [{ orderName: 'Qimati1', tone: 'green', say: `Sent again with DTDC ${R1}.` }] })
    expect(w.updateTracking.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentId: 'f1', company: 'DTDC', number: R1 }])
    expect(w.shop.get(gid(1))!.fulfillments).toEqual([{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: R1 }] }])
    expect(w.fulfil).not.toHaveBeenCalled()
    expect([w.parcels, w.rows]).toEqual([[], []])
    expect(w.events).toMatchObject([{ entity_id: null, event: 'dispatch.sent_again', detail: { origin: 'scan', tracking: R1, carrier: 'DTDC', was: [X], orders: [{ order: 'Qimati1', kind: 'fulfil', status: 'fulfilled' }] } }])
    // Scanned again: nothing more to do.
    expect(await scanParcel(R1, by, w.deps)).toMatchObject({ tone: 'green', title: 'Already fulfilled' })
    expect(w.updateTracking).toHaveBeenCalledTimes(1)
  })
  it('the other orders that left in the parcel go again with it, after a confirm, the carrying order first', async () => {
    const w = world([went(1), went(3), went(4, 'X1099999999')], [resentSlip(), rider(3, 1, X), rider(4, 1, 'X1099999999')])
    const asked = await scanParcel(R1, by, w.deps)
    expect(asked).toMatchObject({ tone: 'amber', title: 'Confirm', sends: 2, lines: [{ orderName: 'Qimati1', say: 'Qimati1 will be sent again with this number.' }, { orderName: 'Qimati3', say: 'Qimati3 will be sent again with this number.' }] })
    expect(w.updateTracking).not.toHaveBeenCalled()
    expect(await scanParcel(R1, by, w.deps, asked.confirm)).toMatchObject({ title: 'Sent again', fulfilled: 2 })
    expect(w.calls).toEqual(['update f1', 'update f3'])
  })
  it('stops, and sends nothing, on an older re-send, a changed address, or a cancelled order', async () => {
    const two = [{ number: R1, at: '2026-12-08T05:00:00Z', courier: 'DTDC' as const, addressKey: KEY }, { number: R2, at: '2026-12-08T09:00:00Z', courier: 'DTDC' as const, addressKey: KEY }]
    for (const [orders, row, code, say] of [
      [[went(1)], resentSlip(two), R1, `This number was replaced by ${R2}. Do not send this parcel with this slip.`],
      [[went(1)], resentSlip([{ ...two[0], addressKey: 'another address' }]), R1, "Qimati1's address changed after this slip printed. Do not send this parcel; ask the owner to press Send again."],
      [[{ ...went(1), cancelledAt: '2026-12-08T06:00:00Z' }], resentSlip(), R1, 'Qimati1 is cancelled. Do not send this parcel.'],
    ] as const) {
      const w = world([...orders], [row])
      expect(await scanParcel(code, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say })
      expect(w.updateTracking).not.toHaveBeenCalled()
    }
  })
  it('review I: the old label of a parcel sent again stops, its old box too, before and after the new number is scanned', async () => {
    const B2 = 'X2000000002'
    for (const [orders, row, code] of [
      [[went(1)], resentSlip(), X],
      [[shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', closed: true, fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }, { company: 'DTDC', number: B2 }] }] })], resentSlip(undefined, { boxes: [{ number: B2 }] }), B2],
    ] as const) {
      const w = world([...orders], [row])
      expect(await scanParcel(code, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: `This parcel was sent again with ${R1}. Put its new label on it and scan that.` })
      await scanParcel(R1, by, w.deps)
      expect(await scanParcel(code, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop' })
      expect([w.fulfil.mock.calls.length, w.updateTracking.mock.calls.length]).toEqual([0, 1])
    }
    // its new number cancelled with no other behind it: never green either
    expect(await scanParcel(X, by, world([went(1)], [resentSlip(undefined, { cancelled: [R1] })]).deps)).toMatchObject({ tone: 'red', say: 'This parcel came back and its new number is cancelled. Do not send it; ask the owner.' })
  })
  it('review I: an older order that left in the parcel under R7.8 (a hold word the scan let go) goes again with it; a hold word on any other is still a take-out', async () => {
    const note = 'hold, wait for 2', carrying = slip(2, { number: X, resent: [{ number: R1, at: '2026-12-08T05:00:00Z', courier: 'DTDC' as const, addressKey: KEY }] }, [[1, 'HOLD']])
    const w = world([went(1, X), went(2)].map((o, i) => (i ? o : { ...o, note })), [carrying, slip(1, null)].map(row => ({ ...row, strip: { ...row.strip } })))
    w.shop.get(gid(1))!.fulfillments[0].id = 'f1'
    const asked = await scanParcel(R1, by, w.deps)
    expect(asked).toMatchObject({ title: 'Confirm', sends: 2 })
    expect(await scanParcel(R1, by, w.deps, asked.confirm)).toMatchObject({ tone: 'green', title: 'Sent again', fulfilled: 2 })
    const v = world([{ ...went(3), note }, went(1)], [resentSlip(), rider(3, 1, X)])
    expect((await scanParcel(R1, by, v.deps)).lines).toMatchObject([{ orderName: 'Qimati1' }, { orderName: 'Qimati3', tone: 'red', say: 'Qimati3 is on hold (note says "hold, wait for 2"). Take its items out of the parcel.' }])
  })
  it('a lost answer is settled by the re-read; a refusal says so and changes nothing else', async () => {
    const w = world([went(1)], [resentSlip()])
    w.updateTracking.mockImplementationOnce(async input => { w.shop.get(gid(1))!.fulfillments[0].tracking = [{ company: input.company, number: input.number }]; throw new Error('The connection was reset.') })
    expect(await scanParcel(R1, by, w.deps)).toMatchObject({ tone: 'green', title: 'Sent again' })
    const v = world([went(1), went(3)], [resentSlip(), rider(3, 1, X)])
    v.updateTracking.mockRejectedValueOnce(new Error('Fulfillment is not trackable.'))
    expect(await scanParcel(R1, by, v.deps, (await scanParcel(R1, by, v.deps)).confirm)).toMatchObject({ tone: 'red', title: 'Not finished', fulfilled: 0, lines: [
      { orderName: 'Qimati1', tone: 'red', say: 'Fulfillment is not trackable. Check the order in Shopify, then scan again.' },
      { orderName: 'Qimati3', tone: 'amber', say: 'Not sent: Qimati1 was not sent again first.' }] })
    expect(v.updateTracking).toHaveBeenCalledTimes(1)
  })
  it('updateFulfilmentTracking replaces the tracking and tells the customer (Admin API 2026-07)', async () => {
    const sent: unknown[] = []
    const client = { graphql: async (query: string, variables: unknown) => { sent.push(variables); expect(query).toContain('fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $tracking, notifyCustomer: true)'); return { fulfillmentTrackingInfoUpdate: { userErrors: [] } } } }
    await updateFulfilmentTracking(client as never, { fulfillmentId: 'gid://shopify/Fulfillment/1', company: 'DTDC', number: R1 })
    expect(sent).toEqual([{ id: 'gid://shopify/Fulfillment/1', tracking: { company: 'DTDC', number: R1 } }])
    const refusing = { graphql: async () => ({ fulfillmentTrackingInfoUpdate: { userErrors: [{ message: 'Fulfillment is not trackable.' }] } }) }
    await expect(updateFulfilmentTracking(refusing as never, { fulfillmentId: 'f', company: 'DTDC', number: R1 })).rejects.toThrow('Fulfillment is not trackable.')
  })
})
