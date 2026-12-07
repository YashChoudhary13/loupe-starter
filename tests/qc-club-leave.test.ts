import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { afterConfirm, afterRead, ClubQcScreen, failedRead, inBox, landClub, mergeClub, newerMember, readClub, readyToPack, refreshGate, type ClubGet, type PackChecks } from '@/components/qc/ClubQcScreen'
import { HoldPanel } from '@/components/qc/QcScreen'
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

describe('D201 review round 2: the refresh as the screen runs it, on a controlled clock', () => {
  const start = new Date('2026-12-07T10:00:00Z').getTime()
  const at = (seconds: number) => vi.setSystemTime(start + seconds * 1000)
  let shop: ReturnType<typeof page>
  /** The screen's GETs answered by the real club read (loadClubView) and, for an order read alone, by readQcOrder's view. */
  const get = (alone: Record<number, QcView>): ClubGet => async url => {
    const club = /^\/api\/qc\/club\/(\d+)$/.exec(url), one = /^\/api\/qc\/(\d+)$/.exec(url)
    if (club) { const view = await loadClubView(gid(Number(club[1])), operator); return view ? { ok: true, status: 200, body: view } : { ok: false, status: 409, body: { error: 'This order is no longer clubbed.' } } }
    if (one && alone[Number(one[1])]) return { ok: true, status: 200, body: alone[Number(one[1])] }
    return { ok: false, status: 400, body: { error: 'unexpected request' } }
  }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); at(0); mocks.graphql.mockImplementation(async () => shop) })
  afterEach(() => { vi.useRealTimers() })

  it('the order the screen opened from is cancelled: the other two still form a club, read through the oldest of them', async () => {
    shop = page(node(1), node(2), node(3))
    const opened = (await loadClubView(gid(1), operator))!
    at(3); shop = page(node(1, { cancelledAt: '2026-12-07T10:00:03Z' }), node(2), node(3))
    at(31) // the 30-second refresh, past the club read's reuse
    const club = await readClub(opened, get({ 1: await alone(1, { cancelledAt: '2026-12-07T10:00:03Z' }) }))
    expect(club.anchorId).toBe(gid(2)) // scans now go through the club that is left
    expect(club.left).toEqual([gid(1)])
    const html = render(club)
    expect(html).toContain('Cancelled · Probe1')
    expect(html).toContain('Take its 1 checked piece out of the parcel.')
    expect(html).toContain('CLUB · 2 orders')
    expect(html).not.toContain('Not in this club now')
    expect(html).toContain('Take these pieces out first') // its piece was in the box: no green
    expect(html).not.toContain('QC passed')
  })
  it('the order the screen opened from is cancelled in a club of two: the club has ended, and both orders say so', async () => {
    shop = page(node(1), node(2))
    const opened = (await loadClubView(gid(1), operator))!
    at(31); shop = page(node(1, { cancelledAt: '2026-12-07T10:00:20Z' }), node(2))
    const club = await readClub(opened, get({ 1: await alone(1, { cancelledAt: '2026-12-07T10:00:20Z' }), 2: await alone(2) }))
    expect(club.left).toEqual([gid(1), gid(2)])
    const html = render(club)
    expect(html).toContain('Cancelled · Probe1')
    expect(html).toContain('Not in this club now · Probe2')
  })
  it('a member cancelled after its own pass: the read at the end of Confirm takes the green away', async () => {
    shop = page(node(1), node(2), node(3))
    const opened = (await loadClubView(gid(1), operator))!
    expect(render(opened)).toContain('QC passed · all 3 orders')
    at(40); shop = page(node(1), node(2), node(3, { displayFinancialStatus: 'REFUNDED' }))
    const html = render(await readClub(opened, get({ 3: await alone(3, { displayFinancialStatus: 'REFUNDED' }) })))
    expect(html).not.toContain('QC passed')
    expect(html).toContain('Probe3: 1 piece')
  })
})

