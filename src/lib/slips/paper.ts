import { paperTravellers } from '@/lib/flow/summary'
import type { Ctx, Ready } from './book'
import { personKey } from './club'
import { BRINGS_HELD, holdReason, isHeld, mayTravel, num, paid, pay, status, type ParcelKind } from './plan'
import { NEED_ADDRESS, type Mark, type SlipOrder, type SlipStrip } from './types'

/**
 * The club words on a slip, written at print (the lead's ruling and approval of 7 Dec 2026 on flow-c's twin finding B):
 * a parcel Loupe books from C's decision, a parcel numbered by hand from F's own rule (`paperTravellers`), so the paper,
 * the scan and the hand list read one parcel. They print under the strip (`render.ts`). The page before the click lists
 * only facts (`plan.ts`). A booked parcel's `with` is its other orders (the carrier first on a rider's slip) and `heldWith`
 * the held ones that go; an order that stays out is named in the words only. Only an order that may travel goes
 * (`mayTravel`); one not fully paid is never named, except to be taken out of a box it is in (flow-c, S3).
 */
/** Why an order stays out: held (R1.2), not fully paid (R1.3), or its fulfilment orders too many to read (S7). */
type Why = 'held' | 'unpaid' | 'large'
/** `why`: set when it is held or may not travel. `moved`: a ride moves it into the parcel (R3.7). `from`: the order whose
 * box holds its pieces and that no longer travels with it (S4). `own`: its own packed box carries a cancelled number (S6).
 * `inBox`: its pieces are in this parcel's box (S3). */
interface Member { number: number; status: string; why?: Why; moved?: boolean; from?: number; own?: boolean; inBox?: boolean }
/** `words` null: nothing to say (an order that goes alone with no held order of the person, a HOLD slip with no parcel). */
export interface Paper { with: SlipStrip['with']; heldWith: number[]; words: string | null }
const UNTIL: Readonly<Record<ParcelKind, string>> = { booked: 'its hold is lifted', hand: 'staff lift its hold' }
const MOVE = 'its own number is cancelled: move its parcel into this one'
const LABEL: Readonly<Record<Why, string>> = { held: 'on hold', unpaid: 'not fully paid', large: 'fulfil it in Shopify' }
const and = (ns: readonly number[]) => (ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}` : `${ns[0]}`)
const byNumber = (a: { number: number }, b: { number: number }) => a.number - b.number

/** The one wording function. `parcel`: every order of the parcel, its carrier and this order included, as C decided or F
 * reads it; `stays`: the person's other orders that stay out; `hold`: this order's own hold, on its HOLD slip. An action
 * in brackets only for what this paper's decision moves (flow-c, 7 Dec): the carrier's slip brings its held older orders
 * from hold (R3.4, R7.8) and moves the boxes of numbers cancelled (R3.7, S6); a rider's slip moves what its ride moved and
 * names the parcel's other orders as facts, since the carrier's slip already told its packer. Pieces in a box that no
 * longer goes with them are moved out of it (S4); pieces of an order that stays out are taken out of this box (S3). */
export function parcelPaper(kind: ParcelKind, self: number, carrier: number | null, parcel: readonly Member[], stays: readonly Member[], hold?: { reason: string; why: Why }): Paper {
  if (hold) return { with: [], heldWith: [], words: carrier === null ? null : `${hold.reason[0].toUpperCase()}${hold.reason.slice(1)}. Stays out of ${carrier}'s parcel until ${hold.why === 'unpaid' ? 'it is fully paid' : UNTIL[kind]}.` }
  const k = carrier ?? self, carries = k === self, me = parcel.find(m => m.number === self)
  const going = parcel.filter(m => m.number !== self && m.number !== k && (!m.why || (m.why === 'held' && BRINGS_HELD[kind] && m.number < k && !m.inBox))).sort(byNumber)
  const out = [...parcel.filter(m => m.why), ...stays].filter((m, i, all) => m.number !== self && m.number !== k && !going.some(g => g.number === m.number) && all.findIndex(x => x.number === m.number) === i).sort(byNumber)
  const movers = carries ? [...(me?.from ? [me] : []), ...going.filter(m => m.from)] : []
  const boxes = [...new Set(movers.map(m => m.from!))].map(d => { const ns = movers.filter(m => m.from === d).map(m => m.number).sort((a, b) => a - b); return ` ${and(ns)} no longer ${ns.length > 1 ? 'travel' : 'travels'} with ${d}: move ${ns.length > 1 ? 'them' : 'it'} out of ${d}'s parcel into this one.` }).join('')
  const mine = carries || !me ? '' : me.from ? ` It no longer travels with ${me.from}: move it out of ${me.from}'s parcel.` : me.own ? ` Its own number is cancelled: move its parcel into this one.` : ''
  const action = (m: Member) => (carries ? (m.why === 'held' ? ' (bring it from hold)' : m.own ? ` (${MOVE})` : '') : m.moved ? ` (${MOVE})` : '')
  const plain = going.filter(m => !carries || !m.from)
  const also = plain.length ? ` Also in ${carries ? 'this parcel' : 'it'}: ${plain.map(m => `${m.number}${action(m)}`).join(', ')}.` : ''
  // A booked parcel names what stays out by its reason; an order whose pieces are in the box (S3, B2) and every order of a
  // parcel numbered by hand read with the S3 phrases, which say what it waits for and to take it out (lead, 7 Dec).
  const plainly = (m: Member) => kind === 'booked' && (!m.inBox || m.why === 'large')
  const entry = (m: Member) => `${m.number}${plainly(m) ? ` (${LABEL[m.why!]}${m.inBox ? ': take it out of this parcel' : ''})` : m.inBox ? ' (take it out of this parcel)' : ''}`
  const sentence = (ms: readonly Member[], one: string, many: string) => (ms.length ? ` ${ms.length > 1 ? many : one}: ${ms.map(entry).join(', ')}.` : '')
  const rest = out.filter(m => !plainly(m))
  const stay = sentence(out.filter(plainly), 'Stays out', 'Stay out') + sentence(rest.filter(m => m.why !== 'unpaid'), 'Stays out until staff lift its hold', 'Stay out until staff lift their holds')
    + sentence(rest.filter(m => m.why === 'unpaid'), 'Stays out until it is fully paid', 'Stay out until they are fully paid')
  const head = !carries ? `Goes in ${k}'s parcel${kind === 'booked' ? `, under ${k}'s number` : ''}.` : boxes || also || stay ? `Carries the ${kind === 'booked' ? 'number' : 'parcel'}.` : ''
  const carrying = carries ? [] : parcel.filter(m => m.number === k)
  return { with: [...carrying, ...going].map(m => ({ number: m.number, status: m.status })), heldWith: carries ? going.filter(m => m.why === 'held').map(m => m.number) : [], words: head + mine + boxes + also + stay || null }
}

