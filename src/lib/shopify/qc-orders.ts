import type { ShopifyClient } from './client'
import type { QcHold, QcLine, QcOrder } from '@/lib/qc/types'
import { orderGid } from '@/lib/qc/validation'
import { holdReason, PAID as FULLY_PAID, type HoldFacts } from '@/lib/slips/plan'

// The same words as the hold list's paper (G, `reasonWord`). `holdReason`'s own text quotes the note, which can carry a
// phone number, so only these words leave this file. A part refund is not a cancel (R5.2).
const WHY: readonly [RegExp, string][] = [[/(^|; )on hold in Shopify/, 'on hold in Shopify'], [/(^|; )scheduled in Shopify/, 'scheduled in Shopify'], [/(^|; )note says/, 'hold word in note'], [/(^|; )tag /, 'hold tag']]
export function qcHold(o: HoldFacts & { cancelledAt: string | null; financialStatus: string }): QcHold {
  // A read that lost a hold fact must not read clear: it fails, and the screen says it could not check (D201 review).
  if ((o.note as unknown) === undefined || !Array.isArray(o.tags) || !Array.isArray(o.fulfillmentOrders)) throw new Error('Shopify did not say whether this order is on hold. Refresh before packing it.')
  if (o.cancelledAt) return { state: 'cancelled', why: ['cancelled'] }
  if (o.financialStatus === 'REFUNDED') return { state: 'cancelled', why: ['refunded'] }
  const reason = holdReason(o)
  // The words are matched on the rule's text without the note, and the note is asked on its own, so a note such as
  // "wait; tag 2 boxes" cannot add a word it does not mean.
  const rest = holdReason({ ...o, note: null }), byNote = !!holdReason({ note: o.note, tags: [], fulfillmentStatus: '', fulfillmentOrders: [] })
  const why = WHY.filter(([pattern, word]) => word === 'hold word in note' ? byNote : pattern.test(rest)).map(([, word]) => word)
  if (reason && !why.length) why.push('on hold')
  if (!FULLY_PAID.has(o.financialStatus)) why.push('not fully paid')
  return { state: why.length ? 'held' : 'clear', why }
}

export interface QcOrderSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  displayFulfillmentStatus: string
  displayFinancialStatus: string
  hold: QcHold
}
interface RawSummary extends Omit<QcOrderSummary, 'hold'> { cancelledAt: string | null; note: string | null; tags: string[] }
interface PageInfo { hasNextPage: boolean; endCursor: string | null }
interface RawLine {
  id: string; title: string; variantTitle: string | null; sku: string | null
  requiresShipping: boolean; unfulfilledQuantity: number
  image: { url: string } | null
  variant: { id: string; sku: string | null; barcode: string | null; title: string } | null
}
interface RawOrder {
  id: string; name: string; updatedAt: string; cancelledAt: string | null; displayFulfillmentStatus: string
  displayFinancialStatus: string; note: string | null; tags: string[]; fulfillmentOrders: { nodes: { status: string }[] }
  lineItems: { nodes: RawLine[]; pageInfo: PageInfo }
}
const headerFields = 'id name updatedAt cancelledAt displayFulfillmentStatus displayFinancialStatus note tags fulfillmentOrders(first: 10) { nodes { status } }'
/** Qimati is prepaid only: an unpaid order is not ready to pack, so it stays off the QC list. */
export const PAID = '(financial_status:paid OR financial_status:partially_paid OR financial_status:partially_refunded)'

export function qcShopifyError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Shopify did not answer.'
  if (/access denied|read_orders|permission|access scope/i.test(message)) return 'Loupe cannot read Shopify orders yet. Ask the store owner to enable read_orders for the Loupe Shopify app, then reopen QC. Older orders also need read_all_orders.'
  return message
}

