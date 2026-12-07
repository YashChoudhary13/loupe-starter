import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('next/link', () => ({ default: (props: { href: string; children: unknown }) => createElement('a', { href: props.href }, props.children as string) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { listQcOrders, readQcOrder } from '@/lib/shopify/qc-orders'
import { HoldPanel, holdState, QcScreen } from '@/components/qc/QcScreen'
import { ClubQcScreen } from '@/components/qc/ClubQcScreen'
import type { ShopifyClient } from '@/lib/shopify/client'
import type { QcOrder, QcView } from '@/lib/qc/types'

/**
 * Order QC shows holds and cancels (D201): RULES.md R4.2 (a held order shows as on hold and does not go to the packing
 * station) and R5.2 (a cancelled or refunded order shows "Cancelled, do not send"). Invented orders, no customer data.
 */
const client = (graphql: ReturnType<typeof vi.fn>) => ({ graphql }) as unknown as ShopifyClient
const NOTE = 'hold till friday, ring 90000 00000' // an invented note carrying a phone-like number
const raw = (changes: Record<string, unknown> = {}) => ({ order: {
  id: 'gid://shopify/Order/1', name: 'Qimati9001', updatedAt: '2026-12-07T08:00:00Z', cancelledAt: null,
  displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID', note: null, tags: [], fulfillmentOrders: { nodes: [{ status: 'OPEN' }] },
  lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: 'gid://shopify/LineItem/1', title: 'Ring', variantTitle: 'Gold', sku: 'RS1', requiresShipping: true, unfulfilledQuantity: 2, image: null, variant: { id: 'gid://shopify/ProductVariant/1', sku: 'RS1', barcode: 'RS1', title: 'Gold' } }] },
  ...changes,
} })
const read = (changes: Record<string, unknown> = {}) => readQcOrder(client(vi.fn().mockResolvedValueOnce(raw(changes))), '1')

const view = (order: QcOrder): QcView => ({ order, events: [], shortages: [], operatorId: 'op',
  session: { id: `s-${order.id}`, order_id: order.id, fingerprint: 'f', snapshot: order, counts: {}, status: 'checking', generation: 1, version: 1, checked_at: '2026-12-07T08:00:00Z', completed_at: null, completed_by: null } })
const render = (element: ReturnType<typeof createElement>) => renderToString(element).replace(/<!-- -->/g, '')
const screen = async (changes: Record<string, unknown>) => render(createElement(QcScreen, { initialView: view(await read(changes)) }))

