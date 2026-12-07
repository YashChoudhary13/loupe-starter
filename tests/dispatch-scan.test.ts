import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import type { SlipPrintRow } from '@/lib/slips/types'

const X = 'X1000000001', X2 = 'X1000000002'
const by = 'packing@example.test'
const tones = (lines: { orderName: string; tone: string }[]) => lines.map(line => `${line.orderName} ${line.tone}`)

describe('a plain parcel', () => {
  it('is fulfilled on the scan with DTDC and the number, and recorded in Dispatch history', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const outcome = await scanParcel(` ${X.toLowerCase()} `, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'green', title: 'Fulfilled', number: X, order: 'Qimati1', fulfilled: 1, say: 'Done. Put it with the DTDC parcels.' })
    expect(w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X }])
    expect(w.parcels).toMatchObject([{ tracking_number: X, carrier: 'DTDC', pushed_by: by }])
    expect(w.rows).toMatchObject([{ order_id: gid(1), status: 'fulfilled' }])
    expect(w.events.map(e => e.event)).toEqual(['dispatch.pushed']); expect(w.events[0].detail).toMatchObject({ origin: 'scan', tracking: X })
  })
  it('a live Delhivery waybill is fulfilled the same way, with Delhivery as the company (D194, R7.1)', async () => {
    const W = '90000000000017'
    const w = world([shopOrder(1)], [slip(1, { number: W, courier: 'Delhivery' }, [], 'Delhivery')])
    expect(await scanParcel(W, by, w.deps)).toMatchObject({ tone: 'green', title: 'Fulfilled', say: 'Done. Put it with the Delhivery parcels.' })
    expect(w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'Delhivery', number: W }])
    expect(w.parcels).toMatchObject([{ tracking_number: W, carrier: 'Delhivery' }])
  })
  it('takes Delhivery from the slip, not from the shape: a 12-digit Delhivery waybill is fulfilled as Delhivery (design 2.4 point 26)', async () => {
    const W = '900000000017'
    const w = world([shopOrder(1)], [slip(1, { number: W, courier: 'Delhivery' }, [], 'Delhivery')])
    expect(await scanParcel(W, by, w.deps)).toMatchObject({ tone: 'green', title: 'Fulfilled' })
    expect(w.fulfil.mock.calls[0][0]).toMatchObject({ company: 'Delhivery', number: W })
  })
  it('stops when the courier on the slip and the number disagree, and sends nothing', async () => {
    const W = '90000000000017'
    // A row without `courier` was printed before D192 and is DTDC's: a Delhivery-shaped number on it stops.
    for (const [row, number] of [[slip(1, { number: W }), W], [slip(1, { number: W, courier: 'DTDC' }), W], [slip(1, { number: X, courier: 'Delhivery' }, [], 'Delhivery'), X]] as const) {
      const w = world([shopOrder(1)], [row])
      expect(await scanParcel(number, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: "This number does not match the courier on Qimati1's slip. Do not send this parcel; ask the owner." })
      expect(w.fulfil).not.toHaveBeenCalled(); expect(w.events).toMatchObject([{ event: 'dispatch.scanned', detail: { outcome: 'courier_mismatch' } }])
    }
  })
  it('takes DTDC from the X number even when the slip\'s courier moved', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X }, [], 'Tirupati')])
    expect((await scanParcel(X, by, w.deps)).title).toBe('Fulfilled')
    expect(w.fulfil.mock.calls[0][0].company).toBe('DTDC')
  })
  it('scanned again says it is already fulfilled and sends nothing more', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    await scanParcel(X, by, w.deps)
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'green', title: 'Already fulfilled' })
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
  it('says what to do at the table, never the list\'s "push again"', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.behaviour.fulfil = 'fails'
    const outcome = await scanParcel(X, by, w.deps)
    expect(JSON.stringify(outcome)).not.toMatch(/push again|Reload Dispatch/i)
    expect(outcome.lines[0].say).toBe('Shopify timed out. Check the order in Shopify, then scan again.')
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

describe('refusals before anything is sent', () => {
  it('a number Loupe did not assign points to the hand list', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const outcome = await scanParcel('X12345678', by, w.deps)
    expect(outcome).toMatchObject({ tone: 'amber', title: 'Not a Loupe number' }); expect(outcome.say).toMatch(/type the number against the order in the list below/i)
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.events).toMatchObject([{ event: 'dispatch.scanned', detail: { outcome: 'unknown' } }])
  })
  it('a D-series number on a slip is not fulfilled here, and is not a stop: the parcel goes as usual (R7.1)', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: 'D1017550054' })])
    expect(await scanParcel('D1017550054', by, w.deps)).toMatchObject({ tone: 'amber', title: 'Send as usual', say: 'Not fulfilled here. Send it as usual; its number goes in the hand list tomorrow.', order: 'Qimati1' })
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.parcels).toHaveLength(0)
    expect(w.events).toMatchObject([{ event: 'dispatch.scanned', detail: { outcome: 'not_x' } }])
  })
  it('an empty or short scan never reaches the slip rows whose number is empty', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), slip(2, { number: '' })])
    const live = vi.spyOn(w.deps, 'liveSlips')
    for (const code of ['', '  ', 'X1']) expect((await scanParcel(code, by, w.deps)).title).toBe('Not a tracking number')
    expect(live).not.toHaveBeenCalled(); expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('the slip order barcode', async () => {
    expect(await scanParcel('Qimati8796', by, world([], []).deps)).toMatchObject({ tone: 'amber', say: 'That is the order barcode. Scan the tracking barcode.' })
  })
  it('a cancelled number, naming the order and the parcel it now travels with', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: '', cancelled: [X] }), slip(2, { number: X2 }, [[1, 'In progress']])])
    const outcome = await scanParcel(X, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Stop', say: 'This number was cancelled. Do not send this parcel with this slip.', order: 'Qimati1' })
    expect(outcome.lines[0].say).toBe(`It was Qimati1's number. Qimati1 now travels with Qimati2 (${X2}).`)
    expect(w.events[0].detail).toMatchObject({ outcome: 'cancelled_number' })
  })
  it('two orders carrying the same live number', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), slip(2, { number: X })])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'Two orders carry this number: Qimati1 and Qimati2. Do not send this parcel; ask the owner.' })
  })
  it('a booking with an error, or an address changed since the number was booked', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X, error: 'Address changed, but the old number was not cancelled: DTDC down' })])
    expect((await scanParcel(X, by, w.deps)).say).toBe("Qimati1's address changed after the slip printed. Do not send this parcel; reprint the slip.")
    const moved = world([shopOrder(1, 'IN_PROGRESS', { shippingAddress: { ...shopOrder(1).shippingAddress!, address1: 'New shop, Johari Bazaar' } })], [slip(1, { number: X })])
    expect((await scanParcel(X, by, moved.deps)).say).toMatch(/address changed after the slip printed/)
    expect(moved.fulfil).not.toHaveBeenCalled()
  })
  it('a different number typed against the carrying order in the list below', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.stage('X9999999', [1])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'Qimati1 has X9999999 typed in the list below. Clear it there first, then scan again.' })
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.parcels).toHaveLength(1)
  })
  it('a different number typed against a partner in the list below stops the parcel', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    w.stage('X9999999', [1])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'Qimati1 has X9999999 typed in the list below. Clear it there first, then scan again.' })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  describe('F3: a row without a number in the list below', () => {
    const numberless = (w: ReturnType<typeof world>, n: number, status: 'staged' | 'failed') => {
      w.stage('X0000000', [n]); Object.assign(w.parcels.at(-1)!, { tracking_number: null, carrier: 'DTDC', carrier_source: 'manual' })
      w.rows.find(row => row.order_id === `gid://shopify/Order/${n}`)!.status = status
    }
    const SAY = (n: number) => `Qimati${n} has a row without a number in the list below. Press "Remove this row" on it there, then scan again.`
    it('a courier picked with no number on the carrying order: the stop names the one way out', async () => {
      const w = world([shopOrder(1)], [slip(1, { number: X })]); numberless(w, 1, 'staged')
      expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: SAY(1) })
      expect(w.fulfil).not.toHaveBeenCalled()
    })
    it('the tester: a partner whose refused row is still there blocks the parcel; once removed, the carrier\'s scan sends both', async () => {
      const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)]); numberless(w, 1, 'failed')
      expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: SAY(1) })
      expect(w.fulfil).not.toHaveBeenCalled()
      const row = w.rows.findIndex(item => item.order_id === 'gid://shopify/Order/1' && item.status === 'failed'); const parcel = w.parcels.findIndex(item => item.id === w.rows[row].parcel_id)
      w.rows.splice(row, 1); w.parcels.splice(parcel, 1)
      const sheet = await scanParcel(X, by, w.deps)
      expect(sheet.confirm?.lines.map(line => line.kind)).toEqual(['fulfil', 'fulfil'])
      expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
      expect(w.fulfil).toHaveBeenCalledTimes(2)
    })
  })
  it('the scanned number typed by hand against a third order stops the scan, so that row can never push it later', async () => {
    const w = world([shopOrder(1), shopOrder(9)], [slip(1, { number: X })])
    w.stage(X, [9])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'This number is also typed for Qimati9 in the list below. Clear it there first, then scan again.' })
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.parcels).toHaveLength(1)
  })
  it('an order on another slip that carries its own live number', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), slip(2, { number: X2 }, [[1, 'In progress']])])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: expect.stringMatching(/also on Qimati2's slip/) })
  })
})

