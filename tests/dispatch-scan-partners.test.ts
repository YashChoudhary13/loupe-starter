import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { by, tones, X, X2 } from './helpers/scan-case'
import type { SlipPrintRow } from '@/lib/slips/types'

it.each(['held', 'taken out'])('D222 names a staged partner %s before confirm, leaving the unset scan unchanged', async state => {
  const partner = slip(7328, null)
  if (state === 'taken out') partner.strip.takenOut = { order: 7319, number: X }
  const w = world([shopOrder(7319), shopOrder(7328, state === 'held' ? 'ON_HOLD' : 'IN_PROGRESS')],
    [slip(7319, { number: X }, [[7328, 'In progress']]), partner])
  w.stage(X, [7319, 7328])
  try {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    const stop = await scanParcel(X, by, w.deps)
    expect(stop.say).toBe('Qimati7328 is still grouped with this parcel on the Hand list. Ungroup it, then scan again.')
    expect(stop.confirm).toBeUndefined()
    expect(w.fulfil).not.toHaveBeenCalled()
    const reversed = world([...w.shop.values()], [slip(7319, { number: X }, [[7328, 'In progress']]), partner])
    reversed.stage(X, [7328, 7319])
    expect((await scanParcel(X, by, reversed.deps)).say).toBe(`Ungroup Qimati7319 on the Hand list and clear ${X} from Qimati7328, then scan again.`)
    vi.stubEnv('OWNER_CANCEL', undefined)
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.sends).toBe(1)
    expect((await scanParcel(X, by, w.deps, sheet.confirm)).fulfilled).toBe(1)
    expect(w.rows.map(row => row.status)).toEqual(['fulfilled', 'staged'])
  } finally { vi.unstubAllEnvs() }
})

it('D222 admits only the carrier after staff ungroup the excluded order and rescan', async () => {
  const w = world([shopOrder(7319), shopOrder(7328, 'ON_HOLD')],
    [slip(7319, { number: X }, [[7328, 'In progress']]), slip(7328, null)])
  w.stage(X, [7319, 7328])
  w.deps.store.claimTracking = async ({ item, requestId, now, members }) => {
    expect(members).toEqual([gid(7319)])
    return await w.deps.store.claim(item!.id, requestId!, now) ? 'claimed' : 'busy'
  }
  vi.stubEnv('OWNER_CANCEL', 'on')
  try {
    expect((await scanParcel(X, by, w.deps)).say).toContain('Ungroup')
    w.rows.pop()
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.sends).toBe(1)
    expect((await scanParcel(X, by, w.deps, sheet.confirm)).fulfilled).toBe(1)
    expect(w.fulfil).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllEnvs() }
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
