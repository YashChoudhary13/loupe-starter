import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { supabaseWatchDeps, watch } from '@/lib/flow/watch'
import { react, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import type { ShopifyClient } from '@/lib/shopify/client'
import { order, T0 } from './helpers/print-world'
import { slip } from './helpers/scan-world'

vi.mock('server-only', () => ({}))
const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from }) }))

const at = T0.toISOString(), number = 'X123456', stop = { number, at, note: 'Porter', parcel: 1 }
const member = (): WatchRow => ({ ...slip(2, null), printed_at: at, held_at: null, lines: null, address_key: null })
const fulfilled: FlowOrder = { ...order(2), fulfillmentStatus: 'FULFILLED', closed: true, cancelledAt: null,
  fulfillments: [{ id: 'outside', status: 'SUCCESS', createdAt: at, tracking: [{ company: 'DTDC', number }] }] }
const ctx = { compareFrom: at, officeClosed: false }
beforeEach(() => { vi.stubEnv('OWNER_CANCEL', 'guard'); vi.stubEnv('AUTO_FULFIL', undefined) })
afterEach(() => vi.unstubAllEnvs())

function watcher(row: WatchRow) {
  const deps = supabaseWatchDeps({ config: { storeDomain: 'test' } } as ShopifyClient, vi.fn(async () => 'raised' as const))
  return { ...deps, claim: async () => true, free: async () => {}, stamp: async () => at, setStamp: vi.fn(),
    lastPrintAt: async () => null, addedPages: async () => ({ waiting: [], printed: [] }), editedRows: async () => [],
    updatedSince: async () => [row.order_id], readOrders: async () => [fulfilled], record: vi.fn(async () => {}), dropPages: vi.fn(async () => 0), saveRow: vi.fn() }
}

it.each(['appeared', 'changed', 'replaced'])('defers all settlement actions if the stop %s during the Shopify read', async mode => {
  const row = member()
  if (mode !== 'appeared') row.strip.ownerCancel = { ...stop, ...(mode === 'changed' ? { number: 'X2' } : { at: 'earlier' }) }
  const deps = { ...watcher(row), rowsOf: async () => [structuredClone(row)], readOrders: async () => {
    row.strip.ownerCancel = stop
    return [fulfilled]
  } }
  expect(await watch(T0, deps)).toMatchObject({ changed: 0, failed: [] })
  expect(deps.setStamp).not.toHaveBeenCalled()
  for (const call of [deps.dropPages, deps.saveRow, deps.record, deps.raiseAlert]) expect(call).not.toHaveBeenCalled()
  await watch(new Date(+T0 + 180_000), deps)
  expect(deps.raiseAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'mismatch', headline: expect.stringContaining(number) }))
  expect(deps.saveRow).toHaveBeenCalledOnce()
})

it('reads changed settled stops again, comparing a later outside shipment without reopening work', async () => {
  const row = member()
  row.strip.ownerCancel = stop
  row.settled_at = at
  const ordinary = { ...member(), settled_at: at, order_id: 'other' }
  from.mockImplementation(() => {
    const q = { select: () => q, eq: () => q, in: (field: string) => ({ data: field === 'order_id' ? [row, ordinary] : [] }) }
    return q
  })
  const deps = watcher(row)
  expect(await deps.rowsOf([row.order_id, 'other'])).toMatchObject([{ order_id: row.order_id, settled_at: at }])
  expect(react(row, { ...fulfilled, fulfillmentStatus: 'UNFULFILLED', fulfillments: [] }, T0, ctx)).toEqual([])
  expect((await watch(T0, deps)).failed).toEqual([])
  expect(deps.raiseAlert).toHaveBeenCalledWith(expect.objectContaining({ key: 'mismatch:outside' }))
  expect(deps.saveRow).not.toHaveBeenCalled()
  expect(deps.dropPages).not.toHaveBeenCalled()
})

it.each(['fulfillmentOrders', 'fulfillments', 'hasNextPage'])('does not settle at the watcher %s boundary', field => {
  const row = member()
  row.strip.ownerCancel = stop
  const capped = field === 'hasNextPage' ? { fulfillmentOrdersComplete: false } : { [field]: Array(10).fill({ status: 'CANCELLED' }) }
  for (const cancelledAt of [null, at]) expect(react(row, { ...fulfilled, ...capped, cancelledAt }, T0, ctx)).toEqual([])
})

it('a stop winning the last slip lock defeats the stale settlement write', async () => {
  const q = { update: () => q, eq: () => q, is: vi.fn(() => q), contains: vi.fn(() => q), select: () => ({ data: [] }) }
  from.mockReturnValue(q)
  const deps = supabaseWatchDeps({ config: { storeDomain: 'test' } } as ShopifyClient, vi.fn())
  await expect(deps.saveRow('id', { settled_at: at })).rejects.toThrow()
  expect(q.is).toHaveBeenCalledWith('strip->ownerCancel', null)
  await expect(deps.saveRow('id', { settled_at: at }, stop)).rejects.toThrow()
  expect(q.contains).toHaveBeenCalledWith('strip', { ownerCancel: { number, at } })
})
