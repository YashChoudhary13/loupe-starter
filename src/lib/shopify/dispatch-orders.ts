import { createHash } from 'node:crypto'
import type { ShopifyClient } from './client'
import { PAID } from './qc-orders'
import { orderGid } from '@/lib/qc/validation'
import { OrderUnavailableError, type Carrier, type DispatchOrderDetail, type DispatchOrderSummary } from '@/lib/dispatch/types'
import type { SlipAddress, SlipLine } from '@/lib/slips/types'

const MAX_PAGES = 10
const MAX_LINE_PAGES = 20
interface PageInfo { hasNextPage: boolean; endCursor: string | null }
interface RawAddress { name: string | null; zip: string | null; address1: string | null }
interface RawListed { id: string; name: string; createdAt: string; shippingAddress: RawAddress | null; fulfillmentOrders: { nodes: { id: string; status: string }[] } }
interface Lines<T> { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor?: string | null } }
interface RawFulfillmentOrder { id: string; status: string; fulfillmentHolds?: { id: string; reason: string }[] | null; supportedActions: { action: string }[]; assignedLocation: { location: { id: string } | null } | null; lineItems: Lines<{ remainingQuantity: number }> }
interface RawOrder { id: string; name: string; closed: boolean; cancelledAt: string | null; displayFinancialStatus?: string; displayFulfillmentStatus?: string; note?: string | null; tags?: string[]; phone?: string | null; shippingAddress?: SlipAddress | null; fulfillments: { id: string; status: string; trackingInfo: { company: string | null; number: string | null }[] }[]; fulfillmentOrders: { nodes: RawFulfillmentOrder[]; pageInfo: { hasNextPage: boolean } }; lineItems?: Lines<Omit<SlipLine, 'imageUrl'>> }

export function dispatchShopifyError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Shopify did not answer.'
  if (/access denied|fulfillment_orders|permission|access scope/i.test(message)) return 'Loupe cannot read or fulfil orders yet. In the Shopify Dev Dashboard add read_merchant_managed_fulfillment_orders and write_merchant_managed_fulfillment_orders to the Loupe app, re-approve it, then reload Dispatch.'
  return message
}

