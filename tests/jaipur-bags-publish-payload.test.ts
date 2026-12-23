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
const gstInclusive = vi.fn<(client?: unknown) => Promise<boolean>>(async () => false)
vi.mock('@/lib/shopify/gst-switch', async (actual) => ({
  ...(await actual<typeof import('@/lib/shopify/gst-switch')>()),
  readGstInclusive: (client?: unknown) => gstInclusive(client),
}))

import { publishProduct } from '@/lib/publish/publish-product'
import type { ShopifyClient } from '@/lib/shopify/client'
import { GstSwitchError } from '@/lib/shopify/gst-switch'

const TOTE_TEXT = 'Quilted cotton tote bag, 12 x 12 inches\n{print}\n250 GSM cotton, soft and padded'

/** Answers each table the way PostgREST would for publishProduct's reads; records the rpc calls. */
function fakeDb(tables: Record<string, unknown>, identity: Record<string, unknown>) {
  const calls: string[] = []
  const args: Record<string, unknown> = {}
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
    rpc: (name: string, values?: unknown) => {
      calls.push(name)
      args[name] = values
      return name === 'reserve_draft_identity' ? builder(identity) : Promise.resolve({ data: null, error: null })
    },
  }
  return { db: db as unknown as SupabaseClient, calls, args }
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

it('sends a kada its Small and Regular tags and keeps the jewellery SEO title (D236)', async () => {
  const chips = [
    { id: 'small', name: 'Small', title_label: 'Small', shopify_tag: 'Small', default_description: null },
    { id: 'sizes', name: 'Size 2.2 to 2.6', title_label: null, shopify_tag: null, default_description: null },
    { id: 'adjustable', name: 'Adjustable', title_label: 'Adjustable', shopify_tag: 'Adjustable', default_description: null },
  ]
  const send = async (patch: Record<string, unknown>, sizes: string[]) => {
    const { db } = fakeDb({
      product_drafts: draft({ custom_material: '316L', ...patch }),
      categories: category({ name: 'Kada Bracelets', sku_prefix: 'BK', title_pattern: 'Bracelet Kada {n}', shopify_tag: 'kada' }),
      category_subcategories: chips,
      product_draft_variants: sizes.map((option_value, position) => ({ position, option_value, size_value: null, stock: 2 })),
    }, { draft_id: 'draft-1', sku: 'BK900', sku_number: 900, handle: 'bracelet-kada-900', title: 'Bracelet Kada 900', shopify_tag: 'kada', reused: true })
    await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })
    return productSet.mock.calls.at(-1)![1] as { tags: string[]; seo: { title: string }; variants: { optionValue: string }[] }
  }

  const small = await send({ subcategory_id: 'small', title_suffix: '(Small)' }, [])
  expect(small.tags).toEqual(['kada', 'Small', 'NEWEST', '316L'])
  const several = await send({ subcategory_id: 'sizes', variant_kind: 'size' }, ['2.6', '2.2'])
  expect(several.tags).toEqual(['kada', 'Small', 'Regular', 'NEWEST', '316L'])
  expect(several.variants.map((v) => v.optionValue)).toEqual(['2.2', '2.6'])
  // D238: an adjustable kada is in neither size, and its tag is what fitType reads.
  const adjustable = await send({ subcategory_id: 'adjustable', title_suffix: '(Adjustable)' }, [])
  expect(adjustable.tags).toEqual(['kada', 'Adjustable', 'NEWEST', '316L'])
  expect([small.seo.title, several.seo.title, adjustable.seo.title]).toEqual(Array(3).fill('Wholesale 316L Stainless Steel Kada Bracelet — 900 | Qimati'))
})

it('sends a men’s ring its MJ-Ring tag, never the tag the Rings page collects, and leaves its name alone (D237)', async () => {
  const { db } = fakeDb({
    product_drafts: draft({ custom_material: '316L', subcategory_id: 'ring' }),
    categories: category({ name: "Men's Jewellery", sku_prefix: 'MJ', title_pattern: "Men's Jewellery {n}", shopify_tag: 'MJ' }),
    category_subcategories: [{ id: 'ring', name: 'Rings', title_label: null, shopify_tag: 'MJ-Ring', default_description: null }],
  }, { draft_id: 'draft-1', sku: 'MJ152', sku_number: 152, handle: 'men-s-jewellery-152', title: "Men's Jewellery 152", shopify_tag: 'MJ', reused: true })

  await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })

  const sent = productSet.mock.calls.at(-1)![1] as { tags: string[]; title: string }
  expect(sent.tags).toEqual(['MJ', 'MJ-Ring', 'NEWEST', '316L'])
  expect(sent.title).toBe("Men's Jewellery 152")
})

it('sends ring sizes in ascending order, each with its own code and stock, whatever order they were saved in (D234)', async () => {
  const { db } = fakeDb({
    product_drafts: draft({ custom_material: '316L', variant_kind: 'size' }),
    categories: category({ name: 'Rings', sku_prefix: 'RS', title_pattern: 'Rings {n}', shopify_tag: 'Rings' }),
    category_subcategories: [],
    product_draft_variants: [['8', 80], ['10', 100], ['6', 60], ['7', 70]].map(([option_value, stock], position) => ({ position, option_value, size_value: null, stock })),
  }, { draft_id: 'draft-1', sku: 'RS500', sku_number: 500, handle: 'rings-500', title: 'Rings 500', shopify_tag: 'Rings', reused: true })

  await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })

  const sent = productSet.mock.calls[0][1] as { variants: { optionValue: string; sku: string; stock: number }[] }
  expect(sent.variants.map((v) => [v.optionValue, v.sku, v.stock])).toEqual([
    ['6', 'RS500-S-6', 60], ['7', 'RS500-S-7', 70], ['8', 'RS500-S-8', 80], ['10', 'RS500-S-10', 100],
  ])
})

