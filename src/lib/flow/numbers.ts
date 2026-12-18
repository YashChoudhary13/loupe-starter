import { createHash } from 'node:crypto'
import type { CourierId } from '@/lib/couriers/types'
import { addressKey } from '@/lib/slips/dtdc'
import { item } from '@/lib/slips/plan'
import type { SlipOrder, SlipStrip } from '@/lib/slips/types'
import { guardStops } from './owner-stop'
import type { PageLine } from './types'

/** Which numbers a slip row holds, which number its parcel travels on, and the references of new bookings (D192); what
 * the print queue stores for the watcher to compare (written by E, used by both, design 2.4). Pure. */
export interface HeldNumber { courier: CourierId; number: string }

/** Every number this row holds live: its own tracking number, then its boxes (R5.5). A rider holds none of its own. */
export function liveNumbers(strip: SlipStrip): HeldNumber[] {
  const tracking = strip.tracking, courier = tracking?.courier ?? 'DTDC'
  return [...(tracking?.number ? [tracking.number] : []), ...(tracking?.boxes ?? []).map(box => box.number)].filter(Boolean).map(number => ({ courier, number }))
}

/** R6.3: the number the order's parcel travels on: the latest re-send (R5.6), its own live number, or the number of the
 * order it rides on (R3.3). null = Loupe assigned none (D tracking, Tirupati, India Post, International, roll sticker,
 * a held or red slip). */
export function assignedNumber(strip: SlipStrip): HeldNumber | null {
  if (guardStops() && strip.ownerCancel) return null
  const courier = strip.tracking?.courier ?? 'DTDC', resent = strip.tracking?.resent?.at(-1)
  if (resent) return { courier: resent.courier ?? courier, number: resent.number }
  if (strip.tracking?.number) return { courier, number: strip.tracking.number }
  return strip.ridesOn ? { courier: strip.ridesOn.courier, number: strip.ridesOn.number } : null
}

/** Each courier keeps its own reference space (design 2.4 point 22): DTDC Qimati9801, -2, -3 (boxes -B2, re-sends -R1);
 * Delhivery Qimati9801-L, -L2, -L3 (boxes -LB2, re-sends -LR1), because the Mac scripts already used the bare name and
 * -B, -C, -E at Delhivery and Delhivery cannot tell a cancelled booking from a live one by reference. */
const SPACE: Readonly<Record<CourierId, string>> = { DTDC: '', Delhivery: 'L' }
const escape = (text: string) => text.replace(/[^A-Za-z0-9]/g, '\\$&')
/** How many references of this courier's parcel space a reference stands for: Qimati9801 = 1, Qimati9801-3 = 3,
 * Qimati9801-L = 1, Qimati9801-L2 = 2; another space, a box or a re-send counts 0. */
function used(orderName: string, ref: string | null | undefined, courier: CourierId): number {
  if (!ref) return 0
  const space = SPACE[courier]
  if (ref === (space ? `${orderName}-${space}` : orderName)) return 1
  const match = new RegExp(`^${escape(orderName)}-${space}(\\d+)$`).exec(ref)
  return match ? Number(match[1]) : 0
}
/** A number's courier by its shape: DTDC's start with a letter, Delhivery's waybills are digits. */
const ofCourier = (number: string, courier: CourierId) => (courier === 'DTDC' ? /^[A-Z]/.test(number) : /^\d+$/.test(number))
/** §2.2 and point 22: the reference of a new booking of this order's parcel at this courier. Never one this courier may
 * hold: it counts past the row's last reference, every number of this courier the row ever held (each took one), and
 * `lost`, a reference whose answer never came back. Rows booked before D192 carry no `ref`: their numbers count. */
export function nextReference(orderName: string, strip: SlipStrip, lost: string | null = null, courier: CourierId = 'DTDC'): string {
  const tracking = strip.tracking
  const numbers = [...(tracking?.number ? [tracking.number] : []), ...(tracking?.cancelled ?? [])].filter(number => ofCourier(number, courier)).length
  const count = Math.max(used(orderName, tracking?.ref, courier), used(orderName, lost, courier), numbers)
  const space = SPACE[courier]
  return count === 0 ? (space ? `${orderName}-${space}` : orderName) : `${orderName}-${space}${count + 1}`
}
/** R5.5 and R5.6 (package I): a further box is -B2, -B3 … (Delhivery -LB2); a re-send -R1, -R2 … (Delhivery -LR1). */
/** A cancelled box leaves `boxes` and its reference stays taken, so the cancelled numbers of this courier count too. */
export const boxReference = (orderName: string, strip: SlipStrip, courier: CourierId = 'DTDC'): string => `${orderName}-${SPACE[courier]}B${(strip.tracking?.boxes?.length ?? 0) + (strip.tracking?.cancelled ?? []).filter(number => ofCourier(number, courier)).length + 2}`
export const resendReference = (orderName: string, strip: SlipStrip, courier: CourierId = 'DTDC'): string => `${orderName}-${SPACE[courier]}R${(strip.tracking?.resent?.length ?? 0) + 1}`

/** One line as the slip printed it; `key` finds the same line again after an order edit. */
export interface StoredLine extends PageLine { key: string }
/** What `slip_prints.address_key` holds: a hash, so the row keeps no address (design §5, risk 14). B writes it at print. */
export const addressHash = (order: Pick<SlipOrder, 'shippingAddress' | 'phone'>): string => createHash('sha256').update(addressKey(order)).digest('hex')
/** What `slip_prints.lines` holds: the lines the slip prints (plan.ts `lines`), merged by key. B writes it when a first slip or an
 * "Order edited" page prints, the pages that show the desk the lines (ED-L), and on a row that has none yet. */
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
