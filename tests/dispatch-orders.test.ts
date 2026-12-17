import { describe, expect, it, vi } from 'vitest'
import { createFulfillment, dispatchShopifyError, listDispatchOrders, readDispatchOrder, readDispatchOrders, releaseHolds } from '@/lib/shopify/dispatch-orders'
import type { ShopifyClient } from '@/lib/shopify/client'
import { OrderUnavailableError } from '@/lib/dispatch/types'
import { toOrder, type RawLine, type RawOrder } from '@/lib/shopify/slip-orders'
import { slipLines } from '@/lib/flow/react'

const client = (graphql: ReturnType<typeof vi.fn>) => ({ graphql }) as unknown as ShopifyClient
const listed = (n: number, statuses: string[], address: { name: string | null; zip: string | null; address1: string | null } | null = { name: 'R. Sharma', zip: '302001', address1: '12 MI Road' }) =>
  ({ id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: '2026-09-21T05:00:00Z', shippingAddress: address, fulfillmentOrders: { nodes: statuses.map((status, i) => ({ id: `gid://shopify/FulfillmentOrder/${n}${i}`, status })) } })
const pageOf = (nodes: unknown[], next: string | null = null) => ({ orders: { nodes, pageInfo: { hasNextPage: !!next, endCursor: next } } })

describe('listing In-progress orders', () => {
  it('keeps only orders with an IN_PROGRESS fulfilment order and follows every page', async () => {
    const graphql = vi.fn().mockResolvedValueOnce(pageOf([listed(1, ['IN_PROGRESS']), listed(2, ['OPEN'])], 'c1')).mockResolvedValueOnce(pageOf([listed(3, ['CLOSED', 'IN_PROGRESS']), listed(4, ['ON_HOLD'])]))
    const result = await listDispatchOrders(client(graphql))
    expect(result.orders.map(o => o.name)).toEqual(['Qimati1', 'Qimati3'])
    expect(result.truncated).toBe(false)
    expect(graphql.mock.calls[1][1].after).toBe('c1')
    expect(graphql.mock.calls[0][1].query).toContain('status:open')
    expect(graphql.mock.calls.every(([query]) => !query.includes('mutation'))).toBe(true)
  })
  it('hashes the destination instead of returning it, and matches the same address', async () => {
    const graphql = vi.fn().mockResolvedValueOnce(pageOf([listed(1, ['IN_PROGRESS']), listed(2, ['IN_PROGRESS'], { name: 'Other', zip: '302001', address1: '12, M.I. Road' }), listed(3, ['IN_PROGRESS'], null)]))
    const { orders } = await listDispatchOrders(client(graphql))
    expect(orders[0].addressKey).toMatch(/^[0-9a-f]{16}$/)
    expect(orders[0].addressKey).toBe(orders[1].addressKey)
    expect(orders[2]).toMatchObject({ customer: '—', addressKey: '' })
    expect(JSON.stringify(orders)).not.toContain('MI Road')
  })
  it('says so when the ten-page cap is hit', async () => {
    const graphql = vi.fn().mockResolvedValue(pageOf([listed(1, ['IN_PROGRESS'])], 'more'))
    expect((await listDispatchOrders(client(graphql))).truncated).toBe(true)
    expect(graphql).toHaveBeenCalledTimes(10)
  })
})

