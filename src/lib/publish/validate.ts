/**
 * What stops a publish, and why.
 *
 * CLAUDE.md hard rule 8 — "never block publish silently". Two things follow from
 * that, and both are the reason this returns a list rather than throwing on the
 * first problem:
 *
 *   - Every reason is reported at once. Telling an operator "no price", waiting
 *     for them to fix it, and then telling them "no material" is how a tool earns
 *     a reputation for wasting people's time.
 *   - Every reason carries the field it is about, so the console can point at it.
 *
 * The same invariants are enforced again inside `public.reserve_draft_identity()`.
 * That is not redundancy: these messages are for a person, those raises are for
 * anything that reaches the database without coming through here.
 */
import { variantSkus } from './variant-sku'
import { isControlledMaterial } from './description'
import { KADA_SIZES, kadaSizeTags, pickedSizes } from './kada-size'
import type { PublishInput, PublishOptions, SubcategoryRow } from './types'

/** The controlled material names a description can state. `316` alone counts as 316L. */
function materialsNamed(text: string): Set<string> {
  const found = new Set<string>()
  if (/\b316\s*L?\b/i.test(text)) found.add('316L')
  if (/\b304\b/.test(text)) found.add('304')
  if (/\bbrass\b/i.test(text)) found.add('Brass')
  return found
}

export type PublishBlockCode =
  | 'price_missing'
  | 'stock_zero'
  | 'variants_missing'
  | 'variant_codes_invalid'
  | 'material_missing'
  | 'material_conflict'
  | 'weight_unknown'
  | 'tag_unconfirmed'
  | 'subcategory_missing'
  | 'images_missing'

export interface PublishBlock {
  readonly code: PublishBlockCode
  readonly field: string
  readonly message: string
}

export class PublishBlockedError extends Error {
  readonly blocks: readonly PublishBlock[]

  constructor(draftId: string, blocks: readonly PublishBlock[]) {
    super(
      `Publish blocked for draft ${draftId}:\n` +
        blocks.map((b) => `  · ${b.field} — ${b.message}`).join('\n'),
    )
    this.name = 'PublishBlockedError'
    this.blocks = blocks
  }
}

/**
 * The weight a variant will be published with: the draft's own, else the
 * category default.
 *
 * `??` and not `||`, deliberately. NULL and 0 mean different things here:
 *
 *   NULL → "nobody has said."   Blocks publish.
 *   0    → "someone said zero." Publishes as 0 g.
 *
 * `||` would collapse the two and silently promote a deliberate 0 g on the draft
 * to whatever the category happened to carry. See docs/DECISIONS.md D19.
 */
export function resolveWeightG(input: PublishInput): number | null {
  return input.draft.weight_g ?? input.category.default_weight_g ?? null
}

/**
 * Option rows are the inventory source of truth. product_drafts.stock remains a
 * compatibility field for the pre-feature console, so it must never decide
 * whether a colour/number product is buyable.
 */
export function totalAvailableStock(input: PublishInput): number {
  return input.draft.variant_kind === 'none'
    ? input.draft.stock
    : input.variants.reduce((total, variant) => total + variant.stock, 0)
}

/** D183: the draft's sub-category, when it is one of its category's active ones. */
export function chosenSubcategory(input: PublishInput): SubcategoryRow | null {
  return input.subcategories?.find((option) => option.id === input.draft.subcategory_id) ?? null
}

/**
 * D183: a category with sub-categories (Jaipur Bags) needs one on every product.
 * productSet replaces ALL tags on each push, so the sub-category's tag — the one
 * its collection reads — can only come from Loupe; a product without it is in no
 * sub-category collection and no error says so.
 */
function subcategoryBlocks(input: PublishInput): PublishBlock[] {
  const chosen = chosenSubcategory(input)
  const block = subcategoryBlock(
    input.category.name,
    (input.subcategories ?? []).map((option) => ({ name: option.name, bySizes: option.shopify_tag === null })),
    chosen && { bySizes: chosen.shopify_tag === null },
    pickedSizes(input.draft.variant_kind, input.variants),
  )
  return block ? [block] : []
}

