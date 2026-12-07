import 'server-only'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'
import { ridesOnOf } from './scan-plan'

/**
 * Riders (R3.3, order-flow package B): a newer order that joins a parcel whose slip already printed gets no number of its
 * own; its slip row records `strip.ridesOn = { order, number, courier }`. The carrying slip's `with` was written at print
 * and never names it, so a scan (D191) also reads the riders of the scanned number. Read through `ridesOnOf`.
 */
const ROW_FIELDS = 'id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at'
/** Slip rows riding on this number (`strip->ridesOn->>number`). */
export async function ridersOf(number: string): Promise<SlipPrintRow[]> {
  if (!number) return []
  const { data, error } = await supabaseServer().from('slip_prints').select(ROW_FIELDS).eq('shop_domain', new ShopifyClient().config.storeDomain).eq('strip->ridesOn->>number', number).limit(50)
  if (error) throw new Error('Printed slips could not be read. Reload and try again.')
  return ((data ?? []) as unknown as SlipPrintRow[]).filter(row => ridesOnOf(row)?.number === number)
}
