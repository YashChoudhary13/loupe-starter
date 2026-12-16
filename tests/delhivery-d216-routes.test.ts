import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookedOn, PickupDeps, PickupRequestDeps } from '@/lib/flow/morning'

// D216: the wallet cron runs the next working day's pickup beside the wallet read, the 12:00 route asks about parcels still
// in the office, and Print slips drops the manual button, each only with DELHIVERY_PICKUP=on. Stores and Delhivery are fakes.
const SECRET = 'a'.repeat(64)
const mocks = vi.hoisted(() => ({
  requests: [] as [string, number][], alerts: [] as unknown[], parcels: [] as BookedOn[], pickupDeps: vi.fn(), pickupToday: vi.fn(async () => null), env: {} as Record<string, unknown>, broken: false,
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async (input: unknown) => { mocks.alerts.push(input); return 'raised' } }))
vi.mock('@/lib/flow/morning-store', () => ({
  pickupRequestDeps: (): PickupRequestDeps => ({
    waiting: async () => { if (mocks.broken) throw new Error('The courier check could not read its rows.'); return mocks.parcels }, request: async (day, count) => { mocks.requests.push([day, count]); return { id: 900000101, existed: false, day } },
    state: async () => null, saveOnce: async () => true, alert: async () => 'raised', record: async () => {},
  }),
  pickupDeps: (booking: boolean, courier?: unknown): PickupDeps => { mocks.pickupDeps(booking, courier); return { booking, booked: async () => [], state: async () => null, alert: async () => 'raised', ...(courier ? { waiting: async () => mocks.parcels } : {}) } },
  pickupToday: mocks.pickupToday,
}))
import { POST as WALLET } from '@/app/api/cron/delhivery-wallet/route'
import { POST as PICKUP } from '@/app/api/cron/pickup-check/route'

