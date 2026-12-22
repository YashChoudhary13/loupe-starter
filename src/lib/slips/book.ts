import { guardStops } from '@/lib/flow/owner-stop'
import { createHash } from 'node:crypto'
import { preference } from './preference'
import type { Picked } from '@/lib/couriers/proof'
import { CourierError, type Courier, type CourierId, type ParcelSpec } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { ask, checkPending, ownWaits, separateFrozen, cancelOwn, drop, FIRST, gone, keptLive, labelled, morningReads, noLabel, patch, red, rideWaits, toD, waitsForLabel, why } from './book-page'
export { drop, FIRST, patch, red, RED_RETRY_MS, stopped, Waits, why } from './book-page'
import { boxReference, lineChanges, nextReference, resendReference, slipLines, type StoredLine } from '@/lib/flow/numbers'
import type { SlipPage } from '@/lib/flow/pages'
import type { CancelReason, PageKind } from '@/lib/flow/types'
import { gujarat, indiaPostTag, international, northEast, ownDataProblem, pinOf, type CarrierCheck } from './carrier'
import { personKey, travellers } from './club'
import { addressKey, dParcel } from './dtdc'
import { readLabel } from './label'
import { afterPage, carrierPaper, courierRefused, clubMember, customerParcel, forget, frozen, goesIn, handTravellers, parcelOf, riderPaper, stopRiding, taken } from './paper'
import { contactPhones, heldNow, holdReason, isHeld, notePhones, num, paid, units } from './plan'
import type { PrintDeps, StoredRow } from './print'
import { NEED_ADDRESS, type Mark, type SlipCarrier, type SlipOrder, type SlipRow, type SlipStrip } from './types'

/**
 * One page of the print queue (D192), worked by `printSlips` from the fresh read: dropped when its order is gone, its mark
 * planned again, its courier chosen (§2.2), C's club decision carried out (design 2.4), and the courier booked as R2
 * wants it. Returns the page ready for paper, or settles it red, as a question, or dropped. Everything here runs under the
 * page's claim, and a person's pages under that person's claim (point 7).
 */
export interface CourierHealth { down: boolean; code: string | null; failures: number; since: string | null }
export const HEALTHY: CourierHealth = { down: false, code: null, failures: 0, since: null }

export const RETRY_AFTER_MS = 10_000 // R2.2
const DOWN_AFTER = 3 // R2.3
/** A page that replaces the parcel's number: a live one is cancelled first (point 29). */
const REPLACES: Partial<Record<PageKind, CancelReason>> = { released: 'hold', address: 'address', courier: 'courier', club: 'rebook' }
const onDelhiveryList = (order: SlipOrder, phones: ReadonlySet<string> | undefined): boolean => !!phones?.size && [...contactPhones(order), ...notePhones(order)].some(phone => phones.has(phone))
const ANSWERED = new Set(['REFUSED', 'OUR_DATA'])
const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8)

/** The courier a parcel goes by (§2.2), first match wins. An order with no address prints Need Address and no courier
 * whatever else it is (R1.4, owner). null = nobody could say: the page waits red and is tried again (R1.9). */
type Choice = { carrier: SlipCarrier; dTracking: boolean } | { carrier: undefined } | { carrier: null; reason: string }
const bookable = (choice: Choice): choice is { carrier: CourierId; dTracking: false } => (choice.carrier === 'DTDC' && !(choice as { dTracking: boolean }).dTracking) || choice.carrier === 'Delhivery'

/** `quiet` (R4.5, owner 8 Dec): a released hold that rides on a number already booked prints no page when the carrying slip already names
 * it as coming from hold, unless its words ask the desk to take out, put back or move pieces (then the page is the only paper that says so). Everything else a
 * printed release does still happens: it rides, its hold mark is cleared, it is marked In progress. */
/** A riding slip's words that ask nothing of the desk: no piece to take out, put back or move from another parcel. */
const PLAIN_RIDE = /^Goes in \d+'s parcel, under \d+'s number\.( Also in it: [\d, ]+\.)?$/
export interface Ready { page: SlipPage; order: SlipOrder; mark: Mark; strip: SlipStrip; booked: string | null; quiet?: true }
export interface Ctx {
  /** `deadline` (D215, re-check 3): the request's own work time (wall clock, `WORK_MS`), which a courier read must not pass. */
  deps: PrintDeps; by: string; token: string; now: Date; deadline: number
  separate?: Map<string, SlipOrder>; open: Map<string, SlipOrder>; byId: Map<string, SlipOrder>; planned: Map<string, SlipRow>
  rows: Map<string, StoredRow>; strips: Map<string, SlipStrip>; printing: Set<string>; ahead: Set<string>; marks: Map<string, number>; gone: Map<string, SlipOrder>; deciding: Set<string>
  /** R3.6 answers known for each person (personKey), from all their pages in this request (point 29). */
  answers: Map<string, Readonly<Record<number, 'here' | 'left'>>>
  /** D215 re-check 5: this request's courier reads, by number (`morningReads`, `rideWaits`): each number is read once. */
  proofs: Map<string, Picked['state']>
  /** R2.3: a courier down at the start is asked by one page, the probe; the others wait for its answer. */
  health: Map<CourierId, CourierHealth>; changed: Set<CourierId>; probe: Map<CourierId, Promise<boolean>>; alerted: Set<string>
  pins: Map<string, Promise<CarrierCheck>>; choices: Map<string, Promise<Choice>>
  out: { booked: Record<string, string>; red: { name: string; reason: string }[]; questions: string[]; dropped: { name: string; reason: string }[]; pages: Record<string, unknown>[] }
}
type Kind = 'parcel' | 'box' | 'resend'
const kindOf = (page: SlipPage): Kind => (page.kind === 'box' ? 'box' : page.kind === 'resend' ? 'resend' : 'parcel')

