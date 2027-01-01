import { describe, expect, it, vi } from 'vitest'

/** D246: what the print alarm on the Canada server reads: one cause at a time, the one to fix first, and never a write. */
const env = vi.hoisted(() => ({ printHealthToken: 'h'.repeat(64) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
const said = vi.hoisted(() => ({ tables: {} as Record<string, unknown[][]>, asked: [] as string[], batches: [] as unknown[] }))
vi.mock('@/lib/slips/agent-live', () => ({ openSlips: async () => ({ waiting: 1, ready: [7001], due: 1 }) }))
vi.mock('@/lib/slips/store', () => ({ paperBatches: async () => said.batches }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop.test' } } }))
vi.mock('@/lib/print-relay/client', () => ({ agentPrintOn: () => true, relayAutoPrint: async () => ({ on: true, by: 'clock', ready: true, paused: false, age: 2 }), relayPrinter: async (at: number) => ({ watch_seen: at - 5 }) }))
/** A pretend table: it writes down what was asked, answers the next list, and has no way to write. */
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const asked: string[] = [table]
  const query: Record<string, unknown> = { then: (done: (value: unknown) => unknown) => { said.asked.push(asked.join(' ')); return Promise.resolve({ data: said.tables[table]!.shift() ?? [], error: null }).then(done) } }
  for (const name of ['select', 'eq', 'gt', 'not', 'or', 'order', 'limit']) query[name] = (...args: unknown[]) => { asked.push(`${name}(${args.map(arg => (typeof arg === 'object' ? JSON.stringify(arg) : String(arg))).join(',')})`); return query }
  return query
} }) }))
import { GET } from '@/app/api/print-health/route'
import { printHealth, readPrintHealth, type HealthRead } from '@/lib/slips/print-health'

const now = new Date('2027-01-04T06:30:00Z'), ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
const well: HealthRead = { via: 'agent', now, word: { on: true, by: 'clock', ready: true, paused: false, age: 3 }, watchSeen: now.getTime() / 1000 - 20, ready: [], open: [], lastPrinted: null, refused: [] }
/** A batch made `made` minutes ago and handed to the office printer then, or as `hands` says. */
const batch = (made: number, slips = 5, hands: { at: string; office: boolean }[] = [{ at: ago(made), office: true }]) => ({ made: ago(made), slips, hands })
const code = (change: Partial<HealthRead>) => printHealth({ ...well, ...change }).stop?.code ?? null
const word = (change: Partial<NonNullable<HealthRead['word']>>) => ({ word: { ...well.word!, ...change } })

