import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'
import { POST } from '@/app/api/slips/route'
import PrintSlipsPage from '@/app/(shell)/dispatch/print/page'

// Real page, POST, club decisions and queue, with the print world's offline store, couriers and Shopify.
let w: ReturnType<typeof printWorld>
const desk = { id: 'u2', role: 'operator', email: 'dispatch@example.test' }
vi.mock('server-only', () => ({}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/lib/auth/authorize', () => ({
  actorFor: () => 'desk', requireOperatorForAction: async () => desk, currentOperator: async () => desk,
  requireOperatorWith: async (read: () => Promise<unknown>) => read(), NotAuthorisedError: class extends Error {},
}))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: () => true }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/slip-orders', () => ({
  listOpenOrders: () => w.deps.listOpenOrders(), reportProgress: (_: unknown, id: string) => w.deps.reportProgress(id, ''),
  slipShopifyError: (error: Error) => error.message,
}))
vi.mock('@/lib/slips/store', () => ({
  supabasePrintStore: () => w.store, loadRowByNumber: async () => null, printedOrderIds: (ids: string[]) => w.store.printedOrderIds(ids),
  listBatches: async () => [], unackedBatches: async () => [],
}))
vi.mock('@/lib/flow/custody', () => ({ custodyReader: () => async (_: string, ns: string[]) => new Map(ns.map(n => [n, { state: 'unproven' }])) }))
vi.mock('@/lib/couriers', () => ({ couriers: () => w.deps.couriers, canBook: () => true }))
vi.mock('@/lib/slips/carrier', async original => ({ ...(await original<typeof import('@/lib/slips/carrier')>()), carrierLookup: () => w.deps.carrierFor }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: vi.fn() }))
vi.mock('@/lib/flow/pages', () => ({ openPages: async () => [], duePageCount: async () => 0 }))
vi.mock('@/lib/flow/hold-list-store', () => ({ holdListDueToday: async () => false }))
vi.mock('@/lib/flow/morning-store', () => ({ pickupToday: async () => null }))
vi.mock('@/app/(shell)/dispatch/print/actions', () => ({}))
vi.mock('@/app/(shell)/dispatch/parcel-actions', () => ({}))

const age = (minutes: number) => ({ createdAt: new Date(T0.getTime() - minutes * 60_000).toISOString() })
const pair = () => printWorld({ open: [order(1, age(10)), order(2, age(9))] })
const post = (auto = true, body = 'from=') => POST(new Request('https://example.test/api/slips', {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(auto ? { 'x-loupe-auto': '1' } : {}) }, body,
}))
const screen = async (auto = true) => renderToStaticMarkup(await PrintSlipsPage({ searchParams: Promise.resolve(auto ? { auto: '' } : {}) }))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  vi.stubEnv('PRINT_BUFFER_MIN', ' 10 ')
  w = pair()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it('shows Change a parcel to the designated operator on manual Print slips only', async () => {
  vi.stubEnv('PARCEL_OPERATOR_ID', desk.id)
  expect(await screen(false)).toContain('Change a parcel')
  expect(await screen(false)).not.toContain('Owner only')
  expect(await screen(true)).not.toContain('Change a parcel')
  vi.stubEnv('PARCEL_OPERATOR_ID', 'another-account')
  expect(await screen(false)).not.toContain('Change a parcel')
  vi.stubEnv('PARCEL_OPERATOR_ID', '')
  expect(await screen(false)).not.toContain('Change a parcel')
})

describe('the first-slip buffer (D219)', () => {
  it('off gives the same document as a click, including the newest order', async () => {
    const manual = await post(false)
    expect(manual.status).toBe(200)
    expect(w.state.reported.sort()).toEqual(['fo1', 'fo2'])
    const html = await manual.text()
    for (const value of [undefined, '', '  ', '0', '-1', '9.5', '10min']) {
      vi.stubEnv('PRINT_BUFFER_MIN', value)
      w = pair()
      expect(await (await post()).text()).toBe(html)
    }
  })
  it('prints at ten minutes, with no row, booking, progress or immediate repost for nine minutes', async () => {
    const response = await post()
    expect(response.status).toBe(200)
    expect(response.headers.get('x-loupe-left')).toBe('0')
    expect(w.state.reported).toEqual(['fo1'])
    expect(w.row(2)).toBeUndefined()
    expect(w.dtdc!.calls.book).toHaveLength(1)
    expect((await post(false, 'one=2')).status).toBe(200)
    expect(w.state.reported).toEqual(['fo1', 'fo2'])
  })
  it('waits through 16:19 IST and prints even a two-minute-old order at 16:20', async () => {
    w = printWorld({ open: [order(1, { createdAt: '2026-12-07T10:48:00Z' })] })
    vi.setSystemTime(new Date('2026-12-07T10:49:59Z'))
    expect((await post()).status).toBe(409)
    expect(w.state.batches).toHaveLength(0)
    vi.setSystemTime(new Date('2026-12-07T10:50:00Z'))
    expect((await post()).status).toBe(200)
    expect(w.state.reported).toEqual(['fo1'])
  })
  it('uses the configured minutes for both the age and the cutoff window', async () => {
    vi.stubEnv('PRINT_BUFFER_MIN', ' 5 ')
    w = printWorld({ open: [order(1, { createdAt: '2026-12-07T10:49:00Z' }), order(2, { createdAt: '2026-12-07T10:52:00Z' })] })
    vi.setSystemTime(new Date('2026-12-07T10:54:00Z')) // 16:24 IST
    expect(await screen()).toContain('1 order is waiting for auto print (5-minute delay) — 2.')
    expect((await post()).status).toBe(200)
    expect(w.state.reported).toEqual(['fo1'])
    vi.setSystemTime(new Date('2026-12-07T10:55:00Z'))
    expect((await post()).status).toBe(200)
    expect(w.state.reported).toEqual(['fo1', 'fo2'])
  })
  it('keeps new parcel partners together but lets another address sharing a phone print', async () => {
    w = printWorld({ open: [order(1, age(12)), sameAs(1, 2, age(9)), order(3, { ...age(12), phone: order(1).phone })] })
    expect((await post()).status).toBe(200)
    expect(w.state.reported).toEqual(['fo3'])
    vi.setSystemTime(new Date(T0.getTime() + 60_000))
    expect((await post()).status).toBe(200)
    expect(w.dtdc!.calls.book.map(p => p.pieces)).toEqual([2, 4])
    expect(w.row(2).strip.ridesOn?.order).toBe(1)
  })
  it('prints a release immediately even when a new order of that person waits', async () => {
    const released = order(1, age(4))
    w = printWorld({ open: [released, sameAs(1, 2, age(1))] })
    seedRow(w, released, {}, T0.toISOString(), 'HOLD')
    await w.store.queuePage({ kind: 'released', orderId: released.id, orderNumber: 1, by: 'desk' })
    expect((await post()).status).toBe(200)
    expect(w.pagesOf(1).at(-1)).toMatchObject({ kind: 'released', state: 'printed' })
    expect(w.row(2)).toBeUndefined()
  })
  it('shows just the waiting numbers, including the older partner, without reducing the manual count', async () => {
    w = printWorld({ open: [order(1, age(12)), sameAs(1, 2, age(9)), order(3, age(10))] })
    for (const auto of [true, false]) {
      const html = await screen(auto)
      expect(html).toContain('2 orders are waiting for auto print (10-minute delay) — 1, 2.')
      expect(html).toContain('Print 3 slips')
    }
    vi.stubEnv('PRINT_BUFFER_MIN', '0')
    expect(await screen()).not.toContain('waiting for auto print')
  })
})
