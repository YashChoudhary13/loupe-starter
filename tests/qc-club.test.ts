import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ list: vi.fn(), view: vi.fn(), resolve: vi.fn(), sessions: vi.fn(), prior: vi.fn(), authorize: vi.fn(), filters: [] as unknown[][], env: { authBaseUrl: 'https://loupe.example', autoFulfil: 'off', ownerCancel: false }, slips: [] as Record<string, unknown>[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'qc-test.myshopify.com' } } }))
vi.mock('@/lib/shopify/club-orders', () => ({ listClubOrders: mocks.list }))
vi.mock('@/lib/qc/server', () => ({ loadQcView: mocks.view, resolveQcCode: mocks.resolve }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorIdForAction: mocks.authorize, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/env', () => ({ serverEnv: mocks.env }))
// qc_sessions answers `.in()`, qc_events answers `.limit()`.
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const chain: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'is']) chain[method] = (...args: unknown[]) => { mocks.filters.push([table, method, ...args]); return chain }
  chain.in = (...args: unknown[]) => { mocks.filters.push([table, 'in', ...args]); return table === 'qc_sessions' ? mocks.sessions() : table === 'slip_prints' ? Promise.resolve({ data: mocks.slips, error: null }) : chain }
  chain.not = (...args: unknown[]) => {
    mocks.filters.push([table, 'not', ...args])
    return Promise.resolve({ data: mocks.slips.filter(row => (row.strip as { ownerCancel?: unknown }).ownerCancel), error: null })
  }
  chain.limit = () => mocks.prior()
  return chain
} }) }))
import { clearClubCache, clubScan, clubsOf, loadClubView, loadClubs, pickScanTarget, type ClubSession } from '@/lib/qc/club'
import { GET, POST } from '@/app/api/qc/club/[orderId]/route'
import type { SlipOrder } from '@/lib/slips/types'

const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, phone: string, over: Partial<SlipOrder> = {}): SlipOrder => ({ id: gid(n), name: `Qimati${n}`, createdAt: '', note: null, tags: [], email: null, phone, financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 0,
  customer: null, shippingAddress: { name: `Buyer ${phone.slice(-2)}`, phone: null, address1: null, address2: null, city: null, provinceCode: null, zip: null, country: null }, billingAddress: null, fulfillmentOrders: [], lines: [], ...over })
const line = (id: string, variantId: string, required: number) => ({ id, variantId, title: id, variantTitle: null, sku: id, barcode: id, required })
const session = (n: number, status: string, lines: ReturnType<typeof line>[], counts: Record<string, number> = {}): ClubSession => ({ id: `s${n}`, order_id: gid(n), status, generation: n, counts, snapshot: { lines } })
const operator = { id: 'op' }
const scan = { action: 'scan' as const, requestId: 'f9c6a240-bef7-4db4-9e09-0a8bc0f6fbe5', code: 'RS1', expectedGeneration: 1 }

beforeEach(() => {
  vi.resetAllMocks(); clearClubCache(); mocks.env.autoFulfil = 'off'; mocks.env.ownerCancel = false; mocks.slips = []; mocks.filters.length = 0
  mocks.authorize.mockResolvedValue(operator)
  mocks.list.mockResolvedValue([order(7949, '9000000001'), order(7831, '9000000001'), order(7900, '9000000002')])
  mocks.view.mockImplementation(async (id: string) => ({ order: { id }, session: {}, events: [], shortages: [] }))
  mocks.resolve.mockResolvedValue({ variantId: 'v1', rejection: null })
  mocks.prior.mockResolvedValue({ data: [], error: null })
})

describe('club grouping', () => {
  it('clubs the same customer by the packing-list rules, oldest order first, and leaves a single order alone', () => {
    const clubs = clubsOf([order(7949, '9000000001'), order(7831, '9000000001'), order(7900, '9000000002')])
    expect(clubs.get(gid(7949))).toEqual({ ids: [gid(7831), gid(7949)], numbers: [7831, 7949], customer: 'Buyer 01' })
    expect(clubs.get(gid(7831))).toEqual(clubs.get(gid(7949)))
    expect(clubs.has(gid(7900))).toBe(false)
  })
  it('never clubs an unpaid order, exactly as Print slips', () => {
    expect(clubsOf([order(1001, '9000000001'), order(1002, '9000000001', { financialStatus: 'PENDING' })]).size).toBe(0)
  })
  it('reads fresh for the list, and reuses that read for scans and for an order opened straight after (D171)', async () => {
    const at = Date.now()
    await loadClubs(0, at); await loadClubs(5 * 60_000, at + 60_000); await loadClubs(30_000, at + 29_000)
    expect(mocks.list).toHaveBeenCalledTimes(1)
    await loadClubs(30_000, at + 31_000) // an order opened later than 30 s after the list asks Shopify again
    expect(mocks.list).toHaveBeenCalledTimes(2)
    await loadClubs(0, at + 31_000)
    expect(mocks.list).toHaveBeenCalledTimes(3)
  })
  it('opens every member, and answers null for an order that is not clubbed', async () => {
    const club = await loadClubView('7949', operator)
    expect(club?.members.map(member => member.order.id)).toEqual([gid(7831), gid(7949)])
    expect(club?.customer).toBe('Buyer 01')
    expect(await loadClubView('7900', operator)).toBeNull()
  })
})

