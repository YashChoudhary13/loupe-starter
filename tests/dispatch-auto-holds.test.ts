import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { autoFulfil, type AutoMode } from '@/lib/dispatch/auto'
import { NOW, OWNER, PICKED, setup } from './helpers/auto-world'
import { X } from './helpers/scan-case'
import { gid, rider, shopOrder, slip } from './helpers/scan-world'

// Printed In progress. The older order is now held, on either side of the label.
function club(carrying = 2, mode: AutoMode = 'on') {
  const other = 3 - carrying
  return setup({ mode, orders: [shopOrder(1, 'ON_HOLD'), shopOrder(2)],
    slips: [slip(carrying, { number: X }, [[other, 'In progress']]), rider(other, carrying, X)], trails: { [X]: PICKED } })
}

describe('D217: an older order held after print', () => {
  it('the older partner goes despite its mark and notice, released by the engine after the carrier goes', async () => {
    const s = club()
    s.deps.guard = async () => ({ held: [gid(1)], kept: [] })
    s.deps.holds = async () => [{ fulfillmentOrder: 'fo1', at: '2026-12-07T10:50:00Z' }]
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2, skipped: 0 })
    expect(s.w.calls).toEqual(['fulfil fo2', 'release fo1', 'fulfil fo1'])
    expect(s.w.releaseHolds.mock.calls).toEqual([[[{ fulfillmentOrderId: 'fo1', holdIds: ['h1'] }]]])
    expect(s.w.fulfil.mock.calls.map(([input]) => input.number)).toEqual([X, X])
    expect(s.w.events.filter(e => e.event === 'dispatch.hold_released').map(e => e.detail.order)).toEqual(['Qimati1'])
    expect(s.alertCalls).toEqual([])
  })
  it('a middle rider is older than the newest rider, even when both joined after the carrying slip', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2, 'ON_HOLD'), shopOrder(3)],
      slips: [slip(1, { number: X }), rider(2, 1, X), rider(3, 1, X)], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 3, skipped: 0 })
    expect(s.w.releaseHolds.mock.calls).toEqual([[[{ fulfillmentOrderId: 'fo2', holdIds: ['h1'] }]]])
    expect(s.alertCalls).toEqual([])
  })
  it.each([1, 2])('Shopify refuses the release, carrying order %i: one alert names what went and what did not', async carrying => {
    const s = club(carrying)
    s.w.behaviour.release = 'fails'
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: carrying - 1, skipped: 1, alerts: { raised: 1 } })
    expect(s.w.calls).toEqual(carrying === 1 ? ['release fo1'] : ['fulfil fo2', 'release fo1'])
    expect(s.alertCalls).toMatchObject([{ headline: expect.stringContaining(carrying === 1 ? 'Nothing was fulfilled' : 'Qimati2 was fulfilled') }])
    expect(s.alertCalls[0].lines).toEqual([expect.stringContaining('Shopify did not release the hold of Qimati1'),
      ...(carrying === 1 ? [expect.stringContaining('Qimati2: Not sent')] : []), OWNER])
  })
  it('two partners released but still unsent: each is named on its own line before the alert store cuts lines at 300 characters', async () => {
    const s = setup({ orders: [shopOrder(1, 'ON_HOLD'), shopOrder(2, 'ON_HOLD'), shopOrder(3)],
      slips: [slip(3, { number: X }), rider(1, 3, X), rider(2, 3, X)], trails: { [X]: PICKED } })
    const claim = s.w.deps.store.claim
    s.w.deps.store.claim = async (...args) => s.w.calls.length === 0 && claim(...args)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, skipped: 1, alerts: { raised: 1 } })
    expect(s.alertCalls[0].lines).toEqual([expect.stringContaining("Qimati1's hold was released"), expect.stringContaining("Qimati2's hold was released"), OWNER])
  })
  it('a missing fulfilment event cannot silence the alert for a released partner', async () => {
    const s = club(), record = s.deps.record
    s.w.deps.releaseHolds = async holds => { await s.w.releaseHolds(holds); s.w.behaviour.fulfil = 'fails' }
    s.deps.record = async (...args) => {
      if (args[0] === 'auto.fulfilled') throw new Error('Event store unavailable')
      await record(...args)
    }
    await autoFulfil(NOW, s.deps)
    expect(s.alertCalls.map(a => a.lines?.[0])).toEqual([expect.stringContaining("Qimati1's hold was released, but it was not fulfilled")])
  })
  it.each(['busy', 'failed', 'unpaid', 'edited'])('the carrier was released but the push is %s: one alert names it', async why => {
    const s = club(1)
    if (why === 'busy') s.w.deps.store.claim = async () => false
    if (why === 'failed') s.w.behaviour.fulfil = 'fails'
    if (why === 'unpaid' || why === 'edited') {
      const order = s.w.shop.get(gid(1))!
      order.lines = []; order.linesComplete = true
      s.w.deps.releaseHolds = async holds => {
        await s.w.releaseHolds(holds)
        if (why === 'unpaid') order.financialStatus = 'PARTIALLY_PAID'
        else order.lines!.push({ title: 'Added', sku: null, variantTitle: null, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })
      }
    }
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect(s.w.calls).toEqual(why === 'failed' ? ['release fo1', 'fulfil fo1'] : ['release fo1'])
    expect(s.alertCalls[0].lines?.[0]).toContain("Qimati1's hold was released, but it was not fulfilled")
  })
  it.each(['refunded', 'cancelled', 'address'])('an older held order %s just before its release: its hold is never lifted and one alert names it', async why => {
    const s = club(), order = s.w.shop.get(gid(1))!, fulfil = s.w.deps.fulfil
    // The newest order goes first; Shopify changes the older one before its hold is touched.
    s.w.deps.fulfil = async input => {
      const sent = await fulfil(input)
      if (why === 'refunded') order.financialStatus = 'REFUNDED'
      if (why === 'cancelled') order.cancelledAt = NOW.toISOString()
      if (why === 'address') order.shippingAddress = { ...order.shippingAddress!, zip: '313001' }
      return sent
    }
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, skipped: 1, alerts: { raised: 1 } })
    expect(s.w.calls).toEqual(['fulfil fo2'])
    expect(s.alertCalls[0].lines?.[0]).toContain('Qimati1')
  })
  it('the newest order was fulfilled with this number and then refunded: the older ones wait for a person, no hold is lifted', async () => {
    const s = club(), sent = { fulfillments: [{ id: 'f2', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }], fulfillmentStatus: 'FULFILLED' }
    s.w.shop.set(gid(2), shopOrder(2, 'CLOSED', { ...sent, financialStatus: 'REFUNDED' }))
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect(s.w.calls).toEqual([])
    expect(s.alertCalls[0].lines?.[0]).toContain('Qimati2 is refunded')
    // Still paid: the older one goes. Nothing left to send: no alert about the refund.
    const paid = club(); paid.w.shop.set(gid(2), shopOrder(2, 'CLOSED', sent))
    expect(await autoFulfil(NOW, paid.deps)).toMatchObject({ fulfilled: 1, skipped: 0 })
    const all = club(); all.w.shop.set(gid(2), shopOrder(2, 'CLOSED', { ...sent, financialStatus: 'REFUNDED' })); all.w.shop.set(gid(1), shopOrder(1, 'CLOSED', { ...sent, fulfillments: [{ ...sent.fulfillments[0], id: 'f1' }] }))
    expect(await autoFulfil(NOW, all.deps)).toMatchObject({ fulfilled: 0, skipped: 0, done: 1 })
    expect(all.alertCalls).toEqual([])
  })
  it.each([1, 2])('an unpaid older order, even on hold, stops the parcel for payment (carrier %i)', async carrying => {
    for (const status of ['ON_HOLD', 'IN_PROGRESS']) {
      const s = club(carrying)
      s.w.shop.set(gid(1), shopOrder(1, status, { financialStatus: 'PARTIALLY_PAID' }))
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect(s.w.calls).toEqual([])
      expect(s.alertCalls[0].lines?.[0]).toContain(carrying === 1 ? 'Qimati1 is not paid' : 'Qimati1 is no longer fully paid')
    }
  })
  it('a held carrier still stops for a changed address, an edit, a cancellation or an unreadable hold', async () => {
    for (const why of ['address', 'edited', 'cancelled', 'reason']) {
      const s = club(1), order = s.w.shop.get(gid(1))!, [row] = await s.deps.scan.liveSlips(X)
      if (why === 'address') row.strip.tracking!.addressKey = 'changed'
      if (why === 'edited') row.strip.edited = true
      if (why === 'cancelled') order.cancelledAt = NOW.toISOString()
      if (why === 'reason') order.fulfillmentOrders[0].holds = []
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect(s.alertCalls[0].lines?.[0]).toContain(why)
      expect(s.w.calls).toEqual([])
    }
  })
  it('older note and tag holds go with the parcel without a Shopify release', async () => {
    for (const carrying of [1, 2]) {
      const s = club(carrying)
      s.w.shop.set(gid(1), shopOrder(1, 'IN_PROGRESS', carrying === 1 ? { note: 'hold' } : { tags: ['hold'] }))
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2, alerts: { raised: 0 } })
      expect(s.w.releaseHolds).not.toHaveBeenCalled()
    }
  })
  it('shadow records send and both orders, writes nothing and rechecks a later hold on the newest', async () => {
    const s = club(1, 'shadow')
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ wouldFulfil: 1, fulfilled: 0 })
    expect(s.last()[X]).toMatchObject({ decision: 'would_fulfil', verdict: 'send' })
    expect(s.named('auto.would_fulfil').map(e => e.detail)).toMatchObject([{ verdict: 'send', orders: ['Qimati1', 'Qimati2'], released: ['Qimati1'] }])
    s.w.shop.set(gid(2), shopOrder(2, 'ON_HOLD'))
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, wouldFulfil: 0 })
    expect(s.last()[X]).toMatchObject({ reason: 'held' })
    expect([s.w.calls, s.w.events, s.w.parcels]).toEqual([[], [], []]); expect(s.alertCalls.map(a=>a.key)).toEqual([`left_without_scan:auto:${X}:open`, expect.stringMatching(/:held$/)])
  })
})

it.each(['carrier', 'rider', 'unread'])('rechecks the stopped %s immediately before a live hold release', async shape => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const s = club(shape === 'rider' ? 2 : 1)
    const scan = s.deps.scan, open = scan.openParcel, add = scan.addRow, read = scan.slipsByNumbers
    let changed = false
    scan.openParcel = async input => { const result = await open(input); changed = shape !== 'rider'; return result }
    scan.addRow = async (...args) => { const result = await add(...args); changed = true; return result }
    scan.slipsByNumbers = async numbers => {
      if (!changed) return read(numbers)
      if (shape === 'unread') throw new Error('unread')
      const rows = await read(numbers)
      for (const row of rows) row.strip.ownerCancel = { number: X, note: 'Porter' }
      return rows
    }
    await autoFulfil(NOW, s.deps)
    expect(changed).toBe(true)
    expect(s.w.releaseHolds).not.toHaveBeenCalled()
    expect(s.w.calls).toEqual(shape === 'rider' ? ['fulfil fo2'] : [])
  } finally { vi.unstubAllEnvs() }
})
