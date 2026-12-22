import 'server-only'
import { serverEnv } from '@/lib/env'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { orderGid } from '@/lib/qc/validation'
import { normalizeTracking, resolveCarrier, trackingProblem } from './carrier'
import { StoppedOrderError, stopWords } from '@/lib/flow/owner-stop'
import { slipMarks } from './scan-slips'
import type { PushStore } from './push'
import type { ScanParcelRow } from './scan'
import type { Carrier, ParcelOrderRow, ParcelRow } from './types'

const ORDER_FIELDS = 'id,parcel_id,order_id,order_name,position,status,fulfillment_id,error,push_started_at,finished_at'
const PARCEL_FIELDS = `id,tracking_number,carrier,carrier_source,staged_by,staged_at,pushed_by,pushed_at,orders:dispatch_parcel_orders(${ORDER_FIELDS})`
export const STALE_PUSH_MS = 120_000
const READ_FAILED = 'Dispatch could not be read. Reload and try again.'
const shop = () => new ShopifyClient().config.storeDomain
const sorted = (parcel: ParcelRow): ParcelRow => ({ ...parcel, orders: [...parcel.orders].sort((a, b) => a.position - b.position) })
function orderName(value: string): string {
  const name = value.trim()
  if (!/^[\w#-]{1,40}$/.test(name)) throw new Error('That order number does not look right. Reload Dispatch.')
  return name
}

async function record(parcelId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  const { error } = await supabaseServer().from('events').insert({ entity_type: 'dispatch_parcel', entity_id: parcelId, event, detail, actor: by })
  if (error) throw new Error('The audit record could not be written.')
}
async function openRowFor(orderId: string): Promise<{ id: string; parcel_id: string; position: number; status: string } | null> {
  const { data, error } = await supabaseServer().from('dispatch_parcel_orders').select('id,parcel_id,position,status').eq('shop_domain', shop()).eq('order_id', orderId).neq('status', 'fulfilled').maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data
}
async function loadParcel(parcelId: string): Promise<ParcelRow | null> {
  const { data, error } = await supabaseServer().from('dispatch_parcels').select(PARCEL_FIELDS).eq('shop_domain', shop()).eq('id', parcelId).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data ? sorted(data as unknown as ParcelRow) : null
}
async function createParcel(order: { id: string; name: string }, fields: { tracking_number: string | null; carrier: string | null; carrier_source: 'auto' | 'manual' }, by: string): Promise<string> {
  return (await createParcelWithRow(order, fields, by, false)).id
}
/** The parcel and its first order's row; with `withRow` the row comes back with the insert, so a scan never reads it again. */
async function createParcelWithRow(order: { id: string; name: string }, fields: { tracking_number: string | null; carrier: string | null; carrier_source: 'auto' | 'manual' }, by: string, withRow = true): Promise<{ id: string; row: ParcelOrderRow | null }> {
  const db = supabaseServer()
  const parcel = await db.from('dispatch_parcels').insert({ shop_domain: shop(), ...fields, staged_by: by }).select('id').single()
  if (parcel.error || !parcel.data) throw new Error('The tracking number could not be saved. Try again.')
  const insert = db.from('dispatch_parcel_orders').insert({ parcel_id: parcel.data.id, shop_domain: shop(), order_id: order.id, order_name: order.name, position: 0 })
  const row = withRow ? await insert.select(ORDER_FIELDS).single() : await insert
  if (row.error || (withRow && !row.data)) {
    await db.from('dispatch_parcels').delete().eq('id', parcel.data.id)
    throw new Error(row.error?.code === '23505' ? `${order.name} is already staged in another parcel. Reload Dispatch.` : 'The tracking number could not be saved. Try again.')
  }
  return { id: parcel.data.id, row: (row.data ?? null) as unknown as ParcelOrderRow | null }
}
/** One order, never pushed, not being pushed. An uncertain send survives deletion in dispatch_send_attempts. */
const lone = (parcel: ParcelRow) => parcel.orders.length === 1 && !parcel.pushed_at && ['staged', 'failed'].includes(parcel.orders[0].status)
/** A pushed parcel's number is what a customer was told, so it is frozen: only a discard clears what is left. */
const frozen = (parcel: ParcelRow) => `Part of this parcel was already pushed with ${parcel.carrier} ${parcel.tracking_number}, so its number can no longer change. Discard the remaining order and stage it again.`
/** Deletes the parcel only once no order row references it any more — called after a conditional order-row delete.
 * The read is only a fast path: the foreign key is `on delete restrict`, so a row inserted after it makes the
 * delete itself fail (23503), which means "not empty after all" and leaves the parcel where it belongs. */
async function deleteParcelIfEmpty(db: ReturnType<typeof supabaseServer>, parcelId: string, failMessage: string): Promise<void> {
  const remaining = await db.from('dispatch_parcel_orders').select('id').eq('parcel_id', parcelId).limit(1)
  if (remaining.error) throw new Error(READ_FAILED)
  if (remaining.data?.length) return
  const gone = await db.from('dispatch_parcels').delete().eq('id', parcelId)
  if (gone.error && gone.error.code !== '23503') throw new Error(failMessage)
}
/** View only: a push that died mid-way (Loupe restarted) reads as failed, so the operator can select and push it again. `claim` accepts the same rows. */
const presentStale = (parcel: ParcelRow, now: number): ParcelRow => ({ ...parcel, orders: parcel.orders.map(item => item.status === 'pushing' && item.push_started_at && now - Date.parse(item.push_started_at) > STALE_PUSH_MS
  ? { ...item, status: 'failed' as const, error: 'The last push was interrupted. Push again; Loupe re-checks Shopify first.' } : item) })

/** Open parcels (any order not yet fulfilled, however old) and parcels pushed in the last `days`. */
export async function listParcels(days = 30): Promise<{ open: ParcelRow[]; recent: ParcelRow[] }> {
  const db = supabaseServer()
  const pending = await db.from('dispatch_parcel_orders').select('parcel_id').eq('shop_domain', shop()).neq('status', 'fulfilled').limit(1000)
  if (pending.error) throw new Error(READ_FAILED)
  const openIds = [...new Set((pending.data ?? []).map(item => item.parcel_id as string))]
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const [open, recent] = await Promise.all([
    openIds.length ? db.from('dispatch_parcels').select(PARCEL_FIELDS).in('id', openIds) : Promise.resolve({ data: [] as unknown[], error: null }),
    db.from('dispatch_parcels').select(PARCEL_FIELDS).eq('shop_domain', shop()).gte('pushed_at', since).order('pushed_at', { ascending: false }).limit(300),
  ])
  if (open.error || recent.error) throw new Error(READ_FAILED)
  const now = Date.now()
  return { open: (open.data as unknown as ParcelRow[]).map(parcel => presentStale(sorted(parcel), now)), recent: (recent.data as unknown as ParcelRow[]).map(sorted) }
}

async function checkStops(ids: string[]) {
  for (const mark of (await slipMarks(ids)).values()) if (mark.stop) throw new StoppedOrderError(mark.stop)
}

export interface StageInput { orderId: string; orderName: string; tracking: string; carrier?: string; by: string }
/** Saves the number (and carrier) typed against an order. The edit applies to the order's whole parcel. */
export async function stageTracking(input: StageInput): Promise<void> {
  const tracking = normalizeTracking(input.tracking)
  const problem = tracking && trackingProblem(tracking)
  if (problem && !serverEnv.ownerCancel) throw new Error(problem)
  const order = { id: orderGid(input.orderId), name: orderName(input.orderName) }
  const row = await openRowFor(order.id)
  const parcel = row ? await loadParcel(row.parcel_id) : null
  if (serverEnv.ownerCancel && (tracking || (!parcel?.tracking_number && input.carrier))) await checkStops(parcel ? parcel.orders.map(item => item.order_id) : [order.id])
  if (problem) throw new Error(problem)
  if (parcel?.orders.some(item => item.status === 'pushing')) throw new Error('This parcel is being pushed. Wait for it to finish.')
  if (parcel?.pushed_at) throw new Error(frozen(parcel))
  const next = resolveCarrier(parcel ? { carrier: parcel.carrier, source: parcel.carrier_source } : null, tracking, input.carrier)
  const fields = { tracking_number: tracking || null, carrier: next.carrier, carrier_source: next.source }
  const db = supabaseServer()
  let parcelId = parcel?.id ?? null
  if (!parcel) {
    if (!tracking && next.source === 'auto') return
    parcelId = await createParcel(order, fields, input.by)
  } else if (!tracking && (next.source === 'auto' || parcel.tracking_number) && lone(parcel)) {
    // Emptying a number the row had removes a lone row whatever the courier source; a courier picked before any number
    // was typed is someone mid-entry and stays (F3, 8 Dec).
    const openOrder = parcel.orders[0]
    const gone = await db.from('dispatch_parcel_orders').delete().eq('id', openOrder.id).in('status', ['staged', 'failed']).select('id')
    if (gone.error) throw new Error('The tracking number could not be cleared. Try again.')
    if (!gone.data?.length) throw new Error('This parcel is being pushed. Wait for it to finish.')
    await deleteParcelIfEmpty(db, parcel.id, 'The tracking number could not be cleared. Try again.')
    if (parcel.tracking_number) await record(parcel.id, 'dispatch.unstaged', { order: order.name, tracking: parcel.tracking_number }, input.by)
    return
  } else {
    // ponytail: read-then-act. An edit racing a push can still be accepted and is then superseded by the number markPushed re-asserts at the end of that push; its dispatch.staged event is the trace. Upgrade path: a pushing_since lock column on dispatch_parcels set by one conditional update, if such an edit should be refused outright.
    const saved = await db.from('dispatch_parcels').update(fields).eq('id', parcel.id).is('pushed_at', null).select('id')
    if (saved.error) throw new Error('The tracking number could not be saved. Try again.')
    if (!saved.data?.length) throw new Error(frozen(parcel))
    if (!tracking && parcel.tracking_number) await record(parcel.id, 'dispatch.unstaged', { order: order.name, tracking: parcel.tracking_number }, input.by)
  }
  if (tracking) await record(parcelId, 'dispatch.staged', { order: order.name, tracking, carrier: next.carrier, carrier_source: next.source }, input.by)
}

export interface GroupInput { primaryOrderId: string; primaryOrderName: string; orderId: string; orderName: string; by: string }
/** Adds `orderId` to the parcel of `primaryOrderId`, creating that parcel (without a number yet) when needed. */
export async function groupOrder(input: GroupInput): Promise<void> {
  const primary = { id: orderGid(input.primaryOrderId), name: orderName(input.primaryOrderName) }
  const child = { id: orderGid(input.orderId), name: orderName(input.orderName) }
  if (primary.id === child.id) throw new Error('An order cannot be grouped with itself.')
  const db = supabaseServer()
  const primaryRow = await openRowFor(primary.id)
  if (serverEnv.ownerCancel && !primaryRow) await checkStops([primary.id, child.id])
  const parcelId = primaryRow?.parcel_id ?? await createParcel(primary, { tracking_number: null, carrier: null, carrier_source: 'auto' }, input.by)
  const parcel = await loadParcel(parcelId)
  if (!parcel) throw new Error(READ_FAILED)
  if (serverEnv.ownerCancel && primaryRow) await checkStops([...parcel.orders.map(item => item.order_id), child.id])
  if (parcel.orders.some(item => item.status === 'pushing')) throw new Error('This parcel is being pushed. Wait for it to finish.')
  if (parcel.pushed_at) throw new Error('That parcel was already pushed. Stage this order on its own.')
  const childRow = await openRowFor(child.id)
  if (childRow?.parcel_id === parcelId) return
  let absorbed: { parcelId: string; tracking: string | null } | null = null
  if (childRow) {
    const other = await loadParcel(childRow.parcel_id)
    if (!other || !lone(other)) throw new Error(`${child.name} is already in another parcel. Remove it there first.`)
    const gone = await db.from('dispatch_parcel_orders').delete().eq('id', other.orders[0].id).in('status', ['staged', 'failed']).select('id')
    if (gone.error) throw new Error(`${child.name} could not be moved. Try again.`)
    if (!gone.data?.length) throw new Error(`${child.name} is being pushed. Wait for it to finish.`)
    await deleteParcelIfEmpty(db, other.id, `${child.name} could not be moved. Try again.`)
    absorbed = { parcelId: other.id, tracking: other.tracking_number }
  }
  const position = Math.max(...parcel.orders.map(item => item.position)) + 1
  const added = await db.from('dispatch_parcel_orders').insert({ parcel_id: parcelId, shop_domain: shop(), order_id: child.id, order_name: child.name, position })
  if (added.error) {
    if (absorbed?.tracking) await record(absorbed.parcelId, 'dispatch.unstaged', { order: child.name, tracking: absorbed.tracking }, input.by)
    throw new Error(added.error.code === '23505' ? `${child.name} was just added elsewhere. Reload Dispatch.` : `${child.name} could not be added. Try again.`)
  }
  await record(parcelId, 'dispatch.grouped', { parcel_of: primary.name, added: child.name, absorbed_tracking: absorbed?.tracking ?? null }, input.by)
}

/** Removes an added order that has not been fulfilled; it returns to the main list. */
export async function ungroupOrder(input: { orderId: string; by: string }): Promise<void> {
  const row = await openRowFor(orderGid(input.orderId))
  if (!row || row.position === 0) throw new Error('Only an added order can be removed from a parcel.')
  if (row.status === 'pushing') throw new Error('This order is being pushed. Wait for it to finish.')
  const gone = await supabaseServer().from('dispatch_parcel_orders').delete().eq('id', row.id).in('status', ['staged', 'failed']).select('id')
  if (gone.error) throw new Error('The order could not be removed. Try again.')
  if (!gone.data?.length) throw new Error('This order is being pushed. Wait for it to finish.')
  await record(row.parcel_id, 'dispatch.ungrouped', { order_id: input.orderId }, input.by)
}

/** Drops staged work for orders that left the list. History (a fulfilled order) is never deleted. */
export async function discardParcel(input: { parcelId: string; by: string }): Promise<void> {
  const parcel = await loadParcel(input.parcelId)
  if (!parcel) return
  if (parcel.orders.some(item => item.status === 'pushing')) throw new Error('This parcel is being pushed. Wait for it to finish.')
  const db = supabaseServer()
  const open = parcel.orders.filter(item => item.status !== 'fulfilled')
  if (open.length) {
    const gone = await db.from('dispatch_parcel_orders').delete().eq('parcel_id', parcel.id).in('status', ['staged', 'failed']).select('id')
    if (gone.error) throw new Error('The parcel could not be discarded. Try again.')
    if (!gone.data?.length) throw new Error('This parcel is being pushed. Wait for it to finish.')
  }
  await deleteParcelIfEmpty(db, parcel.id, 'The parcel could not be discarded. Try again.')
  await record(parcel.id, 'dispatch.discarded', { orders: open.map(item => item.order_name) }, input.by)
}

/** Scan to fulfil (D191). Every row of these orders, any status, whole (so a scan sends from it without reading it again),
 * with its parcel's number and carrier. */
export async function parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]> {
  if (!orderIds.length) return []
  const { data, error } = await supabaseServer().from('dispatch_parcel_orders').select(`${ORDER_FIELDS},parcel:dispatch_parcels(tracking_number,carrier)`).eq('shop_domain', shop()).in('order_id', [...orderIds])
  if (error) throw new Error(READ_FAILED)
  return ((data ?? []) as unknown as (ParcelOrderRow & { parcel: { tracking_number: string | null; carrier: string | null } | null })[])
    .map(({ parcel, ...row }) => ({ ...row, tracking_number: parcel?.tracking_number ?? null, carrier: parcel?.carrier ?? null }))
}
/** Every open row in any parcel carrying this number (D191): a number typed by hand against another order. Two plain
 * reads rather than a filter on an embedded table. */
export async function openRowsWithNumber(number: string): Promise<{ order_id: string; order_name: string; parcel_id: string }[]> {
  if (!number) return []
  const db = supabaseServer()
  const parcels = await db.from('dispatch_parcels').select('id').eq('shop_domain', shop()).eq('tracking_number', number).limit(50)
  if (parcels.error) throw new Error(READ_FAILED)
  const ids = (parcels.data ?? []).map(row => row.id as string)
  if (!ids.length) return []
  const rows = await db.from('dispatch_parcel_orders').select('order_id,order_name,parcel_id').in('parcel_id', ids).neq('status', 'fulfilled')
  if (rows.error) throw new Error(READ_FAILED)
  return (rows.data ?? []) as { order_id: string; order_name: string; parcel_id: string }[]
}
const logged = (work: Promise<void>) => work.catch(cause => console.error('dispatch audit write failed', cause))
/** The carrying order's parcel for this number and its row there, created now: the scan calls this only when it found no
 * row of the order with this number a moment ago. Its history row is written alongside; the scan awaits `recorded` before
 * it answers. Two scans creating it at once meet at the order's unique open row: the loser's empty parcel is deleted by
 * createParcel and it adopts the winner's. */
export async function openScanParcel(input: { number: string; carrier: Carrier; order: { id: string; name: string }; by: string }): Promise<{ parcelId: string; row: ParcelOrderRow; recorded: Promise<void> }> {
  try {
    const { id, row } = await createParcelWithRow(input.order, { tracking_number: input.number, carrier: input.carrier, carrier_source: 'auto' }, input.by)
    return { parcelId: id, row: row!, recorded: logged(record(id, 'dispatch.staged', { origin: 'scan', order: input.order.name, tracking: input.number, carrier: input.carrier, carrier_source: 'auto' }, input.by)) }
  } catch (cause) {
    const mine = (await parcelRowsOf([input.order.id])).filter(row => row.tracking_number === input.number)
    const found = mine.find(row => row.status !== 'fulfilled') ?? mine[0]
    if (found) return { parcelId: found.parcel_id, row: found, recorded: Promise.resolve() }
    throw cause
  }
}
/** The order's row in this parcel, open first, whatever its status (another scan may have just added or sent it: the scan
 * then checks Shopify, as before); else a new row after the parcel's last one (`unique (parcel_id, position)`: the
 * parcel's own rows decide, not the scan's orders). Null when the order is open in another parcel. A unique violation
 * (another scan's row for this order, or a place just taken) reads the parcel again, once. The history row is written
 * alongside (`recorded`). */
export async function addScanRow(parcelId: string, order: { id: string; name: string }, by: string, at: { parcelOf: string; tracking: string }): Promise<{ row: ParcelOrderRow; recorded: Promise<void> } | null> {
  const db = supabaseServer()
  for (let attempt = 0; attempt < 2; attempt++) {
    const parcel = await db.from('dispatch_parcel_orders').select(ORDER_FIELDS).eq('shop_domain', shop()).eq('parcel_id', parcelId)
    if (parcel.error) throw new Error(READ_FAILED)
    const rows = (parcel.data ?? []) as unknown as ParcelOrderRow[], mine = rows.filter(row => row.order_id === order.id)
    const here = mine.find(row => row.status !== 'fulfilled') ?? mine[0]
    if (here) return { row: here, recorded: Promise.resolve() }
    const position = Math.max(-1, ...rows.map(row => row.position)) + 1
    const added = await db.from('dispatch_parcel_orders').insert({ parcel_id: parcelId, shop_domain: shop(), order_id: order.id, order_name: order.name, position }).select(ORDER_FIELDS).single()
    if (!added.error && added.data) return { row: added.data as unknown as ParcelOrderRow, recorded: logged(record(parcelId, 'dispatch.grouped', { origin: 'scan', parcel_of: at.parcelOf, added: order.name, tracking: at.tracking }, by)) }
    if (added.error?.code !== '23505') throw new Error(`${order.name} could not be added to the parcel. Try again.`)
    // Open in another parcel: the scan says so. Otherwise another scan just took this order's row or this place: read again.
    const open = await openRowFor(order.id)
    if (open && open.parcel_id !== parcelId) return null
  }
  throw new Error(`${order.name} could not be added to the parcel. Try again.`)
}

export function supabasePushStore(): PushStore {
  const db = supabaseServer()
  const finishAttempt = async (row: string, request: string, fulfillment: string | null) => {
    const { error } = await db.rpc('flow_finish_tracking', { p_shop: shop(), p_row: row, p_request: request, p_fulfillment: fulfillment })
    if (error) throw new Error('The push result could not be saved. Reload Dispatch.')
  }
  return {
    loadParcel, record,
    claimTracking: !serverEnv.ownerCancel ? undefined : async ({ item, requestId, now, number, carrier, boxes, source, members }) => {
      const { data, error } = await db.rpc('flow_claim_tracking', { p_shop: shop(), p_row: item?.id ?? null, p_request: requestId, p_members: members,
        p_now: now.toISOString(), p_order_id: item?.order_id ?? source, p_source: source ?? null, p_number: number, p_carrier: carrier, p_boxes: [...boxes] })
      if (!error && (data === 'claimed' || data === 'busy')) return data
      if (!error && data === 'blocked') return { blocked: 'This booking was cancelled or changed. Do not send this parcel. Check Dispatch.' }
      const stopped = !error && typeof data === 'string' && /^(stop|label|pickup):(\d+):(?:(\d+):)?(.+)$/.exec(data)
      if (stopped) return { blocked: stopWords(Number(stopped[2]), stopped[4], stopped[1] === 'label', Number(stopped[3] ?? 0), stopped[1] === 'pickup') }
      // No mutation follows an unconfirmed claim. If the RPC committed, release just that request.
      if (item && requestId) await finishAttempt(item.id, requestId, null)
      throw new Error('The push could not be started. Try again.')
    },
    async claim(rowId, requestId, now) {
      const stale = new Date(now.getTime() - STALE_PUSH_MS).toISOString()
      const { data, error } = await db.from('dispatch_parcel_orders').update({ status: 'pushing', request_id: requestId, push_started_at: now.toISOString(), error: null })
        .eq('id', rowId).or(`status.in.(staged,failed),and(status.eq.pushing,push_started_at.lt."${stale}")`).select('id').maybeSingle()
      if (error) throw new Error('The push could not be started. Try again.')
      return !!data
    },
    async fail(rowId, message) {
      const { error } = await db.from('dispatch_parcel_orders').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', rowId).in('status', ['staged', 'failed'])
      if (error) throw new Error('The refusal could not be saved. Reload Dispatch.')
    },
    async finish(rowId, requestId, result, now) {
      if (serverEnv.ownerCancel && 'fulfillmentId' in result) return finishAttempt(rowId, requestId, result.fulfillmentId)
      const values = 'fulfillmentId' in result ? { status: 'fulfilled', fulfillment_id: result.fulfillmentId, error: null } : { status: 'failed', error: result.error.slice(0, 500) }
      const { error } = await db.from('dispatch_parcel_orders').update({ ...values, finished_at: now.toISOString() }).eq('id', rowId).eq('request_id', requestId)
      if (error) throw new Error('The push result could not be saved. Reload Dispatch; the Shopify order is the truth.')
    },
    async markPushed(parcelId, by, now, sent) {
      // Re-asserts what was actually sent, so an edit that raced this push is superseded rather than left as history.
      const { error } = await db.from('dispatch_parcels').update({ tracking_number: sent.number, carrier: sent.carrier, pushed_by: by, pushed_at: now.toISOString() }).eq('id', parcelId)
      if (error) throw new Error('The push time could not be saved.')
    },
  }
}

/** Every order Loupe put on this number (a club's orders share one). */
export async function ordersWith(number: string): Promise<{ order_id: string; order_name: string }[]> {
  const db = supabaseServer(), failed = 'Dispatch could not be read. Reload and try again.'
  const parcels = await db.from('dispatch_parcels').select('id').eq('shop_domain', shop()).eq('tracking_number', number).limit(50)
  if (parcels.error) throw new Error(failed)
  const ids = (parcels.data ?? []).map(row => row.id as string)
  if (!ids.length) return []
  const rows = await db.from('dispatch_parcel_orders').select('order_id,order_name').in('parcel_id', ids)
  if (rows.error) throw new Error(failed)
  return (rows.data ?? []) as { order_id: string; order_name: string }[]
}
