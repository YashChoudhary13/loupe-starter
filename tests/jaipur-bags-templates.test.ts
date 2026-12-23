/**
 * D185 — Jaipur Bags: the print (Block / Screen / Digital) is picked where jewellery picks
 * its metal, and each sub-category has its own standard description with the print as the
 * line marked {print}. The publish payload is proved on the twin; jewellery output is
 * unchanged (D183's test and the existing publish tests).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { categorySwitch, type EditorForm } from '@/components/console/DraftEditor'
import type { CategoryOption } from '@/lib/console/types'
import { buildDescriptionHtml, defaultDescriptionText } from '@/lib/publish/description'
import { buildSeo } from '@/lib/publish/seo'
import type { CategoryRow, DraftRow, PublishInput, SubcategoryRow } from '@/lib/publish/types'
import { PublishBlockedError, assertDraftPushable, choiceBlock, validateDraftForPublish } from '@/lib/publish/validate'
import { scanCopy } from '@/lib/workflows/copy-rules-scan'
import { bodyMaterials } from '@/lib/workflows/material-plan'

const PRINTS = ['Block Print', 'Screen Print', 'Digital Print']
const TOTE_TEXT = 'Quilted cotton tote bag, 12 x 12 inches\n{print}\n250 GSM cotton, soft and padded\nSpot clean or gentle hand wash'

const BAGS: CategoryRow = {
  id: 'cat-bags', name: 'Jaipur Bags', sku_prefix: 'JBG', title_pattern: 'Jaipur Bags {n}', shopify_tag: 'JBG',
  shopify_taxonomy_category_id: 'gid://shopify/TaxonomyCategory/lb', default_weight_g: 0, default_stock: 0,
  product_type: 'Bags', default_description: 'Quilted cotton bag', material_choices: PRINTS, material_label: 'Print',
}
const TOTE: SubcategoryRow = { id: 'sub-tote', name: 'Totes', title_label: 'Tote Bag', shopify_tag: 'JBG-Tote', default_description: TOTE_TEXT }

function bag(materialName: string | null, draft: Partial<DraftRow> = {}): PublishInput {
  return {
    draft: {
      id: 'draft-bag', category_id: 'cat-bags', subcategory_id: 'sub-tote', material_id: null, custom_material: materialName,
      description_override: null, title_suffix: '(Tote Bag)', price_paise: 45_000, weight_g: null, stock: 6, variant_kind: 'none',
      status: 'assembling', reserved_sku: null, reserved_handle: null, shopify_product_id: null, created_at: '2026-12-03T00:00:00.000Z',
      ...draft,
    },
    category: BAGS,
    materialName,
    variants: [],
    images: [{
      imageVersionId: 'ver-1', intakeFileId: 'file-1', position: 0, storageKey: 'manual/file-1/original.jpg',
      description: null, shopifyMediaId: null, colourValue: null, filename: 'tote.jpg',
    }],
    subcategories: [TOTE],
  }
}

describe('the {print} line', () => {
  it('takes the print in its own place, not first', () => {
    expect(buildDescriptionHtml('Block Print', null, TOTE_TEXT)).toBe(
      '<ul><li>Quilted cotton tote bag, 12 x 12 inches</li><li>Block Print</li>' +
        '<li>250 GSM cotton, soft and padded</li><li>Spot clean or gentle hand wash</li></ul>',
    )
  })

  it('is left out while no print is chosen', () => {
    expect(defaultDescriptionText(null, TOTE_TEXT)).toBe(
      '• Quilted cotton tote bag, 12 x 12 inches\n• 250 GSM cotton, soft and padded\n• Spot clean or gentle hand wash',
    )
  })

  it('a text without the line keeps the D183 order, print first', () => {
    expect(defaultDescriptionText('Screen Print', 'Quilted cotton bag')).toBe('• Screen Print\n• Quilted cotton bag')
  })

  it('the operator’s own text wins over the template', () => {
    expect(buildDescriptionHtml('Block Print', 'My own words', TOTE_TEXT)).toBe('<ul><li>My own words</li></ul>')
  })

  it('may sit inside a line, every time it appears, in the template and in the operator’s text', () => {
    const labelled = 'Material: 250 GSM cotton\nPrint: {print}\nCare: spot clean'
    expect(defaultDescriptionText('Block Print', labelled)).toBe('• Material: 250 GSM cotton\n• Print: Block Print\n• Care: spot clean')
    expect(defaultDescriptionText('Screen Print', 'A {print} bag in {print}')).toBe('• A Screen Print bag in Screen Print')
    expect(buildDescriptionHtml('Digital Print', 'Mine\nPrint: {print}', TOTE_TEXT)).toBe('<ul><li>Mine</li><li>Print: Digital Print</li></ul>')
  })

  it('never reaches Shopify as the token: its line is dropped while no print is picked', () => {
    expect(defaultDescriptionText(null, 'Material: cotton\nPrint: {print}')).toBe('• Material: cotton')
    expect(buildDescriptionHtml(null, 'Mine\nPrint: {print}', TOTE_TEXT)).toBe('<ul><li>Mine</li></ul>')
    for (const material of [null, '', '  ', '{print}', 'Block Print', '$& {print} $1']) {
      for (const text of [TOTE_TEXT, 'Print: {print}', 'no token here', '{print}{print}']) {
        expect(buildDescriptionHtml(material, null, text)).not.toContain('{print}')
        expect(buildDescriptionHtml(material, text, TOTE_TEXT)).not.toContain('{print}')
      }
    }
  })
})

describe('the print is required, on Publish and on Draft', () => {
  it('names the three prints, calls the field Print, and accepts only them', () => {
    expect(choiceBlock(PRINTS, 'Print', null)?.message).toBe(
      'No print. Pick Block Print, Screen Print or Digital Print: it is a line of the description and a word of the SEO title.',
    )
    for (const wrong of ['316L', 'Brass', '250 GSM cotton, quilted', 'block print', '']) {
      expect(choiceBlock(PRINTS, 'Print', wrong)?.code).toBe('material_missing')
    }
    expect(choiceBlock(PRINTS, 'Print', ' Block  Print ')).toBeNull()
    expect(choiceBlock(null, null, null)).toBeNull()
  })

  it('Publish: one material block, the print one, beside the others', () => {
    const blocks = validateDraftForPublish(bag(null, { price_paise: null }))
    expect(blocks.map((b) => b.code)).toEqual(['price_missing', 'material_missing'])
    expect(blocks[1].message).toMatch(/^No print\./)
    expect(validateDraftForPublish(bag('Block Print'))).toEqual([])
    expect(validateDraftForPublish(bag('316L')).map((b) => b.code)).toEqual(['material_missing'])
  })

  it('Publish: a typed description that names another print than the one picked is blocked', () => {
    const conflict = validateDraftForPublish(bag('Block Print', { description_override: 'A screen print tote' }))
    expect(conflict.map((b) => [b.code, b.field])).toEqual([['material_conflict', 'description']])
    expect(conflict[0].message).toMatch(/^Print is Block Print, but the custom description names Screen Print\./)
    expect(validateDraftForPublish(bag('Block Print', { description_override: 'A block print tote, Print: {print}' }))).toEqual([])
    expect(validateDraftForPublish(bag('Block Print', { description_override: 'Block print front, digital print back' })).map((b) => b.code))
      .toEqual(['material_conflict'])
  })

  it('Draft: a bag without its print does not go to Shopify; jewellery still may (D60)', () => {
    let thrown: unknown
    try { assertDraftPushable(bag(null, { subcategory_id: null })) } catch (error) { thrown = error }
    expect((thrown as PublishBlockedError).blocks.map((b) => b.code)).toEqual(['material_missing', 'subcategory_missing'])
    expect(() => assertDraftPushable(bag('Digital Print'))).not.toThrow()
    const necklace = { ...bag(null), category: { ...BAGS, material_choices: null, default_description: null }, subcategories: [] }
    expect(() => assertDraftPushable(necklace)).not.toThrow()
  })
})

describe('SEO with a print', () => {
  it('names the print with the bag, and no material phrase after it', () => {
    const seo = buildSeo({
      skuPrefix: 'JBG', skuNumber: 1, material: 'Block Print', categoryName: 'Jaipur Bags', subcategoryLabel: 'Tote Bag', materialIsChoice: true,
    })
    expect(seo).toEqual({
      title: 'Wholesale Block Print Tote Bag — Jaipur Bags 001 | Qimati',
      description: 'Wholesale block print tote bag. Design 001. Minimum order ₹1,000, prepaid.',
    })
    expect(scanCopy('jaipur-bags-001-tote-bag', [['SEO title', seo.title], ['SEO description', seo.description]])).toEqual([])
  })
})

describe('the editor’s category switch with a choice list', () => {
  const option = (patch: Partial<CategoryOption>): CategoryOption => ({
    id: 'cat-nk', name: 'Necklaces', skuPrefix: 'NK', titlePattern: 'Necklace {n}', shopifyTag: 'Necklace', defaultWeightG: 0,
    defaultStock: 0, lastNumber: 0, subcategories: [], defaultMaterial: null, defaultDescription: null,
    materialChoices: null, materialLabel: null, ...patch,
  })
  // As production holds it: the choice list, and the cotton default kept for the app before D185.
  const bags = option({
    id: 'cat-bags', name: 'Jaipur Bags', materialChoices: PRINTS, materialLabel: 'Print', defaultMaterial: '250 GSM cotton, quilted',
    subcategories: [{ id: 'sub-tote', name: 'Totes', titleLabel: 'Tote Bag', bySizes: false, defaultDescription: TOTE_TEXT }],
  })
  const necklaces = option({})
  const form = (patch: Partial<EditorForm>): EditorForm => ({
    categoryId: null, subcategoryId: null, materialId: null, customMaterial: '', descriptionOverride: null, price: '',
    stock: '', weight: '', titleSuffix: '', variantKind: 'none', variants: [], images: [], allowZeroStock: false, ...patch,
  })

  it('clears a metal or a typed material that a bag cannot take', () => {
    expect(categorySwitch(form({ materialId: 'mat-316l' }), necklaces, bags)).toEqual({ subcategoryId: null, materialId: null, customMaterial: '' })
    expect(categorySwitch(form({ customMaterial: 'Canvas' }), necklaces, bags)).toEqual({ subcategoryId: null, materialId: null, customMaterial: '' })
  })

  it('keeps a print the bag can take (the batch’s sticky pick)', () => {
    expect(categorySwitch(form({ customMaterial: 'Block Print' }), null, bags)).toEqual({ subcategoryId: null })
  })

  it('takes the print away from the next necklace, and keeps what was typed for a necklace', () => {
    const fromBag = form({ subcategoryId: 'sub-tote', customMaterial: 'Block Print', titleSuffix: '(Tote Bag)' })
    expect(categorySwitch(fromBag, bags, necklaces)).toEqual({ subcategoryId: null, titleSuffix: '', materialId: null, customMaterial: '' })
    expect(categorySwitch(form({ materialId: 'mat-316l' }), necklaces, option({ id: 'cat-er', name: 'Earrings' }))).toEqual({ subcategoryId: null })
    // A cotton remembered from before D185 leaves too.
    expect(categorySwitch(form({ customMaterial: '250 GSM cotton, quilted' }), bags, necklaces)).toEqual({ subcategoryId: null, materialId: null, customMaterial: '' })
  })
})

describe('the owner’s templates in the data script', () => {
  const sql = readFileSync('scripts/jaipur-bags-category.sql', 'utf8')
  // Names and texts are data the owner re-cuts: compare by tag, never by name.
  it('give every chip a text with a print line, and use no banned or maker words', () => {
    const chips = [...sql.matchAll(/^\s*\(\d+,\s*'[^']+',\s*'[^']+',\s*'(JBG-[^']+)'\)/gm)].map((m) => m[1])
    const texts = [...sql.matchAll(/^\s*\('(JBG-[^']+)',\s*$/gm)].map((m) => m[1])
    expect(chips.length).toBeGreaterThan(0)
    expect([...texts].sort()).toEqual([...chips].sort())
    expect(sql.match(/E'\{print\}\\n'/g)).toHaveLength(chips.length)
    expect(sql).not.toMatch(/handcraft|crafted|we make|artisan|100%|\bbest\b|guarantee/i)
  })

  it('name no metal in any bag text (the D122 material workflow would read one as the material)', () => {
    const texts = [...sql.matchAll(/E'((?:[^']|'')*)'/g)].map((m) => m[1]).join('\n')
    expect(texts).toContain('250 GSM cotton')
    expect([...bodyMaterials(texts)]).toEqual([])
  })
})