describe('D201: a club refresh runs beside the scans and always lands (controlled clock)', () => {
  afterEach(() => { vi.useRealTimers() })
  // A member's view: `pieces` scanned (its session version moves with every scan), and the order as one Shopify read saw it.
  const counted = (n: number, pieces: number, hold: 'clear' | 'cancelled' = 'clear', readAt?: number): QcView => {
    const v = view({ ...clear(n), hold: { state: hold, why: hold === 'clear' ? [] : ['cancelled'] }, readAt: readAt === undefined ? undefined : new Date(readAt).toISOString() })
    return { ...v, session: { ...v.session, status: 'checking', version: pieces, counts: { [line.id]: pieces } } }
  }
  const club = (...members: QcView[]): ClubView => ({ anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members })
  const member = (c: ClubView, n: number) => c.members.find(m => m.order.id === gid(n))!
  const answer = (c: ClubView, v: QcView): ClubView => ({ ...c, members: c.members.map(m => m.order.id === v.order.id ? newerMember(m, v) : m) }) // the screen's merge

  it('a scan every 2 s and a 1-second club read every 30 s: every refresh lands, the news shows, no count goes back', async () => {
    vi.useFakeTimers(); const start = Date.now(), now = () => Date.now() - start
    let screen = club(counted(1, 0), counted(2, 0))
    let server = 0
    let leftAt: number | null = null // Probe2 is cancelled at 10 s and leaves the club
    const landed: number[] = []
    const gate = refreshGate(async () => {
      const readAt = server // the read sees Probe1's checklist as it is when the refresh starts
      await new Promise(resolve => setTimeout(resolve, 1_000))
      const fresh: ClubView = { ...screen, members: [counted(1, readAt)], left: leftAt !== null && now() > leftAt ? [gid(2)] : undefined }
      screen = landClub(screen, mergeClub(screen, fresh, [counted(2, 0, 'cancelled')]))
      landed.push(now())
    })
    leftAt = 10_000
    setInterval(gate.tick, 30_000)
    for (let t = 1_000; t < 120_000; t += 2_000) setTimeout(() => { server++; screen = answer(screen, counted(1, server)) }, t + 1_500)
    await vi.advanceTimersByTimeAsync(122_000)
    expect(landed).toEqual([31_000, 61_000, 91_000, 121_000]) // every refresh lands, a second after its tick
    expect(screen.left).toEqual([gid(2)]) // the news reached the screen
    expect(inBox(member(screen, 1))).toBe(60) // Probe1 kept every scanned piece, also the one answered during the last read
  })
  it('a tick while a refresh is running gets one more refresh after it', async () => {
    vi.useFakeTimers(); const start = Date.now()
    const runs: number[] = []
    const gate = refreshGate(async () => { runs.push(Date.now() - start); await new Promise(resolve => setTimeout(resolve, 1_000)) })
    gate.tick(); setTimeout(gate.tick, 500); setTimeout(gate.tick, 600) // the end of Confirm, then the Refresh button
    await vi.advanceTimersByTimeAsync(3_000)
    expect(runs).toEqual([0, 1_000])
  })

  // Worse wins, by the server's read time. Probe2 is cancelled in Shopify at 3 s. Scans reuse an order's read for up to
  // 15 s (D133), so an answer can be built from a read taken before the cancel and still arrive late.
  it('3a, after: an answer built from a pre-cancel read that lands after the refresh that saw the cancel never clears it', async () => {
    vi.useFakeTimers(); const t0 = Date.now(), at = (s: number) => t0 + s * 1000
    let screen = club(counted(1, 0, 'clear', at(0)), counted(2, 4, 'clear', at(0)))
    setTimeout(() => { screen = landClub(screen, club(counted(1, 0, 'clear', at(31)), counted(2, 4, 'cancelled', at(31)))) }, 32_000) // the club read at 31 s
    setTimeout(() => { screen = answer(screen, counted(2, 5, 'clear', at(20))) }, 33_000) // a scan answered from the 20 s read
    await vi.advanceTimersByTimeAsync(34_000)
    expect(member(screen, 2).order.hold?.state).toBe('cancelled')
    expect(inBox(member(screen, 2))).toBe(5) // its count still moves: the piece is in the box, and the panel says take it out
  })
  it('3a, during: the same stale answer landing while the refresh is reading never clears it either', async () => {
    vi.useFakeTimers(); const t0 = Date.now(), at = (s: number) => t0 + s * 1000
    let screen = club(counted(1, 0, 'clear', at(0)), counted(2, 4, 'clear', at(0)))
    const gate = refreshGate(async () => {
      const read = club(counted(1, 0, 'clear', at(31)), counted(2, 4, 'cancelled', at(31)))
      await new Promise(resolve => setTimeout(resolve, 1_000))
      screen = landClub(screen, read)
    })
    setTimeout(gate.tick, 31_000)
    setTimeout(() => { screen = answer(screen, counted(2, 5, 'clear', at(20))) }, 31_500) // lands mid-read
    await vi.advanceTimersByTimeAsync(33_000)
    expect(member(screen, 2).order.hold?.state).toBe('cancelled')
    expect(inBox(member(screen, 2))).toBe(5)
  })
  it('3b: a scan answer that saw the cancel is never overwritten by a refresh that read before it', async () => {
    vi.useFakeTimers(); const t0 = Date.now(), at = (s: number) => t0 + s * 1000
    let screen = club(counted(1, 0, 'clear', at(0)), counted(2, 4, 'clear', at(0)))
    const gate = refreshGate(async () => {
      const read = club(counted(1, 0, 'clear', at(32)), counted(2, 4, 'clear', at(32))) // reads at 32 s, before the cancel
      await new Promise(resolve => setTimeout(resolve, 2_000))
      screen = landClub(screen, read)
    })
    setTimeout(gate.tick, 32_000)
    setTimeout(() => { screen = answer(screen, counted(2, 4, 'cancelled', at(33))) }, 33_500) // cancelled at 32.5 s; read fresh at 33 s, refused
    await vi.advanceTimersByTimeAsync(35_000)
    expect(member(screen, 2).order.hold?.state).toBe('cancelled')
  })
  it('equal or missing read times: the worse state wins, in either order; counts follow the newer checklist', () => {
    const same = Date.parse('2026-12-07T10:00:00Z')
    for (const [have, incoming] of [[counted(2, 3, 'clear', same), counted(2, 2, 'cancelled', same)], [counted(2, 2, 'cancelled', same), counted(2, 3, 'clear', same)], [counted(2, 3, 'clear'), counted(2, 2, 'cancelled', same)], [counted(2, 2, 'cancelled'), counted(2, 3, 'clear')]]) {
      const merged = newerMember(have, incoming)
      expect(merged.order.hold?.state).toBe('cancelled')
      expect(inBox(merged)).toBe(3)
    }
    const unread = { ...counted(2, 1), order: { ...counted(2, 1).order, hold: undefined } } // not checked is worse than clear
    expect(newerMember(counted(2, 1, 'clear'), unread).order.hold).toBeUndefined()
    expect(newerMember(unread, counted(2, 1, 'clear')).order.hold).toBeUndefined()
  })
  it('4: after Confirm, no green until a club read that started after the last Confirm answer has landed', async () => {
    vi.useFakeTimers()
    let checks: PackChecks = { confirms: 0, readAfter: 0 }
    const seen: [number, boolean][] = []
    const look = (s: number) => setTimeout(() => seen.push([s, readyToPack(checks)]), s * 1000)
    let confirmsNow = 0
    const gate = refreshGate(async () => { const startedAt = confirmsNow; await new Promise(resolve => setTimeout(resolve, 1_000)); checks = afterRead(checks, startedAt) })
    setTimeout(gate.tick, 9_800) // a 30-second refresh already reading when Confirm answers
    setTimeout(() => { confirmsNow++; checks = afterConfirm(checks); gate.tick() }, 10_500) // Confirm passes Probe1, then asks for a read
    for (const s of [9, 10.6, 10.9, 11.6]) look(s)
    await vi.advanceTimersByTimeAsync(12_000)
    // 10.8 s: the read that began before Confirm lands: still no green. 11.8 s: the read Confirm asked for lands: green.
    expect(seen).toEqual([[9, true], [10.6, false], [10.9, false], [11.6, false]])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(readyToPack(checks)).toBe(true)
  })
  it('a club read that fails is reported even when a scan was answered meanwhile; scanning stays open then', () => {
    expect(failedRead(true)).toEqual({ readFailed: true, stopScanning: false })
    expect(failedRead(false)).toEqual({ readFailed: true, stopScanning: true })
    const html = renderToString(createElement(HoldPanel, { hold: { state: 'clear', why: [] }, readFailed: failedRead(true).readFailed })).replace(/<!-- -->/g, '')
    expect(html).toContain('Could not check the hold state.')
  })
  it('landClub takes membership, the anchor and who left from the refresh, and the newer part of each member', () => {
    const current = club(counted(1, 5), counted(2, 1), counted(3, 0))
    const landed = landClub(current, { ...current, anchorId: gid(2), members: [counted(1, 4), counted(2, 1), counted(3, 0)], left: [gid(3)] })
    expect(inBox(landed.members[0])).toBe(5)
    expect(landed.left).toEqual([gid(3)])
    expect(landed.anchorId).toBe(gid(2))
  })
})
