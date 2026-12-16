import type { PickupAnswer } from '@/lib/couriers/delhivery'
import { CourierError, type Courier, type CourierId, type Couriers, type Tracked } from '@/lib/couriers/types'
import { istClock, istMinutes } from '@/lib/slips/auto'
import type { SlipStrip } from '@/lib/slips/types'
import { istDay } from './day'
import { assignedNumber, liveNumbers, type HeldNumber } from './numbers'
import { heldReason, type FlowFulfilment, type FlowOrder } from './react'
import { cancelledOrRefunded } from './summary'
import type { AlertInput, AlertKind } from './types'

/**
 * The courier checks (D200; R6.6 to R6.8). At 09:00 IST the parcels Loupe booked are compared with what DTDC and Delhivery
 * say about their numbers; at 12:00 IST the day's Delhivery parcels with the pickup staff marked. Courier status is only
 * shown and alerted on (R6.7): nothing here books, cancels or fulfils. A pickup is asked for only by `ensurePickup`, run by
 * the wallet cron with DELHIVERY_PICKUP on (D216, replacing R1.10). A number whose
 * read failed or came too late says nothing this morning and is read again the next. The rules are pure; the two checks
 * take every read and write as `deps` (`morning-store.ts`).
 */

/** A slip row holding a number Loupe booked: its own, or that of the parcel it rides in. */
export interface MorningSlip { order_id: string; order_number: number; strip: SlipStrip; printed_at: string; window_day: string | null; settled_at: string | null }
/** One number and the orders in its parcel that the finding is about. */
export interface Parcel extends HeldNumber { orders: number[] }
export interface StillHere extends HeldNumber { order: number; since: string; days: number }
/** `morning:<window day>`, read by Dispatch's Day tab: the orders of that window whose parcel Loupe booked, under their
 * parcel's courier. A failed read is in neither count; a courier not set up, or with no read that worked, is absent. */
export interface MorningDay { at: string; couriers: Partial<Record<CourierId, { picked: number; waiting: number }>> }
export const morningKey = (windowDay: string): string => `morning:${windowDay}`
/** `pickup:delhivery:<IST day>`: who marked that day's Delhivery pickup as booked, and when; D216: Loupe's own request
 * (`by` PICKUP_ACTOR) adds Delhivery's pickup id and the parcel count it asked for. */
export interface PickupMark { by: string; at: string; id?: number; count?: number }
export const pickupKey = (day: string): string => `pickup:delhivery:${day}`
/** `tracked:picked`: `order:number` of every parcel a courier has shown as picked up. Not read again: a morning asks only
 * about yesterday's parcels and the stragglers, and an older window's row is counted again without reading it all. */
export const PICKED_KEY = 'tracked:picked'

/** R6.6 (lead): the alert comes 2 days after the slip printed, in IST days. */
export const STILL_DAYS = 2
/** The window days a check may write again: a parcel picked up late, a window that printed after a closed day. */
const COUNTED_DAYS = 7
/** ponytail: orders one morning reads from Shopify, newest slips first; the rest wait for the next morning. Under 200 normally. */
export const ORDERS_A_MORNING = 400
/** How long one morning reads the couriers (the call goes through Cloudflare's 100 s); the rest is read the next morning. */
export const READ_MS = 60_000
/** DTDC answers one number a call and refuses bursts (live, 7 Dec 2026): two calls at a time, and what it refused once more
 * one by one, at most twice. Delhivery answers up to 50 numbers in one call. */
const CALLS: Readonly<Record<CourierId, { size: number; atOnce: number }>> = { DTDC: { size: 1, atOnce: 2 }, Delhivery: { size: 50, atOnce: 1 } }
const PASSES = 3
const PAUSE_MS = 500
/** H keeps at most 50 orders on an alert, and an order is told once because it is on one. */
const ORDERS_AN_ALERT = 50

