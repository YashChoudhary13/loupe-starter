import 'server-only'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { istDay } from './day'
import { ownerNote, type CancelState } from './cancels'
import { listDue, windowOpens } from './hold-list'

export interface OwnerCancel { order_id: string; order_number: number; number: string; note: string; separate?: number[]; state: CancelState; created_at: string }
const shop = () => new ShopifyClient().config.storeDomain
const failed = 'The cancelled bookings could not be read. Try again.'
const cancels = () => supabaseServer().from('number_cancels').select('order_id,order_number,courier,number,reason,note,state,created_at,separate')
  .eq('shop_domain', shop()).order('created_at', { ascending: false })

/** D222: the request takes the label out of use immediately, including while the courier call is due. */
export async function ownerCancelsIn(day: string): Promise<OwnerCancel[]> {
  const opens = windowOpens(day)
  const { data, error } = await cancels().eq('reason', 'owner').eq('courier', 'DTDC')
    .gte('created_at', new Date(opens).toISOString()).lt('created_at', new Date(opens + 86_400_000).toISOString())
  if (error) throw new Error(failed)
  return data ?? []
}

/* After Change courier the old label still carries its own reason. */
export async function ownerCancelFor(orderId: string, number: string): Promise<OwnerCancel | null> {
  if (!serverEnv.ownerCancel) return null
  const { data, error } = await cancels().eq('order_id', orderId).eq('number', number)
    .eq('reason', 'owner').eq('courier', 'DTDC').maybeSingle()
  if (error) throw new Error(failed)
  return data && ownerNote(data.note) ? data : null
}

export async function ownerCancelNote(row: SlipPrintRow, number?: string): Promise<string | null> {
  if (!serverEnv.ownerCancel) return null
  if (!number || number === row.strip.ownerCancel?.number) return row.strip.ownerCancel?.note ?? null
  if (!row.strip.tracking?.cancelled?.includes(number)) return null
  return (await ownerCancelFor(row.order_id, number))?.note ?? null
}

/** Check after commit, including a request that crossed the cutoff. The alert key survives a lost response. */
export async function warnPacked(order: number, number: string, note: string, replay?: OwnerCancel) {
  const now = new Date(), day = istDay(now)
  if (replay && istDay(new Date(replay.created_at)) !== day) return
  if (!listDue(now) || replay) {
    const { data, error } = await supabaseServer().from('hold_lists').select('rows').eq('shop_domain', shop()).eq('day', day).maybeSingle()
    if (error) throw new Error('The hold list could not be checked.')
    if (!data && !listDue(now)) return
    if (replay && data?.rows.some((row: { section: string; number?: string }) => row.section === 'owner' && row.number === number)) return
  }
  await warn(order, number, note)
}

/** The cron also checks terminal rows, independently of the courier lease. */
export async function recoverPackedAlerts() {
  const { data, error } = await supabaseServer().rpc('flow_missing_owner_alerts', { p_shop: shop() })
  if (error) throw new Error('The late cancellations could not be checked.')
  await Promise.all(data.map((row: { order_number: number; number: string; note: string; correction: boolean; keep_back: boolean }) => warn(row.order_number, row.number, row.note, row.correction, row.keep_back)))
}

async function warn(order: number, number: string, note: string, correction = false, keepBack = false) {
  const { data, error } = await supabaseServer().from('slip_prints').select('strip')
    .eq('shop_domain', shop()).eq('order_number', order).maybeSingle()
  if (error || !data) throw new Error('The current booking could not be checked.')
  const strip = data.strip as SlipPrintRow['strip'], active = strip.ownerCancel?.number
  const replacement = strip.tracking?.number
  const changed = replacement ? `booked again as ${replacement}` : 'courier changed'
  const instruction = active ? `The stop on ${active} still applies.` : keepBack ? 'Follow the other hold instructions.' : 'Check the new slip.'
  const headline = active === number
    ? `Qimati${order}: DTDC booking ${number} cancelled (${note}). Stop active. Take it out of the packed stack.`
    : correction ? `Qimati${order}: ${changed}. Take off the old label ${number} only${replacement && !active && !keepBack ? '; the parcel goes.' : '. ' + instruction}`
      : `Qimati${order}: cancelled DTDC label ${number} superseded. Take off that label only. ${instruction}`
  const key = `${correction ? 'owner_cancel_reversed' : 'owner_cancel_late'}:${number}`
  const result = await raiseAlert({ kind: 'owner_cancel_late', key, orders: [order], headline })
  if (result === 'failed') throw new Error('The team alert could not be recorded.')
}
