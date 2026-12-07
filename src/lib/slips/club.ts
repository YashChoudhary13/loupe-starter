import type { CourierId } from '@/lib/couriers/types'
import { norm } from './plan'
import type { SlipOrder } from './types'

/** Which order's slip carries a club's tracking number (R3, D193). Pure: the caller (B, the print pipeline) reads,
 * books and cancels; this only decides. The rules are in `Qimati SHIPPING/order-flow-2026-12-07/RULES.md` section 3. */

/** R0: same name, address, pincode and phone. */
export const personKey = (o: Pick<SlipOrder, 'shippingAddress' | 'phone'>): string => [o.shippingAddress?.name, o.shippingAddress?.address1, o.shippingAddress?.zip, (o.shippingAddress?.phone ?? o.phone ?? '').replace(/\D/g, '').slice(-10)].map(norm).join('|')
/** One open order of the customer as the print pipeline sees it at the moment it decides. `held`: held now (fresh read,
 * unpaid counts). `printedAt`: when the order's first slip that could leave printed in an earlier request (a HOLD slip
 * never counts: a held order is not packed); for rows printed before this build, `slip_prints.printed_at`; null while it
 * has none (first slip now, HOLD only, red, waiting). `live`: its own live number. `ridesOn`: the order whose number it
 * travels on (never both). */
export interface ClubMember { number: number; person: string; held: boolean; printedAt: string | null; printingNow: boolean; live: { courier: CourierId; number: string } | null; ridesOn: number | null; roll: boolean }
export type ParcelDecision =
  | { kind: 'book' }
  | { kind: 'ride'; on: number; cancel: readonly number[]; rebook: boolean }
  | { kind: 'ask'; older: number }
  | { kind: 'wait'; on: number }
export type DecideParcel = (self: ClubMember, group: readonly ClubMember[], now: Date, answers: Readonly<Record<number, 'here' | 'left'>>) => ParcelDecision

/** R3.9 (lead): a Delhivery number may be booked again with the joint weight when a club adds pieces to it; DTDC keeps
 * its number and the desk weighs. Off (lead, 7 Dec 2026): a re-book is a cancel, a new number and a second first page on
 * the desk, more room for a wrong label than a declared weight a little low, and couriers bill on the weight they
 * measure. The owner is asked (design question 2); until he answers, Delhivery keeps its number like DTDC. Turning it
 * on wants the contract change named at `added` below. */
const REBOOK_DELHIVERY = false
/** R3.6 (lead): a slip printed longer ago than this may have left without the scan. */
const ASK_AFTER_MS = 3 * 86_400_000

type Answers = Readonly<Record<number, 'here' | 'left'>>
const oldest = (members: readonly ClubMember[]): ClubMember | undefined => members.reduce<ClubMember | undefined>((best, m) => (!best || m.number < best.number ? m : best), undefined)
/** The customer's other orders that count (R0, R3.2): the same person, not this order, and not one the desk said has
 * left. A rider shares the answer given about the order it travels with: one parcel, one answer (R3.6). */
const partners = (self: ClubMember, group: readonly ClubMember[], answers: Answers): ClubMember[] =>
  group.filter(m => m.number !== self.number && m.person === self.person && (answers[m.number] ?? (m.ridesOn === null ? undefined : answers[m.ridesOn])) !== 'left')

/** For one DTDC X or Delhivery order that can go (never a held one, R3.1: it prints HOLD and is not asked about), from
 * the customer's open orders on the same bookable courier as this one, plus orders with no courier yet; a held order
 * only when its own courier (worked out as for a slip) is that same courier (design 2.4 point 13):
 * an order going by D-series, Tirupati, India Post or International only names its courier and is never in `group`
 * (section 3). The caller decides and books one
 * person's pages one at a time in ascending order number, so a carrier booked earlier in the same request already shows
 * its number. Same person only (R0): another address is never ridden. Held orders are never carried on and never
 * cancelled here: they go in whichever parcel is booked (R3.4, see `travellers`) and the watcher cancels a held order's
 * own number (R4.1, R3.8). */
