import { describe, expect, it, vi } from 'vitest'
import type { ShopifyClient } from '@/lib/shopify/client'
import { listForPrint } from '@/lib/shopify/saved-address'

// Owner, 22 Dec 2026: a customer marked `Address:Saved` whose order arrives without an address goes to the saved one.
const HOME = { firstName: 'R', lastName: 'S', company: null, address1: '12 Test Road', address2: null, city: 'Udaipur', provinceCode: 'RJ', zip: '313001', countryCodeV2: 'IN', phone: '+919800000001' }
const TYPED = { name: 'R S', phone: null, address1: '9 Other Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India', countryCodeV2: 'IN' }
type Case = { tags?: string[]; saved?: typeof HOME | null; typed?: typeof TYPED | null; refuse?: boolean }
function shop(cases: Record<number, Case>) {
  const placed = new Map<string, unknown>(Object.entries(cases).map(([n, one]) => [`o${n}`, one.typed ?? null])), writes: { id: string; shippingAddress: Record<string, unknown> }[] = []
  const raw = (id: string) => ({ id, name: `Qimati${id.slice(1)}`, createdAt: '2026-12-22T05:00:00Z', cancelledAt: null, note: null, tags: [], email: null, phone: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
    currentTotalPriceSet: { shopMoney: { amount: '1' } }, customer: { id: 'c1', tags: [], displayName: 'R', defaultEmailAddress: null, defaultPhoneNumber: null }, shippingAddress: placed.get(id), billingAddress: null,
    fulfillmentOrders: { nodes: [] }, lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } })
  const graphql = vi.fn(async (query: string, vars: { id: string; ids: string[]; input: { id: string; shippingAddress: Record<string, unknown> } }) => {
    if (query.includes('LoupeSlipOrdersById')) return { nodes: vars.ids.map(raw) }
    if (query.includes('LoupeSlipOrders')) return { orders: { nodes: [...placed.keys()].map(raw), pageInfo: { hasNextPage: false, endCursor: null } } }
    const one = cases[Number((vars.id ?? vars.input.id).slice(1))]
    if (query.includes('LoupeSavedAddress')) return { order: { shippingAddress: placed.get(vars.id), customer: { tags: one.tags ?? [], defaultAddress: one.saved === undefined ? HOME : one.saved } } }
    if (one.refuse) return { orderUpdate: { userErrors: [{ message: 'Refused' }] } }
    writes.push(vars.input); placed.set(vars.input.id, { ...TYPED, address1: vars.input.shippingAddress.address1, zip: vars.input.shippingAddress.zip })
    return { orderUpdate: { userErrors: [] } }
  })
  return { client: { graphql } as unknown as ShopifyClient, writes }
}

describe('saved address at print', () => {
  it('fills only an order without an address of a marked customer, and prints it with that address', async () => {
    const s = shop({ 1: { tags: ['Courier:Tirupati', 'Address:Saved'] }, 2: { tags: ['Address:Saved'], typed: TYPED }, 3: { tags: ['Courier:Tirupati'] } })
    const { orders } = await listForPrint(s.client)
    const { countryCodeV2, ...rest } = HOME
    expect(s.writes).toEqual([{ id: 'o1', shippingAddress: { ...rest, countryCode: countryCodeV2 } }])
    expect(orders.map(order => order.shippingAddress?.address1 ?? null)).toEqual(['12 Test Road', '9 Other Road', null])
  })
  it('an incomplete saved address or a refusal by Shopify leaves the order without one and stops no other slip', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const tags = ['address: saved'], s = shop({ 1: { tags, saved: null }, 2: { tags, saved: { ...HOME, zip: '3130' } }, 3: { tags, refuse: true }, 4: { tags } })
    expect((await listForPrint(s.client)).orders.map(order => order.shippingAddress?.address1 ?? null)).toEqual([null, null, null, '12 Test Road'])
    expect(s.writes.map(write => write.id)).toEqual(['o4'])
  })
})
