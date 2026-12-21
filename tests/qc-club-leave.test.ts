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
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({from: () => ({select: () => ({eq: () => ({in: () => ({data: [], error: null})})})})}) }))
vi.mock('next/link', () => ({ default: (props: { href: string; children: unknown }) => createElement('a', { href: props.href }, props.children as string) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { clearClubCache, loadClubView } from '@/lib/qc/club'
import { readQcOrder } from '@/lib/shopify/qc-orders'
import { afterConfirm, afterRead, answerMember, CLUB_PASSED, ClubQcScreen, clubLane, inBox, LANE_FULL, mergeClub, passStillHolds, readClub, readyToPack, type ClubGet, type PackChecks } from '@/components/qc/ClubQcScreen'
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
  it('the lead\'s fix: after an order leaves a passed club, the read says the pass no longer holds, so "QC passed" is dropped', async () => {
    shop = page(node(1), node(2), node(3))
    const opened = (await loadClubView(gid(1), operator))! // all three passed: Confirm said "QC passed for the whole club."
    expect(CLUB_PASSED).toBe('QC passed for the whole club.')
    at(31); shop = page(node(1), node(2), node(3, { cancelledAt: '2026-12-07T10:00:20Z' }))
    const after = await readClub(opened, get({ 3: await alone(3, { cancelledAt: '2026-12-07T10:00:20Z' }) }))
    expect(passStillHolds(opened, after)).toBe(false)
    expect(passStillHolds(opened, opened)).toBe(true) // the same club read again: the line stays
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

describe('D201: the club lane, scans wait for a club refresh (controlled clock)', () => {
  afterEach(() => { vi.useRealTimers() })
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  /** A lane with doors that log when each piece of work starts and ends, and fail if two ever overlap. */
  function harness(scanMs: number, refreshMs: number, refreshFails = () => false) {
    const start = Date.now(), now = () => Date.now() - start
    const log = { sent: [] as string[], refreshes: [] as [number, number][], readFailed: false, overlaps: 0, active: 0 }
    const enter = () => { if (++log.active > 1) log.overlaps++ }
    const lane = clubLane({
      scan: async code => { enter(); await sleep(scanMs); log.sent.push(code); log.active--; return true },
      refresh: async () => {
        enter(); const began = now(); await sleep(refreshMs); log.active--
        if (refreshFails()) { log.readFailed = true; throw new Error('Shopify did not answer') }
        log.readFailed = false; log.refreshes.push([began, now()])
      },
      changed: () => {},
    })
    return { lane, log, now }
  }

  it("review-k's cadence: a scan every 2 s (1.5 s each) and a 1-second club read every 30 s: every refresh lands, every code is sent once, in order", async () => {
    vi.useFakeTimers()
    const { lane, log } = harness(1_500, 1_000)
    const codes: string[] = []
    setInterval(() => lane.refresh(), 30_000)
    for (let t = 1_000, n = 0; t < 120_000; t += 2_000, n++) setTimeout(() => { const code = `RS${n}`; codes.push(code); expect(lane.code(code)).toBeNull() }, t)
    await vi.advanceTimersByTimeAsync(130_000)
    expect(log.refreshes).toHaveLength(4) // 30, 60, 90, 120 s: none thrown away
    for (const [index, [began]] of log.refreshes.entries()) expect(began - (index + 1) * 30_000).toBeLessThanOrEqual(1_500) // at most one scan late
    expect(log.sent).toEqual(codes) // never dropped, never twice, in order
    expect(log.overlaps).toBe(0)
  })
  it('a code that arrives while the refresh fails still runs after it, and the screen says the hold state could not be checked', async () => {
    vi.useFakeTimers()
    const { lane, log } = harness(500, 1_000, () => true)
    lane.refresh()
    setTimeout(() => lane.code('RS1'), 300) // scanned during the failing read
    await vi.advanceTimersByTimeAsync(2_000)
    expect(log.sent).toEqual(['RS1'])
    expect(log.readFailed).toBe(true)
    const html = renderToString(createElement(HoldPanel, { hold: { state: 'clear', why: [] }, readFailed: log.readFailed })).replace(/<!-- -->/g, '')
    expect(html).toContain('Could not check the hold state.')
  })
  it('a scan without an answer holds the waiting codes until its retry is answered; a refresh still runs meanwhile', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    let answer = false, refreshes = 0
    const lane = clubLane({ scan: async code => { await sleep(100); sent.push(code); return answer }, refresh: async () => { refreshes++ }, changed: () => {} })
    lane.code('RS1'); lane.code('RS2')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['RS1']) // RS1 got no answer: RS2 waits
    lane.refresh(); await vi.advanceTimersByTimeAsync(10)
    expect(refreshes).toBe(1)
    answer = true
    expect(lane.action(async () => true)).toBe(true) // the retry is answered
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['RS1', 'RS2'])
  })
  it('a button or Confirm waits for nothing and is refused while the lane is busy; the refresh asked at the end of Confirm runs next', async () => {
    vi.useFakeTimers()
    const order: string[] = []
    const lane = clubLane({ scan: async code => { order.push(code); return true }, refresh: async () => { order.push('refresh') }, changed: () => {} })
    expect(lane.action(async () => { order.push('confirm'); await sleep(500); lane.refresh(); return true })).toBe(true)
    expect(lane.action(async () => true)).toBe(false)
    lane.code('RS1')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toEqual(['confirm', 'refresh', 'RS1'])
  })
})

describe('D201, the lead\'s final rule: an answer may only make a hold worse; only a club read makes it better', () => {
  afterEach(() => { vi.useRealTimers() })
  const counted = (n: number, pieces: number, hold: 'clear' | 'held' | 'cancelled' = 'clear'): QcView => {
    const v = view({ ...clear(n), hold: { state: hold, why: hold === 'clear' ? [] : [hold === 'held' ? 'hold tag' : 'cancelled'] } })
    return { ...v, session: { ...v.session, status: 'checking', version: pieces, counts: { [line.id]: pieces } } }
  }
  const club = (...members: QcView[]): ClubView => ({ anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members })
  const member = (c: ClubView, n: number) => c.members.find(m => m.order.id === gid(n))!
  const answer = (c: ClubView, v: QcView): ClubView => ({ ...c, members: c.members.map(m => m.order.id === v.order.id ? answerMember(m, v) : m) }) // the screen's merge

  it('3a: a scan answered from a snapshot taken before the cancel never clears the member the club read saw cancelled', async () => {
    vi.useFakeTimers()
    let screen = club(counted(1, 0), counted(2, 4))
    // Probe2 is cancelled at 3 s. The 30-second club read (fresh) lands at 32 s; a scan that started after it is answered
    // at 33 s from an older snapshot (the D133 reuse, or a slow background read that overwrote the cache).
    setTimeout(() => { screen = club(counted(1, 0), counted(2, 4, 'cancelled')) }, 32_000)
    setTimeout(() => { screen = answer(screen, counted(2, 5, 'clear')) }, 33_000)
    await vi.advanceTimersByTimeAsync(34_000)
    expect(member(screen, 2).order.hold?.state).toBe('cancelled')
    expect(inBox(member(screen, 2))).toBe(5) // the count is the answer's: the piece is in the box, and the panel says take it out
  })
  it('3b: a scan answer that saw the cancel makes the member worse at once', () => {
    expect(answer(club(counted(2, 4)), counted(2, 4, 'cancelled')).members[0].order.hold?.state).toBe('cancelled')
    expect(answer(club(counted(2, 4, 'held')), counted(2, 4, 'cancelled')).members[0].order.hold?.state).toBe('cancelled')
    const unread = { ...counted(2, 1), order: { ...counted(2, 1).order, hold: undefined } } // not checked is worse than clear
    expect(answer(club(counted(2, 1)), unread).members[0].order.hold).toBeUndefined()
    expect(answer(club(unread), counted(2, 1)).members[0].order.hold).toBeUndefined()
  })
  it('a hold lifted by staff stays shown until the next club read, then turns clear', () => {
    let screen = club(counted(1, 2, 'held'))
    screen = answer(screen, counted(1, 3, 'clear')) // a scan answer already sees it lifted
    expect(member(screen, 1).order.hold?.state).toBe('held')
    expect(inBox(member(screen, 1))).toBe(3)
    screen = club(counted(1, 3, 'clear')) // the club read
    expect(member(screen, 1).order.hold?.state).toBe('clear')
  })
  it('4: after Confirm, no green until the club read Confirm asked for has landed; two Confirms close together as well', async () => {
    vi.useFakeTimers(); const start = Date.now(), now = () => Date.now() - start
    let checks: PackChecks = { confirms: 0, readAfter: 0 }, confirmsNow = 0
    const seen: [number, boolean][] = []
    const lane = clubLane({ scan: async () => true, refresh: async () => { const startedAt = confirmsNow; await new Promise(resolve => setTimeout(resolve, 1_000)); checks = afterRead(checks, startedAt) }, changed: () => {} })
    const confirm = () => lane.action(async () => { await new Promise(resolve => setTimeout(resolve, 500)); confirmsNow++; checks = afterConfirm(checks); lane.refresh(); return true })
    for (const s of [0.4, 0.6, 1.4, 1.6, 1.7, 2.2, 3.4, 3.6]) setTimeout(() => seen.push([s, readyToPack(checks)]), s * 1000)
    confirm() // answers at 0.5 s; its club read runs 0.5 to 1.5 s
    setTimeout(() => { expect(confirm()).toBe(false) }, 1_000) // refused while the read runs: the button is disabled then
    setTimeout(confirm, 1_600) // the second Confirm answers at 2.1 s; its read lands at 3.1 s
    await vi.advanceTimersByTimeAsync(4_000)
    expect(seen).toEqual([[0.4, true], [0.6, false], [1.4, false], [1.6, true], [1.7, true], [2.2, false], [3.4, true], [3.6, true]])
    expect(now()).toBe(4_000)
  })
  it('the 21st waiting code is refused in words, so the screen can say it and empty the field', async () => {
    vi.useFakeTimers()
    const lane = clubLane({ scan: () => new Promise<boolean>(resolve => setTimeout(() => resolve(true), 1_000)), refresh: async () => {}, changed: () => {} })
    expect(lane.code('RS0')).toBeNull() // in flight
    for (let n = 1; n <= 20; n++) expect(lane.code(`RS${n}`)).toBeNull() // 20 waiting
    expect(lane.code('RS21')).toBe(LANE_FULL)
    expect(LANE_FULL).toBe('20 codes are waiting. Wait for them, then scan this piece again.')
  })
})

describe('D201, the lead\'s fix: the "QC passed" line holds only while the club read still says so', () => {
  const passed = (n: number, hold: 'clear' | 'held' | 'cancelled' = 'clear'): QcView => view({ ...clear(n), hold: { state: hold, why: hold === 'clear' ? [] : [hold === 'held' ? 'hold tag' : 'cancelled'] } })
  const club = (members: QcView[], left?: string[]): ClubView => ({ anchorId: gid(1), customer: 'Probe Buyer', operatorId: 'op', members, left })
  it('unchanged, or a hold lifted: it holds', () => {
    expect(passStillHolds(club([passed(1), passed(2)]), club([passed(1), passed(2)]))).toBe(true)
    expect(passStillHolds(club([passed(1, 'held'), passed(2)]), club([passed(1), passed(2)]))).toBe(true)
  })
  it('an order left, or one still in the club was cancelled or put on hold, or is no longer passed: it does not', () => {
    const before = club([passed(1), passed(2), passed(3)])
    expect(passStillHolds(before, club([passed(1), passed(2), passed(3, 'cancelled')], [gid(3)]))).toBe(false)
    expect(passStillHolds(before, club([passed(1), passed(2), passed(3, 'cancelled')]))).toBe(false)
    expect(passStillHolds(before, club([passed(1), passed(2, 'held'), passed(3)]))).toBe(false)
    const changed = { ...passed(2), session: { ...passed(2).session, status: 'stale' as const } }
    expect(passStillHolds(before, club([passed(1), changed, passed(3)]))).toBe(false)
  })
})
