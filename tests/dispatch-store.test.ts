import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ rpc: vi.fn(), queue: [] as { data?: unknown; error?: unknown }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'dispatch-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ rpc: db.rpc, from: (table: string) => {
  const next = () => Promise.resolve(db.queue.shift() ?? { data: null, error: null })
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is', 'or', 'gte', 'gt', 'order', 'limit']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = next; builder.single = next
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
  return builder
} }) }))
import { pushParcel } from '@/lib/dispatch/push'
import { shopOrder } from './helpers/scan-world'
import { discardParcel, groupOrder, listParcels, stageTracking, supabasePushStore, ungroupOrder } from '@/lib/dispatch/store'

const did = (table: string, method: string) => db.calls.filter(call => call.table === table && call.method === method)
const solo = { id: 'p1', tracking_number: 'X1234567', carrier: 'DTDC', carrier_source: 'auto', staged_by: 'op', staged_at: '2026-09-21T05:00:00Z', pushed_by: null, pushed_at: null, orders: [{ id: 'r1', parcel_id: 'p1', order_id: 'gid://shopify/Order/1', order_name: 'Qimati1', position: 0, status: 'staged', fulfillment_id: null, error: null, push_started_at: null, finished_at: null }] }
beforeEach(() => { db.queue.length = 0; db.calls.length = 0 })

