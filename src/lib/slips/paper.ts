import { paperTravellers } from '@/lib/flow/summary'
import type { Ctx } from './book'
import { personKey } from './club'
import { holdReason, isHeld, mayTravel, num, paid, status } from './plan'
import type { Mark, SlipOrder, SlipStrip } from './types'

/**
 * The club words on a slip, written at print (the lead's ruling and approval of 7 Dec 2026 on flow-c's twin finding B):
 * a parcel Loupe books from C's decision, a parcel numbered by hand from F's own rule (`paperTravellers`), so the paper,
 * the scan and the hand list read one parcel. They print under the strip (`render.ts`). The page before the click lists
 * only facts (`plan.ts`). A booked parcel's `with` is its other orders (the carrier first on a rider's slip) and `heldWith`
 * the held ones that go; an order that stays out is named in the words only. Never an order not fully paid (R1.3).
 */
export type ParcelKind = 'booked' | 'hand'
/** R3.4, R7.8: an older held order goes in the parcel only where Loupe lifts its hold, at the scan of a booked number. A
 * parcel numbered by hand never brings one: staff lift holds (R4.4, R7.12) and By hand takes its items out. The owner is
 * asked whether it should (lead, 7 Dec); his answer changes this line only. */
export const BRINGS_HELD: Readonly<Record<ParcelKind, boolean>> = { booked: true, hand: false }
const LIFTED: Readonly<Record<ParcelKind, string>> = { booked: 'its hold is lifted', hand: 'staff lift its hold' }
/** `moved`: an order a ride moves into the parcel (R3.7: a cancelled carrier, and the orders riding on a cancelled number). */
interface Member { number: number; held: boolean; status: string; moved?: boolean }
/** `words` null: nothing to say (an order that goes alone with no held order of the person, a HOLD slip with no parcel). */
export interface Paper { with: SlipStrip['with']; heldWith: number[]; words: string | null }

/** The one wording function. `parcel`: every order of the parcel, its carrier and this order included, as C decided or F
 * reads it; `held`: the person's other held orders, fully paid; `reason`: this order's hold ('' when it is not held). An
 * action in brackets only for what this paper's decision moves (flow-c, 7 Dec): the carrier's slip brings its held older
 * orders from hold (R3.4, R7.8); a rider's slip moves the parcels of numbers its ride cancelled (R3.7) and names the
 * parcel's other orders as facts, since the carrier's slip already told its packer. */
export function parcelPaper(kind: ParcelKind, self: number, reason: string, carrier: number | null, parcel: readonly Member[], held: readonly number[]): Paper {
  if (reason) return { with: [], heldWith: [], words: carrier === null ? null : `${reason[0].toUpperCase()}${reason.slice(1)}. Stays out of ${carrier}'s parcel until ${LIFTED[kind]}.` }
  const k = carrier ?? self
  const going = parcel.filter(m => m.number !== self && m.number !== k && (!m.held || (BRINGS_HELD[kind] && m.number < k))).sort((a, b) => a.number - b.number)
  const out = [...new Set([...held, ...parcel.filter(m => m.held).map(m => m.number)])].filter(n => n !== self && n !== k && !going.some(m => m.number === n)).sort((a, b) => a - b)
  const action = (m: Member) => (k === self ? (m.held ? ' (bring it from hold)' : '') : m.moved ? ' (its own number is cancelled: move its parcel into this one)' : '')
  const also = going.length ? ` Also in ${k === self ? 'this parcel' : 'it'}: ${going.map(m => `${m.number}${action(m)}`).join(', ')}.` : ''
  const one = out.length === 1
  const stays = !out.length ? '' : kind === 'booked' ? ` ${one ? 'Stays' : 'Stay'} out: ${out.map(n => `${n} (on hold)`).join(', ')}.` : ` ${one ? 'Stays out until staff lift its hold' : 'Stay out until staff lift their holds'}: ${out.join(', ')}.`
  const head = k !== self ? `Goes in ${k}'s parcel${kind === 'booked' ? `, under ${k}'s number` : ''}.` : also || stays ? `Carries the ${kind === 'booked' ? 'number' : 'parcel'}.` : ''
  const carrying = k !== self ? parcel.filter(m => m.number === k) : []
  return { with: [...carrying, ...going].map(m => ({ number: m.number, status: m.status })), heldWith: k === self ? going.filter(m => m.held).map(m => m.number) : [], words: head + also + stays || null }
}

