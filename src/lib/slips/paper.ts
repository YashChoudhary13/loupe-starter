import type { CourierId } from '@/lib/couriers/types'
import type { SlipPage } from '@/lib/flow/pages'
import { assignedNumber, liveNumbers } from '@/lib/flow/numbers'
import { lateCancel } from '@/lib/flow/react'
import { CUTOFF_IST, istMinutes } from './auto'
import { family, handCourier, paperTravellers } from '@/lib/flow/summary'
import type { Ctx, Ready } from './book'
import type { StoredRow } from './print'
import { indiaPostTag } from './carrier'
import { personKey, type ClubMember } from './club'
import { BRINGS_HELD, heldNow, holdReason, isHeld, mayTravel, num, paid, pay, status, type ParcelKind } from './plan'
import { NEED_ADDRESS, type Mark, type SlipOrder, type SlipStrip } from './types'

/**
 * The club words on a slip, written at print (the lead's ruling and approval of 7 Dec 2026 on flow-c's twin finding B):
 * a parcel Loupe books from C's decision, a parcel numbered by hand from F's own rule (`paperTravellers`), so the paper,
 * the scan and the hand list read one parcel. They print under the strip (`render.ts`). The page before the click lists
 * only facts (`plan.ts`). A booked parcel's `with` is its other orders (the carrier first on a rider's slip) and `heldWith`
 * the held ones that go; an order that stays out is named in the words only. Only an order that may travel goes
 * (`mayTravel`); one not fully paid is never named, except to be taken out of a box it is in (flow-c, S3).
 */
/** Why an order stays out: held (R1.2), not fully paid (R1.3), or Shopify does not let the scan fulfil it (`large`: its
 * fulfilment orders too many to read, S7, or scheduled, S1). */
type Why = 'held' | 'unpaid' | 'large'
/** `why`: set when it is held or may not travel. `moved`: a ride moves it into the parcel (R3.7). `from`: the order whose
 * box holds its pieces and that no longer travels with it (S4). `own`: its own packed box carries a cancelled number (S6).
 * `inBox`: printed paper put its pieces in this parcel's box (S3, B2). `leaves`: its pieces are in this box but its own
 * page, printing in this request, decides where it goes (S3b). `back`: an earlier paper took its pieces out of this very
 * parcel (B3, `takenOut`). `left`: the order of `from` is no longer open, so its parcel may have left (lead). */
interface Member { number: number; status: string; why?: Why; moved?: boolean; from?: number; left?: boolean; own?: boolean; inBox?: boolean; leaves?: boolean; back?: boolean; cancelled?: boolean }
/** `words` null: nothing to say (an order that goes alone with no held order of the person, a HOLD slip with no parcel). */
export interface Paper { with: SlipStrip['with']; heldWith: number[]; words: string | null; said?: SlipStrip['with']; of?: number | null; claims?: SlipOrder[] }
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
  // "this parcel" only on the carrier's own slip; every other slip names the parcel by its carrier (the lead, 7 Dec).
  const k = carrier ?? self, carries = k === self, me = parcel.find(m => m.number === self), here = carries ? 'this parcel' : `${k}'s parcel`
  const going = parcel.filter(m => m.number !== self && m.number !== k && !m.leaves && !m.cancelled && (!m.why || (m.why === 'held' && BRINGS_HELD[kind] && m.number < k && !m.inBox))).sort(byNumber)
  const out = [...parcel.filter(m => m.why && !m.cancelled), ...stays].filter((m, i, all) => m.number !== self && m.number !== k && !going.some(g => g.number === m.number) && all.findIndex(x => x.number === m.number) === i).sort(byNumber)
  const movers = carries ? [...(me?.from ? [me] : []), ...going.filter(m => m.from)] : []
  // S4, the lead's words: firm while the old carrier is open; when it is not (it left, or it was cancelled: Loupe cannot tell
  // which), the sentence holds in both cases.
  const boxes = [...new Set(movers.map(m => m.from!))].map(d => {
    const group = movers.filter(m => m.from === d), ns = group.map(m => m.number).sort((a, b) => a - b), many = ns.length > 1
    return ` ${and(ns)} no longer ${many ? 'travel' : 'travels'} with ${d}` + (group.some(m => m.left) ? `. If ${many ? 'their' : 'its'} pieces are still in ${d}'s parcel, move them into this one.` : `: move ${many ? 'them' : 'it'} out of ${d}'s parcel into this one.`)
  }).join('')
  const mine = carries || !me ? '' : me.back ? ' Put its pieces back in that parcel.' : me.from ? ` It no longer travels with ${me.from}${me.left ? `. If its pieces are still in ${me.from}'s parcel, move them out.` : `: move it out of ${me.from}'s parcel.`}` : me.own ? ` Its own number is cancelled: move its pieces into ${k}'s parcel.` : ''
  const action = (m: Member) => (carries ? (m.why === 'held' ? ' (bring it from hold)' : m.own ? ` (${MOVE})` : '') : m.moved ? ` (its own number is cancelled: move its pieces into ${k}'s parcel)` : '')
  const plain = going.filter(m => !carries || !m.from)
  const also = plain.length ? ` Also in ${carries ? 'this parcel' : 'it'}: ${plain.map(m => `${m.number}${action(m)}`).join(', ')}.` : ''
  // A booked parcel names what stays out by its reason; an order whose pieces are in the box (S3, B2) and every order of a
  // parcel numbered by hand read with the S3 phrases, which say what it waits for and to take it out (lead, final 7 Dec).
  const plainly = (m: Member) => kind === 'booked' && (!m.inBox || m.why === 'large')
  const entry = (m: Member) => `${m.number}${plainly(m) ? ` (${LABEL[m.why!]}${m.inBox ? `: take it out of ${here}` : ''})` : m.inBox ? ` (take it out of ${here})` : ''}`
  const sentence = (ms: readonly Member[], one: string, many: string) => (ms.length ? ` ${ms.length > 1 ? many : one}: ${ms.map(entry).join(', ')}.` : '')
  const rest = out.filter(m => !plainly(m))
  const stay = sentence(out.filter(plainly), 'Stays out', 'Stay out') + sentence(rest.filter(m => m.why !== 'unpaid'), 'Stays out until staff lift its hold', 'Stay out until staff lift their holds')
    + sentence(rest.filter(m => m.why === 'unpaid'), 'Stays out until it is fully paid', 'Stay out until they are fully paid')
  const gone = parcel.filter(m => m.leaves).map(m => m.number).sort((a, b) => a - b)
  // H4c (lead): a cancelled order whose parcel has not left has its items in this box: the carrier's page names it last
  const cut = carries ? parcel.filter(m => m.cancelled).map(m => m.number).sort((a, b) => a - b) : []
  const cancelled = cut.length ? ` Cancelled: ${cut.join(', ')} (take ${cut.length > 1 ? 'them' : 'it'} out of this parcel).` : ''
  const leaving = !gone.length ? '' : gone.length > 1 ? ` ${and(gone)} leave ${here}: their own slips say where they go.` : ` ${gone[0]} leaves ${here}: its own slip says where it goes.`
  const head = !carries ? `Goes in ${k}'s parcel${kind === 'booked' ? `, under ${k}'s number` : ''}.` : boxes || also || leaving || stay || cancelled ? `Carries the ${kind === 'booked' ? 'number' : 'parcel'}.` : ''
  const carrying = carries ? [] : parcel.filter(m => m.number === k)
  // HM: what the page says is in this parcel: its carrier, its members, its own held members and those leaving it
  const said = [...new Map([...carrying, ...going, ...parcel.filter(m => m.why || m.inBox || m.leaves || (carries && m.cancelled))].filter(m => m.number !== self).map(m => [m.number, { number: m.number, status: m.status }])).values()].sort(byNumber)
  return { with: [...carrying, ...going].map(m => ({ number: m.number, status: m.status })), heldWith: carries ? going.filter(m => m.why === 'held').map(m => m.number) : [], words: head + mine + boxes + also + leaving + stay + cancelled || null, said }
}

