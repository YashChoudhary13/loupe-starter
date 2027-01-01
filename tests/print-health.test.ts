import { beforeEach, describe, expect, it, vi } from 'vitest'

/** D246: what the print alarm on the Canada server reads: one cause at a time, the one to fix first, and never a write. */
const env = vi.hoisted(() => ({ printHealthToken: 'h'.repeat(64) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
const read = vi.hoisted(() => ({ health: vi.fn() }))
vi.mock('@/lib/slips/agent-live', () => ({ openSlips: vi.fn() }))
import { GET } from '@/app/api/print-health/route'
import { printHealth, type HealthRead } from '@/lib/slips/print-health'

const now = new Date('2027-01-04T06:30:00Z'), ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
const well: HealthRead = { via: 'agent', now, word: { on: true, by: 'clock', ready: true, paused: false, age: 3 }, watchSeen: now.getTime() / 1000 - 20, ready: [], handed: [], refused: { series: 0, wallet: 0 } }
const code = (change: Partial<HealthRead>) => printHealth({ ...well, ...change }).stop?.code ?? null
const word = (change: Partial<NonNullable<HealthRead['word']>>) => ({ word: { ...well.word!, ...change } })

describe('print health', () => {
  it('names nothing on a normal day, orders waiting or not', () => {
    expect(code({})).toBeNull(); expect(code({ ready: [7001, 7002], handed: [{ at: ago(3), slips: 2 }] })).toBeNull()
    expect(printHealth({ ...well, ready: [7001] })).toEqual({ via: 'agent', stop: null, ready: [7001], pc: true })
  })
  it('names each cause', () => {
    expect(code({ word: undefined })).toBe('relay')
    expect(code({ word: null })).toBe('pc'); expect(code(word({ age: 61 }))).toBe('pc')
    expect(code(word({ on: false, by: 'person' }))).toBe('off'); expect(code(word({ paused: true }))).toBe('paused'); expect(code(word({ ready: false }))).toBe('printer')
    expect(code({ watchSeen: now.getTime() / 1000 - 181 })).toBe('watch'); expect(code({ ready: null })).toBe('shopify')
    expect(code({ handed: [{ at: ago(8), slips: 5 }] })).toBe('paper')
    expect(code({ refused: { series: 3, wallet: 1 } })).toBe('series'); expect(code({ refused: { series: 0, wallet: 1 } })).toBe('wallet')
  })
  it('the cause that explains the others comes first', () => {
    expect(code({ ...word({ age: 900, ready: false }), watchSeen: 0, handed: [{ at: ago(20), slips: 5 }] })).toBe('pc')
  })
  it('a batch a person has left open since the morning is no stop', () => { expect(code({ handed: [{ at: ago(181), slips: 5 }] })).toBeNull() })
  it('on the Chrome window the agent switch and its queue do not count; the PC and the printer do', () => {
    expect(code({ via: 'chrome', ...word({ on: false, paused: true }) })).toBeNull()
    expect(code({ via: 'chrome', ...word({ ready: false }) })).toBe('printer'); expect(code({ via: 'chrome', word: null })).toBe('pc')
  })
  it('every stop says what to do, with no customer in it', () => {
    for (const change of [{ word: undefined }, { word: null }, word({ on: false }), word({ paused: true }), word({ ready: false }), { watchSeen: 0 }, { ready: null }, { handed: [{ at: ago(9), slips: 1 }] }, { refused: { series: 1, wallet: 0 } }, { refused: { series: 0, wallet: 1 } }]) {
      const stop = printHealth({ ...well, ...change }).stop!
      expect(stop.what).toMatch(/\.$/); expect(stop.todo).toMatch(/\.$/)
    }
  })
})

describe('GET /api/print-health', () => {
  beforeEach(() => { env.printHealthToken = 'h'.repeat(64); read.health.mockReset() })
  const get = (token?: string) => GET(new Request('https://loupe.test/api/print-health', { headers: token ? { authorization: `Bearer ${token}` } : {} }))
  it('is closed without its token, with a wrong one, and while none is set', async () => {
    expect((await get()).status).toBe(401); expect((await get('x')).status).toBe(401)
    env.printHealthToken = ''; expect((await get('')).status).toBe(401)
  })
})
