import type { SlipOrder } from '@/lib/slips/types'
/** The couriers Loupe books at print (R1.5). D-series DTDC, Tirupati, India Post and International are never booked. */
export type CourierId = 'DTDC' | 'Delhivery'
/** R2.1: order = next courier; account = red, alert, same courier; unknown = sent without an answer, may be booked. */
export type FailureKind = 'order' | 'account' | 'unknown'
export class CourierError extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly code: string | null = null) { super(message); this.name = 'CourierError' }
}
/** orders[0] carries the parcel; reference is unique per booking: Qimati9801, then -2, -B2, -R1. Weight and box come from pieces (parcelGuess).
 * D216 `packed`: every order whose pieces are in the parcel (those `pieces` counts); the contents are read from them, the
 * declared value still from `orders`. Absent = `orders`. */
export interface ParcelSpec { reference: string; orders: readonly SlipOrder[]; pieces: number; packed?: readonly SlipOrder[] }
export type CourierLabel =
  | { courier: 'DTDC'; org: string; dst: string; mode: string; service: string; weight: string; date: string }
  | { courier: 'Delhivery'; fields: Readonly<Record<string, string>> }
export interface Tracked { state: 'booked' | 'picked_up' | 'delivered' | 'returned' | 'cancelled' | 'unknown'; raw: string; at: string | null }
export interface Courier {
  readonly id: CourierId
  book(parcel: ParcelSpec): Promise<string>                   // the number, or CourierError; never retries inside (the caller owns R2.2)
  findByReference(reference: string): Promise<string | null>  // after an 'unknown'; null when not found or not supported
  label(number: string): Promise<CourierLabel>                // a label that cannot be read never costs the number
  /** Owner evidence requires an unambiguous DTDC answer for the exact label. */
  cancel(number: string, evidence?: 'owner'): Promise<void>
  track(numbers: readonly string[], evidence?: 'owner'): Promise<Map<string, Tracked>>
  balance?(): Promise<number>                                 // rupees in the prepaid wallet (Delhivery, R2.5)
}
export type Couriers = Partial<Readonly<Record<CourierId, Courier>>>
