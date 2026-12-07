import 'server-only'
import { readFlowOrders, updatedOrderIds } from '@/lib/shopify/flow-orders'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { requestCancel, type CancelInput } from './cancels'
import { noAlert } from './no-alert'
import { dropPages, queuePage, type QueuePageInput } from './pages'
import { react, type Action, type FlowOrder, type Rider, type WatchRow } from './react'
import type { AlertInput } from './types'

/**
 * One tick of the order watcher (D195, design §2.5), every 3 minutes from pg_cron. Two reads: the orders Shopify
 * updated since the last good tick (with 10 minutes' overlap), and every 30 minutes the rows that still carry a live
 * number, in case a hold does not move an order's `updatedAt`. Each order with an unsettled slip row is read fresh and
 * goes through `react`, and its actions are applied in turn. Every write is idempotent (B's unique waiting page and
 * unique cancel, H's alert key, `held_at` written from state), so a doubled or overlapping tick does no harm, and the
 * cursor moves only when the whole tick went through, so a failed or missed tick is read again by the next one.
 */
export const OVERLAP_MS = 10 * 60_000
export const SWEEP_EVERY_MS = 30 * 60_000
export const ACTOR = 'order-watch'
/** `order_flow_state` keys. `watch:cursor` is the start of the last tick that went through: Dispatch shows the watcher
 * red when it is older than 15 minutes (design §2.6). `watch:since` is the first tick: fulfilments before it are not compared. */
export const KEYS = { cursor: 'watch:cursor', since: 'watch:since', sweep: 'watch:sweep' } as const

export interface WatchDeps {
  /** Shopify: the ids of orders updated at or after `since`. */
  updatedSince(since: string): Promise<string[]>
  /** Shopify: these orders, fresh, with cancel and fulfilment facts; one Shopify cannot return is left out. */
  readOrders(ids: readonly string[]): Promise<FlowOrder[]>
  /** The unsettled slip rows of these orders, each with its riders (unsettled rows whose `strip.ridesOn.order` is it). */
  rowsOf(orderIds: readonly string[]): Promise<WatchRow[]>
  /** Every unsettled slip row with a live number of its own, with its riders. */
  sweepRows(): Promise<WatchRow[]>
  saveRow(orderId: string, patch: { held_at?: string | null; settled_at?: string }): Promise<void>
  /** One `events` row for what the watcher changed on one order. */
  record(row: WatchRow, changed: readonly Action[]): Promise<void>
  stamp(key: string): Promise<string | null>
  setStamp(key: string, at: string): Promise<void>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
  dropPages(orderId: string, reason: string, by: string): Promise<number>
  /** `flow_request_cancel`: queues the cancel and takes the number out of use in one statement. */
  requestCancel(input: CancelInput): Promise<'requested' | 'already'>
  raiseAlert(input: AlertInput): Promise<unknown>
}
export interface WatchOutcome { at: string; read: number; swept: number | null; changed: number; failed: { order: string; error: string }[] }

/** Applies one action; true when it changed something (an answer of 'already' changed nothing). */
async function apply(row: WatchRow, action: Action, deps: WatchDeps): Promise<boolean> {
  const order = { orderId: row.order_id, orderNumber: row.order_number, by: ACTOR }
  switch (action.do) {
    case 'cancel': return (await deps.requestCancel({ ...order, courier: action.courier, number: action.number, reason: action.reason })) === 'requested'
    case 'drop': return (await deps.dropPages(row.order_id, action.reason, ACTOR)) > 0
    case 'queue': {
      const page = action.order ? { ...order, orderId: action.order.id, orderNumber: action.order.number } : order
      return (await deps.queuePage({ ...page, kind: action.kind, ...(action.detail ? { detail: action.detail } : {}) })) === 'queued'
    }
    case 'alert': await deps.raiseAlert(action.alert); return true
    case 'held': await deps.saveRow(row.order_id, { held_at: action.at }); return true
    case 'settle': await deps.saveRow(row.order_id, { settled_at: action.at }); return true
  }
}

export async function watch(now: Date, deps: WatchDeps): Promise<WatchOutcome> {
  const at = now.toISOString()
  const [cursor, since, swept] = await Promise.all([deps.stamp(KEYS.cursor), deps.stamp(KEYS.since), deps.stamp(KEYS.sweep)])
  if (!since) await deps.setStamp(KEYS.since, at)
  const outcome: WatchOutcome = { at, read: 0, swept: null, changed: 0, failed: [] }
  const done = new Set<string>()
  const run = async (rows: readonly WatchRow[]) => {
    const todo = rows.filter(row => !done.has(row.order_id))
    if (!todo.length) return
    const fresh = new Map((await deps.readOrders(todo.map(row => row.order_id))).map(order => [order.id, order]))
    for (const row of todo) {
      const order = fresh.get(row.order_id)
      if (!order) continue
      done.add(row.order_id)
      const changed: Action[] = []
      try { for (const action of react(row, order, now, since ?? at)) if (await apply(row, action, deps)) changed.push(action) }
      catch (cause) { outcome.failed.push({ order: row.order_name, error: cause instanceof Error ? cause.message : String(cause) }) }
      if (!changed.length) continue
      outcome.changed += changed.length
      await deps.record(row, changed).catch(cause => console.error('order watch event not written', row.order_name, cause))
    }
  }

  const ids = await deps.updatedSince(new Date(Date.parse(cursor ?? at) - OVERLAP_MS).toISOString())
  outcome.read = ids.length
  await run(ids.length ? await deps.rowsOf(ids) : [])
  if (!swept || now.getTime() - Date.parse(swept) >= SWEEP_EVERY_MS) {
    const rows = (await deps.sweepRows()).filter(row => !done.has(row.order_id))
    outcome.swept = rows.length
    await run(rows)
    await deps.setStamp(KEYS.sweep, at)
  }
  // ponytail: an order that fails on every tick holds the cursor back, so the read window grows and Dispatch shows the
  // watcher red after 15 minutes with the failure named (hard rule 4: a human looks). Per-order cursors if that ever bites.
  if (!outcome.failed.length) await deps.setStamp(KEYS.cursor, at)
  return outcome
}

