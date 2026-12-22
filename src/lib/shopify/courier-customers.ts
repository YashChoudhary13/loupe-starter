import 'server-only'
import { choiceLabel, courierTags, DOMESTIC, preference, type CustomerChoice, type Domestic } from '@/lib/slips/preference'
import { supabaseServer } from '@/lib/supabase/server'
import type { ShopifyClient } from './client'

/**
 * The customers whose orders go by a courier of their own (D227): a `Courier:<name>` tag on the Shopify customer profile, the only
 * place it is kept. The list, the search and the one writer of that tag; Print slips reads the tag again at every print.
 */
export type CourierCustomer = { id: string; name: string; phone: string | null; email: string | null; place: string; orders: number; courier: CustomerChoice['courier']; adminUrl: string }
type Raw = { id: string; tags: string[]; displayName: string | null; numberOfOrders: string | number; defaultPhoneNumber: { phoneNumber: string | null } | null; defaultEmailAddress: { emailAddress: string | null } | null
  defaultAddress: { phone: string | null; city: string | null; province: string | null; zip: string | null } | null }
const FIELDS = 'id tags displayName numberOfOrders defaultPhoneNumber { phoneNumber } defaultEmailAddress { emailAddress } defaultAddress { phone city province zip }'
const FIND = `query CourierCustomers($query: String!, $first: Int!) { customers(first: $first, query: $query) { nodes { ${FIELDS} } pageInfo { hasNextPage } } }`

const read = (client: ShopifyClient, raw: Raw): CourierCustomer => ({
  id: raw.id, name: raw.displayName?.trim() || 'No name', phone: raw.defaultPhoneNumber?.phoneNumber ?? raw.defaultAddress?.phone ?? null, email: raw.defaultEmailAddress?.emailAddress ?? null,
  place: [raw.defaultAddress?.city, raw.defaultAddress?.province, raw.defaultAddress?.zip].filter(Boolean).join(', '), orders: Number(raw.numberOfOrders) || 0, courier: preference([{ customer: raw }]),
  adminUrl: `https://${client.config.storeDomain}/admin/customers/${raw.id.split('/').pop()}`,
})
async function find(client: ShopifyClient, query: string, first: number) {
  const { customers } = await client.graphql<{ customers: { nodes: Raw[]; pageInfo: { hasNextPage: boolean } } }>(FIND, { query, first })
  return { customers: customers.nodes.map(raw => read(client, raw)), more: customers.pageInfo.hasNextPage }
}

/** Shopify finds a whole tag only, never `Courier:*`, so each value is asked by name.
 * ponytail: the first 250 (two on 22 Dec 2026); `more` says when there are others. A mistyped tag (`Courier:Bluedart`) is not found here;
 * that customer's next order waits red on Print slips. */
export const listCourierCustomers = (client: ShopifyClient) => find(client, [...DOMESTIC.map(choiceLabel), 'Speed Post'].map(label => `tag:'Courier:${label}'`).join(' OR '), 250)

/** By phone number (its last ten digits, as Shopify finds the customer's own and the address's), order number, name or email. */
export async function searchCustomers(client: ShopifyClient, typed: string) {
  const text = typed.trim().slice(0, 100), order = /^(?:qimati|#)?\s*(\d{1,7})$/i.exec(text)
  if (order) {
    const n = Number(order[1])
    const { orders } = await client.graphql<{ orders: { nodes: { name: string; customer: Raw | null }[] } }>(`query OrderCustomer($query: String!) { orders(first: 5, query: $query) { nodes { name customer { ${FIELDS} } } } }`, { query: `name:Qimati${n} OR name:#${n} OR name:${n}` })
    const customer = orders.nodes.find(node => Number(node.name.replace(/\D/g, '')) === n)?.customer
    return { customers: customer ? [read(client, customer)] : [], more: false }
  }
  const digits = /^[\d\s+().-]+$/.test(text) ? text.replace(/\D/g, '') : null
  if (digits !== null && digits.length < 10) throw new Error('Type the whole phone number, ten digits.')
  // Shopify's search signs are taken out, so a typed name stays a name.
  const words = text.replace(/[^\p{L}\p{M}\p{N}@.+_\- ]/gu, ' ').replace(/(^|\s)-+/g, ' ').trim()
  if (!words) throw new Error('Type a phone number, an order number, a name or an email.')
  return find(client, digits?.slice(-10) ?? words, 25)
}
export async function readCustomer(client: ShopifyClient, id: string): Promise<{ customer: CourierCustomer; tags: string[] } | null> {
  const { customer } = await client.graphql<{ customer: Raw | null }>(`query CourierCustomer($id: ID!) { customer(id: $id) { ${FIELDS} } }`, { id })
  return customer && { customer: read(client, customer), tags: customer.tags }
}

/** Only the courier tag changes; labels, fulfilments and other tags stay. `tags`: the profile's, read just now. */
export async function saveCourierTag(client: ShopifyClient, id: string, tags: readonly string[], next: Domestic | null, by: string): Promise<void> {
  const want = next && `Courier:${choiceLabel(next)}`, same = (tag: string) => tag.toLowerCase() === want?.toLowerCase()
  const change = async (op: 'tagsAdd' | 'tagsRemove', changed: string[]) => {
    type Result = { node: { id: string; tags: string[] } | null; userErrors: unknown[] }
    const data = await client.graphql<Record<typeof op, Result>>(`mutation CustomerCourier($id: ID!, $tags: [String!]!) {
      ${op}(id: $id, tags: $tags) { node { id ... on Customer { tags } } userErrors { field message } }
    }`, { id, tags: changed })
    const result = data[op]
    if (!result?.node || result.node.id !== id || result.userErrors.length) throw new Error('Check the courier tags on the Shopify customer profile.')
    return courierTags(result.node.tags)
  }
  // Add first so a failed removal leaves a visible conflict instead of routing by default.
  let saved = want ? await change('tagsAdd', [want]) : []
  if (want && !saved.some(same)) throw new Error('The courier was not confirmed. Check the customer profile in Shopify.')
  const old = courierTags(tags).filter(tag => !same(tag))
  if (old.length) saved = await change('tagsRemove', old)
  if (preference([{ customer: { tags: saved } }]) !== next) throw new Error('Check the courier tags on the Shopify customer profile.')
  const { error } = await supabaseServer().from('events').insert({ entity_type: 'courier_customer', entity_id: null, event: 'courier.customer_saved', detail: { customer: id, from: courierTags(tags), to: want }, actor: by })
  if (error) console.error('courier choice not logged', id, error.message)
}