describe('R4.2: Order QC shows a held order as on hold, before any piece is scanned', () => {
  it('a hold word in the note: Hold, "On hold. Do not pack.", a fixed reason word, never the note text', async () => {
    const order = await read({ note: NOTE })
    expect(order.hold).toEqual({ state: 'held', why: ['hold word in note'] })
    expect(order.blockedReason).toBeNull() // the checklist stays open: staff check it and set it aside (lead's default, D138)
    expect(JSON.stringify(order)).not.toContain('90000') // the order is stored as the checklist's snapshot
    const html = await screen({ note: NOTE })
    expect(html).toContain('data-qc-hold="held"')
    expect(html).toContain('On hold. Do not pack.')
    expect(html).toContain('Why: hold word in note.')
    expect(html).toContain('put them in the HOLD box')
    expect(html).not.toContain('90000')
    expect(html.indexOf('On hold. Do not pack.')).toBeLessThan(html.indexOf('Scan or type the SKU'))
    expect(html).toContain('Complete QC') // not locked
  })
  it("Shopify's hold, also on only part of the order", async () => {
    expect((await read({ displayFulfillmentStatus: 'ON_HOLD', fulfillmentOrders: { nodes: [{ status: 'ON_HOLD' }] } })).hold).toEqual({ state: 'held', why: ['on hold in Shopify'] })
    expect((await read({ fulfillmentOrders: { nodes: [{ status: 'ON_HOLD' }, { status: 'OPEN' }] } })).hold).toEqual({ state: 'held', why: ['on hold in Shopify'] })
    expect(await screen({ fulfillmentOrders: { nodes: [{ status: 'ON_HOLD' }] } })).toContain('Why: on hold in Shopify.')
  })
  it('a hold tag', async () => {
    expect((await read({ tags: ['wholesale', 'Pending-check'] })).hold).toEqual({ state: 'held', why: ['hold tag'] })
  })
  it('an order not fully paid counts as held (RULES section 0, R1.3)', async () => {
    for (const status of ['PARTIALLY_PAID', 'PENDING', 'AUTHORIZED']) {
      const order = await read({ displayFinancialStatus: status })
      expect(order.hold).toEqual({ state: 'held', why: ['not fully paid'] })
      expect(order.blockedReason).toBeNull()
    }
    expect(await screen({ displayFinancialStatus: 'PARTIALLY_PAID' })).toContain('Why: not fully paid.')
  })
  it('a scheduled order is held, and stays blocked as before (D138)', async () => {
    const order = await read({ displayFulfillmentStatus: 'SCHEDULED' })
    expect(order.hold).toEqual({ state: 'held', why: ['scheduled in Shopify'] })
    expect(order.blockedReason).toContain('scheduled')
  })
  it('a note cannot fake a word: "wait; tag 2 boxes" is a hold word in the note, not a hold tag', async () => {
    expect((await read({ note: 'please wait; tag 2 boxes' })).hold).toEqual({ state: 'held', why: ['hold word in note'] })
    expect((await read({ note: 'pack well; on hold in Shopify' })).hold?.why).toEqual(['hold word in note'])
  })
  it('a read that lost a hold fact fails instead of reading clear', async () => {
    for (const lost of ['note', 'tags', 'fulfillmentOrders']) {
      const answer = raw(); delete (answer.order as Record<string, unknown>)[lost]
      await expect(readQcOrder(client(vi.fn().mockResolvedValueOnce(answer)), '1')).rejects.toThrow('did not say whether this order is on hold')
    }
    const listed = { id: 'x', name: 'x', createdAt: '', updatedAt: '', cancelledAt: null, note: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID' } // no tags
    await expect(listQcOrders(client(vi.fn().mockResolvedValue({ orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [listed] } })))).rejects.toThrow('did not say whether')
  })
  it('every reason at once is named, each in its fixed word', async () => {
    expect((await read({ note: NOTE, tags: ['hold'], displayFinancialStatus: 'PENDING', fulfillmentOrders: { nodes: [{ status: 'ON_HOLD' }] } })).hold?.why)
      .toEqual(['on hold in Shopify', 'hold word in note', 'hold tag', 'not fully paid'])
  })
  it('a paid order with no hold is clear: no panel, no pill', async () => {
    expect((await read()).hold).toEqual({ state: 'clear', why: [] })
    const html = await screen({})
    expect(html).not.toContain('data-qc-hold')
    expect(html).not.toContain('>Hold<')
  })
})

describe('R5.2: a cancelled or refunded order shows "Cancelled, do not send"', () => {
  it('cancelled: red, stronger than a hold, and the checklist is locked', async () => {
    const order = await read({ cancelledAt: '2026-12-07T09:00:00Z', note: NOTE })
    expect(order.hold).toEqual({ state: 'cancelled', why: ['cancelled'] })
    expect(order.blockedReason).toBe('Cancelled, do not send.') // qc_command refuses every action on a blocked snapshot
    const html = render(createElement(QcScreen, { initialView: view(order) }))
    expect(html).toContain('data-qc-hold="cancelled"')
    expect(html).toContain('bg-[#b3261e]')
    expect(html).toContain('Cancelled, do not send.')
    expect(html).not.toContain('On hold. Do not pack.')
    expect(html).toMatch(/<input[^>]*readOnly=""[^>]*id="qc-code"|<input[^>]*id="qc-code"[^>]*readOnly=""/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Complete QC</)
    // nothing on the screen invites a scan or a recount
    expect(html).toContain('Its pieces, not to send')
    expect(html).toContain('Nothing to scan for this order.')
    expect(html).not.toMatch(/Scan a pouch|Ready for the next pouch|Needs attention|to scan</)
  })
  it('a full refund is a cancel; a part refund is not', async () => {
    const refunded = await read({ displayFinancialStatus: 'REFUNDED' })
    expect(refunded.hold).toEqual({ state: 'cancelled', why: ['refunded'] })
    expect(refunded.blockedReason).toBe('Cancelled, do not send.')
    expect(render(createElement(QcScreen, { initialView: view(refunded) }))).toContain('Why: refunded.')
    const part = await read({ displayFinancialStatus: 'PARTIALLY_REFUNDED' })
    expect(part.hold).toEqual({ state: 'clear', why: [] })
    expect(part.blockedReason).toBeNull()
  })
})

