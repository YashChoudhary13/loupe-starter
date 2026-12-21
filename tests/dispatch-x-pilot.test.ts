import { describe, expect, it, vi } from 'vitest'
import { autoFulfil } from '@/lib/dispatch/auto'
import { BOOKED, DLV_PICKED, NOW, PICKED, setup, trail, W, WAITING, type Setup } from './helpers/auto-world'
import { X, X2 } from './helpers/scan-case'
import { shopOrder, slip } from './helpers/scan-world'

const one = () => setup({ mode: 'pilot', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
describe('one-day DTDC X pilot', () => {
  it('keeps clubs, boxes, other carriers, earlier pickups and uncertain progress on review only', async () => {
    const cases: Setup[] = [
      { orders: [shopOrder(1)], slips: [slip(1, { number: W, courier: 'Delhivery' }, [], 'Delhivery')], trails: { [W]: DLV_PICKED } },
      { orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: PICKED, [X2]: PICKED } },
      { orders: [shopOrder(2), shopOrder(1, 'ON_HOLD')], slips: [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)], trails: { [X]: PICKED } },
      { orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } },
      { orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z'], ['cancelled', '2026-12-07T11:55:00Z']) } },
      { orders: [shopOrder(1, 'IN_PROGRESS', { fulfillmentStatus: 'PARTIALLY_FULFILLED' })], slips: [slip(1, { number: X })], trails: { [X]: PICKED } },
    ]
    for (const sample of cases) {
      const s = setup({ ...sample, mode: 'pilot' })
      s.deps.pilotReady = async () => true
      await autoFulfil(NOW, s.deps)
      expect(s.w.calls).toEqual([])
    }
    const past = one()
    past.deps.pilotReady = async () => true
    await autoFulfil(new Date('2026-12-08T12:00:00Z'), past.deps)
    expect(past.w.fulfil).not.toHaveBeenCalled()
  })
  it('keeps a completed pilot send distinct from a staff scan on the next run', async () => {
    const s = one()
    s.deps.pilotReady = async () => true
    await autoFulfil(NOW, s.deps)
    await autoFulfil(NOW, s.deps)
    expect(s.named('auto.fulfilled')).toHaveLength(1)
    expect(s.named('auto.after_staff')).toHaveLength(0)
    expect(s.last()[X].decision).toBe('fulfilled')
  })
  it('requires a positive office check before a real send, and never fulfils twice', async () => {
    const s = one()
    const ready = vi.fn(async () => false)
    s.deps.pilotReady = ready
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, wouldFulfil: 1 })
    expect(s.w.fulfil).not.toHaveBeenCalled()
    expect(s.alertCalls[0].orders).toEqual([1])
    ready.mockResolvedValue(true)
    await Promise.all([autoFulfil(NOW, s.deps), autoFulfil(NOW, s.deps)])
    await autoFulfil(NOW, s.deps)
    expect(s.w.fulfil).toHaveBeenCalledTimes(1)
    expect(s.w.fulfil).toHaveBeenCalledWith({ company: 'DTDC', number: X, fulfillmentOrderIds: ['fo1'] })
  })
})
