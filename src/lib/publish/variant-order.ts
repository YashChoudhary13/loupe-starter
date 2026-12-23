/**
 * The Qimati rule for a series (D234): whatever a customer picks from that has an order of its
 * own — ring sizes, tray numbers, bangle sizes, Small/Medium/Large, initials — is shown in
 * ascending order, however the operator picked it. Colours and other plain names have no order
 * and stay as they were chosen.
 */
import type { SkuVariantKind } from './variant-sku'

const WORDS: Readonly<Record<string, number>> = {
  xxs: 0, xs: 1, 'extra small': 1, s: 2, small: 2, m: 3, medium: 3, regular: 3,
  l: 4, large: 4, big: 4, xl: 5, 'extra large': 5, xxl: 6, xxxl: 7,
}
const WORD = new RegExp(`^(${Object.keys(WORDS).sort((a, b) => b.length - a.length).join('|')})\\b`, 'i')

/** Where a value stands in its series; Infinity for a plain name, which goes last. */
export function seriesRank(value: string): number {
  const word = WORD.exec(value)
  if (word) return 1_000_000 + WORDS[word[1].toLowerCase()]
  // Bangle sizes are inches and sixteenths: 2.10 is 2 10/16, bigger than 2.8.
  // ponytail: only a bare 1.x to 3.x below 16 is read this way; ring sizes start at 4.
  const bangle = /^([1-3])\.(\d{1,2})$/.exec(value)
  if (bangle && Number(bangle[2]) < 16) return Number(bangle[1]) + Number(bangle[2]) / 16
  const number = /\d+(?:\.\d+)?/.exec(value)
  return number ? Number(number[0]) : Infinity
}

/** The items in ascending order of their value. Equal ranks and plain names keep the order they came in. */
export function ascending<T>(items: readonly T[], valueOf: (item: T) => string): T[] {
  const values = items.map((item) => valueOf(item).trim())
  // S, M and L alone are sizes; any other set of single letters is initials.
  const initials = values.every((v) => /^[a-z]$/i.test(v)) && values.some((v) => !/^[sml]$/i.test(v))
  return items
    .map((item, i) => ({ item, at: initials ? values[i].toUpperCase().charCodeAt(0) : seriesRank(values[i]) }))
    .sort((a, b) => (a.at === b.at ? 0 : a.at - b.at))
    .map(({ item }) => item)
}

/** A product's choices as they are shown and sent to Shopify. Colours keep their order; each colour's sizes ascend. */
export function ascendingVariants<T extends { readonly value: string; readonly sizeValue?: string | null }>(
  kind: SkuVariantKind,
  variants: readonly T[],
): T[] {
  if (kind === 'size' || kind === 'number') return ascending(variants, (v) => v.value)
  if (kind !== 'colour_size') return [...variants]
  const colourOf = (v: T) => v.value.trim().toLowerCase()
  return [...new Set(variants.map(colourOf))].flatMap((colour) =>
    ascending(variants.filter((v) => colourOf(v) === colour), (v) => v.sizeValue ?? ''))
}
