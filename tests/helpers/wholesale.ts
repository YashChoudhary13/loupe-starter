import { vi } from 'vitest'
import type { ShopifyClient } from '@/lib/shopify/client'
import { shopOrder } from './scan-world'

/** The dispatch fragment asks only hasNextPage. Only subsequent calls can return a cursor. */
export function wholesale(count = 130) {
  const order = shopOrder(1)
  const lines = Array.from({ length: count }, (_, i) => ({
    sku: 'R' + i, title: 'Ring', variantTitle: null, quantity: 1, requiresShipping: true, unfulfilledQuantity: i < 20 ? 0 : 1,
  }))
  const remaining = lines.map(line => ({ remainingQuantity: line.unfulfilledQuantity }))
  const first = <T>(nodes: T[]) => ({ nodes: nodes.slice(0, 100), pageInfo: { hasNextPage: nodes.length > 100 } })
  const raw = {
    id: order.id, name: order.name, closed: false, cancelledAt: null, shippingAddress: order.shippingAddress,
    displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'IN_PROGRESS', fulfillments: [], lineItems: first(lines),
    fulfillmentOrders: first([{ id: 'fo1', status: 'IN_PROGRESS', supportedActions: [{ action: 'CREATE_FULFILLMENT' }], lineItems: first(remaining) }]),
  }
  const graphql = vi.fn(async (query: string, { id, after }: { id: string; after?: string | null }) => {
    if (query.includes('nodes(ids:')) return { nodes: [raw] }
    if (!query.includes('after:')) return { order: raw }
    const start = Number(after), end = start + 250
    const page = <T>(nodes: T[]) => ({ nodes: nodes.slice(start, end), pageInfo: { hasNextPage: end < count, endCursor: String(end) } })
    if (id === order.id && query.includes('order(id: $id)')) return { order: { lineItems: page(lines) } }
    if (id === 'fo1' && query.includes('fulfillmentOrder(id: $id)')) return { fulfillmentOrder: { lineItems: page(remaining) } }
    throw new Error('Wrong node')
  })
  return { client: { graphql } as unknown as ShopifyClient, graphql, raw, lines }
}