type Read = Pick<Ctx, 'open' | 'rows' | 'strips' | 'marks'> & Partial<Pick<Ctx, 'gone' | 'deciding'>>
/** GAP3 (lead): F reads the person's open orders and the cancelled ones their slips name (`gone`): a cancelled carrier's
 * parcel passes on at once. Nothing else of the paper sees a cancelled order. */
const readable = (ctx: Read) => [...ctx.open.values(), ...(ctx.gone?.values() ?? [])]
/** HM (lead): an order whose page that decides its parcel (a first kind, a courier page) prints in this request is read
 * without its old statement once every page of the person is worked: that page decides where it goes. A page that decides
 * nothing (an Order edited page, a box, a re-send) leaves its order where its statement puts it. */
const fresh = (ctx: Read, id: string, strip: SlipStrip): SlipStrip => (ctx.deciding?.has(id) && strip.parcelOf !== undefined ? { ...strip, parcelOf: undefined } : strip)
const why = (o: SlipOrder): Why | undefined => (!paid(o) ? 'unpaid' : holdReason(o) ? 'held' : !mayTravel(o) ? 'large' : undefined)
/** A parcel numbered by hand reads no fulfilment orders of its own: S7 is the booked parcel's (the scan's) concern. */
const member = (o: SlipOrder, kind: ParcelKind = 'booked'): Member => ({ number: num(o.name), status: holdReason(o) || !paid(o) ? 'HOLD' : status(o).replace(/^./, c => c.toUpperCase()), why: kind === 'hand' && why(o) === 'large' ? undefined : why(o) })
const others = (ctx: Read, order: SlipOrder) => [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && paid(o))
/** The person's other fully paid orders that stay out of a booked parcel: held, or too large to read (S7). */
const staysOf = (ctx: Read, order: SlipOrder, kind: ParcelKind) => others(ctx, order).filter(o => holdReason(o) || (kind === 'booked' && !mayTravel(o))).map(o => member(o, kind))
const tracking = (ctx: Read, o: SlipOrder) => ctx.strips.get(o.id)?.tracking
/** The strip as this request read it: this request's paper prints at its end, so a box is where that strip put it. */
const read = (ctx: Read, o: SlipOrder) => ctx.rows.get(o.id)?.strip ?? ctx.strips.get(o.id)
/** S6: its own packed box carries a number cancelled since, and it rides on nothing else; said once, when it joins `k`. */
const ownBox = (ctx: Read, o: SlipOrder, k: number) => !tracking(ctx, o)?.number && !!tracking(ctx, o)?.cancelled?.length && [undefined, k].includes(ctx.strips.get(o.id)?.ridesOn?.order) && read(ctx, o)?.ridesOn?.order !== k
/** B3 (lead): an earlier paper told the desk to take its pieces out of a parcel, and its own page has not placed it since. */
const takenOut = (ctx: Read, o: SlipOrder) => ctx.strips.get(o.id)?.takenOut
/** Item E (lead): whether `o` goes in `carrier`'s parcel. An order with paper in this box (as this request read it: it rode
 * here after a slip of its own printed, or the carrier's slip listed it as going) goes only with no hold at all, fully paid
 * and readable (`why`): held after its slip printed, it never goes while held (R7.9). An older order the carrier's slip
 * recorded as held goes when the scan releases its hold (R7.8, `mayTravel`), and so does an order joining the parcel now. */
export function goesIn(ctx: Read, o: SlipOrder, carrier: SlipOrder): boolean {
  const k = num(carrier.name), n = num(o.name), was = read(ctx, carrier)
  const recorded = n < k && [was, ctx.strips.get(carrier.id)].some(s => !!s?.heldWith?.includes(n) || !!s?.with?.some(item => item.number === n && item.status === 'HOLD'))
  const boxed = (read(ctx, o)?.ridesOn?.order === k && !!ctx.rows.get(o.id)?.firstPrinted) || !!was?.with?.some(item => item.number === n && item.status !== 'HOLD')
  return boxed && !recorded ? !why(o) : mayTravel(o)
}
/** S4: the order whose box holds `o`'s pieces, when that order is not in the parcel being written: the ride its row had
 * when this request read it (S3b: a booking earlier in the request may have pointed it elsewhere already). None once an
 * earlier paper took its pieces out (B3). */
/** Item G (review-c's seed 690): the parcel whose box held `o`'s pieces when this request read the slips: the one it rode on,
 * or a parcel numbered by hand whose carrier's slip puts it in (F's rule). */
export const boxWas = (ctx: Read, o: SlipOrder) => read(ctx, o)?.ridesOn?.order ?? handIn(ctx, o, false)
const boxOf = (ctx: Read, o: SlipOrder, parcel: readonly SlipOrder[]) => { const d = boxWas(ctx, o); return d && !takenOut(ctx, o) && !parcel.some(p => num(p.name) === d) ? d : undefined }
/** `from` and whether its order is still open (any person: a re-addressed carrier is another person and still open). */
const fromOf = (ctx: Read, o: SlipOrder, parcel: readonly SlipOrder[]) => { const d = boxOf(ctx, o, parcel); return d ? { from: d, left: ![...ctx.open.values()].some(p => num(p.name) === d) } : {} }

