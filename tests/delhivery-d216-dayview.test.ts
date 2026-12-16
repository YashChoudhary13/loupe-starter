import { beforeEach, describe, expect, it, vi } from 'vitest'

// D216 (review 7): with DELHIVERY_PICKUP on, the Day tab shows the pickup that collects that day's parcels, the next
// working day's. The reads are pretended as in flow-dispatch-views.test.ts; only `order_flow_state` holds rows here.
const m = vi.hoisted(() => ({ graphql: vi.fn(), state: [] as { key: string; value: unknown }[], env: { delhiveryPickup: false } }))
vi.mock('server-only', () => ({}))
vi.mock('react', () => ({ cache: <T>(fn: T) => fn }))
vi.mock('@/lib/env', () => ({ serverEnv: m.env }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'views-test.myshopify.com' }; graphql = m.graphql } }))
vi.mock('@/lib/dispatch/store', () => ({ parcelRowsOf: async () => [] }))
vi.mock('@/lib/flow/alerts', () => ({ openAlerts: async () => [] }))
vi.mock('@/lib/flow/pages', () => ({ openPages: async () => [], PAGE_FIELDS: 'id' }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const builder: Record<string, unknown> = {}, within: [string, unknown[]][] = []
  for (const method of ['select', 'eq', 'in', 'gte', 'lt', 'not', 'limit']) builder[method] = (...args: unknown[]) => { if (method === 'in') within.push(args as [string, unknown[]]); return builder }
  const rows = () => (table === 'order_flow_state' ? m.state : []).filter(row => within.every(([column, values]) => values.includes((row as Record<string, unknown>)[column])))
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null })
  builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), count: 0, error: null }).then(resolve)
  return builder
} }) }))
import { daySummary } from '@/lib/flow/dispatch-views'

const mark = (day: string) => ({ key: `pickup:delhivery:${day}`, value: { by: 'delhivery-pickup', at: '2026-12-16T11:00:00.000Z', id: 900000101, count: 2 } })
const pickup = async (day: string) => (await daySummary(day, new Date('2026-12-17T09:00:00Z'))).delhivery.pickupToday
beforeEach(() => { m.graphql.mockResolvedValue({ orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } }); m.state = []; m.env.delhiveryPickup = false })

describe('review 7: the Day tab\'s Delhivery pickup is the one that collects the day\'s parcels', () => {
  it('switch on: the next working day\'s pickup (Saturday\'s is Monday\'s), not one stored under the day itself', async () => {
    m.env.delhiveryPickup = true
    m.state = [mark('2026-12-17')]
    expect(await pickup('2026-12-17')).toBe(false) // 17 Dec's own key holds the pickup of 16 Dec's parcels
    m.state = [mark('2026-12-18')]
    expect(await pickup('2026-12-17')).toBe(true)
    m.state = [mark('2026-12-21')]
    expect(await pickup('2026-12-19')).toBe(true)
  })
  it('switch off: the day\'s own mark, as before', async () => {
    m.state = [mark('2026-12-17')]
    expect(await pickup('2026-12-17')).toBe(true)
    m.state = [mark('2026-12-18')]
    expect(await pickup('2026-12-17')).toBe(false)
  })
})
