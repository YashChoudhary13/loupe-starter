import { describe, expect, it, vi } from 'vitest'
import { listQcOrders, readQcOrder, qcShopifyError } from '@/lib/shopify/qc-orders'
import { orderFingerprint } from '@/lib/qc/snapshot'
import { orderGid, parseQcCommand } from '@/lib/qc/validation'
import type { ShopifyClient } from '@/lib/shopify/client'
import type { QcOrder } from '@/lib/qc/types'

const client = (graphql: ReturnType<typeof vi.fn>) => ({ graphql }) as unknown as ShopifyClient
const header = { id: 'gid://shopify/Order/1', name: 'Qimati1', updatedAt: '2026-09-15T08:00:00Z', cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID', note: null, tags: [], fulfillmentOrders: { nodes: [{ status: 'OPEN' }] } }
const line = (id = '1', changes = {}) => ({ id: `gid://shopify/LineItem/${id}`, title: 'Ring', variantTitle: 'Gold / 7', sku: 'RS004', requiresShipping: true, unfulfilledQuantity: 2, image: { url: 'https://cdn.shopify.com/s/files/ring.jpg' }, variant: { id: 'gid://shopify/ProductVariant/11', sku: 'RS004-C-GOLD-S-7', barcode: 'RS004-C-GOLD-S-7', title: 'Gold / 7' }, ...changes })
const page = (lines = [line()], next: string | null = null, changes = {}) => ({ order: { ...header, ...changes, lineItems: { nodes: lines, pageInfo: { hasNextPage: !!next, endCursor: next } } } })

describe('whole-order Shopify QC snapshots', () => {
  it('checks a line created as "no shipping needed" when its product is a real piece, and still leaves out one whose product does not ship (D213)', async () => {
    const variant = (ships: boolean) => ({ id: 'gid://shopify/ProductVariant/9', sku: 'NK1', barcode: null, title: 'Default Title', inventoryItem: { requiresShipping: ships } })
    const graphql = vi.fn().mockResolvedValueOnce(page([line('1', { requiresShipping: false, variant: variant(true) }), line('2', { requiresShipping: false, variant: variant(false) }),
      line('3', { requiresShipping: false, variant: null }), line('4', { requiresShipping: false, variant: variant(true), unfulfilledQuantity: 0 })]))
    const order = await readQcOrder(client(graphql), '1')
    expect(order.lines.map(x => [x.id, x.required])).toEqual([['gid://shopify/LineItem/1', 2]])
    expect(order.blockedReason ?? null).toBeNull()
    expect(graphql.mock.calls[0][0]).toContain('variant { id sku barcode title inventoryItem { requiresShipping } }')
  })
  it('paginates all remaining shipping lines and rereads the header after paging', async () => {
    const graphql = vi.fn().mockResolvedValueOnce(page([line(), line('2', { requiresShipping: false })], 'next'))
      .mockResolvedValueOnce(page([line('3', { unfulfilledQuantity: 0 }), line('4', { unfulfilledQuantity: 1 })])).mockResolvedValueOnce({ order: header })
    const order = await readQcOrder(client(graphql), '1')
    expect(order.lines.map(x => [x.id, x.required])).toEqual([['gid://shopify/LineItem/1',2],['gid://shopify/LineItem/4',1]])
    expect(order.lines[0].sku).toBe('RS004-C-GOLD-S-7')
    expect(order.lines[0].variantTitle).toBe('Gold / 7')
    expect(order.lines[0].image).toBe('https://cdn.shopify.com/s/files/ring.jpg')
    expect(graphql.mock.calls[0][0]).toContain('image { url(transform:')
    // D201: the hold facts are asked for; a query that lost one would read a held order clear.
    expect(graphql.mock.calls[0][0]).toContain('displayFinancialStatus note tags fulfillmentOrders(first: 10) { nodes { status } }')
    expect(graphql.mock.calls[1][1].after).toBe('next')
    expect(graphql.mock.calls[2][0]).toContain('LoupeQcOrderVersion')
    expect(graphql.mock.calls.every(([query]) => !query.includes('mutation'))).toBe(true)
  })
  it('refuses inconsistent pagination rather than accepting part of the order', async () => {
    const graphql = vi.fn().mockResolvedValue({ order: { ...header, lineItems: { nodes: [line()], pageInfo: { hasNextPage: true, endCursor: null } } } })
    await expect(readQcOrder(client(graphql), '1')).rejects.toThrow(/every order line/)
  })
  it('restarts a paginated read when the order changes in Shopify', async () => {
    const changed = { ...header, updatedAt: '2026-09-15T08:01:00Z' }
    const graphql = vi.fn().mockResolvedValueOnce(page([line()], 'next')).mockResolvedValueOnce(page([line('2')], null, changed)).mockResolvedValueOnce(page([line('1', { unfulfilledQuantity: 1 })], null, changed))
    expect((await readQcOrder(client(graphql), '1')).lines[0].required).toBe(1)
    expect(graphql).toHaveBeenCalledTimes(3)
  })
  it('stops after a bounded number of mid-read order edits', async () => {
    const graphql = vi.fn().mockImplementation(async (query: string, variables: { after: string | null }) => query.includes('Version') ? { order: { ...header, updatedAt: 'changed' } } : variables.after ? page([line('2')]) : page([line()], 'next'))
    await expect(readQcOrder(client(graphql), '1')).rejects.toThrow(/changing in Shopify/)
    expect(graphql).toHaveBeenCalledTimes(9)
  })
  it('reads a single-page order in one request: the header and lines came from one response', async () => {
    const graphql = vi.fn().mockResolvedValueOnce(page())
    expect((await readQcOrder(client(graphql), '1')).lines).toHaveLength(1)
    expect(graphql).toHaveBeenCalledTimes(1)
  })
  it('blocks cancelled orders, scheduled orders, custom/deleted variants and empty checklists', async () => {
    for (const [rows, changes, reason] of [
      [[line()], { cancelledAt: '2026-09-15T08:02:00Z' }, 'Cancelled, do not send'],
      [[line()], { displayFulfillmentStatus: 'SCHEDULED' }, 'scheduled'],
      [[line('1', { variant: null })], {}, 'custom or deleted'],
      [[line('1', { unfulfilledQuantity: 0 })], {}, 'no remaining'],
    ] as const) {
      const graphql = vi.fn().mockResolvedValueOnce(page([...rows], null, changes))
      expect((await readQcOrder(client(graphql), '1')).blockedReason).toContain(reason)
    }
  })
  it('checks an order on hold by its unfulfilled units, because Shopify reports 0 fulfillable on held lines', async () => {
    const graphql = vi.fn().mockResolvedValueOnce(page([line('1', { fulfillableQuantity: 0, unfulfilledQuantity: 3 })], null, { displayFulfillmentStatus: 'ON_HOLD' }))
    const order = await readQcOrder(client(graphql), '1')
    expect(order.blockedReason).toBeNull()
    expect(order.fulfillmentStatus).toBe('ON_HOLD')
    expect(order.lines.map(x => x.required)).toEqual([3])
    expect(graphql.mock.calls[0][0]).toContain('unfulfilledQuantity')
    expect(graphql.mock.calls[0][0]).not.toContain('fulfillableQuantity')
  })
  it('rejects duplicate line IDs and invalid quantities', async () => {
    await expect(readQcOrder(client(vi.fn().mockResolvedValue(page([line(),line()]))), '1')).rejects.toThrow(/repeated/)
    await expect(readQcOrder(client(vi.fn().mockResolvedValue(page([line('1', { unfulfilledQuantity: -1 })]))), '1')).rejects.toThrow(/invalid remaining/)
  })
  it('lists paid open orders with unfulfilled units, on hold included, shows any searched order, and preserves safe cursor pagination', async () => {
    // The held parts are read beside the list (D201); `variables` are typed so the calls can be read back.
    const graphql = vi.fn<(query: string, variables?: unknown) => Promise<unknown>>(async query => query.includes('LoupeQcHeldParts')
      ? { fulfillmentOrders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } : { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } })
    const lists = () => graphql.mock.calls.filter(([query]) => query.includes('LoupeQcOrders'))
    await listQcOrders(client(graphql), '#Qimati5019', 'Y3Vyc29y')
    expect(lists()[0][1]).toEqual({ query: 'status:open (fulfillment_status:unfulfilled OR fulfillment_status:partial OR fulfillment_status:on_hold) name:"Qimati5019"', after: 'Y3Vyc29y' })
    await listQcOrders(client(graphql))
    expect((lists()[1][1] as { query: string }).query).toBe('status:open (fulfillment_status:unfulfilled OR fulfillment_status:partial OR fulfillment_status:on_hold) (financial_status:paid OR financial_status:partially_paid OR financial_status:partially_refunded)')
    expect(lists()[1][0]).toContain('displayFinancialStatus')
    expect(lists()[1][0]).toContain('orders(first: 250,')
    await expect(listQcOrders(client(graphql), 'foo OR status:any')).rejects.toThrow(/Search by/)
  })
  it('turns a missing order scope into an operator action', () => {
    expect(qcShopifyError(new Error('Access denied for orders field.'))).toContain('enable read_orders')
  })
})