export async function listQcOrders(client: ShopifyClient, search = '', after: string | null = null) {
  const term = search.trim()
  if (term.length > 60 || (term && !/^[#\w -]+$/.test(term))) throw new Error('Search by order number, for example Qimati5019.')
  if (after && (after.length > 1500 || !/^[a-zA-Z0-9+/=_-]+$/.test(after))) throw new Error('Invalid order page. Return to the first page.')
  // A searched order number is shown whatever its payment state, so a specific order can always be opened.
  // Orders on hold are listed and checked like any other: the team checks an order and then holds it, so the hold is shown, not enforced (owner, 2026-09-28).
  const query = `status:open (fulfillment_status:unfulfilled OR fulfillment_status:partial OR fulfillment_status:on_hold)${term ? ` name:${JSON.stringify(term.replace(/^#/, ''))}` : ` ${PAID}`}`
  const data = await client.graphql<{ orders: { nodes: RawSummary[]; pageInfo: PageInfo } }>(`
    query LoupeQcOrders($query: String!, $after: String) {
      orders(first: 250, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
        nodes { id name createdAt updatedAt cancelledAt note tags displayFulfillmentStatus displayFinancialStatus }
        pageInfo { hasNextPage endCursor }
      }
    }`, { query, after })
  if (data.orders.pageInfo.hasNextPage && !data.orders.pageInfo.endCursor) throw new Error('Shopify returned an incomplete order page. Refresh before continuing.')
  // ponytail: no fulfilment orders on 250 rows (query cost), so a hold on only part of an order shows when it opens, not here.
  const nodes = data.orders.nodes.map(({ cancelledAt, note, tags, ...order }): QcOrderSummary => ({ ...order,
    hold: qcHold({ cancelledAt, note, tags, fulfillmentStatus: order.displayFulfillmentStatus, financialStatus: order.displayFinancialStatus, fulfillmentOrders: [] }) }))
  return { nodes, pageInfo: data.orders.pageInfo }
}

/** Paginate every order line, then verify the order did not change while paging. */
export async function readQcOrder(client: ShopifyClient, id: string): Promise<QcOrder> {
  const gid = orderGid(id)
  for (let attempt = 0; attempt < 3; attempt++) {
    let after: string | null = null
    let first: RawOrder | null = null
    const lines: QcLine[] = []
    const seen = new Set<string>()
    let changed = false
    for (let page = 0; page < 100; page++) {
      const data: { order: RawOrder | null } = await client.graphql(`
        query LoupeQcOrder($id: ID!, $after: String) {
          order(id: $id) {
            ${headerFields}
            lineItems(first: 100, after: $after) {
              nodes { id title variantTitle sku requiresShipping unfulfilledQuantity image { url(transform: { maxWidth: 320, maxHeight: 320 }) } variant { id sku barcode title } }
              pageInfo { hasNextPage endCursor }
            }
          }
        }`, { id: gid, after })
      const order = data.order
      if (!order) throw new Error('This order is unavailable. It may have been deleted, or the app cannot read orders this old.')
      first ??= order
      if (first.updatedAt !== order.updatedAt || first.cancelledAt !== order.cancelledAt) { changed = true; break }
      for (const line of order.lineItems.nodes) {
        if (seen.has(line.id)) throw new Error('Shopify repeated an order line. Refresh before scanning.')
        seen.add(line.id)
        // unfulfilledQuantity, not fulfillableQuantity: Shopify reports 0 fulfillable on every line of an order on hold, and the two
        // agree everywhere else (all 37 open orders not on hold, 2026-09-29). Refunded or removed units are excluded from both (D138).
        if (!Number.isSafeInteger(line.unfulfilledQuantity) || line.unfulfilledQuantity < 0) throw new Error('Shopify returned an invalid remaining quantity. Review the order in Shopify.')
        if (!line.requiresShipping || line.unfulfilledQuantity === 0) continue
        lines.push({ id: line.id, variantId: line.variant?.id ?? null, title: line.title,
          variantTitle: line.variant?.title === 'Default Title' ? null : (line.variant?.title ?? line.variantTitle),
          sku: line.variant?.sku ?? line.sku, barcode: line.variant?.barcode ?? null, required: line.unfulfilledQuantity,
          image: /^https:\/\/cdn\.shopify\.com\//.test(line.image?.url ?? '') ? line.image!.url : null })
      }
      if (!order.lineItems.pageInfo.hasNextPage) {
        // A single page is one consistent Shopify response; only a paged read needs the header re-checked for a mid-read edit.
        if (page > 0) {
          const final = await client.graphql<{ order: Omit<RawOrder, 'lineItems'> | null }>(`
            query LoupeQcOrderVersion($id: ID!) { order(id: $id) { ${headerFields} } }`, { id: gid })
          if (!final.order || first.updatedAt !== final.order.updatedAt || first.cancelledAt !== final.order.cancelledAt) { changed = true; break }
        }
        const hold = qcHold({ cancelledAt: first.cancelledAt, note: first.note, tags: first.tags, fulfillmentStatus: first.displayFulfillmentStatus,
          financialStatus: first.displayFinancialStatus, fulfillmentOrders: first.fulfillmentOrders?.nodes })
        // Cancelled locks the checklist (the RPC refuses every action on a blocked snapshot); a hold does not (D138, D201).
        const blockedReason = hold.state === 'cancelled' ? 'Cancelled, do not send.'
          : first.displayFulfillmentStatus === 'SCHEDULED' ? 'This order is scheduled. Resolve its fulfillment status in Shopify before QC.'
          : lines.length === 0 ? 'There are no remaining shipping units to check.'
          : lines.some(line => !line.variantId) ? 'This order includes a custom or deleted variant. Resolve that line in Shopify before barcode QC.'
          : null
        return { id: gid, name: first.name, updatedAt: first.updatedAt, cancelledAt: first.cancelledAt,
          fulfillmentStatus: first.displayFulfillmentStatus, lines, blockedReason, hold }
      }
      const next = order.lineItems.pageInfo.endCursor
      if (!next || after === next) throw new Error('Shopify could not load every order line. No QC changes were saved.')
      after = next
    }
    if (!changed) throw new Error('This order has too many lines for QC. No partial order was accepted.')
  }
  throw new Error('This order is changing in Shopify. Wait for those edits to finish, then reopen QC.')
}
