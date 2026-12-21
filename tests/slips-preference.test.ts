import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { printSlips } from '@/lib/slips/print'
import { order, printWorld } from './helpers/print-world'

const customer = (tags: string[]) => ({ id: 'gid://shopify/Customer/90', tags, displayName: null, phone: null, email: null })
const run = (w: ReturnType<typeof printWorld>) => printSlips('desk', null, w.deps)

describe('courier choices saved on the Shopify customer', () => {
  it('holds the page when the preference conflicts or coverage cannot be confirmed', async () => {
    for (const [tags, serves] of [
      [['Courier:Delhivery'], false], [['Courier:Delhivery'], null], [['Courier:Delhivery', 'Courier:DTDC'], true],
      [['Courier:Delhivry'], true], [['Courier:DTDC'], true],
    ] as const) {
      const w = printWorld({ open: [order(1, { customer: customer([...tags]) })], carriers: { '400001': 'Delhivery' }, delhiveryServes: serves, delhivery: {} })
      const result = await run(w)
      expect(result.red).toHaveLength(1)
      expect(w.dtdc!.calls.book).toHaveLength(0)
      expect(w.delhivery!.calls.book).toHaveLength(0)
    }
  })
  it('does not silently substitute another courier after a refusal', async () => {
    const w = printWorld({ open: [order(1, { customer: customer(['courier: Delhivery']) })],
      delhivery: { book: [new CourierError('order', 'pincode not served', 'REFUSED')] } })
    expect((await run(w)).red).toHaveLength(1)
    expect(w.delhivery!.calls.book).toHaveLength(1)
    expect(w.dtdc!.calls.book).toHaveLength(0)
  })
  it('supports explicit domestic courier choices and keeps the ordinary international rule', async () => {
    const w = printWorld({ open: [
      order(1, { customer: customer(['Courier:Tirupati']) }),
      order(2, { customer: customer(['courier: India Post']) }),
      order(3, { customer: customer(['Courier:DTDC']) }, { provinceCode: 'GJ', zip: '380001' }),
      order(4, { customer: customer(['Courier:Delhivery']) }, { country: 'France', countryCode: 'FR' }),
    ], delhivery: {} })
    await run(w)
    expect([1, 2, 3, 4].map(n => w.row(n).strip.carrier)).toEqual(['Tirupati', 'Speed Post', 'DTDC', 'International'])
  })
  it('books Delhivery even where DTDC serves and leaves the next customer on the same pin alone', async () => {
    const w = printWorld({ open: [order(1, { customer: customer(['wholesale', 'Courier:Delhivery']) }), order(2)], delhivery: {} })
    await run(w)
    expect(w.delhivery!.calls.book.map(p => p.reference)).toEqual(['Qimati1-L'])
    expect(w.row(1).strip.tracking?.courier).toBe('Delhivery')
    expect(w.dtdc!.calls.book.map(p => p.reference)).toEqual(['Qimati2'])
  })
})