type Read = Pick<Ctx, 'open' | 'rows' | 'strips'>
const why = (o: SlipOrder): Why | undefined => (!paid(o) ? 'unpaid' : holdReason(o) ? 'held' : o.fulfillmentOrdersComplete === false ? 'large' : undefined)
/** A parcel numbered by hand reads no fulfilment orders of its own: S7 is the booked parcel's (the scan's) concern. */
const member = (o: SlipOrder, kind: ParcelKind = 'booked'): Member => ({ number: num(o.name), status: holdReason(o) || !paid(o) ? 'HOLD' : status(o).replace(/^./, c => c.toUpperCase()), why: kind === 'hand' && why(o) === 'large' ? undefined : why(o) })
const others = (ctx: Read, order: SlipOrder) => [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && paid(o))
/** The person's other fully paid orders that stay out of a booked parcel: held, or too large to read (S7). */
const staysOf = (ctx: Read, order: SlipOrder, kind: ParcelKind) => others(ctx, order).filter(o => holdReason(o) || (kind === 'booked' && !mayTravel(o))).map(o => member(o, kind))
const tracking = (ctx: Read, o: SlipOrder) => ctx.strips.get(o.id)?.tracking
/** S6: its own packed box carries a number cancelled since, and it rides on nothing else. */
const ownBox = (ctx: Read, o: SlipOrder, k: number) => !tracking(ctx, o)?.number && !!tracking(ctx, o)?.cancelled?.length && [undefined, k].includes(ctx.strips.get(o.id)?.ridesOn?.order)
/** S4: the order whose box holds `o`'s pieces, when that order is not in the parcel being written. */
const boxOf = (ctx: Read, o: SlipOrder, parcel: readonly SlipOrder[]) => { const d = ctx.strips.get(o.id)?.ridesOn?.order; return d && !parcel.some(p => num(p.name) === d) ? d : undefined }

