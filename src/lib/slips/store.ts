import 'server-only'
import type { LinedSlipRow } from '@/lib/dispatch/scan-plan'
import { ridersOf } from '@/lib/dispatch/scan-slips'
import { keepPicked, requestCancel } from '@/lib/flow/cancels'
import { liveNumbers } from '@/lib/flow/numbers'
import { serverEnv } from '@/lib/env'
import { followPage, queuePage, recordPage, type SlipPage } from '@/lib/flow/pages'
import type { PageDetail } from '@/lib/flow/types'
import { paperWatchOn } from '@/lib/print-relay/client'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { bookedOf, firstPrintedOf, HEALTHY, paperNumberOf, type CourierHealth, type PrintStore, type StoredRow } from './print'
import type { Hand, Paper, Progress, SlipBatchRow, SlipPrintRow, SlipStrip } from './types'

const ROW_FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at'
/** ED2 (lead): a row as the doors read it, with the lines its last first slip or Order edited page stored. */
const LINED_FIELDS = `${ROW_FIELDS},lines`
/** slip_pages points at slip_batches and at slip_prints, so the batch's own rows are named by their key (D192). */
const BATCH_FIELDS = `id,printed_by,printed_at,order_count,from_number,acked_at,rows:slip_prints!slip_prints_batch_id_fkey(${ROW_FIELDS}),pages:slip_pages!slip_pages_batch_id_fkey(id,order_id,order_number,kind,detail,booked_number,printed_at,printed_mark)`
const READ_FAILED = 'Printed slips could not be read. Reload and try again.'
/** D212: the hand-off and the printer's word, read only with the paper watch on (a server before its migration reads as before). */
const PAPER_FIELDS = 'handed_at,handed_count,hands,paper,left_out'
const batchFields = () => (paperWatchOn() ? `${BATCH_FIELDS},${PAPER_FIELDS}` : BATCH_FIELDS)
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
export async function closeBatch(batchId: string): Promise<void> {
  const { error } = await db().from('slip_batches').update({ finished_at: new Date().toISOString() }).eq('shop_domain', shop()).eq('id', batchId)
  if (error) console.error('slip batch not closed', error.message) // it is offered after 10 minutes instead
}
export async function createBatch(input: { by: string; fromNumber: number | null }): Promise<string> {
  // acked_at null: not on paper until the page acknowledges it (point 37; the column's default is for older Loupe builds).
  const { data, error } = await db().from('slip_batches').insert({ shop_domain: shop(), printed_by: input.by, from_number: input.fromNumber, acked_at: null }).select('id').single()
  if (error || !data) throw new Error('The print could not be recorded, so nothing was printed. Try again.')
  return data.id as string
}
/** One order's In-progress result (D192: keyed by the order; its page may print in a later batch than its row). */
export async function setProgress(orderId: string, progress: Progress, progressError: string | null): Promise<void> {
  const write = db().from('slip_prints').update({ progress, progress_error: progressError }).eq('shop_domain', shop()).eq('order_id', orderId)
  const { error } = await (serverEnv.ownerCancel ? write.is('strip->ownerCancel', null) : write)
  if (error) console.error('slip progress not saved', error.message)
}
export async function record(batchId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  const { error } = await db().from('events').insert({ entity_type: 'slip_batch', entity_id: batchId, event, detail, actor: by })
  if (error) console.error('slip audit record not written', error.message)
}
export async function listBatches(limit: number): Promise<SlipBatchRow[]> {
  // A batch counts its printed pages as they settle (a trigger); one whose every page went red has none and no paper. Only
  // batches with slips, or with a "from" number (baseline rows), are read, so a day of red requests never hides the list.
  const { data, error } = await db().from('slip_batches').select(batchFields()).eq('shop_domain', shop()).or('order_count.gt.0,from_number.not.is.null').order('printed_at', { ascending: false }).limit(limit * 2)
  if (error) throw new Error(READ_FAILED)
  return ((data ?? []) as unknown as SlipBatchRow[]).map(sorted).filter(batch => batch.order_count > 0 || batch.rows.some(row => row.mark === 'BASELINE')).slice(0, limit)
}
export async function loadBatch(batchId: string): Promise<SlipBatchRow | null> {
  // D212: the reprint guard, the confirmation's left-out orders and the closed answer read the paper columns from here.
  const { data, error } = await db().from('slip_batches').select(batchFields()).eq('shop_domain', shop()).eq('id', batchId).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data ? sorted(data as unknown as SlipBatchRow) : null
}
/** Point 37: the page handed this batch's document to the browser's print. The first acknowledgement stands. */
export async function ackBatch(batchId: string, by: string): Promise<boolean> {
  const { data, error } = await db().from('slip_batches').update({ acked_at: new Date().toISOString() }).eq('shop_domain', shop()).eq('id', batchId).is('acked_at', null).select('id')
  if (error) throw new Error('The print could not be acknowledged.')
  if ((data ?? []).length) await record(batchId, 'slips.acked', {}, by)
  return (data ?? []).length === 1
}
/** D212: the page handed this batch to the browser's print (paper watch on): `slip_hand` records the hand-off once per
 * hand-off id however often its acknowledgement lands, dated at its own moment, with whether the office PC's page sent it
 * and whether the watcher was seen not alive then. The count, or null when the batch is on paper already or unknown. */
