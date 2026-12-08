import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { by, tones, X, X2 } from './helpers/scan-case'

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
    expect(outcome).toMatchObject({ tone: 'amber', title: 'Not a Loupe number' }); expect(outcome.say).toMatch(/type the number on the Hand list/i)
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
  it('a different number typed against the carrying order under All In progress orders at the foot of the Hand list', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    w.stage('X9999999', [1])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'Qimati1 has X9999999 typed under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.' })
    expect(w.fulfil).not.toHaveBeenCalled(); expect(w.parcels).toHaveLength(1)
  })
  it('a different number typed against a partner under All In progress orders at the foot of the Hand list stops the parcel', async () => {
    const w = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), slip(1, null)])
    w.stage('X9999999', [1])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'Qimati1 has X9999999 typed under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.' })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  describe('F3: a row without a number under All In progress orders at the foot of the Hand list', () => {
    const numberless = (w: ReturnType<typeof world>, n: number, status: 'staged' | 'failed') => {
      w.stage('X0000000', [n]); Object.assign(w.parcels.at(-1)!, { tracking_number: null, carrier: 'DTDC', carrier_source: 'manual' })
      w.rows.find(row => row.order_id === `gid://shopify/Order/${n}`)!.status = status
    }
    const SAY = (n: number) => `Qimati${n} has a row without a number under All In progress orders at the foot of the Hand list. Press "Remove this row" on it there, then scan again.`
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
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: 'This number is also typed for Qimati9 under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.' })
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
