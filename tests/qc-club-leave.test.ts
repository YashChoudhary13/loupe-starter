import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// D201 review, finding 1: a club member cancelled, refunded or left part paid while the club screen is open leaves the
// server's club read. The screen must keep it on screen, say what it is, and keep it out of "Pack them in one parcel".
// Real listClubOrders, clubsOf, loadClubView and readQcOrder over a fake Shopify; invented orders, no customer data.
const mocks = vi.hoisted(() => ({ graphql: vi.fn(), view: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'probe.myshopify.com' }; graphql = mocks.graphql } }))
vi.mock('@/lib/qc/server', () => ({ loadQcView: mocks.view, resolveQcCode: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({}) }))
vi.mock('next/link', () => ({ default: (props: { href: string; children: unknown }) => createElement('a', { href: props.href }, props.children as string) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { clearClubCache, loadClubView } from '@/lib/qc/club'
import { readQcOrder } from '@/lib/shopify/qc-orders'
import { ClubQcScreen, mergeClub } from '@/components/qc/ClubQcScreen'
import type { ShopifyClient } from '@/lib/shopify/client'
import type { ClubView, QcOrder, QcView } from '@/lib/qc/types'

const gid = (n: number) => `gid://shopify/Order/${n}`
// One customer: same name, address, pincode and phone, so the packing-list rules club them.
const node = (n: number, over: Record<string, unknown> = {}) => ({ id: gid(n), name: `Probe${n}`, createdAt: '2026-12-07T08:00:00Z', cancelledAt: null, note: null, tags: [],
  email: null, phone: '+910000000001', displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', customer: null,
  shippingAddress: { name: 'Probe Buyer', phone: null, address1: 'Probe street 1', address2: null, city: 'Probe city', provinceCode: null, zip: '000001', country: 'IN' }, billingAddress: null, ...over })
const page = (...nodes: ReturnType<typeof node>[]) => ({ orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } })
const line = { id: 'gid://shopify/LineItem/1', variantId: 'gid://shopify/ProductVariant/1', title: 'Ring', variantTitle: 'Gold', sku: 'RS1', barcode: 'RS1', required: 1 }
const view = (order: QcOrder): QcView => ({ order, events: [], shortages: [], operatorId: 'op',
  session: { id: `s-${order.id}`, order_id: order.id, fingerprint: 'f', snapshot: order, counts: { [line.id]: 1 }, status: 'passed', generation: 1, version: 1, checked_at: '2026-12-07T08:00:00Z', completed_at: '2026-12-07T08:05:00Z', completed_by: 'op' } })
const clear = (n: number): QcOrder => ({ id: gid(n), name: `Probe${n}`, updatedAt: '2026-12-07T08:00:00Z', cancelledAt: null, fulfillmentStatus: 'UNFULFILLED', blockedReason: null, lines: [line], hold: { state: 'clear', why: [] } })
/** The order read alone, as the screen's GET /api/qc/<order> does (loadQcView reads it with readQcOrder). */
async function alone(n: number, over: Record<string, unknown> = {}): Promise<QcView> {
  const answer = { order: { id: gid(n), name: `Probe${n}`, updatedAt: '2026-12-07T09:00:00Z', cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID', note: null, tags: [],
    fulfillmentOrders: { nodes: [{ status: 'OPEN' }] }, lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: line.id, title: 'Ring', variantTitle: 'Gold', sku: 'RS1', requiresShipping: true, unfulfilledQuantity: 1, image: null, variant: { id: line.variantId, sku: 'RS1', barcode: 'RS1', title: 'Gold' } }] }, ...over } }
  return view(await readQcOrder({ graphql: vi.fn().mockResolvedValueOnce(answer) } as unknown as ShopifyClient, String(n)))
}
const render = (club: ClubView) => renderToString(createElement(ClubQcScreen, { initialClub: club })).replace(/<!-- -->/g, '')
const operator = { id: 'op' }

beforeEach(() => { vi.resetAllMocks(); clearClubCache(); mocks.view.mockImplementation(async (id: string) => view(clear(Number(id.split('/').pop())))) })