/** Same destination → same key. A hash, so no address leaves the server. */
function addressKey(address: RawAddress | null): string {
  if (!address) return ''
  const plain = [address.zip, address.address1].map(part => (part ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')).join('|')
  return createHash('sha256').update(plain).digest('hex').slice(0, 16)
}

/**
 * Open, paid orders with a fulfilment order In progress. Shopify rejects `fulfillment_status:in_progress`
 * as a search term (verified 2026-09-11), so the filter runs on the returned fulfilment orders.
 */
export async function listDispatchOrders(client: ShopifyClient): Promise<{ orders: DispatchOrderSummary[]; truncated: boolean }> {
  const query = `status:open (fulfillment_status:unfulfilled OR fulfillment_status:partial) ${PAID}`
  const orders: DispatchOrderSummary[] = []
  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: { orders: { nodes: RawListed[]; pageInfo: PageInfo } } = await client.graphql(`
      query LoupeDispatchOrders($query: String!, $after: String) {
        orders(first: 30, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
          nodes { id name createdAt shippingAddress { name zip address1 } fulfillmentOrders(first: 10) { nodes { id status } } }
          pageInfo { hasNextPage endCursor }
        }
      }`, { query, after })
    for (const order of data.orders.nodes) {
      if (!order.fulfillmentOrders.nodes.some(item => item.status === 'IN_PROGRESS')) continue
      orders.push({ id: order.id, name: order.name, createdAt: order.createdAt, customer: order.shippingAddress?.name?.trim() || '—', addressKey: addressKey(order.shippingAddress) })
    }
    if (!data.orders.pageInfo.hasNextPage) return { orders, truncated: false }
    if (!data.orders.pageInfo.endCursor) throw new Error('Shopify returned an incomplete order page. Reload Dispatch.')
    after = data.orders.pageInfo.endCursor
  }
  return { orders, truncated: true }
}

const ORDER_LINE = 'sku title variantTitle quantity requiresShipping unfulfilledQuantity'
/** One order as a push or a scan reads it (D191): fulfilment orders (with their holds' reasons, R7.8) and fulfilments, and
 * what a scan also checks — payment, what the packing list's hold rule reads (status, note, tags), and the delivery address
 * the DTDC number was booked for. One fragment for one order and for many (`readDispatchOrders`). */
const DISPATCH_ORDER = `
        id name closed cancelledAt displayFinancialStatus displayFulfillmentStatus note tags phone
        shippingAddress { name phone address1 address2 city provinceCode zip country }
        fulfillments(first: 50) { id status trackingInfo { company number } }
        lineItems(first: 100) { nodes { ${ORDER_LINE} } pageInfo { hasNextPage } }
        fulfillmentOrders(first: 10) {
          nodes { id status fulfillmentHolds { id reason } supportedActions { action } assignedLocation { location { id } } lineItems(first: 100) { nodes { remainingQuantity } pageInfo { hasNextPage } } }
          pageInfo { hasNextPage }
        }`

/** D221. The unchanged first read has no cursor. Replace just a cut connection, starting at the beginning.
 * One node per call keeps the 250 lines out of the nested query. A vanished node mid-read is a failed read. */
async function readLines<T>(client: ShopifyClient, owner: 'order' | 'fulfillmentOrder', id: string): Promise<Lines<T>> {
  const fields = owner === 'order' ? ORDER_LINE : 'remainingQuantity'
  const query = `query LoupeDispatchLines($id: ID!, $after: String) {
    ${owner}(id: $id) { lineItems(first: 250, after: $after) { nodes { ${fields} } pageInfo { hasNextPage endCursor } } }
  }`
  const nodes: T[] = []
  const seen = new Set<string>()
  let after: string | null = null
  for (let page = 0; page < MAX_LINE_PAGES; page++) {
    const data: Record<string, { lineItems: Lines<T> } | null> = await client.graphql(query, { id, after })
    const lines = data[owner]?.lineItems
    if (!lines) throw new Error('Shopify returned an incomplete order. Check the order and try again.')
    nodes.push(...lines.nodes)
    const { hasNextPage, endCursor } = lines.pageInfo
    if (hasNextPage === false) return { nodes, pageInfo: lines.pageInfo }
    if (!endCursor || seen.has(endCursor)) throw new Error('Shopify returned an incomplete line page. Check the order and try again.')
    seen.add(endCursor)
    after = endCursor
  }
  return { nodes, pageInfo: { hasNextPage: true } }
}

async function toDetail(client: ShopifyClient, order: RawOrder): Promise<DispatchOrderDetail> {
  if (order.lineItems?.pageInfo.hasNextPage) order.lineItems = await readLines(client, 'order', order.id)
  for (const item of order.fulfillmentOrders.nodes) {
    if (item.lineItems.pageInfo.hasNextPage) item.lineItems = await readLines(client, 'fulfillmentOrder', item.id)
  }
  return {
    id: order.id, name: order.name, closed: order.closed, cancelledAt: order.cancelledAt,
    financialStatus: order.displayFinancialStatus ?? '', fulfillmentStatus: order.displayFulfillmentStatus ?? '', note: order.note ?? null, tags: order.tags ?? [], phone: order.phone ?? null, shippingAddress: order.shippingAddress ?? null,
    fulfillmentOrdersComplete: !order.fulfillmentOrders.pageInfo.hasNextPage,
    fulfillmentOrders: order.fulfillmentOrders.nodes.map(item => ({
      id: item.id, status: item.status, canFulfil: item.supportedActions.some(action => action.action === 'CREATE_FULFILLMENT'),
      remaining: item.lineItems.nodes.reduce((sum, line) => sum + Math.max(0, line.remainingQuantity), 0),
      locationId: item.assignedLocation?.location?.id ?? null, complete: !item.lineItems.pageInfo.hasNextPage, holds: (item.fulfillmentHolds ?? []).map(hold => ({ id: hold.id, reason: hold.reason })),
    })),
    fulfillments: order.fulfillments.map(item => ({ id: item.id, status: item.status, tracking: item.trackingInfo.map(info => ({ company: info.company, number: info.number })) })),
    // ED2: the very fields `slip-orders.ts` maps for a slip (its image aside), so `slipLines` builds the same keys.
    ...(order.lineItems ? { lines: order.lineItems.nodes.map((line): SlipLine => ({ title: line.title, variantTitle: line.variantTitle, sku: line.sku, quantity: line.quantity, unfulfilledQuantity: line.unfulfilledQuantity, requiresShipping: line.requiresShipping, imageUrl: null })), linesComplete: !order.lineItems.pageInfo.hasNextPage } : {}),
  }
}

/** One order, fresh, for a push or a scan (D191). */
export async function readDispatchOrder(client: ShopifyClient, id: string): Promise<DispatchOrderDetail> {
  const data = await client.graphql<{ order: RawOrder | null }>(`
    query LoupeDispatchOrder($id: ID!) {
      order(id: $id) {${DISPATCH_ORDER}
      }
    }`, { id: orderGid(id) })
  if (!data.order) throw new OrderUnavailableError()
  return toDetail(client, data.order)
}

/** D215 (the last check on paper): these orders, `size` a call through `nodes`, each as `readDispatchOrder` reads it, by
 * order id. One Shopify does not return (deleted, too old for the app) is absent. A call Shopify refuses throws; the
 * caller reads one by one instead. */
export async function readDispatchOrders(client: ShopifyClient, ids: readonly string[], size = 25): Promise<Map<string, DispatchOrderDetail>> {
  const orders = new Map<string, DispatchOrderDetail>()
  for (let start = 0; start < ids.length; start += size) {
    const data = await client.graphql<{ nodes: (RawOrder | null)[] }>(`
    query LoupeDispatchOrdersById($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Order {${DISPATCH_ORDER}
      } }
    }`, { ids: ids.slice(start, start + size).map(orderGid) })
    for (const raw of data.nodes) if (raw?.id) orders.set(raw.id, await toDetail(client, raw))
  }
  return orders
}

/** Releases the named holds of each fulfilment order (D191, R7.8: an older order held at print leaving with its customer's
 * new parcel). Only the holds named (`holdIds`, in 2026-07), so a hold of another reason placed in the seconds before is
 * never freed. Needs `write_merchant_managed_fulfillment_orders`, which the app holds. Call with a single-attempt client;
 * only a re-read says whether the hold is gone. */
export async function releaseHolds(client: ShopifyClient, holds: readonly { fulfillmentOrderId: string; holdIds: readonly string[] }[]): Promise<void> {
  for (const { fulfillmentOrderId: id, holdIds } of holds) {
    const data = await client.graphql<{ fulfillmentOrderReleaseHold: { userErrors: { message: string }[] } | null }>(`
      mutation LoupeDispatchReleaseHold($id: ID!, $holdIds: [ID!]) {
        fulfillmentOrderReleaseHold(id: $id, holdIds: $holdIds) { fulfillmentOrder { id status } userErrors { field message } }
      }`, { id, holdIds })
    const result = data.fulfillmentOrderReleaseHold
    if (!result) throw new Error('Shopify did not answer the hold release.')
    if (result.userErrors.length) throw new Error(result.userErrors.map(error => error.message).join(' '))
  }
}

/** R5.6 (D199): a parcel that came back went again with a new number: it replaces the tracking on the order's existing
 * fulfilment, and the customer is told (`fulfillmentTrackingInfoUpdate`, Admin API 2026-07, needs
 * write_merchant_managed_fulfillment_orders). Call with a single-attempt client; only a re-read says whether it landed. */
export async function updateFulfilmentTracking(client: ShopifyClient, input: { fulfillmentId: string; company: Carrier; number: string }): Promise<void> {
  const data = await client.graphql<{ fulfillmentTrackingInfoUpdate: { userErrors: { message: string }[] } | null }>(`
    mutation LoupeDispatchSendAgain($id: ID!, $tracking: FulfillmentTrackingInput!) {
      fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $tracking, notifyCustomer: true) { fulfillment { id } userErrors { field message } }
    }`, { id: input.fulfillmentId, tracking: { company: input.company, number: input.number } })
  const result = data.fulfillmentTrackingInfoUpdate
  if (!result) throw new Error('Shopify did not answer the tracking change.')
  if (result.userErrors.length) throw new Error(result.userErrors.map(error => error.message).join(' '))
}

/** A courier and its number, or (D196, R6.5) a hand-over: company "By hand" and no number. `numbers` (D199, R5.5): every
 * number of a parcel that went in more than one box, `number` first; Shopify takes `number` or `numbers`, never both
 * (FulfillmentTrackingInput, Admin API 2026-07). */
export type FulfilmentInput = { fulfillmentOrderIds: readonly string[] } & ({ company: Carrier; number: string; numbers?: readonly string[] } | { company: 'By hand'; number: null })
/** Fulfils every remaining item of the given fulfilment orders. Call only with a single-attempt client. The customer is
 * notified either way: the shipped message carries the GST bill (R6.5). */
export async function createFulfillment(client: ShopifyClient, input: FulfilmentInput): Promise<{ id: string }> {
  const trackingInfo = input.number === null ? { company: input.company } : input.numbers?.length ? { company: input.company, numbers: input.numbers } : { company: input.company, number: input.number }
  const data = await client.graphql<{ fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: { message: string }[] } }>(`
    mutation LoupeDispatchFulfil($fulfillment: FulfillmentInput!) {
      fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id } userErrors { field message } }
    }`, { fulfillment: { notifyCustomer: true, trackingInfo, lineItemsByFulfillmentOrder: input.fulfillmentOrderIds.map(id => ({ fulfillmentOrderId: id })) } })
  if (data.fulfillmentCreate.userErrors.length) throw new Error(data.fulfillmentCreate.userErrors.map(error => error.message).join(' '))
  if (!data.fulfillmentCreate.fulfillment) throw new Error('Shopify returned no fulfilment.')
  return { id: data.fulfillmentCreate.fulfillment.id }
}
