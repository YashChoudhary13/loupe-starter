import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ queue: [] as { data?: unknown; error?: unknown; count?: number | null }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'dispatch-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const next = () => Promise.resolve(db.queue.shift() ?? { data: null, error: null })
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is', 'or', 'limit']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = next; builder.single = next
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
  return builder
} }) }))
import { addScanRow, openScanParcel, parcelRowsOf } from '@/lib/dispatch/store'
import { ridersOf, scanLiveSlips, scanRowsByNumbers, slipMarks } from '@/lib/dispatch/scan-slips'

const row = (id: string, parcel = 'p1', status = 'staged') => ({ id, parcel_id: parcel, order_id: 'gid://shopify/Order/1', order_name: 'Qimati1', position: 0, status, fulfillment_id: null, error: null, push_started_at: null, finished_at: null })
const calls = () => db.calls.filter(call => ['insert', 'select', 'delete'].includes(call.method)).map(call => `${call.table} ${call.method}`)
const input = { number: 'X1000000001', carrier: 'DTDC' as const, order: { id: 'gid://shopify/Order/1', name: 'Qimati1' }, by: 'op' }
beforeEach(() => { db.queue.length = 0; db.calls.length = 0 })

describe('the scan\'s Dispatch writes (D191): one round trip where the row is known', () => {
  it('a new parcel: the parcel, then its row back from the insert; the history row goes alongside', async () => {
    db.queue.push({ data: { id: 'p1' } }, { data: row('r1') }, { error: null })
    const opened = await openScanParcel(input)
    expect(opened).toMatchObject({ parcelId: 'p1', row: { id: 'r1', status: 'staged' } })
    await opened.recorded
    expect(calls()).toEqual(['dispatch_parcels insert', 'dispatch_parcels select', 'dispatch_parcel_orders insert', 'dispatch_parcel_orders select', 'events insert'])
    expect(db.calls.find(call => call.table === 'events')!.args[0]).toMatchObject({ event: 'dispatch.staged', detail: { origin: 'scan', order: 'Qimati1', tracking: 'X1000000001' } })
  })
  it('two scans at once: the loser deletes its empty parcel and adopts the winner\'s row', async () => {
    db.queue.push({ data: { id: 'p2' } }, { error: { code: '23505' } }, { error: null }, { data: [{ ...row('r1'), parcel: { tracking_number: 'X1000000001', carrier: 'DTDC' } }] })
    const opened = await openScanParcel(input)
    expect(opened).toMatchObject({ parcelId: 'p1', row: { id: 'r1' } })
    expect(db.calls.filter(call => call.method === 'delete').map(call => call.table)).toEqual(['dispatch_parcels'])
  })
  it('the order open in a parcel with another number: the refusal is passed on', async () => {
    db.queue.push({ data: { id: 'p2' } }, { error: { code: '23505' } }, { error: null }, { data: [{ ...row('r9', 'p9'), parcel: { tracking_number: 'X999', carrier: 'DTDC' } }] })
    await expect(openScanParcel(input)).rejects.toThrow('Qimati1 is already staged in another parcel. Reload Dispatch.')
  })
  const add = () => addScanRow('p1', { id: 'gid://shopify/Order/1', name: 'Qimati1' }, 'op', { parcelOf: 'Qimati2', tracking: 'X1000000001' })
  const other = (id: string, position: number, status = 'staged', order = 'gid://shopify/Order/9') => ({ ...row(id, 'p1', status), order_id: order, position })
  it('a partner goes after the parcel\'s own last row, whoever\'s it is (unique (parcel_id, position), review S-A)', async () => {
    db.queue.push({ data: [other('r2', 0, 'staged', 'gid://shopify/Order/2'), other('r9', 1, 'fulfilled')] }, { data: { ...row('r1'), position: 2 } }, { error: null })
    const added = await add()
    expect(added?.row.id).toBe('r1'); await added?.recorded
    expect(db.calls.find(call => call.table === 'dispatch_parcel_orders' && call.method === 'insert')!.args[0]).toMatchObject({ parcel_id: 'p1', position: 2 })
    expect(db.calls.find(call => call.table === 'events')!.args[0]).toMatchObject({ event: 'dispatch.grouped', detail: { origin: 'scan', parcel_of: 'Qimati2', added: 'Qimati1', tracking: 'X1000000001' } })
  })
  it('the partner\'s row already in the parcel is returned whatever its status (another scan sent it: the scan then checks Shopify)', async () => {
    db.queue.push({ data: [row('r1', 'p1', 'fulfilled')] })
    expect((await add())?.row).toMatchObject({ id: 'r1', status: 'fulfilled' })
    expect(db.calls.some(call => call.method === 'insert')).toBe(false)
  })
  it('another scan adds it at the same moment: the parcel is read again and its row returned', async () => {
    db.queue.push({ data: [] }, { error: { code: '23505' } }, { data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: [row('r1')] })
    expect((await add())?.row.id).toBe('r1')
  })
  it('a place taken between the read and the insert: read again and go after the new last row, once', async () => {
    db.queue.push({ data: [other('r0', 0)] }, { error: { code: '23505' } }, { data: null }, { data: [other('r0', 0), other('r5', 1, 'staged', 'gid://shopify/Order/5')] }, { data: { ...row('r1'), position: 2 } }, { error: null })
    const added = await add(); await added?.recorded
    expect(added?.row.id).toBe('r1')
    expect(db.calls.filter(call => call.table === 'dispatch_parcel_orders' && call.method === 'insert').map(call => (call.args[0] as { position: number }).position)).toEqual([1, 2])
  })
  it('the order open in another parcel: null', async () => {
    db.queue.push({ data: [] }, { error: { code: '23505' } }, { data: { id: 'r9', parcel_id: 'p9', position: 0, status: 'staged' } })
    expect(await add()).toBeNull()
  })
  it('reads each row whole, with its parcel\'s number and carrier', async () => {
    db.queue.push({ data: [{ ...row('r1'), parcel: { tracking_number: 'X1', carrier: 'DTDC' } }] })
    expect(await parcelRowsOf(['gid://shopify/Order/1'])).toEqual([{ ...row('r1'), tracking_number: 'X1', carrier: 'DTDC' }])
  })
})