/** C decided `book`: this order carries the parcel, with `members` (its travellers that go and the orders joining it, R3.5).
 * Call it before the booking points the travellers at it, so an order still riding on a dead number reads as such. */
export function carrierPaper(ctx: Read, order: SlipOrder, members: readonly SlipOrder[], inBox: readonly SlipOrder[] = []): Paper {
  const parcel = [order, ...members], k = num(order.name)
  for (const o of inBox) ctx.marks.set(o.id, k) // B3
  return parcelPaper('booked', k, k, [...parcel.map(o => ({ ...member(o), ...fromOf(ctx, o, parcel), own: o !== order && ownBox(ctx, o, k) })), ...inBox.map(o => ({ ...member(o), inBox: true }))], staysOf(ctx, order, 'booked'))
}
/** C decided `ride`: this order goes in `carrying`'s parcel, with `moved` (the travellers the ride moves there, R3.7). Its
 * other orders as A's scan sends them: the orders riding on it that may travel, and a held one only when the carrier's slip
 * recorded it as held and older and its hold is one the scan releases (R7.8, `mayTravel`); any other held one stays out
 * (R7.9). An order riding on it that may not travel has its pieces in the box, so it is named to take out, as the scan shows
 * it (the lead's (c), R3.3). Call it once the orders that move with this one ride, before this one's own `ridesOn` changes. */
export function riderPaper(ctx: Read, order: SlipOrder, carrying: SlipOrder, moved: readonly SlipOrder[], inBox: readonly SlipOrder[] = []): Paper {
  const k = num(carrying.name), kept = ctx.strips.get(carrying.id), rides = (o: SlipOrder) => ctx.strips.get(o.id)?.ridesOn?.order === k
  const recorded = (n: number) => n < k && (!!kept?.heldWith?.includes(n) || !!kept?.with?.some(item => item.number === n && item.status === 'HOLD'))
  const inParcel = others(ctx, order).filter(o => o.id !== carrying.id && mayTravel(o) && !takenOut(ctx, o) && (holdReason(o) ? recorded(num(o.name)) : rides(o)))
  const boxed = [...inBox, ...[...ctx.open.values()].filter(o => o.id !== order.id && o.id !== carrying.id && personKey(o) === personKey(order) && rides(o) && !inParcel.includes(o) && why(o) && !inBox.some(b => b.id === o.id))]
  for (const o of boxed) ctx.marks.set(o.id, k) // B3
  const parcel = [carrying, order, ...inParcel], out = takenOut(ctx, order)
  return parcelPaper('booked', num(order.name), k, [...parcel.map(o => ({ ...member(o), moved: moved.includes(o), ...(o === order ? { ...fromOf(ctx, o, parcel), own: ownBox(ctx, o, k), back: out?.order === k } : {}) })),
    ...boxed.map(o => ({ ...member(o), inBox: true }))], staysOf(ctx, order, 'booked'))
}

type Slip = { order_id: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip }
/** The person's slips as F's hand list reads them, this order's as it prints now; an order printed earlier in this request
 * reads with the mark it prints with (`work` keeps it on the row in memory, review-c B1). */
function slipsOf(ctx: Read, order: SlipOrder, mark: Mark, strip: SlipStrip): Slip[] {
  const rows = readable(ctx).filter(o => o.id !== order.id && personKey(o) === personKey(order)).flatMap(o => { const row = ctx.rows.get(o.id); return row ? [{ order_id: o.id, order_number: num(o.name), mark: row.mark, strip: fresh(ctx, o.id, ctx.strips.get(o.id) ?? row.strip) }] : [] })
  return [{ order_id: order.id, order_number: num(order.name), mark, strip: fresh(ctx, order.id, strip) }, ...rows]
}
/** H4 (lead): F's rule reads which of the person's orders may travel now: open, fully paid and not held. */
const travelsIn = (ctx: Read) => (s: { order_id: string }) => { const o = ctx.open.get(s.order_id); return !!o && !heldNow(o) }
/** F's carrier of this order's parcel: the oldest slip that carries it (`paperTravellers`), this order's own when it carries.
 * ponytail: F's hand list also drops a carrier another carrier took; a chain of three D parcels may read differently there. */
function handCarrier(ctx: Read, slips: readonly Slip[], self: Slip): Slip | undefined {
  const of = (s: Slip) => paperTravellers(s, slips, travelsIn(ctx))
  return slips.filter(s => of(s).length).sort((a, b) => a.order_number - b.order_number).find(s => s === self || of(s).some(t => t.order_id === self.order_id))
}
/** A first page that prints with no number Loupe booked: a HOLD slip names the parcel of the person it stays out of (a
 * booked one with a live number, else F's); any other slip carries or joins the parcel F's rule gives it. */
