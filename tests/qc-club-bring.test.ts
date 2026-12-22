import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ list: vi.fn(), view: vi.fn(), slips: [] as Record<string, unknown>[], brought: [] as Record<string, unknown>[], inserted: [] as Record<string, unknown>[] }))
vi.mock('server-only', () => ({}))
vi.mock('next/link', () => ({ default: (props: { href: string; children: unknown }) => createElement('a', { href: props.href }, props.children as string) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'qc-test.myshopify.com' } } }))
vi.mock('@/lib/shopify/club-orders', () => ({ listClubOrders: mocks.list }))
vi.mock('@/lib/qc/server', () => ({ loadQcView: mocks.view, resolveQcCode: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorIdForAction: async () => ({ id: 'op' }), requireOperatorForAction: async () => ({ id: 'op', email: 'desk@example.com' }), actorFor: (o: { email: string }) => o.email, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/env', () => ({ serverEnv: { authBaseUrl: 'https://loupe.example', autoFulfil: 'off', ownerCancel: false } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const rows = table === 'slip_prints' ? mocks.slips : mocks.brought
  const chain: Record<string, unknown> = { then: (done: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done), insert: async (row: Record<string, unknown>) => { mocks.inserted.push(row); return { error: null } } }
  for (const method of ['select', 'eq', 'in', 'gte', 'order']) chain[method] = () => chain
  return chain
} }) }))
import { clearClubCache, loadClubView } from '@/lib/qc/club'
import { goesAlong, toBring, type ParcelSlip } from '@/lib/qc/club-bring'
import { POST } from '@/app/api/qc/club/[orderId]/route'
import { ClubQcScreen } from '@/components/qc/ClubQcScreen'
import type { ClubView, QcView } from '@/lib/qc/types'
import type { SlipOrder } from '@/lib/slips/types'

/**
 * D228. Qimati10182, invented numbers: 7182 was held, its pieces checked and boxed on 14 Dec; 7366 likewise on 17 Dec; 7601
 * came on 21 Dec and its slip says "Also in this parcel: 7182 (bring it from hold), 7366 (bring it from hold)". The packing
 * screen said "On hold. Do not pack." and passed the club on the old scans, so 7182's box stayed on the shelf and was
 * fulfilled with the parcel's number.
 */