/** One page, from the fresh read: ready for paper, or null once settled red, as a question, or dropped. What it writes on
 * paper besides C's decision (a parcel numbered by hand, a courier change, what may no longer travel) is `afterPage`'s. */
export async function work(page: SlipPage, ctx: Ctx): Promise<Ready | null> {
  const decided = await workPage(page, ctx), ready = decided && await labelled(ctx, decided), row = ready && ctx.rows.get(ready.order.id)
  if (!ready) return forget(ctx, page) // B3: a page that does not print takes nothing out
  if (ctx.separate?.has(ready.order.id)) return ready
  if (row) row.mark = ready.mark // review-c B1: the person's later pages in this request read the mark this one prints with
  if (ready.quiet) forget(ctx, page) // B3: no paper, so it takes nothing out
  for (const [o, fields] of afterPage(ctx, page.kind, FIRST.includes(page.kind), ready)) { if ('takenOut' in fields) await taken(ctx, o, fields.takenOut); await patch(ctx, o, fields) }
  return { ...ready, strip: ctx.strips.get(ready.order.id) ?? ready.strip }
}
async function workPage(page: SlipPage, ctx: Ctx): Promise<Ready | null> {
  const separate = ctx.separate?.get(page.order_id)
  const order = page.kind === 'resend' ? ctx.byId.get(page.order_id) : ctx.open.get(page.order_id) ?? separate
  const row = ctx.rows.get(page.order_id)
  if (!order || !row || (page.kind === 'resend' && order.cancelledAt)) return drop(ctx, page, gone(ctx, page))
  if (separate) return { page, order, mark: heldNow(order) ? 'HOLD' : 'PACK', strip: row.strip, booked: null }
  // R1.3: not fully paid counts as held: never booked, no slip. The watcher (E) marks it held and queues "Hold -> In
  // progress" once it is paid. Any page but a first slip drops when its order is held again (point 15); a club page
  // passes to the next rider, its order marked held (point 18).
  if (page.kind !== 'resend' && !paid(order)) return drop(ctx, page, `payment ${order.financialStatus.replace(/_/g, ' ').toLowerCase()}`)
  if (page.kind !== 'slip' && page.kind !== 'resend' && heldNow(order)) {
    if (page.kind === 'club' && !row.held_at) await ctx.deps.store.setHeld(order.id, ctx.now.toISOString())
    return drop(ctx, page, `held: ${holdReason(order)}`)
  }
  if (page.kind === 'released' && !row.held_at) return drop(ctx, page, 'the release already printed') // point 28
  const onlyLabel = waitsForLabel(ctx, page, order, row)
  if (onlyLabel) return onlyLabel
  await checkPending(ctx, order)
  const waits = await rideWaits(ctx, page, order); if (waits !== undefined) return waits // D215 round 4, 4(c)
  if (FIRST.includes(page.kind) || page.kind === 'courier') await morningReads(ctx, order) // D215 re-check 5, before any club rule
  if (page.kind === 'released' && ctx.deps.pickedUp) { const kept = await keptLive(ctx, page, order, row); if (kept !== undefined) return kept } // D215, defect 1c
  const blocked = await ownWaits(ctx, page, order)
  if (blocked !== undefined) return blocked
  if (FIRST.includes(page.kind) && !row.strip.tracking?.number) await separateFrozen(ctx, order)
  if (page.kind === 'courier' && courierRefused(ctx, order)) return drop(ctx, page, courierRefused(ctx, order)!) // R5.4 (lead): the carrier's to change
  const planned = ctx.planned.get(order.id)
  const mark: Mark = planned?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark)
  let strip = ctx.strips.get(order.id) ?? row.strip
  const facts = FIRST.includes(page.kind) && !(page.kind === 'slip' && strip.tracking?.number)
  if (planned) strip = await patch(ctx, order, { flags: planned.strip.flags, how: planned.strip.how, ...(facts ? { detail: planned.strip.detail, heldWith: planned.strip.heldWith, with: planned.strip.with, words: null } : {}) })
  const ready = (booked: string | null = null): Ready => ({ page, order, mark, strip: ctx.strips.get(order.id) ?? strip, booked })
  if (page.kind === 'added') {
    // Point 17: what was added and removed since the last print, read now; nothing either way, nothing prints. The
    // number stays (R5.3). A row from before this build has no stored lines: the page's own detail stands.
    const before = row.lines as StoredLine[] | null
    if (before) {
      const changes = lineChanges(before, slipLines(order))
      if (!changes.added.length && !changes.removed.length) return drop(ctx, page, 'nothing added or removed since the slip printed')
      page.detail = { ...page.detail, added: changes.added, removed: changes.removed }
    }
    return ready()
  }

  const forced = page.kind === 'box' ? (strip.tracking?.courier ?? (strip.carrier === 'Delhivery' ? 'Delhivery' : 'DTDC')) : page.detail.courier
  // R5.5, R5.6: a further box and a re-send are the order's own parcel: the customer's other open orders never turn them D (R1.11).
  const own = kindOf(page) !== 'parcel', choice = await choose(order, planned?.strip.flags ?? strip.flags, forced, ctx, own ? [order] : undefined)
  if (choice.carrier === undefined) return page.kind === 'slip' ? ready() : drop(ctx, page, 'the order still has no address')
  // R1.2: a held order's first slip prints HOLD and is never booked. It names its courier when one is known (D162; the
  // hold list lists it beside the order, R4.7); a courier check with no answer does not hold up a HOLD slip.
  if (page.kind === 'slip' && isHeld(mark)) {
    if (choice.carrier) await patch(ctx, order, { carrier: choice.carrier, dTracking: choice.dTracking || null })
    // review-b B4b: a HOLD slip never carries a number. One booked before a stop is cancelled; a reference sent without an
    // answer is kept on the row, so no later booking of the order reuses it, and the Waiting list asks a person to look it
    // up first (review-b round 4): Retry then prints the HOLD slip.
    const t = ctx.strips.get(order.id)?.tracking
    const unanswered = page.booking_ref && !page.booked_number && !(t?.ref === page.booking_ref && t.number) ? page.booking_ref : null
    if (t?.number) await cancelOwn(ctx, order, 'hold')
    if (page.booking_ref) await rememberRef(ctx, order, page.booking_ref)
    if (unanswered) {
      const who = choice.carrier === 'DTDC' || choice.carrier === 'Delhivery' ? choice.carrier : 'The courier'
      return red(ctx, page, 'answer_lost', `${who} may hold a booking with reference ${unanswered} from before ${order.name} was held. Look ${unanswered} up on the courier's site and cancel it if it is there, then press Retry: the HOLD slip prints.`, 'ANSWER_LOST', false)
    }
    return ready()
  }
  if (choice.carrier === null) return red(ctx, page, 'check', choice.reason, 'NO_COURIER')
  // The lead, 8 Dec (the bag fuzz, seed 806): a parcel numbered by hand that holds other orders cannot move to a courier Loupe
  // books: its travellers would stay by hand on a slip whose list the scan reads as partners (R7.7).
  const inBox = page.kind === 'courier' && !page.detail.follows && bookable(choice) ? handTravellers(ctx, order) : [], kept = FIRST.includes(page.kind) && bookable(choice) && handTravellers(ctx, order).length > 0 // review-core: so does its first page, by hand
  if (inBox.length) return drop(ctx, page, `${order.name} carries ${inBox.map(o => o.name).join(', ')} in a parcel numbered by hand. Loupe cannot move that whole parcel to ${choice.carrier}: send it as it is, or ask the owner.`)
  if (!kept) strip = await patch(ctx, order, { carrier: choice.carrier, dTracking: choice.dTracking || null })
  // R1.11 (owner, 8 Dec): a parcel of many bags goes D whole. Its own X number is cancelled; the customer's X parcel elsewhere
  // changes courier first (its courier page, the number cancelled then), and this page waits for it: one parcel, one decision.
  if (!own && choice.carrier === 'DTDC' && choice.dTracking && await toD(ctx, page, order)) return null
  const replace = REPLACES[page.kind], courier = bookable(choice) && !kept ? ctx.deps.couriers[choice.carrier] : undefined
  // R2.4: the owner sent it with a roll sticker (the strip keeps it, the hand list numbers it). A courier Loupe does not
  // book, has no adapter for, or may not book yet (points 19 and 31) prints naming the courier, with no number. A number
  // the page replaces is cancelled first all the same.
  if (page.detail.roll) strip = await patch(ctx, order, { roll: true })
  // D225: a first slip that waited for its label has a number already; the sticker takes its place, so the parcel never has two.
  const undo = replace ?? (page.detail.roll && page.kind === 'slip' ? 'rebook' : undefined)
  if (page.detail.roll || !courier) {
    if (page.booking_ref) await rememberRef(ctx, order, page.booking_ref) // a booking that may exist under it is never reused
    if (undo) await cancelOwn(ctx, order, undo)
    if (FIRST.includes(page.kind)) for (const [o, fields] of stopRiding(ctx, page.kind, order, strip)) await patch(ctx, o, fields)
    return ready()
  }
  // A reference sent before (the request died, or the answer was lost) is settled first, the booking switch off or on
  // (review-b N6): never booked blindly twice, never forgotten.
  let again = false
  if (page.booking_ref) {
    const settled = await recover(ctx, page, order, courier)
    if (settled === 'retry') again = true
    else if (settled !== 'redo') return settled
  }
  if (!ctx.deps.canBook(courier.id)) {
    // Point 31: a courier that may not book yet prints named and unbooked; an unanswered booking under its reference waits.
    if (again) return red(ctx, page, 'answer_lost', `${courier.id} booking is switched off, and ${page.booking_ref} may hold a booking ${courier.id} has not shown yet; Loupe asks again in 5 minutes.`, 'BOOKING_OFF')
    if (replace) await cancelOwn(ctx, order, replace)
    return ready()
  }
  if (page.kind === 'box') return strip.tracking?.number ? book(ctx, page, order, courier, 'box', units(order), [], again) : drop(ctx, page, 'the parcel has no live number to add a box to')
  if (page.kind === 'resend') return book(ctx, page, order, courier, 'resend', units(order), [], again)
  const live = ctx.strips.get(order.id)?.tracking?.number // read now: `recover` may have cancelled it
  if (page.kind === 'slip' && live) return ready(live)
  // Point 29: the order being decided has no live number of its own; it is cancelled before its page is decided.
  if (replace) await cancelOwn(ctx, order, replace)
  if (page.kind === 'courier') {
    const riders = ridersOn(ctx, order)
    return book(ctx, page, order, courier, 'parcel', units(order) + riders.reduce((sum, o) => sum + units(o), 0), riders, again, [order, ...riders])
  }
  const decided = await decide(ctx, page, order, courier.id)
  if (decided.kind === 'settled') return decided.ready
  return book(ctx, page, order, courier, 'parcel', decided.pieces, decided.travellers, again, decided.packed)
}

