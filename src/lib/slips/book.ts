import { createHash } from 'node:crypto'
import type { Picked } from '@/lib/couriers/proof'
import { CourierError, type Courier, type CourierId, type CourierLabel, type ParcelSpec } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { lateCancel, lateHold, WAITS } from '@/lib/flow/react'
import { boxReference, lineChanges, liveNumbers, nextReference, resendReference, slipLines, type StoredLine } from '@/lib/flow/numbers'
import type { RedKind, SlipPage } from '@/lib/flow/pages'
import type { CancelReason, PageKind } from '@/lib/flow/types'
import { gujarat, indiaPostTag, international, ownDataProblem, pinOf, type CarrierCheck } from './carrier'
import { personKey, travellers } from './club'
import { addressKey, dParcel } from './dtdc'
import { afterPage, carrierPaper, courierRefused, clubMember, customerParcel, forget, frozen, goesIn, handTravellers, parcelOf, passClub, readsAtPrint, riderPaper, stopRiding, taken } from './paper'
import { contactPhones, heldNow, holdReason, isHeld, notePhones, num, paid, units } from './plan'
import type { PageOutcome, PrintDeps, StoredRow } from './print'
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
export const RED_RETRY_MS = 5 * 60_000 // R2.3: red pages are tried again by the print requests of office time
const DOWN_AFTER = 3 // R2.3
/** D216: a Delhivery label (its sort code) is read up to three times, 2 s apart, before the slip prints without it. */
export const LABEL_TRIES = 3
export const LABEL_PAUSE_MS = 2_000
/** First pages of a parcel, in the order one is kept when several wait (point 16); each goes through the club rules (point 8). */
export const FIRST: readonly PageKind[] = ['slip', 'released', 'address', 'club']
/** A page that replaces the parcel's number: a live one is cancelled first (point 29). */
const REPLACES: Partial<Record<PageKind, CancelReason>> = { released: 'hold', address: 'address', courier: 'courier', club: 'rebook' }
export const why = (cause: unknown): string => (cause instanceof Error ? cause.message : 'No answer.').slice(0, 300)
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
  open: Map<string, SlipOrder>; byId: Map<string, SlipOrder>; planned: Map<string, SlipRow>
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
  const ready = await workPage(page, ctx), row = ready && ctx.rows.get(ready.order.id)
  if (!ready) return forget(ctx, page) // B3: a page that does not print takes nothing out
  if (row) row.mark = ready.mark // review-c B1: the person's later pages in this request read the mark this one prints with
  if (ready.quiet) forget(ctx, page) // B3: no paper, so it takes nothing out
  for (const [o, fields] of afterPage(ctx, page.kind, FIRST.includes(page.kind), ready)) { if ('takenOut' in fields) await taken(ctx, o, fields.takenOut); await patch(ctx, o, fields) }
  return { ...ready, strip: ctx.strips.get(ready.order.id) ?? ready.strip }
}
async function workPage(page: SlipPage, ctx: Ctx): Promise<Ready | null> {
  const order = page.kind === 'resend' ? ctx.byId.get(page.order_id) : ctx.open.get(page.order_id)
  const row = ctx.rows.get(page.order_id)
  if (!order || !row || (page.kind === 'resend' && order.cancelledAt)) return drop(ctx, page, gone(ctx, page))
  // R1.3: not fully paid counts as held: never booked, no slip. The watcher (E) marks it held and queues "Hold -> In
  // progress" once it is paid. Any page but a first slip drops when its order is held again (point 15); a club page
  // passes to the next rider, its order marked held (point 18).
  if (page.kind !== 'resend' && !paid(order)) return drop(ctx, page, `payment ${order.financialStatus.replace(/_/g, ' ').toLowerCase()}`)
  if (page.kind !== 'slip' && page.kind !== 'resend' && heldNow(order)) {
    if (page.kind === 'club' && !row.held_at) await ctx.deps.store.setHeld(order.id, ctx.now.toISOString())
    return drop(ctx, page, `held: ${holdReason(order)}`)
  }
  if (page.kind === 'released' && !row.held_at) return drop(ctx, page, 'the release already printed') // point 28
  const waits = await rideWaits(ctx, page, order); if (waits !== undefined) return waits // D215 round 4, 4(c)
  if (FIRST.includes(page.kind) || page.kind === 'courier') await morningReads(ctx, order) // D215 re-check 5, before any club rule
  if (page.kind === 'released' && ctx.deps.pickedUp) { const kept = await keptLive(ctx, page, order, row); if (kept !== undefined) return kept } // D215, defect 1c
  if (page.kind === 'courier' && courierRefused(ctx, order)) return drop(ctx, page, courierRefused(ctx, order)!) // R5.4 (lead): the carrier's to change
  const planned = ctx.planned.get(order.id)
  const mark: Mark = planned?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark)
  let strip = ctx.strips.get(order.id) ?? row.strip
  // The club lines are the parcel's (`paper.ts`): a first page carries plan()'s facts until C decides; a page that decides
  // nothing keeps its row's lines, and so does a first slip a stopped request already booked (its decision wrote them).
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
  if (page.detail.roll || !courier) {
    if (page.booking_ref) await rememberRef(ctx, order, page.booking_ref) // a booking that may exist under it is never reused
    if (replace) await cancelOwn(ctx, order, replace)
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
  if (page.kind === 'slip' && strip.tracking?.number) return ready(strip.tracking.number)
  // Point 29: the order being decided has no live number of its own; it is cancelled before its page is decided.
  if (replace) await cancelOwn(ctx, order, replace)
  if (page.kind === 'courier') {
    // The owner's courier change books without the club rules; the same customer's riders follow the new number in the
    // booking's own statement (point 6, review-b N7).
    const riders = ridersOn(ctx, order)
    return book(ctx, page, order, courier, 'parcel', units(order) + riders.reduce((sum, o) => sum + units(o), 0), riders, again, [order, ...riders])
  }
  const decided = await decide(ctx, page, order, courier.id)
  if (decided.kind === 'settled') return decided.ready
  return book(ctx, page, order, courier, 'parcel', decided.pieces, decided.travellers, again, decided.packed)
}