describe('QC input and fingerprint', () => {
  it('fingerprints the exact colour/size, remaining quantity and codes, independent of line order', () => {
    const order: QcOrder = { id: header.id, name: header.name, updatedAt: header.updatedAt, cancelledAt: null, fulfillmentStatus: 'UNFULFILLED', blockedReason: null, lines: [
      { id: 'l1', variantId: 'v1', title: 'Ring', variantTitle: 'Gold / 7', sku: 'RS004-C-GOLD-S-7', barcode: 'RS004-C-GOLD-S-7', required: 2 },
      { id: 'l2', variantId: 'v2', title: 'Ring', variantTitle: 'Gold / 8', sku: 'RS004-C-GOLD-S-8', barcode: 'RS004-C-GOLD-S-8', required: 1 },
    ] }
    expect(orderFingerprint(order)).toBe(orderFingerprint({ ...order, updatedAt: 'unrelated edit', lines: [...order.lines].reverse() }))
    expect(orderFingerprint(order)).toBe(orderFingerprint({ ...order, lines: order.lines.map(line => ({ ...line, image: 'https://cdn.shopify.com/new.jpg' })) }))
    for (const change of [{ required: 1 }, { variantId: 'v2' }, { barcode: 'CHANGED' }, { variantTitle: 'Silver / 7' }]) {
      expect(orderFingerprint(order)).not.toBe(orderFingerprint({ ...order, lines: [{ ...order.lines[0], ...change },order.lines[1]] }))
    }
    expect(orderFingerprint(order)).not.toBe(orderFingerprint({ ...order, cancelledAt: '2026-09-15T09:00:00Z' }))
  })
  it('accepts exact saved codes and strips browser-supplied identity/count/actor authority', () => {
    expect(parseQcCommand({ action: 'scan', expectedGeneration: 1, requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', code: ' RS004-C-GOLD-S-7 ', variantId: 'injected', count: 60, actor: 'owner' })).toEqual({ action: 'scan', expectedGeneration: 1, requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', code: 'RS004-C-GOLD-S-7' })
    expect(orderGid('1')).toBe(header.id)
    expect(() => orderGid('1/../2')).toThrow(/valid/)
    expect(() => parseQcCommand({ action: 'scan', expectedGeneration: 1, requestId: 'bad', code: 'ABC' })).toThrow(/saved once/)
    expect(() => parseQcCommand({ action: 'scan', expectedGeneration: 1, requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', code: 'NK 4' })).toThrow(/Spaces/)
    // No reason is asked any more (owner, 30 Nov 2026): a fixed word is recorded, a typed one is kept.
    expect(parseQcCommand({ action: 'reset', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4 }).reason).toBe('Recount')
    expect(parseQcCommand({ action: 'undo', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, undoEventId: 'a1c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', reason: ' ' }).reason).toBe('Undo')
    expect(() => parseQcCommand({ action: 'reset', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, reason: 'x'.repeat(241) })).toThrow(/240/)
    expect(() => parseQcCommand({ action: 'complete', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5' })).toThrow(/Refresh/)
    expect(parseQcCommand({ action: 'clear_extra', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, extraEventId: 'a1c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', reason: 'injected' })).toEqual({
      action: 'clear_extra', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, extraEventId: 'a1c6a240-bef7-4db4-9e09-0a8bc0f6fbe5',
    })
    expect(() => parseQcCommand({ action: 'clear_extra', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4 })).toThrow(/extra item/)
    expect(parseQcCommand({ action: 'short', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, lineId: 'gid://shopify/LineItem/77', reason: ' not in stock ', quantity: 99 })).toEqual({
      action: 'short', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, lineId: 'gid://shopify/LineItem/77', reason: 'not in stock',
    })
    expect(() => parseQcCommand({ action: 'short', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, lineId: 'l1', reason: 'not in stock' })).toThrow(/order line/)
    expect(parseQcCommand({ action: 'short', requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', expectedVersion: 4, lineId: 'gid://shopify/LineItem/77' }).reason).toBe('Not available')
  })
})