describe('the hand list\'s slip read (B3, ED, ED2)', () => {
  it('reads each order\'s own slip row in one read: takenOut, the edited flag (only true) and the stored lines; no row is absent', async () => {
    const lines = [{ key: 'RS2||', title: 'Ring', sku: 'RS2', quantity: 2 }]
    db.queue.push({ data: [{ order_id: 'gid://shopify/Order/2', lines, takenOut: { order: 1, number: 'X1' }, edited: null }, { order_id: 'gid://shopify/Order/3', lines: null, takenOut: null, edited: null }, { order_id: 'gid://shopify/Order/5', lines, takenOut: null, edited: true }, { order_id: 'gid://shopify/Order/6', lines: 'odd', takenOut: null, edited: 'true' }] })
    const marks = await slipMarks(['gid://shopify/Order/2', 'gid://shopify/Order/3', 'gid://shopify/Order/4', 'gid://shopify/Order/5', 'gid://shopify/Order/6'])
    expect([...marks]).toEqual([
      ['gid://shopify/Order/2', { takenOut: { order: 1, number: 'X1' }, edited: false, lines }],
      ['gid://shopify/Order/3', { takenOut: null, edited: false, lines: null }],
      ['gid://shopify/Order/5', { takenOut: null, edited: true, lines }],
      ['gid://shopify/Order/6', { takenOut: null, edited: false, lines: null }],
    ])
    expect(db.calls.filter(call => call.method === 'select')).toHaveLength(1)
    expect(db.calls.find(call => call.method === 'select')!.args[0]).toBe('order_id,lines,takenOut:strip->takenOut,edited:strip->edited')
    expect(db.calls.find(call => call.method === 'in')!.args).toEqual(['order_id', ['gid://shopify/Order/2', 'gid://shopify/Order/3', 'gid://shopify/Order/4', 'gid://shopify/Order/5', 'gid://shopify/Order/6']])
  })
  it('a failed read throws, so the push sends nothing', async () => {
    db.queue.push({ error: { message: 'down' } })
    await expect(slipMarks(['gid://shopify/Order/2'])).rejects.toThrow('Printed slips could not be read, so nothing was pushed. Reload and try again.')
    expect(await slipMarks([])).toEqual(new Map())
  })
})

