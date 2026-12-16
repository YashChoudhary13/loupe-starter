import 'server-only'
import { OrderUnavailableError, type DispatchOrderDetail } from '@/lib/dispatch/types'
import { orderGid } from '@/lib/qc/validation'
import { ShopifyClient } from '@/lib/shopify/client'
import { readDispatchOrder, readDispatchOrders } from '@/lib/shopify/dispatch-orders'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { serverEnv } from '@/lib/env'
import { istDay } from './day'
import { checksPrintable, COURIER_CHECK_MS, courierCheckToPrint, gapAlert, lastCheck, UNREAD, type CheckDeps, type CheckScope, type CheckSlip, type CourierCheckDeps, type CourierPaper, type LastCheck, type PrintCheckDeps } from './last-check'
import { pickupMarkDeps, supabaseMorningDeps } from './morning-store'
import { WAITING_STATES } from './summary'
import type { PageKind } from './types'

/** D215, the last check's reads (AUTO_FULFIL on only: its callers ask nothing otherwise). Slip rows and pages from the
 * database, orders from Shopify 25 a call, the scan engine as the courier-scan job wires it (P3's `autoDeps`), its writes
 * held back by `dryScan`. Its facts in `order_flow_state` (no migration): `last_check:<scope>:<IST day>`, and
 * `last_check:<courier>:<day>:printed` for the office PC's one copy of a courier's check. */
export const ORDERS_PER_CALL = 25
/** The 4:30 pm list's check, inside the hold-list route (120 s; its timed job waits 110 s) after the open orders' read. */
export const HOLD_LIST_CHECK_MS = 70_000
const db = () => supabaseServer()
const shop = () => new ShopifyClient().config.storeDomain
const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** Every slip row not settled, with its hold mark: the watcher's own read, by the thousand. */
async function slips(): Promise<CheckSlip[]> {
  const rows: CheckSlip[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db().from('slip_prints').select('order_id,order_number,strip,printed_at,window_day,settled_at,held_at').eq('shop_domain', shop())
      .neq('mark', 'BASELINE').is('settled_at', null).order('printed_at').range(from, from + 999)
    if (error) throw new Error('The last check could not read the slip rows.')
    rows.push(...((data ?? []) as CheckSlip[]))
    if ((data ?? []).length < 1000) return rows
  }
}
async function waiting(orderIds: readonly string[]): Promise<{ order_id: string; kind: PageKind; state: string }[]> {
  const pages: { order_id: string; kind: PageKind; state: string }[] = []
  for (let start = 0; start < orderIds.length; start += 100) {
    const { data, error } = await db().from('slip_pages').select('order_id,kind,state').eq('shop_domain', shop()).in('order_id', orderIds.slice(start, start + 100)).in('state', [...WAITING_STATES]).order('created_at')
    if (error) throw new Error('The last check could not read the pages still to print.')
    pages.push(...((data ?? []) as { order_id: string; kind: PageKind; state: string }[]))
  }
  return pages
}

/** The orders read ahead 25 a call, then one by one for any the engine asks for beyond them. Shopify may refuse a call of 25
 * (a query's cost is capped): the first refusal ends batching for the run, and every order is then read alone, as the scan
 * at the table reads it. Each answer is a copy, so no parcel's check sees another's. */
function orderCache(client: ShopifyClient) {
  const read = new Map<string, DispatchOrderDetail | null>(), asked = new Map<string, Promise<DispatchOrderDetail>>()
  let batching = true
  return {
    async prefetch(ids: readonly string[]): Promise<void> {
      const todo = [...new Set(ids)].filter(id => !read.has(id))
      for (let start = 0; batching && start < todo.length; start += ORDERS_PER_CALL) {
        const part = todo.slice(start, start + ORDERS_PER_CALL)
        try { const got = await readDispatchOrders(client, part, ORDERS_PER_CALL); for (const id of part) read.set(id, got.get(orderGid(id)) ?? null) }
        catch (cause) { batching = false; console.error('last check: orders not read 25 a call, one by one instead:', text(cause)) }
      }
    },
    readOrder(id: string): Promise<DispatchOrderDetail> {
      if (read.has(id)) { const order = read.get(id); return order ? Promise.resolve(structuredClone(order)) : Promise.reject(new OrderUnavailableError()) }
      if (!asked.has(id)) asked.set(id, readDispatchOrder(client, id))
      return asked.get(id)!.then(order => structuredClone(order))
    },
  }
}