describe('which order a scan counts in', () => {
  const rs = line('L1', 'v1', 2)
  it('fills the oldest unfinished order that still needs the piece, then the next', () => {
    const older = session(1, 'checking', [rs], { L1: 1 }), newer = session(2, 'checking', [line('L2', 'v1', 1)])
    expect(pickScanTarget([older, newer], 'v1')).toBe(older)
    expect(pickScanTarget([{ ...older, counts: { L1: 2 } }, newer], 'v1')).toBe(newer)
  })
  it('never scans into an order that already passed while another is unfinished', () => {
    const passed = session(1, 'passed', [rs], { L1: 2 }), fresh = session(2, 'checking', [line('L2', 'v1', 1)])
    expect(pickScanTarget([passed, fresh], 'v1')).toBe(fresh)
    // Not needed anywhere: recorded as an extra on the unfinished order, not on the passed one.
    expect(pickScanTarget([passed, session(2, 'checking', [line('L2', 'v2', 1)])], 'v1')?.order_id).toBe(gid(2))
  })
  it('skips an order that changed in Shopify, and records an unknown code on the unfinished order', () => {
    const stale = session(1, 'stale', [rs]), fresh = session(2, 'checking', [line('L2', 'v1', 1)])
    expect(pickScanTarget([stale, fresh], 'v1')).toBe(fresh)
    expect(pickScanTarget([stale, fresh], null)).toBe(fresh)
  })
  it('D201, pieces short: an order not on hold fills before an older held order that needs the same piece', () => {
    const held = session(1, 'checking', [line('L1', 'v1', 2)]), clear = session(2, 'checking', [line('L2', 'v1', 1)])
    const on = new Set([held.order_id])
    expect(pickScanTarget([held, clear], 'v1', on)).toBe(clear)
    expect(pickScanTarget([held, { ...clear, counts: { L2: 1 } }], 'v1', on)).toBe(held) // the clear order is full: the held one is still checked
    expect(pickScanTarget([held, clear], 'v1')).toBe(held) // nothing held: oldest first, as before
  })
  it('D201: a piece only the held order needs counts there', () => {
    const held = session(1, 'checking', [line('L1', 'v1', 1)]), clear = session(2, 'checking', [line('L2', 'v2', 1)])
    expect(pickScanTarget([clear, held], 'v1', new Set([held.order_id]))).toBe(held)
  })
  it('D201, R5.2: a cancelled order never takes a piece; one only it needs goes where a piece no order needs goes', () => {
    const clear = session(2, 'checking', [line('L2', 'v2', 1)])
    for (const snapshot of [{ cancelledAt: '2026-12-07T09:00:00Z' }, { hold: { state: 'cancelled' as const, why: ['refunded'] } }]) {
      const cancelled = { ...session(1, 'checking', [line('L1', 'v1', 1)]), snapshot: { lines: [line('L1', 'v1', 1)], ...snapshot } }
      expect(pickScanTarget([cancelled, clear], 'v1')).toBe(pickScanTarget([cancelled, clear], 'v-on-no-order'))
      expect(pickScanTarget([cancelled, clear], 'v1')).toBe(clear) // its checklist records "not on this order", as for any stray piece
      expect(pickScanTarget([cancelled], 'v1')).toBeUndefined() // nothing else to count in: the scan is refused
    }
  })
  it('when every order has passed, an extra goes to the one that carries the variant', () => {
    const a = session(1, 'passed', [line('L1', 'v9', 1)]), b = session(2, 'passed', [line('L2', 'v1', 1)])
    expect(pickScanTarget([a, b], 'v1')).toBe(b)
    expect(pickScanTarget([a, b], 'nope')).toBe(a)
  })
})

