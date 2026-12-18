import { holdReason, PAID } from '@/lib/slips/plan'
import type { StoredLine } from '@/lib/flow/react'
import { confirmsPush, planPush } from './plan'
import { editedNow, editedSay } from './scan-plan'
import type { Carrier, DispatchOrderDetail, ParcelOrderRow, ParcelRow, PushPlan } from './types'

export interface TrackingClaim {
  item: ParcelOrderRow | null
  requestId: string | null
  now: Date
  members: string[]
  number: string | null
  carrier: Carrier | 'By hand'
  boxes: readonly string[]
  source?: string
}
export type ClaimAnswer = 'claimed' | 'busy' | { blocked: string }
export interface PushStore {
  loadParcel(parcelId: string): Promise<ParcelRow | null>
  /** staged | failed | a `pushing` row older than two minutes → pushing. False when another push holds the row. */
  claim(rowId: string, requestId: string, now: Date): Promise<boolean>
  /** D222. Scans name the carrying slip. A hand receipt can have no booking. */
  claimTracking?(input: TrackingClaim): Promise<ClaimAnswer>
  /** Pre-check refusal; only touches a row nobody is pushing. */
  fail(rowId: string, message: string): Promise<void>
  /** Settles the row this push claimed; a row claimed by a different request is left alone. */
  finish(rowId: string, requestId: string, result: { fulfillmentId: string } | { error: string }, now: Date): Promise<void>
  /** Records who pushed and when, and re-asserts the carrier and number actually sent, so an edit that raced this push cannot survive as the parcel's history. */
  markPushed(parcelId: string, by: string, now: Date, sent: { carrier: Carrier; number: string }): Promise<void>
  record(parcelId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
export interface PushDeps {
  store: PushStore
  /** A fresh read with payment, note, tags and status (`readDispatchOrder`): the hand list refuses a held order on them. */
  readOrder(orderId: string): Promise<DispatchOrderDetail>
  /** Must be a single-attempt call: a blind retry is never sent. `numbers`: a parcel of more than one box (D199). */
  fulfil(input: { fulfillmentOrderIds: readonly string[]; company: Carrier; number: string; numbers?: readonly string[] }): Promise<{ id: string }>
  now(): Date
  newId(): string
}
export interface PushResult { orderId: string; orderName: string; status: 'fulfilled' | 'failed' | 'busy'; message: string; blocked?: true }
/** An order's own slip row as the push reads it: B3's `takenOut`, ED's `edited` (only `true` counts), and ED2's stored
 * lines (null on a row printed by the old code). */
export interface SlipMarks { stop?: string; takenOut: { order: number; number: string | null } | null; edited: boolean; lines: readonly StoredLine[] | null }
/** The hand list's push (`pushParcel`) also reads each order's slip row, once, for its marks. */
export interface HandPushDeps extends PushDeps {
  /** Each order's own slip row; absent when it has none. Throws when the slips cannot be read, and the push then sends
   * nothing. */
  marksOf(orderIds: readonly string[]): Promise<Map<string, SlipMarks>>
}
/** Exactly what the owner saw on the confirm sheet. Another device can change a parcel after the owner's last
 * refresh, so this travels with the push and is checked against the row before anything is read from Shopify. */
export interface PushExpectation { carrier: string; tracking: string; orderIds: string[] }

/** What a result tells the operator to do next: push again from the list, or scan again at the table (D191). */
export interface NextStep { again: string; check: string; unsaved: string }
export const LIST_STEP: NextStep = { again: 'Push again.', check: 'Check the order in Shopify, then push again.', unsaved: 'Reload Dispatch; the Shopify order is the truth.' }
const CHANGED = 'This parcel changed on another screen. Reload Dispatch and check it before pushing.'

/** The hand list's plan for one order (R7.12, RULES.md's one definition of held): `planPush`, and an order it would
 * fulfil is refused while it is held by the packing list's rule (a Shopify hold on any part, a hold word in the note, a
 * hold tag, scheduled) or not fully paid, as the scan and By hand refuse it. `done` stays `done`. Here and not in
 * `planPush`, which the scan uses for partners under its own rules. */
export function handPlan(order: DispatchOrderDetail, carrier: Carrier, number: string, marks: SlipMarks | null = null): PushPlan {
  const plan = planPush(order, carrier, number)
  if (plan.kind !== 'fulfil') return plan
  const hold = holdReason(order)
  // The hand list is mostly used the next day, for parcels that already left: never say the parcel is in the office.
  if (hold) return { kind: 'refuse', reason: `${order.name} is on hold (${hold}). Do not send it. If its parcel has already left, tell the owner.` }
  if (!PAID.has(order.financialStatus)) return { kind: 'refuse', reason: `${order.name} is not fully paid (${order.financialStatus.replace(/_/g, ' ').toLowerCase()}). Do not send it. If its parcel has already left, tell the owner.` }
  // ED (lead, 8 Dec), the same at every door: an order edited after its slip printed goes nowhere until its new page has.
  if (marks && editedNow(marks.edited, marks.lines, order)) return { kind: 'refuse', reason: editedSay(order.name, 'push') }
  // B3, the same at every door: an order a slip took out of a parcel goes nowhere until its own next slip has printed.
  const takenOut = marks?.takenOut
  if (takenOut) return { kind: 'refuse', reason: `${order.name} was taken out of Qimati${takenOut.order}'s parcel by a slip, and its new slip has not printed yet. Open Print slips and press Print, then push again. If no slip prints for it, tell the owner.` }
  return plan
}

export async function pushParcel(parcelId: string, by: string, deps: HandPushDeps, expected: PushExpectation): Promise<PushResult[]> {
  const parcel = await deps.store.loadParcel(parcelId)
  if (!parcel) throw new Error('This parcel no longer exists. Reload Dispatch.')
  const pending = parcel.orders.filter(item => item.status !== 'fulfilled').sort((a, b) => a.position - b.position)
  const confirmed = new Set(expected.orderIds)
  if (parcel.tracking_number !== expected.tracking || parcel.carrier !== expected.carrier || pending.length !== confirmed.size || pending.some(item => !confirmed.has(item.order_id))) throw new Error(CHANGED)
  if (!parcel.tracking_number || !parcel.carrier) throw new Error('Add a tracking number and carrier before pushing.')
  const number = parcel.tracking_number, carrier = parcel.carrier
  if (pending.length === 0) return []

  // 1. The whole parcel is checked against fresh Shopify reads before anything is written.
  const plans = new Map<string, PushPlan>()
  // A failed slip read throws here, before anything is written or sent.
  const marks = await deps.marksOf(pending.map(item => item.order_id))
  const stopped = pending.map(item => marks.get(item.order_id)?.stop).find(Boolean)
  if (stopped) return pending.map(item => ({ orderId: item.order_id, orderName: item.order_name, status: 'failed', message: stopped }))
  for (const item of pending) plans.set(item.id, handPlan(await deps.readOrder(item.order_id), carrier, number, marks.get(item.order_id) ?? null))
  const refused = pending.filter(item => plans.get(item.id)!.kind === 'refuse')
  if (refused.length) {
    const results: PushResult[] = []
    for (const item of pending) {
      const plan = plans.get(item.id)!
      const message = plan.kind === 'refuse' ? plan.reason : `Not pushed: ${refused[0].order_name} in the same parcel was refused.`
      if (plan.kind === 'refuse') await guard('dispatch fail write failed', () => deps.store.fail(item.id, message))
      results.push({ orderId: item.order_id, orderName: item.order_name, status: 'failed', message })
    }
    await audit(deps, parcelId, 'dispatch.failed', { stage: 'precheck', tracking: number, carrier, refused: refused.map(item => item.order_name) }, by)
    return results
  }

  // 2. One order at a time. Only a fresh read decides the outcome: a mutation may land although its response was lost.
  const results: PushResult[] = []
  const members = pending.map(item => item.order_id)
  for (const item of pending) {
    const last = results.at(-1)
    results.push(last?.blocked ? { ...last, orderId: item.order_id, orderName: item.order_name }
      : await pushRow(item, plans.get(item.id) as SendPlan, carrier, number, deps, { members }))
  }
  if (results.some(result => result.status === 'fulfilled')) await guard('dispatch markPushed write failed', () => deps.store.markPushed(parcelId, by, deps.now(), { carrier, number }))
  await audit(deps, parcelId, results.every(result => result.status === 'fulfilled') ? 'dispatch.pushed' : 'dispatch.failed', { tracking: number, carrier, orders: results.map(result => ({ order: result.orderName, status: result.status })) }, by)
  return results
}

export type SendPlan = Exclude<PushPlan, { kind: 'refuse' }>
/** One order of a parcel, already checked: claim its row, send the fulfilment at most once, and let only a re-read
 * decide the outcome. Never throws. Shared by the push and the scan (D191). `beside`: the caller's own writes that depend
 * only on the outcome, sent together with the row's result (the scan's parcel mark and history row). */
export async function pushRow(item: ParcelOrderRow, plan: SendPlan, carrier: Carrier, number: string, deps: PushDeps,
  parcel: { members: string[]; source?: string; boxes?: readonly string[] }, step: NextStep = LIST_STEP,
  beside?: (status: 'fulfilled' | 'failed') => Promise<unknown>): Promise<PushResult> {
  const { boxes = [], source, members } = parcel
  const requestId = deps.newId()
  // A claim that throws is the one store call before anything is sent, so saying nothing went out is true —
  // and skipping to the next order keeps an earlier order's fulfilment, markPushed and audit event.
  let claimed: boolean
  try {
    if (deps.store.claimTracking) {
      const answer = await deps.store.claimTracking({ item, requestId, now: deps.now(), number, carrier, boxes, source, members })
      if (typeof answer === 'object') return { orderId: item.order_id, orderName: item.order_name, status: 'failed', blocked: true, message: answer.blocked }
      claimed = answer === 'claimed'
    } else claimed = await deps.store.claim(item.id, requestId, deps.now())
  }
  catch (cause) { console.error('dispatch claim failed', cause); return { orderId: item.order_id, orderName: item.order_name, status: 'failed', message: `Loupe could not start this order, so nothing was sent for it. ${step.again}` } }
  if (!claimed) return { orderId: item.order_id, orderName: item.order_name, status: 'busy', message: 'Another push is handling this order.' }
  let fulfillmentId = plan.kind === 'done' ? plan.fulfillmentId : null
  let failure: string | null = null
  if (plan.kind === 'fulfil') {
    try { await deps.fulfil({ fulfillmentOrderIds: plan.fulfillmentOrderIds, company: carrier, number, ...(boxes.length ? { numbers: [number, ...boxes] } : {}) }) }
    catch (cause) { failure = cause instanceof Error ? cause.message : 'Shopify did not answer.' }
    try { fulfillmentId = confirmsPush(await deps.readOrder(item.order_id), carrier, number, boxes) }
    catch { failure ??= 'Shopify could not be re-read after the push.' }
  }
  if (fulfillmentId) {
    const id = fulfillmentId
    const [saved] = await Promise.all([guard('dispatch finish write failed', () => deps.store.finish(item.id, requestId, { fulfillmentId: id }, deps.now())), beside?.('fulfilled')])
    const sent = [number, ...boxes].join(' and ')
    return { orderId: item.order_id, orderName: item.order_name, status: 'fulfilled', message: saved ? `Fulfilled with ${carrier} ${sent}.` : `Fulfilled with ${carrier} ${sent}, but Loupe could not save the result. ${step.unsaved}` }
  }
  const message = failure ? `${failure} ${step.check}` : `Shopify did not confirm the fulfilment. ${step.check}`
  await Promise.all([guard('dispatch finish write failed', () => deps.store.finish(item.id, requestId, { error: message }, deps.now())), beside?.('failed')])
  return { orderId: item.order_id, orderName: item.order_name, status: 'failed', message }
}

/** The fulfilment already happened; a failed audit write must not turn the result into an error. */
export async function audit(deps: Pick<PushDeps, 'store'>, parcelId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  try { await deps.store.record(parcelId, event, detail, by) } catch (cause) { console.error('dispatch audit write failed', event, cause) }
}

/** The Shopify outcome is already known; a Loupe write recording it must not turn a known result into a thrown error. */
export async function guard(label: string, action: () => Promise<void>): Promise<boolean> {
  try { await action(); return true } catch (cause) { console.error(label, cause); return false }
}
