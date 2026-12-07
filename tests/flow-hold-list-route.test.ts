import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HoldList, HoldListDeps } from '@/lib/flow/hold-list'
import type { SlipOrder } from '@/lib/slips/types'

const SECRET = 'c'.repeat(40)
const mocks = vi.hoisted(() => ({ operator: vi.fn(), alert: vi.fn(async () => 'raised'), deps: null as unknown as HoldListDeps }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/authorize', () => ({
  requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email,
  NotAuthorisedError: class NotAuthorisedError extends Error { constructor() { super('Your session has ended. Sign in again to continue.') } },
}))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: (origin: string | null) => origin === 'https://ship.qimati-eng.site' }))
vi.mock('@/lib/shopify/slip-orders', () => ({ slipShopifyError: (cause: unknown) => (cause instanceof Error ? cause.message : 'x') }))
vi.mock('@/lib/flow/hold-list-store', () => ({ holdListDeps: () => mocks.deps }))
vi.mock('@/lib/env', () => ({ serverEnv: { cronSecret: 'c'.repeat(40) } }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: mocks.alert }))
import { NotAuthorisedError } from '@/lib/auth/authorize'
import { POST } from '@/app/api/slips/hold-list/route'
import { POST as CRON } from '@/app/api/cron/hold-list/route'

const held = { id: 'gid://shopify/Order/301', name: 'Qimati301', createdAt: '2026-12-07T05:00:00Z', note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'ON_HOLD', total: 1, customer: null, shippingAddress: null, billingAddress: null, fulfillmentOrders: [{ id: 'f', status: 'ON_HOLD', holdReasons: [] }], lines: [] } satisfies SlipOrder
function fake(orders: SlipOrder[]): HoldListDeps {
  let list: HoldList | null = null
  return {
    load: async () => list, save: async (day, rows) => { list ??= { id: 'l1', day, rows: [...rows], printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null }; return { list, made: true } },
    markPrinted: async () => true, markChecked: async () => true, record: vi.fn(async () => {}),
    markAutoPrinted: async () => { if (list!.autoPrintedAt) return false; list!.autoPrintedAt = 'now'; return true },
    openOrders: vi.fn(async () => ({ orders, truncated: false })), slips: async () => [],
  }
}
const post = (origin = 'https://ship.qimati-eng.site', body?: string) => POST(new Request('https://ship.qimati-eng.site/api/slips/hold-list', { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body }))
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-07T11:01:00Z')); mocks.operator.mockResolvedValue({ email: 'desk@example.test' }); mocks.deps = fake([held]) })
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

describe('POST /api/slips/hold-list (D197)', () => {
  it('answers the sheet to a signed-in operator on Loupe\'s own page', async () => {
    const response = await post()
    expect(response.status).toBe(200); expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('<td class=no>301</td>')
  })
  it('refuses another origin and a missing session, reading nothing', async () => {
    expect((await post('https://evil.example')).status).toBe(403)
    mocks.operator.mockRejectedValueOnce(new NotAuthorisedError())
    expect((await post()).status).toBe(401)
    expect(mocks.deps.openOrders).not.toHaveBeenCalled()
  })
  it('says why nothing prints: before 4:31 pm, or no held orders', async () => {
    vi.setSystemTime(new Date('2026-12-07T11:00:59Z'))
    const early = await post(); expect(early.status).toBe(409); expect(await early.text()).toMatch(/after 4:30 pm/)
    vi.setSystemTime(new Date('2026-12-07T11:01:00Z')); mocks.deps = fake([{ ...held, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [] }])
    const none = await post(); expect(none.status).toBe(409); expect(await none.text()).toBe('No held orders today. Nothing to print.')
  })
  it('prints an earlier day only from its stored list (Dispatch posts day=)', async () => {
    const past = await post(undefined, 'day=2026-12-06'); expect(past.status).toBe(409); expect(await past.text()).toBe('No hold list was made that day.')
    expect((await post(undefined, 'day=2026-12-08')).status).toBe(409)
    expect(mocks.deps.openOrders).not.toHaveBeenCalled()
  })
  it('serves the office PC its one copy (auto=1) and refuses a second; marks the paper late after 5:00 pm', async () => {
    expect((await post(undefined, 'auto=1')).status).toBe(200)
    const again = await post(undefined, 'auto=1'); expect(again.status).toBe(409); expect(await again.text()).toBe('The office PC already printed today\'s hold list.')
    expect(await (await post()).text()).not.toContain('PRINTED LATE') // a Dispatch copy is still served
    vi.setSystemTime(new Date('2026-12-07T12:30:00Z'))
    expect(await (await post()).text()).toContain('PRINTED LATE')
  })
})

describe('POST /api/cron/hold-list (D197, alerts through D198)', () => {
  const cron = (secret = SECRET) => CRON(new Request('https://loupe.example.test/api/cron/hold-list', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
  it('sends "none today" at 16:31 and "not checked" at 17:00 through raiseAlert, each under its key for the day', async () => {
    mocks.deps = fake([{ ...held, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [] }])
    expect((await cron()).status).toBe(200)
    expect(mocks.alert).toHaveBeenLastCalledWith({ kind: 'hold_list_none', key: 'hold_list_none:2026-12-07', headline: 'Hold list: none today' })
    mocks.deps = fake([held]); vi.setSystemTime(new Date('2026-12-07T11:30:00Z'))
    expect(await (await cron()).json()).toMatchObject({ ok: true, alert: 'hold_list_unchecked' })
    expect(mocks.alert).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'hold_list_unchecked', key: 'hold_list_unchecked:2026-12-07', orders: [301] }))
    expect(mocks.alert).toHaveBeenCalledTimes(2)
  })
  it('refuses a wrong secret and reads or sends nothing', async () => {
    expect((await cron('wrong')).status).toBe(401)
    expect(mocks.deps.openOrders).not.toHaveBeenCalled(); expect(mocks.alert).not.toHaveBeenCalled()
  })
})
