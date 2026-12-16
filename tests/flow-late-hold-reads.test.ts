import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShopifyClient } from '@/lib/shopify/client'

/** D215 review, defect 2: with AUTO_FULFIL=on the watcher's rows carry when the page that booked each live number printed,
 * read against a stand-in that answers like PostgREST (a select returns only the columns it names, `a:b->c->>d` included),
 * so a read that forgets a column fails here. Invented orders and numbers. */
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: { slip_prints: [] as Record<string, unknown>[], slip_pages: [] as Record<string, unknown>[] } as Record<string, Record<string, unknown>[]>, reads: [] as string[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const path = (row: Row, col: string): unknown => col.split(/->>?/).reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Row)[key] : undefined), row)
  const q = { fields: '*', filters: [] as ((row: Row) => boolean)[] }
  const pick = (row: Row) => Object.fromEntries(q.fields.split(',').map(field => { const [alias, col] = field.includes(':') ? field.split(':') : [field.split(/->>?/).at(-1)!, field]; return [alias!, path(row, col!)] }).filter(([, value]) => value !== undefined))
  const b: Record<string, unknown> = {}
  b.select = (fields: string) => { q.fields = fields; db.reads.push(`${table}:${fields}`); return b }
  b.eq = (col: string, value: unknown) => { if (col !== 'shop_domain') q.filters.push(row => path(row, col) === value); return b }
  b.neq = (col: string, value: unknown) => { q.filters.push(row => path(row, col) !== value); return b }
  b.is = (col: string) => { q.filters.push(row => path(row, col) == null); return b }
  b.not = (col: string) => { q.filters.push(row => path(row, col) != null); return b }
  b.in = (col: string, values: unknown[]) => { q.filters.push(row => values.map(String).includes(String(path(row, col)))); return b }
  b.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: db.tables[table]!.filter(row => q.filters.every(test => test(row))).map(pick), error: null }).then(resolve)
  return b
} }) }))
import { supabaseWatchDeps } from '@/lib/flow/watch'

const gid = (n: number) => `gid://shopify/Order/${n}`
const client = { config: { storeDomain: 'shop' } } as unknown as ShopifyClient
const deps = () => supabaseWatchDeps(client, async () => 'raised')
beforeEach(() => {
  db.reads.length = 0
  // Printed PACK at 10:30 IST with X100; held, released and printed again by the button at 17:00 IST with X200 (X100 cancelled).
  db.tables.slip_prints = [{ id: 'r1', shop_domain: 'shop', order_id: gid(9801), order_name: 'Qimati9801', order_number: 9801, mark: 'PACK', printed_at: '2026-12-07T05:00:00Z', window_day: '2026-12-07', held_at: null, address_key: 'k', lines: [], settled_at: null,
    strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X200', addressKey: 'k', cancelled: ['X100'], boxes: [{ number: 'X201' }] } } }]
  db.tables.slip_pages = [
    { shop_domain: 'shop', order_id: gid(9801), kind: 'slip', booked_number: 'X100', printed_at: '2026-12-07T05:00:00Z' },
    { shop_domain: 'shop', order_id: gid(9801), kind: 'released', booked_number: 'X200', printed_at: '2026-12-07T11:30:00Z' },
    { shop_domain: 'shop', order_id: gid(9801), kind: 'box', booked_number: 'X201', printed_at: null }, // booked, not printed yet
  ]
})
afterEach(() => { vi.unstubAllEnvs() })

describe('D215: the watcher reads when each live number\'s page printed', () => {
  it('AUTO_FULFIL=on: each live number with the print time of the page that booked it; one not printed is left out', async () => {
    vi.stubEnv('AUTO_FULFIL', ' on ') // serverEnv.autoFulfil trims it
    const [row] = await deps().rowsOf([gid(9801)])
    expect(row!.booked).toEqual({ X200: '2026-12-07T11:30:00Z' })
  })
  it('off: the rows are read as before, and slip_pages is not read', async () => {
    const [row] = await deps().rowsOf([gid(9801)])
    expect(row!.booked).toBeUndefined()
    expect(db.reads.some(read => read.startsWith('slip_pages:'))).toBe(false)
  })
})
