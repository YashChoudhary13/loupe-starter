/**
 * D236 — a kada needs Small, Regular or its sizes, and the tags the shop's Size filter reads come from
 * that choice. The SQL half (scripts/kada-sizes.sql) is proved against the twin's database.
 */
import { describe, expect, it } from 'vitest'

import { KADA_SIZES, kadaSizeTags, pickedSizes } from '@/lib/publish/kada-size'
import type { CategoryRow, DraftRow, PublishInput, SubcategoryRow } from '@/lib/publish/types'
import { PublishBlockedError, assertDraftPushable, subcategoryTags, validateDraftForPublish } from '@/lib/publish/validate'

const KADAS: CategoryRow = {
  id: 'cat-bk', name: 'Kada Bracelets', sku_prefix: 'BK', title_pattern: 'Bracelet Kada {n}', shopify_tag: 'kada',
  shopify_taxonomy_category_id: 'gid://shopify/TaxonomyCategory/aa-6-3', default_weight_g: 0, default_stock: 0,
}
const CHIPS: SubcategoryRow[] = [
  { id: 'small', name: 'Small', title_label: 'Small', shopify_tag: 'Small' },
  { id: 'regular', name: 'Regular', title_label: 'Regular', shopify_tag: 'Regular' },
  { id: 'sizes', name: 'Size 2.2 to 2.6', title_label: null, shopify_tag: null },
  { id: 'adjustable', name: 'Adjustable', title_label: 'Adjustable', shopify_tag: 'Adjustable' }, // D238
]
const kada = (draft: Partial<DraftRow> = {}, variants: PublishInput['variants'] = []): PublishInput => ({
  draft: {
    id: 'd', category_id: 'cat-bk', subcategory_id: null, material_id: null, custom_material: '316L', description_override: null,
    title_suffix: null, price_paise: 19_000, weight_g: null, stock: 6, variant_kind: 'none', status: 'assembling',
    reserved_sku: null, reserved_handle: null, shopify_product_id: null, created_at: '2026-12-23T00:00:00.000Z', ...draft,
  },
  category: KADAS, materialName: '316L', variants, subcategories: CHIPS,
  images: [{ imageVersionId: 'v', intakeFileId: 'f', position: 0, storageKey: 'k', description: null, shopifyMediaId: null, colourValue: null, filename: 'k.jpg' }],
})
const blocks = (input: PublishInput) => validateDraftForPublish(input).map((block) => [block.code, block.message])
const sizes = (...values: string[]) => values.map((value) => ({ value, stock: 2 }))

describe('the tags', () => {
  it.each([
    [['2.2'], ['Small']],
    [['2.4'], ['Small', 'Regular']],
    [['2.6'], ['Regular']],
    [['2.6', '2.2'], ['Small', 'Regular']],
    [['2.4', '2.6'], ['Small', 'Regular']],
    [['2.8'], ['Regular']],
    [['2.10'], ['Regular']], // bangle sizes: 2.10 is bigger than 2.4
    [['2.2 (Small)'], ['Small']],
    [['Regular', 'Small'], ['Small', 'Regular']],
    [['Free size'], ['Regular']],
    [[], []],
  ])('%j gives %j', (picked, tags) => expect(kadaSizeTags(picked)).toEqual(tags))

  it('reads sizes from By size and from Colour + size, and never takes a colour for a size', () => {
    expect(pickedSizes('size', sizes('2.2', ' 2.6 '))).toEqual(['2.2', '2.6'])
    expect(pickedSizes('colour_size', [{ value: 'Gold', sizeValue: '2.4' }, { value: 'Small', sizeValue: '' }])).toEqual(['2.4'])
    expect(pickedSizes('colour', sizes('Small'))).toEqual([])
  })

  it('come from the choice, not from the stock rows, when the choice is one size', () => {
    expect(subcategoryTags(kada({ subcategory_id: 'small' }))).toEqual(['Small'])
    expect(subcategoryTags(kada({ subcategory_id: 'regular', variant_kind: 'colour' }, sizes('Gold')))).toEqual(['Regular'])
    expect(subcategoryTags(kada({ subcategory_id: 'sizes', variant_kind: 'size' }, sizes(...KADA_SIZES)))).toEqual(['Small', 'Regular'])
    expect(subcategoryTags(kada({ subcategory_id: 'adjustable', variant_kind: 'colour' }, sizes('Gold')))).toEqual(['Adjustable'])
    expect(subcategoryTags(kada())).toEqual([])
  })
})

describe('the required choice', () => {
  it('stops Publish and Save draft without one, naming the four', () => {
    expect(blocks(kada())).toEqual([['subcategory_missing', expect.stringContaining('Small, Regular, Size 2.2 to 2.6, Adjustable')]])
    expect(() => assertDraftPushable(kada())).toThrow(PublishBlockedError)
  })

  it('takes Small, Regular or Adjustable as it is, and asks for at least one size on the third', () => {
    expect(blocks(kada({ subcategory_id: 'small' }))).toEqual([])
    expect(blocks(kada({ subcategory_id: 'regular' }))).toEqual([])
    expect(blocks(kada({ subcategory_id: 'adjustable' }))).toEqual([])
    expect(blocks(kada({ subcategory_id: 'sizes' }))).toEqual([['subcategory_missing', expect.stringContaining('No size picked')]])
    expect(blocks(kada({ subcategory_id: 'sizes', variant_kind: 'size' }, sizes('2.2', '2.4')))).toEqual([])
  })
})
