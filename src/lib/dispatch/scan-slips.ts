import 'server-only'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'

/**
 * Riders (R3.3, order-flow package B): a newer order that joins a parcel whose slip already printed gets no number of its
 * own; its slip row records `strip.ridesOn = { order, number, courier }`. The carrying slip's `with` was written at print
 * and never names it, so a scan (D191) also reads the riders of the scanned number. The scan reads each row's record
 * through `ridesOnOf` (scan-plan.ts).
 */
const ROW_FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at'
/** Slip rows riding on this number, or on this carrying order with any number (an older one after a re-booking), as the
 * database matched them: the scan shows a rider whose record does not read cleanly instead of dropping it. Two plain
 * filters on the jsonb paths, proven on the twin's PostgREST. */
export async function ridersOf(number: string, carryingOrderNumber: number): Promise<SlipPrintRow[]> {
  if (!number) return []
  const db = supabaseServer(), shop = new ShopifyClient().config.storeDomain
  const [byNumber, byOrder] = await Promise.all([
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).eq('strip->ridesOn->>number', number).limit(50),
    db.from('slip_prints').select(ROW_FIELDS).eq('shop_domain', shop).eq('strip->ridesOn->>order', String(carryingOrderNumber)).limit(50),
  ])
  if (byNumber.error || byOrder.error) throw new Error('Printed slips could not be read. Reload and try again.')
  return [...(byNumber.data ?? []), ...(byOrder.data ?? [])] as unknown as SlipPrintRow[]
}

/** B3 at the hand list's door: each order's `takenOut` mark from its own slip row (one row per order), for the orders that
 * carry one. An order with no slip row, or no mark, is absent. A failed read throws: the push must not go blind. */
export async function takenOutMarks(orderIds: readonly string[]): Promise<Map<string, { order: number; number: string | null }>> {
  if (!orderIds.length) return new Map()
  const { data, error } = await supabaseServer().from('slip_prints').select('order_id,takenOut:strip->takenOut').eq('shop_domain', new ShopifyClient().config.storeDomain).in('order_id', [...orderIds])
  if (error) throw new Error('Printed slips could not be read, so nothing was pushed. Reload and try again.')
  const marks = new Map<string, { order: number; number: string | null }>()
  for (const row of (data ?? []) as { order_id: string; takenOut: { order?: unknown; number?: unknown } | null }[]) {
    const mark = row.takenOut
    if (mark && typeof mark === 'object') marks.set(row.order_id, { order: Number(mark.order), number: typeof mark.number === 'string' ? mark.number : null })
  }
  return marks
}