/** D215 round 4, 4(c): a rider's own page (address, release, club) takes it out of the parcel it rides in. With AUTO_FULFIL on it
 * waits as a change of that parcel's number would (`lateCancel`): in the departure window PROOF_MORNING (a release keeps its hold
 * mark meanwhile, so P3 leaves the parcel to a person); by day after one, the courier first: proven, the page stops for a person;
 * not read, it waits; unproven, as before. A dead number holds nothing; a club page, which follows a cancel that went, waits
 * only while the number it rides on is still live here. */
async function rideWaits(ctx: Ctx, page: SlipPage, order: SlipOrder): Promise<null | undefined> {
  const on = (ctx.strips.get(order.id) ?? ctx.rows.get(order.id)?.strip)?.ridesOn
  if (!on || !ctx.deps.pickedUp || !['address', 'released', 'club'].includes(page.kind) || Object.values(ctx.out.booked).includes(on.number)) return undefined // a parcel this request booked is not on paper yet
  // Round 5, item a: the whole parcel, from its carrier's row (read here when the rider is another person now, after an address
  // change): every live box, its booking times, its kept numbers.
  const row = [...ctx.rows.values()].find(r => r.order_number === on.order) ?? (await ctx.deps.store.rowsByNumbers([on.order]))[0]
  const strip = row ? ctx.strips.get(row.order_id) ?? row.strip : undefined, live = strip ? liveNumbers(strip).map(n => n.number) : []
  if (page.kind === 'club' ? !live.includes(on.number) : strip?.tracking?.cancelled?.includes(on.number)) return undefined
  const numbers = live.includes(on.number) ? live : [on.number], parcel = numbers.join(', '), what = page.kind === 'address' ? 'its address changed' : page.kind === 'released' ? 'its hold was lifted' : 'its parcel changed'
  const keptWords = `Qimati${on.order}'s parcel is already with ${on.courier} (${parcel}), with ${order.name}'s pieces in it. Loupe changed nothing. Ask the owner.`
  // Re-check 7, item 4: a parcel with the courier stops the rider's page for a person and tells the owner and the team once.
  const kept = (): Promise<null> => {
    void ctx.deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${on.courier}:${num(order.name)}:rider`, headline: `Qimati${on.order}'s parcel is already with ${on.courier} (${parcel}), with ${order.name}'s pieces in it.`, lines: [`${order.name}: ${what}. Its new page waits for a person.`, 'Ask the owner.'], orders: [num(order.name), on.order] })
      .catch(cause => console.error('rider kept alert not raised', order.name, why(cause)))
    return red(ctx, page, 'check', keptWords, 'KEPT', false)
  }
  if (numbers.some(n => row?.kept?.includes(n))) return kept() // a kept parcel: never booked out of by a rider
  const lates = numbers.map(n => lateCancel(on.courier, row?.booked?.[n], ctx.now)), late = lates.find((l): l is Date => l instanceof Date) ?? (lates.includes('ask') ? 'ask' : null)
  if (late instanceof Date) { // every change alerts and waits (round 4): once a night per page kind, never awaited in a print request
    void ctx.deps.alert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${num(order.name)}:${istDay(late)}:${page.kind}`, headline: `${order.name} changed after the pickup time: ${what}.`, lines: [`It rides in Qimati${on.order}'s parcel (${on.number}), which may have left.`, 'Its new page waits for the courier\'s morning status (from 9:00 am).'], orders: [num(order.name), on.order] })
      .catch(cause => console.error('rider wait alert not raised', order.name, why(cause)))
    return red(ctx, page, 'check', WAITS.morning, 'PROOF_MORNING')
  }
  if (!late) return undefined
  const due = numbers.filter(n => !ctx.proofs.has(n))
  if (due.length) {
    const answers = await ctx.deps.pickedUp(on.courier, due, new Map(due.flatMap(n => (row?.booked?.[n] ? [[n, Date.parse(row.booked[n]!)] as [string, number]] : []))), ctx.deadline)
    for (const n of due) ctx.proofs.set(n, answers.get(n)?.state ?? 'unknown')
  }
  const states = numbers.map(n => ctx.proofs.get(n))
  if (states.every(state => state === 'unproven')) return undefined
  if (states.includes('proven')) return kept()
  // Round 5, item e: a page that waits with the courier unread is told too (its window alert may never have come: no print that night).
  void ctx.deps.alert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${num(order.name)}:${istDay(ctx.now)}:${page.kind}`, headline: `${order.name} changed after the pickup time: ${what}.`, lines: [`It rides in Qimati${on.order}'s parcel (${parcel}); ${on.courier} could not be read.`, 'Its new page waits; Loupe asks again by itself.'], orders: [num(order.name), on.order] })
    .catch(cause => console.error('rider wait alert not raised', order.name, why(cause)))
  return red(ctx, page, 'check', WAITS.unread, 'PROOF_UNREAD')
}
/** D215 re-check 5: a parcel this order's person may join that was exposed to last night's window (`lateCancel` 'ask'), or that is
 * inside the window before 4:30 pm (the owner, 16 Dec: `readsAtPrint`), stays frozen until a read says unproven. The read is this
 * request's own, at its deadline like the release's, once per number; until it answers (not read, or proven) the parcel stays
 * closed, so a new order books its own number, as inside the window from 4:30 pm. */
