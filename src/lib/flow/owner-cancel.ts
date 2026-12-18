import 'server-only'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { ownerNote } from './cancels'
import { windowOpens } from './hold-list'
import { assignedNumber, liveNumbers } from './numbers'
import { numberCancelled } from './summary'

export interface OwnerCancel { order_id: string; number: string; note: string }
const shop = () => new ShopifyClient().config.storeDomain
const failed = 'The cancelled bookings could not be read. Try again.'
const cancels = () => supabaseServer().from('number_cancels').select('order_id,courier,number,reason,note')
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
  if (!row.strip.tracking?.cancelled?.length || (!number && (assignedNumber(row.strip) || liveNumbers(row.strip).length))) return null
  return (await latestOwnerCancels([row.order_id], number)).get(row.order_id)?.note ?? null
}

export async function replacementOrders(slips: readonly Pick<SlipPrintRow, 'order_id' | 'strip'>[]): Promise<Set<string>> {
  const pending = slips.filter(({ strip }) => numberCancelled(strip) && !assignedNumber(strip) && !liveNumbers(strip).length)
  const owners = await latestOwnerCancels(pending.map(row => row.order_id))
  return new Set(pending.filter(row => row.strip.tracking?.cancelled?.includes(owners.get(row.order_id)?.number ?? '')).map(row => row.order_id))
}
