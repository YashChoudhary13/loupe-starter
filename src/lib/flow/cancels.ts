import 'server-only'
import { randomUUID } from 'node:crypto'
import type { CourierId, Couriers } from '@/lib/couriers/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import type { AlertInput, CancelReason } from './types'

/**
 * Tracking numbers cancelled at the courier (D192, R4.1, R4.3, R5.1, R5.2, R3.7). `requestCancel` moves the number off the
 * slip row and queues its cancel in one SQL call, so from that moment no scan can send on it; `runDueCancels` (the
 * number-cancels cron, every 3 minutes) does the courier call under a lease. A refusal is tried again every 5 minutes for
 * 2 hours, each time asking the courier whether the parcel was picked up; then the owner gets one alert and Loupe does
 * nothing more (R4.3, hard rule 4). A cancel the courier accepts is followed by one tracking read, because Delhivery
 * accepts a cancel for a parcel already in transit: any state but booked or cancelled alerts the owner (design 2.4 point
 * 23); a read that fails is tried on the next runs, three reads in all.
 */
export interface CancelInput { orderId: string; orderNumber: number; courier: CourierId; number: string; reason: CancelReason; by: string }
export type CancelState = 'due' | 'working' | 'tracking' | 'done' | 'picked_up' | 'gave_up'
/** `done_at` set while the row is claimed: the courier cancelled it and its tracking read is still owed (`track_tries` so far). */
export interface NumberCancel { id: string; order_id: string; order_number: number; courier: CourierId; number: string; reason: CancelReason; state: CancelState; tries: number; track_tries: number; next_try_at: string; last_error: string | null; lease_token: string | null; created_at: string; done_at: string | null }
export const RETRY_MS = 5 * 60_000
export const GIVE_UP_MS = 2 * 60 * 60_000
const TRACK_READS = 3
const shop = () => new ShopifyClient().config.storeDomain
const record = async (cancelId: string | null, event: string, detail: Record<string, unknown>, by: string) => {
  const { error } = await supabaseServer().from('events').insert({ entity_type: 'number_cancel', entity_id: cancelId, event, detail, actor: by })
  if (error) console.error('number cancel event not written', event, error.message)
}

/** Queues the cancel and takes the number off the row (tracking.number or a box → tracking.cancelled) in one statement.
 * 'already' when this number was queued before; the row is still made safe. */
export async function requestCancel(input: CancelInput): Promise<'requested' | 'already'> {
  const { data, error } = await supabaseServer().rpc('flow_request_cancel', { p_shop: shop(), p_order_id: input.orderId, p_order_number: input.orderNumber, p_courier: input.courier, p_number: input.number, p_reason: input.reason, p_by: input.by })
  if (error || (data !== 'requested' && data !== 'already')) throw new Error(`The cancel of ${input.number} could not be queued. Try again.`)
  if (data === 'requested') await record(null, 'cancel.requested', { order: input.orderNumber, courier: input.courier, number: input.number, reason: input.reason }, input.by)
  return data
}

export interface CancelDeps {
  claim(token: string): Promise<NumberCancel[]>
  /** Writes the outcome while the lease is still this run's; false when another run took the row. */
  settle(id: string, token: string, fields: { state: CancelState; next_try_at?: string; last_error?: string | null; done_at?: string | null; track_tries?: number }): Promise<boolean>
  couriers: Couriers
  alert(input: AlertInput): Promise<unknown>
  record(cancelId: string, event: string, detail: Record<string, unknown>): Promise<void>
  newToken(): string
}
export interface CancelRun { due: number; done: number; retried: number; pickedUp: number; gaveUp: number }
const why = (cause: unknown) => (cause instanceof Error ? cause.message : 'The courier did not answer.').slice(0, 300)

