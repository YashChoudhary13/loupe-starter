import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlipBatchRow } from '@/lib/slips/types'

/** D239: a person presses Print now on a batch the office print agent has. The real `clearForPrint` and `paperJobs`, with a
 * pretend store and relay. A relay job's `cancelling` lasts until the office PC itself has answered. */
type Word = { status: string; cancelling?: boolean; retrying?: boolean; ambiguous?: number }
const m = vi.hoisted(() => ({ rpc: vi.fn(), value: null as unknown, words: [] as unknown[], cancelled: [] as string[], fault: null as Error | null }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: {} }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop' } } }))
vi.mock('@/lib/supabase/server', () => {
  const query: Record<string, unknown> = { maybeSingle: async () => ({ data: { value: m.value }, error: null }) }
  for (const name of ['select', 'eq', 'upsert']) query[name] = () => query
  query.in = async (_: string, keys: string[]) => ({ data: keys.map(key => ({ key, value: m.value })), error: null })
  return { supabaseServer: () => ({ rpc: m.rpc, from: () => query }) }
})
vi.mock('@/lib/print-relay/client', async orig => ({
  ...(await orig<typeof import('@/lib/print-relay/client')>()), relayCancel: async (id: string) => { if (m.fault) throw m.fault; m.cancelled.push(id) },
  relayJob: async (id: string) => ({ id, message: '', pages: 1, ambiguous: 0, ...((m.words.length > 1 ? m.words.shift() : m.words[0]) as Word) }),
}))
import { clearForPrint, paperJobs, stopJobs } from '@/lib/slips/agent-store'
import { RelayError } from '@/lib/print-relay/client'

const batch: Pick<SlipBatchRow, 'id' | 'hands' | 'paper'> = { id: 'b', hands: [{ id: 'agent:1', at: '2026-12-24T05:00:00Z', office: true, blind: false }], paper: { state: 'waiting', note: '' } }
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); m.cancelled = []; m.fault = null; m.value = { jobs: [{ id: 'j1', pages: 1, orders: [1], sent: true }] }; m.rpc.mockResolvedValue({ data: true, error: null }) })
afterEach(() => vi.useRealTimers())
const press = async ({ running = true, of = batch, auto = false, words = [] as Word[] } = {}) => { m.words = words; const answer = clearForPrint(of, running, auto); await vi.advanceTimersByTimeAsync(40_000); return answer }
const queued: Word = { status: 'Queued' }, unanswered: Word = { status: 'Cancelled', cancelling: true }

describe('Print now', () => {
  it('waiting at the relay: stopped, the office PC says so, and the person prints', async () => {
    expect(await press({ words: [queued, unanswered, unanswered, { status: 'Cancelled', cancelling: false }] })).toBeNull(); expect(m.cancelled).toEqual(['j1'])
    expect(m.rpc).toHaveBeenCalledWith('flow_lock', expect.objectContaining({ p_key: 'agent_print:run' }))
  })
  it.each([['a queued job', queued], ['a job about to be tried again', { status: 'Failed', retrying: true }]])('%s the office PC had picked up a moment before: nothing prints a second time', async (_, before) => {
    expect(await press({ words: [before, unanswered, { status: 'Sent to printer', cancelling: false }] })).toContain('had already started')
  })
  it('the office PC does not answer: refused with the reason; pressed again, the person has decided, the ?auto window never', async () => {
    expect(await press({ words: [queued, unanswered] })).toContain('Press Print now again')
    const after = { ...batch, paper: { state: 'cancelled' as const, note: '' } }
    expect(await press({ of: after, words: [unanswered] })).toBeNull()
    expect(await press({ of: after, running: false, auto: true, words: [unanswered] })).toContain('has not answered')
  })
  it('the timed job is at work: try again in a minute, and nothing is stopped under it', async () => {
    m.rpc.mockResolvedValue({ data: false, error: null })
    expect(await press({ words: [queued] })).toContain('Try again in a minute'); expect(m.cancelled).toEqual([])
  })
  it('a batch only ever printed from a browser: no question to the relay', async () => {
    expect(await press({ running: false, of: { ...batch, hands: [] } })).toBeNull(); expect(m.cancelled).toEqual([]); expect(m.rpc).not.toHaveBeenCalled()
  })
})

it('the jobs of a batch the printer said came out', async () => {
  m.value = { jobs: [{ id: 'j1', pages: 1, orders: [1] }, { id: 'j2', pages: 1, orders: [2] }] }
  expect((await paperJobs({ id: 'b', paper: { state: 'unchecked', note: '', done: ['j1'] } })).map(job => job.orders)).toEqual([[1]])
  expect(await paperJobs({ id: 'b', paper: null })).toEqual([])
})
it('"Paper came out" with the relay not answering: the desk hears that a copy may still come', async () => {
  expect(await stopJobs('b')).toBe(true)
  m.fault = new RelayError('This job is at the printer already.', 409); expect(await stopJobs('b')).toBe(true)
  m.fault = new RelayError('The office print relay did not answer.', 502); expect(await stopJobs('b')).toBe(false)
})