describe('another slip claims an order only while its own parcel can still leave (lead, 7 Dec)', () => {
  // Order 7 printed first and named the customer's held order 8 on its slip (X2); 7 left. Days later 8's hold was lifted and
  // 8 got its own number X. Scanning X must not stop on 7's old slip.
  const sent = (n: number, number: string) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `fo${n}`, status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
  const parcels = (earlier: ReturnType<typeof shopOrder>, cancelled: string[] = []) => world([shopOrder(8), earlier], [slip(8, { number: X }), slip(7, { number: X2, cancelled }, [[8, 'HOLD']])])
  const STOP = `Qimati8 is also on Qimati7's slip, which carries ${X2}. Do not send this parcel until the owner says which parcel it is in.`
  it('the earlier order fulfilled with its own number through Loupe: the held order\'s parcel goes', async () => {
    const w = parcels(sent(7, X2))
    w.stage(X2, [7]); Object.assign(w.rows[0], { status: 'fulfilled' })
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 1 })
    expect(w.fulfil.mock.calls.map(([input]) => input.fulfillmentOrderIds)).toEqual([['fo8']])
  })
  it('the earlier order fulfilled in the Shopify app, with no Loupe row: goes too (Shopify decides)', async () => {
    const w = parcels(sent(7, X2))
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
  })
  it('the earlier order still open: still stops, in today\'s words', async () => {
    const w = parcels(shopOrder(7))
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: STOP })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('the earlier order partly sent, something still to send: still stops', async () => {
    const w = parcels(shopOrder(7, 'IN_PROGRESS', { fulfillments: [{ id: 'f7', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X2 }] }] }))
    expect((await scanParcel(X, by, w.deps)).say).toBe(STOP)
  })
  it('the earlier order cancelled, or archived: claims nothing', async () => {
    for (const earlier of [shopOrder(7, 'IN_PROGRESS', { cancelledAt: '2026-12-07T05:00:00Z' }), shopOrder(7, 'IN_PROGRESS', { closed: true })]) {
      const w = parcels(earlier)
      expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
    }
  })
  it('the earlier slip\'s number cancelled: claims nothing, and its order is not even read', async () => {
    const w = parcels(shopOrder(7), [X2])
    const read = vi.spyOn(w.deps, 'readOrder')
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
    expect(read.mock.calls.map(([id]) => id)).not.toContain(gid(7))
  })
  it('the read that decides fails: the scan fails before anything is written, never a guess', async () => {
    const w = parcels(sent(7, X2))
    const read = w.deps.readOrder
    w.deps.readOrder = async id => { if (id === gid(7)) throw new Error('Shopify did not answer.'); return read(id) }
    await expect(scanParcel(X, by, w.deps)).rejects.toThrow('Shopify did not answer.')
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.rows).toEqual([]); expect(w.events).toEqual([])
  })
  it('an earlier order Shopify no longer returns (deleted, or too old to read) claims nothing: it cannot still be in the office (review C1)', async () => {
    const w = world([shopOrder(8)], [slip(8, { number: X }), slip(7, { number: X2 }, [[8, 'HOLD']])])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
  })
  it('the same for a rider: listed on a slip whose order Shopify no longer returns, it goes with the parcel', async () => {
    const w = world([shopOrder(1), shopOrder(3)], [slip(1, { number: X }), rider(3, 1, X), slip(4, { number: X2 }, [[3, 'HOLD']])])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati3', tone: 'plain', say: 'Qimati3 will be fulfilled with this number.' })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
  })
  it('a failed read of it (Shopify down) still fails the scan with nothing written', async () => {
    const w = world([shopOrder(8)], [slip(8, { number: X }), slip(7, { number: X2 }, [[8, 'HOLD']])])
    const read = w.deps.readOrder
    w.deps.readOrder = async id => { if (id === gid(7)) throw new Error('Shopify answered 503.'); return read(id) }
    await expect(scanParcel(X, by, w.deps)).rejects.toThrow('Shopify answered 503.')
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.rows).toEqual([]); expect(w.events).toEqual([])
  })
  it('a rider listed on an earlier slip that left goes with the parcel; on one still open it stays amber', async () => {
    const left = world([shopOrder(1), shopOrder(3), sent(4, X2)], [slip(1, { number: X }), rider(3, 1, X), slip(4, { number: X2 }, [[3, 'HOLD']])])
    const sheet = await scanParcel(X, by, left.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati3', tone: 'plain', say: 'Qimati3 will be fulfilled with this number.' })
    expect(await scanParcel(X, by, left.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    const open = world([shopOrder(1), shopOrder(3), shopOrder(4)], [slip(1, { number: X }), rider(3, 1, X), slip(4, { number: X2 }, [[3, 'HOLD']])])
    expect((await scanParcel(X, by, open.deps)).lines[1]).toMatchObject({ tone: 'amber', say: expect.stringMatching(/also on Qimati4's slip/) })
  })
})

describe('the carrying order', () => {
  it('on hold: nothing is sent, partners are not touched', async () => {
    const w = world([shopOrder(2, 'ON_HOLD'), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const outcome = await scanParcel(X, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Stop', order: 'Qimati2' }); expect(outcome.say).toMatch(/on hold/)
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.events[0]).toMatchObject({ event: 'dispatch.scanned', detail: { outcome: 'stop' } })
  })
  it('held by a hold word in its note although Shopify shows it In progress', async () => {
    const w = world([shopOrder(1, 'IN_PROGRESS', { note: 'Hold, customer will call' })], [slip(1, { number: X })])
    expect((await scanParcel(X, by, w.deps)).say).toMatch(/on hold \(note says/); expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('not fulfilled: its partners are not sent', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.behaviour.fulfil = 'fails'
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome.tone).toBe('red'); expect(outcome.lines[1].say).toMatch(/Not sent: Qimati2 was not fulfilled first/)
    expect(w.fulfil).toHaveBeenCalledTimes(1)
  })
})

describe("Loupe's record against Shopify", () => {
  it('a fulfilment cancelled in Shopify Admin: the rescan says the record and Shopify disagree, and sends no partner', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const first = await scanParcel(X, by, w.deps)
    w.fulfil.mockImplementationOnce(w.fulfil.getMockImplementation()!).mockImplementationOnce(async () => { throw new Error('Shopify timed out.') })
    expect((await scanParcel(X, by, w.deps, first.confirm)).tone).toBe('red')
    // carrying fulfilled once, partner left; then Admin cancels the carrying fulfilment and marks it In progress again
    const carrying = w.shop.get(gid(2))!
    expect(carrying.fulfillments).toHaveLength(1); expect(w.rows.find(row => row.order_id === gid(2))?.status).toBe('fulfilled')
    carrying.fulfillments[0].status = 'CANCELLED'; carrying.fulfillmentOrders[0] = { ...carrying.fulfillmentOrders[0], status: 'IN_PROGRESS', canFulfil: true, remaining: 2 }
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines.map(line => line.kind)).toEqual(['fulfil', 'fulfil'])
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome.tone).toBe('red'); expect(outcome.lines[0].say).toMatch(/record says Qimati2 was fulfilled[\s\S]*Shopify does not show it/)
    expect(outcome.lines[1].say).toMatch(/Not sent: Qimati2 was not fulfilled first/)
    expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(0)
  })
  it('a carrying order fulfilled outside Loupe gets its row settled when its partner is sent', async () => {
    const outside = shopOrder(2, 'CLOSED', { fulfillments: [{ id: 'f-outside', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    outside.fulfillmentOrders[0].remaining = 0
    const w = world([outside, shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines.map(line => line.kind)).toEqual(['already', 'fulfil'])
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'green', fulfilled: 1, say: 'Done, 1 order sent. Put it with the DTDC parcels.' })
    expect(tones(done.lines)).toEqual(['Qimati2 green', 'Qimati1 green']); expect(done.lines[0].say).toMatch(/already fulfilled with this number/)
    expect(w.rows.map(row => [row.order_id, row.status, row.fulfillment_id])).toEqual([[gid(2), 'fulfilled', 'f-outside'], [gid(1), 'fulfilled', 'f-Qimati1-0']])
    expect(w.calls).toEqual(['fulfil fo1'])
  })
})

describe('riders: newer orders that joined a printed parcel (R3.3)', () => {
  it('a rider is a partner although the carrying slip never names it, and goes after one tap with the same number', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), rider(2, 1, X)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ title: 'Confirm', sends: 2 }); expect(sheet.confirm?.lines).toEqual([{ orderId: gid(1), kind: 'fulfil' }, { orderId: gid(2), kind: 'fulfil' }])
    expect(w.fulfil).not.toHaveBeenCalled()
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(w.calls).toEqual(['fulfil fo1', 'fulfil fo2'])
  })
  it('a rider goes through the same checks: on hold now, it is red and stays out; the slip did not record it, so no claim about when', async () => {
    const w = world([shopOrder(1), shopOrder(2, 'ON_HOLD')], [slip(1, { number: X }), rider(2, 1, X)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati1 plain', 'Qimati2 red']); expect(sheet.lines[1].say).toBe('Qimati2 does not go with this parcel: on hold in Shopify. If its pieces are in the box, take them out.')
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo1'])
  })
  it('a held order pointed at a new carrier after the number it rode on was cancelled: true words, red, the parcel goes (review-c)', async () => {
    // 6 rode on 5's first number, which was cancelled; it now rides on 5's new number X. 6 is newer than 5 (R7.9: stays out).
    const held = { ...rider(6, 5, X), strip: { ...rider(6, 5, X).strip, tracking: { number: '', addressKey: '', cancelled: ['X1000000009'] } } }
    const w = world([shopOrder(5), shopOrder(6, 'ON_HOLD')], [slip(5, { number: X, cancelled: ['X1000000009'] }), held])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati6', tone: 'red', say: 'Qimati6 does not go with this parcel: on hold in Shopify. If its pieces are in the box, take them out.' })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 }); expect(w.calls).toEqual(['fulfil fo5'])
  })
  it('a held order that rode on a former carrier which now rides on another order itself: the same true words (review-c)', async () => {
    // 4 carried 3 once; 4 now rides on 7's X, and its traveller 3 was pointed at 7 with it. 3 is on hold.
    const w = world([shopOrder(7), shopOrder(4), shopOrder(3, 'ON_HOLD')], [slip(7, { number: X }), rider(4, 7, X), rider(3, 7, X)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati7 plain', 'Qimati4 plain', 'Qimati3 red'])
    expect(sheet.lines[2].say).toBe('Qimati3 does not go with this parcel: on hold in Shopify. If its pieces are in the box, take them out.')
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ fulfilled: 2 }); expect(w.calls).toEqual(['fulfil fo7', 'fulfil fo4'])
  })
  it('an order both listed and riding counts once', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }, [[2, 'In progress']]), rider(2, 1, X)])
    expect((await scanParcel(X, by, w.deps)).confirm?.lines.map(line => line.orderId)).toEqual([gid(1), gid(2)])
  })
  it('a rider whose slip names another carrying order is left for the owner', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), rider(2, 5, X)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ tone: 'amber', say: expect.stringMatching(/rides on order 5's parcel/) })
  })
  it('a rider whose record cannot be read is shown, never dropped, and the parcel needs the tap', async () => {
    const odd = rider(2, 1, X); (odd.strip as unknown as { ridesOn: unknown }).ridesOn = { order: '1', number: X }
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), odd])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ title: 'Confirm', sends: 1 }); expect(sheet.lines[1]).toMatchObject({ orderName: 'Qimati2', tone: 'amber', say: expect.stringMatching(/cannot be read/) })
  })
  it('a listed partner that rides on another parcel never leaves on this number (review R1)', async () => {
    // 1 printed with X; 3 rides on X; later 4 is booked with X2 and its slip lists 1 and 3.
    const w = world([shopOrder(1), shopOrder(3), shopOrder(4)], [slip(1, { number: X }), rider(3, 1, X), slip(4, { number: X2 }, [[1, 'In progress'], [3, 'In progress']])])
    const sheet = await scanParcel(X2, by, w.deps)
    expect(sheet.lines.map(line => `${line.orderName} ${line.tone}`)).toEqual(['Qimati4 plain', 'Qimati1 amber', 'Qimati3 amber'])
    expect(sheet.lines[2].say).toMatch(/rides on order 1's parcel \(X1000000001\)/)
    await scanParcel(X2, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo4'])
  })
  it('a rider that another live slip also lists is left for the owner', async () => {
    const w = world([shopOrder(1), shopOrder(3), shopOrder(4)], [slip(1, { number: X }), rider(3, 1, X), slip(4, { number: X2 }, [[3, 'In progress']])])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ orderName: 'Qimati3', tone: 'amber', say: expect.stringMatching(/also on Qimati4's slip/) })
  })
  it('a rider still on the carrying order\'s old number is shown when the new number is scanned (review R4)', async () => {
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X2, cancelled: [X] }), rider(2, 1, X)])
    const sheet = await scanParcel(X2, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ orderName: 'Qimati2', tone: 'amber', say: expect.stringMatching(/rides on order 1's parcel \(X1000000001\)/) })
    expect(sheet.title).toBe('Confirm')
  })
  it('a carrying slip that itself records riding on another parcel stops (review R2)', async () => {
    const both = slip(1, { number: X }); (both.strip as unknown as { ridesOn: unknown }).ridesOn = { order: 5, number: X2, courier: 'dtdc' }
    expect(await scanParcel(X, by, world([shopOrder(1)], [both]).deps)).toMatchObject({ tone: 'red', say: expect.stringMatching(/rides on order 5's parcel/) })
  })
  it('a cancelled number on a rider\'s row names the order it now rides on', async () => {
    const gone = rider(2, 1, X); gone.strip.tracking = { number: '', addressKey: '', cancelled: [X2] }
    const w = world([shopOrder(1), shopOrder(2)], [slip(1, { number: X }), gone])
    const outcome = await scanParcel(X2, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', say: 'This number was cancelled. Do not send this parcel with this slip.', order: 'Qimati2' })
    expect(outcome.lines[0].say).toBe(`It was Qimati2's number. Qimati2 now travels with Qimati1 (${X}).`)
  })
})

describe('a newer order the carrying slip recorded as held, now riding on its number (review M1)', () => {
  // 7319 printed before the print queue, its slip (old style) listing the customer's newer order 7328 as HOLD. 7328's hold
  // was lifted while 7319 was still in the office, so 7328 now rides on 7319's number: its pieces are in this box.
  const office = (later: ReturnType<typeof shopOrder>, row = rider(7328, 7319, X)) => world([shopOrder(7319), later], [slip(7319, { number: X }, [[7328, 'HOLD']]), row])
  it('it goes with the parcel after the tap, as a rider', async () => {
    const w = office(shopOrder(7328))
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines).toEqual([{ orderId: gid(7319), kind: 'fulfil' }, { orderId: gid(7328), kind: 'fulfil' }])
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    expect(w.calls).toEqual(['fulfil fo7319', 'fulfil fo7328'])
  })
  it('held again: red in the rider\'s true words, and only the carrying order goes', async () => {
    const w = office(shopOrder(7328, 'ON_HOLD'))
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7328', tone: 'red', say: 'Qimati7328 does not go with this parcel: on hold in Shopify. If its pieces are in the box, take them out.' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7319'])
  })
  it('recorded HOLD with no ridesOn (today\'s live case): amber, unsent, as before', async () => {
    const w = office(shopOrder(7328), slip(7328, null))
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ tone: 'amber', say: expect.stringMatching(/newer than this parcel; it has its own slip/) })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7319'])
  })
  it('riding on another number: amber, unsent, as before', async () => {
    const w = office(shopOrder(7328), rider(7328, 7319, X2))
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ tone: 'amber', say: expect.stringMatching(/rides on order 7319's parcel \(X1000000002\)/) })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7319'])
  })
  it('an OLDER order recorded as held keeps the held-at-print path (R7.8), even riding on this number', async () => {
    const w = world([shopOrder(7319), shopOrder(7300, 'ON_HOLD')], [slip(7319, { number: X }, [[7300, 'HOLD']]), rider(7300, 7319, X)])
    expect((await scanParcel(X, by, w.deps)).confirm?.lines[1]).toEqual({ orderId: gid(7300), kind: 'release' })
  })
})