const DAY_MS = 86_400_000
const chunks = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
const daysBefore = (day: string, days: number): string => new Date(Date.parse(day) - days * DAY_MS).toISOString().slice(0, 10)
const daysSince = (iso: string, today: string): number => Math.round((Date.parse(today) - Date.parse(istDay(new Date(iso)))) / DAY_MS)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const entryOf = (order: number, number: string) => `${order}:${number}`
const clean = (number: string | null) => (number ?? '').replace(/\s+/g, '').toUpperCase()
const standing = (f: FlowFulfilment) => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status)
/** Every number the slip's parcel may travel on: its own, its boxes, a re-send, or the number of the parcel it rides in. */
export function numbersOf(strip: SlipStrip): HeldNumber[] {
  const assigned = assignedNumber(strip)
  return [...new Map([...liveNumbers(strip), ...(assigned ? [assigned] : [])].map(held => [held.number, held])).values()]
}
/** Left the office, as Shopify has it: fulfilled, or a fulfilment made since its slip printed. */
const sentSince = (order: FlowOrder, slip: MorningSlip) => order.fulfillments.filter(f => standing(f) && Date.parse(f.createdAt) >= Date.parse(slip.printed_at))
const isOut = (order: FlowOrder, slip: MorningSlip) => order.fulfillmentStatus === 'FULFILLED' || sentSince(order, slip).length > 0

// --- the rules --------------------------------------------------------------------------------------------------------

export interface MorningFacts {
  now: Date
  slips: readonly MorningSlip[]
  /** Fresh from Shopify, by order id. Absent: settled and seen picked up on an earlier morning, or not read. */
  orders: ReadonlyMap<string, FlowOrder>
  /** This morning's courier answers; a number not in it (or `unknown`) was not read. */
  states: ReadonlyMap<string, Pick<Tracked, 'state'>>
  /** `tracked:picked` of the mornings before. */
  picked: ReadonlySet<string>
  /** When the page that carries a number printed. A slip from before the print queue has only its own time. */
  printed: ReadonlyMap<string, string>
  /** The couriers set up in Loupe. */
  couriers: readonly CourierId[]
}
export interface MorningFindings {
  /** R6.7 "Left without the fulfilment scan": the courier has it, the order is not fulfilled. */
  left: Parcel[]
  /** R6.7 "Fulfilled, still here": fulfilled on an earlier day, the courier does not have it. */
  here: Parcel[]
  /** R6.6 "Booked, still in office": 2 days after its slip printed, not on hold, not left. */
  still: StillHere[]
  /** Orders that left or were cancelled: their R6.6 alert is closed ("until resolved or gone"). */
  gone: number[]
  /** The next `tracked:picked`. */
  picked: string[]
  days: { day: string; value: MorningDay }[]
}

/** What this morning's reads mean. A number the courier did not answer for never makes a finding. */
export function judge({ now, slips, orders, states, picked, printed, couriers }: MorningFacts): MorningFindings {
  const today = istDay(now), seen = new Set([...picked].map(entry => entry.slice(entry.indexOf(':') + 1)))
  const at = (number: string): 'picked' | 'waiting' | null => {
    const state = seen.has(number) ? 'picked_up' : states.get(number)?.state
    return !state || state === 'unknown' ? null : state === 'booked' || state === 'cancelled' ? 'waiting' : 'picked'
  }
  const left = new Map<string, Parcel>(), here = new Map<string, Parcel>(), still: StillHere[] = [], keep: string[] = [], gone: number[] = []
  const counts = new Map<string, { picked: number; waiting: number; unread: number }>(), fresh = new Set<string>([daysBefore(today, 1)])
  const add = (list: Map<string, Parcel>, { courier, number }: HeldNumber, order: number) => list.set(number, { courier, number, orders: [...(list.get(number)?.orders ?? []), order] })
  const count = (slip: MorningSlip, courier: CourierId, state: 'picked' | 'waiting' | null) => {
    const key = `${slip.window_day}|${courier}`, sum = counts.get(key) ?? { picked: 0, waiting: 0, unread: 0 }
    sum[state ?? 'unread']++
    counts.set(key, sum)
  }
  for (const slip of slips) {
    const parcel = assignedNumber(slip.strip), order = orders.get(slip.order_id)
    if (slip.settled_at || (order && (isOut(order, slip) || cancelledOrRefunded(order)))) gone.push(slip.order_number)
    if (!parcel) continue
    const entry = entryOf(slip.order_number, parcel.number), known = picked.has(entry)
    if (!order) { count(slip, parcel.courier, known ? 'picked' : null); if (known) keep.push(entry); continue }
    const since = (held: HeldNumber) => printed.get(held.number) ?? slip.printed_at, out = isOut(order, slip), held = !out && !!heldReason(order)
    if (!out && cancelledOrRefunded(order)) continue // R5.2: it goes nowhere, and its number is cancelled
    if (out) {
      const sent = sentSince(order, slip).filter(f => daysSince(f.createdAt, today) > 0).flatMap(f => f.tracking.map(info => clean(info.number)))
      for (const one of numbersOf(slip.strip)) if (sent.includes(one.number) && at(one.number) === 'waiting' && daysSince(since(one), today) > 0) add(here, one, slip.order_number)
    } else {
      // An order's own parcel counts held or not. A held order that only rides stayed out of the box (R7.8, R7.9).
      // B3: a rider a slip took out of the box (`takenOut`) stayed in the office, as every door reads it.
      const stays = held || !!slip.strip.takenOut
      const own = liveNumbers(slip.strip), gone = (own.length ? own : stays ? [] : [parcel]).filter(one => at(one.number) === 'picked')
      for (const one of gone) add(left, one, slip.order_number)
      if (!gone.length && stays) continue
      const days = own.length ? daysSince(since(own[0]), today) : 0
      if (!gone.length && own.length && at(own[0].number) === 'waiting' && days >= STILL_DAYS) still.push({ ...own[0], order: slip.order_number, since: since(own[0]), days })
    }
    const state = at(parcel.number)
    count(slip, parcel.courier, state)
    if (state === 'picked') keep.push(entry)
    if (state && !known && slip.window_day) fresh.add(slip.window_day)
  }
  const days = [...fresh].filter(day => day < today && day >= daysBefore(today, COUNTED_DAYS)).sort().map(day => ({ day, value: { at: now.toISOString(), couriers: Object.fromEntries(couriers.flatMap(courier => {
    const sum = counts.get(`${day}|${courier}`) ?? { picked: 0, waiting: 0, unread: 0 }
    return sum.unread && !sum.picked && !sum.waiting ? [] : [[courier, { picked: sum.picked, waiting: sum.waiting }]]
  })) } }))
  const sorted = (list: Map<string, Parcel>) => [...list.values()].map(parcel => ({ ...parcel, orders: [...parcel.orders].sort((a, b) => a - b) })).sort((a, b) => a.orders[0] - b.orders[0])
  return { left: sorted(left), here: sorted(here), still: still.sort((a, b) => a.order - b.order), gone, picked: keep, days }
}

