import { afterEach, expect, it, vi } from 'vitest'
import { autoFulfil } from '@/lib/dispatch/auto'
import { autoDeps } from '@/lib/dispatch/auto-store'
import { istDay } from '@/lib/flow/day'
import { supabaseServer } from '@/lib/supabase/server'
import { NOW, PICKED, PRINTED } from './helpers/auto-world'
import { shopOrder, slip, world } from './helpers/scan-world'

vi.mock('server-only', () => ({}))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
const domain = 'fixture-only.myshopify.com'
const local = process.env.DISPATCH_TEST_TWIN === 'local' && process.env.SHOPIFY_STORE_DOMAIN === domain
  && process.env.NEXT_PUBLIC_SUPABASE_URL?.startsWith('http://127.0.0.1:')

// Only the warehouse is real here, in a throwaway Postgres. External traffic is forbidden.
it.skipIf(!local)('a missed X scan passes from QC through the real dispatch claim once, even after a retry', async () => {
  vi.stubEnv('AUTO_FULFIL', 'dtdc-x:' + istDay())
  vi.stubGlobal('fetch', new Proxy(fetch, { apply(target, self, args) {
    if (!String(args[0]).startsWith('http://127.0.0.1:')) throw new Error('External call in pilot test')
    return Reflect.apply(target, self, args)
  } }))
  const db = supabaseServer(), n = 998833, number = 'X9988112222'
  const row = slip(n, { number }), order_id = row.order_id, shop_domain = domain
  const batch = await db.from('slip_batches').insert({ shop_domain, printed_by: 'pilot' }).select('id').single()
  expect(batch.error).toBeNull()
  const batch_id = batch.data!.id
  const user = await db.from('app_users').insert({ email: 'pilot@fixture.test' }).select('id').single()
  expect(user.error).toBeNull()
  const seed = { batch_id, shop_domain, order_id, order_number: n, printed_at: PRINTED }
  expect((await db.from('slip_prints').insert({ ...seed, order_name: row.order_name, strip: row.strip, mark: 'PACK', progress: 'marked' })).error).toBeNull()
  expect((await db.from('slip_pages').insert({ ...seed, created_by: 'test', kind: 'slip', state: 'printed', booked_number: number })).error).toBeNull()
  const store = autoDeps('pilot'), sim = world([shopOrder(n)], [row])
  store.scan.readOrder = sim.deps.readOrder
  store.scan.fulfil = sim.fulfil
  store.trails = { DTDC: async () => new Map([[number, PICKED]]) }
  store.alert = vi.fn(async () => 'raised' as const)
  expect(await autoFulfil(NOW, store)).toMatchObject({ wouldFulfil: 1, fulfilled: 0, errors: 0 })
  expect(sim.fulfil).not.toHaveBeenCalled()
  const qc = { shop_domain, order_id, fingerprint: 'a'.repeat(64), status: 'passed', snapshot: {}, created_by: user.data!.id,
    checked_at: PRINTED, completed_at: '2026-12-07T11:30:00Z' }
  expect((await db.from('qc_sessions').insert(qc)).error).toBeNull()
  expect(await autoFulfil(NOW, store)).toMatchObject({ fulfilled: 1, errors: 0 })
  expect(await autoFulfil(NOW, store)).toMatchObject({ fulfilled: 0, errors: 0 })
  expect(sim.fulfil).toHaveBeenCalledTimes(1)
  expect(await store.scan.parcelRowsOf([order_id])).toMatchObject([{ status: 'fulfilled', tracking_number: number, carrier: 'DTDC' }])
})
