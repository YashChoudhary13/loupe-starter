import { beforeEach, describe, expect, it, vi } from 'vitest'

/** D230: a photograph under "To check" whose number Shopify sent an order with is filed; everything else stays. Invented numbers. */
const m = vi.hoisted(() => ({ rows: [] as unknown[], live: new Map<number, unknown>(), holders: new Map<string, string>(), filed: [] as { id: unknown; value: Record<string, unknown> }[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/dispatch/store', () => ({ ordersWith: async (number: string) => (m.holders.has(number) ? [{ order_id: 'x', order_name: m.holders.get(number) }] : []) }))
vi.mock('@/lib/slips/store', () => ({ liveSlips: async () => [] }))
vi.mock('@/lib/find/server', () => ({ stripOrders: async (order: number) => (order === 9801 ? [9790] : []), orderLive: async (order: number) => m.live.get(order) ?? { found: false } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: () => {
  let value: Record<string, unknown> | null = null, id: unknown = null
  const chain: Record<string, unknown> = new Proxy({}, { get: (_, prop) => {
    if (prop === 'then') return (done: (answer: unknown) => void) => { if (value) m.filed.push({ id, value }); done({ data: value ? [{ id }] : m.rows, error: null }) }
    if (prop === 'insert') return async () => ({ error: null })
    return (...args: unknown[]) => { if (prop === 'update') value = args[0] as Record<string, unknown>; if (prop === 'eq' && args[0] === 'id') id = args[1]; return chain }
  } })
  return chain
} }) }))
import { fileKnown } from '@/lib/find/settle'

const sent = (number: string, cancelled = false) => ({ found: true, cancelled, tracking: [{ company: 'DTDC', number }] })
beforeEach(() => { m.filed = []; m.live = new Map([[9801, sent('X1000000001')], [9802, sent('X1000000002')], [9803, sent('X1000000003', true)], [9804, sent('X1000000009')]]); m.holders = new Map([['X1000000002', 'Qimati9802'], ['X1000000003', 'Qimati9803']]) })

describe('filing what is known', () => {
  it('files by the order on the photograph, or by the order that holds the number, when Shopify sent it with that number', async () => {
    m.rows = [{ id: 'a', sticker: 'X1000000001', order_numbers: [9801] }, { id: 'b', sticker: 'X1000000002', order_numbers: [] }]
    expect(await fileKnown()).toEqual({ looked: 2, filed: 2 })
    expect(m.filed.map(item => [item.id, item.value.status, item.value.order_numbers])).toEqual([['a', 'matched', [9801, 9790]], ['b', 'matched', [9802]]])
  })
  it('leaves a cancelled order, a number no order was sent with, and a photograph that names another order', async () => {
    m.rows = [{ id: 'c', sticker: 'X1000000003', order_numbers: [] }, { id: 'd', sticker: 'D1000000077', order_numbers: [] }, { id: 'e', sticker: 'X1000000002', order_numbers: [9804] }]
    expect(await fileKnown()).toEqual({ looked: 3, filed: 0 })
    expect(m.filed).toEqual([])
  })
})