/** C decided `book`: this order carries the parcel, with `members` (its travellers that go and the orders joining it, R3.5).
 * Call it before the booking points the travellers at it, so an order still riding on a dead number reads as such. */
export function carrierPaper(ctx: Read, order: SlipOrder, members: readonly SlipOrder[], inBox: readonly SlipOrder[] = []): Paper {
  const parcel = [order, ...members], k = num(order.name)
  return parcelPaper('booked', k, k, [...parcel.map(o => ({ ...member(o), from: boxOf(ctx, o, parcel), own: o !== order && ownBox(ctx, o, k) })), ...inBox.map(o => ({ ...member(o), inBox: true }))], staysOf(ctx, order, 'booked'))
}
/** C decided `ride`: this order goes in `carrying`'s parcel, with `moved` (the travellers the ride moves there, R3.7). Its
 * other orders as A's scan sends them: the orders riding on it, and a held one only when the carrier's slip recorded it as
 * held and older and its hold is one the scan releases (R7.8, `mayTravel`); any other held one stays out here (R7.9).
 * Call it once the orders that move with this one ride, before this one's own `ridesOn` changes. */
export function riderPaper(ctx: Read, order: SlipOrder, carrying: SlipOrder, moved: readonly SlipOrder[], inBox: readonly SlipOrder[] = []): Paper {
  const k = num(carrying.name), kept = ctx.strips.get(carrying.id)
  const recorded = (n: number) => n < k && (!!kept?.heldWith?.includes(n) || !!kept?.with?.some(item => item.number === n && item.status === 'HOLD'))
  const inParcel = others(ctx, order).filter(o => o.id !== carrying.id && (holdReason(o) ? recorded(num(o.name)) && mayTravel(o) : ctx.strips.get(o.id)?.ridesOn?.order === k))
  const parcel = [carrying, order, ...inParcel]
  return parcelPaper('booked', num(order.name), k, [...parcel.map(o => ({ ...member(o), moved: moved.includes(o), ...(o === order ? { from: boxOf(ctx, o, parcel), own: ownBox(ctx, o, k) } : {}) })),
    ...inBox.map(o => ({ ...member(o), inBox: true }))], staysOf(ctx, order, 'booked'))
}

type Slip = { order_id: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip }
/** The person's slips as F's hand list reads them, this order's as it prints now; an order printed earlier in this request
 * reads with the mark it prints with (`work` keeps it on the row in memory, review-c B1). */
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
  const slips = slipsOf(ctx, order, mark, strip), self = slips[0], hold = { reason: holdReason(order), why: 'held' as const }
  if (isHeld(mark)) {
    const live = slips.filter(s => s !== self && s.strip.tracking?.number && !holdReason(ctx.open.get(s.order_id)!)).sort((a, b) => a.order_number - b.order_number)[0]
    if (live && !(self.order_number < live.order_number && live.strip.heldWith?.includes(self.order_number))) return parcelPaper('booked', self.order_number, live.order_number, [], [], hold).words
    const hand = handCarrier(slips, self) // a held slip never carries (F's rule)
    return hand ? parcelPaper('hand', self.order_number, hand.order_number, [], [], hold).words : null
  }
  const k = handCarrier(slips, self) ?? self
  const parcel = [k, ...paperTravellers(k, slips)].flatMap(s => { const o = ctx.open.get(s.order_id); return o ? [member(o, 'hand')] : [] })
  return parcelPaper('hand', self.order_number, k.order_number, parcel, staysOf(ctx, order, 'hand')).words
}

type Patch = [SlipOrder, Record<string, unknown>]
/** S3 (lead, confirmed by flow-c): a courier change to a courier Loupe does not book keeps the parcel one parcel, numbered
 * by hand. Every order riding on the cancelled number stops riding, takes the new courier and stands in the carrier's
 * `with` in the hand meaning, so F's hand list finds it there; one that may not travel (held, or no longer fully paid: its
 * pieces are in the box, so it is named) is told to come out of the box. */
