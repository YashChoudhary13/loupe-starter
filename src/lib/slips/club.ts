import type { CourierId } from '@/lib/couriers/types'
import { norm } from './plan'
import type { SlipOrder } from './types'

/** Which order's slip carries a club's tracking number (R3, D193). Pure: the caller (B, the print pipeline) reads,
 * books and cancels; this only decides. The rules are in `Qimati SHIPPING/order-flow-2026-12-07/RULES.md` section 3. */

/** R0: same name, address, pincode and phone. */
export const personKey = (o: SlipOrder): string => [o.shippingAddress?.name, o.shippingAddress?.address1, o.shippingAddress?.zip, (o.shippingAddress?.phone ?? o.phone ?? '').replace(/\D/g, '').slice(-10)].map(norm).join('|')
/** One open order of the customer as the print pipeline sees it at the moment it decides. `held`: held now (fresh read,
 * unpaid counts). `printedAt`: when the order's first paper (any slip, HOLD too) went out in an earlier request; null
 * while it has none (first slip now, red, waiting). `live`: its own live number. `ridesOn`: the order whose number it travels on. */
export interface ClubMember { number: number; person: string; held: boolean; printedAt: string | null; printingNow: boolean; live: { courier: CourierId; number: string } | null; ridesOn: number | null; roll: boolean }
export type ParcelDecision =
  | { kind: 'book' }
  | { kind: 'ride'; on: number; cancel: readonly number[]; rebook: boolean }
  | { kind: 'ask'; older: number }
  | { kind: 'wait'; on: number }
export type DecideParcel = (self: ClubMember, group: readonly ClubMember[], now: Date, answers: Readonly<Record<number, 'here' | 'left'>>) => ParcelDecision

/** R3.9 (lead): a Delhivery number is booked again with the joint weight when a club adds pieces to it; DTDC keeps its
 * number and the desk weighs. The owner may keep Delhivery numbers like DTDC's (design question 2): then set this false. */
const REBOOK_DELHIVERY = true
/** R3.6 (lead): a slip printed longer ago than this may have left without the scan. */
const ASK_AFTER_MS = 3 * 86_400_000

const oldest = (members: readonly ClubMember[]): ClubMember | undefined => members.reduce<ClubMember | undefined>((best, m) => (!best || m.number < best.number ? m : best), undefined)

/** For one DTDC X or Delhivery order that can go (never a held one, R3.1: it prints HOLD and is not asked about), from
 * the customer's open orders. The caller decides and books page by page in ascending order number, so a carrier booked
 * earlier in the same request already shows its number. Same person only (R0): another address is never ridden.
 * Held orders are never carried on and never cancelled here: they go in whichever parcel is booked (R3.4) and the
 * watcher cancels a held order's own number (R4.1, R3.8). */
export const decideParcel: DecideParcel = (self, group, now, answers) => {
  if (self.held) throw new Error(`Qimati${self.number} is held: it prints HOLD and is never booked (R3.1).`)
  // R3.2: an order that has left is not open, so it is not here; one the desk said has left counts the same.
  const others = group.filter(m => m.number !== self.number && m.person === self.person && !m.held && answers[m.number] !== 'left')
  // R3.6: ask before clubbing with a slip printed more than 3 days ago that is neither held nor fulfilled.
  const stale = oldest(others.filter(m => m.printedAt !== null && now.getTime() - Date.parse(m.printedAt) > ASK_AFTER_MS && !answers[m.number]))
  if (stale) return { kind: 'ask', older: stale.number }
  // R3.3: a live number stays where a printed slip carries it; R4.5: a released order rides on a booked partner, older or newer.
  // R3.7: several live numbers: the oldest is kept, the others are cancelled and ride too.
  const live = others.filter(m => m.live).sort((a, b) => a.number - b.number)
  if (live.length) {
    const [kept, ...rest] = live
    // R3.9: pieces join that the kept booking did not count: the cancelled orders', or this order's when it is newer than
    // a carrier printed before this request. A carrier first printing now was booked with its club (R3.5), and a carrier
    // newer than this order was booked with it inside (R3.4).
    // ponytail: false positive when an earlier request's booking already counted this order (it went red before its own
    // decision): one needless Delhivery cancel and re-book, never a wrong parcel. Exact fix: a `counted` list on `live`.
    const added = rest.length > 0 || (kept.number < self.number && kept.printedAt !== null)
    return { kind: 'ride', on: kept.number, cancel: rest.map(m => m.number), rebook: REBOOK_DELHIVERY && kept.live?.courier === 'Delhivery' && added }
  }
  // R3.4, R3.5: no live number. The oldest order without paper yet carries: a printed slip cannot print again. If that
  // is another order, it is red or not booked yet: one parcel, one fate. None (a released order alone): it is booked.
  const carrier = oldest([self, ...others.filter(m => m.ridesOn === null)].filter(m => m.printedAt === null))
  return !carrier || carrier.number === self.number ? { kind: 'book' } : { kind: 'wait', on: carrier.number }
}
