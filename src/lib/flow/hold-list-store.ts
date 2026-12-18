import 'server-only'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { listOpenOrders } from '@/lib/shopify/slip-orders'
import { serverEnv } from '@/lib/env'
import { num } from '@/lib/slips/plan'
import { ownerLine, holdListDueNow, type HoldList, type HoldListDeps, type HoldListStore, type HoldRow, type HoldSlip } from './hold-list'
import { gapOf } from './last-check'
import { holdListCheck, loadCheck } from './last-check-store'
import { ownerCancelsIn } from './owner-cancel'

/** `hold_lists` and the slip rows the hold list reads (D197). One list per shop and day. */
const FIELDS = 'id,day,rows,printed_at,printed_by,auto_printed_at,checked_at,checked_by'
const READ_FAILED = 'The hold list could not be read. Reload and try again.'
const shop = () => new ShopifyClient().config.storeDomain
interface Raw { id: string; day: string; rows: HoldRow[]; printed_at: string | null; printed_by: string | null; auto_printed_at: string | null; checked_at: string | null; checked_by: string | null }
const toList = (raw: Raw): HoldList => ({ id: raw.id, day: raw.day, rows: raw.rows, printedAt: raw.printed_at, printedBy: raw.printed_by, autoPrintedAt: raw.auto_printed_at, checkedAt: raw.checked_at, checkedBy: raw.checked_by })
/** D215, AUTO_FULFIL on: the list with its last check's gap, when that check could not be completed. A failed read of it says
 * nothing (the check's own alert went to the owner and the team). Off: the list as it always was. */
async function withGap(list: HoldList): Promise<HoldList> {
  if (!serverEnv.ownerCancel) list = { ...list, rows: list.rows.flatMap(row => row.section !== 'owner' ? [row] : row.held ? [row.held] : []) }
  else if (list.rows.some(row => row.section === 'owner')) {
    const numbers = [...new Set(list.rows.filter(row => row.section === 'owner').map(row => num(row.orderName)))]
    const live = new Map<number, HoldSlip['strip']>()
    for (let start = 0; start < numbers.length; start += 200) {
      const { data, error } = await supabaseServer().from('slip_prints').select('order_number,strip')
        .eq('shop_domain', shop()).in('order_number', numbers.slice(start, start + 200))
      if (error) throw new Error(READ_FAILED)
      for (const row of data ?? []) {
        if (live.has(row.order_number)) throw new Error(READ_FAILED)
        live.set(row.order_number, row.strip)
      }
    }
    const labels = new Set(list.rows.filter(row => row.section === 'owner').map(row => row.number))
    list = { ...list, rows: list.rows.flatMap(row => {
      if (row.section !== 'owner') return [row]
      const strip = live.get(num(row.orderName))
      if (!strip) throw new Error(READ_FAILED)
      const line = ownerLine(row, strip)
      const stop = strip.ownerCancel
      if (stop && !labels.has(stop.number)) {
        labels.add(stop.number)
        return [line, { ...row, number: stop.number, reason: stop.note, replacement: undefined }]
      }
      return !stop && row.held ? [line, row.held] : [line]
    }) }
  }
  if (serverEnv.autoFulfil !== 'on') return list
  const gap = gapOf(await loadCheck('all', list.day).catch(cause => { console.error('hold list: last check not read', cause instanceof Error ? cause.message : String(cause)); return null }))
  return gap ? { ...list, check: gap } : list
}

async function load(day: string): Promise<HoldList | null> {
  const { data, error } = await supabaseServer().from('hold_lists').select(FIELDS).eq('shop_domain', shop()).eq('day', day).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data ? withGap(toList(data as Raw)) : null
}
/** Sets `<what>_at` (and `<what>_by`) only while empty, so the first print, the PC's one copy and the first press are the ones kept. */
async function markOnce(day: string, what: 'printed' | 'auto_printed' | 'checked', by: string | null): Promise<boolean> {
  const { data, error } = await supabaseServer().from('hold_lists').update({ [`${what}_at`]: new Date().toISOString(), ...(by ? { [`${what}_by`]: by } : {}) })
    .eq('shop_domain', shop()).eq('day', day).is(`${what}_at`, null).select('id')
  if (error) throw new Error(`The hold list could not be marked ${what.replace('_', ' ')}. Try again.`)
  return (data ?? []).length > 0
}

export const holdListStore: HoldListStore = {
  load,
  /** `ignoreDuplicates` is `on conflict do nothing`; `returning` lists the row only when this call inserted it. */
  async save(day, rows, by) {
    const { data, error } = await supabaseServer().from('hold_lists').upsert({ shop_domain: shop(), day, rows, made_by: by }, { onConflict: 'shop_domain,day', ignoreDuplicates: true }).select(FIELDS)
    if (error) throw new Error('The hold list could not be stored, so nothing was printed. Try again.')
    if (data?.length) return { list: await withGap(toList(data[0] as Raw)), made: true }
    const stored = await load(day)
    if (!stored) throw new Error(READ_FAILED)
    return { list: stored, made: false }
  },
  markPrinted: (day, by) => markOnce(day, 'printed', by),
  markAutoPrinted: day => markOnce(day, 'auto_printed', null),
  markChecked: (day, by) => markOnce(day, 'checked', by),
  async record(listId, event, detail, by) {
    const { error } = await supabaseServer().from('events').insert({ entity_type: 'hold_list', entity_id: listId, event, detail, actor: by })
    if (error) console.error('hold list audit record not written', error)
  },
}

/** The slip rows of these orders: mark, strip and `held_at` (`held_at` is package B's column). */
async function slips(orderIds: readonly string[]): Promise<HoldSlip[]> {
  const out: HoldSlip[] = []
  const fields = 'order_id,order_number,mark,strip,held_at'
  for (let start = 0; start < orderIds.length; start += 200) {
    const table = supabaseServer().from('slip_prints')
    const read = serverEnv.ownerCancel ? table.select(`${fields},settled_at`) : table.select(fields)
    const { data, error } = await read.eq('shop_domain', shop()).in('order_id', orderIds.slice(start, start + 200))
    if (error) throw new Error('Printed slips could not be read. Reload and try again.')
    for (const row of data ?? []) out.push({ orderId: row.order_id as string, orderNumber: row.order_number as number, mark: row.mark as HoldSlip['mark'], strip: row.strip as HoldSlip['strip'],
      heldAt: (row.held_at as string | null) ?? null, ...('settled_at' in row ? { settledAt: row.settled_at as string | null } : {}) })
  }
  return out
}

/** D215: with AUTO_FULFIL on, the list made at 4:30 pm carries the last check's lines on top. */
export function holdListDeps(): HoldListDeps {
  const client = new ShopifyClient()
  return { ...holdListStore, openOrders: () => listOpenOrders(client), slips, ...(serverEnv.autoFulfil === 'on' ? { check: holdListCheck } : {}),
    ...(serverEnv.ownerCancel ? { ownerCancels: ownerCancelsIn } : {}) }
}
/** §2.10 for the Dispatch screens: the stored list of a day, or null before it is made. */
export const holdListFor = (day: string): Promise<HoldList | null> => load(day)
/** For the Print slips auto page (package B's file calls this): whether the office PC prints the hold list on this read. Never throws. */
export const holdListDueToday = (): Promise<boolean> => holdListDueNow(new Date(), load, serverEnv.autoFulfil !== 'on')
