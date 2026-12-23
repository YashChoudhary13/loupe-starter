/**
 * D183 — a category with sub-categories (Jaipur Bags) needs one on every product,
 * and a bag goes out without a single jewellery claim. The SQL half (composite key,
 * save_product_draft, reserve_draft_identity) is proved against the twin's database.
 */
import { describe, expect, it } from 'vitest'

import { categorySwitch, type EditorForm } from '@/components/console/DraftEditor'
import type { CategoryOption } from '@/lib/console/types'
import { kindFor, kindOf } from '@/lib/design-tags/labeller'
import { buildDescriptionHtml, defaultDescriptionText } from '@/lib/publish/description'
import { buildProductTags } from '@/lib/publish/publish-product'
import { buildSeo } from '@/lib/publish/seo'
import type { CategoryRow, DraftRow, PublishInput, SubcategoryRow } from '@/lib/publish/types'
import {
  PublishBlockedError,
  assertDraftPushable,
  chosenSubcategory,
  validateDraftForPublish,
} from '@/lib/publish/validate'
import { scanCopy } from '@/lib/workflows/copy-rules-scan'

const BAG_TEXT =
  'Soft and padded, light to carry\nColour and print placement may vary slightly from piece to piece'

const BAGS: CategoryRow = {
  id: 'cat-bags',
  name: 'Jaipur Bags',
  sku_prefix: 'JBG',
  title_pattern: 'Jaipur Bags {n}',
  shopify_tag: 'JBG',
  shopify_taxonomy_category_id: 'gid://shopify/TaxonomyCategory/aa-5-4',
  default_weight_g: 0,
  default_stock: 0,
  product_type: 'Bags',
  default_description: BAG_TEXT,
}

const TOTE: SubcategoryRow = { id: 'sub-tote', name: 'Totes', title_label: 'Tote Bag', shopify_tag: 'JBG-Tote' }
const POUCH: SubcategoryRow = { id: 'sub-pouch', name: 'Pouches', title_label: 'Pouch', shopify_tag: 'JBG-Pouch' }

const DRAFT: DraftRow = {
  id: 'draft-bag',
  category_id: 'cat-bags',
  subcategory_id: null,
  material_id: null,
  custom_material: '250 GSM cotton, quilted',
  description_override: null,
  title_suffix: null,
  price_paise: 45_000,
  weight_g: null,
  stock: 6,
  variant_kind: 'none',
  status: 'assembling',
  reserved_sku: null,
  reserved_handle: null,
  shopify_product_id: null,
  created_at: '2026-12-02T00:00:00.000Z',
}

function bag(draft: Partial<DraftRow> = {}, subcategories: readonly SubcategoryRow[] = [TOTE, POUCH]): PublishInput {
  return {
    draft: { ...DRAFT, ...draft },
    category: BAGS,
    materialName: '250 GSM cotton, quilted',
    variants: [],
    images: [{
      imageVersionId: 'ver-1', intakeFileId: 'file-1', position: 0, storageKey: 'manual/file-1/original.jpg',
      description: null, shopifyMediaId: null, colourValue: null, filename: 'tote.jpg',
    }],
    subcategories,
  }
}

const codes = (input: PublishInput) => validateDraftForPublish(input).map((block) => block.code)

