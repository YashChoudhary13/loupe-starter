import type { CourierId } from '@/lib/couriers/types'
import { react, type Action, type FlowOrder, type ReactContext, type WatchRow } from './react'
import type { AlertInput, CancelReason, PageDetail, PageKind } from './types'

/**
 * One tick of the order watcher (D195, design §2.5), every 3 minutes from pg_cron. Two reads: the orders Shopify
 * updated since the last good tick (with 10 minutes' overlap), and every 30 minutes the rows that still carry a live
 * number, read by id, in case a hold does not move an order's `updatedAt`. Each order with an unsettled slip row goes
 * through `react`, and its actions are applied in turn. Every write is idempotent (B's unique waiting page and unique
 * cancel, H's alert key, `held_at` written from state), so a doubled or overlapping tick does no harm, and the cursor
 * moves only when the whole tick went through, so a failed or missed tick is read again by the next one.
 */
export const OVERLAP_MS = 10 * 60_000
export const SWEEP_EVERY_MS = 30 * 60_000
export const ACTOR = 'order-watch'
/** `order_flow_state` keys. `watch:cursor` is the start of the last tick that went through: Dispatch shows the watcher
 * red when it is older than 15 minutes (design §2.6). `watch:since` is the first tick: fulfilments before it are not compared. */
export const KEYS = { cursor: 'watch:cursor', since: 'watch:since', sweep: 'watch:sweep' } as const

export interface WatchDeps extends Omit<ReactContext, 'compareFrom'> {
  /** Shopify: orders updated at or after `since`, read with the slip fragment plus cancel and fulfilment facts. */
  updatedSince(since: string): Promise<FlowOrder[]>
  /** Shopify: these orders by id; one Shopify cannot return is left out. */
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
  // Package B
  queuePage(input: { orderId: string; orderNumber: number; kind: PageKind; detail?: PageDetail; by: string }): Promise<'queued' | 'already'>
  dropPages(orderId: string, reason: string, by: string): Promise<number>
  /** `flow_request_cancel`: queues the cancel and takes the number out of use in one statement. */
  requestCancel(input: { orderId: string; orderNumber: number; courier: CourierId; number: string; reason: CancelReason; by: string }): Promise<'requested' | 'already'>
  // Package H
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
  const ctx: ReactContext = { liveNumbers: deps.liveNumbers, assignedNumber: deps.assignedNumber, compareFrom: since ?? at }
  const outcome: WatchOutcome = { at, read: 0, swept: null, changed: 0, failed: [] }
  const done = new Set<string>()
  const run = async (orders: readonly FlowOrder[], rows: readonly WatchRow[]) => {
    const byId = new Map(orders.map(order => [order.id, order]))
    for (const row of rows) {
      const fresh = byId.get(row.order_id)
      if (!fresh || done.has(row.order_id)) continue
      done.add(row.order_id)
      const changed: Action[] = []
      try { for (const action of react(row, fresh, now, ctx)) if (await apply(row, action, deps)) changed.push(action) }
      catch (cause) { outcome.failed.push({ order: row.order_name, error: cause instanceof Error ? cause.message : String(cause) }) }
      if (!changed.length) continue
      outcome.changed += changed.length
      await deps.record(row, changed).catch(cause => console.error('order watch event not written', row.order_name, cause))
    }
  }

  const updated = await deps.updatedSince(new Date(Date.parse(cursor ?? at) - OVERLAP_MS).toISOString())
  outcome.read = updated.length
  await run(updated, updated.length ? await deps.rowsOf(updated.map(order => order.id)) : [])
  if (!swept || now.getTime() - Date.parse(swept) >= SWEEP_EVERY_MS) {
    const rows = (await deps.sweepRows()).filter(row => !done.has(row.order_id))
    outcome.swept = rows.length
    await run(rows.length ? await deps.readOrders(rows.map(row => row.order_id)) : [], rows)
    await deps.setStamp(KEYS.sweep, at)
  }
  // ponytail: an order that fails on every tick holds the cursor back, so the read window grows and Dispatch shows the
  // watcher red after 15 minutes with the failure named (hard rule 4: a human looks). Per-order cursors if that ever bites.
  if (!outcome.failed.length) await deps.setStamp(KEYS.cursor, at)
  return outcome
}
