import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { gid, shopOrder, slip, world } from './helpers/scan-world'

const X = 'X1000000001', X2 = 'X1000000002'
const by = 'packing@example.test'
const kinds = (lines: { orderName: string; tone: string }[]) => lines.map(line => `${line.orderName} ${line.tone}`)

describe('a plain parcel', () => {
  it('is fulfilled on the scan, with the slip carrier and number, and recorded in Dispatch history', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const outcome = await scanParcel(` ${X.toLowerCase()} `, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'green', title: 'Fulfilled', number: X, order: 'Qimati1', fulfilled: 1 })
    expect(w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X }])
    expect(w.parcels).toMatchObject([{ tracking_number: X, carrier: 'DTDC', pushed_by: by }])
    expect(w.rows).toMatchObject([{ order_id: gid(1), status: 'fulfilled' }])
    expect(w.events.map(e => e.event)).toEqual(['dispatch.pushed']); expect(w.events[0].detail).toMatchObject({ origin: 'scan', tracking: X })
  })
  it('scanned again says it is already fulfilled and sends nothing more', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    await scanParcel(X, by, w.deps)
    const again = await scanParcel(X, by, w.deps)
    expect(again).toMatchObject({ tone: 'green', title: 'Already fulfilled' })
    expect(w.fulfil).toHaveBeenCalledTimes(1)
    expect(w.events.map(e => e.event)).toEqual(['dispatch.pushed', 'dispatch.scanned'])
  })
  it('trusts the re-read when the response is lost, and a rescan sends nothing more', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.behaviour.fulfil = 'lostResponse'
    expect((await scanParcel(X, by, w.deps)).tone).toBe('green')
    w.behaviour.fulfil = 'lands'
    expect((await scanParcel(X, by, w.deps)).title).toBe('Already fulfilled')
    expect(w.fulfil).toHaveBeenCalledTimes(1)
  })
  it('a failed fulfilment says so, leaves the row for a rescan, and the rescan finishes it', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.behaviour.fulfil = 'fails'
    const first = await scanParcel(X, by, w.deps)
    expect(first).toMatchObject({ tone: 'red', title: 'Not finished' }); expect(first.lines[0].say).toMatch(/timed out[\s\S]*scan again/)
    expect(w.rows[0].status).toBe('failed')
    w.behaviour.fulfil = 'lands'
    expect((await scanParcel(X, by, w.deps)).tone).toBe('green')
    expect(w.rows).toHaveLength(1)
  })
})

describe('refusals before anything is read from Shopify', () => {
  it('a number Loupe did not assign', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const outcome = await scanParcel('D12345678', by, w.deps)
    expect(outcome).toMatchObject({ tone: 'amber', title: 'Not a Loupe number' }); expect(outcome.say).toMatch(/type the number against the order in the list below/)
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.events).toMatchObject([{ event: 'dispatch.scanned', detail: { outcome: 'unknown' } }])
  })
  it('the slip order barcode', async () => {
    const w = world([], [])
    expect(await scanParcel('Qimati8796', by, w.deps)).toMatchObject({ tone: 'amber', say: 'That is the order barcode. Scan the tracking barcode.' })
  })
  it('a cancelled number, naming the order and the parcel it now travels with', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: '', cancelled: [X] }), slip(2, { number: X2 }, [[1, 'In progress']])])
    const outcome = await scanParcel(X, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Stop', say: 'This number was cancelled. Do not send this parcel with this slip.', order: 'Qimati1' })
    expect(outcome.lines[0].say).toBe(`It was Qimati1's number. Qimati1 now travels with Qimati2 (${X2}).`)
    expect(w.events[0].detail).toMatchObject({ outcome: 'cancelled_number' })
  })
  it('a courier the scan cannot fulfil', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X }, [], 'Tirupati')])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: expect.stringMatching(/courier is Tirupati/) })
  })
  it('a number kept after the address changed and the cancel failed', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X, error: 'Address changed, but the old number was not cancelled: DTDC down' })])
    expect((await scanParcel(X, by, w.deps)).say).toMatch(/address changed/)
  })
  it('an order staged by hand with another number', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.stage('X9999999', [1])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: expect.stringMatching(/staged in the list below with X9999999/) })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('an order on another slip that carries its own live number', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), slip(2, { number: X2 }, [[1, 'In progress']])])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: expect.stringMatching(/also on Qimati2's slip/) })
  })
})

describe('the carrying order', () => {
  it('on hold: nothing is sent and the held partner is not touched', async () => {
    const w = world([shopOrder(2, 'ON_HOLD'), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']])])
    const outcome = await scanParcel(X, by, w.deps, )
    expect(outcome).toMatchObject({ tone: 'red', title: 'Stop', order: 'Qimati2' }); expect(outcome.say).toMatch(/on hold in Shopify/)
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.releaseHolds).not.toHaveBeenCalled()
    expect(w.events[0]).toMatchObject({ event: 'dispatch.scanned', detail: { outcome: 'stop' } })
  })
  it('not fulfilled: its partners are not touched', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.behaviour.fulfil = 'fails'
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome.tone).toBe('red'); expect(outcome.lines[1].say).toMatch(/Not sent: Qimati2 was not fulfilled/)
    expect(w.releaseHolds).not.toHaveBeenCalled(); expect(w.fulfil).toHaveBeenCalledTimes(1)
  })
})