const gid = (n: number) => `gid://shopify/Order/${n}`
const NUMBER = 'X9000000001'
const slip = (n: number, strip: Record<string, unknown> = {}) => ({ order_id: gid(n), order_number: n, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ...strip } }) as unknown as ParcelSlip
const carrier = (n: number, number = NUMBER) => slip(n, { tracking: { number, addressKey: 'a' } })
const rides = (n: number, on: number, number = NUMBER, over = {}) => slip(n, { ridesOn: { order: on, number, courier: 'DTDC' }, ...over })
const order = (n: number, held = false): SlipOrder => ({ id: gid(n), name: `Qimati${n}`, createdAt: '', note: null, tags: held ? ['hold'] : [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 0, customer: null,
  shippingAddress: { name: 'Buyer', phone: null, address1: 'Street 1', address2: null, city: null, provinceCode: null, zip: '000001', country: null }, billingAddress: null, fulfillmentOrders: [], lines: [] })
const line = { id: 'gid://shopify/LineItem/1', variantId: 'v1', title: 'Ring', variantTitle: null, sku: 'RS1', barcode: 'RS1', required: 9 }
/** One member's checklist: opened at `opened`, every piece scanned at `scanned` (null: not scanned yet). */
const view = (n: number, opened: string, scanned: string | null, held = false, status: 'checking' | 'passed' = 'checking'): QcView => {
  const o = { id: gid(n), name: `Qimati${n}`, updatedAt: opened, cancelledAt: null, fulfillmentStatus: 'UNFULFILLED', blockedReason: null, lines: [line], hold: held ? { state: 'held' as const, why: ['hold tag'] } : { state: 'clear' as const, why: [] } }
  return { order: o, shortages: [], operatorId: 'op',
    session: { id: `s-${n}`, order_id: o.id, fingerprint: 'f', snapshot: o, counts: scanned ? { [line.id]: 9 } : {}, status, generation: 1, version: 9, checked_at: opened, created_at: opened, completed_at: status === 'passed' ? scanned : null, completed_by: null },
    events: scanned ? [{ id: `e-${n}`, action: 'scan', outcome: 'accepted', message: '', code: 'RS1', line_id: line.id, variant_id: 'v1', actor_id: 'op', actor_name: 'Desk', created_at: scanned, generation: 1, undo_of: null }] : [] }
}
const D14 = '2026-12-14T09:56:00Z', D17 = '2026-12-17T06:00:00Z', D21 = '2026-12-21T07:59:00Z', D21_SCAN = '2026-12-21T08:01:00Z'
const none = new Set<string>()

describe('which held orders leave in the parcel: the newest order decides, as at the hand-over scan', () => {
  it('older held orders riding on the new order\'s number go', () => {
    expect([...goesAlong([rides(7182, 7601), rides(7366, 7601), carrier(7601)], new Set([gid(7182), gid(7366)]))]).toEqual([gid(7182), gid(7366)])
  })
  it('a held carrier goes when a newer order rides on it; nothing goes when the newest is held', () => {
    expect([...goesAlong([carrier(7300), rides(7301, 7300)], new Set([gid(7300)]))]).toEqual([gid(7300)])
    expect(goesAlong([carrier(7300), rides(7301, 7300)], new Set([gid(7301)])).size).toBe(0)
    expect(goesAlong([rides(7182, 7601), carrier(7601)], new Set([gid(7182), gid(7601)])).size).toBe(0)
  })
  it('never one a slip took out, one on a dead number, or one in a parcel numbered by hand', () => {
    const held = new Set([gid(7182)])
    expect(goesAlong([rides(7182, 7601, NUMBER, { takenOut: { order: 7601, number: NUMBER } }), carrier(7601)], held).size).toBe(0)
    expect(goesAlong([rides(7182, 7601, 'X9000000000'), carrier(7601)], held).size).toBe(0)
    expect(goesAlong([slip(7182, { carrier: 'Tirupati' }), slip(7601, { carrier: 'Tirupati' })], held).size).toBe(0)
  })
})

describe('which boxes must be brought: packed before this check began', () => {
  const goes = new Set([gid(7182), gid(7366)])
  it('10182: scanned a week before the new order was opened, so its slip must be scanned; 10366, scanned now, not', () => {
    expect(toBring([view(7182, D14, D14, true), view(7366, D17, D21_SCAN, true), view(7601, D21, D21_SCAN)], goes, new Map())).toEqual([gid(7182)])
  })
  it('its slip scanned after the check began settles it; a scan from an earlier day does not', () => {
    const club = [view(7182, D14, D14, true), view(7601, D21, D21_SCAN)]
    expect(toBring(club, goes, new Map([['s-7182', '2026-12-21T08:02:00Z']]))).toEqual([])
    expect(toBring(club, goes, new Map([['s-7182', D17]]))).toEqual([gid(7182)])
  })
  it('an order not on hold, packed yesterday or an hour ago, must be brought too', () => {
    expect(toBring([view(7300, D17, D17), view(7301, D21, null)], none, new Map())).toEqual([gid(7300)])
    expect(toBring([view(7300, D21, D21, false, 'passed'), view(7301, D21_SCAN, null)], none, new Map())).toEqual([gid(7300)])
  })
  it('both lists opened days ago: the box scanned on an earlier day than the last scan is still brought', () => {
    expect(toBring([view(7300, D14, D14), view(7301, D14, D21_SCAN)], none, new Map())).toEqual([gid(7300)])
  })
  it('nothing for a club checked in one go, also when opened again days later, nor for one held and staying out, nor for one never scanned', () => {
    expect(toBring([view(7300, D14, '2026-12-14T09:57:00Z', false, 'passed'), view(7301, D14, '2026-12-14T09:58:00Z', false, 'passed')], none, new Map())).toEqual([])
    expect(toBring([view(7182, D14, D14, true), view(7601, D21, D21_SCAN)], none, new Map())).toEqual([])
    expect(toBring([view(7182, D14, null, true), view(7601, D21, D21_SCAN)], goes, new Map())).toEqual([])
  })
})

describe('the club read and the slip scan', () => {
  beforeEach(() => {
    clearClubCache(); mocks.brought = []; mocks.inserted = []
    mocks.list.mockResolvedValue([order(7182, true), order(7366, true), order(7601)])
    mocks.slips = [rides(7182, 7601), rides(7366, 7601), carrier(7601)] as unknown as Record<string, unknown>[]
    mocks.view.mockImplementation(async (id: string) => ({ [gid(7182)]: view(7182, D14, D14, true), [gid(7366)]: view(7366, D17, D21_SCAN, true), [gid(7601)]: view(7601, D21, D21_SCAN) })[id])
  })
  const post = (body: unknown, origin = 'https://loupe.example') => POST(new Request('http://localhost:3000/api/qc/club/7601', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ orderId: '7601' }) })
  it('says which held orders go and which box is missing', async () => {
    expect(await loadClubView('7601', { id: 'op' })).toMatchObject({ goes: [gid(7182), gid(7366)], bring: [gid(7182)] })
  })
  it('the slip scan is saved on the checklist, and the next read is clear', async () => {
    expect((await post({ action: 'brought', orderId: gid(7182) })).status).toBe(200)
    expect(mocks.inserted).toEqual([{ entity_type: 'qc_session', entity_id: 's-7182', event: 'qc.box_brought', actor: 'desk@example.com', detail: { order: 'Qimati7182', club: [7182, 7366, 7601] } }])
    mocks.brought = [{ entity_id: 's-7182', created_at: '2026-12-21T08:02:00Z' }]
    expect((await loadClubView('7601', { id: 'op' }))?.bring).toEqual([])
  })
  it('refuses another customer\'s order and another site', async () => {
    expect((await post({ action: 'brought', orderId: gid(5555) })).status).toBe(400)
    expect((await post({ action: 'brought', orderId: gid(7182) }, 'https://other.example')).status).toBe(403)
    expect(mocks.inserted).toEqual([])
  })
})

