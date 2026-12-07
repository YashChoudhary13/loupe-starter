import 'server-only'
import { requestCancel } from '@/lib/flow/cancels'
import { queuePage, recordPage, type SlipPage } from '@/lib/flow/pages'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { HEALTHY, type CourierHealth, type PrintStore, type StoredRow } from './print'
import type { Progress, SlipBatchRow, SlipPrintRow, SlipStrip } from './types'

const ROW_FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at'
/** slip_pages points at slip_batches and at slip_prints, so the batch's own rows are named by their key (D192). */
const BATCH_FIELDS = `id,printed_by,printed_at,order_count,from_number,rows:slip_prints!slip_prints_batch_id_fkey(${ROW_FIELDS}),pages:slip_pages!slip_pages_batch_id_fkey(id,order_id,order_number,kind,detail,booked_number,printed_at)`
const READ_FAILED = 'Printed slips could not be read. Reload and try again.'
const shop = () => new ShopifyClient().config.storeDomain
const db = () => supabaseServer()
const sorted = (batch: SlipBatchRow): SlipBatchRow => ({ ...batch, rows: [...batch.rows].sort((a, b) => a.order_number - b.order_number), pages: [...(batch.pages ?? [])].sort((a, b) => a.order_number - b.order_number) })
const chunks = <T>(items: readonly T[], size = 200): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size))

export async function printedOrderIds(ids: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>()
  for (const part of chunks(ids)) {
    const { data, error } = await db().from('slip_prints').select('order_id').eq('shop_domain', shop()).in('order_id', part)
    if (error) throw new Error(READ_FAILED)
    for (const row of data ?? []) found.add(row.order_id as string)
  }
  return found
}
export async function createBatch(input: { by: string; fromNumber: number | null }): Promise<string> {
  const { data, error } = await db().from('slip_batches').insert({ shop_domain: shop(), printed_by: input.by, from_number: input.fromNumber }).select('id').single()
  if (error || !data) throw new Error('The print could not be recorded, so nothing was printed. Try again.')
  return data.id as string
}
export async function finishBatch(batchId: string, orderCount: number): Promise<void> {
  const { error } = await db().from('slip_batches').update({ order_count: orderCount }).eq('id', batchId)
  if (error) console.error('slip batch count not saved', error.message)
}
/** One order's In-progress result (D192: keyed by the order; its page may print in a later batch than its row). */
export async function setProgress(orderId: string, progress: Progress, progressError: string | null): Promise<void> {
  const { error } = await db().from('slip_prints').update({ progress, progress_error: progressError }).eq('shop_domain', shop()).eq('order_id', orderId)
  if (error) console.error('slip progress not saved', error.message)
}
export async function record(batchId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  const { error } = await db().from('events').insert({ entity_type: 'slip_batch', entity_id: batchId, event, detail, actor: by })
  if (error) console.error('slip audit record not written', error.message)
}
export async function listBatches(limit: number): Promise<SlipBatchRow[]> {
  // A request whose every page went red records no batch; one that only queued new rows has a batch with no pages and no paper.
  const { data, error } = await db().from('slip_batches').select(BATCH_FIELDS).eq('shop_domain', shop()).order('printed_at', { ascending: false }).limit(limit * 2)
  if (error) throw new Error(READ_FAILED)
  return ((data ?? []) as unknown as SlipBatchRow[]).map(sorted).filter(batch => batch.order_count > 0 || batch.rows.some(row => row.mark === 'BASELINE')).slice(0, limit)
}
export async function loadBatch(batchId: string): Promise<SlipBatchRow | null> {
  const { data, error } = await db().from('slip_batches').select(BATCH_FIELDS).eq('shop_domain', shop()).eq('id', batchId).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data ? sorted(data as unknown as SlipBatchRow) : null
}
/** The stored slip row of one order number, for a one-order reprint (D181). */
export async function loadRowByNumber(orderNumber: number): Promise<SlipPrintRow | null> {
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).eq('order_number', orderNumber).order('printed_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return (data as unknown as SlipPrintRow | null) ?? null
}
/** The stored slip rows of these order numbers (D184): what numbers a customer's older orders carry. */
export async function loadRowsByNumbers(orderNumbers: readonly number[]): Promise<SlipPrintRow[]> {
  if (!orderNumbers.length) return []
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).in('order_number', [...orderNumbers])
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as SlipPrintRow[]
}
/** Slip rows of these orders, each with when its first slip printed: the `slip` page's time; null while it has not
 * printed; a row from before D192 (no pages) its own printed_at. */
export async function rowsOf(orderIds: readonly string[]): Promise<StoredRow[]> {
  const out: StoredRow[] = []
  for (const part of chunks([...new Set(orderIds)])) {
    const [rows, pages] = await Promise.all([
      db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).in('order_id', part),
      db().from('slip_pages').select('order_id,state,printed_at').eq('shop_domain', shop()).eq('kind', 'slip').in('order_id', part),
    ])
    if (rows.error || pages.error) throw new Error(READ_FAILED)
    const first = new Map(((pages.data ?? []) as { order_id: string; state: string; printed_at: string | null }[]).map(page => [page.order_id, page.state === 'printed' ? page.printed_at : null]))
    for (const row of (rows.data ?? []) as unknown as SlipPrintRow[]) out.push({ ...row, firstPrinted: first.has(row.order_id) ? first.get(row.order_id) ?? null : row.printed_at })
  }
  return out
}
/** Scan to fulfil (D191): slip rows whose live DTDC number is this one. A jsonb path filter, proven on the twin's PostgREST.
 * ponytail: no index on the path; slip_prints grows by ~100 rows a day, add an expression index if a scan ever feels slow. */
