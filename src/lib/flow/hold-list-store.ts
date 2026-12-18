import 'server-only'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { listOpenOrders } from '@/lib/shopify/slip-orders'
import { serverEnv } from '@/lib/env'
import { num } from '@/lib/slips/plan'
import { ownerMembers } from './owner-members'
import { memberWarnings } from './summary'
import { holdList, holdFingerprint, underlying, holdListDueNow, type HoldList, type HoldListDeps, type HoldListStore, type HoldRow, type HoldSlip } from './hold-list'
import { gapOf } from './last-check'
import { holdListCheck, loadCheck } from './last-check-store'
import { ownerCancelsIn } from './owner-cancel'

/** `hold_lists` and the slip rows the hold list reads (D197). One list per shop and day. */
const FIELDS = 'id,day,rows,printed_at,printed_by,auto_printed_at,checked_at,checked_by'
const GUARDED_FIELDS = `${FIELDS},owner_unread,warning_printed_at`
const READ_FAILED = 'The hold list could not be read. Reload and try again.'
const shop = () => new ShopifyClient().config.storeDomain
interface Raw { warning_printed_at?: string | null; owner_unread?: boolean; id: string; day: string; rows: HoldRow[]; printed_at: string | null; printed_by: string | null; auto_printed_at: string | null; checked_at: string | null; checked_by: string | null }
const toList = (raw: Raw): HoldList => ({ ...(raw.warning_printed_at ? { warningPrinted: true as const } : {}), id: raw.id, day: raw.day, rows: raw.rows, printedAt: raw.printed_at, printedBy: raw.printed_by, autoPrintedAt: raw.auto_printed_at, checkedAt: raw.checked_at, checkedBy: raw.checked_by })
// A failed window read must survive the cron-to-PC handoff, even on an otherwise empty list.
// Complete only the missing labels once. Never rebuild the ordinary holds from later orders.
async function completeWindow(list: HoldList, persist: boolean): Promise<HoldList> {
  const known = new Set(list.rows.filter(row => row.section === 'owner').map(row => row.number))
  const missing = holdList(list.day, [], [], await ownerCancelsIn(list.day)).filter(row => !known.has(row.number))
  const rows = [...list.rows, ...missing]
  // Dispatch and the PC's due poll are read-only. Only cron and print can fill the snapshot.
  if (persist) {
    const { error } = await supabaseServer().from('hold_lists').update({ rows, owner_unread: false })
      .eq('shop_domain', shop()).eq('id', list.id).eq('owner_unread', true)
    if (error) throw new Error(READ_FAILED)
  }
  return { ...list, rows }
}

/** D215, AUTO_FULFIL on: the list with its last check's gap, when that check could not be completed. A failed read of it says
 * nothing (the check's own alert went to the owner and the team). Off: the list as it always was. */
async function withGap(raw: Raw, mode: 'read' | 'recover' | 'made'): Promise<HoldList> {
  let list = toList(raw)
  if (!serverEnv.ownerCancel) list = { ...list, rows: list.rows.flatMap(row => row.section !== 'owner' ? [row] : underlying(row)) }
  else try {
    if (raw.owner_unread && mode === 'made') list.ownerUnread = true
    else if (raw.owner_unread) list = await completeWindow(list, mode === 'recover')
    const roster = (row: HoldRow) => row.members ?? [num(row.orderName)]
    const numbers = new Set(list.rows.filter(row => row.section === 'owner').flatMap(roster))
    if (numbers.size) {
      const picked = new Set<string>()
      // A failed Shopify read must not hide pickup already seen on a slip.
      const orders = await ownerMembers([...numbers], picked).catch(() => null)
      if (!orders) list.ownerUnread = true
      list.rows = list.rows.map(row => {
        if (row.section !== 'owner') return row
        const warnings = orders ? memberWarnings(roster(row), orders) : row.warnings ?? []
        return { ...row, warnings: warnings.length ? warnings : undefined, pickedUp: row.pickedUp || picked.has(row.number!) || undefined }
      })
      if (list.checkedAt && holdFingerprint(raw.rows) !== holdFingerprint(list.rows))
        list = { ...list, previousCheck: list.checkedAt, checkedAt: null, checkedBy: null }
    }
  } catch { list.ownerUnread = true }
  if (list.ownerUnread) list = { ...list, checkedAt: null, checkedBy: null }
  if (serverEnv.autoFulfil !== 'on') return list
  const gap = gapOf(await loadCheck('all', list.day).catch(cause => { console.error('hold list: last check not read', cause instanceof Error ? cause.message : String(cause)); return null }))
  return gap ? { ...list, check: gap } : list
}

