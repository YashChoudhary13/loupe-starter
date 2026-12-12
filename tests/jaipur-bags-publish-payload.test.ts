/**
 * D185 — what publishProduct sends Shopify for a bag, against a fake database and with every
 * Shopify call mocked: the sub-category text with the print in place, no custom.material, the
 * print in the SEO title, no print tag. A necklace through the same harness keeps its metal.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const productSet = vi.fn<(client: unknown, args: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: 'gid://shopify/Product/1' }))
vi.mock('@/lib/shopify/product-set', async (actual) => ({
  ...(await actual<typeof import('@/lib/shopify/product-set')>()),
  productSet: (client: unknown, args: Record<string, unknown>) => productSet(client, args),
  readProductByHandle: async () => null,
  readProductMedia: async () => null,
  primaryLocationId: async () => 'gid://shopify/Location/1',
}))
vi.mock('@/lib/shopify/publications', () => ({ publishToSalesChannels: async () => [] }))
vi.mock('@/lib/shopify/barcode-lookup', () => ({ assertVariantCodesAvailable: async () => undefined }))
vi.mock('@/lib/match/register', () => ({ registerAfterPublish: async () => undefined }))
vi.mock('@/lib/match/supersede', () => ({ supersedeAfterPublish: async () => undefined }))
// D211: the shop switch qimati.gst_inclusive; off unless a test turns it on.
const gstInclusive = vi.fn(async () => false)
vi.mock('@/lib/shopify/gst-switch', () => ({ readGstInclusive: () => gstInclusive() }))

import { publishProduct } from '@/lib/publish/publish-product'
import type { ShopifyClient } from '@/lib/shopify/client'

const TOTE_TEXT = 'Quilted cotton tote bag, 12 x 12 inches\n{print}\n250 GSM cotton, soft and padded'

/** Answers each table the way PostgREST would for publishProduct's reads; records the rpc calls. */
function fakeDb(tables: Record<string, unknown>, identity: Record<string, unknown>) {
  const calls: string[] = []
  const builder = (data: unknown) => {
    const q = {
      select: () => q, eq: () => q, order: () => q,
      single: async () => ({ data, error: null }),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
    }
    return q
  }
  const db = {
    from: (table: string) => builder(tables[table] ?? []),
    rpc: (name: string) => {
      calls.push(name)
      return name === 'reserve_draft_identity' ? builder(identity) : Promise.resolve({ data: null, error: null })
    },
  }
  return { db: db as unknown as SupabaseClient, calls }
}

const draft = (patch: Record<string, unknown>) => ({
  id: 'draft-1', category_id: 'cat', subcategory_id: null, material_id: null, custom_material: null, description_override: null,
  title_suffix: null, price_paise: 45_000, weight_g: null, stock: 6, variant_kind: 'none', sku_scheme: 'variant-v1',
  status: 'publishing', reserved_sku: 'XX001', reserved_handle: 'xx-001', shopify_product_id: null,
  created_at: '2026-12-03T00:00:00.000Z', ...patch,
})
const category = (patch: Record<string, unknown>) => ({
  id: 'cat', name: 'Necklaces', sku_prefix: 'NK', title_pattern: 'Necklace {n}', shopify_tag: 'Necklace',
  shopify_taxonomy_category_id: null, default_weight_g: 0, default_stock: 0, product_type: null, default_description: null,
  material_choices: null, material_label: null, ...patch,
})

beforeEach(() => { productSet.mockClear(); gstInclusive.mockReset(); gstInclusive.mockResolvedValue(false) })

