import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { northEast } from '@/lib/slips/carrier'
import { printSlips } from '@/lib/slips/print'
import { order, printWorld } from './helpers/print-world'

/** D226 (owner, 22 Dec 2026): Mizoram, Assam and Nagaland go by Delhivery only, even where DTDC serves. Invented orders only. */
const NL = { provinceCode: 'NL', zip: '797115', city: 'Dimapur' }
const run = (w: ReturnType<typeof printWorld>) => printSlips('desk', null, w.deps)
const customer = (tags: string[]) => ({ id: 'gid://shopify/Customer/90', tags, displayName: null, phone: null, email: null })

describe('Mizoram, Assam and Nagaland', () => {
  it('reads the state code or the pincode, and leaves the neighbours alone', () => {
    const at = (provinceCode: string | null, zip: string | null) => northEast({ shippingAddress: { provinceCode, zip } })
    expect([at('MZ', '796001'), at('as', '781001'), at('NL', null), at(null, '788 001'), at('', '798612')]).toEqual([true, true, true, true, true])
    expect([at('ML', '793001'), at('MN', '795001'), at('AR', '791111'), at('TR', '799001'), at('WB', '780001'), at('SK', '737101')]).toEqual(Array(6).fill(false))
  })
  it('books Delhivery where DTDC serves too, and the next order on DTDC as usual', async () => {
    const w = printWorld({ open: [order(1, {}, NL), order(2)], delhivery: {} })
    expect(await run(w)).toMatchObject({ printed: 2, red: [] })
    expect(w.row(1).strip.tracking?.courier).toBe('Delhivery')
    expect(w.dtdc!.calls.book.map(p => p.reference)).toEqual(['Qimati2'])
  })
  it('waits for a person where Delhivery does not serve, could not be asked, or refuses the parcel: never another courier by itself', async () => {
    for (const [serves, book] of [[false, []], [null, []], [true, [new CourierError('order', 'pincode not served', 'REFUSED')]]] as const) {
      const w = printWorld({ open: [order(1, {}, NL)], delhiveryServes: serves, delhivery: { book: [...book] } })
      const outcome = await run(w)
      expect(outcome).toMatchObject({ printed: 0, red: [{ name: 'Qimati1', reason: expect.stringContaining('Mizoram, Assam and Nagaland') }] })
      expect(w.dtdc!.calls.book).toHaveLength(0)
    }
  })
  it('a courier saved for the customer comes first', async () => {
    const w = printWorld({ open: [order(1, { customer: customer(['Courier:India Post']) }, NL), order(2, { customer: customer(['Courier:DTDC']) }, NL)], delhivery: {} })
    await run(w)
    expect([w.row(1).strip.carrier, w.row(2).strip.tracking?.courier]).toEqual(['Speed Post', 'DTDC'])
  })
})