// --- the alerts -------------------------------------------------------------------------------------------------------

type DigestKind = 'left_without_scan' | 'fulfilled_still_here'
/** One message a morning for each kind (design §5, risk 7: courier status is not trusted, and a late pickup is many orders
 * at once), each order told once ever: `told` are the orders on an earlier one. Past 50 orders a second message follows.
 * The key names the batch's first order, so a second run the same morning that finds a new order still tells it. */
export function digests(kind: DigestKind, day: string, parcels: readonly Parcel[], told: ReadonlySet<number>): AlertInput[] {
  const batches: Parcel[][] = []
  for (const parcel of parcels.map(one => ({ ...one, orders: one.orders.filter(order => !told.has(order)) })).filter(one => one.orders.length)) {
    const last = batches.at(-1)
    if (last && last.flatMap(one => one.orders).length + parcel.orders.length <= ORDERS_AN_ALERT) last.push(parcel)
    else batches.push([parcel])
  }
  return batches.map(batch => {
    const orders = batch.flatMap(parcel => parcel.orders), one = orders.length === 1, who = one ? `Qimati${orders[0]}` : `${orders.length} orders`
    const by = (['DTDC', 'Delhivery'] as const).map(courier => ({ courier, parcels: batch.filter(parcel => parcel.courier === courier) })).filter(group => group.parcels.length)
    return { kind, key: `${kind}:morning:${day}:${orders[0]}`, orders, ...(kind === 'left_without_scan' ? {
      headline: `${who} left without the fulfilment scan.`,
      lines: [...by.flatMap(group => chunks(group.parcels, 6).map(part => `${group.courier}: ${part.map(parcel => `${parcel.orders.map(order => `Qimati${order}`).join(' + ')} ${parcel.number}`).join(', ')}`)),
        `The courier shows ${one ? 'it' : 'them'} picked up, but ${one ? 'it is' : 'they are'} not fulfilled. Type ${one ? 'the' : 'each'} number at the scan in Dispatch.`],
    } : {
      headline: `${who} ${one ? 'is' : 'are'} fulfilled but still here.`,
      lines: [...by.map(group => `${group.courier}: ${plural(group.parcels.length, 'parcel')} not picked up`),
        `Look for ${one ? 'it' : 'them'} in the office and hand ${one ? 'it' : 'them'} over today. If ${one ? 'it is' : 'they are'} gone, the courier is late with its scan.`],
    }) }
  })
}
/** The orders an alert of this kind already told: every order of a morning message, or the one order staff said had left
 * when Print slips asked (R3.6, key `left_without_scan:<order>`). */