describe('publishProduct for a bag', () => {
  it('sends the sub-category text with the print, no custom.material, the print in the SEO title and no print tag', async () => {
    const { db, calls } = fakeDb({
      product_drafts: draft({ subcategory_id: 'sub-tote', custom_material: 'Block Print', title_suffix: '(Tote Bag)', reserved_sku: 'JBG001', reserved_handle: 'jaipur-bags-001-tote-bag' }),
      categories: category({
        name: 'Jaipur Bags', sku_prefix: 'JBG', title_pattern: 'Jaipur Bags {n}', shopify_tag: 'JBG', product_type: 'Bags',
        default_description: 'Quilted cotton bag', default_material: '250 GSM cotton, quilted',
        material_choices: ['Block Print', 'Screen Print', 'Digital Print'], material_label: 'Print',
      }),
      category_subcategories: [{ id: 'sub-tote', name: 'Tote Bags', title_label: 'Tote Bag', shopify_tag: 'JBG-Tote', default_description: TOTE_TEXT }],
    }, { draft_id: 'draft-1', sku: 'JBG001', sku_number: 1, handle: 'jaipur-bags-001-tote-bag', title: 'Jaipur Bags 001 (Tote Bag)', shopify_tag: 'JBG', reused: true })

    const result = await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })

    const sent = productSet.mock.calls[0][1]
    expect(sent.material).toBeNull()
    expect(sent.descriptionHtml).toBe(
      '<ul><li>Quilted cotton tote bag, 12 x 12 inches</li><li>Block Print</li><li>250 GSM cotton, soft and padded</li></ul>',
    )
    expect(sent.seo).toEqual({
      title: 'Wholesale Block Print Tote Bag — Jaipur Bags 001 | Qimati',
      description: 'Wholesale block print tote bag. Design 001. Minimum order ₹1,000, prepaid.',
    })
    // D187: the print goes out as a tag, as a metal does on jewellery (D185 had left it out).
    expect(sent.tags).toEqual(['JBG', 'JBG-Tote', 'NEWEST', 'Block Print'])
    expect(sent.productType).toBe('Bags')
    expect(result.material).toBe('Block Print')
    expect(calls).toEqual(['reserve_draft_identity', 'mark_draft_published'])
  })

  it('a necklace through the same path keeps its metal metafield, tag and six-bullet text', async () => {
    const { db } = fakeDb({ product_drafts: draft({ custom_material: '316L' }), categories: category({}), category_subcategories: [] },
      { draft_id: 'draft-1', sku: 'NK976', sku_number: 976, handle: 'necklace-976', title: 'Necklace 976', shopify_tag: 'Necklace', reused: true })

    await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })

    const sent = productSet.mock.calls[0][1]
    expect(sent.material).toBe('316L')
    expect(sent.tags).toEqual(['Necklace', 'NEWEST', '316L'])
    expect(sent.descriptionHtml).toMatch(/^<ul><li>Premium 316L Stainless Steel/)
    expect((sent.seo as { title: string }).title).toBe('Wholesale 316L Stainless Steel Necklace — 976 | Qimati')
  })
})

describe('the price Shopify gets follows the shop switch qimati.gst_inclusive (D211)', () => {
  const sentPrices = async (prefix: 'JBG' | 'NK', pricePaise: number) => {
    const bag = prefix === 'JBG'
    const { db } = fakeDb({
      product_drafts: draft({ price_paise: pricePaise, custom_material: bag ? 'Block Print' : '316L', subcategory_id: bag ? 'sub-tote' : null }),
      categories: bag
        ? category({ name: 'Jaipur Bags', sku_prefix: 'JBG', title_pattern: 'Jaipur Bags {n}', shopify_tag: 'JBG', product_type: 'Bags', material_choices: ['Block Print'], material_label: 'Print' })
        : category({}),
      category_subcategories: bag ? [{ id: 'sub-tote', name: 'Tote Bags', title_label: 'Tote Bag', shopify_tag: 'JBG-Tote', default_description: TOTE_TEXT }] : [],
    }, { draft_id: 'draft-1', sku: `${prefix}001`, sku_number: 1, handle: 'x-001', title: 'X 001', shopify_tag: 'X', reused: true })
    await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })
    return (productSet.mock.calls.at(-1)![1].variants as { price: string }[]).map((v) => v.price)
  }

  it('off (not set or false): the ex-GST price, exactly as before', async () => {
    expect(await sentPrices('JBG', 45_000)).toEqual(['450.00'])
    expect(await sentPrices('NK', 45_000)).toEqual(['450.00'])
    expect(await sentPrices('NK', 99_999)).toEqual(['999.99'])
    expect(gstInclusive).toHaveBeenCalledTimes(3)
  })

  it('on: a bag goes with 5 %, jewellery with 3 %, in whole paise', async () => {
    gstInclusive.mockResolvedValue(true)
    expect(await sentPrices('JBG', 45_000)).toEqual(['472.50'])
    expect(await sentPrices('NK', 45_000)).toEqual(['463.50'])
    expect(await sentPrices('NK', 12_345)).toEqual(['127.15']) // 12,715.35 paise rounds to 12,715
  })

  it('a switch that cannot be read stops the publish before anything is reserved', async () => {
    gstInclusive.mockRejectedValue(new Error('Shopify is down'))
    const { db, calls } = fakeDb({ product_drafts: draft({ custom_material: '316L' }), categories: category({}), category_subcategories: [] }, {})
    await expect(publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })).rejects.toThrow('Shopify is down')
    expect(calls).toEqual([])
    expect(productSet).not.toHaveBeenCalled()
  })
})
