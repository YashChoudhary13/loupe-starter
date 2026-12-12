/**
 * D211 — the GST helpers and the shop switch reader. Pure: the Shopify client is a fake.
 */
import { describe, expect, it } from 'vitest'

import { exclusivePaise, inclusivePaise } from '@/lib/publish/identity'
import { GST_SWITCH_QUERY, GstSwitchError, readGstInclusive } from '@/lib/shopify/gst-switch'
import { ShopifyError } from '@/lib/shopify/errors'

describe('inclusivePaise / exclusivePaise', () => {
  it('every whole-rupee price from Rs 1 to Rs 30,000 comes back exactly, at 3 % and at 5 %', () => {
    for (const prefix of ['NK', 'JBG']) {
      for (let rupees = 1; rupees <= 30_000; rupees += 1) {
        const paise = rupees * 100
        if (exclusivePaise(inclusivePaise(paise, prefix), prefix) !== paise) throw new Error(`${prefix} Rs ${rupees} does not come back`)
      }
    }
  })

  it('JBG is 5 %, every other prefix 3 %, rounded to whole paise', () => {
    expect(inclusivePaise(45_000, 'JBG')).toBe(47_250)
    expect(inclusivePaise(45_000, 'NK')).toBe(46_350)
    expect(inclusivePaise(12_345, 'ER')).toBe(12_715)
    expect(exclusivePaise(47_250, 'JBG')).toBe(45_000)
    expect(exclusivePaise(15_000, 'CB')).toBe(14_563)
  })

  it('rounds half up, as lift.py does (Math.floor would give one paisa less)', () => {
    expect(inclusivePaise(9_950, 'NK')).toBe(10_249) // 10,248.5
    expect(inclusivePaise(9_990, 'JBG')).toBe(10_490) // 10,489.5
    expect(inclusivePaise(99_999, 'NK')).toBe(102_999) // 102,998.97
  })
})

describe('readGstInclusive', () => {
  const client = (shop: unknown) => ({ graphql: async <T,>(query: string) => { expect(query).toBe(GST_SWITCH_QUERY); return { shop } as T } })

  it('not set or false is off, true is on', async () => {
    expect(await readGstInclusive(client({ metafield: null }))).toBe(false)
    expect(await readGstInclusive(client({ metafield: { value: 'false' } }))).toBe(false)
    expect(await readGstInclusive(client({ metafield: { value: 'true' } }))).toBe(true)
  })

  it('anything else throws a GstSwitchError rather than guess, keeping a Shopify error\'s retryable', async () => {
    await expect(readGstInclusive(client({ metafield: { value: 'yes' } }))).rejects.toThrow(/not true or false/)
    await expect(readGstInclusive(client(null))).rejects.toThrow(/did not return the shop/)
    const denied = readGstInclusive({ graphql: async () => { throw new Error('ACCESS_DENIED') } })
    await expect(denied).rejects.toBeInstanceOf(GstSwitchError)
    await expect(denied).rejects.toThrow('ACCESS_DENIED')
    const busy = readGstInclusive({ graphql: async () => { throw new ShopifyError('throttled', { kind: 'throttled', retryable: true }) } })
    await expect(busy).rejects.toMatchObject({ kind: 'throttled', retryable: true })
  })
})
