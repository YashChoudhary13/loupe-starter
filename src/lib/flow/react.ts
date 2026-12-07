import { createHash } from 'node:crypto'
import type { CourierId } from '@/lib/couriers/types'
import { CUTOFF_IST, istMinutes } from '@/lib/slips/auto'
import { addressKey } from '@/lib/slips/dtdc'
import { holdReason, isHeld, item, PAID, type HoldFacts } from '@/lib/slips/plan'
import type { Mark, SlipOrder, SlipStrip } from '@/lib/slips/types'
import { istDay } from './day'
import type { AlertInput, CancelReason, PageDetail, PageLine } from './types'

/**
 * The watcher's rules (D195, order-flow design §2.5): what Loupe does when an order changes after its slip printed.
 * Pure: the slip row as stored, the order as Shopify has it now, the clock. It reads state, never events, so a missed or
 * doubled tick heals: run it again on the state its own actions left and it answers nothing new. It never books, never
 * fulfils, never lifts a hold (R4.4); it cancels numbers, queues pages and raises alerts.
 */

/** A fulfilment as Shopify has it; `tracking` as the scan reads it (D191). */
export interface FlowFulfilment { id: string; status: string; createdAt: string; tracking: readonly { company: string | null; number: string | null }[] }
/** An order read fresh for the watcher: the slip read plus what says it was cancelled or sent. */
export type FlowOrder = SlipOrder & { cancelledAt: string | null; closed: boolean; fulfillments: readonly FlowFulfilment[] }
/** One line as the slip printed it; `key` finds the same line again after an order edit. */
export interface StoredLine extends PageLine { key: string }
/** An unsettled slip row whose `strip.ridesOn.order` is this order: an order travelling on this order's number. */
export interface Rider { order_id: string; order_number: number; held_at: string | null }
/** The slip row as the watcher reads it (`slip_prints` with the order-flow columns of §2.9), with its riders. */
export interface WatchRow { order_id: string; order_name: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip; held_at: string | null; address_key: string | null; lines: readonly StoredLine[] | null; riders?: readonly Rider[] }
/** Package B's reading of a strip's numbers, and the first moment fulfilments are compared (the watcher's first run). */
export interface ReactContext {
  /** The numbers this order's own slip carries and could still travel on: its number and its boxes. */
  liveNumbers(strip: SlipStrip): readonly { courier: CourierId; number: string }[]
  /** The number its parcel travels on: its own, a box, or the carrying order's (`ridesOn`). */
  assignedNumber(strip: SlipStrip): string | null
  compareFrom: string
}
export type Action =
  | { do: 'cancel'; courier: CourierId; number: string; reason: CancelReason }
  | { do: 'drop'; reason: string }
  /** `order`: another order's page (a rider's); absent = this row's order. */
  | { do: 'queue'; kind: 'released' | 'address' | 'added' | 'club'; detail?: PageDetail; order?: { id: string; number: number } }
  | { do: 'alert'; alert: AlertInput }
  | { do: 'held'; at: string | null }
  | { do: 'settle'; at: string }

/** Held, one definition everywhere (RULES §0): the packing list's hold rule, or not fully paid (R1.3). '' = not held. */
export function heldReason(o: HoldFacts & Pick<SlipOrder, 'financialStatus'>): string {
  const unpaid = PAID.has(o.financialStatus) ? '' : `not fully paid (${o.financialStatus.replace(/_/g, ' ').toLowerCase()})`
  return [holdReason(o), unpaid].filter(Boolean).join('; ')
}
/** What `slip_prints.address_key` holds: a hash, so the row keeps no address (design §5, risk 14). B writes it at print. */
export const addressHash = (order: Pick<SlipOrder, 'shippingAddress' | 'phone'>): string => createHash('sha256').update(addressKey(order)).digest('hex')
/** What `slip_prints.lines` holds: the lines the slip prints (plan.ts `lines`), merged by key. B writes it at every print. */
export function slipLines(order: Pick<SlipOrder, 'lines'>): StoredLine[] {
  const byKey = new Map<string, StoredLine>()
  for (const line of order.lines) {
    if (!line.requiresShipping || line.unfulfilledQuantity <= 0) continue
    const key = [line.sku ?? '', line.title, line.variantTitle ?? ''].join('|')
    byKey.set(key, { key, title: item(line), sku: line.sku, quantity: (byKey.get(key)?.quantity ?? 0) + line.unfulfilledQuantity })
  }
  return [...byKey.values()]
}
/** Units added and removed between two readings of an order's lines (R5.3). */
export function lineChanges(before: readonly StoredLine[], now: readonly StoredLine[]): { added: PageLine[]; removed: PageLine[] } {
  const more = (from: readonly StoredLine[], than: readonly StoredLine[]): PageLine[] => {
    const other = new Map(than.map(line => [line.key, line.quantity]))
    return from.flatMap(line => { const quantity = line.quantity - (other.get(line.key) ?? 0); return quantity > 0 ? [{ title: line.title, sku: line.sku, quantity }] : [] })
  }
  return { added: more(now, before), removed: more(before, now) }
}

const GONE = new Set(['REFUNDED', 'VOIDED'])
const SENT = new Set(['FULFILLED', 'PARTIALLY_FULFILLED'])
const active = (f: FlowFulfilment) => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status)
const clean = (number: string | null | undefined): string => (number ?? '').replace(/\s+/g, '').toUpperCase()
const courierName = (strip: SlipStrip): string => (strip.carrier === 'Speed Post' ? 'India Post' : strip.carrier ?? 'no courier chosen')

