import type { ShopifyClient } from './client'
import { listOpenOrders, readOrders } from './slip-orders'

/** Customers whose orders go to their saved address (owner, 22 Dec 2026): Shiprocket Checkout can create a paid order with no
 * address at all, and its slip then prints Need Address. The Shopify customer tag `Address:Saved` marks them, beside the
 * `Courier:` tag. Only an order without an address is filled; one the customer typed at checkout is never replaced. */
const SAVED = /^address\s*:\s*saved$/i
export const usesSavedAddress = (tags: readonly string[]): boolean => tags.some(tag => SAVED.test(tag.trim()))
/** What a parcel needs of a saved address before an order may be sent to it. */
export const completeAddress = (saved: { address1?: string | null; city: string | null; zip: string | null } | null | undefined): boolean => !!saved?.address1 && !!saved.city && /^\d{6}$/.test(saved.zip?.trim() ?? '')
const FIELDS = 'firstName lastName company address1 address2 city provinceCode zip countryCodeV2 phone'
type Saved = Record<'firstName' | 'lastName' | 'company' | 'address1' | 'address2' | 'city' | 'provinceCode' | 'zip' | 'countryCodeV2' | 'phone', string | null>

/** True when the order now carries the customer's saved address. */
async function fill(client: ShopifyClient, orderId: string): Promise<boolean> {
  const { order } = await client.graphql<{ order: { shippingAddress: { zip: string | null } | null; customer: { tags: string[]; defaultAddress: Saved | null } | null } | null }>(
    `query LoupeSavedAddress($id: ID!) { order(id: $id) { shippingAddress { zip } customer { tags defaultAddress { ${FIELDS} } } } }`, { id: orderId })
  const saved = order?.customer?.defaultAddress
  if (!order || order.shippingAddress || !usesSavedAddress(order.customer?.tags ?? [])) return false
  if (!saved || !completeAddress(saved)) return false
  const { countryCodeV2, ...address } = saved
  const { orderUpdate } = await client.graphql<{ orderUpdate: { userErrors: { message: string }[] } | null }>(
    `mutation LoupeUseSavedAddress($input: OrderInput!) { orderUpdate(input: $input) { userErrors { field message } } }`, { input: { id: orderId, shippingAddress: { ...address, countryCode: countryCodeV2 } } })
  if (!orderUpdate || orderUpdate.userErrors.length) throw new Error(orderUpdate?.userErrors.map(error => error.message).join(' ') || 'Shopify did not answer the address update.')
  return true
}

/** `listOpenOrders` for the print: marked customers' orders get their saved address first. A failure leaves the order as it
 * was, so it prints Need Address as before and never stops the other slips. */
export async function listForPrint(client: ShopifyClient): ReturnType<typeof listOpenOrders> {
  const list = await listOpenOrders(client), filled: string[] = []
  for (const order of list.orders) if (!order.shippingAddress && order.customer) {
    try { if (await fill(client, order.id)) filled.push(order.id) } catch (cause) { console.error(`${order.name}: saved address not used:`, cause instanceof Error ? cause.message : String(cause)) }
  }
  if (!filled.length) return list
  const fresh = new Map((await readOrders(client, filled).catch(() => [])).map(order => [order.id, order]))
  return { ...list, orders: list.orders.map(order => fresh.get(order.id) ?? order) }
}
