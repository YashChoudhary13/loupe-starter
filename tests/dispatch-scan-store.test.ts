import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ queue: [] as { data?: unknown; error?: unknown }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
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
  it('a partner: its row back from the insert at the given place, the history row alongside', async () => {
    db.queue.push({ data: row('r2') }, { error: null })
    const added = await addScanRow('p1', { id: 'gid://shopify/Order/1', name: 'Qimati1' }, 'op', { position: 3, parcelOf: 'Qimati2', tracking: 'X1000000001' })
    expect(added?.row.id).toBe('r2'); await added?.recorded
    expect(db.calls.find(call => call.table === 'dispatch_parcel_orders' && call.method === 'insert')!.args[0]).toMatchObject({ parcel_id: 'p1', position: 3 })
    expect(db.calls.find(call => call.table === 'events')!.args[0]).toMatchObject({ event: 'dispatch.grouped', detail: { origin: 'scan', parcel_of: 'Qimati2', added: 'Qimati1', tracking: 'X1000000001' } })
  })
  it('a partner another scan just added here is returned; one open in another parcel is null', async () => {
    db.queue.push({ error: { code: '23505' } }, { data: [{ ...row('r2'), parcel: { tracking_number: 'X1', carrier: 'DTDC' } }] })
    expect((await addScanRow('p1', { id: 'gid://shopify/Order/1', name: 'Qimati1' }, 'op', { position: 1, parcelOf: 'Qimati2', tracking: 'X1' }))?.row.id).toBe('r2')
    db.queue.push({ error: { code: '23505' } }, { data: [{ ...row('r9', 'p9'), parcel: { tracking_number: 'X9', carrier: 'DTDC' } }] })
    expect(await addScanRow('p1', { id: 'gid://shopify/Order/1', name: 'Qimati1' }, 'op', { position: 1, parcelOf: 'Qimati2', tracking: 'X1' })).toBeNull()
  })
  it('reads each row whole, with its parcel\'s number and carrier', async () => {
    db.queue.push({ data: [{ ...row('r1'), parcel: { tracking_number: 'X1', carrier: 'DTDC' } }] })
    expect(await parcelRowsOf(['gid://shopify/Order/1'])).toEqual([{ ...row('r1'), tracking_number: 'X1', carrier: 'DTDC' }])
  })
})