/** R6.3: each fulfilment made since the watcher started, against the number Loupe assigned. One alert per fulfilment
 * (H keys it); a fulfilment with a number Loupe never assigned is the hand list's (D tracking, Tirupati) and is fine. */
function compare(row: WatchRow, fresh: FlowOrder, ctx: ReactContext): Action[] {
  const assigned = clean(ctx.assignedNumber(row.strip))
  const fine = new Set([assigned, ...ctx.liveNumbers(row.strip).map(live => clean(live.number))].filter(Boolean))
  const cancelled = new Set((row.strip.tracking?.cancelled ?? []).map(clean))
  const from = Date.parse(ctx.compareFrom)
  return fresh.fulfillments.filter(f => active(f) && Date.parse(f.createdAt) >= from).flatMap((f): Action[] => {
    const used = f.tracking.map(info => clean(info.number)).filter(Boolean)
    const dead = used.find(number => cancelled.has(number))
    const say = dead ? `was fulfilled with ${dead}, a cancelled number.`
      : !assigned || used.some(number => fine.has(number)) ? null
      : used.length ? `was fulfilled with ${used.join(', ')}; Loupe's number is ${assigned}.`
      : `was fulfilled without a tracking number; Loupe's number is ${assigned}.`
    return say ? [{ do: 'alert', alert: { kind: 'mismatch', key: `mismatch:${f.id}`, headline: `${row.order_name} ${say}`, orders: [row.order_number] } }] : []
  })
}

/** The design's table (§2.5), first match wins. Order inside each answer matters: the watcher applies the actions in
 * turn and stops at the first that fails, so a number is cancelled before anything else, and the row's own mark
 * (`held_at`, `settled_at`) is written last, after the work it stands for. */
export function react(row: WatchRow, fresh: FlowOrder, now: Date, ctx: ReactContext): Action[] {
  if (row.mark === 'BASELINE') return [] // printed before Loupe: no slip, no number of Loupe's
  const at = now.toISOString()
  // The parcel has left (RULES §0): never cancel its number now; only check the number it left with.
  if (SENT.has(fresh.fulfillmentStatus) || fresh.fulfillments.some(active)) {
    const alerts = compare(row, fresh, ctx)
    return fresh.fulfillmentStatus === 'FULFILLED' ? [...alerts, { do: 'settle', at }] : alerts
  }
  const live = ctx.liveNumbers(row.strip)
  const cancel = (reason: CancelReason): Action[] => live.map(({ courier, number }) => ({ do: 'cancel', courier, number, reason }))
  if (fresh.cancelledAt || GONE.has(fresh.financialStatus)) { // R5.2
    // Its riders must not wait on a cancelled number for a scan to find out (lead, D195): the oldest one not held gets a
    // `club` page, which B books and the other riders move onto. Held riders wait for their release (R4.5).
    const next = [...(row.riders ?? [])].filter(rider => !rider.held_at).sort((a, b) => a.order_number - b.order_number)[0]
    const club: Action[] = next ? [{ do: 'queue', kind: 'club', order: { id: next.order_id, number: next.order_number } }] : []
    return [...cancel('cancelled'), { do: 'drop', reason: 'cancelled' }, ...club, { do: 'settle', at }]
  }
  if (heldReason(fresh)) { // R4.1, R3.8: a carrying order too; its riders wait with it
    const out = cancel('hold')
    if (row.held_at) return out
    // R4.8: a new hold after 4:30 pm. A row printed as HOLD and never released was held all along (rows before D195 have no held_at).
    const newHold = !isHeld(row.mark) || !!ctx.assignedNumber(row.strip)
    if (newHold && istMinutes(now) >= CUTOFF_IST) {
      const lines = [live.length ? `Its ${live.map(n => `${n.courier} number ${n.number}`).join(', ')} is being cancelled.` : `Courier: ${courierName(row.strip)}. No number of its own to cancel.`, 'Make sure its parcel does not leave.']
      out.push({ do: 'alert', alert: { kind: 'hold_after_cutoff', key: `hold_after_cutoff:${row.order_number}:${istDay(now)}`, headline: `${row.order_name} was put on hold after 4:30 pm.`, lines, orders: [row.order_number] } })
    }
    return [...out, { do: 'held', at }]
  }
  // R4.5: queued before held_at is cleared, so a failed queue is tried again on the next tick. The released page books
  // from the order as it is then, so an address changed while held needs no page of its own.
  if (row.held_at) return [{ do: 'queue', kind: 'released' }, { do: 'held', at: null }]
  // A null `address_key` or `lines` (a row printed before B went live) is not comparable: no page from it (lead, D195).
  const out: Action[] = []
  if (row.address_key !== null && row.address_key !== addressHash(fresh)) out.push(...cancel('address'), { do: 'queue', kind: 'address' }) // R5.1
  if (row.lines && fresh.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')) { // R5.3
    const changes = lineChanges(row.lines, slipLines(fresh))
    // ponytail: a removal alone also prints the page, so a refunded piece is not packed; the rules name added items only.
    if (changes.added.length || changes.removed.length) out.push({ do: 'queue', kind: 'added', detail: changes })
  }
  return out
}