export function unbookedPaper(ctx: Read, order: SlipOrder, mark: Mark, strip: SlipStrip): Pick<Paper, 'words' | 'said' | 'of' | 'claims'> {
  const slips = slipsOf(ctx, order, mark, strip), self = slips[0], hold = { reason: holdReason(order), why: 'held' as const }
  if (isHeld(mark)) {
    const live = slips.filter(s => s !== self && s.strip.tracking?.number && !heldNow(ctx.open.get(s.order_id)!)).sort((a, b) => a.order_number - b.order_number)[0]
    if (live && !(self.order_number < live.order_number && live.strip.heldWith?.includes(self.order_number))) return { words: parcelPaper('booked', self.order_number, live.order_number, [], [], hold).words }
    const hand = handCarrier(ctx, slips, self) // a held slip never carries (F's rule)
    return { words: hand ? parcelPaper('hand', self.order_number, hand.order_number, [], [], hold).words : null, said: hand ? [{ number: hand.order_number, status: status(ctx.open.get(hand.order_id)!) }] : [], of: hand?.order_number ?? null }
  }
  const k = handCarrier(ctx, slips, self) ?? self, named = [k, ...paperTravellers(k, slips, travelsIn(ctx))]
  const going = (on: SlipStrip | undefined, n: number) => !!on?.with?.some(item => item.number === n && item.status !== 'HOLD')
  // H3: a slip of this parcel listed it as going, as it stands or as this request read it (a member that carried before)
  const packed = (n: number) => named.some(m => going(m.strip, n) || going(ctx.rows.get(m.order_id)?.strip, n))
  // H4: one that may not travel is in the box a slip of this parcel put it in, though the carrier's slip may no longer name
  // it (an order not fully paid is not in the plan's lines): it is named, to be taken out
  const members = [...named, ...slips.filter(s => !named.includes(s) && !travelsIn(ctx)(s) && packed(s.order_number))]
  const parcel = members.flatMap((s): Member[] => {
    // H4c (lead): a cancelled order read with this parcel (GAP3 reads only one a slip put in it, never one held out of it)
    // has its items in the box; only the carrier's page names it (`parcelPaper`)
    const o = ctx.open.get(s.order_id), out = o && takenOut(ctx, o)
    if (!o) return ctx.gone?.has(s.order_id) ? [{ number: s.order_number, status: 'Cancelled', cancelled: true }] : []
    const boxed = !!o && s !== k && heldNow(o) && (out ? out.order === k.order_number || going(k.strip, s.order_number) : packed(s.order_number))
    if (boxed) ctx.marks.set(o.id, k.order_number) // item E: it went in this box; held since, it is taken out (B3)
    return o && (boxed || why(o) !== 'unpaid') ? [{ ...member(o, 'hand'), inBox: boxed }] : [] // not fully paid: named only to come out (flow-c)
  })
  // HM (lead, 8 Dec): a carrier's page states the parcel of the orders its box holds that have no page of their own here
  // (stored on theirs, not printed), of two kinds only: the SAME box under a new carrier (the heir's takeover, an order with
  // no statement yet, a cancelled one the box still holds, H4c: nobody is repacked), and an order in NO box (held: an unstated
  // held order, a held ex-carrier taking the HOLD wording). Never an order packed elsewhere (c): a stated order is a member
  // only of the parcel it states, unless its own page prints in this request (`fresh`, `ctx.deciding`).
  const claims = k === self ? members.flatMap(s => { const o = ctx.open.get(s.order_id) ?? ctx.gone?.get(s.order_id); return o && s !== self && (ctx.strips.get(o.id)?.parcelOf ?? undefined) !== k.order_number ? [o] : [] }) : []
  return { ...parcelPaper('hand', self.order_number, k.order_number, parcel, staysOf(ctx, order, 'hand')), of: k.order_number, claims }
}
/** D228 (owner, 22 Dec 2026: CLUB printed with no order number). A page by hand whose parcel holds nobody else still belongs to a
 * customer with other open orders: a HOLD slip lists them all; a slip that carries lists those packed earlier under the same
 * courier (same name, address and phone, `personKey`), and its words say what to do with them. Loupe books nothing here and
 * cannot tell whether the older parcel has left, so the sentence holds in both cases. */
function beside(ctx: Read, order: SlipOrder, paper: Pick<Paper, 'words' | 'said' | 'of'>): Pick<SlipStrip, 'others'> & { words: string | null } {
  const strip = ctx.strips.get(order.id), held = heldNow(order), courier = strip ? family(handCourier(strip)) : null
  const hand = (o: SlipOrder) => { const its = ctx.strips.get(o.id) ?? ctx.rows.get(o.id)?.strip; return !!its && !heldNow(o) && !takenOut(ctx, o) && !!courier && family(handCourier(its)) === courier }
  const list = !held && paper.of !== num(order.name) ? [] : others(ctx, order).filter(o => (held || hand(o)) && !paper.said?.some(item => item.number === num(o.name))).map(o => member(o, 'hand')).sort(byNumber).map(({ number, status }) => ({ number, status }))
  const many = list.length > 1, say = held || !list.length ? '' : `Same customer as ${and(list.map(item => item.number))}. If ${many ? 'those parcels are' : 'that parcel is'} still here, send ${many ? 'all' : 'both'} in one parcel.`
  return { others: list.length ? list : null, words: [paper.words, say].filter(Boolean).join(' ') || null }
}
/** HM (lead): the page's words, the list of what it says is in its parcel and the parcel it states, in one patch; the orders
 * it states the parcel of follow. */
function stated(ctx: Read, order: SlipOrder, paper: Pick<Paper, 'words' | 'said' | 'of' | 'claims'>): Patch[] {
  const carrier = paper.of != null ? [...ctx.open.values()].find(o => num(o.name) === paper.of) : undefined
  return [[order, { ...beside(ctx, order, paper), ...(paper.said ? { with: paper.said, heldWith: paper.said.filter(item => item.status === 'HOLD').map(item => item.number) } : {}), ...(paper.of !== undefined ? { parcelOf: paper.of } : {}) }],
    // a held one gets no page and no restate: its stored words follow its statement (the HOLD slip's wording)
    ...(paper.claims ?? []).map((o): Patch => [o, { parcelOf: paper.of, ...(heldNow(o) && paper.of != null && !ctx.gone?.has(o.id) ? { words: parcelPaper('hand', num(o.name), paper.of, [], [], { reason: holdReason(o) || `not fully paid (${pay(o)})`, why: why(o) === 'unpaid' ? 'unpaid' : 'held' }).words,
      with: [{ number: paper.of, status: carrier ? status(carrier) : 'In progress' }], heldWith: [] } : {}) }])]
}

type Patch = [SlipOrder, Record<string, unknown>]
/** S3 (lead, confirmed by flow-c; S3a and S3b, review-c): a courier change to a courier Loupe does not book keeps the box
 * one parcel, numbered by hand and written as F's hand list reads it (`paperTravellers`). Every order riding on the
 * cancelled number stops riding and takes the new courier; the oldest that goes carries, and the others stand in its
 * `with`, one that may not travel (held, or no longer fully paid: its pieces are in the box) as HOLD, told to come out of
 * the box. A rider whose own first page is still to be worked (`ahead`) keeps riding: that page decides where it goes,
 * and the changed order's slip says so. */