describe('the price Shopify gets follows the shop switch qimati.gst_inclusive (D211)', () => {
  const NK_IDENTITY = { draft_id: 'draft-1', sku: 'NK001', sku_number: 1, handle: 'x-001', title: 'X 001', shopify_tag: 'X', reused: true }
  const sent = () => productSet.mock.calls.at(-1)![1] as { variants: { price: string; optionValue?: string }[]; status?: string }
  const sentPrices = async (prefix: 'JBG' | 'NK', pricePaise: number) => {
    const bag = prefix === 'JBG'
    const { db } = fakeDb({
      product_drafts: draft({ price_paise: pricePaise, custom_material: bag ? 'Block Print' : '316L', subcategory_id: bag ? 'sub-tote' : null }),
      categories: bag
        ? category({ name: 'Jaipur Bags', sku_prefix: 'JBG', title_pattern: 'Jaipur Bags {n}', shopify_tag: 'JBG', product_type: 'Bags', material_choices: ['Block Print'], material_label: 'Print' })
        : category({}),
      category_subcategories: bag ? [{ id: 'sub-tote', name: 'Tote Bags', title_label: 'Tote Bag', shopify_tag: 'JBG-Tote', default_description: TOTE_TEXT }] : [],
    }, { ...NK_IDENTITY, sku: `${prefix}001` })
    await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })
    return sent().variants.map((v) => v.price)
  }

  it('off (not set or false): the ex-GST price, exactly as before', async () => {
    expect(await sentPrices('JBG', 45_000)).toEqual(['450.00'])
    expect(await sentPrices('NK', 45_000)).toEqual(['450.00'])
    expect(await sentPrices('NK', 99_999)).toEqual(['999.99'])
    expect(gstInclusive).toHaveBeenCalledTimes(3)
  })

  it('on: a bag goes with 5 %, jewellery with 3 %, in whole paise rounded half up', async () => {
    gstInclusive.mockResolvedValue(true)
    expect(await sentPrices('JBG', 45_000)).toEqual(['472.50'])
    expect(await sentPrices('NK', 45_000)).toEqual(['463.50'])
    expect(await sentPrices('NK', 12_345)).toEqual(['127.15']) // 12,715.35 paise rounds to 12,715
    expect(await sentPrices('NK', 9_950)).toEqual(['102.49']) // 10,248.5 paise rounds up, as lift.py does
  })

  it('reads the switch with the publish\'s own Shopify client', async () => {
    const client = { marker: 'this publish' } as unknown as ShopifyClient
    const { db } = fakeDb({ product_drafts: draft({ custom_material: '316L' }), categories: category({}), category_subcategories: [] }, NK_IDENTITY)
    await publishProduct(db, client, 'draft-1', { requireImages: false })
    expect(gstInclusive).toHaveBeenCalledWith(client)
  })

  it('on: every variant of a sized product goes with GST', async () => {
    gstInclusive.mockResolvedValue(true)
    const { db } = fakeDb({
      product_drafts: draft({ custom_material: '316L', price_paise: 9_950, variant_kind: 'size' }),
      categories: category({}), category_subcategories: [],
      product_draft_variants: [{ position: 0, option_value: '6', size_value: null, stock: 2 }, { position: 1, option_value: '7', size_value: null, stock: 3 }],
    }, NK_IDENTITY)
    await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })
    expect(sent().variants.map((v) => [v.optionValue, v.price])).toEqual([['6', '102.49'], ['7', '102.49']])
  })

  it('on: a Save draft push (Shopify DRAFT) sends GST too, and an empty price still goes as 0.00', async () => {
    gstInclusive.mockResolvedValue(true)
    for (const [pricePaise, expected] of [[45_000, '463.50'], [null, '0.00']] as const) {
      const { db } = fakeDb({ product_drafts: draft({ custom_material: '316L', price_paise: pricePaise, status: 'assembling' }), categories: category({}), category_subcategories: [] }, NK_IDENTITY)
      await publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false, shopifyStatus: 'DRAFT' })
      expect(sent().status).toBe('DRAFT')
      expect(sent().variants.map((v) => v.price)).toEqual([expected])
    }
  })

  it('a switch that cannot be read sends nothing, and the reserved draft is marked failed as any Shopify failure is', async () => {
    gstInclusive.mockRejectedValue(new GstSwitchError('Could not read the GST switch (qimati.gst_inclusive): ACCESS_DENIED', { kind: 'graphql', retryable: false }))
    const { db, calls, args } = fakeDb({ product_drafts: draft({ custom_material: '316L' }), categories: category({}), category_subcategories: [] }, NK_IDENTITY)
    await expect(publishProduct(db, {} as ShopifyClient, 'draft-1', { requireImages: false })).rejects.toBeInstanceOf(GstSwitchError)
    expect(productSet).not.toHaveBeenCalled()
    expect(calls).toEqual(['reserve_draft_identity', 'mark_draft_failed'])
    expect(args.mark_draft_failed).toMatchObject({ p_draft_id: 'draft-1', p_retryable: false, p_error: expect.stringContaining('qimati.gst_inclusive') })
  })
})