describe('an order a slip took out of the parcel (B3): never sent as a partner until its own next page', () => {
  // A later page of the carrier told the desk "take it out of this parcel"; the order's own row carries `takenOut` until
  // its own next page is written. Its pieces are in the office meanwhile, even once it is paid or its hold is lifted.
  const out = (row: SlipPrintRow, on: number): SlipPrintRow => ({ ...row, strip: { ...row.strip, takenOut: { order: on, number: X } } })
  const AMBER = (n: number) => `Qimati${n} was taken out of this parcel by a slip. Its new slip has not printed yet. Loupe leaves it unfulfilled.`
  it('a rider paid again before its page printed: amber, left; the carrier goes with the tap (repro R1)', async () => {
    const w = world([shopOrder(7321), shopOrder(7322)], [slip(7321, { number: X }), out(rider(7322, 7321, X), 7321)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7322', tone: 'amber', say: AMBER(7322) })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 }); expect(w.calls).toEqual(['fulfil fo7321'])
  })
  it('still not fully paid: today\'s red take-out line', async () => {
    const w = world([shopOrder(7321), shopOrder(7322, 'IN_PROGRESS', { financialStatus: 'PARTIALLY_PAID' })], [slip(7321, { number: X }), out(rider(7322, 7321, X), 7321)])
    expect((await scanParcel(X, by, w.deps)).lines[1]).toEqual({ orderName: 'Qimati7322', tone: 'red', say: 'Qimati7322 is no longer fully paid (partially paid). Take its items out of the parcel.' })
  })
  it('an older order held at print whose hold was lifted before its page printed: amber, left (repro H1)', async () => {
    const w = world([shopOrder(7319), shopOrder(7315, 'OPEN')], [slip(7319, { number: X }, [[7315, 'HOLD']]), out(slip(7315, null), 7319)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7315', tone: 'amber', say: AMBER(7315) })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7319'])
  })
  it('still held with a hold Loupe would release: red take-out line, nothing released', async () => {
    const w = world([shopOrder(7319), shopOrder(7315, 'ON_HOLD')], [slip(7319, { number: X }, [[7315, 'HOLD']]), out(slip(7315, null), 7319)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7315', tone: 'red', say: 'Qimati7315 does not go with this parcel: on hold in Shopify. If its pieces are in the box, take them out.' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7319']); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('held for another reason: today\'s red line', async () => {
    const w = world([shopOrder(7319), shopOrder(7315, 'ON_HOLD')], [slip(7319, { number: X }, [[7315, 'HOLD']]), out(slip(7315, null), 7319)])
    w.shop.get(gid(7315))!.fulfillmentOrders[0].holds = [{ id: 'h1', reason: 'INCORRECT_ADDRESS' }]
    expect((await scanParcel(X, by, w.deps)).lines[1]).toMatchObject({ tone: 'red', say: expect.stringMatching(/on hold in Shopify for incorrect address/) })
  })
  it('a partner the carrying slip lists, taken out: the same', async () => {
    const w = world([shopOrder(7330), shopOrder(7331)], [slip(7330, { number: X }, [[7331, 'In progress']]), out(slip(7331, null), 7330)])
    expect((await scanParcel(X, by, w.deps)).lines[1]).toEqual({ orderName: 'Qimati7331', tone: 'amber', say: AMBER(7331) })
  })
  it('once its own next page cleared the mark, it goes as today', async () => {
    const w = world([shopOrder(7321), shopOrder(7322)], [slip(7321, { number: X }), { ...rider(7322, 7321, X), strip: { ...rider(7322, 7321, X).strip, takenOut: null } }])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines[1]).toEqual({ orderId: gid(7322), kind: 'fulfil' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7321', 'fulfil fo7322'])
  })
})

describe('a listed partner whose own slip names another courier is never sent with this parcel (lead, 8 Dec)', () => {
  // A courier follows the address and a club is one person at one address, so a partner's courier differs only when
  // someone changed that one order's courier after it was listed: this parcel's number must not go out on it.
  const OWN = 'Qimati7322 has its own courier (India Post) on its slip. Loupe leaves it unfulfilled.'
  const noCourier = (row: SlipPrintRow): SlipPrintRow => { const strip = { ...row.strip }; delete strip.carrier; return { ...row, strip } }
  it('India Post on its own slip, beside a DTDC X parcel: amber, not sent; the rest goes', async () => {
    const w = world([shopOrder(7321), shopOrder(7322), shopOrder(7323)], [slip(7321, { number: X }, [[7322, 'In progress'], [7323, 'In progress']]), slip(7322, null, [], 'Speed Post'), slip(7323, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7322', tone: 'amber', say: OWN })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 }); expect(w.calls).toEqual(['fulfil fo7321', 'fulfil fo7323'])
  })
  it('the same partner riding on this parcel: sent as today', async () => {
    const riding = { ...slip(7322, null, [], 'Speed Post'), strip: { ...slip(7322, null, [], 'Speed Post').strip, ridesOn: { order: 7321, number: X, courier: 'DTDC' as const } } }
    const w = world([shopOrder(7321), shopOrder(7322)], [slip(7321, { number: X }, [[7322, 'In progress']]), riding])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines[1]).toEqual({ orderId: gid(7322), kind: 'fulfil' })
  })
  it('a HOLD slip that names no courier, brought from hold (R7.8): sent as today', async () => {
    const w = world([shopOrder(7321), shopOrder(7300, 'ON_HOLD')], [slip(7321, { number: X }, [[7300, 'HOLD']]), noCourier(slip(7300, null))])
    expect((await scanParcel(X, by, w.deps)).confirm?.lines[1]).toEqual({ orderId: gid(7300), kind: 'release' })
  })
  it('an older order still held, brought from hold, whose own HOLD slip names another courier: released and sent as today (R7.8)', async () => {
    for (const courier of ['Delhivery', 'Speed Post'] as const) {
      const w = world([shopOrder(7321), shopOrder(7300, 'ON_HOLD')], [slip(7321, { number: X }, [[7300, 'HOLD']]), slip(7300, null, [], courier)])
      const sheet = await scanParcel(X, by, w.deps)
      expect(sheet.confirm?.lines[1]).toEqual({ orderId: gid(7300), kind: 'release' })
      expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    }
  })
  it('the same older order with its hold already lifted, another courier on its own slip and no ride: amber, not sent', async () => {
    const w = world([shopOrder(7321), shopOrder(7300, 'OPEN')], [slip(7321, { number: X }, [[7300, 'HOLD']]), slip(7300, null, [], 'Speed Post')])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7300', tone: 'amber', say: 'Qimati7300 has its own courier (India Post) on its slip. Loupe leaves it unfulfilled.' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7321'])
  })
  it('D tracking beside DTDC X is one family: sent as today', async () => {
    const d = { ...slip(7322, null), strip: { ...slip(7322, null).strip, dTracking: true } }
    const w = world([shopOrder(7321), shopOrder(7322)], [slip(7321, { number: X }, [[7322, 'In progress']]), d])
    expect((await scanParcel(X, by, w.deps)).confirm?.lines[1]).toEqual({ orderId: gid(7322), kind: 'fulfil' })
  })
  it('never weakens another verdict: unpaid stays red, cancelled stays red', async () => {
    const unpaid = world([shopOrder(7321), shopOrder(7322, 'IN_PROGRESS', { financialStatus: 'PENDING' })], [slip(7321, { number: X }, [[7322, 'In progress']]), slip(7322, null, [], 'Speed Post')])
    expect((await scanParcel(X, by, unpaid.deps)).lines[1]).toMatchObject({ tone: 'red', say: expect.stringMatching(/no longer fully paid/) })
    const gone = world([shopOrder(7321), shopOrder(7322, 'IN_PROGRESS', { cancelledAt: '2026-12-08T05:00:00Z' })], [slip(7321, { number: X }, [[7322, 'In progress']]), slip(7322, null, [], 'Speed Post')])
    expect((await scanParcel(X, by, gone.deps)).lines[1]).toMatchObject({ tone: 'red', say: expect.stringMatching(/is cancelled/) })
  })
})

describe('a club parcel', () => {
  it('asks once, then fulfils the carrying order and its In-progress partner with the same number', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ tone: 'amber', title: 'Confirm', sends: 2 })
    expect(sheet.confirm).toEqual({ number: X, lines: [{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind: 'fulfil' }] })
    expect(w.fulfil).not.toHaveBeenCalled()
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 2, say: 'Done, 2 orders sent. Put it with the DTDC parcels.' })
    expect(w.calls).toEqual(['fulfil fo2', 'fulfil fo1'])
    expect(w.rows.map(row => [row.order_id, row.status])).toEqual([[gid(2), 'fulfilled'], [gid(1), 'fulfilled']])
    expect(w.events.map(e => e.event)).toEqual(['dispatch.scanned', 'dispatch.pushed'])
  })
  it('an older partner held at print and still held goes with the parcel: at the tap its hold is released, then it is fulfilled (R7.8)', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ tone: 'amber', title: 'Confirm', sends: 2, say: `Read each order, then fulfil 2 orders with ${X}.` })
    expect(sheet.lines).toEqual([{ orderName: 'Qimati2', tone: 'plain', say: 'Qimati2 will be fulfilled with this number.' }, { orderName: 'Qimati1', tone: 'plain', say: 'Was on hold. Goes with this parcel.' }])
    expect(sheet.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind: 'release' }])
    expect(w.calls).toEqual([]) // nothing is released or sent before the tap
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 2, say: 'Done, 2 orders sent. Put it with the DTDC parcels.' })
    expect(w.calls).toEqual(['fulfil fo2', 'release fo1', 'fulfil fo1']) // the carrying order first, then the release, then the partner
    expect(w.fulfil.mock.calls[1][0]).toEqual({ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X })
    expect(w.events.map(e => e.event)).toEqual(['dispatch.scanned', 'dispatch.hold_released', 'dispatch.pushed'])
    expect(w.events[1].detail).toMatchObject({ origin: 'scan', order: 'Qimati1', tracking: X, fulfillment_orders: ['fo1'] })
    expect(w.rows.map(row => [row.order_id, row.status])).toEqual([[gid(2), 'fulfilled'], [gid(1), 'fulfilled']])
  })
  it('a held partner whose hold is only a note word needs no release, only the fulfilment', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'OPEN', { note: 'hold till next order' })], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines[1].kind).toBe('release')
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(w.calls).toEqual(['fulfil fo2', 'fulfil fo1']); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('nothing is released when the carrying order is not fulfilled first', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.behaviour.fulfil = 'fails'
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Not finished', fulfilled: 0 })
    expect(outcome.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'amber', say: 'Not sent: Qimati2 was not fulfilled first.' })
    expect(w.releaseHolds).not.toHaveBeenCalled(); expect(w.shop.get(gid(1))!.fulfillmentOrders[0].status).toBe('ON_HOLD')
  })
  it('once staff lifted that hold, the partner leaves with the parcel the same way although it is not In progress', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    w.lift(1)
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind: 'lifted' }])
    expect(sheet.lines[1].say).toMatch(/hold is lifted/)
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'green', fulfilled: 2 }); expect(w.calls).toEqual(['fulfil fo2', 'fulfil fo1'])
  })
  it('a partner put on hold after the slip printed is red and stays out; the parcel can go without it', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.sends).toBe(1); expect(tones(sheet.lines)).toEqual(['Qimati2 plain', 'Qimati1 red']); expect(sheet.lines[1].say).toMatch(/put on hold after the slip printed[\s\S]*Take its items out/)
    const done = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(done).toMatchObject({ tone: 'amber', title: 'Fulfilled', fulfilled: 1 }); expect(w.calls).toEqual(['fulfil fo2'])
  })
  it('a held partner newer than the carrying order is amber and does not stop the parcel', async () => {
    const w = world([shopOrder(1), shopOrder(2, 'ON_HOLD')], [slip(1, { number: X }, [[2, 'HOLD']]), slip(2, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati1 plain', 'Qimati2 amber']); expect(sheet.sends).toBe(1)
    expect((await scanParcel(X, by, w.deps, sheet.confirm)).fulfilled).toBe(1); expect(w.calls).toEqual(['fulfil fo1'])
  })
  it('a partner at another address is amber, and one no longer fully paid is red, its items out; neither is fulfilled', async () => {
    const other = shopOrder(1, 'IN_PROGRESS', { shippingAddress: { ...shopOrder(1).shippingAddress!, zip: '302002' } })
    const w = world([shopOrder(3), other, shopOrder(2, 'IN_PROGRESS', { financialStatus: 'REFUNDED' })], [slip(3, { number: X }, [[1, 'In progress'], [2, 'In progress']]), slip(1, null), slip(2, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati3 plain', 'Qimati1 amber', 'Qimati2 red'])
    expect(sheet.lines[2].say).toBe('Qimati2 is no longer fully paid (refunded). Take its items out of the parcel.')
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo3'])
  })
  it('a partner without a slip row is named by its number and left unfulfilled', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']])])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ orderName: 'Order 1', tone: 'amber', say: expect.stringMatching(/no slip/) })
  })
  it('refuses a confirm when anything changed since it was checked', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.shop.get(gid(1))!.cancelledAt = '2026-12-07T08:00:00Z'
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'red', title: 'Changed' }); expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('a confirm cannot turn a stop into a send', async () => {
    const w = world([shopOrder(2, 'ON_HOLD'), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const forged = { number: X, lines: [{ orderId: gid(2), kind: 'fulfil' as const }, { orderId: gid(1), kind: 'release' as const }] }
    expect((await scanParcel(X, by, w.deps, forged)).title).toBe('Changed'); expect(w.fulfil).not.toHaveBeenCalled(); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('a held partner that changed between the sheet and the tap answers Changed, and nothing is released', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.shop.get(gid(1))!.financialStatus = 'REFUNDED'
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'red', title: 'Changed' })
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
})

describe('a held older partner going with the parcel: what can go wrong (R7.8)', () => {
  const club = () => world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
  const partnerFulfilments = (w: ReturnType<typeof club>) => w.shop.get(gid(1))!.fulfillments.filter(f => f.tracking.some(t => t.number === X)).length
  it('a hold for any reason but OTHER is never released: red, its items out, and only the carrying order goes (R7.8)', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    w.shop.get(gid(1))!.fulfillmentOrders[0].holds = [{ id: 'h1', reason: 'HIGH_RISK_OF_FRAUD' }]
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ title: 'Confirm', sends: 1 })
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'red', say: 'Qimati1 is on hold in Shopify for high risk of fraud. Take its items out of the parcel; ask the owner.' })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
    expect(w.calls).toEqual(['fulfil fo2']); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('a hold whose reason changed between the sheet and the tap is not released: Changed, nothing sent', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.shop.get(gid(1))!.fulfillmentOrders[0].holds = [{ id: 'h1', reason: 'INCORRECT_ADDRESS' }]
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'red', title: 'Changed' })
    expect(w.calls).toEqual([])
  })
  it('Shopify refuses the release: the line says so, nothing claims sent, and a rescan finishes it', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.behaviour.release = 'fails'
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Not finished', fulfilled: 1, say: `1 of 2 orders fulfilled with ${X}. Read each order below.` })
    expect(outcome.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'red', say: 'Shopify did not release the hold of Qimati1 (The fulfillment order is not on hold.), so nothing was sent for it. Scan this parcel again.' })
    expect(w.events.map(e => e.event)).toEqual(['dispatch.scanned', 'dispatch.hold_release_failed', 'dispatch.failed'])
    expect(w.events[1].detail).toMatchObject({ order: 'Qimati1', checked: true, error: 'The fulfillment order is not on hold.' })
    expect(w.rows.find(row => row.order_id === gid(1))).toMatchObject({ status: 'failed' })
    w.behaviour.release = 'lands'
    const again = await scanParcel(X, by, w.deps)
    expect(again.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'already' }, { orderId: gid(1), kind: 'release' }])
    expect(await scanParcel(X, by, w.deps, again.confirm)).toMatchObject({ tone: 'green', title: 'Fulfilled', fulfilled: 1 })
    expect(partnerFulfilments(w)).toBe(1); expect(w.calls).toEqual(['fulfil fo2', 'release fo1', 'release fo1', 'fulfil fo1'])
  })
  it('the release lands but its answer is lost: the re-read decides and the order goes', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.behaviour.release = 'lostResponse'
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(w.events.map(e => e.event)).toEqual(['dispatch.scanned', 'dispatch.hold_released', 'dispatch.pushed'])
    expect(w.releaseHolds).toHaveBeenCalledTimes(1); expect(partnerFulfilments(w)).toBe(1)
  })
  it('Shopify cannot be read after the release: nothing is sent for it, and a rescan finds it released and finishes it', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    const read = w.deps.readOrder, release = w.deps.releaseHolds
    let failNextRead = false // the read right after the release fails once
    w.deps.releaseHolds = async ids => { await release(ids); failNextRead = true }
    w.deps.readOrder = async id => { if (failNextRead && id === gid(1)) { failNextRead = false; throw new Error('Shopify did not answer.') } return read(id) }
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ title: 'Not finished', fulfilled: 1 })
    expect(outcome.lines[1]).toMatchObject({ tone: 'red', say: 'Loupe asked Shopify to release the hold of Qimati1 but could not check it, so nothing was sent for it. Scan this parcel again to finish it.' })
    expect(w.events[1]).toMatchObject({ event: 'dispatch.hold_release_failed', detail: { checked: false } })
    const again = await scanParcel(X, by, w.deps)
    expect(again.confirm?.lines[1]).toEqual({ orderId: gid(1), kind: 'lifted' })
    expect(await scanParcel(X, by, w.deps, again.confirm)).toMatchObject({ tone: 'green', fulfilled: 1 })
    expect(w.releaseHolds).toHaveBeenCalledTimes(1); expect(partnerFulfilments(w)).toBe(1)
  })
  it('released, then the fulfilment fails: the line says the hold was released and it was not sent; the rescan finishes it as lifted', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.fulfil.mockImplementationOnce(w.fulfil.getMockImplementation()!).mockImplementationOnce(async () => { throw new Error('Shopify timed out.') })
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Not finished', fulfilled: 1 })
    expect(outcome.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'red', say: "Qimati1's hold was released, but it was not fulfilled: Shopify timed out. Scan this parcel again to finish it." })
    const again = await scanParcel(X, by, w.deps)
    expect(again.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'already' }, { orderId: gid(1), kind: 'lifted' }])
    expect(await scanParcel(X, by, w.deps, again.confirm)).toMatchObject({ tone: 'green', fulfilled: 1 })
    expect(partnerFulfilments(w)).toBe(1); expect(w.releaseHolds).toHaveBeenCalledTimes(1)
  })
  it('released, then the fulfilment lands but its answer is lost: green, and a rescan sends nothing more', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    const real = w.fulfil.getMockImplementation()!
    w.fulfil.mockImplementationOnce(real).mockImplementationOnce(async input => { await real(input); throw new Error('The connection was reset.') })
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Already fulfilled' })
    expect(partnerFulfilments(w)).toBe(1)
  })
  it('three confirms at the same instant: one release is enough, one fulfilment per order', async () => {
    const w = club()
    const sheet = await scanParcel(X, by, w.deps)
    w.gate(3)
    await Promise.all([0, 1, 2].map(() => scanParcel(X, by, w.deps, sheet.confirm)))
    for (const n of [1, 2]) expect(w.shop.get(gid(n))!.fulfillments).toHaveLength(1)
  })
})

