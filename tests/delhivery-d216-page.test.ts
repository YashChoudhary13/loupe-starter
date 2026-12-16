import { beforeEach, describe, expect, it, vi } from 'vitest'

// D216: Print slips shows the "Delhivery pickup booked today" button only while Loupe does not book the pickup itself.
// The page's reads are pretended, as in slips-paper-clock.test.ts.
const env = vi.hoisted(() => ({ paperWatch: false, printRelayUrl: '', printRelayToken: '', delhiveryBooking: true, delhiveryPickup: false }))
const mocks = vi.hoisted(() => ({ pickupToday: vi.fn(), mark: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
vi.mock('@/lib/auth/authorize', () => ({ currentOperator: async () => ({ email: 'desk@example.test', role: 'operator' }), requireOperatorWith: async <T>(load: () => Promise<T>) => load() }))
vi.mock('@/lib/flow/hold-list-store', () => ({ holdListDueToday: async () => false }))
vi.mock('@/lib/flow/morning-store', () => ({ pickupToday: mocks.pickupToday }))
vi.mock('@/app/(shell)/dispatch/print/PickupMark', () => ({ PickupMark: (props: unknown) => { mocks.mark(props); return null } }))
vi.mock('@/lib/flow/pages', () => ({ duePageCount: async () => 0, givenUp: () => false, openPages: async () => [] }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/slip-orders', () => ({ listOpenOrders: async () => ({ orders: [], truncated: false }), slipShopifyError: () => 'Shopify' }))
vi.mock('@/lib/slips/print', () => ({ select: async () => ({ rows: [], baseline: [], leftOut: [], truncated: false, unprinted: 0, orders: [], needAddress: [], pairs: [] }) }))
vi.mock('@/lib/slips/store', () => ({ listBatches: async () => [], printedOrderIds: async () => new Set(), unackedBatches: async () => [] }))
vi.mock('@/components/slips/PrintScreen', () => ({ PrintScreen: () => null }))
vi.mock('@/components/dispatch/ParcelActions', () => ({ ParcelActions: () => null }))
import { renderToString } from 'react-dom/server'
import PrintSlipsPage from '@/app/(shell)/dispatch/print/page'

const render = async () => renderToString(await PrintSlipsPage({ searchParams: Promise.resolve({}) }))
beforeEach(() => { vi.clearAllMocks(); mocks.pickupToday.mockResolvedValue({ day: '2026-12-16', parcels: 2, mark: null }) })

describe('Print slips: the manual pickup button only with DELHIVERY_PICKUP off (D216)', () => {
  it('off: today\'s Delhivery parcels and the button, as before', async () => {
    env.delhiveryPickup = false
    await render()
    expect(mocks.pickupToday).toHaveBeenCalledWith(true)
    expect(mocks.mark).toHaveBeenCalledWith(expect.objectContaining({ today: { day: '2026-12-16', parcels: 2, mark: null } }))
  })
  it('on: Loupe books the pickup, so the page neither reads the mark nor shows the button', async () => {
    env.delhiveryPickup = true
    await render()
    expect(mocks.pickupToday).not.toHaveBeenCalled(); expect(mocks.mark).not.toHaveBeenCalled()
  })
})