const fo = (changes = {}) => ({ id: 'gid://shopify/FulfillmentOrder/1', status: 'IN_PROGRESS', supportedActions: [{ action: 'CREATE_FULFILLMENT' }], assignedLocation: { location: { id: 'gid://shopify/Location/1' } }, lineItems: { nodes: [{ remainingQuantity: 2 }, { remainingQuantity: 0 }], pageInfo: { hasNextPage: false } }, ...changes })
describe('reading one order for a push', () => {
  it('maps fulfilment orders and fulfilments', async () => {
    const graphql = vi.fn().mockResolvedValue({ order: { id: 'gid://shopify/Order/1', name: 'Qimati1', closed: false, cancelledAt: null, fulfillments: [{ id: 'gid://shopify/Fulfillment/5', status: 'SUCCESS', trackingInfo: [{ company: 'DTDC', number: 'X1' }] }], fulfillmentOrders: { nodes: [fo(), fo({ id: 'gid://shopify/FulfillmentOrder/2', status: 'OPEN', supportedActions: [] })], pageInfo: { hasNextPage: false } } } })
    const order = await readDispatchOrder(client(graphql), '1')
    expect(graphql.mock.calls[0][1]).toEqual({ id: 'gid://shopify/Order/1' })
    expect(order.fulfillmentOrders[0]).toEqual({ id: 'gid://shopify/FulfillmentOrder/1', status: 'IN_PROGRESS', canFulfil: true, remaining: 2, locationId: 'gid://shopify/Location/1', complete: true, holds: [] })
    expect(order.fulfillmentOrders[1].canFulfil).toBe(false)
    expect(order.fulfillments).toEqual([{ id: 'gid://shopify/Fulfillment/5', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: 'X1' }] }])
  })
  it('reads the reasons of each fulfilment\'s Shopify holds (R7.8: only OTHER is ever released)', async () => {
    const graphql = vi.fn().mockResolvedValue({ order: { id: 'gid://shopify/Order/1', name: 'Qimati1', closed: false, cancelledAt: null, fulfillments: [], fulfillmentOrders: { nodes: [fo({ status: 'ON_HOLD', supportedActions: [], fulfillmentHolds: [{ id: 'h1', reason: 'OTHER' }, { id: 'h2', reason: 'HIGH_RISK_OF_FRAUD' }] })], pageInfo: { hasNextPage: false } } } })
    const order = await readDispatchOrder(client(graphql), '1')
    expect(graphql.mock.calls[0][0]).toContain('fulfillmentHolds { id reason }')
    expect(order.fulfillmentOrders[0].holds).toEqual([{ id: 'h1', reason: 'OTHER' }, { id: 'h2', reason: 'HIGH_RISK_OF_FRAUD' }])
  })
  it('fails clearly when the order is gone, as its own kind of error (a scan reads it as an order that cannot still be in the office)', async () => {
    const read = readDispatchOrder(client(vi.fn().mockResolvedValue({ order: null })), '1')
    await expect(read).rejects.toThrow(/unavailable/); await expect(read).rejects.toBeInstanceOf(OrderUnavailableError)
  })
})