/** What is still missing from a category's required choice; null when nothing is. The editor runs the same function. */
export function subcategoryBlock(
  categoryName: string,
  options: readonly { readonly name: string; readonly bySizes: boolean }[],
  chosen: { readonly bySizes: boolean } | null,
  sizes: readonly string[],
): PublishBlock | null {
  if (options.length === 0 || (chosen && (!chosen.bySizes || sizes.length > 0))) return null
  const block = { code: 'subcategory_missing', field: 'subcategory' } as const
  // D236: kadas.
  if (chosen) return { ...block, message: `No size picked. Add the sizes this piece comes in (${KADA_SIZES.join(', ')}) under Stock method.` }
  const names = options.map((option) => option.name).join(', ')
  if (options.some((option) => option.bySizes)) {
    return { ...block, message: `No size. Every ${categoryName} product needs one (${names}): the store's Size filter reads it, and Shopify keeps only the tags Loupe sends.` }
  }
  return {
    ...block,
    message:
      `No sub-category. Every ${categoryName} product needs one (${names}): ` +
      "the store's collections and filters read its tag, and Shopify keeps only the tags Loupe sends.",
  }
}

/** The tags the draft's sub-category sends: its own, or for a kada in several sizes the ones its sizes ask for (D236). */
export function subcategoryTags(input: PublishInput): readonly string[] {
  const chosen = chosenSubcategory(input)
  if (!chosen) return []
  return chosen.shopify_tag === null ? kadaSizeTags(pickedSizes(input.draft.variant_kind, input.variants)) : [chosen.shopify_tag]
}

/**
 * D185: a category with its own choice list (Jaipur Bags: the print) takes only those;
 * a metal, a typed material or an older draft's "250 GSM cotton, quilted" counts as
 * missing. Null for a category without a list. The editor runs the same function.
 */
export function choiceBlock(
  choices: readonly string[] | null | undefined,
  label: string | null | undefined,
  material: string | null | undefined,
): PublishBlock | null {
  if (!choices?.length) return null
  if (choices.includes(material?.trim().replace(/\s+/g, ' ') ?? '')) return null
  const list = choices.length > 1 ? `${choices.slice(0, -1).join(', ')} or ${choices.at(-1)}` : choices[0]
  return {
    code: 'material_missing',
    field: 'material',
    message: `No ${(label?.trim() || 'material').toLowerCase()}. Pick ${list}: it is a line of the description and a word of the SEO title.`,
  }
}

function categoryChoiceBlock(input: PublishInput): PublishBlock | null {
  return choiceBlock(input.category.material_choices, input.category.material_label, input.materialName)
}

/**
 * D183: what even an unfinished Shopify DRAFT cannot go out without. Save draft
 * runs it before reserving a SKU, the background push before productSet; Publish
 * gets the same block from validateDraftForPublish. D185: a category's own choice
 * (the print) too — a jewellery draft may still go to Shopify without its metal (D60).
 */
export function assertDraftPushable(input: PublishInput): void {
  const choice = categoryChoiceBlock(input)
  const blocks = [...(choice ? [choice] : []), ...subcategoryBlocks(input)]
  if (blocks.length > 0) throw new PublishBlockedError(input.draft.id, blocks)
}