describe('a partner added to a parcel that already holds other rows (review of 856a092)', () => {
  it('a hand-staged parcel whose second place is taken by a sent order: the partner goes after it and is sent (S-A)', async () => {
    const w = world([shopOrder(2), shopOrder(1), shopOrder(9)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    w.stage(X, [2, 9]); Object.assign(w.rows.find(row => row.order_id === gid(9))!, { status: 'fulfilled' })
    const sheet = await scanParcel(X, by, w.deps)
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    expect(w.rows.filter(row => row.parcel_id === w.parcels[0].id).map(row => [row.order_id, row.position, row.status])).toEqual([[gid(2), 0, 'fulfilled'], [gid(9), 1, 'fulfilled'], [gid(1), 2, 'fulfilled']])
  })
  it('another scan sends the same partner first: this one says it is already fulfilled, never "typed in the list" (S-C)', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    const other = async () => { const again = await scanParcel(X, by, w.deps); await scanParcel(X, by, w.deps, again.confirm) }
    const slow = { ...w.deps, addRow: async (...args: Parameters<typeof w.deps.addRow>) => { await other(); return w.deps.addRow(...args) } }
    const outcome = await scanParcel(X, by, slow, sheet.confirm)
    expect(outcome.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'green', say: `Already fulfilled with DTDC ${X}.` })
    expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
  })
  it('a hold of another reason placed just before the release is never freed: nothing is sent for that order', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    const release = w.deps.releaseHolds
    w.deps.releaseHolds = async list => { w.shop.get(gid(1))!.fulfillmentOrders[0].holds!.push({ id: 'h9', reason: 'HIGH_RISK_OF_FRAUD' }); return release(list) }
    const outcome = await scanParcel(X, by, w.deps, sheet.confirm)
    expect(outcome).toMatchObject({ title: 'Not finished', fulfilled: 1 })
    expect(outcome.lines[1]).toEqual({ orderName: 'Qimati1', tone: 'red', say: 'Shopify did not release the hold of Qimati1, so nothing was sent for it. Scan this parcel again.' })
    expect(w.releaseHolds.mock.calls[0][0]).toEqual([{ fulfillmentOrderId: 'fo1', holdIds: ['h1'] }])
    expect(w.shop.get(gid(1))!.fulfillmentOrders[0]).toMatchObject({ status: 'ON_HOLD', holds: [{ id: 'h9', reason: 'HIGH_RISK_OF_FRAUD' }] })
    expect((await scanParcel(X, by, w.deps)).lines[1]).toMatchObject({ tone: 'red', say: expect.stringMatching(/for high risk of fraud/) })
  })
})

