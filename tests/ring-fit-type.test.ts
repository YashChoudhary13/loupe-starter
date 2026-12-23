/**
 * The shop's Fit Type filter. D235: a ring sold in sizes is Non-adjustable, any other ring Adjustable.
 * D238: a kada is Adjustable only when that was picked as its size in Loupe.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ShopifyClient } from '@/lib/shopify/client'
import { fitType, syncMaterialMetafield } from '@/lib/shopify/product-set'

const ring = { tags: ['Rings', 'NEWEST', '316L'], secondaryOptionName: null }

describe('fitType', () => {
  it('follows the size option, alone or beside a colour', () => {
    expect(fitType({ ...ring, optionName: 'Size' })).toBe('Non-adjustable')
    expect(fitType({ ...ring, optionName: 'Color', secondaryOptionName: 'Size' })).toBe('Non-adjustable')
    expect(fitType({ ...ring, optionName: null })).toBe('Adjustable')
    expect(fitType({ ...ring, optionName: 'Color' })).toBe('Adjustable')
  })

  it('follows the size picked in Loupe for a kada, whatever its options', () => {
    const kada = (size: string[], optionName: 'Color' | 'Size' | null = null) => fitType({ tags: ['kada', ...size, 'NEWEST', '316L'], optionName })
    expect(kada(['Adjustable'])).toBe('Adjustable')
    expect(kada(['Adjustable'], 'Color')).toBe('Adjustable')
    expect(kada(['Small'])).toBe('Non-adjustable')
    expect(kada(['Regular'], 'Color')).toBe('Non-adjustable')
    expect(kada(['Small', 'Regular'], 'Size')).toBe('Non-adjustable')
  })

  it('says nothing about any other product, a men’s kada included', () => {
    expect(fitType({ tags: ['Necklace', 'NEWEST'], optionName: null })).toBeNull()
    expect(fitType({ tags: ['MJ', 'MJ-Kada-Bracelet', 'NEWEST'], optionName: null })).toBeNull()
  })
})

describe('syncMaterialMetafield', () => {
  const sent = async (fit: ReturnType<typeof fitType>) => {
    const graphql = vi.fn<(query: string, variables: { metafields: { key: string; value: string }[] }) => Promise<unknown>>(async () => ({
      metafieldsSet: { metafields: [{ id: 'gid://shopify/Metafield/1' }], userErrors: [] },
    }))
    await syncMaterialMetafield({ graphql } as unknown as ShopifyClient, 'gid://shopify/Product/1', '316L', fit)
    expect(graphql).toHaveBeenCalledTimes(1)
    return graphql.mock.calls[0][1].metafields.map(({ key, value }) => [key, value])
  }

  it('sends the fit with the material for a ring, and only the material for anything else', async () => {
    expect(await sent('Adjustable')).toEqual([['material', '316L'], ['fit_type', 'Adjustable']])
    expect(await sent(null)).toEqual([['material', '316L']])
  })
})
