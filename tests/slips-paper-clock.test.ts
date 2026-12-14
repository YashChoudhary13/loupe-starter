import { beforeEach, describe, expect, it, vi } from 'vitest'

/** D212: the paper settle has a clock of its own (the 3-minute order-watch job), and on Print slips it runs only for an
 * operator. The watch, the settle and the page's reads are pretended; the switch is flipped per test. */
const SECRET = 'ab'.repeat(32)
const env = vi.hoisted(() => ({ cronSecret: '', paperWatch: false, printRelayUrl: '', printRelayToken: '', delhiveryBooking: false }))
const steps = vi.hoisted(() => [] as string[])
const mocks = vi.hoisted(() => ({ runWatch: vi.fn(), reconcilePaper: vi.fn(), currentOperator: vi.fn(), listBatches: vi.fn(), unackedBatches: vi.fn(), screen: { props: null as unknown } }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
vi.mock('@/lib/flow/watch', () => ({ runWatch: mocks.runWatch }))
vi.mock('@/lib/slips/paper-watch', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/paper-watch')>()), reconcilePaper: mocks.reconcilePaper, livePaperDeps: () => ({}) }))
vi.mock('@/lib/auth/authorize', () => ({
  currentOperator: mocks.currentOperator,
  // As the real one: the page's reads start, then the app_users check (memoised per request) is awaited.
  requireOperatorWith: async <T>(load: () => Promise<T>) => { const reads = load(); await mocks.currentOperator(); return reads },
}))
vi.mock('@/lib/flow/hold-list-store', () => ({ holdListDueToday: async () => false }))
vi.mock('@/lib/flow/morning-store', () => ({ pickupToday: async () => null }))
vi.mock('@/app/(shell)/dispatch/print/PickupMark', () => ({ PickupMark: () => null }))
vi.mock('@/lib/flow/pages', () => ({ duePageCount: async () => 0, givenUp: () => false, openPages: async () => [] }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/slip-orders', () => ({ listOpenOrders: async () => ({ orders: [], truncated: false }), slipShopifyError: () => 'Shopify' }))
vi.mock('@/lib/slips/print', () => ({ select: async () => ({ rows: [], baseline: [], leftOut: [], truncated: false, unprinted: 0, orders: [], needAddress: [], pairs: [] }) }))
vi.mock('@/lib/slips/store', () => ({ listBatches: mocks.listBatches, printedOrderIds: async () => new Set(), unackedBatches: mocks.unackedBatches }))
vi.mock('@/components/slips/PrintScreen', () => ({ PrintScreen: (props: unknown) => { mocks.screen.props = props; return null } }))
vi.mock('@/components/dispatch/ParcelActions', () => ({ ParcelActions: () => null }))
import { renderToString } from 'react-dom/server'
import { autoWork } from '@/components/slips/printer'
import type { PrintScreenProps } from '@/components/slips/PrintScreen'
import { POST as orderWatch } from '@/app/api/cron/order-watch/route'
import PrintSlipsPage from '@/app/(shell)/dispatch/print/page'

const OUTCOME = { at: '2026-12-14T11:00:00.000Z', read: 12, swept: null, changed: 1, failed: [] }
const on = () => { Object.assign(env, { paperWatch: true, printRelayUrl: 'https://print.example.test', printRelayToken: 'token' }) }
const tick = () => new Request('https://loupe.example.test/api/cron/order-watch', { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } })
const settled = (alive: boolean, ...states: string[]) => ({ alive, papers: new Map(states.map((state, at) => [`b${at}`, { state, note: '' }])) })
beforeEach(() => {
  vi.clearAllMocks(); steps.length = 0
  Object.assign(env, { cronSecret: SECRET, paperWatch: false, printRelayUrl: '', printRelayToken: '' })
  mocks.runWatch.mockImplementation(async () => { steps.push('watch'); return { ...OUTCOME } })
  mocks.reconcilePaper.mockImplementation(async () => { steps.push('settle'); return settled(true, 'printing', 'missing', 'missing') })
})

describe('the 3-minute order-watch job settles the paper too (D212)', () => {
  it('switch off: never settles, and answers exactly as before', async () => {
    const response = await orderWatch(tick())
    expect(await response.json()).toEqual({ ok: true, ...OUTCOME })
    expect(mocks.reconcilePaper).not.toHaveBeenCalled()
    env.paperWatch = true // the relay not set up: still off
    expect(await (await orderWatch(tick())).json()).toEqual({ ok: true, ...OUTCOME }); expect(mocks.reconcilePaper).not.toHaveBeenCalled()
  })
  it('switch on: settles after the watch, and adds only `paper` (counts by state) to the answer', async () => {
    on()
    expect(await (await orderWatch(tick())).json()).toEqual({ ok: true, ...OUTCOME, paper: { alive: true, states: { printing: 1, missing: 2 } } })
    expect(steps).toEqual(['watch', 'settle'])
  })
  it('a settle that throws leaves the watch\'s own answer as it was, naming the failure without its detail', async () => {
    on()
    mocks.reconcilePaper.mockRejectedValue(new Error('The office print relay did not answer. token=secret'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await orderWatch(tick())
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ ok: true, ...OUTCOME, paper: { error: 'not settled' } })
    expect(error).toHaveBeenCalledWith('paper watch on the order-watch job: not settled', expect.any(String)); error.mockRestore()
  })
  it('a watch that throws still fails the run as before; the settle runs after it all the same', async () => {
    on()
    mocks.runWatch.mockImplementation(async () => { steps.push('watch'); throw new Error('Shopify did not answer.') })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await orderWatch(tick())
    expect(response.status).toBe(500); expect(await response.json()).toEqual({ ok: false, error: 'Cron job failed.', retryable: false })
    expect(steps).toEqual(['watch', 'settle']); error.mockRestore()
  })
  it('the settle never holds the run past its share: at most 60 s, and none once the watch used 110 s', async () => {
    on()
    vi.useFakeTimers()
    try {
      mocks.reconcilePaper.mockImplementation(() => new Promise(() => {})) // never answers
      const answer = orderWatch(tick())
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await (await answer).json()).toEqual({ ok: true, ...OUTCOME, paper: { late: true } })
      mocks.reconcilePaper.mockClear()
      mocks.runWatch.mockImplementation(async () => { vi.setSystemTime(Date.now() + 110_000); return { ...OUTCOME } })
      expect(await (await orderWatch(tick())).json()).toEqual({ ok: true, ...OUTCOME, paper: { skipped: 'no time left in this run' } })
      expect(mocks.reconcilePaper).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})

describe('Print slips settles the paper only for an operator (D212)', () => {
  const read = async () => { await PrintSlipsPage({ searchParams: Promise.resolve({}) }) }
  beforeEach(() => {
    mocks.listBatches.mockImplementation(async () => { steps.push('printed batches'); return [] })
    mocks.unackedBatches.mockImplementation(async () => { steps.push('not on paper'); return [] })
  })
  it('an operator\'s read settles first, once, then reads both batch lists', async () => {
    on(); mocks.currentOperator.mockResolvedValue({ email: 'op@example.test', role: 'operator' })
    await read()
    expect(mocks.reconcilePaper).toHaveBeenCalledTimes(1)
    expect(steps.indexOf('settle')).toBeLessThan(Math.min(steps.indexOf('printed batches'), steps.indexOf('not on paper')))
  })
  it('a signed-in visitor who is not an operator (no active app_users row) settles nothing', async () => {
    on(); mocks.currentOperator.mockResolvedValue(null)
    await read()
    expect(mocks.reconcilePaper).not.toHaveBeenCalled()
  })
  it('the wiring: the settle\'s watcher, then each batch\'s word, decide what the office PC\'s read prints again by itself', async () => {
    on(); mocks.currentOperator.mockResolvedValue({ email: 'office@example.test', role: 'operator' })
    const listed = (id: string, handed: number, paper: object | null, office = true) => ({ id, printed_by: 'office', printed_at: '2026-12-14T05:00:00Z', order_count: 2, from_number: null, acked_at: null, rows: [], pages: [], handed_at: handed ? '2026-12-14T05:01:00Z' : null, handed_count: handed,
      hands: handed ? [{ id: 'hand-0001', at: '2026-12-14T05:01:00Z', office, blind: false }] : [], paper })
    mocks.unackedBatches.mockResolvedValue([listed('missing', 1, { state: 'missing', note: 'never reached' }), listed('stuck', 1, { state: 'stuck', note: 'paper out' }), listed('never', 0, null), listed('laptop', 1, { state: 'missing', note: '' }, false)])
    const officeRead = async (alive: boolean) => {
      mocks.reconcilePaper.mockResolvedValue({ alive, papers: new Map() })
      renderToString(await PrintSlipsPage({ searchParams: Promise.resolve({ auto: '' }) }))
      const props = mocks.screen.props as PrintScreenProps
      return { auto: props.unacked!.map(batch => [batch.id, batch.auto]), work: autoWork({ auto: { due: false }, truncated: false, rows: 0, due: 0, unacked: props.unacked! }) }
    }
    expect(await officeRead(true)).toEqual({ auto: [['missing', true], ['stuck', false], ['never', true], ['laptop', false]], work: { batches: ['missing', 'never'], fresh: false } })
    expect((await officeRead(false)).work).toEqual({ batches: ['never'], fresh: false }) // the watcher off: only a batch never handed, as before D212
  })
  it('switch off: no settle and no wait, as before', async () => {
    mocks.currentOperator.mockResolvedValue({ email: 'op@example.test', role: 'operator' })
    await read()
    expect(mocks.reconcilePaper).not.toHaveBeenCalled(); expect(steps).toEqual(expect.arrayContaining(['printed batches', 'not on paper']))
  })
})