/** C's `decideParcel`, carried out (design 2.4): ask, wait, ride (no booking; the cancelled numbers go to the cancel queue
 * and every traveller rides too), or book with the pieces of everyone in the parcel (point 3). */
async function club(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: CourierId) {
  const key = personKey(order), self = clubMember(ctx, order)
  // Point 13: the same person's open orders with a slip row or printing now, on this courier or with none yet; a held
  // one only when its own courier, worked out as for a slip, is this one.
  const same = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === key && (ctx.rows.has(o.id) || ctx.printing.has(o.id)))
  const orders: SlipOrder[] = []
  for (const o of same) if (!frozen(ctx, o) && await sameCourier(ctx, o, courier)) orders.push(o) // D215: a kept-back parcel is frozen
  const group = orders.map(o => clubMember(ctx, o)), answers = ctx.answers.get(key) ?? page.detail.answers ?? {}
  const decision = ctx.deps.decide(self, group, ctx.now, answers)
  const byNumber = (n: number) => orders.find(o => num(o.name) === n)
  // Only an order that goes travels (`goesIn`: one in this box held since its slip printed never does, item E). One that does
  // not, but whose pieces printed paper already put in this order's box, is never hidden (B2): it keeps riding, adds no pieces.
  const all = () => travellers(self, group, answers, decision).map(byNumber).filter((o): o is SlipOrder => !!o)
  return { orders, answers, decision, byNumber, named: () => all().filter(o => goesIn(ctx, o, order) && !ctx.strips.get(o.id)?.takenOut), boxed: () => all().filter(o => !goesIn(ctx, o, order) && ctx.strips.get(o.id)?.ridesOn?.order === self.number), shut: same.filter(o => frozen(ctx, o)) }
}
/** D215 (the lead's ruling after re-check 5): an order booked alone only because the customer's other parcel on its courier is
 * frozen is its own parcel: PACK, never a CLUB mark with no partner (the desk would look for a parcel to club it with); the line
 * under the mark (`words`) says why when it is free. */