describe('a partner without a slip row', () => {
  it('is left unfulfilled and named by its number', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']])])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ orderName: 'Order 1', tone: 'amber', say: expect.stringMatching(/no slip/) })
    expect(sheet.confirm?.lines.map(line => line.kind)).toEqual(['fulfil', 'skip'])
  })
})

describe('a club parcel', () => {
  const club = () => world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
  it('asks first, then fulfils the carrying order, releases the held partner and fulfils it with the same number', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ tone: 'amber', title: 'Check, then confirm', sends: 2 })
    expect(sheet.confirm).toEqual({ number: X, lines: [{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind: 'release' }] })
    expect(sheet.lines[1].say).toMatch(/hold will be released/)
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.releaseHolds).not.toHaveBeenCalled()
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 2 })
    expect(w.calls).toEqual(['fulfil fo2', 'release fo1', 'fulfil fo1'])
    expect(w.fulfil.mock.calls.every(([input]) => input.number === X && input.company === 'DTDC')).toBe(true)
    expect(w.rows.map(row => [row.order_id, row.status])).toEqual([[gid(2), 'fulfilled'], [gid(1), 'fulfilled']])
    expect(w.events.map(e => e.event)).toEqual(['dispatch.scanned', 'dispatch.hold_releasing', 'dispatch.hold_released', 'dispatch.pushed'])
  })
  it('refuses a confirm when anything changed since the sheet', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.shop.get(gid(1))!.cancelledAt = '2026-12-07T08:00:00Z'
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Changed' }); expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('shows a cancelled partner in red and fulfils only the rest', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'IN_PROGRESS', { cancelledAt: '2026-12-07T06:00:00Z' })], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.sends).toBe(1); expect(kinds(sheet.lines)).toEqual(['Qimati2 plain', 'Qimati1 red'])
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'amber', title: 'Fulfilled', fulfilled: 1 }); expect(done.lines[1].say).toMatch(/Take its items out/)
    expect(w.fulfil).toHaveBeenCalledTimes(1)
  })
  it('a partner whose fulfilment fails after its hold was released is loud, and a rescan finishes it', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.fulfil.mockImplementationOnce(w.fulfil.getMockImplementation()!).mockImplementationOnce(async () => { throw new Error('Shopify timed out.') })
    const first = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(first.tone).toBe('red'); expect(first.lines[1].say).toMatch(/hold was released, but it was not fulfilled[\s\S]*Scan this parcel again/)
    expect(w.shop.get(gid(1))!.fulfillmentOrders[0].status).toBe('OPEN')
    const rescan = await scanParcel(X, by, w.deps)
    expect(rescan.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'already' }, { orderId: gid(1), kind: 'finish' }])
    const done = await scanParcel(X, by, w.deps, rescan.confirm)
    expect(done).toMatchObject({ tone: 'green', fulfilled: 1 })
    expect(w.releaseHolds).toHaveBeenCalledTimes(1); expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
  })
  it('does not release a hold it could not record first', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    const record = w.deps.store.record
    w.deps.store.record = async (...args) => { if (args[1] === 'dispatch.hold_releasing') throw new Error('db down'); return record(...args) }
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome.lines[1].say).toMatch(/hold of Qimati1 was not touched/); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('a hold Shopify did not release leaves the partner unsent', async () => {
    const w = club(); w.behaviour.release = 'fails'
    const sheet = await scanParcel(X, by, w.deps)
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome.lines[1].say).toMatch(/did not release the hold of Qimati1/); expect(w.fulfil).toHaveBeenCalledTimes(1)
  })
})

describe('at most one fulfilment per order per number', () => {
  it('five phones scanning a plain parcel at the same instant send one fulfilment', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => scanParcel(X, by, w.deps)))
    expect(w.fulfil).toHaveBeenCalledTimes(1)
    expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
    expect(outcomes.filter(o => o.title === 'Fulfilled')).toHaveLength(1)
    expect(w.parcels).toHaveLength(1)
  })
  it('three confirms of a club at the same instant send one fulfilment per order', async () => {
    const w = world([shopOrder(3), shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(3, { number: X }, [[1, 'HOLD'], [2, 'In progress']]), slip(1, null), slip(2, null)])
    const sheet = await scanParcel(X, by, w.deps)
    await Promise.all([0, 1, 2].map(() => scanParcel(X, by, w.deps, sheet.confirm)))
    const sent = w.fulfil.mock.calls.map(([input]) => input.fulfillmentOrderIds.join())
    expect(sent.sort()).toEqual(['fo1', 'fo2', 'fo3'])
    for (const n of [1, 2, 3]) expect(w.shop.get(gid(n))!.fulfillments).toHaveLength(1)
  })
  it('many rescans in parallel after a failed partner still send it once', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.fulfil.mockImplementationOnce(w.fulfil.getMockImplementation()!).mockImplementationOnce(async () => { throw new Error('Shopify timed out.') })
    await scanParcel(X, by, w.deps, sheet.confirm)
    const rescan = await scanParcel(X, by, w.deps)
    await Promise.all([0, 1, 2, 3].map(() => scanParcel(X, by, w.deps, rescan.confirm)))
    expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
    expect(w.fulfil).toHaveBeenCalledTimes(3) // carrying once, the partner's failed try, the partner once
  })
})

describe('the audit trail', () => {
  it('records every refusal, even when the audit write itself fails the scan still answers', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world([], [])
    w.deps.store.record = async () => { throw new Error('db down') }
    expect((await scanParcel('X5555555', by, w.deps)).title).toBe('Not a Loupe number')
    spy.mockRestore()
  })
})