export async function handBatch(batchId: string, hand: { id: string; at: Date; office: boolean; blind: boolean }): Promise<number | null> {
  const { data, error } = await db().rpc('slip_hand', { p_shop: shop(), p_batch: batchId, p_hand: hand.id, p_at: hand.at.toISOString(), p_office: hand.office, p_blind: hand.blind })
  if (error) throw new Error('The hand-off to the printer could not be recorded.')
  return typeof data === 'number' ? data : null
}
/** What a confirmation stores on each order it is about to mark, in the statement that puts the batch on paper: if Loupe
 * stops before the marks, these show under the batch's Retry marking (lead's ruling 8). */
export const PENDING_MARK = 'Not marked yet: its paper came out and Loupe stopped before marking it In progress. Press Retry marking.'
/** D212: on paper (`slip_confirm`): the batch acknowledged and these orders stored as pending marks, in one statement; false
 * when it was settled already, so two confirmations at once mark once. */
export async function claimPaper(batchId: string, orderIds: readonly string[], by: string): Promise<boolean> {
  const { data, error } = await db().rpc('slip_confirm', { p_shop: shop(), p_batch: batchId, p_orders: [...orderIds], p_reason: PENDING_MARK })
  if (error) throw new Error('The print could not be acknowledged.')
  if (data === true) await record(batchId, 'slips.acked', {}, by)
  return data === true
}
/** The pending marks the confirmation did not need after all (a held order, nothing OPEN): back to not needed. */
export async function clearPending(orderIds: readonly string[]): Promise<void> {
  if (!orderIds.length) return
  const { error } = await db().from('slip_prints').update({ progress: 'not_needed', progress_error: null }).eq('shop_domain', shop()).in('order_id', [...orderIds]).eq('progress', 'failed').eq('progress_error', PENDING_MARK)
  if (error) console.error('pending marks not cleared', error.message) // they show under Retry marking, which settles them
}
/** The pages that make an order's slip (a first slip and the pages that replace it); an add-on (Order edited, box, re-send)
 * leaves the slip as it is (the same kinds as `waitingOrders`). */
const SLIP_KINDS = ['slip', 'released', 'address', 'club', 'courier']
/** D212: where this order's slip stands: the latest printed page that makes its slip, in a batch: `on` paper (acknowledged,
 * not closed), `closed` with no paper, or `not yet` confirmed. `on` for a slip printed in no batch, or before D192. */