async function load(day: string, mode: 'read' | 'recover' = 'read'): Promise<HoldList | null> {
  const table = supabaseServer().from('hold_lists')
  const read = serverEnv.ownerCancel ? table.select(GUARDED_FIELDS) : table.select(FIELDS)
  const { data, error } = await read.eq('shop_domain', shop()).eq('day', day).maybeSingle()
  if (error) throw new Error(READ_FAILED)
  return data ? withGap(data as Raw, mode) : null
}
/** Sets `<what>_at` (and `<what>_by`) only while empty, so the first print, the PC's one copy and the first press are the ones kept. */
async function markOnce(day: string, what: 'printed' | 'auto_printed' | 'warning_printed' | 'checked', by: string | null): Promise<boolean> {
  const { data, error } = await supabaseServer().from('hold_lists').update({ [`${what}_at`]: new Date().toISOString(), ...(by ? { [`${what}_by`]: by } : {}) })
    .eq('shop_domain', shop()).eq('day', day).is(`${what}_at`, null).select('id')
  if (error) throw new Error(`The hold list could not be marked ${what.replace('_', ' ')}. Try again.`)
  return (data ?? []).length > 0
}

export const holdListStore: HoldListStore = {
  load,
  /** `ignoreDuplicates` is `on conflict do nothing`; `returning` lists the row only when this call inserted it. */
  async save(day, rows, by, ownerUnread) {
    const write = supabaseServer().from('hold_lists').upsert({ shop_domain: shop(), day, rows, made_by: by, ...(ownerUnread ? { owner_unread: true } : {}) }, { onConflict: 'shop_domain,day', ignoreDuplicates: true })
    const { data, error } = await (serverEnv.ownerCancel ? write.select(GUARDED_FIELDS) : write.select(FIELDS))
    if (error) throw new Error('The hold list could not be stored, so nothing was printed. Try again.')
    if (data?.length) return { list: await withGap(data[0] as Raw, 'made'), made: true }
    const stored = await load(day)
    if (!stored) throw new Error(READ_FAILED)
    return { list: stored, made: false }
  },
  markPrinted: (day, by) => markOnce(day, 'printed', by),
  markAutoPrinted: day => markOnce(day, 'auto_printed', null),
  markWarningPrinted: day => markOnce(day, 'warning_printed', null),
  async markChecked(day, by, list) {
    if (!list) return markOnce(day, 'checked', by)
    // Compare against the press we read. A concurrent confirmation wins, and ordinary rows stay frozen.
    const write = supabaseServer().from('hold_lists').update({ rows: list.rows, checked_at: new Date().toISOString(), checked_by: by })
      .eq('shop_domain', shop()).eq('id', list.id)
    const { data, error } = await (list.previousCheck ? write.eq('checked_at', list.previousCheck) : write.is('checked_at', null)).select('id')
    if (error) throw new Error('The hold list could not be marked checked. Try again.')
    return !!data?.length
  },
  async record(listId, event, detail, by) {
    const { error } = await supabaseServer().from('events').insert({ entity_type: 'hold_list', entity_id: listId, event, detail, actor: by })
    if (error) console.error('hold list audit record not written', error)
  },
}

/** The slip rows of these orders: mark, strip and `held_at` (`held_at` is package B's column). */
async function slips(orderIds: readonly string[]): Promise<HoldSlip[]> {
  const out: HoldSlip[] = []
  for (let start = 0; start < orderIds.length; start += 200) {
    const { data, error } = await supabaseServer().from('slip_prints').select('order_id,order_number,mark,strip,held_at').eq('shop_domain', shop()).in('order_id', orderIds.slice(start, start + 200))
    if (error) throw new Error('Printed slips could not be read. Reload and try again.')
    for (const row of data ?? []) out.push({ orderId: row.order_id as string, orderNumber: row.order_number as number, mark: row.mark as HoldSlip['mark'], strip: row.strip as HoldSlip['strip'], heldAt: (row.held_at as string | null) ?? null })
  }
  return out
}

/** D215: with AUTO_FULFIL on, the list made at 4:30 pm carries the last check's lines on top. */
export function holdListDeps(): HoldListDeps {
  const client = new ShopifyClient()
  return { ...holdListStore, load: day => load(day, 'recover'), openOrders: () => listOpenOrders(client), slips, ...(serverEnv.autoFulfil === 'on' ? { check: holdListCheck } : {}),
    ...(serverEnv.ownerCancel ? { ownerCancels: ownerCancelsIn } : {}) }
}
/** §2.10 for the Dispatch screens: the stored list of a day, or null before it is made. */
export const holdListFor = (day: string): Promise<HoldList | null> => load(day)
/** For the Print slips auto page (package B's file calls this): whether the office PC prints the hold list on this read. Never throws. */
export const holdListDueToday = (): Promise<boolean> => holdListDueNow(new Date(), load, serverEnv.autoFulfil !== 'on')
