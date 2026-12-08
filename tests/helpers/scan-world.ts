import { vi } from 'vitest'
import type { ScanDeps } from '@/lib/dispatch/scan'
import { addressKey } from '@/lib/slips/dtdc'
import { OrderUnavailableError, type DispatchFulfillmentOrder, type DispatchOrderDetail, type ParcelOrderRow, type ParcelRow } from '@/lib/dispatch/types'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'

/**
 * An in-memory Dispatch + slips + Shopify for scan tests (D191). It keeps the two rules the database keeps — at most one
 * open row per order (the partial unique index) and a claim that only one request wins — and yields between every step,
 * so scans run with Promise.all really interleave.
 */
const tick = () => new Promise<void>(resolve => setTimeout(resolve, Math.random() * 3))
export const gid = (n: number) => `gid://shopify/Order/${n}`
const address = { name: 'R. Sharma', phone: '+919800000001', address1: '12 MI Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }
export const KEY = addressKey({ shippingAddress: address, phone: null })

export function shopOrder(n: number, status = 'IN_PROGRESS', changes: Partial<DispatchOrderDetail> = {}): DispatchOrderDetail {
  const fo: DispatchFulfillmentOrder = { id: `fo${n}`, status, canFulfil: status === 'OPEN' || status === 'IN_PROGRESS', remaining: 2, locationId: 'loc1', complete: true, ...(status === 'ON_HOLD' ? { holds: [{ id: 'h1', reason: 'OTHER' }] } : {}) }
  return { id: gid(n), name: `Qimati${n}`, closed: false, cancelledAt: null, fulfillmentOrdersComplete: true, fulfillments: [], fulfillmentOrders: [fo], financialStatus: 'PAID', fulfillmentStatus: status === 'ON_HOLD' ? 'ON_HOLD' : status, note: null, tags: [], phone: null, shippingAddress: address, ...changes }
}
export function slip(n: number, tracking: Partial<NonNullable<SlipStrip['tracking']>> | null, withOrders: [number, string][] = [], carrier: SlipStrip['carrier'] = 'DTDC'): SlipPrintRow {
  return { id: `slip${n}`, batch_id: 'b1', order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: withOrders.length ? 'CLUB' : 'PACK', progress: 'marked', progress_error: null, printed_at: '2026-12-07T05:00:00Z',
    strip: { detail: '', flags: [], how: [], heldWith: withOrders.filter(([, s]) => s === 'HOLD').map(([x]) => x), with: withOrders.map(([number, status]) => ({ number, status })), carrier, ...(tracking ? { tracking: { number: '', addressKey: KEY, ...tracking } } : {}) } }
}

/** A rider (R3.3): no number of its own, its slip records the parcel it joined. */
export function rider(n: number, onOrder: number, number: string): SlipPrintRow {
  const row = slip(n, null)
  return { ...row, mark: 'CLUB', strip: { ...row.strip, ridesOn: { order: onOrder, number, courier: 'DTDC' } } as SlipStrip }
}

export function world(orders: DispatchOrderDetail[], slips: SlipPrintRow[]) {
  const shop = new Map(orders.map(order => [order.id, order]))
  const parcels: Omit<ParcelRow, 'orders'>[] = []
  const rows: (ParcelOrderRow & { request_id: string | null })[] = []
  const events: { entity_id: string | null; event: string; detail: Record<string, unknown> }[] = []
  const calls: string[] = []
  let ids = 0
  const next = (prefix: string) => `${prefix}${++ids}`
  const open = (orderId: string) => rows.find(row => row.order_id === orderId && row.status !== 'fulfilled')
  /** The database's two uniques: one open row per order, and one row per place in a parcel (`unique (parcel_id, position)`). */
  const insertRow = (parcelId: string, order: { id: string; name: string }, at?: number) => {
    if (open(order.id)) throw Object.assign(new Error('duplicate key'), { code: '23505' })
    const position = at ?? Math.max(-1, ...rows.filter(row => row.parcel_id === parcelId).map(row => row.position)) + 1
    if (rows.some(row => row.parcel_id === parcelId && row.position === position)) throw Object.assign(new Error('duplicate key'), { code: '23505' })
    const row = { id: next('row'), parcel_id: parcelId, order_id: order.id, order_name: order.name, position, status: 'staged' as const, fulfillment_id: null, error: null, push_started_at: null, finished_at: null, request_id: null }
    rows.push(row)
    return row
  }
  const anchor = (orderId: string, number: string) => {
    const mine = rows.filter(row => row.order_id === orderId && parcels.find(p => p.id === row.parcel_id)?.tracking_number === number)
    return (mine.find(row => row.status !== 'fulfilled') ?? mine[0])?.parcel_id ?? null
  }
  /** `gate(n)`: every claim waits until n claims have arrived (or 200 ms passed), then each is judged in turn, so phones that
   * scan at one instant really meet at the claim, the one thing that must keep them apart. */
  let gateSize = 0, waiting: (() => void)[] = []
  const arrive = () => {
    if (gateSize < 2) return Promise.resolve()
    return new Promise<void>(resolve => {
      waiting.push(resolve)
      const release = () => { const all = waiting; waiting = []; all.forEach(go => go()) }
      if (waiting.length >= gateSize) release(); else setTimeout(release, 200)
    })
  }
  /** The fake Shopify fulfilment: lands unless told otherwise; `lostResponse` lands and then throws. A hold release the same. */
  const behaviour = { fulfil: 'lands' as 'lands' | 'lostResponse' | 'fails', release: 'lands' as 'lands' | 'lostResponse' | 'fails' }
  const fulfil = vi.fn(async (input: { fulfillmentOrderIds: readonly string[]; company: string; number: string; numbers?: readonly string[] }) => {
    calls.push(`fulfil ${input.fulfillmentOrderIds.join(',')}`)
    await tick()
    if (behaviour.fulfil === 'fails') throw new Error('Shopify timed out.')
    const order = [...shop.values()].find(item => item.fulfillmentOrders.some(fo => input.fulfillmentOrderIds.includes(fo.id)))!
    order.fulfillments.push({ id: `f-${order.name}-${order.fulfillments.length}`, status: 'SUCCESS', tracking: (input.numbers ?? [input.number]).map(number => ({ company: input.company, number })) })
    for (const fo of order.fulfillmentOrders) if (input.fulfillmentOrderIds.includes(fo.id)) Object.assign(fo, { status: 'CLOSED', remaining: 0, canFulfil: false })
    if (behaviour.fulfil === 'lostResponse') throw new Error('The connection was reset.')
    return { id: 'f-new' }
  })
  /** R5.6: the fulfilment's tracking replaced, as Shopify's fulfillmentTrackingInfoUpdate does. */
  const updateTracking = vi.fn(async (input: { fulfillmentId: string; company: string; number: string }) => {
    calls.push(`update ${input.fulfillmentId}`)
    await tick()
    const f = [...shop.values()].flatMap(order => order.fulfillments).find(item => item.id === input.fulfillmentId)
    if (!f) throw new Error('Fulfillment does not exist.')
    f.tracking = [{ company: input.company, number: input.number }]
  })
  /** Staff lifting a hold by hand in Shopify, or Shopify releasing it: the held items read open again. */
  const lift = (n: number) => { const order = shop.get(gid(n))!; order.fulfillmentStatus = 'UNFULFILLED'; for (const fo of order.fulfillmentOrders) if (fo.status === 'ON_HOLD') Object.assign(fo, { status: 'OPEN', canFulfil: true, holds: [] }) }
  /** Releases only the named holds; a fulfilment with none left is open again (Shopify's answer). */
  const releaseHolds = vi.fn(async (list: readonly { fulfillmentOrderId: string; holdIds: readonly string[] }[]) => {
    calls.push(`release ${list.map(item => item.fulfillmentOrderId).join(',')}`)
    await tick()
    if (behaviour.release === 'fails') throw new Error('The fulfillment order is not on hold.')
    for (const { fulfillmentOrderId, holdIds } of list) {
      const order = [...shop.values()].find(item => item.fulfillmentOrders.some(fo => fo.id === fulfillmentOrderId))!
      const fo = order.fulfillmentOrders.find(item => item.id === fulfillmentOrderId)!
      fo.holds = (fo.holds ?? []).filter(hold => !holdIds.includes(hold.id))
      if (!fo.holds.length) { Object.assign(fo, { status: 'OPEN', canFulfil: true }); if (!order.fulfillmentOrders.some(item => item.status === 'ON_HOLD')) order.fulfillmentStatus = 'UNFULFILLED' }
    }
    if (behaviour.release === 'lostResponse') throw new Error('The connection was reset.')
  })
  const loadParcel = async (parcelId: string): Promise<ParcelRow | null> => {
    await tick()
    const parcel = parcels.find(item => item.id === parcelId)
    return parcel ? { ...parcel, orders: rows.filter(row => row.parcel_id === parcelId).map(row => ({ ...row })) } : null
  }
  const deps: ScanDeps = {
    readOrder: async id => { await tick(); const order = shop.get(id); if (!order) throw new OrderUnavailableError(); return structuredClone(order) }, // as Shopify: no order for the id
    fulfil, releaseHolds, updateTracking, now: () => new Date('2026-12-07T08:00:00Z'), newId: () => next('req'),
    liveSlips: async number => { await tick(); return slips.filter(row => row.strip.tracking?.number === number) },
    cancelledSlips: async number => { await tick(); return slips.filter(row => row.strip.tracking?.cancelled?.includes(number)) },
    extraSlips: async number => { await tick(); return slips.filter(row => [...(row.strip.tracking?.boxes ?? []), ...(row.strip.tracking?.resent ?? [])].some(item => item.number === number)) },
    slipsListing: async n => { await tick(); return slips.filter(row => !!row.strip.tracking?.number && row.strip.with.some(item => item.number === n)) },
    slipsByNumbers: async numbers => { await tick(); return slips.filter(row => numbers.includes(row.order_number)) },
    ridersOf: async (number, carryingOrder) => { await tick(); return slips.filter(row => { const rides = (row.strip as { ridesOn?: { number?: unknown; order?: unknown } }).ridesOn; return !!rides && (String(rides.number) === number || String(rides.order) === String(carryingOrder)) }) },
    parcelRowsOf: async orderIds => { await tick(); return rows.filter(row => orderIds.includes(row.order_id)).map(row => { const parcel = parcels.find(p => p.id === row.parcel_id)!; return { ...row, tracking_number: parcel.tracking_number, carrier: parcel.carrier } }) },
    openRowsWithNumber: async number => { await tick(); return rows.filter(row => row.status !== 'fulfilled' && parcels.find(p => p.id === row.parcel_id)?.tracking_number === number).map(row => ({ order_id: row.order_id, order_name: row.order_name, parcel_id: row.parcel_id })) },
    openParcel: async ({ number, carrier, order, by }) => {
      const rowIn = (parcelId: string) => { const mine = rows.filter(row => row.parcel_id === parcelId && row.order_id === order.id); return { parcelId, row: { ...(mine.find(row => row.status !== 'fulfilled') ?? mine[0]) } } }
      for (let attempt = 0; attempt < 2; attempt++) {
        await tick()
        const found = anchor(order.id, number)
        if (found) return rowIn(found)
        const parcel = { id: next('parcel'), tracking_number: number, carrier, carrier_source: 'auto' as const, staged_by: by, staged_at: '2026-12-07T08:00:00Z', pushed_by: null, pushed_at: null }
        parcels.push(parcel)
        await tick()
        try { insertRow(parcel.id, order); return rowIn(parcel.id) } catch { parcels.splice(parcels.indexOf(parcel), 1) }
      }
      throw new Error('This parcel could not be started. Scan again.')
    },
    addRow: async (parcelId, order) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await tick()
        const here = rows.find(row => row.parcel_id === parcelId && row.order_id === order.id)
        if (here) return { row: { ...here } }
        await tick() // the real store learns of a racing insert from the order's unique open row
        const elsewhere = open(order.id)
        if (elsewhere?.parcel_id === parcelId) continue
        if (elsewhere) return null
        try { return { row: { ...insertRow(parcelId, order) } } } catch { /* raced: read again */ }
      }
      throw new Error('could not add')
    },
    store: {
      loadParcel,
      claim: async (rowId, requestId) => {
        await tick()
        await arrive()
        const row = rows.find(item => item.id === rowId)!
        if (row.status !== 'staged' && row.status !== 'failed') return false
        Object.assign(row, { status: 'pushing', request_id: requestId }); return true
      },
      fail: async (rowId, message) => { await tick(); const row = rows.find(item => item.id === rowId)!; if (row.status === 'staged' || row.status === 'failed') Object.assign(row, { status: 'failed', error: message }) },
      finish: async (rowId, requestId, result) => {
        await tick()
        const row = rows.find(item => item.id === rowId)!
        if (row.request_id !== requestId) return
        Object.assign(row, 'fulfillmentId' in result ? { status: 'fulfilled', fulfillment_id: result.fulfillmentId, error: null } : { status: 'failed', error: result.error })
      },
      markPushed: async (parcelId, by, now) => { await tick(); Object.assign(parcels.find(p => p.id === parcelId)!, { pushed_by: by, pushed_at: now.toISOString() }) },
      record: async (parcelId, event, detail) => { await tick(); events.push({ entity_id: parcelId, event, detail }) },
    },
  }
  const gate = (n: number) => { gateSize = n }
  return { deps, shop, parcels, rows, events, calls, fulfil, releaseHolds, updateTracking, behaviour, lift, gate, insertRow, stage: (number: string, orderIds: number[]) => {
    const parcel = { id: next('parcel'), tracking_number: number, carrier: 'DTDC' as const, carrier_source: 'auto' as const, staged_by: 'op', staged_at: '2026-12-07T07:00:00Z', pushed_by: null, pushed_at: null }
    parcels.push(parcel)
    for (const n of orderIds) insertRow(parcel.id, { id: gid(n), name: `Qimati${n}` })
  } }
}
