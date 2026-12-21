import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlipPrintRow } from '@/lib/slips/types'

// D216 (review 8): Reprint one order's route hands the reprint Delhivery's label read. Sign-in, Shopify, the store and the
// courier are pretended; the reprint and the render are the real ones. Invented order only.
const WAYBILL = '53190000000001'
const m = vi.hoisted(() => ({ label: vi.fn(), adapter: true, row: null as unknown }))
import { deskBlock } from '@/lib/flow/desk-check'
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/authorize', () => ({ actorFor: (operator: { email: string }) => operator.email, NotAuthorisedError: class extends Error {}, requireOperatorForAction: async () => ({ email: 'desk@example.test' }) }))
vi.mock('@/lib/couriers', () => ({ couriers: () => (m.adapter ? { Delhivery: { id: 'Delhivery', label: m.label } } : {}), canBook: () => true }))
vi.mock('@/lib/env', () => ({ serverEnv: {} }))
vi.mock('@/lib/flow/cancels', () => ({ requestCancel: vi.fn() }))
vi.mock('@/lib/flow/pages', () => ({ queuePage: vi.fn() }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/print-relay/client', () => ({ paperWatchOn: () => false }))
vi.mock('@/lib/slips/store', () => ({ loadRowByNumber: async () => m.row, record: async () => {}, slipPaper: async () => 'on', waitingOrders: async () => new Set() }))
vi.mock('@/lib/shopify/slip-orders', async () => {
  const { order } = await import('./helpers/print-world')
  return { readOrders: async () => [order(1)], slipShopifyError: () => 'Shopify' }
})
import { GET } from '@/app/api/slips/order/[number]/route'
import { addressKey } from '@/lib/slips/dtdc'
import { gid, order, T0 } from './helpers/print-world'

const reprint = () => GET(new Request('https://ship.example.test/api/slips/order/1'), { params: Promise.resolve({ number: '1' }) })
beforeEach(() => {
  m.adapter = true
  m.label.mockReset().mockResolvedValue({ courier: 'Delhivery', fields: { sort_code: 'AAA/BBB', pt: 'Pre-paid' } })
  m.row = { id: 'r1', batch_id: 'b1', order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', progress: 'marked', progress_error: null, printed_at: T0.toISOString(),
    strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'Delhivery', tracking: { number: WAYBILL, addressKey: addressKey(order(1)), courier: 'Delhivery' } } } satisfies SlipPrintRow
})

describe('review 8: Reprint one order reads a Delhivery label the slip printed without', () => {
  it('the route asks Delhivery for the label and the page carries it', async () => {
    vi.mocked(deskBlock).mockResolvedValueOnce('Pickup recorded')
    const blocked = await reprint()
    expect(blocked.status).toBe(409)
    expect(await blocked.text()).toBe('Pickup recorded')
    const answer = await reprint()
    expect(answer.status).toBe(200)
    expect(m.label).toHaveBeenCalledWith(WAYBILL)
    expect(await answer.text()).toContain('<small>SORT</small><b>AAA/BBB</b>')
  })
  it('without a Delhivery adapter, or with a read that fails, the stored slip prints as it was', async () => {
    m.adapter = false
    const bare = await reprint()
    expect(bare.status).toBe(200); expect(await bare.text()).not.toContain('<small>SORT</small>')
    m.adapter = true; m.label.mockRejectedValue(new Error('Delhivery answered 500.'))
    const failed = await reprint()
    expect(failed.status).toBe(200); expect(await failed.text()).toContain('<div class=track><small>DELHIVERY</small>')
  })
})