export async function liveSlips(number: string): Promise<SlipPrintRow[]> {
  if (!number) return [] // a slip without a booking stores number '' — an empty scan must never match those rows
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).eq('strip->tracking->>number', number).limit(5)
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as SlipPrintRow[]
}
/** Slip rows that list this number among the numbers cancelled on them (`strip @> {"tracking":{"cancelled":[n]}}`). */
export async function cancelledSlips(number: string): Promise<SlipPrintRow[]> {
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).contains('strip', { tracking: { cancelled: [number] } }).limit(5)
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as SlipPrintRow[]
}
/** Slip rows holding a live number whose `with` lists this order number: the parcel an order travels in. */
export async function slipsListing(orderNumber: number): Promise<SlipPrintRow[]> {
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).contains('strip', { with: [{ number: orderNumber }] }).neq('strip->tracking->>number', '').limit(5)
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as SlipPrintRow[]
}

const rpcStrip = async (fn: string, args: Record<string, unknown>): Promise<SlipStrip | null> => {
  const { data, error } = await db().rpc(fn, { p_shop: shop(), ...args })
  if (error) throw new Error(`The slip could not be updated (${fn}). Try again.`)
  return (data as SlipStrip | null) ?? null
}
/** The print queue in Supabase (D192): the SQL functions of 20261207110000_order_flow_queue.sql and plain single-row writes. */
export function supabasePrintStore(): PrintStore {
  return {
    printedOrderIds, createBatch, finishBatch, setProgress, record, rows: rowsOf, requestCancel, queuePage,
    claimNew: async (batchId, rows, by) => {
      if (!rows.length) return new Set()
      const { data, error } = await db().rpc('slip_claim', { p_shop: shop(), p_batch: batchId, p_by: by, p_rows: rows.map(row => ({ order_id: row.orderId, order_name: row.orderName, order_number: row.orderNumber, mark: row.mark, strip: row.strip, window_day: row.windowDay })) })
      if (error) throw new Error('The printed orders could not be recorded, so nothing was printed. Try again.')
      return new Set((data ?? []) as string[])
    },
    claimDue: async token => {
      const { data, error } = await db().rpc('slip_claim_due', { p_shop: shop(), p_token: token })
      if (error) throw new Error('The pages waiting to print could not be read. Try again.')
      return (data ?? []) as SlipPage[]
    },
    markPage: async (pageId, token, fields) => {
      const { data, error } = await db().from('slip_pages').update(fields).eq('id', pageId).eq('claim_token', token).select('id')
      if (error) throw new Error('The page could not be updated. Try again.')
      return (data ?? []).length === 1
    },
    setTracking: (orderId, tracking) => rpcStrip('flow_set_tracking', { p_order_id: orderId, p_tracking: tracking }),
    patchStrip: (orderId, patch) => rpcStrip('flow_patch_strip', { p_order_id: orderId, p_patch: patch }),
    moveRiders: async (on, number, courier) => {
      const { error } = await db().rpc('flow_move_riders', { p_shop: shop(), p_on: on, p_number: number, p_courier: courier })
      if (error) throw new Error('The orders riding on this parcel could not be moved to its new number.')
    },
    settle: async (page, token, outcome) => {
      const fields = outcome.state === 'printed' ? { state: 'printed', batch_id: outcome.batchId, printed_by: outcome.by, printed_at: new Date().toISOString() }
        : outcome.state === 'red' ? { state: 'red', red_kind: outcome.kind, red_reason: outcome.reason, red_code: outcome.code, next_try_at: outcome.nextTryAt, red_since: outcome.redSince, booking_ref: outcome.bookingRef }
          : outcome.state === 'question' ? { state: 'question', detail: outcome.detail }
            : { state: 'dropped', dropped_reason: outcome.reason.slice(0, 300), next_try_at: null }
      const { data, error } = await db().from('slip_pages').update({ ...fields, claim_token: null }).eq('id', page.id).eq('claim_token', token).select('id')
      if (error) { console.error('slip page not settled', page.id, error.message); return false }
      if ((data ?? []).length !== 1) return false
      // A page red again for the same reason is no new state: the request's slips.printed event holds the try.
      if (!(outcome.state === 'red' && page.red_kind === outcome.kind && page.red_code === outcome.code)) {
        await recordPage(page.id, `page.${outcome.state}`, { order: page.order_number, kind: page.kind, ...(outcome.state === 'red' ? { red: outcome.kind, code: outcome.code, reason: outcome.reason } : outcome.state === 'dropped' ? { reason: outcome.reason } : outcome.state === 'printed' ? { batch: outcome.batchId } : { older: outcome.detail.older ?? null }) }, outcome.state === 'printed' ? outcome.by : 'loupe')
      }
      return true
    },
    setPrinted: async (orderId, fields) => {
      const { error } = await db().from('slip_prints').update({ mark: fields.mark, lines: fields.lines, address_key: fields.addressKey, ...(fields.heldAt ? { held_at: fields.heldAt } : {}) }).eq('shop_domain', shop()).eq('order_id', orderId)
      if (error) console.error('slip row not updated after print', orderId, error.message)
    },
    health: async id => {
      const { data, error } = await db().from('order_flow_state').select('value').eq('shop_domain', shop()).eq('key', `courier:${id}`).maybeSingle()
      if (error) throw new Error('Courier health could not be read.')
      return { ...HEALTHY, ...((data?.value ?? {}) as Partial<CourierHealth>) }
    },
    saveHealth: async (id, health) => {
      const { error } = await db().from('order_flow_state').upsert({ shop_domain: shop(), key: `courier:${id}`, value: health, updated_at: new Date().toISOString() }, { onConflict: 'shop_domain,key' })
      if (error) throw new Error('Courier health could not be saved.')
    },
  }
}
export type { SlipPrintRow }
