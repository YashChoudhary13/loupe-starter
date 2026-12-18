import 'server-only'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import type { MemberFacts } from './summary'

/** A stopped roster outlives the open-order query and can span several Day windows.
 * Read only the hold and settlement facts. Never infer a cancellation from absence. */
export async function ownerMembers(numbers: readonly number[], picked = new Set<string>(), partial = false) {
  const orders = new Map<number, MemberFacts>()
  if (!numbers.length) return orders
  const client = new ShopifyClient()
  const failed = 'The stopped parcel could not be checked. Ask the owner.'
  // Collect pickup for the whole list before any Shopify batch can fail.
  const ids = new Map<string, number>()
  for (let start = 0; start < numbers.length; start += 200) {
    const part = numbers.slice(start, start + 200)
    const { data, error } = await supabaseServer().from('slip_prints').select('order_number,order_id,strip')
      .eq('shop_domain', client.config.storeDomain).in('order_number', part)
    if (error || !data || (!partial && data.length !== part.length)) throw new Error(failed)
    for (const row of data) {
      ids.set(row.order_id, row.order_number)
      if (row.strip.ownerCancel?.pickedUp) picked.add(row.strip.ownerCancel.number)
    }
  }
  const all = [...ids.keys()]
  for (let start = 0; start < all.length; start += 25) {
    const part = all.slice(start, start + 25)
    type Node = Omit<MemberFacts, 'fulfillmentOrders'> & { id: string; fulfillmentOrders: { nodes: MemberFacts['fulfillmentOrders'] } }
    const read = (ids: string[]) => client.graphql<{ nodes: (Node | null)[] }>(`query StoppedMembers($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Order { id cancelledAt note tags financialStatus: displayFinancialStatus
        fulfillmentStatus: displayFulfillmentStatus fulfillmentOrders(first: 10) { nodes { status } } } }
    }`, { ids })
    const { nodes } = await read(part).catch(async cause => {
      if (!partial) throw cause
      // A GraphQL field error can reject the whole batch. Retry the other nodes once.
      const bad = new Set<number>()
      if (Array.isArray(cause?.detail)) for (const error of cause.detail)
        if (error?.path?.[0] === 'nodes') bad.add(error.path[1])
      const rest = part.filter((_, i) => !bad.has(i))
      return rest.length && rest.length < part.length ? read(rest).catch(() => ({ nodes: [] })) : { nodes: [] }
    })
    for (const node of nodes) {
      const n = node && ids.get(node.id)
      if (node && n && node.fulfillmentOrders?.nodes?.length < 10) orders.set(n, { ...node, tags: node.tags ?? [], fulfillmentOrders: node.fulfillmentOrders.nodes })
    }
  }
  if (!partial && numbers.some(n => !orders.has(n))) throw new Error(failed)
  return orders
}