describe('the order\'s lines, for the doors to compare with the slip (ED2)', () => {
  // Shipping and not, a variant and the default one, no SKU, a fulfilled line, two lines under one key: every case
  // `slipLines` handles. Invented items only.
  const raw: RawLine[] = [
    { title: 'Ring', variantTitle: 'Gold', sku: 'RS1', quantity: 3, unfulfilledQuantity: 2, requiresShipping: true, image: { url: 'https://cdn.example/r.jpg' } },
    { title: 'Ring', variantTitle: 'Gold', sku: 'RS1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, image: null },
    { title: 'Chain', variantTitle: 'Default Title', sku: null, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, image: null },
    { title: 'Gift card', variantTitle: null, sku: 'GC', quantity: 1, unfulfilledQuantity: 1, requiresShipping: false, image: null },
    { title: 'Anklet', variantTitle: null, sku: 'AN1', quantity: 2, unfulfilledQuantity: 0, requiresShipping: true, image: null },
  ]
  /** The lines as the dispatch read asks for them: the slip reader's scalars, without the image. */
  const scalars = raw.map(line => { const copy: Partial<RawLine> = { ...line }; delete copy.image; return copy })
  const order = (lines: unknown, more = false) => ({ order: { id: 'gid://shopify/Order/1', name: 'Qimati1', closed: false, cancelledAt: null, fulfillments: [], fulfillmentOrders: { nodes: [fo()], pageInfo: { hasNextPage: false } }, lineItems: { nodes: lines, pageInfo: { hasNextPage: more } } } })
  it('reads the order-level lines, scalars only, on the same call', async () => {
    const graphql = vi.fn().mockResolvedValue(order(scalars))
    const read = await readDispatchOrder(client(graphql), '1')
    expect(graphql).toHaveBeenCalledTimes(1)
    expect(graphql.mock.calls[0][0]).toContain('lineItems(first: 100) { nodes { sku title variantTitle quantity requiresShipping unfulfilledQuantity } pageInfo { hasNextPage } }')
    expect(read.linesComplete).toBe(true); expect(read.lines).toHaveLength(5)
  })
  it('gives `slipLines` the very keys, titles and quantities the slip reader gives it for the same lines', async () => {
    const read = await readDispatchOrder(client(vi.fn().mockResolvedValue(order(scalars))), '1')
    const slip = toOrder({ id: 'gid://shopify/Order/1', name: 'Qimati1', createdAt: '2026-12-08T05:00:00Z', cancelledAt: null, note: null, tags: [], email: null, phone: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'IN_PROGRESS', currentTotalPriceSet: { shopMoney: { amount: '1000' } }, customer: null, billingAddress: null, shippingAddress: null, fulfillmentOrders: { nodes: [] }, lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: raw } } as unknown as RawOrder)
    expect(slipLines({ lines: read.lines! })).toEqual(slipLines(slip))
    expect(slipLines(slip).map(line => [line.key, line.title, line.quantity])).toEqual([['RS1|Ring|Gold', 'Ring / Gold', 3], ['|Chain|Default Title', 'Chain', 1]])
  })
  it('fails the read if a continuation has no cursor or the order disappears mid-read', async () => {
    for (const next of [order([], true), { order: null }]) {
      const graphql = vi.fn().mockResolvedValueOnce(order(scalars, true)).mockResolvedValueOnce(next)
      await expect(readDispatchOrder(client(graphql), '1')).rejects.toThrow(/incomplete/)
      expect(graphql).toHaveBeenCalledTimes(2)
    }
  })
  it('rejects a cycle of cursors before it can count any lines twice', async () => {
    const page = (endCursor: string) => ({ order: { lineItems: { nodes: scalars, pageInfo: { hasNextPage: true, endCursor } } } })
    const graphql = vi.fn().mockResolvedValueOnce(order(scalars, true))
      .mockResolvedValueOnce(page('a')).mockResolvedValueOnce(page('b')).mockResolvedValueOnce(page('a')).mockResolvedValueOnce(order(scalars))
    await expect(readDispatchOrder(client(graphql), '1')).rejects.toThrow(/incomplete/)
    expect(graphql).toHaveBeenCalledTimes(4)
  })
})

