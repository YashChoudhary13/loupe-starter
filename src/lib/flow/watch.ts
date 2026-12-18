import 'server-only'
import { randomUUID } from 'node:crypto'
import { proofReader } from '@/lib/couriers'
import type { Picked } from '@/lib/couriers/proof'
import type { CourierId } from '@/lib/couriers/types'
import { serverEnv } from '@/lib/env'
import { readFlowOrders, updatedOrderIds } from '@/lib/shopify/flow-orders'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { raiseAlert } from './alerts'
import { isKept, keepPicked, requestCancel, type CancelAnswer, type CancelInput } from './cancels'
import { istDay, windowDay } from './day'
import { liveNumbers } from './numbers'
import { dropPages, queuePage, type QueuePageInput } from './pages'
import { heldReason, officeClosed, react, type Action, type FlowOrder, type Rider, type Traveller, type WatchContext, type WatchRow } from './react'
import { handCourier, WAITING_STATES } from './summary'
import type { AlertInput } from './types'

/**
 * One tick of the order watcher (D195, design §2.5), every 3 minutes from pg_cron. Two reads: the orders Shopify
 * updated since the last good tick (with 10 minutes' overlap), and every 30 minutes the rows that still carry a live
 * number or still carry riders, in case a change does not move an order's `updatedAt`. Each order with an unsettled
 * slip row is read fresh with its riders and goes through `react`, 25 at a time so a read is acted on within seconds,
 * and its actions are applied in turn. One tick runs at a time (a lease in `order_flow_state`); every write is
 * idempotent besides (B's unique waiting page and unique cancel, H's alert key), and the cursor moves only when the
 * whole tick went through, so a failed or missed tick is read again by the next one.
 */
export const OVERLAP_MS = 10 * 60_000
export const SWEEP_EVERY_MS = 30 * 60_000
/** A tick that dies keeps the next ones out this long; Dispatch shows the watcher red after 15 minutes. A tick stops
 * taking new batches 2 minutes before its lease runs out, so two ticks never overlap; the next one goes on from state. */
export const LEASE_MS = 10 * 60_000
const STOP_AFTER_MS = LEASE_MS - 2 * 60_000
export const ACTOR = 'order-watch'
const BATCH = 25
/** `order_flow_state` keys. `watch:cursor` is the start of the last tick that went through: Dispatch shows the watcher
 * red when it is older than 15 minutes (design §2.6). `watch:since` is the first tick: fulfilments before it are not
 * compared. `watch:holds` marks the one pass over rows printed as HOLD before the watcher existed. */
export const KEYS = { cursor: 'watch:cursor', since: 'watch:since', sweep: 'watch:sweep', holds: 'watch:holds' } as const

