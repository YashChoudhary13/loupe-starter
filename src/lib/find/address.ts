import { handCourier } from '@/lib/flow/summary'
import type { SlipStrip } from '@/lib/slips/types'
import { classify } from './decode'
import { bookedOn, HAND } from './photos'
import { editDistance, type SlipTo } from './query'

/**
 * D230 (owner, 22 Dec 2026: "if order ID cannot be read, let's try name, address, mobile number"): whose parcel a photograph
 * shows, from who its slip is addressed to. Pure. At least two of the phone number, the PIN code and the name must agree with
 * the order, a sticker must be one that order's parcel can carry, and exactly one recent order may fit: a buyer with two
 * parcels on their way is still a person's. What was read off the photograph is compared here and kept nowhere.
 */
export interface Addressed { number: number; name: string | null; pincode: string | null; phones: readonly (string | null)[]; strip: SlipStrip }

const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '')
/** The last ten digits, or nothing: +91, a leading 0 and spaces are how people type the same number. */
const phone = (value: string | null | undefined) => { const all = digits(value); return all.length >= 10 ? all.slice(-10) : null }
const words = (value: string | null | undefined) => (value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** The same name, with one letter in eight misread at most. */
const sameName = (a: string, b: string) => a.length >= 4 && b.length >= 4 && editDistance(a, b) <= Math.floor(Math.max(a.length, b.length) / 8)

/** Can this order's parcel carry the sticker in the photograph? A sticker of no known courier says nothing, nor does a slip that
 * printed before a courier was chosen (Qimati10691, 21 Dec 2026). */
function carries(strip: SlipStrip, sticker: string | null): boolean {
  const code = classify(sticker ?? '')
  if (code.kind === 'order' || code.kind === 'other') return true
  const booked = bookedOn(strip), hand = handCourier(strip)
  return booked.has(code.text) || (!booked.size && hand === null) || (hand !== null && HAND[code.kind] === hand)
}

/** The orders that fit, lowest first; the caller files a photograph only when there is exactly one. */
export function ordersAddressed(to: SlipTo, pincode: string | null, sticker: string | null, orders: readonly Addressed[]): number[] {
  const mine = { phone: phone(to.phone), pin: digits(pincode), name: words(to.name) }
  const fits = (order: Addressed) => [
    !!mine.phone && order.phones.some(other => phone(other) === mine.phone),
    mine.pin.length === 6 && digits(order.pincode) === mine.pin,
    sameName(mine.name, words(order.name)),
  ].filter(Boolean).length >= 2
  const found = orders.filter(order => fits(order) && carries(order.strip, sticker))
  // One parcel of a club is one order here: the one whose number the others travel on.
  return found.filter(order => !found.some(other => other.number === order.strip.ridesOn?.order)).map(order => order.number).sort((a, b) => a - b)
}
