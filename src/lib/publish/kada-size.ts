/**
 * D236 (owner, 2026-12-23): every kada is Small (2.2 to 2.4), Regular (2.4 to 2.6), or sold in
 * several sizes. The store's Size filter on Kada Bracelets reads the tags Small and Regular.
 * The several-sizes chip has no title ending and no tag of its own: the sizes picked decide.
 */
import { seriesRank } from './variant-order'

export const KADA_SIZES: readonly string[] = ['2.2', '2.4', '2.6']

/** The sizes on a draft, whichever stock method holds them. */
export function pickedSizes(
  kind: string,
  variants: readonly { readonly value: string; readonly sizeValue?: string | null }[],
): string[] {
  const sizes = kind === 'size' ? variants.map((v) => v.value) : kind === 'colour_size' ? variants.map((v) => v.sizeValue ?? '') : []
  return sizes.map((size) => size.trim()).filter(Boolean)
}

/** 2.2 is Small, 2.4 is both, 2.6 and bigger is Regular; a size in words is Small only when it says so. */
export function kadaSizeTags(sizes: readonly string[]): string[] {
  const middle = seriesRank('2.4')
  const tags = new Set<string>()
  for (const size of sizes) {
    const at = seriesRank(/\d\.\d{1,2}/.exec(size)?.[0] ?? size)
    if (/small/i.test(size) || at <= middle) tags.add('Small')
    if (!/small/i.test(size) && at >= middle) tags.add('Regular')
  }
  return ['Small', 'Regular'].filter((tag) => tags.has(tag))
}