function courierChange(ctx: Read & Pick<Ctx, 'ahead'>, order: SlipOrder, strip: SlipStrip): Patch[] {
  const self = num(order.name), riders = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && ctx.strips.get(o.id)?.ridesOn?.order === self)
  const d = strip.carrier === 'DTDC' && !!strip.dTracking // R1.11: the parcel goes D whole, with a rider whose own page is still to be worked
  const leaving = riders.filter(o => !heldNow(o) && (ctx.ahead.has(o.id) ? !d : takenOut(ctx, o))), box = [order, ...riders.filter(o => !leaving.includes(o))].sort((a, b) => num(a.name) - num(b.name))
  const carrier = box.find(o => !heldNow(o)) ?? order, k = num(carrier.name) // the changed order goes: a held one's page drops
  for (const o of box) if (heldNow(o)) ctx.marks.set(o.id, k) // B3: told to come out of the box
  // not one its paper put in another parcel by hand whose carrier may still travel: its own page keeps it there (seed 780)
  const elsewhere = (o: SlipOrder) => { const of = ctx.strips.get(o.id)?.parcelOf; return of != null && of !== self && [...ctx.open.values()].some(k => num(k.name) === of && k.id !== o.id && !heldNow(k)) }
  // R1.11 (owner, 8 Dec): a change to D tracking for many bags also boxes the same customer's orders whose own first page is
  // still to be worked (it waited for this one, older or newer): their pages read this paper and say "Goes in" this parcel.
  const joining = d ? [...ctx.open.values()].filter(o => o !== order && personKey(o) === personKey(order) && ctx.ahead.has(o.id)
    && !riders.includes(o) && !heldNow(o) && !ctx.strips.get(o.id)?.tracking?.number && !indiaPostTag(o) && !elsewhere(o)) : []
  const parcel = [...box, ...joining].map(o => ({ ...member(o, 'hand'), inBox: true })), gone = leaving.map(o => ({ ...member(o, 'hand'), leaves: true }))
  const listed = parcel.filter(m => m.number !== k).map(m => ({ number: m.number, status: m.status }))
  const paper = (o: SlipOrder): Record<string, unknown> => {
    const w = why(o)
    if (w === 'held' || w === 'unpaid') return { words: parcelPaper('hand', num(o.name), k, [], [], { reason: holdReason(o) || `not fully paid (${pay(o)})`, why: w }).words }
    const { with: list, words } = parcelPaper('hand', num(o.name), k, o === order ? [...parcel, ...gone] : parcel, staysOf(ctx, o, 'hand'))
    return o === carrier ? { with: listed, heldWith: listed.filter(item => item.status === 'HOLD').map(item => item.number), words } : { with: list, heldWith: [], words }
  }
  const courier = { ridesOn: null, carrier: strip.carrier ?? null, dTracking: strip.dTracking ?? null, roll: strip.roll ?? null }
  return [...box.filter(o => o !== order), order].map((o): Patch => [o, { ...(o === order ? {} : courier), ...paper(o), parcelOf: k }])
}
/** S5 (lead): the may-travel rule applies whenever paper is written, a page that decides nothing included, for an order
 * of this build's booked paper that may no longer travel (unpaid, held for a reason the scan does not release). This paper
 * not printed yet (a first slip a stopped request booked) and the order's own slip never printed either: nothing packed
 * it, so it drops out of `with` and the words and stops riding here. Already on paper, this one or its own: the desk may
 * have packed it, so it keeps its place and its ridesOn, A's scan takes it out in red, and the new paper says so
 * (scan-reviewer; the lead's (a)). A slip from before the print queue (no ride, no booking reference) is left as it is. */
function refresh(ctx: Read, order: SlipOrder, strip: SlipStrip): Patch[] {
  if (!strip.ridesOn && !(strip.tracking?.number && strip.tracking.ref)) return [] // booked by this build: a slip from before has neither
  const mine = (o: SlipOrder) => personKey(o) === personKey(order)
  const listed = (strip.with ?? []).flatMap(item => [...ctx.open.values()].filter(o => num(o.name) === item.number && mine(o)))
  const carrying = strip.ridesOn ? listed.find(o => num(o.name) === strip.ridesOn!.order) : undefined
  const members = listed.filter(o => o !== carrying)
  const riders = carrying ? [] : [...ctx.open.values()].filter(o => o.id !== order.id && mine(o) && !members.includes(o) && ctx.strips.get(o.id)?.ridesOn?.order === num(order.name))
  const box = carrying ?? order, dropped = [...members, ...riders].filter(o => !goesIn(ctx, o, box)) // item E
  // `heldWith` is what goes from hold (G's hold list leaves those out): a rider's page drops from its carrier's what may no
  // longer travel, as the carrier's own page does below, so the 4:30 list shows it (review-c's fuzz, with the lead's (c)).
  const kept = carrying ? ctx.strips.get(carrying.id)?.heldWith ?? [] : [], stale = kept.filter(n => [...ctx.open.values()].some(o => num(o.name) === n && mine(o) && !mayTravel(o)))
  const fix: Patch[] = stale.length ? [[carrying!, { heldWith: kept.filter(n => !stale.includes(n)) }]] : []
  if (!dropped.length) return fix
  // On paper: it stays in `with` (its pieces are in the box) but leaves `heldWith` (it no longer goes), so G's hold list lists it.
  const going = members.filter(o => goesIn(ctx, o, box) && !takenOut(ctx, o))
  if (ctx.rows.get(order.id)?.firstPrinted) return [...fix, [order, { words: (carrying ? riderPaper(ctx, order, carrying, [], dropped) : carrierPaper(ctx, order, going, dropped)).words,
    heldWith: (strip.heldWith ?? []).filter(n => !dropped.some(o => num(o.name) === n)) }]]
  if (carrying) return [...fix, [order, { ...riderPaper(ctx, order, carrying, []) }]]
  const packed = dropped.filter(o => ctx.rows.get(o.id)?.firstPrinted)
  return [...dropped.filter(o => !packed.includes(o) && ctx.strips.get(o.id)?.ridesOn?.order === num(order.name)).map((o): Patch => [o, { ridesOn: null }]),
    [order, { ...carrierPaper(ctx, order, going, packed) }]]
}
/** The carrier of the parcel numbered by hand that `o` travels in by F's rule (`paperTravellers`), on the slips as this
 * request read them, or (`now`) as they stand. */