const KEYS = ['CRON_SECRET', 'DELHIVERY_PICKUP', 'DELHIVERY_API_KEY', 'DELHIVERY_BOOKING', 'D1_CLIENT_ID', 'D1_CLIENT_SECRET', 'D1_AUTH_URL', 'D1_REALM', 'D1_CLIENT_CMS', 'D1_MCP_URL', 'D1_USER_EMAIL']
const D1 = { D1_CLIENT_ID: 'cid', D1_CLIENT_SECRET: 'cs', D1_AUTH_URL: 'https://auth.test', D1_REALM: 'r', D1_CLIENT_CMS: 'cms', D1_MCP_URL: 'https://gateway.test/mcp' }
let saved: Record<string, string | undefined> = {}
const call = (route: typeof WALLET, path: string, env: Record<string, string>) => {
  for (const key of KEYS) delete process.env[key]
  Object.assign(process.env, { CRON_SECRET: SECRET, ...env })
  return route(new Request(`https://loupe.test/api/cron/${path}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } }))
}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]))
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-16T16:30:00+05:30')) // the evening run (lead's ruling)
  mocks.requests.length = 0; mocks.alerts.length = 0; mocks.broken = false; mocks.parcels = [{ order: 10321, number: '53190000000001', day: '2026-12-16' }]
})
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); mocks.pickupDeps.mockClear(); mocks.pickupToday.mockClear()
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]
})

describe('the wallet cron books the next working day\'s pickup beside the wallet read (D216)', () => {
  it('DELHIVERY_PICKUP=on with the key: the pickup is asked for and answered under `pickup`, the wallet as before', async () => {
    const body = await (await call(WALLET, 'delhivery-wallet', { DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' })).json()
    expect(body).toMatchObject({ ok: true, balance: null, alerted: false, pickup: { day: '2026-12-17', parcels: 1, id: 900000101, existed: false } })
    expect(mocks.requests).toEqual([['2026-12-17', 1]])
  })
  it('the switch off (any value but exactly on) or no key: no pickup is asked for', async () => {
    for (const env of [{}, { DELHIVERY_PICKUP: 'ON', DELHIVERY_API_KEY: 'k' }, { DELHIVERY_PICKUP: 'true', DELHIVERY_API_KEY: 'k' }, { DELHIVERY_PICKUP: 'on' }] as Record<string, string>[]) {
      expect(await (await call(WALLET, 'delhivery-wallet', env)).json()).toMatchObject({ ok: true, pickup: { skipped: expect.stringContaining('DELHIVERY_PICKUP') } })
    }
    expect(mocks.requests).toEqual([])
  })
  it('a wallet read that fails never stops the pickup; the route still answers the failure', async () => {
    const fake = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
    const response = await call(WALLET, 'delhivery-wallet', { DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k', ...D1 })
    expect(response.status).toBe(500)
    expect(mocks.requests).toEqual([['2026-12-17', 1]])
    expect(fake).toHaveBeenCalledTimes(1) // the wallet's sign-in only: the pickup request is the fake store's
  })
  it('review 6: a failure inside the pickup step raises no_pickup:request:<today>:ERROR (kept once a day by its key), not only a log', async () => {
    mocks.broken = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const body = await (await call(WALLET, 'delhivery-wallet', { DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' })).json()
    expect(body).toMatchObject({ ok: true, pickup: { error: 'The Delhivery pickup could not be checked; it is tried again at the next run.', alert: 'raised' } })
    expect(mocks.alerts).toEqual([{ kind: 'no_pickup', key: 'no_pickup:request:2026-12-16:2026-12-17:ERROR', headline: 'The Delhivery pickup could not be checked.',
      lines: ['Loupe tries again at its next run (every 30 minutes, 08:30 to 17:00). If this repeats, check the pickups on Delhivery One.'] }])
    expect(mocks.requests).toEqual([])
  })
  it('final look 2: the ERROR key carries the day asked for, so a morning failure does not silence the evening one', async () => {
    mocks.broken = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const env = { DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' }
    vi.setSystemTime(new Date('2026-12-16T09:00:00+05:30')) // the rescue asks for today
    await call(WALLET, 'delhivery-wallet', env)
    vi.setSystemTime(new Date('2026-12-16T16:30:00+05:30')) // the evening asks for tomorrow
    await call(WALLET, 'delhivery-wallet', env)
    expect(mocks.alerts.map(alert => (alert as { key: string }).key)).toEqual(['no_pickup:request:2026-12-16:2026-12-16:ERROR', 'no_pickup:request:2026-12-16:2026-12-17:ERROR'])
  })
})

describe('the 12:00 route hands the check Delhivery\'s track only with DELHIVERY_PICKUP=on (D216)', () => {
  it('on: a Delhivery courier goes in; off: none, the manual check as before', async () => {
    expect((await call(PICKUP, 'pickup-check', { DELHIVERY_BOOKING: 'on', DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' })).status).toBe(200)
    expect(mocks.pickupDeps).toHaveBeenLastCalledWith(true, expect.objectContaining({ id: 'Delhivery', track: expect.any(Function) }))
    await call(PICKUP, 'pickup-check', { DELHIVERY_BOOKING: 'on', DELHIVERY_API_KEY: 'k' })
    expect(mocks.pickupDeps).toHaveBeenLastCalledWith(true, undefined)
  })
  it('final look 1: at 12:00 one request in all from the wallet job and the 12:00 check together; at 11:30 and 12:30 the wallet job still rescues', async () => {
    const env = { DELHIVERY_BOOKING: 'on', DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' }
    vi.setSystemTime(new Date('2026-12-17T12:00:00+05:30')) // yesterday's parcel waits, no pickup stored for today
    await Promise.all([call(WALLET, 'delhivery-wallet', env), call(PICKUP, 'pickup-check', env)])
    expect(mocks.requests).toEqual([['2026-12-17', 1]])
    for (const time of ['11:30', '12:30']) {
      mocks.requests.length = 0; vi.setSystemTime(new Date(`2026-12-17T${time}:00+05:30`))
      expect(await (await call(WALLET, 'delhivery-wallet', env)).json()).toMatchObject({ pickup: { day: '2026-12-17', parcels: 1, id: 900000101 } })
      expect(mocks.requests).toEqual([['2026-12-17', 1]])
    }
  })
  it('review 2 (C): at 12:00 with the switch on, the check runs the morning rescue first; off, it never asks Delhivery', async () => {
    vi.setSystemTime(new Date('2026-12-17T12:00:00+05:30')) // yesterday's parcel waits, no pickup stored for today
    await call(PICKUP, 'pickup-check', { DELHIVERY_BOOKING: 'on', DELHIVERY_API_KEY: 'k' })
    expect(mocks.requests).toEqual([])
    await call(PICKUP, 'pickup-check', { DELHIVERY_BOOKING: 'on', DELHIVERY_PICKUP: 'on', DELHIVERY_API_KEY: 'k' })
    expect(mocks.requests).toEqual([['2026-12-17', 1]])
  })
})
