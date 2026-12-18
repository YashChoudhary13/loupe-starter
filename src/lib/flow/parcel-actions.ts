import type { CourierId, CourierLabel } from '@/lib/couriers/types'
import { normalizeTracking } from '@/lib/dispatch/carrier'
import { sameNumber, type ScanLine } from '@/lib/dispatch/scan-plan'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { addressKey, dParcel } from '@/lib/slips/dtdc'
import { courierRefused, handTravellers } from '@/lib/slips/paper'
import { heldNow, holdReason, PAID } from '@/lib/slips/plan'
import type { StoredRow } from '@/lib/slips/print'
import { SLIP_CARRIERS, type SlipCarrier, type SlipOrder, type SlipStrip } from '@/lib/slips/types'
import { guardStops, pickupWords } from './owner-stop'
import { assignedNumber, liveNumbers } from './numbers'
import type { FlowOrder } from './react'
import { BY_HAND, cancelledOrRefunded, FIRST_PAGES, handCourier, numberCancelled } from './summary'
import type { PageKind } from './types'

/**
 * The owner's parcel actions (D199): Change courier (R5.4), Add box (R5.5), Send again (R5.6). Pure: what an order allows
 * now and why not, in words for the owner, from its slip row, the order as Shopify has it and the pages still to print;
 * and what a re-send's number does at the scan. The server actions ask this again from fresh reads before they write, and
 * only a print request books (`slips/book.ts`).
 */
export type ParcelAction = 'courier' | 'box' | 'resend'
export interface ParcelFacts {
  row: StoredRow
  order: FlowOrder
  /** The kinds of page of this order still to print (queued, being printed, red, a question). */
  waiting: readonly PageKind[]
  /** The same person's open orders with their slip rows: who carries a parcel numbered by hand is read from them. */
  person: readonly { order: SlipOrder; row: StoredRow }[]
  /** Whether Loupe can book with this courier now. */
  books(courier: CourierId): boolean
}
/** What the owner's card shows of one order. */
export interface ParcelView {
  order: string; courier: string; numbers: string[]
  /** How it left ("with DTDC X1000000001", "by hand"); null: not fulfilled. */
  left: string | null
  /** Why an action cannot be done now; null: it can. */
  why: Record<ParcelAction, string | null>
  /** The couriers it can change to. */
  choices: { id: SlipCarrier; name: string }[]
  /** The numbers Change courier cancels, and the re-send's number not used yet that Send again cancels. */
  live: string[]; unused: string | null
  /** A number cancelled with no new slip behind it (lead, 8 Dec): never silent, the owner is told what to press. */
  stranded: string | null
}

export const COURIER_NAME: Readonly<Record<SlipCarrier, string>> = { DTDC: 'DTDC', Delhivery: 'Delhivery', 'Speed Post': 'India Post', Tirupati: 'Tirupati', International: 'International' }
/** A re-send as the print queue stores it. `courier` and `addressKey`: its own courier when DTDC refused it and it moved on,
 * and the address it was booked for; absent on an entry written without them. */
type Resent = { number: string; at: string; label?: CourierLabel; courier?: CourierId; addressKey?: string }
const resentOf = (strip: SlipStrip): readonly Resent[] => strip.tracking?.resent ?? []
type Sent = { status: string; tracking: readonly { company: string | null; number: string | null }[] }
const active = (f: { status: string }) => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status)
const clean = (number: string | null) => normalizeTracking(number ?? '')

/** Every number Loupe booked for this order's own parcel: its own, its further boxes, its re-sends, and the cancelled ones. */
export const bookedNumbers = (strip: SlipStrip): string[] => [strip.tracking?.number ?? '', ...(strip.tracking?.boxes ?? []).map(box => box.number), ...resentOf(strip).map(sent => sent.number), ...(strip.tracking?.cancelled ?? [])].filter(Boolean)
/** The fulfilments that left with one of these numbers. */
export const leftWith = <F extends Sent>(fulfilments: readonly F[], numbers: readonly string[]): F[] => fulfilments.filter(f => active(f) && f.tracking.some(info => numbers.includes(clean(info.number))))
/** The latest re-send while its number is on no fulfilment yet: booked, not scanned, not cancelled. */
const unusedResend = (strip: SlipStrip, order: Pick<FlowOrder, 'fulfillments'>): string | null => {
  const number = resentOf(strip).at(-1)?.number
  return number && !strip.tracking?.cancelled?.includes(number) && !leftWith(order.fulfillments, [number]).length ? number : null
}
/** R0: fulfilled is left. A part fulfilled before the slip printed is not this parcel leaving (as the watcher reads it). */
const hasLeft = (f: ParcelFacts) => f.order.fulfillmentStatus === 'FULFILLED' || f.order.fulfillments.some(item => active(item) && Date.parse(item.createdAt) >= Date.parse(f.row.printed_at))
function how(order: Pick<FlowOrder, 'fulfillments'>): string {
  const said = order.fulfillments.filter(active).map(f => {
    const numbers = f.tracking.map(info => info.number).filter(Boolean), company = f.tracking.find(info => info.company)?.company
    return numbers.length ? `with ${[company, numbers.join(' and ')].filter(Boolean).join(' ')}` : company === BY_HAND ? 'by hand' : 'without a tracking number'
  })
  return [...new Set(said)].join(' and ') || 'without a tracking number'
}
/** The courier a re-send goes by: the one the parcel went with. */
export const resendCourier = (strip: SlipStrip): CourierId => assignedNumber(strip)?.courier ?? strip.tracking?.courier ?? 'DTDC'
/** Every courier but the one the slip names. A roll sticker, or a number cancelled with no new slip yet, can be booked again. */
export const courierChoices = (strip: SlipStrip): SlipCarrier[] => SLIP_CARRIERS.filter(courier => courier !== strip.carrier || !!strip.roll || numberCancelled(strip))

