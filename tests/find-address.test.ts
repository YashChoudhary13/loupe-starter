import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
import { ordersAddressed, type Addressed } from '@/lib/find/address'
import type { SlipStrip } from '@/lib/slips/types'

/** D230: whose parcel a photograph shows, from the name, phone number and PIN code on its slip. Invented people and numbers only. */
const strip = (changes: Partial<SlipStrip>): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], ...changes })
const booked = (number: string) => strip({ carrier: 'DTDC', tracking: { number, addressKey: '' } })
const order = (number: number, changes: Partial<Addressed> = {}): Addressed => ({ number, name: 'Asha Example', pincode: '313001', phones: ['+91 98000 00001'], strip: strip({ carrier: 'Tirupati' }), ...changes })
const other = order(9902, { name: 'Ravi Sample', pincode: '302001', phones: ['9800000002'] })

describe('the order an address names', () => {
  it('needs two of the phone number, PIN code and name', () => {
    const orders = [order(9901), other]
    expect(ordersAddressed({ name: 'ASHA  EXAMPLE', phone: '09800000001' }, null, null, orders)).toEqual([9901])
    expect(ordersAddressed({ name: null, phone: '9800000001' }, '313 001', null, orders)).toEqual([9901])
    expect(ordersAddressed({ name: 'Asha Exampel', phone: null }, '313001', null, [order(9901, { name: 'Asha Example Jewels' }), other])).toEqual([])
    expect(ordersAddressed({ name: 'Asha Examplo', phone: null }, '313001', null, orders)).toEqual([9901]) // one letter misread
    expect(ordersAddressed({ name: 'Asha Example', phone: null }, null, null, orders)).toEqual([]) // a name alone
    expect(ordersAddressed({ name: 'Asha Example', phone: '9800000002' }, null, null, orders)).toEqual([]) // each fits another order
    expect(ordersAddressed({ name: null, phone: null }, '313001', null, orders)).toEqual([])
  })
  it('names both when two parcels of one buyer fit, and the sticker tells them apart', () => {
    const orders = [order(9901, { strip: booked('X1000000001') }), order(9911, { strip: booked('X1000000002') })], to = { name: 'Asha Example', phone: '9800000001' }
    expect(ordersAddressed(to, '313001', null, orders)).toEqual([9901, 9911])
    expect(ordersAddressed(to, '313001', 'X1000000002', orders)).toEqual([9911])
    expect(ordersAddressed(to, '313001', 'X1000000009', orders)).toEqual([]) // another parcel's sticker
  })
  it('takes a club as the one parcel it is', () => {
    const orders = [order(9901, { strip: booked('X1000000001') }), order(9911, { strip: strip({ ridesOn: { order: 9901, number: 'X1000000001', courier: 'DTDC' } }) })]
    expect(ordersAddressed({ name: 'Asha Example', phone: '9800000001' }, '313001', null, orders)).toEqual([9901])
  })
  it('takes any sticker for a slip that printed before a courier was chosen (Qimati10691)', () => {
    expect(ordersAddressed({ name: 'Asha Example', phone: '9800000001' }, '313001', '241600500001', [order(9901, { strip: strip({ carrier: null }) }), other])).toEqual([9901])
  })
  it('does not put a D or Tirupati sticker on an order that goes by a booked number', () => {
    const to = { name: 'Asha Example', phone: '9800000001' }
    expect(ordersAddressed(to, '313001', 'D1000000001', [order(9901, { strip: booked('X1000000001') })])).toEqual([])
    expect(ordersAddressed(to, '313001', 'D1000000001', [order(9901, { strip: strip({ carrier: 'DTDC', dTracking: true }) })])).toEqual([9901])
  })
})