function courierChange(ctx: Read, order: SlipOrder, strip: SlipStrip): Patch[] {
  const self = num(order.name), riders = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && ctx.strips.get(o.id)?.ridesOn?.order === self)
  const parcel = [order, ...riders].map(o => ({ ...member(o, 'hand'), inBox: o !== order }))
  const kept = parcel.filter(m => m.number !== self).sort(byNumber).map(m => ({ number: m.number, status: m.why ? 'HOLD' : m.status }))
  const courier = { carrier: strip.carrier ?? null, dTracking: strip.dTracking ?? null, roll: strip.roll ?? null }
  const said = (o: SlipOrder) => { const w = why(o); return (w === 'held' || w === 'unpaid' ? parcelPaper('hand', num(o.name), self, [], [], { reason: holdReason(o) || `not fully paid (${pay(o)})`, why: w }) : parcelPaper('hand', num(o.name), self, parcel, staysOf(ctx, o, 'hand'))).words }
  return [...riders.map((o): Patch => [o, { ridesOn: null, ...courier, words: said(o) }]),
    [order, { with: kept, heldWith: kept.filter(item => item.status === 'HOLD').map(item => item.number), words: parcelPaper('hand', self, self, parcel, staysOf(ctx, order, 'hand')).words }]]
}
/** S5 (lead): the may-travel rule applies whenever paper is written, a page that decides nothing included, for an order
 * of this build's booked paper that may no longer travel (unpaid, held for a reason the scan does not release). Its paper
 * not printed yet (a first slip a stopped request booked): it was never packed, so it drops out of `with` and the words and
 * stops riding here. Already on paper: the desk packed it, so it keeps its place and its ridesOn, A's scan takes it out
 * in red, and the new paper says so (scan-reviewer). A slip printed before the paper change (no words) is left as it is. */
function refresh(ctx: Read, order: SlipOrder, strip: SlipStrip): Patch[] {
  if (strip.words === undefined || (!strip.ridesOn && !strip.tracking?.number)) return [] // booked parcels only
  const mine = (o: SlipOrder) => personKey(o) === personKey(order)
  const listed = (strip.with ?? []).flatMap(item => [...ctx.open.values()].filter(o => num(o.name) === item.number && mine(o)))
  const carrying = strip.ridesOn ? listed.find(o => num(o.name) === strip.ridesOn!.order) : undefined
  const members = listed.filter(o => o !== carrying)
  const riders = carrying ? [] : [...ctx.open.values()].filter(o => o.id !== order.id && mine(o) && !members.includes(o) && ctx.strips.get(o.id)?.ridesOn?.order === num(order.name))
  const dropped = [...members, ...riders].filter(o => !mayTravel(o))
  if (!dropped.length) return []
  // On paper: it stays in `with` (its pieces are in the box) but leaves `heldWith` (it no longer goes), so G's hold list lists it.
  if (ctx.rows.get(order.id)?.firstPrinted) return [[order, { words: (carrying ? riderPaper(ctx, order, carrying, [], dropped) : carrierPaper(ctx, order, members.filter(mayTravel), dropped)).words,
    heldWith: (strip.heldWith ?? []).filter(n => !dropped.some(o => num(o.name) === n)) }]]
  if (carrying) return [[order, { ...riderPaper(ctx, order, carrying, []) }]]
  return [...dropped.filter(o => ctx.strips.get(o.id)?.ridesOn?.order === num(order.name)).map((o): Patch => [o, { ridesOn: null }]), [order, { ...carrierPaper(ctx, order, members.filter(mayTravel)) }]]
}
/** What a page that prints writes besides its decision (`work`): a first page with no number Loupe booked keeps the
 * packing-list lines and gets the words of its parcel; a courier change to a courier Loupe does not book makes a parcel
 * numbered by hand (S3); any other page drops what may no longer travel (S5). The order's own patch comes last. */
export function afterPage(ctx: Read & Pick<Ctx, 'planned'>, kind: string, first: boolean, ready: Ready): Patch[] {
  const { order, strip } = ready, planned = ctx.planned.get(order.id)?.strip
  if (ready.booked || strip.ridesOn || (!first && kind !== 'courier')) return refresh(ctx, order, strip)
  if (kind === 'courier') return courierChange(ctx, order, strip)
  if (!planned) return []
  return [[order, { with: planned.with, heldWith: planned.heldWith, words: strip.flags.includes(NEED_ADDRESS) ? null : unbookedPaper(ctx, order, ready.mark, strip) }]]
}