export interface WatchDeps {
  /** One tick at a time: true when this token now holds the lease until `until`; false while another tick holds it. */
  claim(token: string, now: string, until: string): Promise<boolean>
  free(token: string): Promise<void>
  /** Shopify: the ids of orders updated at or after `since`. */
  updatedSince(since: string): Promise<string[]>
  /** Shopify: these orders, fresh, with cancel and fulfilment facts; one Shopify cannot return is left out. */
  readOrders(ids: readonly string[]): Promise<FlowOrder[]>
  /** The unsettled slip rows of these orders and of the orders they ride on (R1.11: a rider's edit weighs its carrier's
   * parcel), each with its riders (every row whose `strip.ridesOn.order` is it, without `order`) and, for a rider,
   * `parcelCancelled` (the numbers cancelled on the slip of the order it rides on). */
  rowsOf(orderIds: readonly string[]): Promise<WatchRow[]>
  /** The same for every unsettled row with a live number of its own or an unsettled rider, every unsettled row of these
   * window days, and every one with a page printed since `printedSince` (a released or new-address page of an older
   * window): a hold on a parcel without a number must be seen too (R4.8). */
  sweepRows(recent: { days: readonly string[]; printedSince: string }): Promise<WatchRow[]>
  /** Unsettled rows printed as HOLD or CLUB + HOLD with no `held_at` (rows from before B went live). */
  oldHoldRows(): Promise<WatchRow[]>
  /** When a print request last printed, or null. */
  lastPrintAt(): Promise<string | null>
  saveRow(orderId: string, patch: { held_at?: string; settled_at?: string }, expected?: WatchRow['strip']['ownerCancel']): Promise<void>
  /** ED (lead): the orders with an `added` page still to print, and those with one printed since `printedSince`. */
  addedPages(printedSince: string): Promise<{ waiting: string[]; printed: string[] }>
  /** ED, the heal: the unsettled rows flagged `edited`, and the unsettled rows of these orders, as `rowsOf` gives them. */
  editedRows(orderIds: readonly string[]): Promise<WatchRow[]>
  /** ED: `strip.edited` set or removed in one statement (`flow_patch_strip`), every other key as it stands. */
  markEdited(orderId: string, on: boolean): Promise<void>
  /** One `events` row for what the watcher changed on one order. */
  record(row: WatchRow, changed: readonly Action[]): Promise<void>
  stamp(key: string): Promise<string | null>
  setStamp(key: string, at: string): Promise<void>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
  dropPages(orderId: string, reason: string, by: string): Promise<number>
  /** `flow_request_cancel`: queues the cancel and takes the number out of use in one statement. 'unknown': the row no
   * longer holds that number (B booked or moved it meanwhile); nothing was queued, nothing changed. */
  requestCancel(input: CancelInput): Promise<CancelAnswer>
  /** H: 'already' (a repeated key) is no change; any other answer is. */
  /** H (D198): stores the alert, then sends it; never throws. 'already' = this key was raised before (no change);
   * 'failed' = it could not be stored, so the tick stops this order and raises it again next time. */
  raiseAlert(input: AlertInput): Promise<'raised' | 'already' | 'failed'>
  /** D215 (review, defect 1): P3's strict proof, given only with AUTO_FULFIL on, for a late hold whose wait has ended. */
  proof?: LateProof
}
/** `read`: whether the courier has these parcels (`pickedUp`; `booked`: when Loupe booked each, epoch ms). `kept`: the number was
 * found with the courier before, a `picked_up` cancel (R4.3's state) that never cancelled it. `keep`: record it so; the number stays
 * live on the slip. P3 never fulfils a kept number by itself: it raises one `kept` alert (D217). */
export interface LateProof {
  read(courier: CourierId, numbers: readonly string[], booked: ReadonlyMap<string, number>): Promise<Map<string, Picked>>
  kept(courier: CourierId, number: string): Promise<boolean>
  keep(input: CancelInput): Promise<void>
}
export interface WatchOutcome { at: string; skipped?: true; read: number; swept: number | null; changed: number; failed: { order: string; error: string }[] }

/** Applies one action; true when it changed something (an answer of 'already' changed nothing). 'waits': requestCancel held the
 * cancel back (D215 seam C), so the row is not settled this time and the next read asks again. 'kept': the courier has it. */
async function apply(row: WatchRow, action: Action, deps: WatchDeps, now: Date): Promise<boolean | 'waits' | 'kept'> {
  const order = { orderId: row.order_id, orderNumber: row.order_number, by: ACTOR }
  switch (action.do) {
    case 'cancel': {
      const answer = await deps.requestCancel({ ...order, courier: action.courier, number: action.number, reason: action.reason, ...(row.riders?.length ? { riders: row.riders.map(r => r.order_number) } : {}) })
      return answer === 'kept' ? 'kept' : answer === 'morning' || answer === 'unread' ? 'waits' : answer === 'requested'
    }
    case 'ask': {
      const asked = deps.proof ? await ask(row, action, deps.proof, deps, now) : 'unproven'
      if (asked !== 'unproven') return asked
      let cancelled = false // every box unproven: every number goes, as R4.1
      for (const number of action.numbers) cancelled = (await deps.requestCancel({ ...order, courier: action.courier, number, reason: 'hold' })) === 'requested' || cancelled
      return cancelled
    }
    case 'drop': return (await deps.dropPages(row.order_id, action.reason, ACTOR)) > 0
    case 'queue': {
      const page = action.order ? { ...order, orderId: action.order.id, orderNumber: action.order.number } : order
      const stoppedNumber = serverEnv.ownerCancel && !action.order && row.strip.ownerCancel?.number
      return (await deps.queuePage({ ...page, ...(stoppedNumber ? { stoppedNumber } : {}), kind: action.kind, ...(action.detail ? { detail: action.detail } : {}) })) === 'queued'
    }
    case 'alert': {
      const answer = await deps.raiseAlert(action.alert)
      if (answer === 'failed') throw new Error(`The alert ${action.alert.key} could not be stored.`)
      return answer === 'raised'
    }
    case 'held': await deps.saveRow(row.order_id, { held_at: action.at }); return true
    case 'settle': await deps.saveRow(row.order_id, { settled_at: action.at }, row.strip.ownerCancel); return true
    case 'edited': await deps.markEdited(row.order_id, action.on); return true
  }
}

