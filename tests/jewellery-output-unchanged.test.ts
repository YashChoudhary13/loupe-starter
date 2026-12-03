/**
 * D185 — jewellery output is byte-identical to production before D185 (a80e393).
 *
 * Description HTML, SEO and tags for 12 categories × 6 materials × 3 overrides, hashed. The hash was
 * taken from the same matrix on a80e393; a change that moves any jewellery byte fails here. If such a
 * change is wanted, regenerate it from the new code on purpose and say why in DECISIONS.
 */
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'

import { buildDescriptionHtml } from '@/lib/publish/description'
import { buildProductTags } from '@/lib/publish/publish-product'
import { buildSeo } from '@/lib/publish/seo'

const A80E393 = '065efea9210d36ede1d84ed3ab042fe7b3f7f777e684c44126475259dfe5d9e0'

it('jewellery description, SEO and tags match production before D185', () => {
  const prefixes: [string, string, string][] = [
    ['NK', 'Necklaces', 'Necklace'], ['ER', 'Earrings', 'earrings'], ['BK', 'Kada Bracelets', 'kada'], ['CB', 'Chain Bracelets', 'cb'],
    ['RS', 'Rings', 'Rings'], ['AK', 'Anklets', 'anklets'], ['NP', 'Nose Pins', 'NP'], ['WH', 'Watches', 'watch'], ['HC', 'Hand Chains', 'Hand Chain'],
    ['INJ', 'Indian Jewellery', 'INJ'], ['HJ', 'Hair Jewellery', 'HA'], ['WC', 'Waist Chains', 'Waist Chain'],
  ]
  const materials = ['304', '316L', 'Brass', ' 316L ', 'Silver alloy', null]
  const overrides = [null, '• My own line\n• Second line', 'Premium 316L – long-lasting colour, anti-tarnish & scratch resistant\n• end']
  const rows = []
  for (const [prefix, name, tag] of prefixes) for (const material of materials) for (const override of overrides) {
    rows.push({
      prefix, material, override,
      html: buildDescriptionHtml(material, override),
      htmlNullCategory: buildDescriptionHtml(material, override, null),
      seo: buildSeo({ skuPrefix: prefix, skuNumber: 976, material, categoryName: name }),
      seoNullLabel: buildSeo({ skuPrefix: prefix, skuNumber: 1000, material, categoryName: name, subcategoryLabel: null }),
      tags: buildProductTags(tag, ['TEST'], material),
      tagsNullSub: buildProductTags(tag, [], material, null),
    })
  }
  expect(rows).toHaveLength(216)
  expect(createHash('sha256').update(JSON.stringify(rows, null, 1)).digest('hex')).toBe(A80E393)
})