describe('the subcategory_missing block', () => {
  it('blocks a bag without a sub-category, on the sub-category field, naming the choices', () => {
    const blocks = validateDraftForPublish(bag())
    expect(blocks.map((b) => [b.code, b.field])).toEqual([['subcategory_missing', 'subcategory']])
    expect(blocks[0].message).toContain('Totes, Pouches')
  })

  it('passes once one of the category’s own sub-categories is picked', () => {
    expect(codes(bag({ subcategory_id: 'sub-tote' }))).toEqual([])
    expect(chosenSubcategory(bag({ subcategory_id: 'sub-pouch' }))).toEqual(POUCH)
  })

  it('still blocks a sub-category that is not one of the active ones (retired, or of another category)', () => {
    expect(codes(bag({ subcategory_id: 'sub-retired' }))).toEqual(['subcategory_missing'])
  })

  it('reports it beside every other reason at once (hard rule 8)', () => {
    expect(codes(bag({ price_paise: null }))).toEqual(['price_missing', 'subcategory_missing'])
  })

  it('leaves a category without sub-categories exactly as before', () => {
    expect(codes(bag({}, []))).toEqual([])
    const legacy = bag()
    expect(codes({ ...legacy, subcategories: undefined })).toEqual([])
  })

  it('stops a Shopify DRAFT push too, and only for the sub-category', () => {
    let thrown: unknown
    try { assertDraftPushable(bag({ price_paise: null })) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(PublishBlockedError)
    expect((thrown as PublishBlockedError).blocks.map((b) => b.code)).toEqual(['subcategory_missing'])
    expect(() => assertDraftPushable(bag({ price_paise: null, subcategory_id: 'sub-tote' }))).not.toThrow()
    expect(() => assertDraftPushable(bag({}, []))).not.toThrow()
  })
})

describe('tags', () => {
  it('sends the sub-category tag beside the category tag, and no material tag for cotton', () => {
    expect(buildProductTags('JBG', [], '250 GSM cotton, quilted', 'JBG-Tote')).toEqual(['JBG', 'JBG-Tote', 'NEWEST'])
  })

  it('writes the picked print as a tag (D187), only when it is one of the category choices', () => {
    const prints = ['Block Print', 'Screen Print', 'Digital Print']
    expect(buildProductTags('JBG', [], 'Screen Print', 'JBG-Pouch', prints)).toEqual(['JBG', 'JBG-Pouch', 'NEWEST', 'Screen Print'])
    expect(buildProductTags('JBG', [], ' Block  Print ', 'JBG-Tote', prints)).toEqual(['JBG', 'JBG-Tote', 'NEWEST', 'Block Print'])
    expect(buildProductTags('JBG', [], 'Hand painted', 'JBG-Tote', prints)).toEqual(['JBG', 'JBG-Tote', 'NEWEST'])
    expect(buildProductTags('JBG', [], null, 'JBG-Tote', prints)).toEqual(['JBG', 'JBG-Tote', 'NEWEST'])
    expect(buildProductTags('Necklace', [], 'Screen Print', null, null)).toEqual(['Necklace', 'NEWEST'])
  })

  it('keeps jewellery tags unchanged', () => {
    expect(buildProductTags('Necklace', [], '316L')).toEqual(['Necklace', 'NEWEST', '316L'])
    expect(buildProductTags('Necklace', [], '316L', null)).toEqual(['Necklace', 'NEWEST', '316L'])
  })
})

describe('description', () => {
  it('writes the material first, then the category’s lines, with no metal claim and no magnet line', () => {
    const html = buildDescriptionHtml('250 GSM cotton, quilted', null, BAG_TEXT)
    expect(html).toBe(
      '<ul><li>250 GSM cotton, quilted</li><li>Soft and padded, light to carry</li>' +
        '<li>Colour and print placement may vary slightly from piece to piece</li></ul>',
    )
    expect(html).not.toMatch(/magnet|PVD|gold|plating|coating|rust/i)
  })

  it('keeps the operator’s own text as it is, without a magnet line even for a metal', () => {
    expect(buildDescriptionHtml('Brass', '• Canvas tote with a brass zip', BAG_TEXT)).toBe('<ul><li>Canvas tote with a brass zip</li></ul>')
  })

  it('shows the category lines before a material is chosen, and the jewellery bullets elsewhere', () => {
    expect(defaultDescriptionText(null, BAG_TEXT)).toBe(`• ${BAG_TEXT.split('\n').join('\n• ')}`)
    expect(defaultDescriptionText('316L')).toMatch(/^• Premium 316L Stainless Steel/)
    expect(defaultDescriptionText('316L')).toMatch(/magnet/)
  })
})

describe('SEO', () => {
  it('names the bag by its sub-category with the brand beside the number, and makes no finish claim', () => {
    const seo = buildSeo({
      skuPrefix: 'JBG', skuNumber: 1, material: '250 GSM cotton, quilted', categoryName: 'Jaipur Bags', subcategoryLabel: 'Tote Bag',
    })
    expect(seo).toEqual({
      title: 'Wholesale Tote Bag — Jaipur Bags 001 | Qimati',
      description: 'Wholesale tote bag in 250 GSM cotton, quilted. Design 001. Minimum order ₹1,000, prepaid.',
    })
    expect(scanCopy('jaipur-bags-001-tote-bag', [['SEO title', seo.title], ['SEO description', seo.description]])).toEqual([])
    expect(seo.description).not.toMatch(/PVD|18kt|stainless/i)
  })

  it('keeps the jewellery pattern when there is no sub-category', () => {
    expect(buildSeo({ skuPrefix: 'NK', skuNumber: 970, material: '316L', subcategoryLabel: null }).title).toBe(
      'Wholesale 316L Stainless Steel Necklace — 970 | Qimati',
    )
  })
})

describe('store-search kind', () => {
  it('labels JBG as a bag, which its title alone would not reach', () => {
    expect(kindOf('Jaipur Bags 001 (Tote Bag)')).toBe('other')
    expect(kindFor('JBG', 'Jaipur Bags 001 (Tote Bag)')).toBe('bag')
  })
})

describe('the editor’s category switch', () => {
  const option = (patch: Partial<CategoryOption>): CategoryOption => ({
    id: 'cat', name: 'Necklaces', skuPrefix: 'NK', titlePattern: 'Necklace {n}', shopifyTag: 'Necklace', defaultWeightG: 0,
    defaultStock: 0, lastNumber: 0, subcategories: [], defaultMaterial: null, defaultDescription: null,
    materialChoices: null, materialLabel: null, ...patch,
  })
  const bags = option({
    id: 'cat-bags', name: 'Jaipur Bags', defaultMaterial: '250 GSM cotton, quilted', defaultDescription: BAG_TEXT,
    subcategories: [{ id: 'sub-tote', name: 'Totes', titleLabel: 'Tote Bag', bySizes: false, defaultDescription: null }],
  })
  const necklaces = option({})
  const form = (patch: Partial<EditorForm>): EditorForm => ({
    categoryId: null, subcategoryId: null, materialId: null, customMaterial: '', descriptionOverride: null, price: '',
    stock: '', weight: '', titleSuffix: '', variantKind: 'none', variants: [], images: [], allowZeroStock: false, ...patch,
  })

  it('fills the bag material over a sticky metal', () => {
    expect(categorySwitch(form({ materialId: 'mat-316l' }), necklaces, bags)).toEqual({
      subcategoryId: null, materialId: null, customMaterial: '250 GSM cotton, quilted',
    })
  })

  // D185: the default fills an empty field too, but never overwrites typed text.
  it('fills an empty field and keeps typed text', () => {
    expect(categorySwitch(form({}), necklaces, bags)).toEqual({
      subcategoryId: null, materialId: null, customMaterial: '250 GSM cotton, quilted',
    })
    expect(categorySwitch(form({ customMaterial: 'Canvas' }), necklaces, bags)).toEqual({ subcategoryId: null })
  })

  it('takes the bag material, sub-category and chip title ending away from the next necklace', () => {
    const fromBag = form({ subcategoryId: 'sub-tote', customMaterial: '250 GSM cotton, quilted', titleSuffix: '(Tote Bag)' })
    expect(categorySwitch(fromBag, bags, necklaces)).toEqual({
      subcategoryId: null, titleSuffix: '', materialId: null, customMaterial: '',
    })
  })

  it('keeps what the operator typed', () => {
    const typed = form({ subcategoryId: 'sub-tote', customMaterial: 'Canvas', titleSuffix: '(Large)' })
    expect(categorySwitch(typed, bags, necklaces)).toEqual({ subcategoryId: null })
  })
})
