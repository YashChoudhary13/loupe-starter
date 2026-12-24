import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** D239: a person presses Print now on a batch the office print agent has. The real `clearForPrint`, with a pretend store and relay. */
const m = vi.hoisted(() => ({ rpc: vi.fn(), value: null as unknown, statuses: [] as string[], cancelled: [] as string[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: {} }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop' } } }))
vi.mock('@/lib/supabase/server', () => {
  const query: Record<string, unknown> = {}
  for (const name of ['select', 'eq', 'upsert']) query[name] = () => query
  query.in = async (_: string, keys: string[]) => ({ data: keys.map(key => ({ key, value: m.value })), error: null })
  return { supabaseServer: () => ({ rpc: m.rpc, from: () => query }) }
})
vi.mock('@/lib/print-relay/client', async orig => ({ ...(await orig<typeof import('@/lib/print-relay/client')>()), relayCancel: async (id: string) => { m.cancelled.push(id) }, relayJob: async (id: string) => ({ id, status: m.statuses.length > 1 ? m.statuses.shift() : m.statuses[0], message: '', pages: 1, ambiguous: 0 }) }))
import { clearForPrint } from '@/lib/slips/agent-store'

const batch = { id: 'b', hands: [{ id: 'agent:1', at: '2026-12-24T05:00:00Z', office: true, blind: false }], paper: { state: 'waiting' as const, note: '' } }
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); m.cancelled = []; m.value = { jobs: [{ id: 'j1', pages: 1, orders: [1], sent: true }] }; m.rpc.mockResolvedValue({ data: true, error: null }) })
afterEach(() => vi.useRealTimers())
const press = async (running = true, of: Parameters<typeof clearForPrint>[0] = batch) => { const answer = clearForPrint(of, running); await vi.advanceTimersByTimeAsync(8_000); return answer }

it('waiting at the relay: stopped, and the person prints', async () => {
  m.statuses = ['Queued', 'Cancelled']
  expect(await press()).toBeNull(); expect(m.cancelled).toEqual(['j1'])
  expect(m.rpc).toHaveBeenCalledWith('flow_lock', expect.objectContaining({ p_key: 'agent_print:run', p_seconds: 60 }))
})
it('the office PC had picked it up a moment before: nothing prints a second time', async () => {
  m.statuses = ['Queued', 'Sent to printer']
  expect(await press()).toContain('had already started')
})
it('the timed job is at work: try again in a minute, and nothing is stopped under it', async () => {
  m.rpc.mockResolvedValue({ data: false, error: null })
  expect(await press()).toContain('Try again in a minute'); expect(m.cancelled).toEqual([])
})
it('a batch only ever printed from a browser: no question to the relay', async () => {
  expect(await press(false, { ...batch, hands: [] })).toBeNull(); expect(m.cancelled).toEqual([]); expect(m.rpc).not.toHaveBeenCalled()
})