function handIn(ctx: Read, o: SlipOrder, now: boolean): number | undefined {
  const slips = readable(ctx).filter(c => personKey(c) === personKey(o)).flatMap(c => { const row = ctx.rows.get(c.id); return row ? [{ order_id: c.id, order_number: num(c.name), mark: row.mark, strip: fresh(ctx, c.id, (now && ctx.strips.get(c.id)) || row.strip) }] : [] })
  const carrier = slips.find(c => c.order_id !== o.id && paperTravellers(c, slips, travelsIn(ctx)).some(t => t.order_id === o.id))?.order_number, own = read(ctx, o)
  if (carrier || now || !own || own.ridesOn || own.tracking?.number || !handCourier(own)) return carrier
  // Its carrier no longer open (left, or cancelled): the parcel its latest page stated (HM).
  if (own.parcelOf != null) return own.parcelOf === num(o.name) ? undefined : own.parcelOf
  // SHAPE (a slip printed before the key): Loupe reads no closed order's slip, so the oldest older order its own
  // slip names as going that is no longer open stands for it (item G's conditional sentence). One it recorded as HOLD never
  // does (HF, lead): a slip naming only held or newer orders carried its own parcel. ponytail: a guess from its own `with`;
  // read the closed order's row if a wrong "if its pieces are still in …" line is ever seen.
  return (own.with ?? []).filter(item => item.status !== 'HOLD').map(item => item.number).filter(n => n < num(o.name) && ![...ctx.open.values()].some(c => num(c.name) === n)).sort((a, b) => a - b)[0]
}
/** R5.4 (the lead, 8 Dec): a courier change is an act on a parcel, never on one order inside it. A courier page of an order
 * that travels in another order's parcel at this moment (it rides on it, or F's rule puts it in a parcel by hand) is
 * dropped with this reason (`workPage`): nothing is booked, printed or changed; the change is made on the carrier. */
export function courierRefused(ctx: Read, o: SlipOrder): string | null {
  const k = ctx.strips.get(o.id)?.ridesOn?.order ?? handIn(ctx, o, true)
  return k ? `${o.name} travels in Qimati${k}'s parcel. Change the courier on Qimati${k}: the whole parcel changes courier.` : null
}
/** What a page that prints writes besides its decision (`work`): a first page with no number Loupe booked keeps the
 * packing-list lines and gets the words of its parcel; a courier change to a courier Loupe does not book makes a parcel
 * numbered by hand (S3); any other page drops what may no longer travel (S5). The order's own patch comes last. */
export function afterPage(ctx: Read & Pick<Ctx, 'planned' | 'ahead'>, kind: string, first: boolean, ready: Ready): Patch[] {
  const { order, strip } = ready, planned = ctx.planned.get(order.id)?.strip
  const patches = ready.booked || strip.ridesOn || (!first && kind !== 'courier') ? refresh(ctx, order, strip) : kind === 'courier' ? courierChange(ctx, order, strip)
    : planned ? [[order, { with: planned.with, heldWith: planned.heldWith, words: null }] as Patch] : [] // its words and statement: `handPaper`
  // B3 (lead): the orders this page's paper takes out carry the mark; the order's own page that places it clears its own.
  const placed = (first || kind === 'courier') && !isHeld(ready.mark) && !!takenOut(ctx, order)
  return [...marks(ctx, order), ...patches, ...(placed ? [[order, { takenOut: null }] as Patch] : [])]
}

/** H3 (review-c, seeds 401 and 703): a first page with no number Loupe booked (`afterPage` wrote it no words) gets its words,
 * and the marks they set, once every page of the person in this request is worked (`person`). F's rule reads the person's
 * slips, and a later page may rewrite one: 7402's release, worked after 7401's, no longer names 7401 as held, so 7401
 * carries. One that a later page made ride keeps no words: that parcel's paper is the booked one's. */
export function handPaper(ctx: Read & Pick<Ctx, 'planned'>, { order, mark, booked, strip: was }: Ready): Patch[] {
  const strip = ctx.strips.get(order.id)
  if (booked || was.ridesOn || !ctx.planned.get(order.id) || was.flags.includes(NEED_ADDRESS) || !strip || strip.ridesOn) return []
  return [...stated(ctx, order, unbookedPaper(ctx, order, mark, strip)), ...marks(ctx, order)]
}
/** B3 (lead): the marks the papers of this order's page set (`carrierPaper`, `riderPaper`, `courierChange` keep them in
 * `ctx.marks` by order), as patches on the taken-out orders' own rows: the carrying order and its live number, none for a
 * parcel numbered by hand. Only this person's: three people are worked at once. */
function marks(ctx: Read, order: SlipOrder): Patch[] {
  const mine = (o: SlipOrder | undefined): o is SlipOrder => !!o && personKey(o) === personKey(order)
  return [...ctx.marks].flatMap(([id, k]): Patch[] => {
    const o = ctx.open.get(id), carrier = [...ctx.open.values()].find(c => mine(c) && num(c.name) === k)
    if (!mine(o)) return []
    ctx.marks.delete(id)
    return [[o, { takenOut: { order: k, number: (carrier && ctx.strips.get(carrier.id)?.tracking?.number) || null } }]]
  })
}
/** A page that does not print takes nothing out: the marks its decision set are forgotten (`work`). */
export function forget(ctx: Read, page: { order_id: string }): null {
  const p = ctx.open.get(page.order_id)
  if (p) for (const [id] of ctx.marks) { const o = ctx.open.get(id); if (o && personKey(o) === personKey(p)) ctx.marks.delete(id) }
  return null
}
/** What goes with a mark's write (lead): the request's record, as for a ride; and `held_at` first when it is not set, so the
 * watcher queues the order's release as soon as it may travel and that page clears the mark (scan-reviewer). */
export async function taken(ctx: Pick<Ctx, 'deps' | 'rows' | 'now' | 'out'>, o: SlipOrder, mark: unknown): Promise<void> {
  ctx.out.pages.push({ order: o.name, takenOut: mark ?? null })
  const row = ctx.rows.get(o.id), at = ctx.now.toISOString()
  if (!mark || row?.held_at) return
  await ctx.deps.store.setHeld(o.id, at)
  if (row) row.held_at = at
}

/** NA (lead): a page that decides nothing prints where its order is once every decision of the person in this request is
 * made (`person`): a rider of a live parcel as `riderPaper` reads it, a rider of a held or unpaid carrier waits in that
 * parcel, a carrier of a live number as `carrierPaper` (its riders that may travel go, the others are taken out), a slip
 * numbered by hand as F's rule reads it (item G, H3), an order taken out (B3) stays out until its own slip places it. */