export function stoppedParcel(row: Pick<StoredRow, 'order_number' | 'strip'>): string | null {
  const stop = guardStops() && row.strip.ownerCancel
  if (stop && stop.pickedUp) return pickupWords(stop.parcel ?? row.order_number)
  return stop ? `Qimati${stop.parcel ?? row.order_number}: DTDC booking cancelled (${stop.note}). Loupe does not send this parcel again. Its orders are fulfilled by hand: ask the owner.` : null
}

/** Why the owner cannot do this now; null when they can. `to`: the courier Change courier would move the parcel to. */
export function whyNot(action: ParcelAction, f: ParcelFacts, to?: SlipCarrier): string | null {
  const { order, waiting } = f, n = order.name, strip = f.row.strip
  const stop = stoppedParcel(f.row)
  if (stop) return stop
  if (cancelledOrRefunded(order)) return `${n} is ${order.cancelledAt ? 'cancelled' : 'refunded'}.`
  if (action === 'resend') return whyNotAgain(f)
  const box = action === 'box', then = box ? 'add the box' : 'change its courier'
  if (hasLeft(f)) return `${n} has left the office ${how(order)}. ${box ? 'A box can only be added before it leaves.' : 'Its courier cannot change now.'}`
  if (box && strip.ridesOn) return `${n} travels in Qimati${strip.ridesOn.order}'s parcel. Add the box on Qimati${strip.ridesOn.order}.`
  // The carrier's to change (lead, 8 Dec): the print queue's own question, so the card and the print give one answer.
  const all = [{ order: order as SlipOrder, row: f.row }, ...f.person.filter(other => other.order.id !== order.id)]
  const ctx = { open: new Map(all.map(o => [o.order.id, o.order])), rows: new Map(all.map(o => [o.order.id, o.row])), strips: new Map(all.map(o => [o.order.id, o.row.strip])), marks: new Map() }
  const travels = box ? null : courierRefused(ctx, order)
  if (travels) return travels
  const hold = holdReason(order) || (PAID.has(order.financialStatus) ? '' : 'not fully paid')
  if (hold) return `${n} is held (${hold}). Once it is released and its new slip has printed, ${then}.`
  if (waiting.includes(action)) return box ? `A second box for ${n} is already waiting to print.` : `A new slip for ${n} is already waiting to print.`
  // `held_at`: its release has not printed, whether or not the watcher has queued the page yet.
  if (waiting.some(kind => FIRST_PAGES.includes(kind)) || f.row.held_at) return `${n} has a slip still to print. Print it first, then ${then}.`
  if (!box) return waiting.includes('box') ? `${n} has a second box still to print. Print it first, then ${then}.` : !order.shippingAddress?.address1 ? `${n} has no address yet.` : to ? handParcel(f, ctx, to) : null
  if (!strip.tracking?.number || handCourier(strip)) return `${n} has no DTDC X or Delhivery number from Loupe. A second box needs one.`
  return notBooking(f, strip.tracking.courier ?? 'DTDC')
}
const notBooking = (f: ParcelFacts, courier: CourierId): string | null => (f.books(courier) ? null : `Loupe is not booking ${courier} now.`)
/** The print queue drops a courier page that would book a parcel numbered by hand that holds other orders (book.ts, seed
 * 806): said before a number is cancelled or a page queued. DTDC books unless the parcel goes D (R1.11).
 * ponytail: the parcel weighed is the order and the person's orders not held, as `customerParcel` mostly reads it. */