export function validateDraftForPublish(
  input: PublishInput,
  options: PublishOptions = {},
): readonly PublishBlock[] {
  const blocks: PublishBlock[] = []
  const { draft, category } = input
  try {
    variantSkus('PREVIEW001', draft.variant_kind, input.variants, draft.sku_scheme ?? 'legacy')
  } catch (error) {
    blocks.push({ code: 'variant_codes_invalid', field: 'variants', message: error instanceof Error ? error.message : 'Check variant names before creating barcodes.' })
  }

  if (draft.price_paise === null || draft.price_paise <= 0) {
    blocks.push({
      code: 'price_missing',
      field: 'price',
      message:
        draft.price_paise === null
          ? 'No price set. Publish is blocked on an empty price.'
          : `Price is ${draft.price_paise} paise. Publish is blocked on a zero price.`,
    })
  }

  if (totalAvailableStock(input) <= 0 && options.allowZeroStock !== true) {
    blocks.push({
      code: 'stock_zero',
      field: 'stock',
      message:
        `${draft.variant_kind === 'none' ? 'Stock' : 'Total choice stock'} is zero. ` +
        'Tick "publish with zero stock" if that is deliberate — ' +
        'a live product nobody can buy is usually a mistake, not a decision.',
    })
  }

  if (draft.variant_kind !== 'none' && input.variants.length === 0) {
    blocks.push({
      code: 'variants_missing',
      field: 'variants',
      message:
        (draft.variant_kind === 'colour' || draft.variant_kind === 'colour_size')
          ? 'Stock is set to “By colour”, but no colours have been added.'
          : draft.variant_kind === 'size'
            ? 'Stock is set to “By size”, but no sizes have been added.'
            : 'Stock is set to “Numbered choices”, but no numbered pieces have been added.',
    })
  }

  const choice = categoryChoiceBlock(input)
  if (choice) {
    blocks.push(choice)
  } else if (input.materialName === null) {
    blocks.push({
      code: 'material_missing',
      field: 'material',
      message:
        'No material. It supplies the first line of the product description and the ' +
        'custom.material metafield. Pick 304, 316L or Brass, or enter a custom material.',
    })
  }

  // The tag (card badge, 316L/304 collections), the custom.material metafield and
  // the SEO title all follow the selected material; a custom description that
  // names a different one ships a product whose badge contradicts its own text.
  // Found live on 22 products on 4 Sep 2026 (hand-made admin duplicates, but the
  // override path can produce the same thing).
  if (input.materialName && draft.description_override && isControlledMaterial(input.materialName)) {
    const named = materialsNamed(draft.description_override)
    const clean = input.materialName.trim().replace(/\s+/g, ' ')
    if (named.size > 0 && !(named.size === 1 && named.has(clean))) {
      blocks.push({
        code: 'material_conflict',
        field: 'description',
        message:
          `Material is ${clean}, but the custom description names ${[...named].join(' and ')}. ` +
          'The badge, collections and SEO title follow the material — make the text agree ' +
          'or switch back to the standard description.',
      })
    }
  }

  // D185: the same for a category's own choices (a bag's print), which its SEO title names.
  const choices = category.material_choices ?? []
  const picked = input.materialName?.trim().replace(/\s+/g, ' ') ?? ''
  if (draft.description_override && choices.includes(picked)) {
    const text = draft.description_override
    const named = choices.filter((choice) =>
      new RegExp(`\\b${choice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text),
    )
    if (named.length > 0 && !(named.length === 1 && named[0] === picked)) {
      const label = category.material_label?.trim() || 'Material'
      blocks.push({
        code: 'material_conflict',
        field: 'description',
        message:
          `${label} is ${picked}, but the custom description names ${named.join(' and ')}. ` +
          `The SEO title follows the ${label.toLowerCase()} — make the text agree ` +
          'or switch back to the standard description.',
      })
    }
  }

  // NULL only. A category whose default is 0 publishes as 0 g, because somebody
  // chose that; a category whose default is NULL has simply never been asked.
  if (resolveWeightG(input) === null) {
    blocks.push({
      code: 'weight_unknown',
      field: 'weight',
      message:
        `Weight is unknown — neither this draft nor the ${category.name} category has one, ` +
        'and NULL means nobody has said rather than zero. Set categories.default_weight_g ' +
        '(0 is allowed and means a deliberate zero) or set the weight on this draft.',
    })
  }

  if (category.shopify_tag === null || category.shopify_tag.trim() === '') {
    blocks.push({
      code: 'tag_unconfirmed',
      field: 'category',
      message:
        `The ${category.name} category (${category.sku_prefix}) has no confirmed Shopify tag. ` +
        'Collections are tag-driven, so guessing one publishes the product straight out of ' +
        'its collection without any error. Read the tag off a live product and set it.',
    })
  }

  blocks.push(...subcategoryBlocks(input))

  // Opt-OUT rather than opt-in. Every product Qimati sells exists because
  // somebody photographed it, so "no image" is a mistake unless a caller says
  // otherwise — and the only caller that does is the Phase 2 publish harness,
  // which has no photographs and is testing SKU behaviour.
  if (options.requireImages !== false && input.images.length === 0) {
    blocks.push({
      code: 'images_missing',
      field: 'images',
      message:
        'No image selected. Pick at least one version to publish — a listing with no ' +
        'photograph is the one thing a wholesale buyer cannot work around.',
    })
  }

  return blocks
}

export function assertPublishable(input: PublishInput, options: PublishOptions = {}): void {
  const blocks = validateDraftForPublish(input, options)
  if (blocks.length > 0) throw new PublishBlockedError(input.draft.id, blocks)
}
