import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeCourier } from '@/lib/couriers/fake'

// D216: the pickup reads of `morning-store.ts` against an in-memory stand-in for the three tables they touch. Invented rows only.
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, ranges: [] as [number, number][], slipIds: [] as string[][] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop.example.test' } } }))
vi.mock('@/lib/shopify/flow-orders', () => ({ readFlowOrders: async () => [] }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async () => 'raised', openAlerts: async () => [], resolveAlert: async () => 'resolved' }))
vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: () => ({
    from: (table: string) => {
      let rows = [...(db.tables[table] ?? [])], range: [number, number] | null = null
      const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return builder }
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => (column === 'shop_domain' ? builder : keep(row => row[column] === value)),
        not: (column: string) => keep(row => row[column] != null),
        gte: (column: string, value: string) => keep(row => String(row[column]) >= value),
        lt: (column: string, value: string) => keep(row => String(row[column]) < value),
        in: (column: string, values: unknown[]) => { if (table === 'slip_prints') db.slipIds.push(values as string[]); return keep(row => values.includes(row[column])) },
        order: (column: string) => { rows.sort((a, b) => String(a[column]).localeCompare(String(b[column]))); return builder },
        range: (from: number, to: number) => { db.ranges.push([from, to]); range = [from, to]; return builder },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve({ data: range ? rows.slice(range[0], range[1] + 1) : rows, error: null }).then(resolve, reject),
      }
      return builder
    },
  }),
}))
import { pickupDeps, pickupToday } from '@/lib/flow/morning-store'

const strip = (number: string, courier: 'DTDC' | 'Delhivery', cancelled: string[] = []) => ({ detail: '', flags: [], how: [], heldWith: [], with: [], tracking: { number, addressKey: 'k', courier, ...(cancelled.length ? { cancelled } : {}) } })
const page = (n: number, number: string, printedAt: string) => ({ order_id: `gid://shopify/Order/${n}`, booked_number: number, printed_at: printedAt })
beforeEach(() => {
  db.ranges.length = 0; db.slipIds.length = 0
  // 1,500 DTDC pages on 15 Dec, then two Delhivery ones past the first 1,000, one Delhivery number cancelled since, one too old.
  const dtdc = Array.from({ length: 1500 }, (_, i) => page(20000 + i, `X90000${String(i).padStart(5, '0')}`, `2026-12-15T05:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:00.000Z`))
  db.tables = {
    slip_pages: [...dtdc, page(10321, '53190000000001', '2026-12-15T10:00:00.000Z'), page(10400, '53190000000002', '2026-12-16T04:00:00.000Z'), page(10401, '53190000000003', '2026-12-16T04:10:00.000Z'), page(9000, '53190000000099', '2026-12-08T04:00:00.000Z')],
    slip_prints: [
      { order_id: 'gid://shopify/Order/10321', order_number: 10321, strip: strip('53190000000001', 'Delhivery') },
      { order_id: 'gid://shopify/Order/10322', order_number: 10322, strip: { ...strip('', 'Delhivery'), ridesOn: { order: 10321, number: '53190000000001', courier: 'Delhivery' } } },
      { order_id: 'gid://shopify/Order/10400', order_number: 10400, strip: strip('53190000000002', 'Delhivery') },
      { order_id: 'gid://shopify/Order/10401', order_number: 10401, strip: strip('', 'Delhivery', ['53190000000003']) },
      { order_id: 'gid://shopify/Order/9000', order_number: 9000, strip: strip('53190000000099', 'Delhivery') },
    ],
    order_flow_state: [],
  }
})

describe('the pickup reads (D216)', () => {
  it('reads the week\'s pages 1,000 at a time, reads slips only for Delhivery numbers, and keeps those still in the office', async () => {
    const delhivery = fakeCourier('Delhivery', { track: { '53190000000002': 'picked_up' } })
    const waiting = await pickupDeps(true, delhivery).waiting!('2026-12-09', '2026-12-16')
    expect(db.ranges).toEqual([[0, 999], [1000, 1999]])
    expect(db.slipIds).toEqual([['gid://shopify/Order/10321', 'gid://shopify/Order/10400', 'gid://shopify/Order/10401']]) // never a DTDC order's slip
    expect(delhivery.calls.track).toEqual([['53190000000001', '53190000000002']]) // the cancelled one is not Loupe's live number any more
    expect(waiting).toEqual([{ order: 10321, number: '53190000000001', day: '2026-12-15' }]) // 10322 rides on it: its page booked nothing
  })
  it('a track read that fails, or names none of the parcels, is TRACK: nothing is counted from it (lead\'s ruling)', async () => {
    const down = { track: async () => { throw new Error('Delhivery answered 503.') } }
    await expect(pickupDeps(true, down).waiting!('2026-12-16', '2026-12-16')).rejects.toMatchObject({ code: 'TRACK', message: 'Delhivery\'s tracking did not answer: Delhivery answered 503.' })
    await expect(pickupDeps(true, { track: async () => new Map() }).waiting!('2026-12-16', '2026-12-16')).rejects.toMatchObject({ code: 'TRACK', message: 'Delhivery\'s tracking answered for none of the parcels.' })
    expect(await pickupDeps(true, down).waiting!('2026-12-01', '2026-12-01')).toEqual([]) // nothing booked those days: Delhivery is not asked
  })
  it('with the switch off the 12:00 check and the Print slips bar count today\'s Delhivery parcels as before', async () => {
    expect(pickupDeps(true).waiting).toBeUndefined()
    expect(await pickupDeps(true).booked('2026-12-16')).toEqual([{ order: 10400, number: '53190000000002', day: '2026-12-16' }])
    expect(await pickupToday(true, new Date('2026-12-16T06:00:00Z'))).toEqual({ day: '2026-12-16', parcels: 1, mark: null })
  })
})