/** D215 (review, defect 1): a late hold's wait has ended, so the courier is asked before its number is cancelled. Proven: it is
 * not cancelled, it is kept as picked up, and the owner and the team are told once. Not known (not read, an unknown event): nothing
 * is cancelled, the next sweep asks again, and the owner hears "could not be read" once a day. 'unproven': cancelled as R4.1. */
async function ask(row: WatchRow, { courier, numbers }: Extract<Action, { do: 'ask' }>, proof: LateProof, deps: WatchDeps, now: Date): Promise<boolean | 'unproven'> {
  if ((await Promise.all(numbers.map(number => proof.kept(courier, number)))).every(Boolean)) return false // found with the courier before: the owner decides
  const answers = await proof.read(courier, numbers, new Map(numbers.flatMap(number => (row.booked?.[number] ? [[number, Date.parse(row.booked[number]!)] as [string, number]] : []))))
  const picked = numbers.map(number => answers.get(number) ?? { state: 'unknown' as const, why: 'not read' })
  if (picked.every(answer => answer.state === 'unproven')) return 'unproven'
  // Seam B: one decision for the order's boxes. Any box not read waits; every box proven, or some proven and some not, keeps them all.
  const when = (at: number) => `${new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} on ${new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`
  const unread = picked.find(answer => answer.state === 'unknown'), proven = picked.flatMap(answer => (answer.state === 'proven' ? [answer] : [])), mixed = !unread && proven.length < numbers.length
  const not = numbers.filter((_, at) => picked[at]!.state !== 'proven'), first = proven.sort((a, b) => a.at - b.at)[0], many = numbers.length > 1
  const alert: AlertInput = unread
    ? { kind: 'cancel_failed', key: `cancel_failed:${courier}:${numbers[0]}:unread:${istDay(now)}`, headline: `${row.order_name}'s ${courier} number${many ? 's' : ''} ${numbers.join(', ')} ${many ? 'are' : 'is'} not cancelled: ${courier} could not be read (${unread.state === 'unknown' ? unread.why : ''}).`, lines: [`It was put on hold after the pickup time. Loupe asks ${courier} again at the next sweep, every 30 minutes.`], orders: [row.order_number], team: true }
    : mixed ? { kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${courier}:${numbers[0]}:mixed`, headline: `${row.order_name} was put on hold after the pickup time: one box is with the courier, one is not.`, lines: [`${courier} has ${numbers.filter(number => !not.includes(number)).join(', ')}; not ${not.join(', ')}.`, 'Nothing is cancelled. Ask the owner.'], orders: [row.order_number] }
      : { kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${courier}:${numbers[0]}`, headline: `${row.order_name} was put on hold after the pickup time, but ${courier} has the parcel (${first!.by}, ${when(first!.at)}).`, lines: [`Its number${many ? 's' : ''} ${numbers.join(', ')} ${many ? 'are' : 'is'} not cancelled.`, 'Ask the owner.'], orders: [row.order_number] }
  const raised = await deps.raiseAlert(alert)
  if (raised === 'failed') throw new Error(`The alert ${alert.key} could not be stored.`)
  if (!unread) for (const number of numbers) await proof.keep({ orderId: row.order_id, orderNumber: row.order_number, courier, number, reason: 'hold', by: ACTOR }) // after its alert, so a failed keep asks again
  return !unread || raised === 'raised'
}