describe('club scan', () => {
  const rows = () => ({ data: [session(7949, 'checking', [line('L2', 'v1', 1)]), session(7831, 'checking', [line('L1', 'v1', 1)])], error: null })
  it('counts in the oldest member with that member\'s generation', async () => {
    mocks.sessions.mockResolvedValue(rows())
    await clubScan('7949', operator, scan)
    expect(mocks.view).toHaveBeenCalledWith(gid(7831), operator, { ...scan, expectedGeneration: 7831 })
  })
  it('D201: the held set comes from the club read, so a held older member waits behind the clear newer one', async () => {
    mocks.list.mockResolvedValue([order(7949, '9000000001'), order(7831, '9000000001', { tags: ['hold'] }), order(7900, '9000000002')])
    mocks.sessions.mockResolvedValue(rows())
    await clubScan('7949', operator, scan)
    expect(mocks.view).toHaveBeenCalledWith(gid(7949), operator, { ...scan, expectedGeneration: 7949 })
  })
  it('sends a retried request back to the order it counted in the first time', async () => {
    mocks.sessions.mockResolvedValue(rows())
    mocks.prior.mockResolvedValue({ data: [{ generation: 7949, session: { order_id: gid(7949) } }], error: null })
    await clubScan('7831', operator, scan)
    expect(mocks.view).toHaveBeenCalledWith(gid(7949), operator, { ...scan, expectedGeneration: 7949 })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it('D168 fixed in D201: a retry answers what the first try counted in an order that has since left the club, and counts nothing again', async () => {
    mocks.filters.length = 0
    mocks.sessions.mockResolvedValue(rows())
    mocks.prior.mockResolvedValue({ data: [{ generation: 2, session: { order_id: gid(5555) } }], error: null }) // 5555 is in no club now
    await clubScan('7949', operator, scan)
    expect(mocks.view).toHaveBeenCalledTimes(1)
    expect(mocks.view).toHaveBeenCalledWith(gid(5555), operator, { ...scan, expectedGeneration: 2 }) // the checklist's own generation: the RPC replays it
    expect(mocks.resolve).not.toHaveBeenCalled()
    // The lookup is by request id across the shop, not only the club's checklists.
    expect(mocks.filters).toContainEqual(['qc_events', 'eq', 'request_id', scan.requestId])
    expect(mocks.filters).toContainEqual(['qc_events', 'eq', 'session.shop_domain', 'qc-test.myshopify.com'])
    expect(mocks.filters.some(([table, method]) => table === 'qc_events' && method === 'in')).toBe(false)
  })
  it('a retry still answers when the order the screen opened from is no longer clubbed', async () => {
    mocks.prior.mockResolvedValue({ data: [{ generation: 7949, session: { order_id: gid(7949) } }], error: null })
    await expect(clubScan('7900', operator, scan)).resolves.toBeDefined() // 7900 has no club: a first try would be refused
    expect(mocks.view).toHaveBeenCalledWith(gid(7949), operator, { ...scan, expectedGeneration: 7949 })
  })
  it('creates the checklist of a member nobody opened yet before choosing', async () => {
    mocks.sessions.mockResolvedValueOnce({ data: [session(7949, 'checking', [line('L2', 'v1', 1)])], error: null }).mockResolvedValue(rows())
    await clubScan('7949', operator, scan)
    expect(mocks.view.mock.calls[0]).toEqual([gid(7831), operator])
    expect(mocks.view).toHaveBeenLastCalledWith(gid(7831), operator, expect.objectContaining({ action: 'scan' }))
  })
  it('refuses an order that is no longer clubbed', async () => {
    await expect(clubScan('7900', operator, scan)).rejects.toThrow('no longer clubbed')
  })
})

describe('D201: a hold placed while scanning reaches the routing within about a minute (controlled clock)', () => {
  const start = new Date('2026-12-07T10:00:00Z').getTime()
  let held = false
  const at = (seconds: number) => vi.setSystemTime(start + seconds * 1000)
  const target = () => (mocks.view.mock.calls.at(-1)![0] as string)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); at(0); held = false
    mocks.list.mockImplementation(async () => [order(7949, '9000000001'), order(7831, '9000000001', held ? { tags: ['hold'] } : {}), order(7900, '9000000002')])
    mocks.sessions.mockResolvedValue({ data: [session(7949, 'checking', [line('L2', 'v1', 3)]), session(7831, 'checking', [line('L1', 'v1', 3)])], error: null })
  })
  afterEach(() => { vi.useRealTimers() })
  it('with no refresh landing: scans reuse the club read for at most a minute, then the hold moves them to the clear order', async () => {
    await loadClubView('7949', operator) // the screen opened at 0 s
    at(3); held = true // the older order is put on hold
    for (const seconds of [5, 20, 45, 59]) { at(seconds); await clubScan('7949', operator, scan); expect(target()).toBe(gid(7831)) }
    at(61); await clubScan('7949', operator, scan)
    expect(target()).toBe(gid(7949))
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })
  it("with the screen's refresh at 31 s: the next scan already goes to the clear order", async () => {
    await loadClubView('7949', operator)
    at(3); held = true
    at(20); await clubScan('7949', operator, scan); expect(target()).toBe(gid(7831))
    at(31); await loadClubView('7949', operator) // the 30-second refresh re-reads the club
    at(32); await clubScan('7949', operator, scan); expect(target()).toBe(gid(7949))
  })
})