/** Read when asked (the courier-scan job's wiring imports Dispatch's views, which import the hold list's store). */
export async function lastCheckDeps(): Promise<CheckDeps> {
  const { autoDeps } = await import('@/lib/dispatch/auto-store')
  const cache = orderCache(new ShopifyClient()), scan = autoDeps('on').scan
  return { slips, waiting, prefetch: ids => cache.prefetch(ids), scan: { ...scan, readOrder: id => cache.readOrder(id) }, alert: raiseAlert }
}

export const checkKey = (scope: CheckScope, day: string): string => `last_check:${scope}:${day}`
const state = (key: string) => pickupMarkDeps.state(key)
const save = (key: string, value: unknown) => supabaseMorningDeps(new ShopifyClient(), {}).save(key, value)
/** A check's facts, kept so the paper printed from it says what it could not check. */
export async function saveCheck(day: string, check: LastCheck): Promise<void> { await save(checkKey(check.scope, day), check) }
export const loadCheck = async (scope: CheckScope, day: string): Promise<LastCheck | null> => ((await state(checkKey(scope, day))) as LastCheck | null) ?? null
/** The office PC's one copy of a courier's check: true for the request that claims it. */
export const claimPrint = (scope: CheckScope, day: string, by: string): Promise<boolean> => pickupMarkDeps.saveOnce(`${checkKey(scope, day)}:printed`, { at: new Date().toISOString(), by })
export const printedOf = async (scope: CheckScope, day: string): Promise<boolean> => !!(await state(`${checkKey(scope, day)}:printed`))

/** The 4:30 pm list's check over every courier: its facts saved first, so the list stored next reads back with its gap. */
export async function holdListCheck(day: string): Promise<LastCheck> {
  return runCheck('all', day, HOLD_LIST_CHECK_MS)
}
/** A check, run and kept. Never throws: what could not even start is a check that read nothing, told once. */
export async function runCheck(scope: CheckScope, day: string, budget: number, now = new Date()): Promise<LastCheck> {
  let check: LastCheck
  try { check = await lastCheck(now, scope, await lastCheckDeps(), budget) } catch (cause) {
    console.error('last check: not started', text(cause))
    check = { at: now.toISOString(), scope, rows: [], parcels: 0, unchecked: 0, unread: true }
    await raiseAlert(gapAlert(scope, day, UNREAD, []))
  }
  await saveCheck(day, check).catch(cause => console.error('last check: facts not saved', text(cause)))
  return check
}

/** The timed job at each courier's minute (lead, ruling 2). */
export const courierCheckDeps: CourierCheckDeps = { ran: async (courier, day) => !!(await loadCheck(courier, day)), run: (courier, day) => runCheck(courier, day, COURIER_CHECK_MS) }
const papers = (day: string): Promise<CourierPaper[]> => Promise.all((['Delhivery', 'DTDC'] as const).map(async courier => ({ courier, check: await loadCheck(courier, day), printed: await printedOf(courier, day) })))
export const printCheckDeps: PrintCheckDeps = { papers, claim: claimPrint, record: (event, detail, by) => supabaseMorningDeps(new ShopifyClient(), {}).record(event, detail, by) }
/** The office PC's page asks this on every read: a courier's check to print now. Never throws; reads nothing with the
 * switch not on, nor before the first check's minute or after 4:30 pm. */
export async function courierCheckDueNow(now = new Date()): Promise<boolean> {
  if (serverEnv.autoFulfil !== 'on' || !checksPrintable(now)) return false
  try { return !!courierCheckToPrint(now, await papers(istDay(now))) } catch (cause) { console.error('last check: due not read', text(cause)); return false }
}