describe('staging', () => {
  it('D222: timeout leaves an independent attempt open, a Shopify confirmation closes only its request', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const store = supabasePushStore(), now = new Date()
      db.rpc.mockClear().mockResolvedValue({ error: null })
      await store.finish('r1', 'first', { error: 'No answer' }, now)
      expect(db.rpc).not.toHaveBeenCalled()
      expect(did('dispatch_parcel_orders', 'update')[0].args[0]).toMatchObject({ status: 'failed' })
      await store.finish('r1', 'second', { fulfillmentId: 'confirmed' }, now)
      expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_finish_tracking', expect.objectContaining({ p_request: 'second', p_fulfillment: 'confirmed' }))
      db.rpc.mockResolvedValueOnce({ error: { message: 'claim response lost' } })
      await expect(store.claimTracking!({ item: { ...solo.orders[0], status: 'staged' }, now, requestId: 'third', number: solo.tracking_number,
        carrier: 'DTDC', members: [solo.orders[0].order_id], boxes: [] })).rejects.toThrow()
      expect(db.rpc).toHaveBeenLastCalledWith('flow_finish_tracking', expect.objectContaining({ p_request: 'third', p_fulfillment: null }))
    } finally { vi.unstubAllEnvs() }
  })
  it('D222: staging a normalised X cannot bypass the locked check on Push', async () => {
    vi.stubEnv('OWNER_CANCEL', 'on')
    try {
      db.queue.push({ data: null }, { data: [] }, { data: { id: solo.id } }, { error: null }, { error: null }, { data: solo }, { error: null })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: ' x1234 567 ', by: 'desk' })
      db.rpc.mockResolvedValueOnce({ data: 'blocked' })
      const fulfil = vi.fn()
      const results = await pushParcel(solo.id, 'desk', { store: supabasePushStore(), readOrder: async () => shopOrder(1),
        marksOf: async () => new Map(), fulfil, now: () => new Date(), newId: () => 'request' },
        { carrier: 'DTDC', tracking: solo.tracking_number, orderIds: [solo.orders[0].order_id] })
      expect(results[0].status).toBe('failed')
      expect(db.rpc).toHaveBeenCalledWith('flow_claim_tracking', expect.objectContaining({ p_number: solo.tracking_number, p_source: null }))
      expect(fulfil).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
  it.each(['on', 'guard'])('D222: staging and grouping check the whole parcel before writing (%s)', async mode => {
    vi.stubEnv('OWNER_CANCEL', mode)
    try {
      const stop = { order_id: solo.orders[0].order_id, order_number: 1, stop: { note: 'Porter' } }
      const words = 'Qimati1: DTDC booking cancelled (Porter). Ask the owner.'
      db.queue.push({ data: null }, { data: [stop] }, { data: null }, { data: [stop] }, { data: null }, { data: [stop] })
      for (const tracking of ['123456789012', 'X1']) await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking, by: 'desk' })).rejects.toThrow(words)
      await expect(groupOrder({ primaryOrderId: '2', primaryOrderName: 'Qimati2', orderId: '1', orderName: 'Qimati1', by: 'desk' })).rejects.toThrow(words)
      expect(db.calls.filter(call => ['insert', 'update', 'delete'].includes(call.method))).toEqual([])
    } finally { vi.unstubAllEnvs() }
  })
  it('rejects a bad number before touching the database', async () => {
    await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: 'x1-2', by: 'op' })).rejects.toThrow(/6 to 30|letters and digits/)
    expect(db.calls).toEqual([])
  })
  it('creates a parcel and its first order, normalised, with the detected carrier', async () => {
    db.queue.push({ data: null }, { data: { id: 'p1' } }, { error: null }, { error: null })
    await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: ' x1234 567 ', by: 'op@example.test' })
    expect(did('dispatch_parcels', 'insert')[0].args[0]).toMatchObject({ shop_domain: 'dispatch-test.myshopify.com', tracking_number: 'X1234567', carrier: 'DTDC', carrier_source: 'auto', staged_by: 'op@example.test' })
    expect(did('dispatch_parcel_orders', 'insert')[0].args[0]).toMatchObject({ parcel_id: 'p1', order_id: 'gid://shopify/Order/1', order_name: 'Qimati1', position: 0 })
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.staged', actor: 'op@example.test' })
  })
  it('deletes a lone, never-pushed parcel when its number is cleared, and records what was cleared', async () => {
    db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: solo }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null })
    await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
    expect(did('dispatch_parcels', 'delete')).toHaveLength(1); expect(did('dispatch_parcels', 'update')).toHaveLength(0)
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.unstaged', detail: { order: 'Qimati1', tracking: 'X1234567' } })
  })
  it('keeps a grouped parcel when its number is cleared, and records what was cleared', async () => {
    const grouped = { ...solo, orders: [...solo.orders, { ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1 }] }
    db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: grouped }, { data: [{ id: 'p1' }] }, { error: null })
    await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
    expect(did('dispatch_parcels', 'delete')).toHaveLength(0)
    expect(did('dispatch_parcels', 'update')[0].args[0]).toMatchObject({ tracking_number: null, carrier: null })
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.unstaged', detail: { order: 'Qimati1', tracking: 'X1234567' } })
  })
  describe('F3: a lone row without a number never stays stuck on the desk', () => {
    const refused = { ...solo, carrier_source: 'manual', orders: [{ ...solo.orders[0], status: 'failed', error: 'Refused.' }] }
    it('the tester: courier picked by hand, push refused, number emptied: the row and its parcel go, and the clear is recorded', async () => {
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'failed' } }, { data: refused }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
      expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(1)
      expect(did('dispatch_parcel_orders', 'in')[0].args).toEqual(['status', ['staged', 'failed']])
      expect(did('dispatch_parcels', 'delete')).toHaveLength(1); expect(did('dispatch_parcels', 'update')).toHaveLength(0)
      expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.unstaged', detail: { order: 'Qimati1', tracking: 'X1234567' } })
    })
    it('a refused row with a detected courier goes the same way', async () => {
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'failed' } }, { data: { ...refused, carrier_source: 'auto' } }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
      expect(did('dispatch_parcels', 'delete')).toHaveLength(1); expect(did('dispatch_parcels', 'update')).toHaveLength(0)
    })
    it('a courier picked by hand on a staged row, number emptied: the row goes', async () => {
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: { ...solo, carrier_source: 'manual' } }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
      expect(did('dispatch_parcels', 'delete')).toHaveLength(1); expect(did('dispatch_parcels', 'update')).toHaveLength(0)
    })
    it('a courier picked before any number was typed stays: someone is mid-entry', async () => {
      const picked = { ...solo, tracking_number: null, carrier: 'DTDC', carrier_source: 'manual' }
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: picked }, { data: [{ id: 'p1' }] })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', carrier: 'Delhivery', by: 'op' })
      expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(0)
      expect(did('dispatch_parcels', 'update')[0].args[0]).toMatchObject({ tracking_number: null, carrier: 'Delhivery', carrier_source: 'manual' })
      expect(did('events', 'insert')).toHaveLength(0)
    })
    it('a grouped parcel whose number is emptied after a refused push keeps its parcel and both rows', async () => {
      const grouped = { ...refused, orders: [...refused.orders, { ...refused.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1, status: 'staged' }] }
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'failed' } }, { data: grouped }, { data: [{ id: 'p1' }] }, { error: null })
      await stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })
      expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(0); expect(did('dispatch_parcels', 'delete')).toHaveLength(0)
      expect(did('dispatch_parcels', 'update')[0].args[0]).toMatchObject({ tracking_number: null })
      expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.unstaged' })
    })
    it('a row being pushed is untouched', async () => {
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'pushing' } }, { data: { ...refused, orders: [{ ...refused.orders[0], status: 'pushing' }] } })
      await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })).rejects.toThrow(/being pushed/)
      expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(0); expect(did('dispatch_parcels', 'update')).toHaveLength(0); expect(did('events', 'insert')).toHaveLength(0)
    })
    it('a row whose parcel was already pushed is untouched', async () => {
      const pushed = { ...refused, pushed_by: 'owner@example.test', pushed_at: '2026-09-21T06:00:00Z' }
      db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'failed' } }, { data: pushed })
      await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: '', by: 'op' })).rejects.toThrow(/already pushed with DTDC X1234567/)
      expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(0); expect(did('dispatch_parcels', 'update')).toHaveLength(0); expect(did('events', 'insert')).toHaveLength(0)
    })
    it('a refused lone row is absorbed when its order is added to another parcel', async () => {
      const target = { ...solo, id: 'p2', tracking_number: null, carrier: null, orders: [{ ...solo.orders[0], id: 'r9', parcel_id: 'p2', order_id: 'gid://shopify/Order/9', order_name: 'Qimati9' }] }
      db.queue.push({ data: { id: 'r9', parcel_id: 'p2', position: 0, status: 'staged' } }, { data: target }, { data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'failed' } }, { data: refused }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null }, { error: null })
      await groupOrder({ primaryOrderId: '9', primaryOrderName: 'Qimati9', orderId: '1', orderName: 'Qimati1', by: 'op' })
      expect(did('dispatch_parcel_orders', 'insert')[0].args[0]).toMatchObject({ parcel_id: 'p2', order_id: 'gid://shopify/Order/1', position: 1 })
      expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.grouped', detail: { absorbed_tracking: 'X1234567' } })
    })
  })
  it('refuses to change the number of a parcel part of which was already pushed, and writes nothing', async () => {
    const pushed = { ...solo, pushed_by: 'owner@example.test', pushed_at: '2026-09-21T06:00:00Z', orders: [{ ...solo.orders[0], status: 'fulfilled', fulfillment_id: 'f1' }, { ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1, status: 'failed' }] }
    db.queue.push({ data: { id: 'r2', parcel_id: 'p1', position: 1, status: 'failed' } }, { data: pushed })
    await expect(stageTracking({ orderId: '2', orderName: 'Qimati2', tracking: 'X7654321', by: 'op' })).rejects.toThrow('Part of this parcel was already pushed with DTDC X1234567, so its number can no longer change. Discard the remaining order and stage it again.')
    expect(did('dispatch_parcels', 'update')).toHaveLength(0); expect(did('events', 'insert')).toHaveLength(0)
  })
  it('tells the operator when the parcel is pushed between the read and the save', async () => {
    const grouped = { ...solo, orders: [...solo.orders, { ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1 }] }
    db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: grouped }, { data: [] })
    await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: 'X7654321', by: 'op' })).rejects.toThrow(/already pushed with DTDC X1234567/)
    expect(did('dispatch_parcels', 'is')[0].args).toEqual(['pushed_at', null])
    expect(did('events', 'insert')).toHaveLength(0)
  })
  it('refuses edits while the parcel is being pushed', async () => {
    db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'pushing' } }, { data: { ...solo, orders: [{ ...solo.orders[0], status: 'pushing' }] } })
    await expect(stageTracking({ orderId: '1', orderName: 'Qimati1', tracking: 'X7654321', by: 'op' })).rejects.toThrow(/being pushed/)
  })
})
describe('listing', () => {
  it('shows a push interrupted more than two minutes ago as failed, so it can be pushed again', async () => {
    const stuck = { ...solo, orders: [{ ...solo.orders[0], status: 'pushing', push_started_at: '2026-09-21T05:00:00Z' }] }
    const fresh = { ...solo, id: 'p2', orders: [{ ...solo.orders[0], id: 'r2', parcel_id: 'p2', status: 'pushing', push_started_at: new Date().toISOString() }] }
    db.queue.push({ data: [{ parcel_id: 'p1' }, { parcel_id: 'p2' }] }, { data: [stuck, fresh] }, { data: [] })
    const { open } = await listParcels()
    expect(open[0].orders[0]).toMatchObject({ status: 'failed' }); expect(open[0].orders[0].error).toMatch(/interrupted/)
    expect(open[1].orders[0].status).toBe('pushing')
  })
})
describe('grouping and claiming', () => {
  it('refuses to group an order with itself', async () => { await expect(groupOrder({ primaryOrderId: '1', primaryOrderName: 'Qimati1', orderId: '1', orderName: 'Qimati1', by: 'op' })).rejects.toThrow(/itself/) })
  it('D222: an unconfirmed Shopify send keeps the claim time, number and members for the cancel check', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      db.queue.push({ data: solo })
      db.rpc.mockResolvedValueOnce({ data: 'claimed' })
      const fulfil = vi.fn().mockResolvedValue({ id: 'sent' })
      const readOrder = vi.fn().mockResolvedValueOnce(shopOrder(1)).mockRejectedValueOnce(new Error('read failed'))
      const now = new Date('2026-12-18T09:00:00Z')
      const result = await pushParcel(solo.id, 'desk', { store: supabasePushStore(), readOrder, marksOf: async () => new Map(), fulfil, now: () => now, newId: () => 'req' },
        { carrier: 'DTDC', tracking: solo.tracking_number, orderIds: [solo.orders[0].order_id] })
      expect(fulfil).toHaveBeenCalledOnce()
      expect(result[0].status).toBe('failed')
      expect(did('dispatch_parcel_orders', 'update').map(c => c.args[0])).toEqual([{ status: 'failed', error: result[0].message, finished_at: now.toISOString() }])
    } finally { vi.unstubAllEnvs() }
  })
  it('claims staged, failed, or a push stuck for two minutes — nothing else', async () => {
    db.queue.push({ data: { id: 'r1' } })
    expect(await supabasePushStore().claim('r1', 'req-1', new Date('2026-09-21T06:02:00.000Z'))).toBe(true)
    expect(did('dispatch_parcel_orders', 'or')[0].args[0]).toBe('status.in.(staged,failed),and(status.eq.pushing,push_started_at.lt."2026-09-21T06:00:00.000Z")')
    db.queue.push({ data: null })
    expect(await supabasePushStore().claim('r1', 'req-2', new Date())).toBe(false)
  })
  it('refuses to add an order to a parcel that was already pushed', async () => {
    db.queue.push({ data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } }, { data: { ...solo, pushed_by: 'owner@example.test', pushed_at: '2026-09-21T06:00:00Z' } })
    await expect(groupOrder({ primaryOrderId: '1', primaryOrderName: 'Qimati1', orderId: '2', orderName: 'Qimati2', by: 'op' })).rejects.toThrow('That parcel was already pushed. Stage this order on its own.')
    expect(did('dispatch_parcel_orders', 'insert')).toHaveLength(0)
  })
  it('refuses to move a child whose lone parcel started pushing between the read and the delete', async () => {
    const otherParcel = { ...solo, id: 'p2', orders: [{ ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2' }] }
    db.queue.push(
      { data: { id: 'r1', parcel_id: 'p1', position: 0, status: 'staged' } },
      { data: solo },
      { data: { id: 'r2', parcel_id: 'p2', position: 0, status: 'staged' } },
      { data: otherParcel },
      { data: [] },
    )
    await expect(groupOrder({ primaryOrderId: '1', primaryOrderName: 'Qimati1', orderId: '2', orderName: 'Qimati2', by: 'op' })).rejects.toThrow(/being pushed/)
    expect(did('dispatch_parcel_orders', 'insert')).toHaveLength(0)
  })
})
describe('discarding', () => {
  it('discards only open order rows and leaves a parcel with a fulfilled row in place', async () => {
    const mixed = { ...solo, orders: [{ ...solo.orders[0], status: 'fulfilled', fulfillment_id: 'f1' }, { ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1, status: 'failed', error: 'oops' }] }
    db.queue.push({ data: mixed }, { data: [{ id: 'r2' }] }, { data: [{ id: 'r1' }] }, { error: null })
    await discardParcel({ parcelId: 'p1', by: 'op' })
    expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(1)
    expect(did('dispatch_parcels', 'delete')).toHaveLength(0)
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.discarded', detail: { orders: ['Qimati2'] } })
  })
  it('refuses when a push claims a row between the read and the delete, and writes nothing', async () => {
    db.queue.push({ data: solo }, { data: [] })
    await expect(discardParcel({ parcelId: 'p1', by: 'op' })).rejects.toThrow(/being pushed/)
    expect(did('dispatch_parcels', 'delete')).toHaveLength(0)
    expect(did('events', 'insert')).toHaveLength(0)
  })
  it('keeps the parcel, without failing, when an order row is inserted between the emptiness check and the delete', async () => {
    db.queue.push({ data: solo }, { data: [{ id: 'r1' }] }, { data: [] }, { error: { code: '23503', message: 'violates foreign key constraint' } }, { error: null })
    await discardParcel({ parcelId: 'p1', by: 'op' })
    expect(did('dispatch_parcels', 'delete')).toHaveLength(1)
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.discarded' })
  })
  it('deletes an all-staged parcel: row delete, emptiness check, then the parcel, then the event', async () => {
    db.queue.push({ data: solo }, { data: [{ id: 'r1' }] }, { data: [] }, { error: null }, { error: null })
    await discardParcel({ parcelId: 'p1', by: 'op' })
    expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(1)
    expect(did('dispatch_parcels', 'delete')).toHaveLength(1)
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.discarded', detail: { orders: ['Qimati1'] } })
  })
})
describe('F3: "Remove this row" on a card without a number', () => {
  it('a grouped card: both open rows go in one delete limited to staged and failed, the parcel goes, and dispatch.discarded names both', async () => {
    const card = { ...solo, tracking_number: null, carrier: null, orders: [{ ...solo.orders[0], status: 'failed', error: 'Refused.' }, { ...solo.orders[0], id: 'r2', order_id: 'gid://shopify/Order/2', order_name: 'Qimati2', position: 1 }] }
    db.queue.push({ data: card }, { data: [{ id: 'r1' }, { id: 'r2' }] }, { data: [] }, { error: null }, { error: null })
    await discardParcel({ parcelId: 'p1', by: 'op' })
    expect(did('dispatch_parcel_orders', 'delete')).toHaveLength(1)
    expect(did('dispatch_parcel_orders', 'eq')[0].args).toEqual(['parcel_id', 'p1'])
    expect(did('dispatch_parcel_orders', 'in')[0].args).toEqual(['status', ['staged', 'failed']])
    expect(did('dispatch_parcels', 'delete')).toHaveLength(1)
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.discarded', detail: { orders: ['Qimati1', 'Qimati2'] } })
  })
})
describe('ungrouping', () => {
  it('refuses when the row started pushing between the read and the delete, and writes no event', async () => {
    db.queue.push({ data: { id: 'r2', parcel_id: 'p1', position: 1, status: 'staged' } }, { data: [] })
    await expect(ungroupOrder({ orderId: '2', by: 'op' })).rejects.toThrow(/being pushed/)
    expect(did('events', 'insert')).toHaveLength(0)
  })
  it('records dispatch.ungrouped once the row is actually deleted', async () => {
    db.queue.push({ data: { id: 'r2', parcel_id: 'p1', position: 1, status: 'staged' } }, { data: [{ id: 'r2' }] }, { error: null })
    await ungroupOrder({ orderId: '2', by: 'op' })
    expect(did('events', 'insert')[0].args[0]).toMatchObject({ event: 'dispatch.ungrouped' })
  })
})
describe('push store row operations', () => {
  it('fail is scoped to staged or failed rows', async () => {
    db.queue.push({ error: null })
    await supabasePushStore().fail('r1', 'Shopify said no.')
    expect(did('dispatch_parcel_orders', 'in')[0].args).toEqual(['status', ['staged', 'failed']])
  })
  it('finish scopes the update to the claimed row and request, and records a fulfilled result', async () => {
    const now = new Date('2026-09-21T06:05:00.000Z')
    db.queue.push({ error: null })
    await supabasePushStore().finish('r1', 'req-1', { fulfillmentId: 'f1' }, now)
    expect(did('dispatch_parcel_orders', 'update')[0].args[0]).toMatchObject({ status: 'fulfilled', fulfillment_id: 'f1', error: null, finished_at: now.toISOString() })
    expect(did('dispatch_parcel_orders', 'eq').map(call => call.args)).toEqual([['id', 'r1'], ['request_id', 'req-1']])
  })
  it('finish records a failed result', async () => {
    const now = new Date('2026-09-21T06:05:00.000Z')
    db.queue.push({ error: null })
    await supabasePushStore().finish('r2', 'req-2', { error: 'Shopify refused.' }, now)
    expect(did('dispatch_parcel_orders', 'update')[0].args[0]).toMatchObject({ status: 'failed', error: 'Shopify refused.', finished_at: now.toISOString() })
  })
  it('markPushed re-asserts the carrier and number that were actually sent', async () => {
    const now = new Date('2026-09-21T06:05:00.000Z')
    db.queue.push({ error: null })
    await supabasePushStore().markPushed('p1', 'owner@example.test', now, { carrier: 'DTDC', number: 'X1234567' })
    expect(did('dispatch_parcels', 'update')[0].args[0]).toEqual({ tracking_number: 'X1234567', carrier: 'DTDC', pushed_by: 'owner@example.test', pushed_at: now.toISOString() })
    expect(did('dispatch_parcels', 'eq')[0].args).toEqual(['id', 'p1'])
  })
})
