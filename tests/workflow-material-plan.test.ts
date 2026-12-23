import { describe, expect, it } from 'vitest'

import {
  badgeFor,
  bodyMaterials,
  planMaterialFixes,
  type MaterialProductInput,
} from '@/lib/workflows/material-plan'

const PREFIXES = new Map([
  ['rings', 'RS'],
  ['necklace', 'NK'],
  ['anklets', 'AK'],
])

function product(overrides: Partial<MaterialProductInput>): MaterialProductInput {
  return {
    id: 'gid://shopify/Product/1',
    handle: 'rings-263',
    title: 'Rings 263',
    status: 'ACTIVE',
    tags: ['304', 'NEWEST', 'Rings'],
    descriptionHtml: 'Premium 316L Stainless Steel – highly durable, rust-resistant and ready for everyday wear',
    createdAt: '2026-09-01T00:00:00Z',
    seoTitle: 'Wholesale 304 Stainless Steel Ring — 256 | Qimati',
    seoDescription: 'x',
    material: '304',
    ...overrides,
  }
}

describe('material planner (D122)', () => {
  it('reads the description material and the theme badge priority', () => {
    expect([...bodyMaterials('Premium 316L Stainless Steel')]).toEqual(['316L'])
    expect([...bodyMaterials('316 l steel and brass')].sort()).toEqual(['316L', 'Brass'])
    expect(badgeFor(['304', 'Brass', '316L'])).toBe('316L')
    expect(badgeFor(['Rings'])).toBeNull()
  })

  it('makes tag, metafield and SEO follow the description of an admin duplicate', () => {
    const plan = planMaterialFixes([product({})], PREFIXES)
    expect(plan.active).toBe(1)
    expect(plan.needsHuman).toEqual([])
    expect(plan.changes).toHaveLength(1)
    const change = plan.changes[0]
    expect(change.material).toBe('316L')
    expect(change.tags?.after).toEqual(['NEWEST', 'Rings', '316L'])
    expect(change.metafield).toEqual({ before: '304', after: '316L' })
    expect(change.seo?.after.title).toBe('Wholesale 316L Stainless Steel Ring — 263 | Qimati')
    expect(change.seo?.after.description).toContain('Design 263')
  })

  it('reports, never guesses, when the description names two materials or none', () => {
    const plan = planMaterialFixes(
      [
        product({ handle: 'necklace-843', descriptionHtml: 'Premium 316L Stainless Steel … Premium 304 Stainless Steel' }),
        product({ handle: 'bag-1', descriptionHtml: 'A canvas bag', tags: ['AS', 'NEWEST'], material: null }),
        product({ handle: 'np-2', descriptionHtml: 'Premium something', tags: ['NP', '304'], material: null }),
      ],
      PREFIXES,
    )
    expect(plan.changes).toEqual([])
    expect(plan.needsHuman.map((row) => row.handle)).toEqual(['necklace-843', 'np-2'])
  })

  // The live shape on 23 Dec 2026: metal corrected by hand in the first line, magnet line left from intake.
  const listing = (first: string, magnet: string) =>
    `<ul>\n<li style="list-style-type: none;">\n<ul>\n<li>Premium ${first} – highly durable</li>\n<li>Finished in 18KT Gold Tone</li>\n<li>May or may not attract a magnet – normal for ${magnet} stainless steel after shaping and polishing.</li>\n<li>Extra E-Coating Layer on top</li>\n</ul>\n</li>\n</ul>`

  it('takes the first line as the truth and makes the magnet line follow (D231)', () => {
    const before = listing('304 Stainless Steel', '316L')
    const plan = planMaterialFixes([product({ descriptionHtml: before, tags: ['316L', 'Rings'], material: '316L' })], PREFIXES)
    expect(plan.needsHuman).toEqual([])
    expect(plan.changes[0]).toMatchObject({ material: '304', tags: { after: ['Rings', '304'] }, metafield: { after: '304' } })
    expect(plan.changes[0].description?.after).toBe(listing('304 Stainless Steel', '304'))
  })

  it('gives a brass product the brass magnet line and touches no other line', () => {
    const plan = planMaterialFixes([product({ descriptionHtml: listing('Brass', '316L'), tags: ['Brass', 'Rings'], material: '316L' })], PREFIXES)
    const after = plan.changes[0].description?.after ?? ''
    expect(plan.changes[0].material).toBe('Brass')
    expect(after).toContain('<li>Brass is non-magnetic –')
    expect(after).not.toContain('316L')
    expect(after).toContain('<li>Premium Brass – highly durable</li>')
    expect(after).toContain('<li>Extra E-Coating Layer on top</li>')
  })

  it('still reports two metals outside the magnet line, and reads the magnet line when it is all there is', () => {
    const two = listing('316L Stainless Steel', '316L').replace('Finished in', 'Premium 304 Stainless Steel, finished in')
    const only = listing('steel', '304')
    const plan = planMaterialFixes([product({ handle: 'two', descriptionHtml: two }), product({ handle: 'only', descriptionHtml: only })], PREFIXES)
    expect(plan.needsHuman.map((row) => row.handle)).toEqual(['two'])
    expect(plan.changes.map((change) => [change.handle, change.material])).toEqual([['only', '304']])
    expect(plan.changes[0].description).toBeUndefined()
  })

  it('leaves consistent products, drafts and zz- test products alone', () => {
    const consistent = product({
      tags: ['316L', 'NEWEST', 'Rings'],
      material: '316L',
      seoTitle: 'Wholesale 316L Stainless Steel Ring — 263 | Qimati',
      seoDescription:
        'Wholesale 316L stainless steel ring with an 18kt gold-colour PVD finish. Design 263. Minimum order ₹1,000, prepaid. New designs twice a week from Jaipur.',
    })
    const plan = planMaterialFixes(
      [consistent, product({ status: 'DRAFT' }), product({ handle: 'zz-probe' })],
      PREFIXES,
    )
    expect(plan.active).toBe(1)
    expect(plan.changes).toEqual([])
    expect(plan.findings).toEqual([])
  })

  it('does not regenerate SEO written before the Loupe era', () => {
    const plan = planMaterialFixes(
      [product({ createdAt: '2026-08-20T00:00:00Z', tags: ['316L', 'NEWEST', 'Rings'], material: '316L' })],
      PREFIXES,
    )
    expect(plan.changes).toEqual([])
  })
})