async function alone(ctx: Ctx, order: SlipOrder, courier: CourierId, shut: readonly SlipOrder[]): Promise<void> {
  const strip = ctx.strips.get(order.id)
  if (strip?.with.length) return
  const of: number[] = []
  for (const o of shut) if (await sameCourier(ctx, o, courier)) of.push(parcelOf(ctx, o)!.of)
  const carriers = [...new Set(of)].sort((a, b) => a - b), names = carriers.map(n => `Qimati${n}`), planned = ctx.planned.get(order.id)
  if (!names.length) return
  if (planned) ctx.planned.set(order.id, { ...planned, mark: 'PACK' })
  // `apart`: QC's club pill follows the printed slip (the lead's ruling), so the order shows no club pill while it is apart.
  await patch(ctx, order, { apart: carriers, ...(strip?.words ? {} : { words: `Same customer as ${names.join(' and ')}. Pack this one separately; do not put it in ${names.map(n => `${n}'s`).join(' or ')} parcel.` }) })
}
/** Rebuild the same riders and packed orders when adopting a lost answer. */
async function carried(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: CourierId) {
  if (page.kind === 'courier') {
    const riders = ridersOn(ctx, order)
    return { riders, packed: [order, ...riders] }
  }
  const plan = await club(ctx, page, order, courier), named = plan.decision.kind === 'book' ? plan.named() : [], boxed = plan.decision.kind === 'book' ? plan.boxed() : []
  const packed = await carry(ctx, order, plan.orders, named, boxed)
  return { riders: [...named, ...boxed], packed }
}
const ridersOn = (ctx: Ctx, order: SlipOrder): SlipOrder[] => [...ctx.open.values()].filter(o => ctx.strips.get(o.id)?.ridesOn?.order === num(order.name) && personKey(o) === personKey(order) && goesIn(ctx, o, order))
/** Point 3: the parcel this order carries: its travellers but a held one newer than it (R7.9), and the newer not-held orders
 * printing now, which ride on it once it is booked (R3.5). Writes its paper; returns the orders whose pieces are booked
 * (D216: the courier reads the parcel's contents from them). */
async function carry(ctx: Ctx, order: SlipOrder, orders: readonly SlipOrder[], named: readonly SlipOrder[], boxed: readonly SlipOrder[] = []): Promise<SlipOrder[]> {
  const n = num(order.name), going = named.filter(o => !(heldNow(o) && num(o.name) > n))
  const members = [...going, ...orders.filter(o => num(o.name) > n && ctx.printing.has(o.id) && !heldNow(o) && !named.includes(o) && !ctx.strips.get(o.id)?.tracking?.number)]
  await patch(ctx, order, { ...carrierPaper(ctx, order, members, boxed) })
  return [order, ...members]
}

async function decide(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: CourierId): Promise<{ kind: 'settled'; ready: Ready | null } | { kind: 'book'; pieces: number; packed: SlipOrder[]; travellers: SlipOrder[] }> {
  const { orders, answers, decision, byNumber, named: travellersNamed, boxed: boxedNow, shut } = await club(ctx, page, order, courier)
  if (decision.kind === 'ask') return { kind: 'settled', ready: await ask(ctx, page, decision.older, answers) }
  if (decision.kind === 'wait') return { kind: 'settled', ready: await red(ctx, page, 'wait', `Travels with Qimati${decision.on}, whose booking has not gone through; it is decided again when Qimati${decision.on} books.`, `WAIT:${decision.on}`) }
  const named = travellersNamed(), boxed = boxedNow()
  if (decision.kind === 'ride') {
    const carrying = byNumber(decision.on), live = carrying ? ctx.strips.get(carrying.id)?.tracking : undefined
    if (!carrying || !live?.number) return { kind: 'settled', ready: await red(ctx, page, 'wait', `Should travel with Qimati${decision.on}, which has no live number now.`, `WAIT:${decision.on}`) }
    const on = { order: decision.on, number: live.number, courier: live.courier ?? 'DTDC' }
    // Point 29: a cancelled order's number goes to the cancel queue in the step that points it at the kept number.
    for (const other of [...named, ...boxed]) {
      if (decision.cancel.includes(num(other.name)) && ctx.strips.get(other.id)?.tracking?.number) await cancelOwn(ctx, other, 'club')
      await patch(ctx, other, { ridesOn: on })
    }
    // R4.5 (owner, 8 Dec): no page only where paper already says it: the carrying slip, printed while this older order was held,
    // names it as coming from hold (review: a slip that said "Stays out" never does), and no paper took it out of a parcel.
    const kept = ctx.strips.get(carrying.id), n = num(order.name)
    const named0 = n < decision.on && (!!kept?.heldWith?.includes(n) || !!kept?.with?.some(item => item.number === n && item.status === 'HOLD')) && !ctx.strips.get(order.id)?.takenOut
    await patch(ctx, order, { ...riderPaper(ctx, order, carrying, named, boxed), ridesOn: on, roll: null, ...(ctx.strips.get(order.id)?.apart ? { apart: null } : {}) })
    // R3.9 is off (point 30, REBOOK_DELHIVERY false): `rebook` never comes; a club page would re-book the kept number.
    if (decision.rebook) await ctx.deps.store.queuePage({ orderId: carrying.id, orderNumber: decision.on, kind: 'club', by: ctx.by })
    const quiet = page.kind === 'released' && named0 && PLAIN_RIDE.test(ctx.strips.get(order.id)!.words ?? '')
    // D212 (lead): a quiet release is marked In progress at once, so with the paper watch on it rides only on a slip already
    // on paper; else it waits, as a page waiting for its parcel does, and is decided again at a later print (in 5 minutes).
    if (quiet && ctx.deps.paperWatch && !(await ctx.deps.store.onPaper(carrying.id))) return { kind: 'settled', ready: await red(ctx, page, 'wait', `Rides on Qimati${decision.on}, whose slip is not on paper yet; it is released once that slip is.`, `WAIT:${decision.on}`) }
    return { kind: 'settled', ready: { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'CLUB', strip: ctx.strips.get(order.id)!, booked: null, ...(quiet ? { quiet: true as const } : {}) } }
  }
  const packed = await carry(ctx, order, orders, named, boxed)
  await alone(ctx, order, courier, shut)
  return { kind: 'book', pieces: packed.reduce((sum, o) => sum + units(o), 0), packed, travellers: [...named, ...boxed] }
}

async function sameCourier(ctx: Ctx, order: SlipOrder, courier: CourierId): Promise<boolean> {
  if (heldNow(order)) {
    if (!ctx.choices.has(order.id)) ctx.choices.set(order.id, choose(order, ctx.planned.get(order.id)?.strip.flags ?? ctx.strips.get(order.id)?.flags ?? [], undefined, ctx))
    const own = await ctx.choices.get(order.id)!
    return bookable(own) && own.carrier === courier
  }
  const strip = ctx.strips.get(order.id)
  if (!strip?.carrier) return !(courier === 'DTDC' && dParcel(order, customerParcel(ctx, order))) // no courier yet (printing now, red, Need Address); R1.11
  return strip.carrier === courier && !(strip.carrier === 'DTDC' && strip.dTracking)
}

async function choose(order: SlipOrder, flags: readonly string[], forced: SlipCarrier | undefined, ctx: Ctx, parcel: readonly SlipOrder[] = customerParcel(ctx, order)): Promise<Choice> {
  if (flags.includes(NEED_ADDRESS) || !order.shippingAddress?.address1) return { carrier: undefined }
  if (forced) return { carrier: forced, dTracking: forced === 'DTDC' && dParcel(order, parcel) }
  if (indiaPostTag(order)) return { carrier: 'Speed Post', dTracking: false }
  if (international(order)) return { carrier: 'International', dTracking: false }
  const requested = preference(parcel)
  if (requested === 'conflict') return { carrier: null, reason: 'Check the Shopify customer tags. Keep one valid Courier tag for the whole parcel.' }
  if (requested === 'Speed Post' || requested === 'Tirupati') return { carrier: requested, dTracking: false }
  if (!requested && onDelhiveryList(order, ctx.deps.delhiveryPhones)) return { carrier: 'Delhivery', dTracking: false }
  if (!requested && gujarat(order)) return { carrier: 'Tirupati', dTracking: false }
  const pin = pinOf(order)
  if (!pin) return { carrier: null, reason: 'The address has no six-digit pincode. Correct it in Shopify; Loupe tries again in 5 minutes.' }
  if (requested === 'Delhivery' || (!requested && northEast(order))) {
    const serves = await ctx.deps.delhiveryServes?.(pin).catch(() => null), who = requested ? 'The customer requested Delhivery.' : NORTH_EAST_ONLY
    return serves ? { carrier: 'Delhivery', dTracking: false } : { carrier: null, reason: serves === false
      ? `${who} It does not serve this pin (${pin}). ${requested ? 'Agree another courier before printing.' : ANOTHER_COURIER}`
      : `${who} Coverage is unknown. Loupe checks again in 5 minutes.` }
  }
  if (!ctx.pins.has(pin)) ctx.pins.set(pin, ctx.deps.carrierFor(pin))
  const check = await ctx.pins.get(pin)!
  if (!check.carrier) return { carrier: null, reason: `No courier answered for pincode ${pin} (DTDC: ${check.dtdc}; Delhivery: ${check.delhivery}). Loupe tries again in 5 minutes.` }
  if (requested === 'DTDC' && check.carrier !== requested) return { carrier: null, reason: 'The customer requested DTDC. It does not serve this pin. Agree another courier before printing.' }
  return { carrier: check.carrier, dTracking: check.carrier === 'DTDC' && dParcel(order, parcel) }
}

/** D226 (owner, 22 Dec 2026). A courier saved on the customer's profile, or picked with Change courier, comes first. */
const NORTH_EAST_ONLY = 'Mizoram, Assam and Nagaland go by Delhivery only.'
const ANOTHER_COURIER = 'To send it another way, save a courier for this customer on Special customers.'

/** The courier after an order refusal (R2.1): DTDC → Delhivery where it serves the pincode → India Post; Delhivery → India
 * Post. null: Delhivery could not be asked, so the page waits red. */
async function nextCourier(ctx: Ctx, order: SlipOrder, from: CourierId): Promise<SlipCarrier | null> {
  if (from === 'Delhivery') return 'Speed Post'
  const pin = pinOf(order)
  const serves = pin && ctx.deps.delhiveryServes ? await ctx.deps.delhiveryServes(pin).catch(() => null) : null
  return serves === null ? null : serves ? 'Delhivery' : 'Speed Post'
}

const referenceFor = (kind: Kind, order: SlipOrder, strip: SlipStrip, courier: CourierId): string =>
  kind === 'box' ? boxReference(order.name, strip, courier) : kind === 'resend' ? resendReference(order.name, strip, courier) : nextReference(order.name, strip, null, courier)

/** Books the parcel at one courier, then the next on an order refusal (R2.1). An account failure is tried once more after
 * 10 seconds (R2.2) and then waits red; three in a row with the same code mark the courier down and its other pages wait
 * red without a call, the next request's first page asking first (R2.3). `again`: this page's last reference got no
 * answer and nothing was found under it, so Delhivery is asked once more with that same reference (point 22). */
async function book(ctx: Ctx, page: SlipPage, order: SlipOrder, first: Courier, kind: Kind, pieces: number, riders: readonly SlipOrder[], again: boolean, packed: readonly SlipOrder[] = [order]): Promise<Ready | null> {
  let courier: Courier | undefined = first, tries = 0
  while (courier && tries++ < 4) {
    const id: CourierId = courier.id, health = await healthOf(ctx, id)
    let probing: ((up: boolean) => void) | null = null
    if (health.down) {
      const probe = ctx.probe.get(id)
      if (!probe) ctx.probe.set(id, new Promise<boolean>(resolve => { probing = resolve })) // this page asks (R2.3)
      else if (!(await probe)) return red(ctx, page, 'account', `${id} is not booking (${health.code}); Loupe asks again in 5 minutes.`, health.code)
    }
    let outcome: Ready | null | 'next'
    try { outcome = await bookAt(ctx, page, order, courier, kind, pieces, riders, again, packed) }
    finally { (probing as ((up: boolean) => void) | null)?.(!(ctx.health.get(id)?.down ?? false)) }
    again = false
    if (outcome !== 'next') return outcome
    if (!page.detail.courier && preference(packed) === id) {
      return red(ctx, page, 'check', `The customer requested ${id}, which refused this parcel. Confirm another courier before retrying.`, 'PREFERRED_REFUSED', false)
    }
    if (id === 'Delhivery' && northEast(order)) return red(ctx, page, 'check', `Delhivery refused this parcel. ${NORTH_EAST_ONLY} ${ANOTHER_COURIER} Then press Retry.`, 'PREFERRED_REFUSED', false)
    const next = await nextCourier(ctx, order, id)
    if (next === null) return red(ctx, page, 'check', `${id} refused this parcel, and Delhivery could not be asked whether it serves this pincode; Loupe tries again in 5 minutes.`, 'NO_COURIER')
    await patch(ctx, order, { carrier: next, dTracking: null })
    const nextCourierAdapter = next === 'Delhivery' ? ctx.deps.couriers.Delhivery : undefined
    courier = nextCourierAdapter && ctx.deps.canBook('Delhivery') ? nextCourierAdapter : undefined
    if (!courier) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip: ctx.strips.get(order.id)!, booked: null }
  }
  return red(ctx, page, 'check', 'No courier would take this parcel.', 'NO_COURIER')
}

/** One courier, one booking (and its one retry after 10 s, R2.2). 'next' = an order refusal: the parcel moves on. */
async function bookAt(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, kind: Kind, pieces: number, riders: readonly SlipOrder[], again: boolean, packed: readonly SlipOrder[]): Promise<Ready | null | 'next'> {
  const { store } = ctx.deps, id = courier.id, strip = ctx.strips.get(order.id)!
  // Point 34: Loupe's own data must be whole before a courier is asked; no courier refused it, so it never moves courier.
  const problem = ownDataProblem(order)
  if (problem) return red(ctx, page, 'check', `${problem} Correct it in Shopify; Loupe tries again in 5 minutes.`, 'OUR_DATA')
  const ref = again && page.booking_ref ? page.booking_ref : referenceFor(kind, order, strip, id)
  if (!(await store.markPage(page.id, ctx.token, { booking_ref: ref }))) return null // dropped by another hand meanwhile
  page.booking_ref = ref
  const parcel = { reference: ref, orders: [order], pieces, packed } // D216: the contents read every order packed; the declared value is `order`'s
  let answer = await attempt(courier, parcel)
  // R2.2 is for an outage: a refusal (REFUSED) or Loupe's own data (OUR_DATA) is an answer and is not asked again in 10 s.
  if (answer instanceof CourierError && answer.kind === 'account' && !ANSWERED.has(answer.code ?? '') && !(await healthOf(ctx, id)).down) { await ctx.deps.sleep(RETRY_AFTER_MS); answer = await attempt(courier, parcel) }
  if (!(answer instanceof CourierError)) { noteHealth(ctx, id, null); return booked(ctx, page, order, courier, kind, answer, ref, riders, packed) }
  if (answer.code === 'REFERENCE_TAKEN') {
    // Point 38: a taken reference is looked up first, whatever came before (a 500 can follow a saved booking). The page's
    // own booking is adopted; nothing found, the page waits red and asks again with the same reference on the red
    // schedule, then a person decides. The next reference is never booked by itself while this one is taken.
    const found = await courier.findByReference(ref).catch(() => null)
    if (found && !(ctx.strips.get(order.id)?.tracking?.cancelled ?? []).includes(found)) return booked(ctx, page, order, courier, kind, found, ref, riders, packed)
    // A waybill Loupe cancelled itself stays under the reference for good: only a person's Retry, which books the next
    // reference, gets the page out (review-b round 4).
    return red(ctx, page, 'answer_lost', found ? `${id} still holds ${ref} as ${found}, a booking Loupe cancelled. Loupe asks again with the same reference until a person presses Retry, which books the next reference.`
      : `${id} holds a booking under ${ref} that it does not show yet; Loupe asks again with the same reference in 5 minutes.`, answer.code)
  }
  if (answer.kind === 'unknown') {
    // Point 35: three answers lost in a row mark the courier down like three account failures; each is answer-lost.
    if (noteHealth(ctx, id, 'NO_ANSWER')) alertDown(ctx, id, new CourierError('unknown', `${id} answered none of three bookings in a row (${answer.message}).`, 'NO_ANSWER'), order)
    return lost(ctx, page, order, courier, ref, answer, kind, riders, packed)
  }
  await store.markPage(page.id, ctx.token, { booking_ref: null })
  page.booking_ref = null
  // Point 34: the adapter found Loupe's own data incomplete: red with what to correct, no alert, no courier blamed.
  if (answer.code === 'OUR_DATA') return red(ctx, page, 'check', answer.message, answer.code)
  if (answer.kind === 'account') {
    // Point 32: an unknown refusal (REFUSED) waits at the same courier like an account failure, shown as a check.
    noteHealth(ctx, id, answer.code ?? 'ACCOUNT')
    alertDown(ctx, id, answer, order)
    return red(ctx, page, answer.code === 'REFUSED' ? 'check' : 'account', answer.message, answer.code)
  }
  noteHealth(ctx, id, null) // it answered: the account works
  if (kind === 'box') return red(ctx, page, 'check', `${id} refused the second box: ${answer.message}`, answer.code)
  ctx.out.pages.push({ page: page.id, order: order.name, refused: id, code: answer.code, reason: answer.message })
  return 'next'
}

async function attempt(courier: Courier, parcel: ParcelSpec): Promise<string | CourierError> {
  try { return await courier.book(parcel) }
  catch (cause) { return cause instanceof CourierError ? cause : new CourierError('unknown', why(cause), 'ERROR') }
}

/** A number came back: its label (a label that cannot be read never costs the number), then the row, in one statement
 * with the order's own ridesOn and roll cleared (point 12), then its travellers pointed at it (point 4). Without its label the
 * page waits red (D225). */
async function booked(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, kind: Kind, number: string, ref: string, riders: readonly SlipOrder[], packed: readonly SlipOrder[]): Promise<Ready | null> {
  const { store } = ctx.deps
  const label = await readLabel(courier, number, ctx.deps.sleep, ctx.deadline)
  const strip = ctx.strips.get(order.id)!
  const tracking = kind === 'box' ? { boxes: [...(strip.tracking?.boxes ?? []), { number, ...(label ? { label } : {}) }] }
    : kind === 'resend' ? { resent: [...(strip.tracking?.resent ?? []), { number, at: ctx.now.toISOString(), courier: courier.id, addressKey: addressKey(order), ...(label ? { label } : {}) }] }
      : { number, ref, courier: courier.id, addressKey: addressKey(order), label, error: null }
  const rides = kind === 'parcel' ? { order: num(order.name), number, courier: courier.id } : null
  const after = await store.book({ pageId: page.id, token: ctx.token, orderId: order.id, orderNumber: num(order.name), courier: courier.id, number, by: ctx.by,
    ...(guardStops() ? { packed: packed.map(item => num(item.name)) } : {}),
    tracking: strip.tracking ? tracking : { number: '', addressKey: addressKey(order), ...tracking }, patch: rides ? { ridesOn: null, roll: null } : {}, riders: rides ? riders.map(o => o.id) : [], rides })
  if (!after) {
    // Hard rule 6: this request's claim was taken over (or the row holds another number): the number never reaches the
    // slip; flow_book listed it as cancelled and queued its cancel. The page belongs to the request that has it now.
    ctx.out.pages.push({ page: page.id, order: order.name, stale: number, courier: courier.id })
    return null
  }
  ctx.strips.set(order.id, after)
  if (rides) for (const rider of riders) { const was = ctx.strips.get(rider.id); if (was && !was.tracking?.number) ctx.strips.set(rider.id, { ...was, ridesOn: rides }) }
  ctx.out.booked[order.name] = number
  ctx.out.pages.push({ page: page.id, order: order.name, kind: page.kind, booked: number, courier: courier.id, ref, travellers: riders.map(o => o.name), ...(label ? {} : { label: 'not read' }) })
  if (!label) return noLabel(ctx, page, order, courier.id, number)
  return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip: ctx.strips.get(order.id)!, booked: number }
}
/** A waybill found under a reference Loupe sent without an answer, unless the row itself cancelled it (point 22). */
async function adoptable(ctx: Ctx, courier: Courier, ref: string, order: SlipOrder): Promise<string | null> {
  const found = await courier.findByReference(ref).catch(() => null)
  return found && !(ctx.strips.get(order.id)?.tracking?.cancelled ?? []).includes(found) ? found : null
}
/** The booking was sent and no answer came back (§5, risk 3). Delhivery is asked by reference, and asked again with the
 * same reference later (point 22); DTDC has no proven look-up, so the page waits for a person and the reference is kept
 * so no later booking reuses it. */
async function lost(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, ref: string, error: CourierError, kind: Kind, riders: readonly SlipOrder[], packed: readonly SlipOrder[]): Promise<Ready | null> {
  const found = await adoptable(ctx, courier, ref, order)
  if (found) return booked(ctx, page, order, courier, kind, found, ref, riders, packed)
  if (kind === 'parcel') await rememberRef(ctx, order, ref)
  if (courier.id !== 'DTDC') return red(ctx, page, 'answer_lost', `${courier.id} got the booking ${ref} without an answer (${error.message}); Loupe asks again with the same reference in 5 minutes.`, error.code)
  return red(ctx, page, 'answer_lost', `DTDC may hold a booking with reference ${ref}; its answer was lost (${error.message}) Look ${ref} up on DTDC's site and cancel it if it is there, then press Retry.`, error.code, false)
}
const rememberRef = async (ctx: Ctx, order: SlipOrder, ref: string) => {
  const strip = ctx.strips.get(order.id)
  const after = await ctx.deps.store.setTracking(order.id, strip?.tracking ? { ref } : { number: '', addressKey: addressKey(order), ref })
  if (after) ctx.strips.set(order.id, after)
}

/** A page claimed with a booking reference already sent: the request that sent it died, or the answer was lost. 'retry':
 * Delhivery has nothing under it yet, ask again with the same reference (points 22, 38). 'redo': the number the page
 * booked was cancelled since (review-b B4a), so it is decided again from the start, never printed with a dead number. */
async function recover(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier): Promise<Ready | null | 'retry' | 'redo'> {
  const ref = page.booking_ref!, strip = ctx.strips.get(order.id)!, kind = kindOf(page), t = strip.tracking
  const ready = (number: string): Ready => ({ page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip, booked: number })
  const live = (number: string) => (kind === 'box' ? !!t?.boxes?.some(box => box.number === number) : kind === 'resend' ? !!t?.resent?.some(sent => sent.number === number) : t?.number === number)
  // D225: booked for an address that changed before its slip printed: cancelled and booked again, never the new address on the old number.
  const moved = kind === 'parcel' && !!t?.number && t.addressKey !== addressKey(order)
  if (moved) await cancelOwn(ctx, order, 'address')
  else if (kind === 'parcel' && t?.ref === ref && t.number) return ready(t.number)
  if (page.booked_number || moved) {
    if (!moved && live(page.booked_number!)) return ready(page.booked_number!)
    await ctx.deps.store.markPage(page.id, ctx.token, { booking_ref: null, booked_number: null })
    page.booking_ref = null; page.booked_number = null
    return 'redo'
  }
  const found = await adoptable(ctx, courier, ref, order)
  if (found) {
    const { riders, packed } = kind === 'parcel' ? await carried(ctx, page, order, courier.id) : { riders: [], packed: [order] }
    return booked(ctx, page, order, courier, kind, found, ref, riders, packed)
  }
  if (courier.id !== 'DTDC') return 'retry'
  if (kind === 'parcel') await rememberRef(ctx, order, ref)
  return red(ctx, page, 'answer_lost', `DTDC may hold a booking with reference ${ref}: this page stopped while it was being booked. Look ${ref} up on DTDC's site and cancel it if it is there, then press Retry.`, 'ANSWER_LOST', false)
}

async function healthOf(ctx: Ctx, id: CourierId): Promise<CourierHealth> {
  if (!ctx.health.has(id)) ctx.health.set(id, await ctx.deps.store.health(id).catch(() => HEALTHY))
  return ctx.health.get(id)!
}
/** null = the courier answered (booked or refused the parcel): the run of account failures ends. True when this marked
 * the courier down. */
function noteHealth(ctx: Ctx, id: CourierId, code: string | null): boolean {
  const was = ctx.health.get(id) ?? HEALTHY
  const next: CourierHealth = code === null ? HEALTHY : (() => {
    const failures = was.code === code ? was.failures + 1 : 1, down = was.down || failures >= DOWN_AFTER
    return { down, code, failures, since: down ? was.since ?? ctx.now.toISOString() : null }
  })()
  if (code === null && was.down) ctx.out.pages.push({ courier: id, up: true, was: was.code })
  if (next.down && !ctx.probe.has(id)) ctx.probe.set(id, Promise.resolve(false)) // down in this request: the rest wait without a call
  if (JSON.stringify(next) !== JSON.stringify(was)) { ctx.health.set(id, next); ctx.changed.add(id) }
  return next.down && !was.down
}
/** R2.1: an account failure tells the owner, once per courier, code and day (H keeps the key). Never awaited inside a
 * print request (point 20). */
function alertDown(ctx: Ctx, id: CourierId, error: CourierError, order: SlipOrder): void {
  // Point 32: one alert per courier, message and day for an unknown refusal; per code for the rest.
  const key = `courier_down:${id}:${error.code ?? 'ACCOUNT'}:${error.code === 'REFUSED' ? `${shortHash(error.message)}:` : ''}${istDay(ctx.now)}`
  if (ctx.alerted.has(key)) return
  ctx.alerted.add(key)
  void ctx.deps.alert({ kind: 'courier_down', key, headline: `${id} is not booking: ${error.code ?? 'account problem'}.`, lines: [error.message, 'Those orders wait red in Print slips and are tried again every 5 minutes. Loupe does not move them to another courier.'], orders: [num(order.name)] })
    .catch(cause => console.error('courier alert not raised', key, why(cause)))
}
