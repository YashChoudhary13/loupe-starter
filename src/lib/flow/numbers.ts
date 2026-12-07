import type { CourierId } from '@/lib/couriers/types'
import type { SlipStrip } from '@/lib/slips/types'

/** Which numbers a slip row holds and which number its parcel travels on (D192). Pure. */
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
  const courier = strip.tracking?.courier ?? 'DTDC', resent = strip.tracking?.resent?.at(-1)
  if (resent) return { courier, number: resent.number }
  if (strip.tracking?.number) return { courier, number: strip.tracking.number }
  return strip.ridesOn ? { courier: strip.ridesOn.courier, number: strip.ridesOn.number } : null
}

/** The suffix a reference carries: Qimati9801 = 1, Qimati9801-3 = 3; box and re-send references (-B2, -R1) never count. */
const used = (orderName: string, ref: string | null | undefined): number => {
  if (!ref) return 0
  if (ref === orderName) return 1
  const match = new RegExp(`^${orderName.replace(/[^A-Za-z0-9]/g, '\\$&')}-(\\d+)$`).exec(ref)
  return match ? Number(match[1]) : 0
}
/** §2.2: the reference of a new booking of this order's parcel. The order's name the first time, then -2, -3 …, so no
 * booking ever reuses a reference a courier may hold (Delhivery keeps a cancelled booking's order id taken, and DTDC's
 * answer to a repeated reference is not known). `lost` is a reference whose answer never came back (§5, risk 3). Rows
 * booked before D192 carry no `ref`: each number they ever held was booked with the plain name. */
export function nextReference(orderName: string, strip: SlipStrip, lost: string | null = null): string {
  const tracking = strip.tracking
  const legacy = tracking && !tracking.ref ? (tracking.number ? 1 : 0) + (tracking.cancelled?.length ?? 0) : 0
  const count = Math.max(used(orderName, tracking?.ref), used(orderName, lost), legacy)
  return count === 0 ? orderName : `${orderName}-${count + 1}`
}
/** R5.5 and R5.6 (package I): a further box is -B2, -B3 …; a re-send -R1, -R2 …. */
export const boxReference = (orderName: string, strip: SlipStrip): string => `${orderName}-B${(strip.tracking?.boxes?.length ?? 0) + 2}`
export const resendReference = (orderName: string, strip: SlipStrip): string => `${orderName}-R${(strip.tracking?.resent?.length ?? 0) + 1}`
