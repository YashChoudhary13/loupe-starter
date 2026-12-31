import type { SupabaseClient } from '@supabase/supabase-js'

import type { ShopifyClient } from '@/lib/shopify/client'

/**
 * D243 (owner, 2026-12-31): Find keeps a raw photograph only while its product can be sold. Seven days after a product
 * sold out (or was archived) its phone photographs and Drive original are deleted; a restock is photographed again.
 * The seven days are for a cancelled order that puts the piece back in stock.
 *
 * "Sold out for seven days" needs no history: an order or a stock change moves Shopify's `updatedAt`, so stock 0 on a
 * product nothing has touched for a week has been 0 all week. Any other edit only makes the photograph wait longer.
 */
export const SOLD_OUT_DAYS = 7

export interface ProductStock { readonly status: string; readonly totalInventory: number | null; readonly tracksInventory: boolean; readonly updatedAt: string }
interface RawFile { readonly key: string; readonly thumbs: readonly string[]; readonly photo_ids: readonly string[]; readonly version_id: string | null; readonly products: readonly string[] }

export interface SoldOutDeps {
  readonly db: Pick<SupabaseClient, 'rpc'>
  readonly store: { delete(key: string): Promise<void> }
  readonly readStock: (ids: readonly string[]) => Promise<ReadonlyMap<string, ProductStock | null>>
  readonly now?: () => number
}
export interface SoldOutResult { readonly checked: number; readonly inStock: number; readonly soldOut: number; readonly removed: number; readonly unknownProducts: number; readonly failures: readonly { readonly key: string; readonly reason: string }[] }

/** A DRAFT product is not for sale yet, and one Shopify does not answer for is not known to be gone: both keep their photographs. */
export function goneFromSale(product: ProductStock | null | undefined, before: number): boolean {
  if (!product || !(Date.parse(product.updatedAt) < before)) return false
  return product.status === 'ARCHIVED' || (product.status === 'ACTIVE' && product.tracksInventory && product.totalInventory !== null && product.totalInventory <= 0)
}

export async function removeSoldOutPhotos(options: { days?: number; dryRun?: boolean; actor?: string }, deps: SoldOutDeps): Promise<SoldOutResult> {
  const { data, error } = await deps.db.rpc('raw_photo_products')
  if (error) throw new Error(`raw_photo_products: ${error.message}`)
  const files = (data ?? []) as RawFile[]
  const ids = [...new Set(files.flatMap(file => file.products))]
  const stock = ids.length ? await deps.readStock(ids) : new Map<string, ProductStock | null>()
  const before = (deps.now?.() ?? Date.now()) - (options.days ?? SOLD_OUT_DAYS) * 86_400_000
  const inStock = ids.filter(id => stock.get(id)?.status === 'ACTIVE' && (stock.get(id)?.totalInventory ?? 0) > 0).length
  // A shop with nothing to sell is a bad answer, not a reason to delete every photograph.
  if (ids.length && !inStock) throw new Error(`Shopify says none of ${ids.length} products is in stock; no photograph was deleted.`)

  // Only a photograph every one of whose products is gone from sale, and only the two places raw photographs live.
  const gone = files.filter(file => file.products.length > 0 && /^(intake|originals)\//.test(file.key) && file.products.every(id => goneFromSale(stock.get(id), before)))
  const failures: { key: string; reason: string }[] = []
  let removed = 0
  for (let at = 0; !options.dryRun && at < gone.length; at += 50) {
    const done: RawFile[] = []
    for (const file of gone.slice(at, at + 50)) {
      try {
        for (const key of [...file.thumbs, file.key]) await deps.store.delete(key)
        done.push(file)
      } catch (cause) { failures.push({ key: file.key, reason: cause instanceof Error ? cause.message : String(cause) }) }  // not marked: tried again tomorrow
    }
    const { error: markError } = await deps.db.rpc('mark_raw_photos_removed', {
      p_photo_ids: done.flatMap(file => file.photo_ids), p_version_ids: done.flatMap(file => file.version_id ?? []), p_actor: options.actor ?? 'cron:retention',
    })
    if (markError) throw new Error(`${done.length} photographs were deleted but not recorded: ${markError.message}. Running again is safe.`)
    removed += done.length
  }
  return { checked: files.length, inStock, soldOut: gone.length, removed, unknownProducts: ids.filter(id => !stock.get(id)).length, failures }
}

const STOCK_QUERY = /* GraphQL */ `
  query LoupeRawPhotoStock($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Product { id status tracksInventory updatedAt variants(first: 30) { nodes { inventoryQuantity inventoryPolicy } } } }
  }
`
interface ProductNode extends Omit<ProductStock, 'totalInventory'> { readonly variants: { readonly nodes: readonly { readonly inventoryQuantity: number | null; readonly inventoryPolicy: string }[] } }

/** What can be sold. Shopify's own total nets an oversold size (-3) against one in stock (2) and calls the product sold out. */
function sellable({ variants: { nodes } }: ProductNode): number | null {
  // ponytail: 30 sizes are read and the most any product has is 6; a longer list is not judged at all.
  if (!nodes.length || nodes.length >= 30 || nodes.some(v => v.inventoryQuantity === null || v.inventoryPolicy !== 'DENY')) return null
  return nodes.reduce((sum, v) => sum + Math.max(0, v.inventoryQuantity ?? 0), 0)
}

export async function readProductStock(client: Pick<ShopifyClient, 'graphql'>, ids: readonly string[]): Promise<Map<string, ProductStock | null>> {
  const out = new Map<string, ProductStock | null>()
  for (let at = 0; at < ids.length; at += 50) {
    const batch = ids.slice(at, at + 50)
    const { nodes } = await client.graphql<{ nodes: readonly (ProductNode | null)[] }>(STOCK_QUERY, { ids: batch })
    batch.forEach((id, i) => {
      const node = nodes[i]
      out.set(id, node?.updatedAt ? { status: node.status, tracksInventory: node.tracksInventory, updatedAt: node.updatedAt, totalInventory: sellable(node) } : null)
    })
  }
  return out
}