export async function slipPaper(orderId: string): Promise<'on' | 'closed' | 'not yet'> {
  const { data, error } = await db().from('slip_pages').select('batch:slip_batches!slip_pages_batch_id_fkey(acked_at,paper)').eq('shop_domain', shop()).eq('order_id', orderId).eq('state', 'printed')
    .in('kind', SLIP_KINDS).not('batch_id', 'is', null).order('printed_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  const batch = (data as { batch: { acked_at: string | null; paper: Paper | null } | null } | null)?.batch
  return !data ? 'on' : batch?.paper?.state === 'closed' ? 'closed' : batch?.acked_at ? 'on' : 'not yet'
}
export const slipOnPaper = async (orderId: string): Promise<boolean> => (await slipPaper(orderId)) === 'on'
/** D212: a reprint document of this batch left these orders out (`slip_left_out`); a confirmation never marks them. */
export async function recordLeftOut(batchId: string, orderIds: readonly string[]): Promise<void> {
  const { error } = await db().rpc('slip_left_out', { p_shop: shop(), p_batch: batchId, p_orders: [...orderIds] })
  if (error) throw new Error('The orders this reprint leaves out could not be recorded, so nothing was reprinted. Try again.')
}
/** D212, paper watch on: nothing of this batch can print again, so it is closed as what it is: no paper, each order with
 * a newer page. Settled (acked_at) so nothing tries again, never "on paper"; nothing is marked. */
export async function closeUnprintable(batchId: string, by: string, left: readonly string[]): Promise<boolean> {
  const paper: Paper = { state: 'closed', note: 'Closed with no paper: nothing of it could print again, each order has a newer slip or no live number.' }
  const { data, error } = await db().from('slip_batches').update({ acked_at: new Date().toISOString(), paper }).eq('shop_domain', shop()).eq('id', batchId).is('acked_at', null).select('id')
  if (error) throw new Error('The batch could not be closed.')
  if ((data ?? []).length) await record(batchId, 'slips.closed', { left }, by)
  return (data ?? []).length === 1
}
export type PaperBatch = Pick<SlipBatchRow, 'id' | 'printed_by' | 'printed_at' | 'order_count'> & { handed_at: string | null; handed_count: number; hands: Hand[]; paper: Paper | null; pages?: { order_number: number }[] }
/** D212: every batch with slips not on paper (one, or all: no cut-off), handed or not, with its pages' order numbers. */
export async function paperBatches(batchId?: string): Promise<PaperBatch[]> {
  let query = db().from('slip_batches').select(`id,printed_by,printed_at,order_count,${PAPER_FIELDS},pages:slip_pages!slip_pages_batch_id_fkey(order_number)`).eq('shop_domain', shop()).is('acked_at', null).gt('order_count', 0)
  if (batchId) query = query.eq('id', batchId)
  const { data, error } = await query.order('printed_at')
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as PaperBatch[]
}
/** D212: what the printer said, kept only while the batch is still at the hand-off it was read for and not on paper, so a
 * read that raced a new hand-off or a confirmation never writes over it. */
export async function savePaper(batch: Pick<PaperBatch, 'id' | 'handed_count'>, paper: Paper): Promise<boolean> {
  const { data, error } = await db().from('slip_batches').update({ paper }).eq('shop_domain', shop()).eq('id', batch.id).eq('handed_count', batch.handed_count).is('acked_at', null).select('id')
  if (error) { console.error('paper state not saved', batch.id, error.message); return false }
  return (data ?? []).length === 1
}
/** Point 37: batches with slips never acknowledged: two minutes after their request finished, or 10 minutes after they
 * were made when a restart stopped the request (review-b round 4: never a batch whose pages are still settling, so the
 * office PC can never acknowledge part of a batch and lose the rest). */
export async function unackedBatches(now = new Date()): Promise<SlipBatchRow[] & { total?: number }> {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
  // D212: with the paper watch on, batches that wait for a person no longer clear by themselves: the page says how many more.
  const watched = paperWatchOn()
  const { data, error, count } = await db().from('slip_batches').select(batchFields(), ...(watched ? [{ count: 'exact' as const }] : [])).eq('shop_domain', shop()).is('acked_at', null).gt('order_count', 0)
    .or(`finished_at.lt.${ago(2)},printed_at.lt.${ago(10)}`).order('printed_at').limit(10)
  if (error) throw new Error(READ_FAILED)
  const rows = ((data ?? []) as unknown as SlipBatchRow[]).map(sorted)
  return watched && typeof count === 'number' ? Object.assign(rows, { total: count }) : rows
}
/** Point 37: orders with a new slip still waiting (queued, being printed, red or a question): a reprint leaves them out.
 * An added, box or re-send page is an add-on: the slip it adds to stays right, so it does not stop a reprint. */
export async function waitingOrders(orderIds: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>()
  for (const part of chunks([...new Set(orderIds)])) {
    const { data, error } = await db().from('slip_pages').select('order_id').eq('shop_domain', shop()).in('order_id', part).in('state', ['queued', 'working', 'red', 'question'])
      .in('kind', ['slip', 'released', 'address', 'club', 'courier'])
    if (error) throw new Error(READ_FAILED)
    for (const row of data ?? []) found.add(row.order_id as string)
  }
  return found
}
/** The stored slip row of one order number, for a one-order reprint (D181). */
export async function loadRowByNumber(orderNumber: number): Promise<SlipPrintRow | null> {
  const { data, error } = await db().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop()).eq('order_number', orderNumber).order('printed_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return (data as unknown as SlipPrintRow | null) ?? null
}

/** Only a page that printed (or a legacy row with no queue history) is a reprint. A dropped-only first slip is not. */
export async function firstSlipState(orderId: string): Promise<'pending' | 'printed' | 'blocked'> {
  const { data, error } = await db().from('slip_pages').select('kind,state').eq('shop_domain', shop()).eq('order_id', orderId)
  if (error) throw new Error(READ_FAILED)
  if (!data?.length || data.some(p => p.state === 'printed')) return 'printed'
  return data.some(p => p.kind === 'slip' && ['queued', 'red', 'working', 'question'].includes(p.state)) ? 'pending' : 'blocked'
}
/** The stored slip rows of these order numbers (D184): what numbers a customer's older orders carry; with their stored
 * lines (ED2), as By hand and the scan compare them. */
export async function loadRowsByNumbers(orderNumbers: readonly number[]): Promise<LinedSlipRow[]> {
  if (!orderNumbers.length) return []
  const { data, error } = await db().from('slip_prints').select(LINED_FIELDS).eq('shop_domain', shop()).in('order_number', [...orderNumbers])
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as LinedSlipRow[]
}
/** Slip rows of these orders with the columns the pipeline reads, each with when its first page that could leave printed
 * (design 2.4 point 2): the earliest printed page that was not a HOLD slip; null while there is none; a row from before
 * D192 (no pages at all) its own printed_at, unless it printed HOLD. */
export async function rowsOf(orderIds: readonly string[]): Promise<StoredRow[]> {
  const out: StoredRow[] = []
  for (const part of chunks([...new Set(orderIds)])) {
    const [rows, pages] = await Promise.all([
      db().from('slip_prints').select(`${ROW_FIELDS},held_at,lines`).eq('shop_domain', shop()).in('order_id', part),
      db().from('slip_pages').select('order_id,state,printed_at,printed_mark,batch_id,detail,kind,booked_number').eq('shop_domain', shop()).in('order_id', part),
    ])
    if (rows.error || pages.error) throw new Error(READ_FAILED)
    const all = (pages.data ?? []) as { order_id: string; state: string; printed_at: string | null; printed_mark: string | null; batch_id: string | null; detail: PageDetail | null; kind: string; booked_number: string | null }[]
    // In every mode: which live numbers are kept as with the courier, so no new order ever joins them.
    const live = ((rows.data ?? []) as unknown as StoredRow[]).flatMap(row => liveNumbers(row.strip).map(n => n.number)), kept = new Set<string>()
    if (live.length) {
      const { data, error } = await db().from('number_cancels').select('number').eq('shop_domain', shop()).eq('state', 'picked_up').in('number', live)
      if (error) throw new Error(READ_FAILED)
      for (const row of (data ?? []) as { number: string }[]) kept.add(row.number)
    }
    for (const row of (rows.data ?? []) as unknown as StoredRow[]) out.push({ ...row, held_at: row.held_at ?? null, lines: row.lines ?? null, firstPrinted: firstPrintedOf(row, all.filter(page => page.order_id === row.order_id)), firstPaper: firstPrintedOf(row, all.filter(page => page.order_id === row.order_id), true), paperNumber: paperNumberOf(all.filter(page => page.order_id === row.order_id)), booked: bookedOf(all.filter(page => page.order_id === row.order_id)), kept: liveNumbers(row.strip).map(n => n.number).filter(n => kept.has(n)) })
  }
  return out
}
/** Scan to fulfil (D191): slip rows whose live DTDC number is this one, with their stored lines (ED2). A jsonb path filter,
 * proven on the twin's PostgREST.
 * ponytail: no index on the path; slip_prints grows by ~100 rows a day, add an expression index if a scan ever feels slow. */
export async function liveSlips(number: string): Promise<LinedSlipRow[]> {
  if (!number) return [] // a slip without a booking stores number '' — an empty scan must never match those rows
  const { data, error } = await db().from('slip_prints').select(LINED_FIELDS).eq('shop_domain', shop()).eq('strip->tracking->>number', number).limit(5)
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as LinedSlipRow[]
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
    async cancellationPending(numbers) {
      if (!numbers.length) return false
      const {data, error} = await db().from('number_cancels').select('state,owner_pickup').eq('shop_domain', shop()).in('number', [...numbers])
      if (error || !data) throw new Error('Could not verify the previous labels.')
      return data.some(row => row.state !== 'done' || row.owner_pickup)
    },
    printedOrderIds, createBatch, closeBatch, setProgress, record, rows: rowsOf, rowsByNumbers: async numbers => rowsOf((await loadRowsByNumbers(numbers)).map(row => row.order_id)), requestCancel, keep: keepPicked, queuePage, followPage,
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
    claimOne: async (token, orderId) => {
      const { data, error } = await db().rpc('slip_claim_one', { p_shop: shop(), p_token: token, p_order_id: orderId })
      if (error) throw new Error('This order\'s first slip could not be claimed. Nothing else was printed.')
      return (data ?? []) as SlipPage[]
    },
    linkedOrders: async number => {
      const queries = [
        db().from('slip_prints').select('order_number').eq('shop_domain', shop()).neq('order_number', number).contains('strip', { with: [{ number }] }).limit(1),
        db().from('slip_prints').select('order_number').eq('shop_domain', shop()).neq('order_number', number).contains('strip', { heldWith: [number] }).limit(1),
        db().from('slip_prints').select('order_number').eq('shop_domain', shop()).neq('order_number', number).eq('strip->ridesOn->>order', String(number)).limit(1),
        db().from('slip_prints').select('order_number').eq('shop_domain', shop()).neq('order_number', number).eq('strip->takenOut->>order', String(number)).limit(1),
        db().from('slip_prints').select('order_number').eq('shop_domain', shop()).neq('order_number', number).eq('strip->>parcelOf', String(number)).limit(1),
      ]
      const results = await Promise.all(queries)
      if (results.some(result => result.error)) throw new Error(READ_FAILED)
      return results.flatMap(result => (result.data ?? []).map(row => row.order_number as number))
    },
    lockPerson: async (key, token) => {
      const { data, error } = await db().rpc('flow_lock', { p_shop: shop(), p_key: key, p_token: token, p_seconds: 300 })
      if (error) throw new Error('The orders of this customer could not be claimed. Try again.')
      return data === true
    },
    unlockPerson: async (key, token) => {
      const { error } = await db().rpc('flow_unlock', { p_shop: shop(), p_key: key, p_token: token })
      if (error) console.error('person claim not released', error.message)
    },
    unclaim: async (pageIds, token) => {
      const { error } = await db().rpc('slip_unclaim', { p_shop: shop(), p_token: token, p_ids: [...pageIds] })
      if (error) console.error('pages not left for a later request', error.message) // their claim runs out in 5 minutes
    },
    claimWaiting: async (orderIds, token) => {
      const { data, error } = await db().rpc('slip_claim_waiting', { p_shop: shop(), p_token: token, p_order_ids: [...orderIds] })
      if (error) throw new Error('The pages waiting on a parcel could not be read. Try again.')
      return (data ?? []) as SlipPage[]
    },
    ridersOf,
    dropFirstPages: async (orderId, keptPageId, reason, by) => {
      const { data, error } = await db().from('slip_pages').update({ state: 'dropped', dropped_reason: reason.slice(0, 300), next_try_at: null })
        .eq('shop_domain', shop()).eq('order_id', orderId).in('kind', ['slip', 'released', 'address', 'club']).in('state', ['queued', 'red', 'question']).neq('id', keptPageId).select('id,order_number,kind')
      if (error) { console.error('other first pages not dropped', error.message); return }
      for (const page of data ?? []) await recordPage(page.id as string, 'page.dropped', { order: page.order_number, kind: page.kind, reason }, by)
    },
    setHeld: async (orderId, at) => {
      const { error } = await db().from('slip_prints').update({ held_at: at }).eq('shop_domain', shop()).eq('order_id', orderId).is('held_at', null)
      if (error) console.error('held_at not set', orderId, error.message)
    },
    markPage: async (pageId, token, fields) => {
      const { data, error } = await db().from('slip_pages')
        .update(serverEnv.ownerCancel && fields.booking_ref ? { ...fields, booking_asked_at: new Date().toISOString() } : fields)
        .eq('id', pageId).eq('claim_token', token).select('id')
      if (error) throw new Error('The page could not be updated. Try again.')
      return (data ?? []).length === 1
    },
    setTracking: (orderId, tracking, patch = {}) => rpcStrip(serverEnv.ownerCancel ? 'flow_owner_patch' : 'flow_set_tracking', { p_order_id: orderId, p_tracking: tracking, p_patch: patch }),
    patchStrip: (orderId, patch) => serverEnv.ownerCancel
      ? rpcStrip('flow_owner_patch', { p_order_id: orderId, p_patch: patch, p_tracking: null })
      : rpcStrip('flow_patch_strip', { p_order_id: orderId, p_patch: patch }),
    book: input => rpcStrip(serverEnv.ownerCancel ? 'flow_owner_book' : 'flow_book', { ...(serverEnv.ownerCancel ? { p_packed: input.packed ?? [] } : {}), p_page: input.pageId, p_token: input.token, p_order_id: input.orderId, p_order_number: input.orderNumber, p_courier: input.courier, p_number: input.number,
      p_tracking: input.tracking, p_patch: input.patch, p_riders: [...input.riders], p_rides: input.rides, p_by: input.by }),
    settle: async (page, token, outcome) => {
      const fields = outcome.state === 'printed' ? { state: 'printed', batch_id: outcome.batchId, printed_by: outcome.by, printed_at: new Date().toISOString(), printed_mark: outcome.mark, ...(outcome.detail ? { detail: outcome.detail } : {}) }
        : outcome.state === 'red' ? { state: 'red', red_kind: outcome.kind, red_reason: outcome.reason, red_code: outcome.code, next_try_at: outcome.nextTryAt, red_since: outcome.redSince, booking_ref: outcome.bookingRef }
          : outcome.state === 'question' ? { state: 'question', detail: outcome.detail }
            : { state: 'dropped', dropped_reason: outcome.reason.slice(0, 300), next_try_at: null }
      // Keep the printed page reserved until its batch finishes slip and Shopify writes, including quiet releases.
      const finishing = serverEnv.ownerCancel && outcome.state === 'printed' && !outcome.detail?.frozen
      const { data, error } = await db().from('slip_pages').update({ ...fields, claim_token: finishing ? token : null }).eq('id', page.id).eq('claim_token', token).select('id')
      if (error) { console.error('slip page not settled', page.id, error.message); return false }
      if ((data ?? []).length !== 1) return false
      // A page red again for the same reason is no new state: the request's slips.printed event holds the try.
      if (!(outcome.state === 'red' && page.red_kind === outcome.kind && page.red_code === outcome.code)) {
        await recordPage(page.id, `page.${outcome.state}`, { order: page.order_number, kind: page.kind, ...(outcome.state === 'red' ? { red: outcome.kind, code: outcome.code, reason: outcome.reason } : outcome.state === 'dropped' ? { reason: outcome.reason } : outcome.state === 'printed' ? { batch: outcome.batchId } : { older: outcome.detail.older ?? null }) }, outcome.state === 'printed' ? outcome.by : 'loupe')
      }
      return true
    },
    finishPrinted: async token => {
      const { error } = await db().from('slip_pages').update({ claim_token: null }).eq('shop_domain', shop()).eq('state', 'printed').eq('claim_token', token)
      if (error) console.error('print reservation not released', error.message)
    },
    setPrinted: async (orderId, fields) => {
      const write = db().from('slip_prints').update({ mark: fields.mark, ...(fields.lines ? { lines: fields.lines } : {}), ...(fields.addressKey !== undefined ? { address_key: fields.addressKey } : {}), ...(fields.heldAt !== undefined ? { held_at: fields.heldAt } : {}) }).eq('shop_domain', shop()).eq('order_id', orderId)
      const { data, error } = await (serverEnv.ownerCancel ? write.is('strip->ownerCancel', null) : write).select('order_id')
      if (error) console.error('slip row not updated after print', orderId, error.message)
      return !error && (data ?? []).length === 1
    },
    onPaper: slipOnPaper,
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
