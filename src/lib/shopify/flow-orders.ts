import type { FlowOrder } from '@/lib/flow/react'
import type { ShopifyClient } from './client'
import { allLines, ORDER, toOrder, type RawOrder } from './slip-orders'

/**
 * The order watcher's Shopify reads (D195, design §2.5). Read only: the watcher never writes to an order.
 * The changed orders are found by id alone (250 a page, cheap), and only those with an unsettled slip row are then read
 * whole, with the slips' own fragment (B's `ORDER`, so "held" and the address read exactly as at print) plus what says
 * the order was cancelled or sent.
 */
const FLOW_ORDER = `${ORDER} closed fulfillments(first: 10) { id status createdAt trackingInfo { company number } }`
interface RawFlowOrder extends RawOrder { closed: boolean; fulfillments: { id: string; status: string; createdAt: string; trackingInfo: { company: string | null; number: string | null }[] }[] }
/** 100 pages of 250: 25,000 orders changed in one window. Without `read_all_orders` Shopify returns only the last 60
 * days' orders (about 6,000 at today's pace), so only something badly wrong reaches it. */
export const MAX_ID_PAGES = 100

/** Ids of every order updated at or after `since`, all statuses (a cancelled order is what R5.2 looks for). */
export async function updatedOrderIds(client: ShopifyClient, since: string): Promise<string[]> {
  const query = `updated_at:>='${new Date(since).toISOString().replace(/\.\d+Z$/, 'Z')}'`
  const ids = new Set<string>()
  let after: string | null = null
  for (let page = 0; page < MAX_ID_PAGES; page++) {
    const data: { orders: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await client.graphql(`
      query LoupeWatchChanged($query: String!, $after: String) {
        orders(first: 250, after: $after, query: $query, sortKey: UPDATED_AT) { pageInfo { hasNextPage endCursor } nodes { id } }
      }`, { query, after })
    for (const node of data.orders.nodes) ids.add(node.id)
    if (!data.orders.pageInfo.hasNextPage) return [...ids]
    if (!data.orders.pageInfo.endCursor) throw new Error('Shopify returned an incomplete page of changed orders.')
    after = data.orders.pageInfo.endCursor
  }
  throw new Error(`More than ${MAX_ID_PAGES * 250} orders changed since ${since}; the watcher read none of them.`)
}

/** These orders, fresh, every line; one Shopify cannot return (deleted, too old for the app) is left out. */
export async function readFlowOrders(client: ShopifyClient, ids: readonly string[]): Promise<FlowOrder[]> {
  const orders: FlowOrder[] = []
  for (let start = 0; start < ids.length; start += 25) {
    const data = await client.graphql<{ nodes: (RawFlowOrder | null)[] }>(`query LoupeWatchOrders($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { ${FLOW_ORDER} } } }`, { ids: ids.slice(start, start + 25) })
    for (const raw of data.nodes) {
      if (!raw?.id) continue
      orders.push({
        ...toOrder(raw, await allLines(client, raw)), cancelledAt: raw.cancelledAt, closed: raw.closed,
        fulfillments: raw.fulfillments.map(f => ({ id: f.id, status: f.status, createdAt: f.createdAt, tracking: f.trackingInfo.map(info => ({ company: info.company, number: info.number })) })),
      })
    }
  }
  return orders
}
