import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ operator: vi.fn(), hand: vi.fn(), hold: vi.fn(), day: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: m.operator, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/flow/dispatch-views', () => ({ handView: m.hand, holdView: m.hold, dayView: m.day }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ dispatchShopifyError: (cause: unknown) => (cause instanceof Error ? cause.message : 'x') }))
import { GET } from '@/app/api/dispatch/view/route'
import { forRole, pickedOf, type RedRow } from '@/lib/flow/summary'

const get = (query: string) => GET(new Request(`https://ship.qimati-eng.site/api/dispatch/view?${query}`))
beforeEach(() => { vi.clearAllMocks(); m.operator.mockResolvedValue({ id: 'u1', email: 'desk@example.test', role: 'operator' }) })

describe('GET /api/dispatch/view (D196, lead ruling 2)', () => {
  it('answers one tab per request, never cached', async () => {
    m.hand.mockResolvedValue({ rows: [], used: {} })
    const response = await get('part=hand')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ owner: false, rows: [], used: {} })
    expect(m.hold).not.toHaveBeenCalled()
  })
  it('decides the owner on the server from the role: only an admin gets the buttons', async () => {
    m.day.mockResolvedValue({ summary: {}, red: [] })
    await get('part=day&day=2026-12-07&owner=1')
    expect(m.day).toHaveBeenCalledWith('2026-12-07', false)
    m.operator.mockResolvedValue({ id: 'u2', email: 'owner@example.test', role: 'admin' })
    expect(await (await get('part=day')).json()).toMatchObject({ owner: true })
    expect(m.day.mock.calls[1][1]).toBe(true)
  })
  it('refuses without a sign-in, and an unknown part', async () => {
    m.operator.mockRejectedValue(new Error('no session'))
    expect((await get('part=hand')).status).toBe(401)
    expect(m.hand).not.toHaveBeenCalled()
    m.operator.mockResolvedValue({ id: 'u1', email: 'desk@example.test', role: 'operator' })
    expect((await get('part=orders')).status).toBe(400)
  })
  it('says a failed read in words, with no data', async () => {
    m.hold.mockRejectedValue(new Error('Dispatch could not be read. Reload and try again.'))
    const response = await get('part=hold')
    expect([response.status, await response.json()]).toEqual([500, { error: 'Dispatch could not be read. Reload and try again.' }])
  })
})

describe('the morning check\'s counts (package J, lead ruling 7)', () => {
  it('reads one courier\'s picked and waiting orders, and nothing from a row that does not hold them', () => {
    const row = { at: '2026-12-08T03:30:00Z', couriers: { DTDC: { picked: 12, waiting: 2 } } }
    expect(pickedOf(row, 'DTDC')).toEqual({ picked: 12, waiting: 2, at: '2026-12-08T03:30:00Z' })
    expect(pickedOf(row, 'Delhivery')).toBeNull()
    expect(pickedOf(null, 'DTDC')).toBeNull()
    expect(pickedOf({ at: 'x', couriers: { DTDC: { picked: '12', waiting: 2 } } }, 'DTDC')).toBeNull()
  })
})

describe('the Day tab\'s red items by role (lead ruling 2)', () => {
  it('gives the owner Resolved / Not resolved only, and staff no button at all', () => {
    const rows: RedRow[] = [{ kind: 'still_in_office', orderName: 'Qimati9801', since: '2026-12-08T04:00:00Z', reason: 'r', alertId: 'a1', actions: ['resolve'] }, { kind: 'booking', orderName: 'Qimati9802', since: '2026-12-08T04:00:00Z', reason: 'r', actions: ['retry'] }]
    expect(forRole(rows, true).map(row => row.actions)).toEqual([['resolve'], []])
    expect(forRole(rows, false).map(row => row.actions)).toEqual([[], []])
  })
})
