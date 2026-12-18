import 'server-only'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { istDay } from './day'
import { ownerNote, type CancelState } from './cancels'
import { pickupWords } from './owner-stop'
import { listDue, windowOpens } from './hold-list'

export interface OwnerCancel { pickedUp?: boolean; members?: number[]; order_id: string; order_number: number; number: string; note: string; state: CancelState; created_at: string }
const shop = () => new ShopifyClient().config.storeDomain
const failed = 'The cancelled bookings could not be read. Try again.'
const cancels = (window = false) => supabaseServer().from('number_cancels').select('order_id,order_number,courier,number,reason,note,state,created_at,members,pickedUp:owner_pickup', window ? { count: 'exact' } : {})
  .eq('shop_domain', shop()).order('created_at', { ascending: false })

/** D222: the request takes the label out of use immediately, including while the courier call is due. */
export async function ownerCancelsIn(day: string): Promise<OwnerCancel[]> {
  const opens = windowOpens(day)
  const { data, error, count } = await cancels(true).eq('reason', 'owner').eq('courier', 'DTDC')
    .gte('created_at', new Date(opens).toISOString()).lt('created_at', new Date(opens + 86_400_000).toISOString())
  if (error || count == null || count !== data?.length) throw new Error(failed)
  return data.map(withPickup)
}

function withPickup(row: OwnerCancel) {
  return row.pickedUp || row.state === 'picked_up' ? { ...row, pickedUp: true } : row
}

export async function ownerCancelFor(orderId: string, number: string, member?: number): Promise<OwnerCancel | null> {
  if (!serverEnv.ownerCancel) return null
  const { data, error } = await cancels().eq('number', number)
    .eq('reason', 'owner').eq('courier', 'DTDC').maybeSingle()
  if (error) throw new Error(failed)
  return data && (data.order_id === orderId || (member && data.members?.includes(member))) && ownerNote(data.note) ? withPickup(data) : null
}

export async function ownerCancelNote(row: SlipPrintRow, number?: string): Promise<{ note: string; members?: number[]; pickedUp?: boolean } | null> {
  if (!serverEnv.ownerCancel) return null
  if (!number || number === row.strip.ownerCancel?.number) return row.strip.ownerCancel ? { ...row.strip.ownerCancel, members: row.strip.ownerMembers } : null
  if (!row.strip.tracking?.cancelled?.includes(number)) return null
  return ownerCancelFor(row.order_id, number)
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
  await warn(order, number, note, replay?.pickedUp)
}

/** The cron also checks terminal rows, independently of the courier lease. */
export async function recoverPackedAlerts() {
  const { data, error } = await supabaseServer().rpc('flow_missing_owner_alerts', { p_shop: shop() })
  if (error) throw new Error('The late cancellations could not be checked.')
  await Promise.all(data.map((row: Pick<OwnerCancel, 'order_number' | 'number' | 'note'> & { picked_up: boolean }) => warn(row.order_number, row.number, row.note, row.picked_up)))
}

async function warn(order: number, number: string, note: string, pickedUp = false) {
  const headline = pickedUp ? pickupWords(order) : `Qimati${order}: DTDC booking ${number} cancelled (${note}). Stop active. Take it out of the packed stack.`
  const result = await raiseAlert({ kind: 'owner_cancel_late', key: `owner_cancel_late:${number}`, orders: [order], headline })
  if (result === 'failed') throw new Error('The team alert could not be recorded.')
}