describe('the scan\'s slip reads carry the stored lines (ED2), no read of their own', () => {
  const FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at,lines'
  it('the carrying slip, the listed partners and the riders select `lines` with the row', async () => {
    db.queue.push({ data: [] }, { data: [] }, { data: [] }, { data: [] })
    await scanLiveSlips('X1'); await scanRowsByNumbers([7401]); await ridersOf('X1', 7400)
    expect(db.calls.filter(call => call.method === 'select').map(call => call.args[0])).toEqual([FIELDS, FIELDS, FIELDS, FIELDS])
    expect(db.calls.filter(call => call.method === 'eq' && call.args[0] === 'strip->tracking->>number').map(call => call.args[1])).toEqual(['X1'])
    expect(db.calls.find(call => call.method === 'in')!.args).toEqual(['order_number', [7401]])
  })
  it('an empty number or no order numbers read nothing', async () => {
    expect(await scanLiveSlips('')).toEqual([]); expect(await scanRowsByNumbers([])).toEqual([]); expect(db.calls).toEqual([])
  })
})

it('reads waiting first pages only under the guard and names a stopped rider’s whole unit at push', async () => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const partner = { order_id: 'b', order_number: 2, strip: {} }
    db.queue.push({ data: [partner] }, { data: [{ order_id: 'b' }], count: 1 })
    expect(await scanRowsByNumbers([2])).toMatchObject([{ waitingBooking: true }])
    expect(db.calls).toContainEqual({ table: 'slip_pages', method: 'in', args: ['kind', ['slip', 'released', 'address', 'club', 'courier']] })
    db.queue.push({ data: [{ ...partner, stop: { note: 'Porter', parcel: 1 }, members: [1, 2, 3] }] })
    expect((await slipMarks(['b'])).get('b')?.stop).toBe('Qimati1 + 2 more: DTDC booking cancelled (Porter). Ask the owner.')
  } finally { vi.unstubAllEnvs() }
})

it.each([null, 2])('refuses a waiting-page read with a missing or mismatched count (%s)', async count => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    db.queue.push({ data: [{ order_id: 'b', order_number: 2, strip: {} }] }, { data: [{ order_id: 'b' }], count })
    await expect(scanRowsByNumbers([2])).rejects.toThrow('Printed slips could not be read')
  } finally { vi.unstubAllEnvs() }
})

it.each([0, 1])('refuses a guarded scan when rider query %i fills the limit', async capped => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const { world, shopOrder, slip } = await import('./helpers/scan-world')
    const { scanParcel } = await import('@/lib/dispatch/scan')
    const w = world([shopOrder(1)], [slip(1, { number: input.number })])
    db.queue.push(...[0, 1].map(i => ({ data: i === capped ? Array(50).fill({}) : [] })))
    const out = await scanParcel(input.number, 'desk', { ...w.deps, ridersOf })
    expect(out).toMatchObject({ tone: 'red', fulfilled: 0, say: expect.stringContaining('too many orders') })
    expect(w.calls).toEqual([])
    expect(w.rows).toEqual([])
  } finally { vi.unstubAllEnvs() }
})