const ROW = 'id,order_id,order_name,order_number,mark,strip,held_at,address_key,lines'
const READ_FAILED = 'The slip rows could not be read.'
const chunks = <T>(items: readonly T[], size = 200): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))

/** The watcher's rows and state in Supabase, Shopify through one client, B's queue and cancels, and the alert door. */
export function supabaseWatchDeps(client: ShopifyClient, raiseAlert: WatchDeps['raiseAlert']): WatchDeps {
  const shop = client.config.storeDomain
  const db = () => supabaseServer()
  const unsettled = () => db().from('slip_prints').select(ROW).eq('shop_domain', shop).is('settled_at', null).neq('mark', 'BASELINE')
  // ponytail: jsonb path filters without an index, as `liveSlips` (D191); slip_prints grows ~100 rows a day.
  const withRiders = async (rows: WatchRow[]): Promise<WatchRow[]> => {
    const riders = new Map<number, Rider[]>()
    for (const part of chunks(rows.map(row => String(row.order_number)))) {
      const { data, error } = await db().from('slip_prints').select('order_id,order_number,held_at,on:strip->ridesOn->>order').eq('shop_domain', shop).is('settled_at', null).in('strip->ridesOn->>order', part)
      if (error) throw new Error(READ_FAILED)
      for (const rider of (data ?? []) as unknown as (Rider & { on: string })[]) riders.set(Number(rider.on), [...(riders.get(Number(rider.on)) ?? []), { order_id: rider.order_id, order_number: rider.order_number, held_at: rider.held_at }])
    }
    return rows.map(row => ({ ...row, riders: riders.get(row.order_number) ?? [] }))
  }
  return {
    updatedSince: since => updatedOrderIds(client, since),
    readOrders: ids => readFlowOrders(client, ids),
    rowsOf: async ids => {
      const rows: WatchRow[] = []
      for (const part of chunks(ids)) {
        const { data, error } = await unsettled().in('order_id', part)
        if (error) throw new Error(READ_FAILED)
        rows.push(...((data ?? []) as unknown as WatchRow[]))
      }
      return withRiders(rows)
    },
    sweepRows: async () => {
      const { data, error } = await unsettled().neq('strip->tracking->>number', '').limit(1000)
      if (error) throw new Error(READ_FAILED)
      return withRiders((data ?? []) as unknown as WatchRow[])
    },
    saveRow: async (orderId, patch) => {
      const { error } = await db().from('slip_prints').update(patch).eq('shop_domain', shop).eq('order_id', orderId)
      if (error) throw new Error('The slip row could not be updated.')
    },
    record: async (row, changed) => {
      const { error } = await db().from('events').insert({ entity_type: 'slip_print', entity_id: row.id, event: 'order_flow.watched', detail: { order: row.order_number, changed }, actor: ACTOR })
      if (error) throw new Error(error.message)
    },
    stamp: async key => {
      const { data, error } = await db().from('order_flow_state').select('value').eq('shop_domain', shop).eq('key', key).maybeSingle()
      if (error) throw new Error('The watcher state could not be read.')
      const value = (data?.value ?? null) as { at?: unknown } | null
      return typeof value?.at === 'string' ? value.at : null
    },
    setStamp: async (key, at) => {
      const { error } = await db().from('order_flow_state').upsert({ shop_domain: shop, key, value: { at }, updated_at: new Date().toISOString() }, { onConflict: 'shop_domain,key' })
      if (error) throw new Error('The watcher state could not be saved.')
    },
    queuePage, dropPages, requestCancel, raiseAlert,
  }
}

/** The cron route's tick. Alerts go to B's `noAlert` until package H's `raiseAlert` is merged (the lead swaps this one import). */
export async function runWatch(now = new Date()): Promise<WatchOutcome> {
  const outcome = await watch(now, supabaseWatchDeps(new ShopifyClient(), noAlert))
  if (outcome.failed.length) {
    const { error } = await supabaseServer().from('events').insert({ entity_type: 'order_watch', entity_id: null, event: 'order_flow.watch_failed', detail: outcome, actor: ACTOR })
    if (error) console.error('order watch failure not recorded', error.message)
  }
  return outcome
}