describe('a club member that leaves the club while the screen is open stays on it, out of the parcel', () => {
  const cases = [
    ['cancelled', { cancelledAt: '2026-12-07T09:00:00Z' }, ['Cancelled · Probe3', 'Cancelled, do not send.']],
    ['fully refunded', { displayFinancialStatus: 'REFUNDED' }, ['Cancelled · Probe3', 'Why: refunded.']],
    ['left part paid', { displayFinancialStatus: 'PARTIALLY_PAID' }, ['On hold · Probe3', 'Why: not fully paid.']],
  ] as const
  for (const [what, change, says] of cases) {
    it(`club of three, one ${what} after a piece of it was checked into the box: said by name with its pieces to take out, and no green`, async () => {
      mocks.graphql.mockResolvedValueOnce(page(node(1), node(2), node(3)))
      const before = (await loadClubView(gid(1), operator))!
      clearClubCache() // the screen's 30-second refresh, past OPEN_REUSE_MS
      mocks.graphql.mockResolvedValueOnce(page(node(1), node(2), node(3, change)))
      const after = await loadClubView(gid(1), operator)
      expect(after?.members.map(member => member.order.id)).toEqual([gid(1), gid(2)]) // the server drops it, as review-k found
      const club = mergeClub(before, after, [await alone(3, change)])
      expect(club.left).toEqual([gid(3)])
      expect(club.members.map(member => member.order.id)).toEqual([gid(1), gid(2), gid(3)])
      const html = render(club)
      for (const text of says) expect(html).toContain(text)
      expect(html).toContain('It left this club. Take its 1 checked piece out of the parcel.')
      expect(html).toContain('CLUB · 2 orders')
      expect(html).toContain('data-club-member="left"')
      // Its piece may be in the box: no green until the screen has said to take it out.
      expect(html).toContain('Take these pieces out first')
      expect(html).toContain('Probe3: 1 piece')
      expect(html).toContain('Then pack the others in one parcel.')
      expect(html).not.toContain('QC passed')
      expect(html).not.toContain('Pack them in one parcel.')
    })
  }
  it('an order that left with none of its pieces checked in: green may show, and it says to keep that order out', async () => {
    mocks.graphql.mockResolvedValueOnce(page(node(1), node(2), node(3)))
    const before = (await loadClubView(gid(1), operator))!
    clearClubCache()
    mocks.graphql.mockResolvedValueOnce(page(node(1), node(2), node(3, { cancelledAt: '2026-12-07T09:00:00Z' })))
    const after = await loadClubView(gid(1), operator)
    const untouched = await alone(3, { cancelledAt: '2026-12-07T09:00:00Z' })
    const html = render(mergeClub(before, after, [{ ...untouched, session: { ...untouched.session, counts: {} } }]))
    expect(html).toContain('It left this club. None of its pieces were checked in. Keep them out of the parcel.')
    expect(html).toContain('QC passed · all 2 orders')
    expect(html).toContain('Pack the others in one parcel. Keep Probe3 out of it.')
    expect(html).not.toContain('Take these pieces out first')
  })
  it('club of two, one cancelled: the club ends (409), and the screen shows both, the cancelled one in red', async () => {
    mocks.graphql.mockResolvedValueOnce(page(node(1), node(2)))
    const before = (await loadClubView(gid(1), operator))!
    clearClubCache()
    mocks.graphql.mockResolvedValueOnce(page(node(1), node(2, { cancelledAt: '2026-12-07T09:00:00Z' })))
    expect(await loadClubView(gid(1), operator)).toBeNull()
    const club = mergeClub(before, null, [await alone(1), await alone(2, { cancelledAt: '2026-12-07T09:00:00Z' })])
    expect(club.left).toEqual([gid(1), gid(2)])
    const html = render(club)
    expect(html).toContain('Cancelled · Probe2')
    expect(html).toContain('Cancelled, do not send.')
    expect(html).toContain('Not in this club now · Probe1')
    expect(html).toContain('Open it alone.')
    expect(html).not.toContain('QC passed')
    expect(html).not.toContain('Pack them')
  })
  it('an order whose own read fails is still kept apart, never shown as clear', () => {
    const had: ClubView = { anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members: [view(clear(1)), view(clear(2)), view(clear(3))] }
    const fresh: ClubView = { ...had, members: [view(clear(1)), view(clear(2))] }
    const html = render(mergeClub(had, fresh, [])) // the single read failed: the old view is kept
    expect(html).toContain('Not in this club now · Probe3')
    expect(html).toContain('Probe3: 1 piece')
    expect(html).not.toContain('QC passed')
  })
  it('an order that joins again is a member again', () => {
    const had: ClubView = { anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members: [view(clear(1)), view(clear(2)), view(clear(3))], left: [gid(3)] }
    expect(mergeClub(had, { ...had, left: undefined }, []).left).toEqual([])
  })
})

describe('D201 review, finding 4: green never says to pack while a hold state is unknown', () => {
  it('a club whose hold state could not be read shows no green at all, only "Could not check the hold state"', () => {
    const unknown = { ...clear(2), hold: undefined }
    const html = render({ anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members: [view(clear(1)), view(unknown)] })
    expect(html).toContain('Could not check the hold state.')
    expect(html).not.toContain('QC passed')
    expect(html).not.toContain('Pack them')
  })
})