describe('what the held-partner rule leaves unchanged', () => {
  it('a plain parcel never releases anything', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    expect((await scanParcel(X, by, w.deps)).title).toBe('Fulfilled'); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('the carrying order held (or partly held) stops the parcel, and its held older partner is not released (R7.6)', async () => {
    const carrying = shopOrder(2, 'IN_PROGRESS', { fulfillmentOrders: [{ id: 'fo2', status: 'IN_PROGRESS', canFulfil: true, remaining: 1, locationId: 'loc1', complete: true }, { id: 'fo2b', status: 'ON_HOLD', canFulfil: false, remaining: 1, locationId: 'loc1', complete: true }] })
    const w = world([carrying, shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const outcome = await scanParcel(X, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', title: 'Stop', say: expect.stringMatching(/^Qimati2 is on hold/) })
    expect(outcome.lines).toEqual([{ orderName: 'Qimati1', tone: 'plain', say: 'Not sent: this parcel waits.' }])
    expect(w.calls).toEqual([])
  })
  it('an older partner held at print but no longer paid, at another address, or cancelled is never released or sent (R7.7)', async () => {
    const elsewhere = shopOrder(3, 'ON_HOLD', { shippingAddress: { ...shopOrder(3).shippingAddress!, zip: '302002' } })
    const w = world([shopOrder(5), shopOrder(1, 'ON_HOLD', { financialStatus: 'PARTIALLY_PAID' }), elsewhere, shopOrder(4, 'ON_HOLD', { cancelledAt: '2026-12-07T06:00:00Z' })],
      [slip(5, { number: X }, [[1, 'HOLD'], [3, 'HOLD'], [4, 'HOLD']]), slip(1, null), slip(3, null), slip(4, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati5 plain', 'Qimati1 red', 'Qimati3 amber', 'Qimati4 red']); expect(sheet.sends).toBe(1)
    await scanParcel(X, by, w.deps, sheet.confirm)
    expect(w.calls).toEqual(['fulfil fo5'])
  })
  it('a partner put on hold after the slip printed stays red and is never released (R7.9)', async () => {
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati2 plain', 'Qimati1 red'])
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo2'])
  })
  it('a held partner newer than the carrying order is not released or sent, and does not stop the parcel (R7.9)', async () => {
    const w = world([shopOrder(1), shopOrder(2, 'ON_HOLD')], [slip(1, { number: X }, [[2, 'HOLD']]), slip(2, null)])
    const sheet = await scanParcel(X, by, w.deps)
    expect(tones(sheet.lines)).toEqual(['Qimati1 plain', 'Qimati2 amber'])
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo1'])
  })
})

describe('at most one fulfilment per order per number (R7.11)', () => {
  it('five phones scanning a plain parcel at the same instant send one fulfilment', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.gate(5)
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => scanParcel(X, by, w.deps)))
    expect(w.fulfil).toHaveBeenCalledTimes(1); expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
    expect(outcomes.filter(o => o.title === 'Fulfilled')).toHaveLength(1); expect(w.parcels).toHaveLength(1)
  })
  it('three confirms of a club at the same instant send one fulfilment per order', async () => {
    const w = world([shopOrder(3), shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(3, { number: X }, [[1, 'HOLD'], [2, 'In progress']]), slip(1, null), slip(2, null)])
    w.lift(1)
    const sheet = await scanParcel(X, by, w.deps)
    await Promise.all([0, 1, 2].map(() => scanParcel(X, by, w.deps, sheet.confirm)))
    expect(w.fulfil.mock.calls.map(([input]) => input.fulfillmentOrderIds.join()).sort()).toEqual(['fo1', 'fo2', 'fo3'])
    for (const n of [1, 2, 3]) expect(w.shop.get(gid(n))!.fulfillments).toHaveLength(1)
  })
  it('rescans racing a confirm after a failed partner still send it once', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    const sheet = await scanParcel(X, by, w.deps)
    w.fulfil.mockImplementationOnce(w.fulfil.getMockImplementation()!).mockImplementationOnce(async () => { throw new Error('Shopify timed out.') })
    expect((await scanParcel(X, by, w.deps, sheet.confirm)).tone).toBe('red')
    const rescan = await scanParcel(X, by, w.deps)
    expect(rescan.confirm?.lines).toEqual([{ orderId: gid(2), kind: 'already' }, { orderId: gid(1), kind: 'fulfil' }])
    await Promise.all([0, 1, 2, 3].map(i => scanParcel(X, by, w.deps, i % 2 ? rescan.confirm : undefined)))
    expect(w.shop.get(gid(1))!.fulfillments).toHaveLength(1)
    expect(w.fulfil).toHaveBeenCalledTimes(3) // the carrying order once, the partner's failed try, the partner once
  })
})

describe('the audit trail', () => {
  it('a failed audit write never turns an answer into an error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world([], [])
    w.deps.store.record = async () => { throw new Error('db down') }
    expect((await scanParcel('X5555555', by, w.deps)).title).toBe('Not a Loupe number')
    spy.mockRestore()
  })
})