describe('print health', () => {
  it('names nothing on a normal day, orders waiting or not', () => {
    expect(code({})).toBeNull(); expect(code({ ready: [7001, 7002], open: [batch(3, 2)] })).toBeNull()
    expect(printHealth({ ...well, ready: [7001] })).toEqual({ via: 'agent', stop: null, ready: [7001], pc: true })
  })
  it('names each cause', () => {
    expect(code({ word: undefined })).toBe('relay')
    expect(code({ word: null })).toBe('pc'); expect(code(word({ age: 61 }))).toBe('pc')
    expect(code(word({ on: false, by: 'person' }))).toBe('off'); expect(code(word({ paused: true }))).toBe('paused'); expect(code(word({ ready: false }))).toBe('printer')
    expect(code({ watchSeen: now.getTime() / 1000 - 181 })).toBe('watch'); expect(code({ ready: null })).toBe('shopify')
    expect(code({ open: [batch(8)] })).toBe('paper')
    expect(code({ refused: ['WALLET', 'NO_SERIES_AVAILABLE'] })).toBe('series'); expect(code({ refused: ['WALLET'] })).toBe('wallet'); expect(code({ refused: ['HTTP_503'] })).toBe('courier')
  })
  it('the cause that explains the others comes first', () => {
    expect(code({ ...word({ age: 900, ready: false }), watchSeen: 0, open: [batch(20)] })).toBe('pc')
  })
  it('slips that were made but never sent are a stop too, in other words', () => {
    expect(printHealth({ ...well, open: [batch(9, 3, [])] }).stop).toMatchObject({ code: 'paper', since: ago(9), what: '3 slips are made but did not reach the office PC.' })
    expect(printHealth({ ...well, via: 'chrome', open: [batch(9, 1, [])] }).stop!.todo).toContain('Click once on the print window')
  })
  it('the time counts from the first hand-off, however often it was tried again', () => {
    expect(printHealth({ ...well, open: [batch(12, 5, [{ at: ago(12), office: true }, { at: ago(2), office: true }])] }).stop).toMatchObject({ code: 'paper', since: ago(12) })
  })
  it('a batch is no stop when a later one came out, when another computer printed it, or when it is from yesterday', () => {
    expect(code({ open: [batch(60)], lastPrinted: ago(30) })).toBeNull(); expect(code({ open: [batch(60)], lastPrinted: ago(90) })).toBe('paper')
    expect(code({ open: [batch(60, 5, [{ at: ago(60), office: false }])] })).toBeNull(); expect(code({ open: [batch(18 * 60)] })).toBeNull()
  })
  it('on the Chrome window the agent switch and its queue do not count; the PC and the printer do', () => {
    expect(code({ via: 'chrome', ...word({ on: false, paused: true }) })).toBeNull()
    expect(code({ via: 'chrome', ...word({ ready: false }) })).toBe('printer'); expect(code({ via: 'chrome', word: null })).toBe('pc')
  })
  it('every stop says what to do, with no customer in it', () => {
    for (const change of [{ word: undefined }, { word: null }, word({ on: false }), word({ paused: true }), word({ ready: false }), { watchSeen: 0 }, { ready: null }, { open: [batch(9, 1)] }, { open: [batch(9, 1, [])] }, { refused: ['NO_SERIES_AVAILABLE'] }, { refused: ['WALLET'] }, { refused: [''] }]) {
      const stop = printHealth({ ...well, ...change }).stop!
      expect(stop.what).toMatch(/\.$/); expect(stop.todo).toMatch(/\.$/)
    }
  })
})

describe('reading it', () => {
  it('asks for the refusals by the column that holds them, and counts waiting pages as waiting orders', async () => {
    said.asked = []; said.batches = []
    said.tables = { slip_batches: [[{ printed_at: ago(5), hands: [{ at: ago(5), office: false }] }, { printed_at: ago(40), hands: [{ at: ago(40), office: true }] }]], slip_pages: [[{ order_number: 7001 }, { order_number: 6990 }], [{ red_code: 'NO_SERIES_AVAILABLE' }]] }
    expect(await readPrintHealth(now)).toMatchObject({ via: 'agent', stop: { code: 'series' }, ready: [7001, 6990], pc: true })
    expect(said.asked[2]).toContain("select(red_code)"); expect(said.asked[2]).toContain('eq(red_kind,account)'); expect(said.asked[2]).toContain(`gt(red_since,${ago(2 * 1_440)})`)
  })
  it('a slip from another computer is no proof that the office printer works', async () => {
    said.batches = [{ id: 'a', printed_by: 'x', printed_at: ago(20), order_count: 4, handed_at: ago(20), handed_count: 1, hands: [{ id: 'h', at: ago(20), office: true, blind: false }], paper: null }]
    said.tables = { slip_batches: [[{ printed_at: ago(5), hands: [{ at: ago(5), office: false }] }]], slip_pages: [[], []] }
    expect((await readPrintHealth(now)).stop).toMatchObject({ code: 'paper', since: ago(20) })
  })
})

describe('GET /api/print-health', () => {
  const get = (token?: string) => GET(new Request('https://loupe.test/api/print-health', { headers: token ? { authorization: `Bearer ${token}` } : {} }))
  it('is closed without its token, with a wrong one, and while none is set', async () => {
    expect((await get()).status).toBe(401); expect((await get('x')).status).toBe(401)
    env.printHealthToken = ''; expect((await get('')).status).toBe(401)
  })
})
