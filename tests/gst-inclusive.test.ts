/**
 * D211 — the GST helpers and the shop switch reader. Pure: the Shopify client is a fake.
 */
import { describe, expect, it } from 'vitest'

import { exclusivePaise, inclusivePaise } from '@/lib/publish/identity'
import { GST_SWITCH_QUERY, readGstInclusive } from '@/lib/shopify/gst-switch'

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
})

describe('readGstInclusive', () => {
  const client = (shop: unknown) => ({ graphql: async <T,>(query: string) => { expect(query).toBe(GST_SWITCH_QUERY); return { shop } as T } })

  it('not set or false is off, true is on', async () => {
    expect(await readGstInclusive(client({ metafield: null }))).toBe(false)
    expect(await readGstInclusive(client({ metafield: { value: 'false' } }))).toBe(false)
    expect(await readGstInclusive(client({ metafield: { value: 'true' } }))).toBe(true)
  })

  it('anything else throws rather than guess', async () => {
    await expect(readGstInclusive(client({ metafield: { value: 'yes' } }))).rejects.toThrow(/not true or false/)
    await expect(readGstInclusive(client(null))).rejects.toThrow(/did not return the shop/)
    await expect(readGstInclusive({ graphql: async () => { throw new Error('ACCESS_DENIED') } })).rejects.toThrow('ACCESS_DENIED')
  })
})