describe('the fulfilment mutation', () => {
  it('sends company, number, notifyCustomer and whole fulfilment orders', async () => {
    const graphql = vi.fn().mockResolvedValue({ fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/9' }, userErrors: [] } })
    expect(await createFulfillment(client(graphql), { fulfillmentOrderIds: ['gid://shopify/FulfillmentOrder/1'], company: 'DTDC', number: 'X1234567' })).toEqual({ id: 'gid://shopify/Fulfillment/9' })
    expect(graphql.mock.calls[0][1]).toEqual({ fulfillment: { notifyCustomer: true, trackingInfo: { company: 'DTDC', number: 'X1234567' }, lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/1' }] } })
  })
  it('turns userErrors into one sentence', async () => {
    const graphql = vi.fn().mockResolvedValue({ fulfillmentCreate: { fulfillment: null, userErrors: [{ field: null, message: 'Fulfillment order is not open.' }] } })
    await expect(createFulfillment(client(graphql), { fulfillmentOrderIds: ['x'], company: 'DTDC', number: 'X1234567' })).rejects.toThrow('Fulfillment order is not open.')
  })
  it('names the missing scopes', () => { expect(dispatchShopifyError(new Error('Access denied for fulfillmentOrders field.'))).toMatch(/write_merchant_managed_fulfillment_orders/) })
})

describe('releasing a hold (D191, R7.8)', () => {
  it('releases only the named holds of each fulfilment order, one mutation each', async () => {
    const graphql = vi.fn().mockResolvedValue({ fulfillmentOrderReleaseHold: { fulfillmentOrder: { id: 'x', status: 'OPEN' }, userErrors: [] } })
    await releaseHolds(client(graphql), [{ fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/1', holdIds: ['gid://shopify/FulfillmentHold/7'] }, { fulfillmentOrderId: 'gid://shopify/FulfillmentOrder/2', holdIds: ['gid://shopify/FulfillmentHold/8'] }])
    expect(graphql.mock.calls.map(([query, variables]) => [query.includes('fulfillmentOrderReleaseHold(id: $id, holdIds: $holdIds)'), variables])).toEqual([
      [true, { id: 'gid://shopify/FulfillmentOrder/1', holdIds: ['gid://shopify/FulfillmentHold/7'] }], [true, { id: 'gid://shopify/FulfillmentOrder/2', holdIds: ['gid://shopify/FulfillmentHold/8'] }]])
  })
  it("throws Shopify's own words on a refusal, and when Shopify does not answer", async () => {
    const one = [{ fulfillmentOrderId: 'x', holdIds: ['h'] }]
    await expect(releaseHolds(client(vi.fn().mockResolvedValue({ fulfillmentOrderReleaseHold: { userErrors: [{ field: ['id'], message: 'The fulfillment order is not on hold.' }] } })), one)).rejects.toThrow('The fulfillment order is not on hold.')
    await expect(releaseHolds(client(vi.fn().mockResolvedValue({ fulfillmentOrderReleaseHold: null })), one)).rejects.toThrow('Shopify did not answer the hold release.')
  })
})

describe('reading many orders at once (D215, the last check on paper)', () => {
  const raw = (n: number) => ({ id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, closed: false, cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'IN_PROGRESS', note: null, tags: [], phone: null, shippingAddress: null,
    fulfillments: [], fulfillmentOrders: { nodes: [fo()], pageInfo: { hasNextPage: false } }, lineItems: { nodes: [], pageInfo: { hasNextPage: false } } })
  it('reads 25 orders a call with the very fields one order is read with, and maps each as readDispatchOrder does', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `gid://shopify/Order/${i + 1}`)
    const graphql = vi.fn(async (_query: string, { ids: asked }: { ids: string[] }) => ({ nodes: asked.map(id => raw(Number(id.split('/').pop()))) }))
    const orders = await readDispatchOrders(client(graphql), ids)
    expect(graphql.mock.calls.map(([, variables]) => variables.ids.length)).toEqual([25, 5])
    expect(graphql.mock.calls.every(([query]) => query.includes('nodes(ids: $ids)') && !query.includes('mutation'))).toBe(true)
    const one = await readDispatchOrder(client(vi.fn().mockResolvedValue({ order: raw(7) })), '7')
    expect(orders.get('gid://shopify/Order/7')).toEqual(one)
    expect(orders.size).toBe(30)
    for (const part of ['fulfillmentHolds { id reason }', 'supportedActions { action }', 'lineItems(first: 100) { nodes { remainingQuantity } pageInfo { hasNextPage } }', 'fulfillments(first: 50)']) expect(graphql.mock.calls[0][0]).toContain(part)
  })
  it('leaves out an order Shopify does not return (deleted, or too old for the app)', async () => {
    const graphql = vi.fn().mockResolvedValue({ nodes: [raw(1), null] })
    const orders = await readDispatchOrders(client(graphql), ['gid://shopify/Order/1', 'gid://shopify/Order/2'])
    expect([...orders.keys()]).toEqual(['gid://shopify/Order/1'])
  })
})
