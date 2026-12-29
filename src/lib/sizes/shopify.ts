import type { SupabaseClient } from '@supabase/supabase-js'

import { PublishInProgressError } from '@/lib/console/publish-draft'
import { loadPublishInput } from '@/lib/publish/publish-product'
import { ShopifyError } from '@/lib/shopify/errors'
import type { ShopifyClient } from '@/lib/shopify/client'

import { readSizePictures, rememberSizeMedia, SIZE_ALT } from './publish'

/**
 * D241: a size that is read, corrected or taken away after its draft reached Shopify. Only the size picture is added or taken
 * off. The business finishes a draft in Shopify admin (D90), so the product itself is never sent again for a size: that would
 * put Loupe's price, title and pictures over theirs. A product that is live, or was made live in admin, is left alone.
 */

interface Media { readonly id: string; readonly alt: string | null; readonly status: string }
const MEDIA = 'id status media(first: 100) { nodes { id alt status } }'
const READ = /* GraphQL */ `query LoupeSizeMedia($id: ID!) { product(id: $id) { ${MEDIA} } }`
const ADD = /* GraphQL */ `
  mutation LoupeAddSizePicture($product: ProductUpdateInput!, $media: [CreateMediaInput!]) {
    productUpdate(product: $product, media: $media) { product { ${MEDIA} } userErrors { field message } }
  }
`
// Shopify calls this one deprecated for `fileUpdate`, which needs a permission (write_files) Loupe's app was not given.
const REMOVE = /* GraphQL */ `
  mutation LoupeRemoveSizePicture($productId: ID!, $mediaIds: [ID!]!) {
    productDeleteMedia(productId: $productId, mediaIds: $mediaIds) { deletedMediaIds mediaUserErrors { field message } }
  }
`
const SECOND = /* GraphQL */ `
  mutation LoupePlaceSizePicture($id: ID!, $moves: [MoveInput!]!) {
    productReorderMedia(id: $id, moves: $moves) { mediaUserErrors { field message } }
  }
`
interface Product { readonly id: string; readonly status: string; readonly media: { readonly nodes: readonly Media[] } }

function refuse(errors: readonly { message: string }[]): void {
  if (errors.length) throw new ShopifyError(`Shopify refused the size picture: ${errors.map((e) => e.message).join('; ')}`, { kind: 'graphql', retryable: false })
}

/** Throws PublishInProgressError while another push of this draft runs; the caller waits and asks again. */
export async function syncSizePictures(
  db: SupabaseClient, shopify: ShopifyClient, draftId: string, signImageUrl: (storageKey: string) => Promise<string>, actor: string,
): Promise<{ added: number; removed: number } | null> {
  const { data: token, error: leaseError } = await db.rpc('begin_draft_publish', { p_draft_id: draftId, p_lease_seconds: 120, p_actor: actor })
  if (leaseError) {
    if (leaseError.code === '55000') throw new PublishInProgressError()
    throw new Error(leaseError.message)
  }
  try {
    const input = await loadPublishInput(db, draftId)
    // Nothing in Shopify yet: the push that makes the product reads the sizes itself.
    if (!input.draft.shopify_product_id) return null
    const { product } = await shopify.graphql<{ product: Product | null }>(READ, { id: input.draft.shopify_product_id })
    if (product?.status !== 'DRAFT') return null

    const wanted = await readSizePictures(db, input.images)
    const there = new Set(product.media.nodes.filter((m) => m.status !== 'FAILED').map((m) => m.id))
    const kept = new Set(wanted.flatMap((p) => (p.shopifyMediaId && there.has(p.shopifyMediaId) ? [p.shopifyMediaId] : [])))
    const missing = wanted.filter((p) => !p.shopifyMediaId || !kept.has(p.shopifyMediaId))
    const stale = product.media.nodes.filter((m) => m.alt?.startsWith(SIZE_ALT) && !kept.has(m.id)).map((m) => m.id)

    let fresh: readonly Media[] = []
    if (missing.length) {
      const media = await Promise.all(missing.map(async (p) => ({ mediaContentType: 'IMAGE', alt: p.description, originalSource: await signImageUrl(p.storageKey) })))
      const { productUpdate } = await shopify.graphql<{ productUpdate: { product: Product | null; userErrors: { message: string }[] } }>(ADD, { product: { id: product.id }, media })
      refuse(productUpdate.userErrors)
      const before = new Set(product.media.nodes.map((m) => m.id))
      fresh = (productUpdate.product?.media.nodes ?? []).filter((m) => !before.has(m.id))
      await rememberSizeMedia(db, missing, fresh.length === missing.length ? fresh.map((m) => m.id) : [])
    }
    if (stale.length) {
      const { productDeleteMedia } = await shopify.graphql<{ productDeleteMedia: { mediaUserErrors: { message: string }[] } }>(REMOVE, { productId: product.id, mediaIds: stale })
      refuse(productDeleteMedia.mediaUserErrors)
    }
    // Shopify adds at the end. A picture that was there already stays where the business put it.
    if (fresh.length) {
      const moves = fresh.map((m, i) => ({ id: m.id, newPosition: String(i + 1) }))
      const { productReorderMedia } = await shopify.graphql<{ productReorderMedia: { mediaUserErrors: { message: string }[] } }>(SECOND, { id: product.id, moves })
      refuse(productReorderMedia.mediaUserErrors)
    }
    return { added: missing.length, removed: stale.length }
  } finally {
    await db.rpc('end_draft_publish', { p_draft_id: draftId, p_lease_token: token as string })
  }
}