export function restate(ctx: Read, order: SlipOrder): Patch[] {
  const strip = ctx.strips.get(order.id), out = strip?.takenOut, mine = (o: SlipOrder) => o.id !== order.id && personKey(o) === personKey(order)
  if (!strip || (!strip.ridesOn && !(strip.tracking?.number && strip.tracking.ref) && !handCourier(strip))) return []
  if (out) return [[order, { words: `Stays out of ${out.order}'s parcel: its next slip says where it goes.` }]]
  const mark = ctx.rows.get(order.id)?.mark ?? 'PACK'
  if (isHeld(mark) && !heldNow(order)) return [] // its hold was lifted and its released page has not printed: that page words it (the lead, 8 Dec: a crash on the empty hold reason)
  if (!strip.ridesOn && !strip.tracking?.number) return mark === 'BASELINE' ? [] : [...stated(ctx, order, unbookedPaper(ctx, order, mark, strip)), ...marks(ctx, order)]
  const carrying = strip.ridesOn && [...ctx.open.values()].find(o => mine(o) && num(o.name) === strip.ridesOn!.order)
  // The lead and flow-c (seeds 705, 778, 876): its carrier held or not fully paid since its slip printed. The slip that settles
  // it may be another order's (the carrier's release, a new order's booking), so "a new slip"; the number is called cancelled
  // only once it is (the watcher cancels it at its next pass, R4.1 with R1.3).
  if (strip.ridesOn && carrying && heldNow(carrying)) {
    const k = num(carrying.name), gone = ctx.strips.get(carrying.id)?.tracking?.cancelled?.includes(strip.ridesOn.number)
    return [[order, { words: `Waits in ${k}'s parcel: ${k} is ${holdReason(carrying) ? 'on hold' : 'not fully paid'}${gone ? ' and its number is cancelled' : ''}. Do not send it; a new slip will say where it goes.`, waits: true }]] // F1: no number in its header
  }
  if (strip.ridesOn) return carrying && ctx.strips.get(carrying.id)?.tracking?.number === strip.ridesOn.number ? [[order, { words: riderPaper(ctx, order, carrying, []).words }], ...marks(ctx, order)] : []
  const riders = [...ctx.open.values()].filter(o => mine(o) && ctx.strips.get(o.id)?.ridesOn?.order === num(order.name)), going = riders.filter(o => goesIn(ctx, o, order) && !takenOut(ctx, o))
  return [[order, { words: carrierPaper(ctx, order, going, riders.filter(o => why(o) && !going.includes(o))).words }], ...marks(ctx, order)]
}

/** Point 18 for a parcel by hand (lead, 8 Dec: review-c's seed 154). The watcher queues a club page once, for the order F
 * names as the box's new carrier; when that order is held again before the page prints, the page passes to the oldest
 * order stated in the same box that may travel, but only while the box's stated carrier may not (cancelled and unsent,
 * held, or owing a balance). A carrier that left or still carries keeps its box. */
export async function passHandClub(ctx: Ctx, page: SlipPage, strip: SlipStrip): Promise<void> {
  const k = strip.parcelOf, self = ctx.open.get(page.order_id)
  // only the heir's own hold or balance passes the page on: one that may travel prints its own first page (point 16), and
  // one gone is the watcher's (a cancel) or has left with its box (fulfilled)
  if (!handCourier(strip) || k == null || k === page.order_number || !self || !heldNow(self)) return
  const rows = [...ctx.rows.values()], carrier = rows.find(row => row.order_number === k), on = carrier && ctx.open.get(carrier.order_id)
  if (!carrier || !(ctx.gone.has(carrier.order_id) || (on && (heldNow(on) || !paid(on))))) return
  // F's membership (`paperTravellers`' `named`): stated in the box, no number of its own, the box's courier family
  const inBox = (s: SlipStrip) => s.parcelOf === k && !assignedNumber(s) && family(handCourier(s)) === family(handCourier(strip))
  const next = rows.filter(row => row.order_id !== page.order_id && row.order_number !== k && inBox(ctx.strips.get(row.order_id) ?? row.strip))
    .map(row => ctx.open.get(row.order_id)).filter((o): o is SlipOrder => !!o && !heldNow(o) && paid(o)).sort((a, b) => num(a.name) - num(b.name))[0]
  if (!next) return // every order of the box waits for its release (R4.5)
  const queued = await ctx.deps.store.queuePage({ orderId: next.id, orderNumber: num(next.name), kind: 'club', by: ctx.by })
  ctx.out.pages.push({ page: page.id, order: page.order_number, club: 'passed on', to: next.name, queued })
}

/** R1.11 (owner, 8 Dec): the orders one parcel of this customer may hold: the order and the same person's other open orders
 * that are not held. A held one stays out, so it counts only where it would go all the same (R3.4, R7.8): in the booked
 * parcel it travels in, read as this request found it so every page of the person weighs alike, and, when `order` is held
 * itself, beside the other held orders a new booking would take with it. Never one the desk said has left (R3.6). */
export function customerParcel(ctx: Pick<Ctx, 'open' | 'rows' | 'strips' | 'marks' | 'answers' | 'deps' | 'now' | 'out' | 'proofs'>, order: SlipOrder): SlipOrder[] {
  const key = personKey(order), mine = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === key), rides = (o: SlipOrder) => ctx.rows.get(o.id)?.strip.ridesOn?.order
  const left = (n: number | undefined) => n !== undefined && ctx.answers.get(key)?.[n] === 'left'
  const goes = (o: SlipOrder) => { const k = [order, ...mine].find(c => num(c.name) === rides(o)); return heldNow(order) ? mayTravel(o) : !!k && goesIn(ctx, o, k) }
  return [order, ...mine.filter(o => !left(num(o.name)) && !left(rides(o)) && !frozen(ctx, o) && (!heldNow(o) || goes(o)))]
}
/** D215 (re-check 3, item 5): an order whose row still has
 * `held_at` and a live number is a parcel the late-hold guard keeps, its release not settled (only the guard leaves both): for
 * the club rules it counts as held, so nothing rides on its number, no club rule cancels it, and it weighs in no other parcel.
 * Never a number this request booked (re-check 6): a release that books keeps `held_at` until it prints. */
export const keptBack = (ctx: Pick<Ctx, 'deps' | 'rows' | 'strips' | 'out'>, o: SlipOrder): boolean => {
  const number = (ctx.strips.get(o.id) ?? ctx.rows.get(o.id)?.strip)?.tracking?.number
  return !!ctx.deps.pickedUp && !!ctx.rows.get(o.id)?.held_at && !!number && !Object.values(ctx.out.booked).includes(number)
}
/** D215: a frozen parcel in any mode: no new order joins it and no club rule moves or cancels anything in it, the orders
 * riding on its number included (`club` in book.ts, `customerParcel`). A kept-back order's at any hour (partner review 3, failure 2);
 * a kept number's, which the courier has, at any hour (round 4, 4d); and inside the departure window from 4:30 pm any parcel whose
 * number printed before now, or with no print time (round 4, 4a and 4b): it may be in the van. Inside the window before 4:30 pm
 * (the owner, 16 Dec: staff club a new order while the first parcel is still on the table), as after a night it was exposed to,
 * this request's courier read decides (`readsAtPrint`): open only when every number of it reads unproven. A number this request
 * booked is not on paper yet. */
