import 'server-only'
import { guardStops, stopWords } from '@/lib/flow/owner-stop'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipMarks } from './push'
import type { LinedSlipRow } from './scan-plan'

/**
 * Riders (R3.3, order-flow package B): a newer order that joins a parcel whose slip already printed gets no number of its
 * own; its slip row records `strip.ridesOn = { order, number, courier }`. The carrying slip's `with` was written at print
 * and never names it, so a scan (D191) also reads the riders of the scanned number. The scan reads each row's record
 * through `ridesOnOf` (scan-plan.ts).
 */
/** A slip row with the lines its last first slip or Order edited page stored (ED2: the scan compares them itself). */
const ROW_FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at,lines'
const READ_FAILED = 'Printed slips could not be read. Reload and try again.'
/** The scan's own reads of the carrying slip and the listed partners (as `liveSlips` and `loadRowsByNumbers` in
 * slips/store.ts, plus `lines`). */
export async function scanLiveSlips(number: string): Promise<LinedSlipRow[]> {
  if (!number) return [] // a slip without a booking stores number '' — an empty scan must never match those rows
  const { data, error } = await supabaseServer().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', new ShopifyClient().config.storeDomain).eq('strip->tracking->>number', number).limit(5)
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as LinedSlipRow[]
}
export async function scanRowsByNumbers(orderNumbers: readonly number[]): Promise<LinedSlipRow[]> {
  if (!orderNumbers.length) return []
  const { data, error } = await supabaseServer().from('slip_prints').select(guardStops() ? ROW_FIELDS + ',settled_at' : ROW_FIELDS).eq('shop_domain', new ShopifyClient().config.storeDomain).in('order_number', [...orderNumbers])
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as unknown as LinedSlipRow[]
}
/** Slip rows holding this number as a further box or a re-send (D199), with their stored lines: two jsonb containments,
 * the form `cancelledSlips` uses. */
export async function extraSlips(number: string): Promise<LinedSlipRow[]> {
  if (!number) return []
  const db = supabaseServer(), shop = new ShopifyClient().config.storeDomain
  const [boxes, resent] = await Promise.all([
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).contains('strip', { tracking: { boxes: [{ number }] } }).limit(5),
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).contains('strip', { tracking: { resent: [{ number }] } }).limit(5),
  ])
  if (boxes.error || resent.error) throw new Error(READ_FAILED)
  const rows = [...(boxes.data ?? []), ...(resent.data ?? [])] as unknown as LinedSlipRow[]
  return rows.filter((row, i) => rows.findIndex(other => other.id === row.id) === i)
}
/** Slip rows riding on this number, or on this carrying order with any number (an older one after a re-booking), as the
 * database matched them: the scan shows a rider whose record does not read cleanly instead of dropping it. Two plain
 * filters on the jsonb paths, proven on the twin's PostgREST. */
export async function ridersOf(number: string, carryingOrderNumber: number): Promise<LinedSlipRow[]> {
  if (!number) return []
  const db = supabaseServer(), shop = new ShopifyClient().config.storeDomain
  const [byNumber, byOrder] = await Promise.all([
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).eq('strip->ridesOn->>number', number).limit(50),
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).eq('strip->ridesOn->>order', String(carryingOrderNumber)).limit(50),
  ])
  if (byNumber.error || byOrder.error) throw new Error(READ_FAILED)
  return [...(byNumber.data ?? []), ...(byOrder.data ?? [])] as unknown as LinedSlipRow[]
}

/** The hand list's door, one read: each order's own slip row (one row per order) as the push needs it: B3's `takenOut`,
 * ED's `edited` (only `true` counts) and ED2's stored lines. An order with no slip row is absent. A failed read throws: the
 * push must not go blind. */
export async function slipMarks(orderIds: readonly string[]): Promise<Map<string, SlipMarks>> {
  if (!orderIds.length) return new Map()
  const fields = 'order_id,lines,takenOut:strip->takenOut,edited:strip->edited'
  const { data, error } = await supabaseServer().from('slip_prints').select(guardStops() ? fields + ',order_number,stop:strip->ownerCancel' : fields).eq('shop_domain', new ShopifyClient().config.storeDomain).in('order_id', [...orderIds])
  if (error) throw new Error('Printed slips could not be read, so nothing was pushed. Reload and try again.')
  const marks = new Map<string, SlipMarks>()
  for (const row of (data ?? []) as unknown as { order_number: number; stop?: { note: string }; order_id: string; lines: SlipMarks['lines']; takenOut: { order?: unknown; number?: unknown } | null; edited: unknown }[]) {
    const mark = row.takenOut
    const takenOut = mark && typeof mark === 'object' ? { order: Number(mark.order), number: typeof mark.number === 'string' ? mark.number : null } : null
    marks.set(row.order_id, { ...(row.stop ? { stop: stopWords(row.order_number, row.stop.note) } : {}), takenOut, edited: row.edited === true, lines: Array.isArray(row.lines) ? row.lines : null })
  }
  return marks
}
