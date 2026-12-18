import 'server-only'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { istDay } from './day'
import { ownerNote, type CancelState } from './cancels'
import { listDue, windowOpens } from './hold-list'
import { assignedNumber, liveNumbers } from './numbers'
import { numberCancelled } from './summary'

export interface OwnerCancel { order_id: string; number: string; note: string; state: CancelState; created_at: string }
const shop = () => new ShopifyClient().config.storeDomain
const failed = 'The cancelled bookings could not be read. Try again.'
const cancels = () => supabaseServer().from('number_cancels').select('order_id,courier,number,reason,note,state,created_at')
  .eq('shop_domain', shop()).order('created_at', { ascending: false })

/** D222: the request takes the label out of use immediately, including while the courier call is due. */
export async function ownerCancelsIn(day: string): Promise<OwnerCancel[]> {
  const opens = windowOpens(day)
  const { data, error } = await cancels().eq('reason', 'owner').eq('courier', 'DTDC')
    .gte('created_at', new Date(opens).toISOString()).lt('created_at', new Date(opens + 86_400_000).toISOString())
  if (error) throw new Error(failed)
  return data ?? []
}

/** A label keeps its own reason forever. For the order and Hand list, a later ordinary cancel must not
 * inherit permission to send by hand from an earlier owner cancel. A stale booking never reached the slip. */
export async function latestOwnerCancels(ids: readonly string[], number?: string): Promise<Map<string, OwnerCancel>> {
  const found = new Map<string, OwnerCancel>()
  if (!serverEnv.ownerCancel) return found
  for (let i = 0; i < ids.length; i += 200) {
    const query = cancels().in('order_id', ids.slice(i, i + 200)).neq('reason', 'stale')
    const { data, error } = await (number ? query.eq('number', number) : query)
    if (error) throw new Error(failed)
    const seen = new Set<string>()
    for (const row of data ?? []) {
      if (seen.has(row.order_id)) continue
      seen.add(row.order_id)
      if (row.reason === 'owner' && row.courier === 'DTDC' && ownerNote(row.note)) found.set(row.order_id, row)
    }
  }
  return found
}

export async function ownerCancelNote(row: SlipPrintRow, number?: string): Promise<string | null> {
  if (!serverEnv.ownerCancel) return null
  if (!number || number === row.strip.ownerCancel?.number) return row.strip.ownerCancel?.note ?? null
  if (!row.strip.tracking?.cancelled?.includes(number)) return null
  return (await latestOwnerCancels([row.order_id], number)).get(row.order_id)?.note ?? null
}

export async function replacementOrders(slips: readonly Pick<SlipPrintRow, 'order_id' | 'strip'>[]): Promise<Set<string>> {
  const pending = slips.filter(({ strip }) => strip.ownerCancel && numberCancelled(strip) && !assignedNumber(strip) && !liveNumbers(strip).length)
  const owners = await latestOwnerCancels(pending.map(row => row.order_id))
  return new Set(pending.filter(row => {
    const owner = owners.get(row.order_id)
    return owner && owner.state !== 'picked_up' && owner.number === row.strip.ownerCancel?.number && row.strip.tracking?.cancelled?.includes(owner.number)
  }).map(row => row.order_id))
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
  const result = await raiseAlert({ kind: 'owner_cancel_late', key: `owner_cancel_late:${number}`, orders: [order],
    headline: `Qimati${order}: DTDC booking cancelled (${note}). Take it out of the packed stack.` })
  if (result === 'failed') throw new Error('The team alert could not be recorded.')
}