describe('Club QC: each order carries its own state', () => {
  it('a club with one held order marks that checklist and leaves the other normal', async () => {
    const clear = await read()
    const held = { ...(await read({ note: NOTE })), id: 'gid://shopify/Order/2', name: 'Qimati9002' }
    const html = render(createElement(ClubQcScreen, { initialClub: { anchorId: clear.id, customer: 'Test buyer', members: [view(clear), view(held)], operatorId: 'op' } }))
    const left = html.slice(0, html.indexOf('data-club-member'))
    expect(left).toContain('On hold · Qimati9002')
    expect(left).toContain('On hold. Do not pack.')
    const sections = html.slice(html.indexOf('data-club-member')).split('data-club-member').slice(1)
    expect(sections).toHaveLength(2)
    expect(sections[0]).toContain('Qimati9001')
    expect(sections[0]).not.toContain('data-qc-hold')
    expect(sections[1]).toContain('Qimati9002')
    expect(sections[1]).toContain('data-qc-hold="held"')
    expect(sections[1]).toContain('Don’t have it') // its checklist stays open
    expect(html).not.toContain('90000')
  })
  it('a cancelled order inside a club is red and locked; the others stay open', async () => {
    const clear = await read()
    const cancelled = { ...(await read({ cancelledAt: '2026-12-07T09:00:00Z' })), id: 'gid://shopify/Order/2', name: 'Qimati9002' }
    const html = render(createElement(ClubQcScreen, { initialClub: { anchorId: clear.id, customer: 'Test buyer', members: [view(clear), view(cancelled)], operatorId: 'op' } }))
    expect(html).toContain('Cancelled · Qimati9002')
    const sections = html.slice(html.indexOf('data-club-member')).split('data-club-member').slice(1)
    expect(sections[0]).toMatch(/^="open"/)
    expect(sections[1]).toMatch(/^="attention"/)
    expect(html).toMatch(/border-\[#b3261e\]" data-club-member="attention"/)
    expect(sections[1]).toContain('Cancelled, do not send.')
    expect(sections[1]).not.toMatch(/Blocked|Recount needed|alone →/) // nothing invites a recount of an order that will not be sent
    expect(html).toContain('Confirm QC · 1 order')
  })
})

describe('a failed read never shows the order as clear', () => {
  it('a refresh that fails turns a clear order into "Could not check the hold state"; a known hold or cancel stays', () => {
    expect(holdState({ state: 'clear', why: [] }, false)).toBeNull()
    expect(holdState({ state: 'clear', why: [] }, true)).toBe('unchecked')
    expect(holdState(undefined, false)).toBe('unchecked') // a view without the state is not proof of clear
    expect(holdState({ state: 'held', why: ['hold tag'] }, true)).toBe('held')
    expect(holdState({ state: 'cancelled', why: ['cancelled'] }, true)).toBe('cancelled')
    const html = render(createElement(HoldPanel, { hold: { state: 'clear', why: [] }, readFailed: true }))
    expect(html).toContain('Could not check the hold state.')
    expect(html).toContain('Do not pack it yet.')
  })
  it('a read that fails when the screen opens throws, so the page says it could not open QC instead of a clear checklist', async () => {
    await expect(readQcOrder(client(vi.fn().mockRejectedValue(new Error('Shopify did not answer.'))), '1')).rejects.toThrow('Shopify did not answer.')
  })
})

describe('the QC list badge', () => {
  it('Hold by the one hold rule (note word, tag, unpaid, Shopify), Cancelled for a cancel or full refund, nothing for a part refund', async () => {
    const node = (id: string, changes: Record<string, unknown>) => ({ id, name: id, createdAt: '2026-12-07T08:00:00Z', updatedAt: '2026-12-07T08:00:00Z', cancelledAt: null, note: null, tags: [], displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID', ...changes })
    const graphql = vi.fn().mockResolvedValue({ orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
      node('note', { note: NOTE }), node('tag', { tags: ['wait'] }), node('unpaid', { displayFinancialStatus: 'PARTIALLY_PAID' }), node('shopify', { displayFulfillmentStatus: 'ON_HOLD' }),
      node('refunded', { displayFinancialStatus: 'REFUNDED' }), node('part', { displayFinancialStatus: 'PARTIALLY_REFUNDED' }), node('clear', {}),
    ] } })
    const { nodes } = await listQcOrders(client(graphql))
    expect(graphql.mock.calls[0][0]).toMatch(/cancelledAt note tags/)
    expect(Object.fromEntries(nodes.map(order => [order.id, order.hold.state]))).toEqual({ note: 'held', tag: 'held', unpaid: 'held', shopify: 'held', refunded: 'cancelled', part: 'clear', clear: 'clear' })
    expect(JSON.stringify(nodes)).not.toContain('90000') // the note is read for the rule and never handed to the page
  })
})