async function morningReads(ctx: Ctx, order: SlipOrder): Promise<void> {
  if (!ctx.deps.pickedUp) return
  const key = personKey(order), due = new Map<string, { courier: CourierId; booked?: string }>()
  for (const o of ctx.open.values()) {
    const p = o.id !== order.id && personKey(o) === key ? parcelOf(ctx, o) : null
    if (!p || Object.values(ctx.out.booked).includes(p.number) || !p.numbers.some(n => readsAtPrint(lateCancel(p.courier, p.row?.booked?.[n], ctx.now), ctx.now))) continue
    for (const n of p.numbers) if (!ctx.proofs.has(n)) due.set(n, { courier: p.courier, booked: p.row?.booked?.[n] }) // round 5, item a: every box
  }
  for (const courier of new Set([...due.values()].map(d => d.courier))) {
    const numbers = [...due.keys()].filter(n => due.get(n)!.courier === courier)
    const answers = await ctx.deps.pickedUp(courier, numbers, new Map(numbers.flatMap(n => { const at = due.get(n)!.booked; return at ? [[n, Date.parse(at)] as [string, number]] : [] })), ctx.deadline)
    for (const n of numbers) ctx.proofs.set(n, answers.get(n)?.state ?? 'unknown')
  }
}
/** D215 (review, defect 1c): a release whose number the late-hold guard kept live (`lateHold` on its booking and the hold) may find
 * the parcel with the courier, so the courier is asked before the release cancels and books again. Proven, at any time: no cancel,
 * no booking, no page: it settles as a quiet release, so the order goes In progress on that number and P3's job fulfils it (every
 * box proven). Not known, or only some boxes proven: the page waits red for the next print. Unproven is trusted only from the 09:00 that ends the hold's wait (re-check 3: a
 * parcel in the van reads unproven for up to 3.43 h), so before it the page waits too. Then, or with no such number (undefined),
 * the release goes on as before. */