export const decideParcel: DecideParcel = (self, group, now, answers) => decideWith(REBOOK_DELHIVERY)(self, group, now, answers)
/** `decideParcel` with R3.9's Delhivery re-booking on or off: the tests run the re-booking path with it on. */
export const decideWith = (rebookDelhivery: boolean): DecideParcel => (self, group, now, answers) => {
  if (self.held) throw new Error(`Qimati${self.number} is held: it prints HOLD and is never booked (R3.1).`)
  const others = partners(self, group, answers).filter(m => !m.held)
  // R3.6: ask before clubbing with a slip printed more than 3 days ago that is neither held nor fulfilled, older or newer
  // (R4.5 may ride on a newer carrier). R3.10 (lead): a roll-sticker slip is asked about whatever its age, since its
  // parcel has most likely left on the roll's number. A rider is not asked about: its carrying order is. "here" counts
  // it as printed without a number (R3.4), "left" takes it out (R3.2).
  const old = (m: ClubMember) => m.roll || (m.printedAt !== null && now.getTime() - Date.parse(m.printedAt) > ASK_AFTER_MS)
  const stale = oldest(others.filter(m => m.ridesOn === null && old(m) && !answers[m.number]))
  if (stale) return { kind: 'ask', older: stale.number }
  // R3.3: a live number stays where a printed slip carries it; R4.5: a released order rides on a booked partner, older or newer.
  // R3.7: several live numbers: the oldest is kept, the others are cancelled and ride too.
  const live = others.filter(m => m.live).sort((a, b) => a.number - b.number)
  if (live.length) {
    const [kept, ...rest] = live
    // R3.9: pieces join that the kept booking did not count: the cancelled orders', or this order's when it is newer than
    // a carrier printed before this request. A carrier first printing now was booked with its club (R3.5), and a carrier
    // newer than this order was booked with it inside (R3.4).
    // ponytail: reads what the kept booking counted from order numbers and print times. Wrong both ways in rare cases: a
    // needless re-book when an earlier booking already counted this order (it went red before its own decision, or a
    // crash before print), none when a newer carrier was booked before this order joined the person (paid late, its
    // address arrived or changed). Exact fix: the orders each booking counted, on `live` (a contract change).
    const added = rest.length > 0 || (kept.number < self.number && kept.printedAt !== null)
    return { kind: 'ride', on: kept.number, cancel: rest.map(m => m.number), rebook: rebookDelhivery && kept.live?.courier === 'Delhivery' && added }
  }
  // R3.4, R3.5: no live number. The oldest order with no slip that could leave carries: a printed slip cannot print again.
  // If that is another order, it is red or not booked yet: one parcel, one fate. None (a released order whose slip
  // printed before): it is booked (R4.5).
  const carrier = oldest([self, ...others].filter(m => m.printedAt === null))
  return !carrier || carrier.number === self.number ? { kind: 'book' } : { kind: 'wait', on: carrier.number }
}

/** Who else travels in the parcel `decision` settles, by order number: B points their `ridesOn` at its carrying order in
 * the same step and counts their pieces in the booking (design 2.4 points 3, 4 and 6), so no order is left riding on a
 * cancelled number. `ride`: the orders in `cancel` and every order riding on this one or on them. `book`: the older
 * orders without a live number of their own, held ones too (R3.4), and the newer ones riding on a number no one carries
 * any more. A held newer one is pointed at it but does not go while held (R7.9), so its pieces are not counted. Never an
 * order with a live number: a held one's is the watcher's to cancel (R4.1) and it is decided again on release (R4.5).
 * `ask`, `wait`: nobody moves yet. Pass the same arguments `decideParcel` had. */
export function travellers(self: ClubMember, group: readonly ClubMember[], answers: Answers, decision: ParcelDecision): number[] {
  const free = partners(self, group, answers).filter(m => !m.live)
  if (decision.kind === 'ride') {
    const off = new Set([self.number, ...decision.cancel])
    return [...decision.cancel, ...free.filter(m => m.ridesOn !== null && off.has(m.ridesOn)).map(m => m.number)].sort((a, b) => a - b)
  }
  if (decision.kind === 'book') return free.filter(m => m.number < self.number || m.ridesOn !== null).map(m => m.number).sort((a, b) => a - b)
  return []
}
