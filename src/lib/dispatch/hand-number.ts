import type { HandCourier } from '@/lib/flow/summary'
import { orderScan } from '@/lib/qc/order-scan'
import { normalizeTracking, trackingProblem } from './carrier'
import type { Carrier } from './types'

/**
 * The hand list's couriers as staff read them, and what a number typed for each one looks like (D196, R6.4). Pure: the
 * field checks as staff type, and the server checks again at the press (`typed.ts`).
 * A shape is only what we have seen, never a rule: a number that does not look right is a warning staff may go past (the
 * owner, 8 Dec). What stops is certain without any shape: an order barcode, an X number on a parcel that has none, a
 * number already on another parcel.
 */
export interface HandRule {
  name: string; mark: string
  /** What Shopify and the customer are told; with `pick`, the preset of a choice from `CARRIERS`. */
  carrier: Carrier
  /** Staff choose the carrier (International: the lead, 8 Dec, preset India Post; the owner may change it). */
  pick?: true
  /** "This does not look like … number." */
  a: string; shape: RegExp; hint: string
  /** Only digits: a phone shows its number keys. */
  digits?: true
  /** The parcel may carry a DTDC X sticker. */
  x?: true
}
export const HAND_RULES: Readonly<Record<HandCourier, HandRule>> = {
  // DTDC answered a D booking with D and 10 digits (D184); the stickers on the desk's own roll are not proven to match.
  'D tracking': { name: 'D tracking · DTDC', mark: 'D', carrier: 'DTDC', a: 'a DTDC D', shape: /^D\d{10}$/, hint: 'D and 10 digits, for example D1234567890.' },
  Tirupati: { name: 'Tirupati', mark: 'T', carrier: 'Tirupati Courier', a: 'a Tirupati', shape: /^\d{12}$/, hint: 'The number on the Tirupati receipt, 12 digits.', digits: true },
  'India Post': { name: 'India Post', mark: 'IP', carrier: 'India Post', a: 'an India Post', shape: /^[A-Z]{2}\d{9}IN$/, hint: '2 letters, 9 digits, IN. For example ER123456789IN.' },
  International: { name: 'International', mark: 'INT', carrier: 'India Post', pick: true, a: 'a courier', shape: /^[0-9A-Z]+$/, hint: 'The number on the courier receipt.' },
  'Roll sticker': { name: 'Roll sticker · DTDC', mark: 'R', carrier: 'DTDC', a: 'a DTDC', shape: /^[XD]\d{10}$/, hint: 'The number on the sticker from the roll.', x: true },
  Delhivery: { name: 'Delhivery, not booked by Loupe', mark: 'DL', carrier: 'Delhivery', a: 'a Delhivery', shape: /^\d{14}$/, hint: 'The Delhivery number, 14 digits.', digits: true },
  DTDC: { name: 'DTDC, no number from Loupe', mark: 'X', carrier: 'DTDC', a: 'a DTDC', shape: /^[XD]\d{10}$/, hint: 'The number on the DTDC sticker.', x: true },
  Replacement: { name: 'DTDC booking cancelled · choose the new courier', mark: '↗', carrier: 'Delhivery', pick: true, a: 'a courier', shape: /^[0-9A-Z]+$/, hint: 'The new number on the courier receipt.' },
}

/** Why this can never be the number of such a parcel, or null. The same words on the screen and from the server. */
export function wrongNumber(courier: HandCourier, number: string): string | null {
  if (orderScan(number)) return 'That is the order barcode. Use the number on the courier receipt.'
  if (/^X\d+$/.test(number) && !HAND_RULES[courier].x) return 'That is an X number. X numbers are scanned at the table, not typed here.'
  return trackingProblem(number)
}

/** `go`: Fulfil may be pressed. `tone`: none (the hint), ok, look (a warning, still `go`), stop (never `go`). */
export interface NumberCheck { number: string; go: boolean; tone: 'none' | 'ok' | 'look' | 'stop'; say: string }
/** The field's answer as staff type. `used`: numbers already on a parcel, with its orders. `box`: the orders of this
 * parcel, which share one number (an order whose hold was lifted after the parcel left gets the same one a day later). */
export function checkNumber(courier: HandCourier, raw: string, used: Readonly<Record<string, readonly string[]>> = {}, box: readonly string[] = []): NumberCheck {
  const rule = HAND_RULES[courier], number = normalizeTracking(raw)
  const others = (used[number] ?? []).filter(name => !box.includes(name))
  if (others.length) return { number, go: false, tone: 'stop', say: `This number is already on ${others.join(' and ')}.` }
  const wrong = wrongNumber(courier, number)
  // Too short is a number still being typed, not a mistake: the hint stays.
  if (wrong && number.length < 6 && /^(?!X\d)[0-9A-Z]*$/.test(number)) return { number, go: false, tone: 'none', say: rule.hint }
  if (wrong) return { number, go: false, tone: 'stop', say: wrong }
  return rule.shape.test(number) ? { number, go: true, tone: 'ok', say: `Looks like ${rule.a} number.` } : { number, go: true, tone: 'look', say: `This does not look like ${rule.a} number. Check it.` }
}