describe('the screen says what the slip says', () => {
  const render = (club: Partial<ClubView>) => renderToString(createElement(ClubQcScreen, { initialClub: { anchorId: gid(7601), customer: 'Buyer', operatorId: 'op', members: [], ...club } })).replace(/<!-- -->/g, '')
  const members = [view(7182, D14, D14, true), view(7601, D21, D21_SCAN)]
  it('a held order that goes: pack it in this parcel, never "Do not pack"; its box is asked for by number and pieces, and Confirm waits', () => {
    const html = render({ members, goes: [gid(7182)], bring: [gid(7182)] })
    expect(html).toContain('Bring this box first')
    expect(html).toContain('Qimati7182 · 9 pieces · hold shelf')
    expect(html).toContain('It goes in this parcel.')
    expect(html).not.toContain('On hold. Do not pack.')
    expect(html).not.toContain('HOLD box')
  })
  it('a held order that stays out reads as before', () => {
    const html = render({ members, goes: [], bring: [] })
    expect(html).toContain('On hold. Do not pack.')
    expect(html).not.toContain('Bring this box first')
  })
  it('every order passed: no green while a box is missing', () => {
    const passed = [view(7182, D14, D14, true, 'passed'), view(7601, D21, D21_SCAN, false, 'passed')]
    expect(render({ members: passed, goes: [gid(7182)], bring: [gid(7182)] })).not.toContain('QC passed · all')
    const html = render({ members: passed, goes: [gid(7182)], bring: [] })
    expect(html).toContain('QC passed · all 2 orders')
    expect(html).toContain('Pack them in one parcel.')
    expect(html).not.toContain('Keep Qimati7182')
  })
})