type Read = Pick<Ctx, 'open' | 'rows' | 'strips'>
const member = (o: SlipOrder): Member => ({ number: num(o.name), held: !!holdReason(o), status: holdReason(o) ? 'HOLD' : status(o).replace(/^./, c => c.toUpperCase()) })
const others = (ctx: Read, order: SlipOrder) => [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && paid(o))
const heldOf = (ctx: Read, order: SlipOrder) => others(ctx, order).filter(o => holdReason(o)).map(o => num(o.name))

/** C decided `book`: this order carries the parcel, with `members` (its travellers that go and the orders joining it, R3.5). */
export const carrierPaper = (ctx: Read, order: SlipOrder, members: readonly SlipOrder[]): Paper =>
  parcelPaper('booked', num(order.name), '', num(order.name), [order, ...members].map(member), heldOf(ctx, order))
/** C decided `ride`: this order goes in `carrying`'s parcel, with `moved` (the travellers the ride moves there, R3.7). Its
 * other orders as A's scan sends them: the orders riding on it, and a held one only when the carrier's slip recorded it as
 * held and older and its hold is one the scan releases (R7.8, `mayTravel`); any other held one stays out here (R7.9).
 * Call it once the orders that move with this one ride. */
export function riderPaper(ctx: Read, order: SlipOrder, carrying: SlipOrder, moved: readonly SlipOrder[]): Paper {
  const k = num(carrying.name), kept = ctx.strips.get(carrying.id)
  const recorded = (n: number) => n < k && (!!kept?.heldWith?.includes(n) || !!kept?.with?.some(item => item.number === n && item.status === 'HOLD'))
  const inParcel = others(ctx, order).filter(o => o.id !== carrying.id && (holdReason(o) ? recorded(num(o.name)) && mayTravel(o) : ctx.strips.get(o.id)?.ridesOn?.order === k))
  return parcelPaper('booked', num(order.name), '', k, [carrying, order, ...inParcel].map(o => ({ ...member(o), moved: moved.includes(o) })), heldOf(ctx, order))
}

type Slip = { order_id: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip }
/** The person's slips as F's hand list reads them, this order's as it prints now. */
function slipsOf(ctx: Read, order: SlipOrder, mark: Mark, strip: SlipStrip): Slip[] {
  const rows = others(ctx, order).flatMap(o => { const row = ctx.rows.get(o.id); return row ? [{ order_id: o.id, order_number: num(o.name), mark: row.mark, strip: ctx.strips.get(o.id) ?? row.strip }] : [] })
  return [{ order_id: order.id, order_number: num(order.name), mark, strip }, ...rows]
}
/** F's carrier of this order's parcel: the oldest slip that carries it (`paperTravellers`), this order's own when it carries.
 * ponytail: F's hand list also drops a carrier another carrier took; a chain of three D parcels may read differently there. */
function handCarrier(slips: readonly Slip[], self: Slip): Slip | undefined {
  return slips.filter(s => paperTravellers(s, slips).length).sort((a, b) => a.order_number - b.order_number)
    .find(s => s === self || paperTravellers(s, slips).some(t => t.order_id === self.order_id))
}
/** A first page that prints with no number Loupe booked: a HOLD slip names the parcel of the person it stays out of (a
 * booked one with a live number, else F's); any other slip carries or joins the parcel F's rule gives it. */
export function unbookedPaper(ctx: Read, order: SlipOrder, mark: Mark, strip: SlipStrip): string | null {
  const slips = slipsOf(ctx, order, mark, strip), self = slips[0]
  if (isHeld(mark)) {
    const live = slips.filter(s => s !== self && s.strip.tracking?.number && !holdReason(ctx.open.get(s.order_id)!)).sort((a, b) => a.order_number - b.order_number)[0]
    if (live && !(self.order_number < live.order_number && live.strip.heldWith?.includes(self.order_number))) return parcelPaper('booked', self.order_number, holdReason(order), live.order_number, [], []).words
    const hand = handCarrier(slips, self) // a held slip never carries (F's rule)
    return hand ? parcelPaper('hand', self.order_number, holdReason(order), hand.order_number, [], []).words : null
  }
  const k = handCarrier(slips, self) ?? self
  const parcel = [k, ...paperTravellers(k, slips)].flatMap(s => { const o = ctx.open.get(s.order_id); return o ? [member(o)] : [] })
  return parcelPaper('hand', self.order_number, '', k.order_number, parcel, heldOf(ctx, order)).words
}
