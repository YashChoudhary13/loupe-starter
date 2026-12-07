import { addressKey } from '@/lib/slips/dtdc'
import { PAID, wordHold } from '@/lib/slips/plan'
import { planPush } from './plan'
import type { Carrier, DispatchOrderDetail, PushPlan } from './types'

/**
 * Scan to fulfil (D191): what each order of a scanned parcel is, decided from a fresh Shopify read. Pure: no I/O, no
 * clock. The carrying order is the one whose slip carries the scanned number; partners are the orders its slip lists.
 *
 * fulfil · release (a held partner: release, then fulfil) · finish (a partner a scan released earlier) · already ·
 * stop (the carrying order: nothing is sent) · cancelled (a partner: take its items out) · skip (a partner left unfulfilled)
 */
export type ScanKind = 'fulfil' | 'release' | 'finish' | 'already' | 'stop' | 'cancelled' | 'skip'
export interface ScanLine { orderId: string; orderName: string; carrying: boolean; kind: ScanKind; say: string }
export const SENDS: readonly ScanKind[] = ['fulfil', 'release', 'finish']
/** What the confirm sheet showed. The confirm call sends it back; the server classifies again and refuses any difference. */
export interface ScanExpectation { number: string; lines: { orderId: string; kind: ScanKind }[] }

/** Only a courier Loupe books at print maps to a Dispatch carrier. Delhivery joins here once it is booked at print. */
export function scanCarrier(slipCarrier: string | null | undefined): Carrier | null { return slipCarrier === 'DTDC' ? 'DTDC' : null }

/** The statuses that mean the carrying order is being packed. The owner's rule for manually created orders that
 * Shopify will not mark In progress is pending (7 Dec 2026); it changes this function only. */
export function packedStatuses(order: DispatchOrderDetail): readonly string[] { void order; return ['IN_PROGRESS'] }
/** A partner whose hold is released has open items, not In-progress ones. */
export const RELEASED: readonly string[] = ['OPEN', 'IN_PROGRESS']

const active = (order: DispatchOrderDetail) => order.fulfillments.filter(item => item.status !== 'CANCELLED')
/** The fulfilment that already carries this number: one order is never fulfilled twice with one number. */
export const sameNumber = (order: DispatchOrderDetail, number: string): string | null => active(order).find(item => item.tracking.some(info => info.number === number))?.id ?? null
/** Another fulfilment, described for a packer: its number, or that it has none. */
function otherNumber(order: DispatchOrderDetail, number: string): string | null {
  const other = active(order).find(item => !item.tracking.some(info => info.number === number))
  if (!other) return null
  const info = other.tracking.find(item => item.number)
  return info ? `${info.company ?? ''} ${info.number}`.trim() : 'no tracking number'
}
const held = (order: DispatchOrderDetail) => order.fulfillmentOrders.some(item => item.status === 'ON_HOLD')
const hasOpen = (order: DispatchOrderDetail, statuses: readonly string[]) => order.fulfillmentOrders.some(item => statuses.includes(item.status) && item.remaining > 0)
const unsent = (order: DispatchOrderDetail) => order.fulfillmentOrders.some(item => item.remaining > 0 && item.status !== 'CLOSED' && item.status !== 'CANCELLED')
const pretty = (status: string) => status.replace(/_/g, ' ').toLowerCase() || 'unknown'

/** The plan for one order at the moment of sending: an order that already carries this number is done, never sent again. */
export function sendPlan(order: DispatchOrderDetail, carrier: Carrier, number: string, statuses: readonly string[]): PushPlan {
  const done = sameNumber(order, number)
  return done ? { kind: 'done', fulfillmentId: done } : planPush(order, carrier, number, statuses)
}

/** `bookedFor` is the address key stored when the number was booked (D184); '' when none was stored. */
export function carryingLine(order: DispatchOrderDetail, number: string, carrier: Carrier, bookedFor: string): ScanLine {
  const n = order.name, line = (kind: ScanKind, say: string): ScanLine => ({ orderId: order.id, orderName: n, carrying: true, kind, say })
  const stop = (say: string) => line('stop', say)
  if (order.cancelledAt) return stop(`${n} is cancelled. Do not send this parcel.`)
  // Before "archived": Shopify can archive an order once it is fulfilled, and a rescan of a parcel that went must say so.
  if (sameNumber(order, number)) return line('already', `${n} is already fulfilled with this number.`)
  if (order.closed) return stop(`${n} is archived in Shopify. Do not send this parcel; ask the owner.`)
  if (held(order)) return stop(`${n} is on hold in Shopify. Do not send this parcel.`)
  const words = wordHold(order)
  if (words.length) return stop(`${n} is on hold: ${words.join('; ')}. Do not send this parcel.`)
  if (!PAID.has(order.financialStatus)) return stop(`${n} is not paid (${pretty(order.financialStatus)}). Do not send this parcel.`)
  const other = otherNumber(order, number)
  if (other) return stop(`${n} is already fulfilled with ${other}. Do not send this parcel with this slip.`)
  if (bookedFor && bookedFor !== addressKey(order)) return stop(`${n}'s delivery address changed after this number was booked. Do not send this parcel with this slip; reprint the slip.`)
  const statuses = packedStatuses(order)
  if (!hasOpen(order, statuses)) return stop(`${n} is not In progress in Shopify, so Loupe will not fulfil it. Ask the owner.`)
  const plan = planPush(order, carrier, number, statuses)
  if (plan.kind === 'refuse') return stop(plan.reason)
  return line('fulfil', `${n} will be fulfilled with this number.`)
}

