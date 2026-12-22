import { afterEach, expect, it, vi } from 'vitest'

const PRINTED = '2026-12-22T05:30:00Z', PASSED = '2026-12-22T06:36:00Z', PICKUP = Date.parse('2026-12-22T12:00:00Z')
const rows: Record<string, unknown[]> = {}
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const query: object = new Proxy({}, { get: (_, key) => (key === 'then'
    ? (done: (answer: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(done) : () => query) })
  return query
} }) }))
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); for (const table of Object.keys(rows)) delete rows[table] })

const ready = async (extra: Record<string, unknown[]> = {}) => {
  for (const [key, value] of [['SHOPIFY_STORE_DOMAIN', 'fixture-only.myshopify.com'], ['SHOPIFY_CLIENT_ID', 'test'], ['SHOPIFY_CLIENT_SECRET', 'test'], ['SHOPIFY_API_VERSION', '2026-01']]) vi.stubEnv(key, value)
  const { istDay } = await import('@/lib/flow/day')
  vi.stubEnv('AUTO_FULFIL', `dtdc-x:${istDay()}`)
  Object.assign(rows, { qc_sessions: [{ status: 'passed', completed_at: PASSED }], slip_prints: [{ order_id: 'o1', printed_at: PRINTED }], ...extra })
  const { autoDeps } = await import('@/lib/dispatch/auto-store')
  return autoDeps('pilot').pilotReady!('o1', 'X1000000001', PICKUP)
}

it('sends a packed parcel whose missing piece is still open (owner, 22 Dec 2026)', async () => {
  expect(await ready({ qc_shortages: [{ id: 's1' }] })).toBe(true)
})
it('still waits for the packing check, a cancelled number and an earlier attempt', async () => {
  expect(await ready({ qc_sessions: [{ status: 'checking', completed_at: null }] })).toBe(false)
  expect(await ready({ number_cancels: [{ id: 'c1' }] })).toBe(false)
  expect(await ready({ dispatch_parcel_orders: [{ id: 'd1' }] })).toBe(false)
})