describe('club route', () => {
  const context = (id: string) => ({ params: Promise.resolve({ orderId: id }) })
  const request = (body: unknown, origin = 'https://loupe.example') => new Request('http://localhost:3000/api/qc/club/7949', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  it('takes a scan without a generation and nothing else', async () => {
    mocks.sessions.mockResolvedValue({ data: [session(7831, 'checking', [line('L1', 'v1', 1)]), session(7949, 'checking', [])], error: null })
    expect((await POST(request({ action: 'scan', requestId: scan.requestId, code: 'RS1' }), context('7949'))).status).toBe(200)
    expect((await POST(request({ action: 'complete', requestId: scan.requestId, expectedVersion: 1 }), context('7949'))).status).toBe(400)
    expect((await POST(request({ action: 'scan', requestId: scan.requestId, code: 'RS1' }, 'https://other.example'), context('7949'))).status).toBe(403)
  })
  it('answers 409 for an order with no club', async () => {
    expect((await GET(new Request('http://localhost:3000/api/qc/club/7900'), context('7900'))).status).toBe(409)
    expect((await GET(new Request('http://localhost:3000/api/qc/club/7949'), context('7949'))).status).toBe(200)
  })
})

describe('D215, the lead\'s ruling: an order printed PACK because its customer\'s other parcel was frozen shows no club pill', () => {
  const same = (n: number) => order(n, '9000000001')
  const apart = (n: number, from: number) => ({ order_id: gid(n), order_number: n, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], apart: [from] } })
  it.each(['shadow', 'on'])('D222: removes a newly stopped order from a cached QC club in %s', async mode => {
    mocks.env.autoFulfil = mode
    mocks.env.ownerCancel = true
    mocks.list.mockResolvedValue([same(7314), same(7316), same(7318)])
    expect((await loadClubs()).size).toBe(3)
    mocks.slips = [{ order_id: gid(7314), order_number: 7314, settled_at: '2026-12-16', strip: { ownerCancel: { note: 'Porter' } } }]
    mocks.filters.length = 0
    const clubs = await loadClubs(60_000)
    expect(mocks.filters).not.toContainEqual(['slip_prints', 'is', 'settled_at', null])
    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(mocks.filters.filter(f => f[1] === 'select')).toEqual([['slip_prints', 'select', 'order_id', { count: 'exact' }]])
    mocks.slips = []
    expect((await loadClubs(60_000)).size).toBe(3)
    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(clubs.has(gid(7314))).toBe(false)
    expect(clubs.get(gid(7316))?.numbers).toEqual([7316, 7318])
  })
  it('pure: an order apart is in no club; the rest of its customer still clubs', () => {
    expect(clubsOf([same(7314), same(7316)], new Set([gid(7316)])).size).toBe(0)
    const clubs = clubsOf([same(7314), same(7315), same(7316)], new Set([gid(7316)]))
    expect([clubs.get(gid(7314))?.numbers, clubs.has(gid(7316))]).toEqual([[7314, 7315], false])
  })
  it('AUTO_FULFIL on: QC follows the printed slips; one an order rides on since is clubbed again; not on: no read, as before', async () => {
    mocks.list.mockResolvedValue([same(7314), same(7316), same(7318)])
    mocks.env.autoFulfil = 'on'; mocks.slips = [apart(7316, 7314)]
    expect([...(await loadClubs()).values()].map(club => club.numbers)).toEqual([[7314, 7318], [7314, 7318]])
    clearClubCache(); mocks.slips = [apart(7316, 7314), { order_id: gid(7318), order_number: 7318, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ridesOn: { order: 7316, number: 'X9000000001', courier: 'DTDC' } } }]
    expect((await loadClubs()).get(gid(7316))?.numbers).toEqual([7314, 7316, 7318])
    clearClubCache(); mocks.env.autoFulfil = 'shadow'; mocks.filters.length = 0
    expect((await loadClubs()).get(gid(7316))?.numbers).toEqual([7314, 7316, 7318])
    expect(mocks.filters.some(filter => filter[0] === 'slip_prints')).toBe(false)
  })
})