export interface PartnerFacts { releasedEarlier: boolean; ownNumber?: string }
const LEFT = 'Loupe leaves it unfulfilled'
export function partnerLine(order: DispatchOrderDetail, number: string, carrier: Carrier, facts: PartnerFacts): ScanLine {
  const n = order.name, line = (kind: ScanKind, say: string): ScanLine => ({ orderId: order.id, orderName: n, carrying: false, kind, say })
  const skip = (say: string) => line('skip', say)
  if (order.cancelledAt) return line('cancelled', `${n} is cancelled. Take its items out of the parcel.`)
  if (sameNumber(order, number)) return line('already', `${n} is already fulfilled with this number.`)
  const other = otherNumber(order, number)
  if (other && !unsent(order)) return line('already', `${n} is already fulfilled with ${other}.`)
  if (order.closed) return skip(`${n} is archived in Shopify. ${LEFT}; ask the owner.`)
  if (other) return skip(`${n} is partly fulfilled with ${other}. ${LEFT}; ask the owner.`)
  if (!PAID.has(order.financialStatus)) return skip(`${n} is not paid. ${LEFT}.`)
  const words = wordHold(order)
  if (words.length) return skip(`${n} is on hold: ${words.join('; ')}. Loupe cannot release that, so it leaves it unfulfilled.`)
  if (facts.ownNumber) return skip(`${n} still has its own number ${facts.ownNumber} on its slip. ${LEFT}; ask the owner which parcel it is in.`)
  if (held(order)) {
    // What the order would be once released: refused now (too large, two locations) rather than released and then refused.
    const released = { ...order, fulfillmentOrders: order.fulfillmentOrders.map(item => (item.status === 'ON_HOLD' ? { ...item, status: 'OPEN', canFulfil: true } : item)) }
    const plan = planPush(released, carrier, number, RELEASED)
    if (plan.kind === 'refuse') return skip(`${plan.reason} ${LEFT}.`)
    return line('release', `${n} is on hold. Its hold will be released and it will be fulfilled with this number.`)
  }
  const statuses = facts.releasedEarlier && !hasOpen(order, ['IN_PROGRESS']) ? RELEASED : ['IN_PROGRESS']
  if (!hasOpen(order, statuses)) return skip(`${n} is not In progress in Shopify. ${LEFT}.`)
  const plan = planPush(order, carrier, number, statuses)
  if (plan.kind === 'refuse') return skip(`${plan.reason} ${LEFT}.`)
  return statuses === RELEASED ? line('finish', `${n}'s hold was released by an earlier scan. It will be fulfilled with this number.`) : line('fulfil', `${n} will be fulfilled with this number.`)
}

/** stop: the carrying order is refused · nothing: nothing left to send · now: a plain parcel, fulfilled on the scan ·
 * confirm: anything else that sends waits for the confirm sheet. */
export function nextStep(lines: readonly ScanLine[]): 'stop' | 'nothing' | 'now' | 'confirm' {
  const [carrying, ...partners] = lines
  if (carrying.kind === 'stop') return 'stop'
  if (!lines.some(line => SENDS.includes(line.kind))) return 'nothing'
  return carrying.kind === 'fulfil' && partners.every(line => line.kind === 'already') ? 'now' : 'confirm'
}

export const expectationOf = (number: string, lines: readonly ScanLine[]): ScanExpectation => ({ number, lines: lines.map(line => ({ orderId: line.orderId, kind: line.kind })) })
export function sameExpectation(a: ScanExpectation, b: ScanExpectation): boolean {
  return a.number === b.number && a.lines.length === b.lines.length && a.lines.every((line, i) => line.orderId === b.lines[i].orderId && line.kind === b.lines[i].kind)
}
