/** D242 — what an agent's picture swap may do to a product in Shopify: never its stock (BK789 went from 12 to 24 on 2026-12-13), never a rejected picture, never a live product. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProductSetArgs } from '@/lib/shopify/product-set'

const productSet = vi.fn<(client: unknown, args: ProductSetArgs) => Promise<{ id: string }>>(async () => ({ id: 'gid://shopify/Product/10' }))
const occupant = {
  id: 'gid://shopify/Product/10', handle: 'rings-004', title: 'Rings 004', createdAt: '2026-12-01T01:00:00.000Z', status: 'DRAFT',
  variants: { nodes: [{ id: 'gid://shopify/ProductVariant/6', sku: 'RS004', inventoryQuantity: 6, selectedOptions: [{ name: 'Size', value: '6' }] }] },
}
vi.mock('@/lib/shopify/product-set', async (actual) => ({
  ...(await actual<typeof import('@/lib/shopify/product-set')>()),
  productSet: (client: unknown, args: ProductSetArgs) => productSet(client, args),
  readProductByHandle: async () => occupant,
  readProductMedia: async () => [{ id: 'gid://shopify/MediaImage/1', status: 'READY' }],
  primaryLocationId: async () => 'gid://shopify/Location/1',
}))
vi.mock('@/lib/shopify/publications', () => ({ publishToSalesChannels: async () => [] }))
vi.mock('@/lib/shopify/gst-switch', async (actual) => ({ ...(await actual<typeof import('@/lib/shopify/gst-switch')>()), readGstInclusive: async () => false }))

import { publishProduct } from '@/lib/publish/publish-product'
import type { ShopifyClient } from '@/lib/shopify/client'
import { buildInput } from '@/lib/shopify/product-set'

const TABLES: Record<string, unknown> = {
  product_drafts: {
    id: 'd', category_id: 'cat', subcategory_id: null, material_id: null, custom_material: '316L', description_override: null, title_suffix: null, price_paise: 12_000,
    weight_g: 0, stock: 24, variant_kind: 'size', sku_scheme: 'legacy', status: 'assembling', reserved_sku: 'RS004', reserved_handle: 'rings-004',
    shopify_product_id: occupant.id, created_at: '2026-12-01T00:00:00.000Z',
  },
  categories: { id: 'cat', name: 'Rings', sku_prefix: 'RS', title_pattern: 'Rings {n}', shopify_tag: 'Rings', shopify_taxonomy_category_id: null, default_weight_g: 0, default_stock: 0, product_type: null, default_description: null, material_choices: null, material_label: null },
  product_draft_variants: [{ position: 0, option_value: '6', size_value: null, stock: 12 }, { position: 1, option_value: '8', size_value: null, stock: 12 }],
}
const IDENTITY = { draft_id: 'd', sku: 'RS004', sku_number: 4, handle: 'rings-004', title: 'Rings 004', shopify_tag: 'Rings', reused: true }
function answer(data: unknown) {
  const q = { select: () => q, eq: () => q, order: () => q, single: async () => ({ data, error: null }), then: (r: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(r) }
  return q
}
const db = { from: (t: string) => answer(TABLES[t] ?? []), rpc: (n: string) => (n === 'reserve_draft_identity' ? answer(IDENTITY) : Promise.resolve({ data: null, error: null })) } as unknown as SupabaseClient

async function quantities(freshMedia: boolean) {
  await publishProduct(db, {} as ShopifyClient, 'd', { requireImages: false, shopifyStatus: 'DRAFT', freshMedia })
  const input = buildInput(productSet.mock.calls[0][1]) as { variants: { inventoryQuantities?: { quantity: number }[] }[] }
  return input.variants.map((v) => v.inventoryQuantities?.[0].quantity ?? 'left alone')
}

describe('D242: stock on a picture swap', () => {
  beforeEach(() => productSet.mockClear())
  it('leaves the stock of a size Shopify already has, and still seeds one it does not', async () => {
    expect(await quantities(true)).toEqual(['left alone', 12])
  })
  it('Save draft sends Loupe’s stock as before', async () => {
    expect(await quantities(false)).toEqual([12, 12])
  })
})

describe('D242: which picture, and which product', () => {
  const draft = TABLES.product_drafts as { status: string }
  beforeEach(() => productSet.mockClear())
  afterEach(() => { draft.status = 'assembling'; occupant.status = 'DRAFT'; delete TABLES.product_draft_images })
  const push = (shopifyStatus: 'DRAFT' | 'ACTIVE' = 'DRAFT') =>
    publishProduct(db, {} as ShopifyClient, 'd', { requireImages: false, shopifyStatus, signImageUrl: async (key) => `https://img.test/${key}` })

  it('a plain save uploads the version he chose; the one picture in Shopify is the one he rejected', async () => {
    TABLES.product_draft_images = [{ image_version_id: 'v1', position: 0, shopify_media_id: null, colours: null, image_versions: { id: 'v1', storage_key: 'k/v1.png', intake_file_id: 'f', intake_files: { id: 'f', filename: 'ring.png', product_description: null } } }]
    await push()
    expect(productSet.mock.calls[0][1].files?.[0]).toMatchObject({ mediaId: null, originalSource: 'https://img.test/k/v1.png' })
  })
  it('never turns a listed product back into a draft', async () => {
    draft.status = 'published'
    await expect(push()).rejects.toThrow('already listed')
    draft.status = 'assembling'
    occupant.status = 'ACTIVE'
    await expect(push()).rejects.toThrow('already live')
    expect(productSet).not.toHaveBeenCalled()
  })
})
