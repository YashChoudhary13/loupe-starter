import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilByHand, refuseByHand, type ByHandDeps } from '@/lib/dispatch/by-hand'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { gid, shopOrder, slip, world } from './helpers/scan-world'
import { wholesale } from './helpers/wholesale'
import { readDispatchOrder } from '@/lib/shopify/dispatch-orders'

/** By hand (D196, R6.5) on the scan's in-memory Dispatch + slips + Shopify: one open row per order, a claim only one
 * request wins. Invented order and tracking numbers only. */
const d = (n: number, withOrders: [number, string][] = [], mark?: SlipPrintRow['mark']): SlipPrintRow => {
  const row = slip(n, null, withOrders)
  return { ...row, mark: mark ?? row.mark, strip: { ...row.strip, dTracking: true } as SlipStrip }
}
const roll = (n: number): SlipPrintRow => ({ ...slip(n, null), strip: { ...slip(n, null).strip, roll: true } as SlipStrip })
function setup(orders: Parameters<typeof world>[0], slips: SlipPrintRow[]) {
  const w = world(orders, slips)
  const handed: string[] = []
  /** Orders with a new page waiting to print (a released hold, a changed address). */
  const pending = new Set<string>()
  const deps: ByHandDeps = {
    ...w.deps,
    waitingPages: async ids => new Set(ids.filter(id => pending.has(id))),
    fulfil: input => w.deps.fulfil(input as never),
    store: { ...w.deps.store, markHanded: async (parcelId, by) => { handed.push(`${parcelId} ${by}`); const parcel = w.parcels.find(p => p.id === parcelId)!; if (!parcel.pushed_at) Object.assign(parcel, { pushed_by: by, pushed_at: '2026-12-07T08:00:00Z' }) } },
    // The scan's parcel finder keyed on "no number" is exactly a By hand parcel.
    openParcel: async (order, by) => (await w.deps.openParcel({ number: null as never, carrier: 'By hand' as never, order, by })).parcelId,
    // By hand's own dep: the order's row in this parcel, added when missing (the world's insert places it itself).
    addRow: async (parcelId, order, by, parcelOf) => (await w.deps.addRow(parcelId, order, by, { parcelOf, tracking: 'By hand' }))?.row ?? null,
  }
  return { ...w, deps, handed, pending }
}
const byHand = () => ({ status: 'SUCCESS', tracking: [{ company: 'By hand', number: null }] })