/** `clock` is wall time, for the lease only; `now` is the tick's time for every rule. */
export async function watch(now: Date, deps: WatchDeps, options: { token?: string; clock?: () => number } = {}): Promise<WatchOutcome> {
  const { token = randomUUID(), clock = Date.now } = options, started = clock()
  let outOfTime = false, stopChanged = false
  const at = now.toISOString()
  const outcome: WatchOutcome = { at, read: 0, swept: null, changed: 0, failed: [] }
  if (!(await deps.claim(token, at, new Date(now.getTime() + LEASE_MS).toISOString()))) return { ...outcome, skipped: true }
  try {
    const [cursor, since, swept, holds, lastPrint] = await Promise.all([deps.stamp(KEYS.cursor), deps.stamp(KEYS.since), deps.stamp(KEYS.sweep), deps.stamp(KEYS.holds), deps.lastPrintAt()])
    if (!since) await deps.setStamp(KEYS.since, at)
    // ED (lead): read once, so every pass of the tick knows which orders an `added` page still waits for; unread, no flag is
    // removed this tick (a flag kept too long is a stop the next tick lifts).
    const added = await deps.addedPages(cursor ?? at).catch(cause => { outcome.failed.push({ order: 'edited orders', error: cause instanceof Error ? cause.message : String(cause) }); return undefined })
    const ctx: WatchContext = { compareFrom: since ?? at, officeClosed: officeClosed(now, lastPrint), added: added && new Set(added.waiting), ...(serverEnv.autoFulfil === 'on' ? { autoFulfil: true } : {}) }
    const done = new Set<string>()
    const fail = (row: WatchRow, cause: unknown) => outcome.failed.push({ order: row.order_name, error: cause instanceof Error ? cause.message : String(cause) })
    /** Reads a batch fresh (rows and their riders) and hands each row with its order to `act`. */
    const each = async (rows: readonly WatchRow[], act: (row: WatchRow, order: FlowOrder) => Promise<void>) => {
      const todo = rows.filter(row => !done.has(row.order_id))
      for (let start = 0; start < todo.length; start += BATCH) {
        if (outOfTime || clock() - started > STOP_AFTER_MS) {
          if (!outOfTime) outcome.failed.push({ order: 'the rest of this tick', error: 'The tick ran out of its turn; the next tick goes on.' })
          outOfTime = true
          return
        }
        const batch = todo.slice(start, start + BATCH)
        const ids = [...new Set(batch.flatMap(row => [row.order_id, ...[...(row.riders ?? []), ...(row.travellers ?? [])].map(other => other.order_id)]))]
        const fresh = new Map((await deps.readOrders(ids)).map(order => [order.id, order]))
        for (const row of batch) {
          const order = fresh.get(row.order_id)
          if (!order || done.has(row.order_id)) continue
          done.add(row.order_id)
          const withOrders = <T extends Rider>(others: readonly T[] = []) => others.map(other => ({ ...other, order: fresh.get(other.order_id) ?? null }))
          await act({ ...row, riders: withOrders(row.riders), travellers: withOrders(row.travellers) }, order)
        }
      }
    }
    const run = (rows: readonly WatchRow[]) => each(rows, async (row, order) => {
      const changed: Action[] = []
      let waits = false, stays = false
      try {
        const actions = react(row, order, now, ctx)
        if (serverEnv.ownerCancel && actions.some(action => action.do === 'settle')) {
          // Check before even dropping pages or raising a mismatch. Leave both cursors in place for a fresh judgement next tick.
          const current = (await deps.rowsOf([row.order_id])).find(r => r.order_id === row.order_id)
          const stop = current?.strip.ownerCancel, read = row.strip.ownerCancel
          if (!current || stop?.number !== read?.number || stop?.at !== read?.at) { stopChanged = true; return }
        }
        for (const action of actions) {
          if (waits && action.do === 'settle') continue // D215 seam C: kept watched until its cancel goes
          if (stays && action.do === 'queue' && action.kind === 'club' && action.order) continue // re-check 4: its riders stay on a number that did not go
          const done = await apply(row, action, deps, now)
          if (done === 'waits' || done === 'kept') { waits ||= done === 'waits'; stays = true }
          else if (done) changed.push(action)
        }
      }
      catch (cause) { fail(row, cause) }
      if (!changed.length) return
      outcome.changed += changed.length
      await deps.record(row, changed).catch(cause => console.error('order watch event not written', row.order_name, cause))
    })

    // Once: rows printed as HOLD before B went live have no held_at. Those still held get their slip's print time, so
    // their release prints "Hold -> In progress"; no cancel (a HOLD slip was never booked) and no alert (lead, D195).
    if (!holds) {
      const missed: string[] = []
      await each(await deps.oldHoldRows(), async (row, order) => {
        if (!heldReason(order)) return
        try { await deps.saveRow(row.order_id, { held_at: row.printed_at }); outcome.changed++; await deps.record(row, [{ do: 'held', at: row.printed_at }]).catch(() => undefined) }
        catch (cause) { fail(row, cause); missed.push(row.order_id) }
      })
      // The marked rows go on to the reads below. One whose mark failed stays out of this tick: `react` would take its
      // empty held_at for a new hold (a wrong alert, today's time); the next tick's pass tries it again (review-e).
      done.clear()
      missed.forEach(id => done.add(id))
      if (!missed.length && !outOfTime) await deps.setStamp(KEYS.holds, at)
    }
    // A failed read of the changed orders is recorded and the sweep still runs: the backstop must not fall with it.
    try {
      const ids = await deps.updatedSince(new Date(Date.parse(cursor ?? at) - OVERLAP_MS).toISOString())
      outcome.read = ids.length
      if (ids.length) await run(await deps.rowsOf(ids))
    } catch (cause) { outcome.failed.push({ order: 'changed orders', error: cause instanceof Error ? cause.message : String(cause) }) }
    // ED (lead), the heal, every tick: every flagged row (removed once its lines match again, or its page queued again), every
    // order with an `added` page still to print, and every one whose `added` page printed since the last good tick: a print
    // request erases a flag it read, also one set again by an edit made while it printed (its page then waited as claimed).
    if (added) {
      try { await run(await deps.editedRows([...added.waiting, ...added.printed])) }
      catch (cause) { outcome.failed.push({ order: 'edited orders', error: cause instanceof Error ? cause.message : String(cause) }) }
    }
    if (!swept || now.getTime() - Date.parse(swept) >= SWEEP_EVERY_MS) {
      const before = outcome.failed.length
      const dayAgo = new Date(now.getTime() - 86_400_000)
      const rows = (await deps.sweepRows({ days: [windowDay(now), windowDay(dayAgo)], printedSince: new Date(dayAgo.getTime() - 86_400_000).toISOString() })).filter(row => !done.has(row.order_id))
      outcome.swept = rows.length
      await run(rows)
      if (!stopChanged && outcome.failed.length === before) await deps.setStamp(KEYS.sweep, at) // a failed row is swept again next tick
    }
    // ponytail: an order that fails on every tick holds the cursor back, so the read window grows and Dispatch shows the
    // watcher red after 15 minutes with the failure named (hard rule 4: a human looks). Per-order cursors if that ever bites.
    if (!stopChanged && !outcome.failed.length) await deps.setStamp(KEYS.cursor, at)
    return outcome
  } finally {
    await deps.free(token).catch(cause => console.error('order watch lease not freed', cause))
  }
}