export async function runDueCancels(now: Date, deps: CancelDeps): Promise<CancelRun> {
  const token = deps.newToken()
  const due = await deps.claim(token)
  const run: CancelRun = { due: due.length, done: 0, retried: 0, pickedUp: 0, gaveUp: 0 }
  for (const cancel of due) {
    const courier = deps.couriers[cancel.courier]
    const at = now.toISOString(), what = { order: cancel.order_number, courier: cancel.courier, number: cancel.number, reason: cancel.reason, tries: cancel.tries }
    let error: string
    try {
      if (!courier) throw new Error(`${cancel.courier} is not set up in Loupe, so the number cannot be cancelled from here.`)
      if (!cancel.done_at) {
        await courier.cancel(cancel.number)
        await deps.record(cancel.id, 'cancel.done', what)
      }
    } catch (cause) { error = why(cause); await refused(cancel, error); continue }
    // Point 23: cancelled at the courier; one read says whether the parcel had already left.
    const reads = cancel.track_tries + 1, read = await courier!.track([cancel.number]).then(found => found.get(cancel.number) ?? { state: 'unknown' as const, raw: 'not in the answer', at: null }, (cause: unknown) => why(cause))
    if (typeof read === 'string') {
      const last = reads >= TRACK_READS
      if (await deps.settle(cancel.id, token, { state: last ? 'done' : 'tracking', done_at: cancel.done_at ?? at, track_tries: reads, last_error: `tracking not read: ${read}`, ...(last ? {} : { next_try_at: new Date(now.getTime() + RETRY_MS).toISOString() }) })) { if (last) run.done++; else run.retried++ }
      continue
    }
    if (!(await deps.settle(cancel.id, token, { state: 'done', done_at: cancel.done_at ?? at, track_tries: reads, last_error: null }))) continue
    run.done++
    if (read.state === 'booked' || read.state === 'cancelled') continue
    run.pickedUp++
    await deps.record(cancel.id, 'cancel.left', { ...what, tracked: read.state, raw: read.raw })
    await deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} cancelled ${cancel.number} (Qimati${cancel.order_number}), but its parcel reads "${read.raw}": it may have left with a cancelled number.`, lines: [`Why it was cancelled: ${cancel.reason}.`, 'Check the parcel with the courier; Loupe does nothing more.'], orders: [cancel.order_number] })
  }
  return run

  async function refused(cancel: NumberCancel, error: string): Promise<void> {
    const courier = deps.couriers[cancel.courier]
    const at = now.toISOString(), what = { order: cancel.order_number, courier: cancel.courier, number: cancel.number, reason: cancel.reason, tries: cancel.tries }
    // R4.3: refused. Has the courier got the parcel? Then the owner is told once and Loupe does nothing more.
    const state = courier ? await courier.track([cancel.number]).then(found => found.get(cancel.number)?.state, () => undefined) : undefined
    if (state === 'picked_up' || state === 'delivered' || state === 'returned') {
      if (!(await deps.settle(cancel.id, token, { state: 'picked_up', last_error: error, done_at: at }))) return
      run.pickedUp++
      await deps.record(cancel.id, 'cancel.picked_up', { ...what, error, tracked: state })
      await deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} has picked up Qimati${cancel.order_number}'s parcel, but its number ${cancel.number} was meant to be cancelled.`, lines: [`Why it was cancelled: ${cancel.reason}.`, `The courier said: ${error}`, 'Loupe does nothing more; check the parcel with the courier.'], orders: [cancel.order_number] })
      return
    }
    if (now.getTime() - Date.parse(cancel.created_at) >= GIVE_UP_MS) {
      if (!(await deps.settle(cancel.id, token, { state: 'gave_up', last_error: error, done_at: at }))) return
      run.gaveUp++
      await deps.record(cancel.id, 'cancel.gave_up', { ...what, error })
      await deps.alert({ kind: 'cancel_failed', key: `cancel_failed:${cancel.courier}:${cancel.number}`, headline: `${cancel.courier} would not cancel ${cancel.number} (Qimati${cancel.order_number}) for 2 hours.`, lines: [`Why it was cancelled: ${cancel.reason}.`, `The courier said: ${error}`, 'Cancel it on the courier\'s site; Loupe has stopped trying.'], orders: [cancel.order_number] })
      return
    }
    if (await deps.settle(cancel.id, token, { state: 'due', next_try_at: new Date(now.getTime() + RETRY_MS).toISOString(), last_error: error })) { run.retried++; await deps.record(cancel.id, 'cancel.refused', { ...what, error }) }
  }
}

/** The cancel queue in Supabase, for the cron route. */
export function supabaseCancelDeps(couriers: Couriers, alert: CancelDeps['alert']): CancelDeps {
  return {
    couriers, alert, newToken: randomUUID,
    claim: async token => {
      const { data, error } = await supabaseServer().rpc('flow_claim_cancels', { p_shop: shop(), p_token: token, p_lease_seconds: 120, p_limit: 50 })
      if (error) throw new Error('The cancels due could not be read.')
      return ((data ?? []) as NumberCancel[]).map(row => ({ ...row }))
    },
    settle: async (id, token, fields) => {
      const { data, error } = await supabaseServer().from('number_cancels').update({ ...fields, lease_token: null, lease_until: null }).eq('id', id).eq('lease_token', token).select('id')
      if (error) { console.error('number cancel not settled', id, error.message); return false }
      return (data ?? []).length === 1
    },
    record: (cancelId, event, detail) => record(cancelId, event, detail, 'loupe'),
  }
}
