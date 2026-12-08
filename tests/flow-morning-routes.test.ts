import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MorningDeps, PickupDeps } from '@/lib/flow/morning'

// D200: the two cron routes take CRON_SECRET and run the checks on the stores' deps (fakes here).
const SECRET = 'c'.repeat(40)
const mocks = vi.hoisted(() => ({ alert: vi.fn(async () => 'raised' as const), booking: true, morning: null as unknown as MorningDeps, operator: vi.fn(), marks: new Map<string, unknown>() }))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/env', () => ({ serverEnv: { cronSecret: 'c'.repeat(40), get delhiveryBooking() { return mocks.booking } } }))
vi.mock('@/lib/couriers', () => ({ couriers: () => ({}) }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop.example.test' } } }))
vi.mock('@/lib/flow/morning-store', () => ({
  pickupDeps: (booking: boolean): PickupDeps => ({ booking, booked: async () => [{ order: 9801, number: '53190000000001' }], state: async () => null, alert: mocks.alert }),
  supabaseMorningDeps: () => mocks.morning,
  pickupMarkDeps: { state: async (k: string) => mocks.marks.get(k) ?? null, saveOnce: async (k: string, v: unknown) => (mocks.marks.has(k) ? false : (mocks.marks.set(k, v), true)), record: async () => {} },
}))
import { POST as MORNING } from '@/app/api/cron/morning-check/route'
import { POST as PICKUP } from '@/app/api/cron/pickup-check/route'
import { markPickupBookedAction } from '@/app/(shell)/dispatch/pickup-actions'

const call = (route: typeof MORNING, path: string, secret = SECRET) => route(new Request(`https://loupe.example.test/api/cron/${path}`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T06:30:00Z')); mocks.booking = true
  mocks.morning = { slips: async () => [], orders: async () => [], printed: async () => new Map(), couriers: {}, state: async () => null, save: vi.fn(async () => {}), told: async () => [], alert: mocks.alert, stillOpen: async () => [], close: async () => {}, record: vi.fn(async () => {}) }
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

describe('cron routes of the courier checks (D200)', () => {
  it('refuse a call without the cron secret', async () => {
    expect((await call(MORNING, 'morning-check', 'x'.repeat(40))).status).toBe(401)
    expect((await call(PICKUP, 'pickup-check', 'x'.repeat(40))).status).toBe(401)
    expect(mocks.alert).not.toHaveBeenCalled()
  })
  it('pickup-check alerts at 12:00 IST with Delhivery booking on, and does nothing with it off', async () => {
    expect(await (await call(PICKUP, 'pickup-check')).json()).toMatchObject({ ok: true, day: '2026-12-08', parcels: 1, marked: false, alert: 'raised' })
    mocks.booking = false
    expect(await (await call(PICKUP, 'pickup-check')).json()).toMatchObject({ ok: true, skipped: 'Delhivery booking is off' })
    expect(mocks.alert).toHaveBeenCalledTimes(1)
  })
  it('morning-check runs, writes the day row and one event, and answers its outcome', async () => {
    const body = await (await call(MORNING, 'morning-check')).json()
    expect(body).toMatchObject({ ok: true, day: '2026-12-08', slips: 0, alerts: { raised: 0, already: 0, failed: 0 } })
    expect(mocks.morning.save).toHaveBeenCalledWith('morning:2026-12-07', { at: '2026-12-08T06:30:00.000Z', couriers: {} })
    expect(mocks.morning.record).toHaveBeenCalledTimes(1)
  })
})

describe('markPickupBookedAction (D200, R6.8)', () => {
  it('needs a signed-in operator; records who and when from the session and the server clock', async () => {
    mocks.operator.mockRejectedValueOnce(new Error('Your session has ended. Sign in again to continue.'))
    expect(await markPickupBookedAction('2026-12-08')).toEqual({ ok: false, message: 'Your session has ended. Sign in again to continue.' })
    expect(mocks.marks.size).toBe(0)
    mocks.operator.mockResolvedValue({ email: 'desk@example.test' })
    expect(await markPickupBookedAction('2026-12-08')).toEqual({ ok: true, message: 'Marked: the Delhivery pickup is booked.' })
    expect(mocks.marks.get('pickup:delhivery:2026-12-08')).toEqual({ by: 'desk@example.test', at: '2026-12-08T06:30:00.000Z' })
  })
})