const ROW = 'id,order_id,order_name,order_number,mark,strip,printed_at,window_day,held_at,address_key,lines'
const READ_FAILED = 'The slip rows could not be read.'
const LEASE = 'watch:lease'
const NEVER = '1970-01-01T00:00:00.000Z'
const chunks = <T>(items: readonly T[], size = 100): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
const unique = <T>(items: readonly T[]): T[] => [...new Set(items)]

/** The watcher's rows and state in Supabase, Shopify through one client, B's queue and cancels, and the alert door.
 * ponytail: jsonb path filters without an index, as `liveSlips` (D191); slip_prints grows ~100 rows a day. */
export function supabaseWatchDeps(client: ShopifyClient, raiseAlert: WatchDeps['raiseAlert']): WatchDeps {
  const shop = client.config.storeDomain
  const db = () => supabaseServer()
  const prints = (fields: string) => db().from('slip_prints').select(fields).eq('shop_domain', shop)
  const unsettled = () => prints(ROW).is('settled_at', null).neq('mark', 'BASELINE')
  const read = async <T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
    const { data, error } = await query
    if (error) throw new Error(READ_FAILED)
    return (data ?? []) as T[]
  }
  /** Each row's riders (settled ones too: one that left with the number keeps it from being cancelled), and for a rider
   * the numbers cancelled on the slip it rides on. */
  const complete = async (rows: WatchRow[]): Promise<WatchRow[]> => {
    const riders = new Map<number, Rider[]>(), cancelled = new Map<number, string[]>()
    for (const part of chunks(rows.map(row => String(row.order_number)))) {
      for (const rider of await read<Rider & { on: string }>(prints('order_id,order_number,held_at,on:strip->ridesOn->>order').in('strip->ridesOn->>order', part)))
        riders.set(Number(rider.on), [...(riders.get(Number(rider.on)) ?? []), { order_id: rider.order_id, order_number: rider.order_number, held_at: rider.held_at }])
    }
    // Ruling 5 (owner, 16 Dec): a rider's parcel, its carrier and every rider of it, so the watcher knows which order is the newest.
    const on = serverEnv.autoFulfil === 'on' // the newest-order read below is the switch's alone: off or shadow, the watcher reads what main reads
    const members = new Map<number, number[]>()
    for (const part of chunks(unique(rows.flatMap(row => (row.strip.ridesOn ? [row.strip.ridesOn.order] : []))))) {
      for (const carrying of await read<{ order_number: number; cancelled: string[] | null }>(prints('order_number,cancelled:strip->tracking->cancelled').in('order_number', part)))
        cancelled.set(carrying.order_number, carrying.cancelled ?? [])
      if (on) for (const rider of await read<{ order_number: number; on: string }>(prints('order_number,on:strip->ridesOn->>order').in('strip->ridesOn->>order', part.map(String))))
        members.set(Number(rider.on), [...(members.get(Number(rider.on)) ?? []), rider.order_number])
    }
    // H4 (lead): a slip numbered by hand gets the rows its `with` names, and the rows theirs name (H4b: its own slip may be
    // older than part of the parcel of the carrier it names), with their slips: F's rule reads its parcel there.
    const hand = (row: WatchRow) => !!handCourier(row.strip) && !row.strip.ridesOn, named = new Map<number, Traveller>()
    const numbers = (some: readonly Pick<WatchRow, 'strip'>[]) => some.flatMap(one => (one.strip.with ?? []).map(item => item.number))
    for (const level of [0, 1]) for (const part of chunks(unique(numbers(level ? [...named.values()] : rows.filter(hand)).filter(n => !named.has(n)))))
      for (const other of await read<Traveller>(prints('order_id,order_number,held_at,mark,strip').in('order_number', part))) named.set(other.order_number, other)
    const travellers = (row: WatchRow) => unique([...numbers([row]), ...numbers([row].flatMap(one => numbers([one]).flatMap(n => named.get(n) ?? [])))]).flatMap(n => (n !== row.order_number && named.get(n)) || [])
    // D215: with AUTO_FULFIL on, when the page that booked each live number printed (the earliest, if two did): `react` judges a
    // late hold by that number's own slip, never by the row's first print.
    const booked = new Map<string, string>()
    if (on) for (const part of chunks(unique(rows.flatMap(row => liveNumbers(row.strip).map(held => held.number)))))
      for (const page of await read<{ booked_number: string; printed_at: string }>(db().from('slip_pages').select('booked_number,printed_at').eq('shop_domain', shop).in('booked_number', part).not('printed_at', 'is', null)))
        if (!booked.has(page.booked_number) || Date.parse(page.printed_at) < Date.parse(booked.get(page.booked_number)!)) booked.set(page.booked_number, page.printed_at)
    const bookedOf = (row: WatchRow) => Object.fromEntries(liveNumbers(row.strip).flatMap(held => (booked.has(held.number) ? [[held.number, booked.get(held.number)!]] : [])))
    const parcelOf = (on: number, self: number) => unique([on, self, ...(members.get(on) ?? [])])
    return rows.map(row => ({ ...row, riders: serverEnv.ownerCancel && row.strip.ownerCancel ? [] : riders.get(row.order_number) ?? [], ...(row.strip.ridesOn ? { parcelCancelled: cancelled.get(row.strip.ridesOn.order) ?? [], parcelOrders: parcelOf(row.strip.ridesOn.order, row.order_number) } : {}),
      ...(hand(row) ? { travellers: travellers(row) } : {}), ...(on ? { booked: bookedOf(row) } : {}) }))
  }
  const byIds = async (ids: readonly string[]) => (await Promise.all(chunks(ids).map(part => read<WatchRow>(unsettled().in('order_id', part))))).flat()
  return {
    claim: async (token, now, until) => {
      await db().from('order_flow_state').upsert({ shop_domain: shop, key: LEASE, value: { until: NEVER } }, { onConflict: 'shop_domain,key', ignoreDuplicates: true })
      const { data, error } = await db().from('order_flow_state').update({ value: { token, until }, updated_at: now }).eq('shop_domain', shop).eq('key', LEASE).lt('value->>until', now).select('key')
      if (error) throw new Error('The watcher could not take its turn.')
      return (data ?? []).length === 1
    },
    free: async token => {
      const { error } = await db().from('order_flow_state').update({ value: { until: NEVER } }).eq('shop_domain', shop).eq('key', LEASE).eq('value->>token', token)
      if (error) throw new Error(error.message)
    },
    updatedSince: since => updatedOrderIds(client, since),
    readOrders: ids => readFlowOrders(client, ids),
    rowsOf: async ids => {
      // Only the changed-id pass revisits permanent stops after settlement, including BASELINE members.
      const rows = serverEnv.ownerCancel
        ? (await Promise.all(chunks(ids).map(part => read<WatchRow>(prints(ROW + ',settled_at').in('order_id', part))))).flat()
          .filter(row => row.strip.ownerCancel || (!row.settled_at && row.mark !== 'BASELINE'))
        : await byIds(ids)
      const on = unique(rows.flatMap(row => (row.strip.ridesOn ? [row.strip.ridesOn.order] : [])))
      const carrying = (await Promise.all(chunks(on).map(part => read<WatchRow>(unsettled().in('order_number', part))))).flat()
      return complete([...new Map([...rows, ...carrying].map(row => [row.order_id, row])).values()])
    },
    // ponytail: a row whose only live number is a box (package I) is swept by its window day only.
    sweepRows: async ({ days, printedSince }) => {
      const live = await read<WatchRow>(unsettled().neq('strip->tracking->>number', '').order('printed_at', { ascending: false }).limit(1000))
      if (serverEnv.ownerCancel) live.push(...await read<WatchRow>(prints(ROW).is('settled_at', null).not('strip->ownerCancel', 'is', null).limit(1000)))
      const paged = unique((await read<{ order_id: string }>(db().from('slip_pages').select('order_id').eq('shop_domain', shop).gte('printed_at', printedSince).limit(1000))).map(page => page.order_id))
      const recent = [...await read<WatchRow>(unsettled().in('window_day', [...days]).limit(1000)), ...await byIds(paged)]
      const ridden = unique((await read<{ on: string }>(prints('on:strip->ridesOn->>order').is('settled_at', null).not('strip->ridesOn', 'is', null).limit(1000))).map(rider => Number(rider.on)))
      const carrying = (await Promise.all(chunks(ridden).map(part => read<WatchRow>(unsettled().in('order_number', part))))).flat()
      return complete([...new Map([...live, ...recent, ...carrying].map(row => [row.order_id, row])).values()])
    },
    oldHoldRows: async () => {
      const rows: WatchRow[] = []
      for (let from = 0; ; from += 1000) {
        const page = await read<WatchRow>(unsettled().in('mark', ['HOLD', 'CLUB + HOLD']).is('held_at', null).order('printed_at').range(from, from + 999))
        rows.push(...page)
        if (page.length < 1000) return rows
      }
    },
    lastPrintAt: async () => {
      const [last] = await read<{ printed_at: string }>(db().from('slip_batches').select('printed_at').eq('shop_domain', shop).order('printed_at', { ascending: false }).limit(1))
      return last?.printed_at ?? null
    },
    saveRow: async (orderId, patch, expected) => {
      const write = db().from('slip_prints').update(patch).eq('shop_domain', shop).eq('order_id', orderId)
      if (serverEnv.ownerCancel && patch.settled_at) {
        // UPDATE rechecks this predicate after waiting on a concurrent stop's slip lock.
        const same = expected ? write.contains('strip', { ownerCancel: { number: expected.number, at: expected.at } }) : write.is('strip->ownerCancel', null)
        const { data, error } = await same.is('settled_at', null).select('id')
        if (error || data?.length !== 1) throw new Error('Settlement could not be confirmed. Checking again next tick.')
        return
      }
      const { error } = await write
      if (error) throw new Error('The slip row could not be updated.')
    },
    addedPages: async printedSince => {
      const added = () => db().from('slip_pages').select('order_id').eq('shop_domain', shop).eq('kind', 'added')
      const [waiting, printed] = await Promise.all([read<{ order_id: string }>(added().in('state', [...WAITING_STATES]).limit(1000)), read<{ order_id: string }>(added().eq('state', 'printed').gte('printed_at', printedSince).limit(1000))])
      return { waiting: unique(waiting.map(page => page.order_id)), printed: unique(printed.map(page => page.order_id)) }
    },
    editedRows: async ids => complete([...new Map([...await read<WatchRow>(unsettled().eq('strip->>edited', 'true').limit(1000)), ...await byIds(ids)].map(row => [row.order_id, row])).values()]),
    markEdited: async (orderId, on) => {
      const { error } = await db().rpc('flow_patch_strip', { p_shop: shop, p_order_id: orderId, p_patch: { edited: on ? true : null } })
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
    ...(serverEnv.autoFulfil === 'on' ? { proof: liveProof() } : {}),
  }
}

/** D215 (review, defect 1): P3's proof with the couriers' keys (`proofReader`), and the `picked_up` cancel that keeps a number live (`cancels.ts`). */
function liveProof(): LateProof {
  return { read: proofReader(serverEnv), kept: isKept, keep: keepPicked }
}

/** The cron route's tick. Alerts go through package H's `raiseAlert` (D198): stored first, then sent, awaited inside the tick. */
export async function runWatch(now = new Date()): Promise<WatchOutcome> {
  const failed = async (detail: Record<string, unknown>) => {
    const { error } = await supabaseServer().from('events').insert({ entity_type: 'order_watch', entity_id: null, event: 'order_flow.watch_failed', detail, actor: ACTOR })
    if (error) console.error('order watch failure not recorded', error.message)
  }
  let outcome: WatchOutcome
  try { outcome = await watch(now, supabaseWatchDeps(new ShopifyClient(), raiseAlert)) }
  catch (cause) { await failed({ at: now.toISOString(), error: cause instanceof Error ? cause.message : String(cause) }); throw cause }
  if (outcome.failed.length) await failed({ ...outcome })
  return outcome
}