export const toldOrders = (alerts: readonly { kind: AlertKind; key: string; orders: readonly number[] }[], kind: DigestKind): Set<number> =>
  new Set(alerts.filter(alert => alert.kind === kind).flatMap(alert => (alert.key.startsWith(`${kind}:morning:`) ? alert.orders : [Number(alert.key.slice(kind.length + 1))])))
/** R6.6: once per order. The line says the print day, so the age can be read from it on any later day. */
export const stillAlert = (item: StillHere): AlertInput => ({
  kind: 'still_in_office', key: `still_in_office:${item.order}`, headline: `Qimati${item.order} is booked and still in the office.`, orders: [item.order],
  lines: [`Number: ${item.courier} ${item.number}`, `Slip printed: ${new Date(item.since).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}, ${item.days} days ago`,
    'It is not on hold. Send it, hold it or cancel it, then mark this in Dispatch.'],
})

// --- 09:00: the morning check -----------------------------------------------------------------------------------------

interface Clock { clock(): number; sleep(ms: number): Promise<unknown> }
/** The couriers' answers for these numbers, inside the morning's time (`until`). Nothing here throws: a number that was
 * refused, timed out or not reached has no answer, or `unknown`. */
export async function readStates(courier: Courier, numbers: readonly string[], until: number, { clock, sleep }: Clock): Promise<Map<string, Tracked>> {
  const answers = new Map<string, Tracked>(), { size, atOnce } = CALLS[courier.id]
  const known = (number: string) => (answers.get(number)?.state ?? 'unknown') !== 'unknown'
  for (let pass = 0; pass < PASSES; pass++) {
    if (pass && !numbers.some(known)) break // the courier is down, not busy
    for (const calls of chunks(chunks(numbers.filter(number => !known(number)), size), pass ? 1 : atOnce)) {
      if (pass) await sleep(PAUSE_MS)
      if (clock() >= until) return answers
      for (const answer of await Promise.all(calls.map(part => courier.track(part).catch(() => new Map<string, Tracked>())))) for (const [number, tracked] of answer) answers.set(number, tracked)
    }
  }
  return answers
}