async function keptLive(ctx: Ctx, page: SlipPage, order: SlipOrder, row: StoredRow): Promise<Ready | null | undefined> {
  const strip = ctx.strips.get(order.id) ?? row.strip, seen = new Date(row.held_at!), live = liveNumbers(strip)
  const kept = live.filter(held => !!lateHold(held.courier, row.booked?.[held.number], seen)) // round 4: none known is protected
  if (!kept.length) return undefined
  // Every box of the parcel is asked about (re-check 3, fix 4): it is quiet only when the courier has them all.
  const answers = await ctx.deps.pickedUp!(kept[0]!.courier, live.map(held => held.number), new Map(live.flatMap(held => (row.booked?.[held.number] ? [[held.number, Date.parse(row.booked[held.number]!)] as [string, number]] : []))), ctx.deadline)
  const states = live.map(held => answers.get(held.number)?.state ?? 'unknown'), { courier } = kept[0]!
  if (states.every(state => state === 'proven')) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark), strip, booked: kept[0]!.number, quiet: true }
  // Red kind `check` (re-check 3, fix 1): the Day tab and Print slips show these words and a Retry; `wait` reads as a booking
  // that failed. Not known, or only some boxes proven, waits; so does no scan before the 09:00 that ends the hold's wait.
  if (states.some(state => state !== 'unproven')) return red(ctx, page, 'check', 'Waits for the courier\'s status. Loupe asks again by itself.', 'PROOF_UNREAD')
  if (ctx.now < lateHold(courier, row.booked?.[kept[0]!.number], seen)!) return red(ctx, page, 'check', 'Waits for the courier\'s morning status (from 9:00 am).', 'PROOF_MORNING')
  return undefined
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
 * under the mark (`words`) says why when it is free. With AUTO_FULFIL not on nothing is frozen, so nothing changes. */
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
/** What a booking found under a page's reference carries (review-b N4): a courier page's riders, else the club rules'
 * travellers for a parcel that books now (its paper written for them); none when they would not book it. */