function handParcel(f: ParcelFacts, ctx: Parameters<typeof handTravellers>[0], to: SlipCarrier): string | null {
  const books = to === 'Delhivery' || (to === 'DTDC' && !dParcel(f.order, [f.order, ...f.person.map(p => p.order).filter(o => o.id !== f.order.id && !heldNow(o))]))
  const inBox = books ? handTravellers(ctx, f.order) : []
  return inBox.length ? `${f.order.name} carries ${inBox.map(o => o.name).join(', ')} in a parcel numbered by hand. Loupe cannot move that whole parcel to ${COURIER_NAME[to]}: send it as it is.` : null
}
function whyNotAgain(f: ParcelFacts): string | null {
  const { order } = f, n = order.name, strip = f.row.strip, rides = strip.ridesOn?.order, byHand = 'Send it by hand and change its number in Shopify.'
  if (order.fulfillmentStatus !== 'FULFILLED') return order.fulfillments.some(active) ? `${n} still has items to send. Send again is for an order that left whole.` : `${n} has not left yet. Send again is for a parcel that came back.`
  if (rides) return `${n} went in Qimati${rides}'s parcel. Send Qimati${rides} again: the whole parcel goes.`
  if (f.waiting.includes('resend')) return `A new number for ${n} is already waiting to print.`
  const parcels = leftWith(order.fulfillments, bookedNumbers(strip))
  if (!parcels.length) return `${n} left ${how(order)}, not with a number Loupe booked for it. ${byHand}`
  if (parcels.length > 1) return `${n} left in ${parcels.length} parcels. ${byHand}`
  const hold = holdReason(order), courier = resendCourier(strip)
  if (hold) return `${n} is held (${hold}). Lift the hold first.`
  if (courier === 'DTDC' && dParcel(order)) return `${n} goes as D tracking now, which Loupe does not book. ${byHand}`
  return notBooking(f, courier)
}

export function parcelView(f: ParcelFacts): ParcelView {
  const strip = f.row.strip, t = strip.tracking, rides = strip.ridesOn
  return {
    order: f.order.name,
    courier: handCourier(strip) ?? assignedNumber(strip)?.courier ?? (strip.carrier ? COURIER_NAME[strip.carrier] : 'None yet'),
    numbers: rides ? [`${rides.number} (Qimati${rides.order}'s parcel)`]
      : [...(t?.number ? [t.number] : []), ...(t?.boxes ?? []).map((box, i) => `${box.number} (box ${i + 2})`), ...resentOf(strip).filter(sent => !t?.cancelled?.includes(sent.number)).map(sent => `${sent.number} (sent again)`)],
    left: hasLeft(f) ? how(f.order) : null,
    why: { courier: whyNot('courier', f), box: whyNot('box', f), resend: whyNot('resend', f) },
    choices: courierChoices(strip).map(id => ({ id, name: COURIER_NAME[id] })),
    live: liveNumbers(strip).map(live => live.number), unused: unusedResend(strip, f.order), stranded: stoppedParcel(f.row) ? null : stranded(f),
  }
}
function stranded(f: ParcelFacts): string | null {
  const { order, row: { strip } } = f
  if (!numberCancelled(strip) || hasLeft(f) || cancelledOrRefunded(order) || holdReason(order) || !PAID.has(order.financialStatus) || f.row.held_at || f.waiting.some(kind => FIRST_PAGES.includes(kind))) return null
  return `${strip.tracking?.cancelled?.at(-1)} is cancelled and no new slip is waiting. Press Change courier to print one.`
}
/** R5.6 (lead): the other orders that left in this order's parcel, named on the confirm step before Send again books. */
export const leftInParcel = (strip: SlipStrip, others: readonly Pick<FlowOrder, 'name' | 'fulfillments'>[]): string[] =>
  others.filter(o => leftWith(o.fulfillments, bookedNumbers(strip)).length).map(o => o.name)

/** R5.6 at the scan: one order of a parcel that left with `went` and goes again with `number`. Its fulfilment stands; the
 * number on it is replaced. null: a partner that did not leave in this parcel. The address: only an entry that kept the
 * one it was booked for can say it changed since. */
export function againLine(order: DispatchOrderDetail, number: string, went: readonly string[], carrying: { bookedFor: string | undefined } | null, heldAtPrint = false): ScanLine | null {
  const n = order.name, line = (kind: ScanLine['kind'], say: string): ScanLine => ({ orderId: order.id, orderName: n, carrying: !!carrying, kind, say })
  if (sameNumber(order, number)) return line('already', `${n} is already sent with this number.`)
  const parcels = leftWith(order.fulfillments, went)
  if (!carrying && !parcels.length) return null
  // `heldAtPrint`: a partner the carrying slip recorded as held left on the hold word R7.8 lets go (a fulfilled order has
  // no Shopify hold); that word is no reason to take it out now.
  const hold = heldAtPrint ? '' : holdReason(order)
  const stays = cancelledOrRefunded(order) ? `is ${order.cancelledAt ? 'cancelled' : 'refunded'}` : hold ? `is on hold (${hold})` : !PAID.has(order.financialStatus) ? `is not paid (${order.financialStatus.replace(/_/g, ' ').toLowerCase()})` : ''
  if (stays) return carrying ? line('stop', `${n} ${stays}. Do not send this parcel.`) : line('out', `${n} ${stays}. Take its items out of the parcel.`)
  if (parcels.length !== 1) return line(carrying ? 'stop' : 'skip', `${parcels.length ? `Shopify shows ${n} sent in ${parcels.length} parcels` : `Shopify does not show ${n} sent with this parcel's old number`}. ${carrying ? 'Do not send this parcel; ask the owner.' : 'Loupe leaves it as it is; ask the owner.'}`)
  if (carrying?.bookedFor !== undefined && carrying.bookedFor !== addressKey(order)) return line('stop', `${n}'s address changed after this slip printed. Do not send this parcel; ask the owner to press Send again.`)
  return line('fulfil', `${n} will be sent again with this number.`)
}