describe('fulfilling an order by hand (R6.5)', () => {
  it('D222: refuses a stopped order and checks all members under lock before By hand', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const a = d(1, [[2, 'In progress']]), b = d(2)
      b.strip.ownerCancel = { number: 'X1234567', note: 'Porter' }
      const w = setup([shopOrder(1), shopOrder(2)], [a, b])
      const blocked = 'Qimati2: DTDC booking cancelled (Porter). Ask the owner.'
      expect((await fulfilByHand(gid(2), 'desk', w.deps, [])).say).toBe(blocked)
      expect((await fulfilByHand(gid(1), 'desk', w.deps, ['Qimati2'])).say).toBe(blocked)
      expect(w.rows).toHaveLength(0)
      delete b.strip.ownerCancel
      w.deps.store.claimTracking = vi.fn(async () => ({ blocked }))
      expect(await fulfilByHand(gid(1), 'desk', w.deps, ['Qimati2'])).toMatchObject({ fulfilled: 0, say: blocked, lines: [{ outcome: 'failed' }, { outcome: 'left' }] })
      expect(w.deps.store.claimTracking).toHaveBeenCalledWith(expect.objectContaining({ number: null, members: [gid(1), gid(2)] }))
      expect(w.fulfil).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
  it('D222: an unconfirmed By hand answer cannot close a guarded send', async () => {
    const w = setup([shopOrder(1)], [d(1)])
    w.deps.store.claimTracking = async () => 'claimed'
    w.deps.fulfil = async () => { w.shop.get(gid(1))!.fulfillments.push({ id: 'pending', ...byHand(), status: 'PENDING' }); return { id: 'pending' } }
    const finish = vi.spyOn(w.deps.store, 'finish')
    expect(await fulfilByHand(gid(1), 'desk', w.deps, [])).toMatchObject({ fulfilled: 0 })
    expect(finish.mock.calls[0][2]).toHaveProperty('error')
  })
  it('fulfils a 130-line order by hand', async () => {
    const w = setup([await readDispatchOrder(wholesale().client, '1')], [d(1)])
    expect(await fulfilByHand(gid(1), 'desk', w.deps, [])).toMatchObject({ ok: true, fulfilled: 1 })
    expect(w.fulfil).toHaveBeenCalledWith({ fulfillmentOrderIds: ['fo1'], company: 'By hand', number: null })
  })
  it('fulfils an In progress D order with company By hand and no number, records who and when, and an events row', async () => {
    const w = setup([shopOrder(9801)], [d(9801)])
    const outcome = await fulfilByHand(gid(9801), 'desk@example.test', w.deps, [])
    expect(outcome).toMatchObject({ ok: true, fulfilled: 1, say: 'Qimati9801 is fulfilled by hand. Shopify tells the customer.' })
    expect(w.fulfil).toHaveBeenCalledWith({ fulfillmentOrderIds: ['fo9801'], company: 'By hand', number: null })
    expect(w.parcels).toEqual([expect.objectContaining({ tracking_number: null, carrier: 'By hand', pushed_by: 'desk@example.test' })])
    expect(w.rows).toEqual([expect.objectContaining({ order_id: gid(9801), status: 'fulfilled' })])
    expect(w.events.at(-1)).toMatchObject({ event: 'dispatch.by_hand', detail: { order: 'Qimati9801', outcome: 'fulfilled' } })
  })
  it('a second click changes nothing and says so', async () => {
    const w = setup([shopOrder(9801)], [d(9801)])
    await fulfilByHand(gid(9801), 'desk', w.deps, [])
    const again = await fulfilByHand(gid(9801), 'desk', w.deps, [])
    expect(again).toMatchObject({ ok: true, fulfilled: 0, say: 'Qimati9801 was already fulfilled without a tracking number (By hand). Nothing changed.' })
    expect(w.fulfil).toHaveBeenCalledTimes(1)
    expect([w.parcels.length, w.rows.length]).toEqual([1, 1]) // no second parcel, no second row
  })
  it('a click after a failed one reuses the order\'s row in its By hand parcel', async () => {
    const w = setup([shopOrder(9801)], [d(9801)])
    w.behaviour.fulfil = 'fails'
    expect(await fulfilByHand(gid(9801), 'desk', w.deps, [])).toMatchObject({ ok: false, fulfilled: 0 })
    w.behaviour.fulfil = 'lands'
    expect(await fulfilByHand(gid(9801), 'desk', w.deps, [])).toMatchObject({ ok: true, fulfilled: 1 })
    expect(w.rows).toEqual([expect.objectContaining({ order_id: gid(9801), status: 'fulfilled' })])
    expect(w.parcels).toHaveLength(1)
  })
  it('two clicks at once fulfil once', async () => {
    const w = setup([shopOrder(9801)], [d(9801)])
    w.gate(2)
    const both = await Promise.all([fulfilByHand(gid(9801), 'a', w.deps, []), fulfilByHand(gid(9801), 'b', w.deps, [])])
    expect(w.fulfil).toHaveBeenCalledTimes(1)
    expect(both.map(item => item.fulfilled).sort()).toEqual([0, 1])
  })
  it('a lost answer: the re-read decides, and a click after it settles Loupe\'s row without calling Shopify', async () => {
    const w = setup([shopOrder(9801)], [d(9801)])
    w.behaviour.fulfil = 'lostResponse'
    expect(await fulfilByHand(gid(9801), 'desk', w.deps, [])).toMatchObject({ ok: true, fulfilled: 1 })
    const failed = setup([shopOrder(9802)], [d(9802)])
    failed.behaviour.fulfil = 'fails'
    expect(await fulfilByHand(gid(9802), 'desk', failed.deps, [])).toMatchObject({ ok: false, fulfilled: 0, say: 'Shopify timed out. Check Qimati9802 in Shopify, then try again.' })
    expect(failed.rows[0].status).toBe('failed')
    // Shopify had it after all (fulfilled in Admin by hand): the next click settles the failed row, no second fulfilment.
    const admin = failed.shop.get(gid(9802))!
    admin.fulfillments.push({ id: 'f-admin', ...byHand() })
    Object.assign(admin.fulfillmentOrders[0], { status: 'CLOSED', remaining: 0, canFulfil: false })
    expect(await fulfilByHand(gid(9802), 'desk', failed.deps, [])).toMatchObject({ ok: true, say: 'Qimati9802 was already fulfilled without a tracking number (By hand). Nothing changed.' })
    expect(failed.rows[0]).toMatchObject({ status: 'fulfilled', fulfillment_id: 'f-admin' })
    expect(failed.fulfil).toHaveBeenCalledTimes(1)
  })

  describe('refuses, with words staff act on, and sends nothing', () => {
    const cases: [string, Parameters<typeof shopOrder>, SlipPrintRow | null, RegExp][] = [
      ['not In progress (R7.12)', [9801, 'OPEN'], d(9801), /^Qimati9801 is not In progress in Shopify, so Loupe will not fulfil it\./],
      ['held in Shopify', [9801, 'ON_HOLD'], d(9801), /^Qimati9801 is on hold \(on hold in Shopify\)\. It stays in the office until staff lift the hold in Shopify\.$/],
      ['a hold word in the note', [9801, 'IN_PROGRESS', { note: 'hold for payment' }], d(9801), /^Qimati9801 is on hold \(note says/],
      ['not fully paid', [9801, 'IN_PROGRESS', { financialStatus: 'PARTIALLY_PAID' }], d(9801), /^Qimati9801 is not fully paid \(partially paid\)\. It stays in the office until it is paid\.$/],
      ['cancelled', [9801, 'IN_PROGRESS', { cancelledAt: '2026-12-07T07:00:00Z' }], d(9801), /^Qimati9801 is cancelled\. Do not send it\.$/],
      ['refunded, not cancelled (R5.2)', [9801, 'IN_PROGRESS', { financialStatus: 'REFUNDED' }], d(9801), /^Qimati9801 is refunded\. Do not send it\.$/],
      ['its X number was cancelled and its new slip has not printed', [9801], slip(9801, { number: '', cancelled: ['X1239801'] }), /^Qimati9801's number was cancelled and its new slip has not printed\. Do not send this parcel with this slip\.$/],
      ['partly fulfilled without a number', [9801, 'IN_PROGRESS', { fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [] }] }], d(9801), /^Qimati9801 is partly fulfilled without a tracking number\./],
      ['items outside the In progress part', [9801, 'IN_PROGRESS', { fulfillmentOrders: [...shopOrder(9801).fulfillmentOrders, { id: 'fo9801b', status: 'OPEN', canFulfil: true, remaining: 1, locationId: 'loc1', complete: true }] }], d(9801), /^Qimati9801 has items that are not In progress/],
      ['archived', [9801, 'IN_PROGRESS', { closed: true }], d(9801), /^Qimati9801 is archived in Shopify\./],
      ['already fulfilled with a number', [9801, 'CLOSED', { fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: 'D1239801' }] }] }], d(9801), /^Qimati9801 is already fulfilled with DTDC D1239801\. Nothing was changed\.$/],
      ['its own X number: it must be scanned', [9801], slip(9801, { number: 'X1239801' }), /^Qimati9801 has its own DTDC number X1239801\. Scan its parcel; a booked number is never fulfilled by hand\.$/],
      ['it rides on another order\'s number', [9801], { ...slip(9801, null), strip: { ...slip(9801, null).strip, ridesOn: { order: 9800, number: 'X1239800', courier: 'DTDC' } } }, /^Qimati9801 travels in Qimati9800's parcel \(X1239800\)\. Scan that parcel/],
      ['no slip from Loupe', [9801], null, /^Qimati9801 has no slip from Loupe/],
      ['a slip took it out of a parcel and its new slip has not printed (B3)', [9801], { ...d(9801), strip: { ...d(9801).strip, takenOut: { order: 9800, number: null } } }, /^Qimati9801 was taken out of Qimati9800's parcel by a slip, and its new slip has not printed yet\. Open Print slips and press Print, then try again\. If no slip prints for it, tell the owner\.$/],
      ['taken out, still riding on that parcel\'s number: the mark comes first', [9801], { ...slip(9801, null), strip: { ...slip(9801, null).strip, ridesOn: { order: 9800, number: 'X1239800', courier: 'DTDC' }, takenOut: { order: 9800, number: 'X1239800' } } }, /^Qimati9801 was taken out of Qimati9800's parcel by a slip/],
    ]
    it.each(cases)('%s', async (_, order, row, say) => {
      const w = setup([shopOrder(...order)], row ? [row] : [])
      const outcome = await fulfilByHand(gid(9801), 'desk', w.deps, [])
      expect(outcome).toMatchObject({ ok: false, fulfilled: 0, lines: [] })
      expect(outcome.say).toMatch(say)
      expect(w.fulfil).not.toHaveBeenCalled()
      expect(w.parcels).toEqual([])
      expect(w.events.at(-1)).toMatchObject({ event: 'dispatch.by_hand', detail: { outcome: 'refused' } })
    })
    it('a number typed against it in the list', async () => {
      const w = setup([shopOrder(9801)], [d(9801)])
      w.stage('D1239801', [9801])
      expect((await fulfilByHand(gid(9801), 'desk', w.deps, [])).say).toBe('Qimati9801 has D1239801 typed under All In progress orders at the foot of the Hand list. Push or clear it there instead.')
      expect(w.fulfil).not.toHaveBeenCalled()
    })
    it.each([
      ['a roll sticker', roll(9801)], ['Tirupati', slip(9801, null, [], 'Tirupati')], ['India Post', slip(9801, null, [], 'Speed Post')],
      ['International', slip(9801, null, [], 'International')], ['Delhivery printed with no booking', slip(9801, null, [], 'Delhivery')],
      ['a DTDC slip printed without a number', slip(9801, { number: '' })],
    ] as const)('only nearby D parcels go by hand (R6.5): %s types its number instead', async (_, row) => {
      const w = setup([shopOrder(9801)], [row])
      expect(await fulfilByHand(gid(9801), 'desk', w.deps, [])).toMatchObject({ ok: false, say: 'By hand is only for nearby D parcels. Type its number instead.' })
      expect(w.fulfil).not.toHaveBeenCalled()
    })
    it('a new page waiting to print (an address change, a released hold)', async () => {
      const w = setup([shopOrder(9801)], [d(9801)])
      w.pending.add(gid(9801))
      expect((await fulfilByHand(gid(9801), 'desk', w.deps, [])).say).toBe('A new page for Qimati9801 has not printed yet. Open Print slips and press Print, then try again.')
      expect(w.fulfil).not.toHaveBeenCalled()
    })
    it('the mark cleared by its new slip: fulfilled by hand as today (B3)', async () => {
      const w = setup([shopOrder(9801)], [{ ...d(9801), strip: { ...d(9801).strip, takenOut: null } }])
      expect(await fulfilByHand(gid(9801), 'desk', w.deps, [])).toMatchObject({ ok: true, fulfilled: 1 })
    })
    it('a legacy D number of its own is not a reason: it is a hand-list order', () => {
      expect(refuseByHand(shopOrder(9801), slip(9801, { number: 'D1239801' }))).toBeNull()
    })
  })

  describe('a club: the orders its slip put in its parcel (same person)', () => {
    const club = () => [d(300, [[301, 'Unfulfilled'], [302, 'HOLD']], 'CLUB'), d(301, [[300, 'Unfulfilled'], [302, 'HOLD']], 'CLUB'), d(302, [], 'CLUB + HOLD')]
    it('fulfils the travelling orders with it; a held one stays until staff lift its hold (Loupe never lifts it)', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], club())
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301'])
      expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati300', 'fulfilled'], ['Qimati301', 'fulfilled'], ['Qimati302', 'left']])
      expect(outcome.lines[2].say).toBe('Qimati302 is on hold (on hold in Shopify). Take its items out; it stays until staff lift its hold in Shopify.')
      expect(w.shop.get(gid(302))!.fulfillmentOrders[0].status).toBe('ON_HOLD')
      expect(w.calls).toEqual(['fulfil fo300', 'fulfil fo301'])
    })
    it('a travelling order a slip took out of the parcel stays, with words saying why; the parcel goes without it (B3)', async () => {
      const [carrier, partner, held] = club()
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], [carrier, { ...partner, strip: { ...partner.strip, takenOut: { order: 300, number: null } } }, held])
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, [])
      expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati300', 'fulfilled'], ['Qimati301', 'left'], ['Qimati302', 'left']])
      expect(outcome.lines[1].say).toBe('Qimati301 was taken out of this parcel by a slip, and its new slip has not printed yet. Loupe leaves it unfulfilled.')
      expect(w.calls).toEqual(['fulfil fo300'])
      expect((await fulfilByHand(gid(300), 'desk', setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], [carrier, { ...partner, strip: { ...partner.strip, takenOut: { order: 300, number: null } } }, held]).deps, ['Qimati301'])).say).toMatch(/changed since the list was read/)
    })
    it('a travelling order a slip took out and still on hold stays with its hold words; only the carrier goes (B3)', async () => {
      const [carrier, partner, held] = club()
      const w = setup([shopOrder(300), shopOrder(301, 'ON_HOLD'), shopOrder(302, 'ON_HOLD')], [carrier, { ...partner, strip: { ...partner.strip, takenOut: { order: 300, number: null } } }, held])
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, [])
      expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati300', 'fulfilled'], ['Qimati301', 'left'], ['Qimati302', 'left']])
      expect(outcome.lines[1].say).toMatch(/^Qimati301 is on hold/)
      expect(w.calls).toEqual(['fulfil fo300'])
    })
    it('a held-at-print order whose hold staff lifted waits for its In progress page; the parcel goes without it (R7.12, strictly)', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'OPEN')], club())
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301'])
      expect(outcome).toMatchObject({ ok: true, fulfilled: 2 })
      expect(outcome.lines[2]).toEqual({ orderName: 'Qimati302', outcome: 'left', say: 'Qimati302 is waiting for its "Hold -> In progress" page. Once it prints, Qimati302 is in the hand list: fulfil it there.' })
      expect(w.calls).toEqual(['fulfil fo300', 'fulfil fo301'])
      // Its page printed and marked it In progress: it is fulfilled by hand on its own, with the same company.
      Object.assign(w.shop.get(gid(302))!.fulfillmentOrders[0], { status: 'IN_PROGRESS' })
      expect(await fulfilByHand(gid(302), 'desk', w.deps, [])).toMatchObject({ ok: true, fulfilled: 1 })
      expect(w.fulfil).toHaveBeenLastCalledWith({ fulfillmentOrderIds: ['fo302'], company: 'By hand', number: null })
    })
    it('a lifted one already In progress goes with it', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302)], club())
      expect(await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301', 'Qimati302'])).toMatchObject({ ok: true, fulfilled: 3 })
    })
    it('a traveller that is only open, never held, is not fulfilled: it must be In progress', async () => {
      const w = setup([shopOrder(300), shopOrder(301, 'OPEN'), shopOrder(302, 'ON_HOLD')], club())
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, [])
      expect(outcome.lines[1]).toEqual({ orderName: 'Qimati301', outcome: 'left', say: 'Qimati301 is not In progress in Shopify. Loupe leaves it unfulfilled; ask the owner.' })
    })
    it('another person never goes (R0\'s key); nothing goes when the carrying order is not fulfilled first', async () => {
      const away = setup([shopOrder(300), shopOrder(301, 'IN_PROGRESS', { shippingAddress: { ...shopOrder(301).shippingAddress!, address1: '9 Other Road' } }), shopOrder(302, 'ON_HOLD')], club())
      expect((await fulfilByHand(gid(300), 'desk', away.deps, [])).lines[1]).toMatchObject({ orderName: 'Qimati301', outcome: 'left' })
      const flat = setup([shopOrder(300), shopOrder(301, 'IN_PROGRESS', { shippingAddress: { ...shopOrder(301).shippingAddress!, address2: 'Flat 2' } }), shopOrder(302, 'ON_HOLD')], club())
      expect((await fulfilByHand(gid(300), 'desk', flat.deps, ['Qimati301'])).lines[1]).toMatchObject({ orderName: 'Qimati301', outcome: 'fulfilled' })
      const failing = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], club())
      failing.behaviour.fulfil = 'fails'
      const outcome = await fulfilByHand(gid(300), 'desk', failing.deps, ['Qimati301'])
      expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati300', 'failed'], ['Qimati301', 'left'], ['Qimati302', 'left']])
      expect(failing.fulfil).toHaveBeenCalledTimes(1)
    })
    it('nothing is sent when the parcel changed since the list showed it', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302)], club())
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301'])
      expect(outcome).toMatchObject({ ok: false, say: 'This parcel changed since the list was read. Reload Dispatch and check it again.' })
      expect(w.fulfil).not.toHaveBeenCalled()
    })
    it('an unpaid or refunded traveller never goes; one with a new page waiting waits', async () => {
      const unpaid = setup([shopOrder(300), shopOrder(301, 'IN_PROGRESS', { financialStatus: 'PENDING' }), shopOrder(302, 'ON_HOLD')], club())
      expect((await fulfilByHand(gid(300), 'desk', unpaid.deps, [])).lines[1]).toEqual({ orderName: 'Qimati301', outcome: 'left', say: 'Qimati301 is on hold (not fully paid, pending). Take its items out; it stays until staff lift its hold in Shopify.' })
      const refunded = setup([shopOrder(300), shopOrder(301, 'IN_PROGRESS', { financialStatus: 'REFUNDED' }), shopOrder(302, 'ON_HOLD')], club())
      expect((await fulfilByHand(gid(300), 'desk', refunded.deps, [])).lines[1]).toEqual({ orderName: 'Qimati301', outcome: 'left', say: 'Qimati301 is refunded. Take its items out of the parcel.' })
      const paging = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], club())
      paging.pending.add(gid(301))
      expect((await fulfilByHand(gid(300), 'desk', paging.deps, [])).lines[1]).toMatchObject({ orderName: 'Qimati301', outcome: 'left' })
      expect(paging.calls).toEqual(['fulfil fo300'])
    })
    it('a carrier that already left does not decide the parcel: By hand sees what the hand list sees', async () => {
      // 101 and 102 both printed naming "100 HOLD"; 100 was released and its paper names them; 101 then left alone.
      const slips = [d(100, [[101, 'In progress'], [102, 'In progress']], 'CLUB'), d(101, [[100, 'HOLD']], 'CLUB'), d(102, [[100, 'HOLD'], [101, 'In progress']], 'CLUB')]
      const gone = shopOrder(101, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f101', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: 'D1000101' }] }] })
      Object.assign(gone.fulfillmentOrders[0], { remaining: 0, canFulfil: false })
      const w = setup([shopOrder(100), gone, shopOrder(102)], slips)
      const outcome = await fulfilByHand(gid(100), 'desk', w.deps, ['Qimati102'])
      expect(outcome.lines.map(line => [line.orderName, line.outcome])).toEqual([['Qimati100', 'fulfilled'], ['Qimati102', 'fulfilled']])
    })
    it('a traveller that is not a D parcel (a roll sticker) stays: the screen\'s list still agrees', async () => {
      const w = setup([shopOrder(300), shopOrder(301)], [d(300, [[301, 'Unfulfilled']], 'CLUB'), { ...roll(301), mark: 'CLUB', strip: { ...roll(301).strip, with: [{ number: 300, status: 'Unfulfilled' }] } }])
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301'])
      expect(outcome.lines).toEqual([expect.objectContaining({ orderName: 'Qimati300', outcome: 'fulfilled' }),
        { orderName: 'Qimati301', outcome: 'left', say: 'Qimati301 is not a D parcel. By hand is only for nearby D parcels. Type its number instead.' }])
      expect(w.calls).toEqual(['fulfil fo300'])
    })
    it('a traveller open in another parcel of the list is not sent; the carrying order is', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], club())
      w.stage('D1230301', [301])
      const outcome = await fulfilByHand(gid(300), 'desk', w.deps, ['Qimati301'])
      expect(outcome.lines.slice(0, 2)).toEqual([expect.objectContaining({ orderName: 'Qimati300', outcome: 'fulfilled' }),
        { orderName: 'Qimati301', outcome: 'failed', say: 'Qimati301 is in another parcel under All In progress orders at the foot of the Hand list, so nothing was sent for it. Check it there.' }])
      expect(w.calls).toEqual(['fulfil fo300'])
    })
    it('an order that is not the oldest of its slip takes no one with it', async () => {
      const w = setup([shopOrder(300), shopOrder(301), shopOrder(302, 'ON_HOLD')], club())
      expect((await fulfilByHand(gid(301), 'desk', w.deps, [])).lines.map(line => line.orderName)).toEqual(['Qimati301'])
    })
  })
})

describe('the Shopify fulfilment By hand', () => {
  it('sends company By hand with no number at all, and tells the customer (the shipped message carries the GST bill)', async () => {
    const { createFulfillment } = await import('@/lib/shopify/dispatch-orders')
    const graphql = vi.fn().mockResolvedValue({ fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/7' }, userErrors: [] } })
    await createFulfillment({ graphql } as never, { fulfillmentOrderIds: ['gid://shopify/FulfillmentOrder/1'], company: 'By hand', number: null })
    expect(graphql.mock.calls[0][1]).toEqual({ fulfillment: { notifyCustomer: true, trackingInfo: { company: 'By hand' }, lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/1' }] } })
  })
})