export interface MorningDeps extends Partial<Clock> {
  /** Every row with a number that is not settled, or settled since `since`. */
  slips(since: string): Promise<MorningSlip[]>
  orders(ids: readonly string[]): Promise<FlowOrder[]>
  /** When the page that booked each of these numbers printed. */
  printed(numbers: readonly string[]): Promise<Map<string, string>>
  couriers: Couriers
  /** One `order_flow_state` value, or null. */
  state(key: string): Promise<unknown>
  save(key: string, value: unknown): Promise<void>
  /** Every alert of the two morning messages' kinds raised since `since` (older orders are not read any more). */
  told(since: string): Promise<{ kind: AlertKind; key: string; orders: number[] }[]>
  alert(input: AlertInput): Promise<'raised' | 'already' | 'failed'>
  /** The open R6.6 alerts. */
  stillOpen(): Promise<{ id: string; orders: number[] }[]>
  close(alertId: string): Promise<void>
  record(event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
export const MORNING_ACTOR = 'morning-check'
export interface MorningOutcome {
  day: string; slips: number; asked: number; later: number; left: number; here: number; still: number; closed: number; days: string[]
  alerts: Record<'raised' | 'already' | 'failed', number>
  /** Per courier: how many numbers were asked, and how often each status word came back. */
  read: Partial<Record<CourierId, { asked: number; words: Record<string, number> }>>
}

/** R6.6, R6.7. Safe to run twice: every alert has a key, and the rows it writes are counted again from the same facts. */
export async function morningCheck(now: Date, deps: MorningDeps): Promise<MorningOutcome> {
  const { clock = Date.now, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = deps
  const today = istDay(now), couriers = Object.values(deps.couriers)
  // A window day is complete from here on: its orders were placed, and so settled, after the day before it began.
  const since = new Date(`${daysBefore(today, COUNTED_DAYS + 1)}T00:00:00+05:30`).toISOString()
  const [rows, stored] = await Promise.all([deps.slips(since), deps.state(PICKED_KEY)])
  const slips = [...rows].sort((a, b) => Date.parse(b.printed_at) - Date.parse(a.printed_at))
  const parcels = (stored as { parcels?: unknown } | null)?.parcels, picked = new Set(Array.isArray(parcels) ? parcels.map(String) : [])
  const open = slips.filter(slip => { const parcel = assignedNumber(slip.strip); return !!parcel && (!slip.settled_at || !picked.has(entryOf(slip.order_number, parcel.number))) })
  const asked = open.slice(0, ORDERS_A_MORNING)
  const orders = new Map((await deps.orders(asked.map(slip => slip.order_id))).map(order => [order.id, order]))
  const seen = new Set([...picked].map(entry => entry.slice(entry.indexOf(':') + 1))), wanted = new Map<string, CourierId>()
  for (const slip of asked) {
    const order = orders.get(slip.order_id)
    if (order && (isOut(order, slip) || !cancelledOrRefunded(order))) for (const { courier, number } of numbersOf(slip.strip)) if (!seen.has(number)) wanted.set(number, courier)
  }
  const until = clock() + READ_MS, read: MorningOutcome['read'] = {}, states = new Map<string, Tracked>()
  await Promise.all(couriers.map(async courier => {
    const numbers = [...wanted].filter(([, id]) => id === courier.id).map(([number]) => number), words: Record<string, number> = {}
    for (const [number, tracked] of await readStates(courier, numbers, until, { clock, sleep })) { states.set(number, tracked); const word = tracked.raw.split(':')[0]; words[word] = (words[word] ?? 0) + 1 }
    read[courier.id] = { asked: numbers.length, words }
  }))
  const found = judge({ now, slips, orders, states, picked, printed: await deps.printed([...wanted.keys()]), couriers: couriers.map(courier => courier.id) })
  const before = await deps.told(since), alerts = { raised: 0, already: 0, failed: 0 }
  for (const input of [...digests('left_without_scan', today, found.left, toldOrders(before, 'left_without_scan')), ...digests('fulfilled_still_here', today, found.here, toldOrders(before, 'fulfilled_still_here')), ...found.still.map(stillAlert)]) alerts[await deps.alert(input)]++
  // R6.6: "until resolved or gone". Gone is closed here; resolved is the owner's button.
  const gone = (await deps.stillOpen()).filter(alert => alert.orders.some(order => found.gone.includes(order)))
  for (const alert of gone) await deps.close(alert.id)
  await deps.save(PICKED_KEY, { parcels: found.picked })
  for (const { day, value } of found.days) await deps.save(morningKey(day), value)
  const size = (list: readonly Parcel[]) => list.flatMap(parcel => parcel.orders).length
  const outcome: MorningOutcome = { day: today, slips: slips.length, asked: asked.length, later: open.length - asked.length, left: size(found.left), here: size(found.here), still: found.still.length, closed: gone.length, days: found.days.map(item => item.day), alerts, read }
  await deps.record('order_flow.morning_check', { ...outcome }, MORNING_ACTOR)
  return outcome
}

// --- 12:00: the Delhivery pickup --------------------------------------------------------------------------------------

/** R6.8: "by 12:00". */
export const PICKUP_BY = 12 * 60
/** A Delhivery parcel booked today: its number and the order whose slip carries it. */
export interface BookedToday { order: number; number: string }
/** D216: a Delhivery parcel Loupe booked, with the IST day the page that booked it printed. */
export interface BookedOn extends BookedToday { day: string }
/** Of the numbers pages booked (number → the IST day its page printed), the Delhivery ones their slips still carry (one
 * cancelled since needs no pickup). */
export const bookedOn = (numbers: ReadonlyMap<string, string>, slips: readonly Pick<MorningSlip, 'order_number' | 'strip'>[]): BookedOn[] =>
  slips.flatMap(slip => numbersOf(slip.strip).filter(held => held.courier === 'Delhivery' && numbers.has(held.number)).map(held => ({ order: slip.order_number, number: held.number, day: numbers.get(held.number)! })))
/** D216: what Delhivery answers once a parcel left the office (it has it, delivered it, sent it back, or it is cancelled).
 * Manifested or Not Picked ('booked'), or a number the answer leaves out: still in the office (a missing pickup strands
 * parcels, an extra one costs a visit). A read that failed counts nothing: the store's `waiting` throws TRACK. */
const GONE: ReadonlySet<Tracked['state']> = new Set(['picked_up', 'delivered', 'returned', 'cancelled'])
export const stillHere = (parcels: readonly BookedOn[], states: ReadonlyMap<string, Pick<Tracked, 'state'>>): BookedOn[] => parcels.filter(parcel => !GONE.has(states.get(parcel.number)?.state ?? 'unknown'))
/** D216: the parcels a pickup is for were booked in the last week; an older one is R6.6's alert. */
export const WAIT_DAYS = 7
export interface PickupDeps {
  /** `DELHIVERY_BOOKING`: off, Loupe books nothing with Delhivery and no pickup is due. */
  booking: boolean
  booked(day: string): Promise<BookedToday[]>
  /** D216, present with DELHIVERY_PICKUP on: the Delhivery parcels booked from `from` to `to` (IST days) still in the
   * office (`stillHere`); throws a CourierError TRACK when Delhivery's track could not be read. Absent: the manual button's
   * check of today's bookings. */
  waiting?(from: string, to: string): Promise<BookedOn[]>
  /** D216 (re-check C), with `waiting`: the morning rescue (`ensurePickup`), run before today's id is read, so a pickup the
   * rescue books in the same minute is never alerted about. */
  rescue?(now: Date): Promise<unknown>
  state(key: string): Promise<unknown>
  alert: MorningDeps['alert']
}
/** R6.8: by 12:00 the parcels that wait need a pickup today → one alert to the owner's bot, once a day. The manual button:
 * Delhivery parcels booked today and no mark. D216 (`waiting`): see `waitingCheck`. */
export async function pickupCheck(now: Date, deps: PickupDeps): Promise<Record<string, unknown>> {
  const day = istDay(now)
  if (!deps.booking) return { day, skipped: 'Delhivery booking is off' }
  if (istMinutes(now) < PICKUP_BY - 5) return { day, skipped: 'before 12:00 IST' } // a few minutes' slack: the cron fires once a day
  if (deps.waiting) return waitingCheck(now, day, deps.waiting, deps)
  const booked = await deps.booked(day), parcels = new Set(booked.map(parcel => parcel.number)).size
  if (!parcels) return { day, parcels: 0 }
  if (await deps.state(pickupKey(day))) return { day, parcels, marked: true }
  const alert = await deps.alert({ kind: 'no_pickup', key: `no_pickup:${day}`, headline: 'No Delhivery pickup is marked for today.', orders: [...new Set(booked.map(parcel => parcel.order))].sort((a, b) => a - b),
    lines: [`Delhivery: ${plural(parcels, 'parcel')} booked today`, 'Book the pickup on Delhivery One, then press Delhivery pickup booked today on Print slips.'] })
  return { day, parcels, marked: false, alert }
}
/** D216, DELHIVERY_PICKUP on: on a pickup day (review 2: never a Sunday, Saturday's parcels wait for Monday) with no pickup
 * stored for today (after the rescue has had its turn, re-check C), parcels of earlier days still in the office → the alert;
 * today's own parcels go with the next day's pickup. A failed track read alerts too: Loupe cannot tell what waits. */
async function waitingCheck(now: Date, day: string, waiting: NonNullable<PickupDeps['waiting']>, deps: PickupDeps): Promise<Record<string, unknown>> {
  if (!pickupDay(day)) return { day, skipped: 'no Delhivery pickup is due today' }
  if (deps.rescue) await deps.rescue(now).catch(() => null) // its own failures are its alerts; the check reads on regardless
  if (await deps.state(pickupKey(day))) return { day, marked: true }
  const key = `no_pickup:${day}`, headline = 'No Delhivery pickup is booked for today.'
  let booked: BookedOn[]
  try { booked = await waiting(daysBefore(day, WAIT_DAYS), daysBefore(day, 1)) } catch (cause) {
    if (!isTrack(cause)) throw cause
    return { day, track: 'failed', alert: await deps.alert({ kind: 'no_pickup', key, headline,
      lines: ['Delhivery\'s tracking did not answer, so Loupe could not see which parcels wait.', 'If Delhivery parcels wait in the office, book a pickup for today on Delhivery One before 2 pm.'] }) }
  }
  const parcels = new Set(booked.map(parcel => parcel.number)).size
  if (!parcels) return { day, parcels: 0 }
  const orders = [...new Set(booked.map(parcel => parcel.order))].sort((a, b) => a - b)
  const alert = await deps.alert({ kind: 'no_pickup', key, headline, orders, lines: [`Delhivery: ${plural(parcels, 'parcel')} ${parcels === 1 ? 'waits' : 'wait'} in the office`, 'Book a pickup for today on Delhivery One before 2 pm.'] })
  return { day, parcels, marked: false, alert }
}

// --- D216: the Delhivery pickups Loupe books ----------------------------------------------------------------------------

/** The day a pickup is asked for: the next one, Sunday skipping to Monday. */
export function nextWorkingDay(day: string): string {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS)
  return new Date(next.getTime() + (next.getUTCDay() === 0 ? DAY_MS : 0)).toISOString().slice(0, 10)
}
/** A day Delhivery picks up on: the next working day of the day before (every day but Sunday). */
const pickupDay = (day: string): boolean => nextWorkingDay(daysBefore(day, 1)) === day
/** A read of Delhivery's track that failed (the store's `waiting` throws it): nothing is counted from it. */
const isTrack = (cause: unknown): boolean => cause instanceof CourierError && cause.code === 'TRACK'
/** Lead's ruling (review 4, 5): the next working day's pickup is asked for from the 16:30 run (16:30, 17:00); a few minutes'
 * slack for the cron's clock, the 16:00 run stays out. */
export const EVENING_FROM = 16 * 60 + 25
/** The morning rescue: the runs from 08:30 up to and including 13:00 (Delhivery takes a same-day request until 14:00). */
export const RESCUE_FROM = 8 * 60 + 25
export const RESCUE_UNTIL = 13 * 60 + 5
export const PICKUP_ACTOR = 'delhivery-pickup'
/** Final look 1: the minutes the 12:00 check owns (its cron and the wallet job's 12:00 run fire together). The wallet job asks
 * no rescue in them; the check runs its own (`check`). */
const CHECK_FROM = PICKUP_BY - 5, CHECK_UNTIL = PICKUP_BY + 5
/** The day `ensurePickup` asks for at this moment: from the 16:30 run the next working day's; on a pickup day from 08:30 up
 * to and including 13:00 today's (in the 12:00 minutes only for the check); otherwise none. */
export function pickupAskedFor(now: Date, check = false): string | null {
  const today = istDay(now), minutes = istMinutes(now)
  if (minutes >= EVENING_FROM) return nextWorkingDay(today)
  return minutes >= RESCUE_FROM && minutes <= RESCUE_UNTIL && pickupDay(today) && (check || minutes < CHECK_FROM || minutes >= CHECK_UNTIL) ? today : null
}
const dayLabel = (day: string) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
export interface PickupRequestDeps extends Pick<PickupMarkDeps, 'state' | 'saveOnce' | 'record'> {
  waiting: NonNullable<PickupDeps['waiting']>
  /** Delhivery's pickup request for that day and parcel count (`DelhiveryCourier.pickup`); throws a CourierError. */
  request(day: string, count: number): Promise<PickupAnswer>
  alert: MorningDeps['alert']
}
/** D216 (owner, 16 Dec: parcels booked on a day are collected the next working day), run by the wallet cron every half hour,
 * 08:30 to 17:00 IST, as the lead ruled after the review:
 * - from the 16:30 run (16:30, 17:00): the next working day's pickup at 14:00, for every Delhivery parcel then in the office
 *   and not shown picked up; before 16:30 nothing is asked for tomorrow, so the count is the day's whole;
 * - the morning rescue, on a pickup day, from 08:30 up to and including 13:00: earlier days' parcels still wait and today has
 *   no pickup id (the evening request was refused or never ran) → today's 14:00 pickup. The only time today is asked for.
 *   In the 12:00 minutes only when the 12:00 check calls it (`check`), so the two jobs never both send today's request.
 * An id is stored under `pickup:delhivery:<day>` only for the day Delhivery's answer names, and never asked again for a day
 * that has one. A failed track read counts nothing (TRACK). Every failure is one alert a day per reason, asked again at the
 * next run (Delhivery answers a repeat with the same pickup). */
export async function ensurePickup(now: Date, deps: PickupRequestDeps, { check = false }: { check?: boolean } = {}): Promise<Record<string, unknown>> {
  const today = istDay(now), minutes = istMinutes(now), day = pickupAskedFor(now, check)
  if (!day) return { day: today, skipped: minutes >= CHECK_FROM && minutes < CHECK_UNTIL && pickupDay(today) ? 'the 12:00 check asks for today at this minute' : 'no pickup is asked for at this hour' }
  const evening = day !== today, when = dayLabel(day)
  if (await deps.state(pickupKey(day))) return { day, stored: true }
  const next = evening
    // Review 2 (B): the rescue runs on the asked day itself, Monday after a Saturday evening.
    ? `Loupe asks ${minutes < 16 * 60 + 55 ? 'again at 5 pm, and ' : ''}on ${when} from 8:30 am for a same-day pickup if they still wait.`
    : (minutes < 12 * 60 + 55 ? 'Loupe asks again every 30 minutes until 1 pm; after that, book it on Delhivery One before 2 pm.' : 'Book it on Delhivery One before 2 pm.')
  const failed = async (code: string, headline: string, lines: string[], orders: number[] = [], parcels?: number) => {
    const counted = parcels === undefined ? {} : { parcels }
    await deps.record('pickup.failed', { courier: 'Delhivery', day, code, ...counted }, PICKUP_ACTOR)
    return { day, ...counted, failed: code, alert: await deps.alert({ kind: 'no_pickup', key: `no_pickup:request:${today}:${day}:${code}`, headline, lines, orders }) } // review 2 (A): per asked day
  }
  let all: BookedOn[]
  // The rescue counts earlier days' parcels only: today's own go with tomorrow's pickup.
  try { all = await deps.waiting(daysBefore(today, WAIT_DAYS), evening ? today : daysBefore(today, 1)) } catch (cause) {
    if (!isTrack(cause)) throw cause
    return failed('TRACK', `The Delhivery pickup for ${when} is not booked: Delhivery's tracking did not answer.`, [(cause as Error).message.slice(0, 200), next])
  }
  const count = new Set(all.map(parcel => parcel.number)).size
  if (!count) return { day, parcels: 0 }
  const orders = [...new Set(all.map(parcel => parcel.order))].sort((a, b) => a - b), waiting = `Delhivery: ${plural(count, 'parcel')} ${count === 1 ? 'waits' : 'wait'} for it.`
  let answer: PickupAnswer
  try { answer = await deps.request(day, count) } catch (cause) {
    const code = cause instanceof CourierError && cause.code ? cause.code : 'ERROR', reason = (cause instanceof Error ? cause.message : 'No answer.').slice(0, 200)
    return code === 'WALLET'
      ? failed(code, `Delhivery refused the pickup for ${when}: the wallet is too low.`, [reason, waiting, `Top up the Delhivery wallet. ${next}`], orders, count)
      : failed(code, `The Delhivery pickup for ${when} is not booked yet.`, [reason, waiting, next], orders, count)
  }
  if (answer.day !== day) {
    const said = /^\d{4}-\d{2}-\d{2}$/.test(answer.day) ? dayLabel(answer.day) : answer.day || 'a day it did not name'
    return failed('MOVED', `Delhivery put pickup ${answer.id} on ${said}, not ${when}.`, [waiting, `Check the pickup on Delhivery One. ${next}`], orders, count)
  }
  const mark: PickupMark = { by: PICKUP_ACTOR, at: now.toISOString(), id: answer.id, count }
  const saved = await deps.saveOnce(pickupKey(day), mark)
  await deps.record('pickup.requested', { courier: 'Delhivery', day, id: answer.id, parcels: count, existed: answer.existed, saved }, PICKUP_ACTOR)
  return { day, parcels: count, id: answer.id, existed: answer.existed }
}

export interface PickupMarkDeps {
  state(key: string): Promise<unknown>
  /** Inserts the value unless the key has one; true when this call wrote it. */
  saveOnce(key: string, value: unknown): Promise<boolean>
  record: MorningDeps['record']
}
/** "Delhivery pickup booked today": who and when, once; a second press says who was first. Throws a sentence for the screen. */
export async function markPickup(day: string, by: string, now: Date, deps: PickupMarkDeps): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || daysBefore(day, 0) !== day || day > istDay(now)) throw new Error('Reload Print slips and try again.')
  const mark: PickupMark = { by, at: now.toISOString() }
  if (await deps.saveOnce(pickupKey(day), mark)) {
    await deps.record('pickup.marked', { courier: 'Delhivery', day }, by)
    return 'Marked: the Delhivery pickup is booked.'
  }
  const first = (await deps.state(pickupKey(day))) as PickupMark | null
  return `Already marked${first ? ` by ${first.by} at ${istClock(new Date(first.at))} IST` : ''}.`
}
/** What the Print slips bar shows: today's Delhivery parcels, and the mark when there is one. */
export interface PickupToday { day: string; parcels: number; mark: PickupMark | null }