async function carried(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: CourierId): Promise<SlipOrder[]> {
  if (page.kind === 'courier') return ridersOn(ctx, order)
  const plan = await club(ctx, page, order, courier), named = plan.decision.kind === 'book' ? plan.named() : [], boxed = plan.decision.kind === 'book' ? plan.boxed() : []
  await carry(ctx, order, plan.orders, named, boxed)
  return [...named, ...boxed]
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
  if (onDelhiveryList(order, ctx.deps.delhiveryPhones)) return { carrier: 'Delhivery', dTracking: false }
  if (gujarat(order)) return { carrier: 'Tirupati', dTracking: false }
  const pin = pinOf(order)
  if (!pin) return { carrier: null, reason: 'The address has no six-digit pincode. Correct it in Shopify; Loupe tries again in 5 minutes.' }
  if (!ctx.pins.has(pin)) ctx.pins.set(pin, ctx.deps.carrierFor(pin))
  const check = await ctx.pins.get(pin)!
  if (!check.carrier) return { carrier: null, reason: `No courier answered for pincode ${pin} (DTDC: ${check.dtdc}; Delhivery: ${check.delhivery}). Loupe tries again in 5 minutes.` }
  return { carrier: check.carrier, dTracking: check.carrier === 'DTDC' && dParcel(order, parcel) }
}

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
  if (!(answer instanceof CourierError)) { noteHealth(ctx, id, null); return booked(ctx, page, order, courier, kind, answer, ref, riders) }
  if (answer.code === 'REFERENCE_TAKEN') {
    // Point 38: a taken reference is looked up first, whatever came before (a 500 can follow a saved booking). The page's
    // own booking is adopted; nothing found, the page waits red and asks again with the same reference on the red
    // schedule, then a person decides. The next reference is never booked by itself while this one is taken.
    const found = await courier.findByReference(ref).catch(() => null)
    if (found && !(ctx.strips.get(order.id)?.tracking?.cancelled ?? []).includes(found)) return booked(ctx, page, order, courier, kind, found, ref, riders)
    // A waybill Loupe cancelled itself stays under the reference for good: only a person's Retry, which books the next
    // reference, gets the page out (review-b round 4).
    return red(ctx, page, 'answer_lost', found ? `${id} still holds ${ref} as ${found}, a booking Loupe cancelled. Loupe asks again with the same reference until a person presses Retry, which books the next reference.`
      : `${id} holds a booking under ${ref} that it does not show yet; Loupe asks again with the same reference in 5 minutes.`, answer.code)
  }
  if (answer.kind === 'unknown') {
    // Point 35: three answers lost in a row mark the courier down like three account failures; each is answer-lost.
    if (noteHealth(ctx, id, 'NO_ANSWER')) alertDown(ctx, id, new CourierError('unknown', `${id} answered none of three bookings in a row (${answer.message}).`, 'NO_ANSWER'), order)
    return lost(ctx, page, order, courier, ref, answer, kind, riders)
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
 * with the order's own ridesOn and roll cleared (point 12), then its travellers pointed at it (point 4). D216: Delhivery's
 * label is read up to three times; still unreadable, the slip prints its plain header and the owner is told which order to
 * reprint (Reprint one order reads the label again). */
async function booked(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, kind: Kind, number: string, ref: string, riders: readonly SlipOrder[]): Promise<Ready | null> {
  const { store } = ctx.deps
  let label: CourierLabel | null = null
  for (let tries = 1; !label; tries++) {
    try { label = await courier.label(number) } catch (cause) {
      console.error('label not read', courier.id, number, why(cause))
      if (courier.id !== 'Delhivery' || tries >= LABEL_TRIES) break
      await ctx.deps.sleep(LABEL_PAUSE_MS)
    }
  }
  const strip = ctx.strips.get(order.id)!
  const tracking = kind === 'box' ? { boxes: [...(strip.tracking?.boxes ?? []), { number, ...(label ? { label } : {}) }] }
    : kind === 'resend' ? { resent: [...(strip.tracking?.resent ?? []), { number, at: ctx.now.toISOString(), courier: courier.id, addressKey: addressKey(order), ...(label ? { label } : {}) }] }
      : { number, ref, courier: courier.id, addressKey: addressKey(order), label, error: null }
  const rides = kind === 'parcel' ? { order: num(order.name), number, courier: courier.id } : null
  const after = await store.book({ pageId: page.id, token: ctx.token, orderId: order.id, orderNumber: num(order.name), courier: courier.id, number, by: ctx.by,
    tracking: strip.tracking ? tracking : { number: '', addressKey: addressKey(order), ...tracking }, patch: rides ? { ridesOn: null, roll: null } : {}, riders: rides ? riders.map(o => o.id) : [], rides })
  if (!after) {
    // Hard rule 6: this request's claim was taken over (or the row holds another number): the number never reaches the
    // slip; flow_book listed it as cancelled and queued its cancel. The page belongs to the request that has it now.
    ctx.out.pages.push({ page: page.id, order: order.name, stale: number, courier: courier.id })
    return null
  }
  ctx.strips.set(order.id, after)
  // D216: one alert per number, never awaited inside a print request (point 20); the key holds the waybill, never a phone
  // shape. Reprint one order reads the parcel's own number again, not a second box's or a re-send's.
  if (!label && courier.id === 'Delhivery') void ctx.deps.alert({ kind: 'courier_down', key: `label:${number}`, headline: `Delhivery label for ${num(order.name)} could not be read.${kind === 'parcel' ? ' Use Reprint one order.' : ''}`, orders: [num(order.name)] })
    .catch(cause => console.error('label alert not raised', number, why(cause)))
  if (rides) for (const rider of riders) { const was = ctx.strips.get(rider.id); if (was && !was.tracking?.number) ctx.strips.set(rider.id, { ...was, ridesOn: rides }) }
  ctx.out.booked[order.name] = number
  ctx.out.pages.push({ page: page.id, order: order.name, kind: page.kind, booked: number, courier: courier.id, ref, travellers: riders.map(o => o.name) })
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
async function lost(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, ref: string, error: CourierError, kind: Kind, riders: readonly SlipOrder[]): Promise<Ready | null> {
  const found = await adoptable(ctx, courier, ref, order)
  if (found) return booked(ctx, page, order, courier, kind, found, ref, riders)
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
  if (kind === 'parcel' && t?.ref === ref && t.number) return ready(t.number)
  if (page.booked_number) {
    if (live(page.booked_number)) return ready(page.booked_number)
    await ctx.deps.store.markPage(page.id, ctx.token, { booking_ref: null, booked_number: null })
    page.booking_ref = null; page.booked_number = null
    return 'redo'
  }
  const found = await adoptable(ctx, courier, ref, order)
  if (found) return booked(ctx, page, order, courier, kind, found, ref, kind === 'parcel' ? await carried(ctx, page, order, courier.id) : [])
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

export async function patch(ctx: Ctx, order: SlipOrder | { id: string }, fields: Record<string, unknown>): Promise<SlipStrip> {
  const after = await ctx.deps.store.patchStrip(order.id, 'words' in fields && !('waits' in fields) ? { ...fields, waits: null } : fields) // F1: new words, waits no more
  if (after) ctx.strips.set(order.id, after)
  return ctx.strips.get(order.id) ?? after!
}
/** R1.11: an order going D: its own live number is cancelled; the same customer's X parcel that has not left gets a courier page
 * to DTDC (D tracking) and this page waits for it, still to be worked (`ahead`); R3.6 asks first. True: the page is settled. */
async function toD(ctx: Ctx, page: SlipPage, order: SlipOrder): Promise<boolean> {
  await cancelOwn(ctx, order, 'courier')
  const x = customerParcel(ctx, order).find(o => o !== order && /^X/.test(ctx.strips.get(o.id)?.tracking?.number ?? ''))
  if (!x) return false
  const k = num(x.name), answers = ctx.answers.get(personKey(order)) ?? {}, club = ctx.deps.decide(clubMember(ctx, order), [clubMember(ctx, x)], ctx.now, answers)
  if (club.kind === 'ask') return !(await ask(ctx, page, club.older, answers))
  await ctx.deps.store.queuePage({ orderId: x.id, orderNumber: k, kind: 'courier', detail: { courier: 'DTDC' }, by: ctx.by })
  if (FIRST.includes(page.kind)) ctx.ahead.add(order.id) // review-core P1: a courier page's order keeps its own box (its page re-worked by again())
  return !(await red(ctx, page, 'wait', `Goes as D tracking with Qimati${k}, whose X number is being cancelled (many bags); decided again once Qimati${k}'s new slip has printed.`, `WAIT:${k}`))
}
/** R3.6: the page waits for the desk's answer about an older slip. */
async function ask(ctx: Ctx, page: SlipPage, older: number, answers: Readonly<Record<number, 'here' | 'left'>>): Promise<null> {
  await settleAs(ctx, page, { state: 'question', detail: { ...page.detail, older, answers } }, `asks whether Qimati${older} is still in the office`)
  ctx.out.questions.push(`Is Qimati${older} still in the office? (for Qimati${page.order_number})`)
  return null
}
/** The order's own live number must not travel any more: it moves to cancelled in the same call that queues its cancel. */
async function cancelOwn(ctx: Ctx, order: SlipOrder, reason: CancelReason): Promise<void> {
  const strip = ctx.strips.get(order.id)
  for (const { courier, number } of strip ? liveNumbers(strip) : []) { // its further boxes too (R5.5)
    // Re-check 4 (AUTO_FULFIL on): the rows riding on it, another person's after an address change, so read, not from ctx.
    const riding = ctx.deps.pickedUp ? (await ctx.deps.store.ridersOf(number, num(order.name))).filter(r => r.strip.ridesOn?.number === number).sort((a, b) => a.order_number - b.order_number) : []
    const answer = await ctx.deps.store.requestCancel({ orderId: order.id, orderNumber: num(order.name), courier, number, reason, by: ctx.by, until: ctx.deadline, ...(riding.length ? { riders: riding.map(r => r.order_number) } : {}) })
    if (answer === 'kept') throw new Error(`${order.name}'s parcel is already with ${courier} (${number}). Loupe changed nothing. Ask the owner`) // D215, re-check 3: never a second number
    if (answer === 'morning' || answer === 'unread') throw new Waits(answer) // seam C: nor in the night after the pickup
    // The watcher held the riders' page back while this cancel waited; the address page that cancels now hands them on (a held
    // rider's page passes on at print, point 18).
    if (reason === 'address' && riding[0] && answer !== 'unknown') await ctx.deps.store.queuePage({ orderId: riding[0].order_id, orderNumber: riding[0].order_number, kind: 'club', by: ctx.by })
    const was = ctx.strips.get(order.id)!, t = was.tracking!
    ctx.strips.set(order.id, { ...was, tracking: { ...t, number: t.number === number ? '' : t.number, ...(t.boxes ? { boxes: t.boxes.filter(box => box.number !== number) } : {}), cancelled: [...new Set([...(t.cancelled ?? []), number])] } })
    ctx.out.pages.push({ order: order.name, cancelled: number, courier, reason })
  }
}

function gone(ctx: Ctx, page: SlipPage): string {
  const order = ctx.byId.get(page.order_id)
  if (!order) return 'Shopify no longer returns the order'
  if (order.cancelledAt) return 'the order was cancelled'
  if (order.fulfillmentStatus === 'FULFILLED') return 'the order is fulfilled'
  return 'the order is no longer open'
}
async function settleAs(ctx: Ctx, page: SlipPage, outcome: PageOutcome, said: string): Promise<boolean> {
  const done = await ctx.deps.store.settle(page, ctx.token, outcome)
  ctx.out.pages.push({ page: page.id, order: page.order_number, kind: page.kind, outcome: outcome.state, said, settled: done })
  return done
}
/** A dropped `club` page passes to the next oldest rider of the same cancelled number that is not held (point 18). */
export async function drop(ctx: Ctx, page: SlipPage, reason: string): Promise<null> {
  if (await settleAs(ctx, page, { state: 'dropped', reason }, reason)) ctx.out.dropped.push({ name: `Qimati${page.order_number}`, reason })
  if (page.kind === 'club') await passClub(ctx, page)
  return null
}
/** A booking reference still on the page stays (`page.booking_ref`): the next claim settles it before anything is booked.
 * `retry` false: the page waits for a person (DTDC's lost answer); otherwise it is tried again in 5 minutes. */
/** D215 seam C: `requestCancel` held the cancel back; the page waits red (`stopped`), the number stays, nothing is booked. */
export class Waits extends Error { constructor(readonly answer: 'morning' | 'unread') { super(WAITS[answer]) } }
/** A page that threw: a held-back cancel waits for the courier (PROOF_*, as `keptLive`'s); anything else stopped it. */
export const stopped = (ctx: Ctx, page: SlipPage, cause: unknown): Promise<null> => (cause instanceof Waits ? red(ctx, page, 'check', cause.message, cause.answer === 'morning' ? 'PROOF_MORNING' : 'PROOF_UNREAD')
  : red(ctx, page, 'check', `Loupe stopped on this page: ${why(cause)}. It is tried again in 5 minutes.`, 'ERROR'))
export async function red(ctx: Ctx, page: SlipPage, kind: RedKind, reason: string, code: string | null, retry = true): Promise<null> {
  const outcome: PageOutcome = { state: 'red', kind, reason: reason.slice(0, 500), code, nextTryAt: retry ? new Date(ctx.now.getTime() + RED_RETRY_MS).toISOString() : null, redSince: page.red_since ?? ctx.now.toISOString(), bookingRef: page.booking_ref }
  if (await settleAs(ctx, page, outcome, reason)) ctx.out.red.push({ name: `Qimati${page.order_number}`, reason })
  return null
}
