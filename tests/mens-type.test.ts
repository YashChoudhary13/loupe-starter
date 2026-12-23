/**
 * D237 — every Men's Jewellery piece says what it is. Its tag carries the MJ- prefix, because the shop's
 * Rings, Necklaces and Earrings pages collect the plain tags, and its name is left alone.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { CategoryRow, DraftRow, PublishInput, SubcategoryRow } from '@/lib/publish/types'
import { PublishBlockedError, assertDraftPushable, subcategoryTags, validateDraftForPublish } from '@/lib/publish/validate'

const MENS: CategoryRow = {
  id: 'cat-mj', name: "Men's Jewellery", sku_prefix: 'MJ', title_pattern: "Men's Jewellery {n}", shopify_tag: 'MJ',
  shopify_taxonomy_category_id: 'gid://shopify/TaxonomyCategory/aa-6', default_weight_g: 0, default_stock: 0,
}
const TYPES: SubcategoryRow[] = [
  { id: 'ring', name: 'Rings', title_label: null, shopify_tag: 'MJ-Ring' },
  { id: 'necklace', name: 'Necklaces', title_label: null, shopify_tag: 'MJ-Necklace' },
]
const piece = (draft: Partial<DraftRow> = {}): PublishInput => ({
  draft: {
    id: 'd', category_id: 'cat-mj', subcategory_id: null, material_id: null, custom_material: '316L', description_override: null,
    title_suffix: null, price_paise: 19_000, weight_g: null, stock: 6, variant_kind: 'none', status: 'assembling',
    reserved_sku: null, reserved_handle: null, shopify_product_id: null, created_at: '2026-12-23T00:00:00.000Z', ...draft,
  },
  category: MENS, materialName: '316L', variants: [], subcategories: TYPES,
  images: [{ imageVersionId: 'v', intakeFileId: 'f', position: 0, storageKey: 'k', description: null, shopifyMediaId: null, colourValue: null, filename: 'k.jpg' }],
})

describe('a type with a tag and no title ending', () => {
  it('stops Publish and Save draft until one is picked, and does not ask for sizes', () => {
    const [block, ...rest] = validateDraftForPublish(piece())
    expect(rest).toEqual([])
    expect(block).toMatchObject({ code: 'subcategory_missing', message: expect.stringContaining('No sub-category. Every Men\'s Jewellery product needs one (Rings, Necklaces)') })
    expect(() => assertDraftPushable(piece())).toThrow(PublishBlockedError)
  })

  it('is complete once picked and sends its own tag', () => {
    expect(validateDraftForPublish(piece({ subcategory_id: 'ring' }))).toEqual([])
    expect(subcategoryTags(piece({ subcategory_id: 'ring' }))).toEqual(['MJ-Ring'])
  })
})

it('scripts/mens-types.sql: no tag another page collects, and no piece in two types', () => {
  const sql = readFileSync('scripts/mens-types.sql', 'utf8')
  const tags = [...sql.matchAll(/'(MJ-[A-Za-z-]+)',\s+\d+\)/g)].map((m) => m[1])
  expect(tags).toEqual(['MJ-Necklace', 'MJ-Chain-Bracelet', 'MJ-Ring', 'MJ-Kada-Bracelet', 'MJ-Earrings'])
  const skus = [...sql.matchAll(/'(MJ\d{3})'/g)].map((m) => m[1])
  expect(skus.length).toBe(149)
  expect(new Set(skus).size).toBe(149)
})