export function frozen(ctx: Pick<Ctx, 'deps' | 'rows' | 'strips' | 'open' | 'now' | 'out' | 'proofs'>, o: SlipOrder): boolean {
  const p = ctx.deps.pickedUp ? parcelOf(ctx, o) : null
  if (!p || Object.values(ctx.out.booked).includes(p.number)) return false // a number this request booked is not on paper yet
  if ((p.carrier && keptBack(ctx, p.carrier)) || p.numbers.some(n => p.row?.kept?.includes(n))) return true
  const lates = p.numbers.map(n => lateCancel(p.courier, p.row?.booked?.[n], ctx.now))
  if (lates.some(late => late instanceof Date && !readsAtPrint(late, ctx.now))) return true // the window from 4:30 pm: shut, as built
  // Read at print (re-check 5 for 'ask'): every box of it unproven opens it (round 5, item a: one box with the courier, or not read, keeps it shut).
  return p.numbers.some(n => ctx.proofs.get(n) !== 'unproven')
}
/** A late answer this request's own courier read settles for the club rules: a parcel exposed to last night's window ('ask'), or
 * inside the window before the 4:30 pm cutoff (the owner, 16 Dec). */
export const readsAtPrint = (late: Date | 'ask' | null, now: Date): boolean => !(late instanceof Date) || istMinutes(now) < CUTOFF_IST
/** The parcel an order is in for the club rules: its own live number or the number it rides on, every live number of that parcel
 * (its boxes too, round 5, item a), their courier, its carrying order if open here, and the carrier's stored row (its booking times
 * and kept numbers). */
export function parcelOf(ctx: Pick<Ctx, 'rows' | 'strips' | 'open'>, o: SlipOrder): { number: string; numbers: string[]; courier: CourierId; of: number; carrier?: SlipOrder; row?: StoredRow } | null {
  const strip = ctx.strips.get(o.id) ?? ctx.rows.get(o.id)?.strip, on = strip?.ridesOn, number = on?.number ?? strip?.tracking?.number, of = on?.order ?? num(o.name)
  if (!number) return null
  const carrier = on ? [...ctx.open.values()].find(c => num(c.name) === of) : o, row = [...ctx.rows.values()].find(r => r.order_number === of)
  const own = carrier ? ctx.strips.get(carrier.id) ?? row?.strip : row?.strip, live = own ? liveNumbers(own).map(n => n.number) : []
  return { number, numbers: live.includes(number) ? live : [number], courier: on?.courier ?? strip?.tracking?.courier ?? 'DTDC', of, carrier, row }
}
/** S3 for a first page numbered by hand (R1.11): it rides on no number. The orders riding on a number it carried stop riding and
 * take its courier, as do those of the dead number a `club` page takes over (R3.12): F's rule then reads the box from its
 * paper. It stops riding itself, unless its carrier is here with its number cancelled: that order's own page boxes it. */
export function stopRiding(ctx: Read, kind: string, order: SlipOrder, strip: SlipStrip): Patch[] {
  const own = ctx.strips.get(order.id), mine = [...ctx.open.values()].filter(o => personKey(o) === personKey(order)), k = mine.find(o => num(o.name) === own?.ridesOn?.order)
  const dead = [...(own?.tracking?.cancelled ?? []), ...(kind === 'club' && own?.ridesOn ? [own.ridesOn.number] : [])], boxes = !!k && !heldNow(k) && !tracking(ctx, k)?.number
  return mine.flatMap((o): Patch[] => {
    const on = ctx.strips.get(o.id)?.ridesOn
    if (o.id === order.id) return on && !boxes ? [[o, { ridesOn: null }]] : []
    return on && dead.includes(on.number) ? [[o, { ridesOn: null, carrier: strip.carrier ?? null, dTracking: strip.dTracking ?? null }]] : []
  })
}
export function clubMember(ctx: Ctx, order: SlipOrder): ClubMember {
  const strip = ctx.strips.get(order.id), number = strip?.tracking?.number
  return {
    number: num(order.name), person: personKey(order), held: heldNow(order) || keptBack(ctx, order), printedAt: ctx.rows.get(order.id)?.firstPrinted ?? null,
    printingNow: ctx.printing.has(order.id), live: number ? { courier: strip?.tracking?.courier ?? 'DTDC', number } : null, ridesOn: strip?.ridesOn?.order ?? null, roll: !!strip?.roll,
  }
}
/** A dropped `club` page passes to the next oldest rider of the same cancelled number that is not held (point 18). */
export async function passClub(ctx: Ctx, page: SlipPage): Promise<void> {
  const strip = ctx.strips.get(page.order_id) ?? ctx.rows.get(page.order_id)?.strip, was = strip?.ridesOn
  if (!was) return strip ? passHandClub(ctx, page, strip) : undefined
  const riders = (await ctx.deps.store.ridersOf(was.number, was.order)).filter(row => row.order_id !== page.order_id && row.strip.ridesOn?.number === was.number)
  const next = riders.map(row => ctx.open.get(row.order_id)).filter((o): o is SlipOrder => !!o && !heldNow(o)).sort((a, b) => num(a.name) - num(b.name))[0]
  if (!next) return // every rider waits for its release (R4.5)
  const queued = await ctx.deps.store.queuePage({ orderId: next.id, orderNumber: num(next.name), kind: 'club', by: ctx.by })
  ctx.out.pages.push({ page: page.id, order: page.order_number, club: 'passed on', to: next.name, queued })
}
/** The same person's open orders stated in the parcel numbered by hand that `order` carries. */
export const handTravellers = (ctx: Pick<Ctx, 'open' | 'strips'>, order: SlipOrder): SlipOrder[] => [...ctx.open.values()].filter(o => {
  const strip = ctx.strips.get(o.id)
  return o.id !== order.id && personKey(o) === personKey(order) && strip?.parcelOf === num(order.name) && !strip.ridesOn && !strip.tracking?.number && !!handCourier(strip)
})
