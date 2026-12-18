import { retryableMark } from '@/lib/slips/progress'
import { personKey } from '@/lib/slips/club'
import { customers, holdReason, isHeld, num, PAID, type HoldFacts } from '@/lib/slips/plan'
import type { SlipCarrier, SlipOrder, SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import type { AlertRow } from './alerts'
import type { NumberCancel } from './cancels'
import { istDay, windowDay } from './day'
import { guardStops, pickupWords, unitName } from './owner-stop'
import { assignedNumber, type HeldNumber } from './numbers'
import type { SlipPage } from './pages'
import { TOP_LINE, type AlertChannel, type AlertKind, type PageKind } from './types'

/**
 * Dispatch's read side (D196, package F): the day summary (R8, R5.7), the hand list (R6.4) and the red lists. Pure: the
 * clock is passed in; `dispatch-views.ts` reads the rows and calls these. Counts are orders, never parcels or boxes.
 */

/** The company an order handed over at the office is fulfilled with, with no number (R6.5). */
export const BY_HAND = 'By hand' as const
/** The watcher stamps `watch:cursor` at every tick that went through (package E). Older than this, or missing, and
 * Dispatch shows it red: a stopped cron must be seen (hard rule 5). Lead, 7 Dec: 10 minutes. */
export const WATCH_STALE_MS = 10 * 60_000
/** A print request that claimed a page and died: its claim is taken back after 5 minutes (`slip_claim_due`). */
const STALE_CLAIM_MS = 5 * 60_000

/**
 * R8.1 for one window day (design 2.10, amended for F). Every order placed in the window is in exactly one place, and the
 * places add up to `orders`, first match wins: `cancelled`, `byHand`, `held` (a hold, or not fully paid: R1.3),
 * `needAddress`, `red.booking`, `red.address`, `waiting` (not printed yet), its courier (`dtdc.x + dtdc.d + dtdc.roll`,
 * `delhivery.booked + delhivery.notBooked`, `indiaPost`, `tirupati`, `international`) or `noCourier`. A fulfilled order
 * goes straight to its courier (never under held, red or waiting). Within DTDC, `booked + notBooked` and
 * `fulfilled + notFulfilled` count the same orders again. `red.mark` (R5.7) and `resent` (R5.6) are not places:
 * `red.mark` orders are also counted under their courier; `resent` counts the re-sends printed in the window.
 * `complete` false: the window holds more than Shopify's three pages of 50, so the counts are short.
 * For the Day screen: `fulfilled` is every order that left, By hand included; `sent` the fulfilled ones of each courier
 * place; `left` the orders at a courier still to send, by who sends them: the scan at the table, or a number typed on the
 * hand list; `needAddressOrders` and `names` are order names, so the screen can say which.
 */
export interface DaySummary {
  stopped?: string[]
  day: string; watchLastRun: string | null; watchStale: boolean; orders: number; complete: boolean
  dtdc: { outsideX?: number; booked: number; notBooked: number; x: number; d: number; roll: number; fulfilled: number; notFulfilled: number; pickedUp: PickedUp | null }
  /** `pickedUp` and `pickupToday` are the courier checks' answers (package J, `order_flow_state`): null while there is none. */
  delhivery: { booked: number; notBooked: number; pickedUp: PickedUp | null; fulfilled: number; notFulfilled: number; pickupToday: boolean | null }
  indiaPost: number; tirupati: number; international: number; byHand: number; noCourier: number
  held: number; needAddress: number; waiting: number; cancelled: number
  red: { booking: number; address: number; mark: number }; resent: number
  fulfilled: number; sent: Record<SentPlace, number>; left: { scan: number; type: number }; needAddressOrders: string[]; names: string[]
}
/** What the morning check found for one courier's parcels of the day (R6.7): orders, not parcels; `at`, when it asked. */
export interface PickedUp { picked: number; waiting: number; at: string }
const count = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
/** One courier's counts from package J's `morning:<day>` row (`{ at, couriers: { DTDC?: { picked, waiting }, … } }`), or null when the row has none (or something that is not two counts). */
export function pickedOf(value: unknown, courier: 'DTDC' | 'Delhivery'): PickedUp | null {
  const row = (value ?? {}) as { at?: unknown; couriers?: Record<string, { picked?: unknown; waiting?: unknown } | undefined> }
  const one = row.couriers?.[courier]
  return typeof row.at === 'string' && one && count(one.picked) && count(one.waiting) ? { picked: one.picked, waiting: one.waiting, at: row.at } : null
}
export type SentPlace = 'x' | 'd' | 'roll' | 'delhivery' | 'indiaPost' | 'tirupati' | 'international' | 'noCourier'
export type HandCourier = 'D tracking' | 'Tirupati' | 'India Post' | 'International' | 'Roll sticker' | 'Delhivery' | 'DTDC'
/** R6.4: one parcel that left (or leaves) without a number Loupe booked; staff type its number or mark it By hand. The
 * row is its carrying order. Of the orders its slip put in the parcel: `travelsWith` are In progress and go with it;
 * `waiting` are not held but not In progress yet (a lifted hold before its "Hold -> In progress" page printed): the row
 * goes without them and they get the same number later, as rows of their own; `held` are held now and never go until
 * staff lift the hold; `cancelled` (H4c) are cancelled and their parcel has not left: their items are in this box, shown as
 * the held ones are, with "Cancelled: take its items out of this parcel.". `inProgress` false: the hand list refuses the row until it is In progress (R7.12). `byHand`: the
 * row offers By hand (D-series only, R6.5). `DTDC` is a
 * DTDC slip printed without a number before the print queue (D184). */
export interface HandRow { orderId: string; orderName: string; courier: HandCourier; windowDay: string; ageDays: number; travelsWith: string[]; waiting: string[]; held: string[]; cancelled: string[]; inProgress: boolean; byHand: boolean }
/** R6.5, the owner: a hand-over happens only for nearby orders, which are D-series. Every other row types its number. */
export const BY_HAND_ONLY_D = 'By hand is only for nearby D parcels. Type its number instead.'
export const handOverAllowed = (strip: SlipStrip): boolean => handCourier(strip) === 'D tracking'
export type RedRowKind = 'booking' | 'check' | 'answer_lost' | 'question' | 'mark' | 'cancel' | 'address' | 'different_address' | AlertKind
export interface ChannelView { channel: AlertChannel; state: 'waiting' | 'sent' | 'held' | 'off' | 'failed'; note: string | null }
/** Every red source in one list. `channels`: for an alert, whether each channel reached its people (off and failed say why). */
export interface RedRow {
  kind: RedRowKind; orderName: string; since: string; reason: string; lines?: string[]
  pageId?: string; alertId?: string; channels?: ChannelView[]; actions: ('retry' | 'roll' | 'answer' | 'resolve')[]
}

// --- what the functions read ------------------------------------------------------------------------------------------

/** A window-day order as Shopify has it now: what the hold rule reads, whether it has an address, and what says it was
 * cancelled, refunded or sent. No lines: the summary counts orders. */
export interface DayOrder extends HoldFacts {
  id: string; name: string; createdAt: string; financialStatus: string; cancelledAt: string | null; shippingAddress: { address1: string | null } | null
  fulfillments: { status: string; tracking: { company: string | null; number: string | null }[] }[]
}
export type DaySlip = Pick<SlipPrintRow, 'order_id' | 'order_number' | 'order_name' | 'mark' | 'strip' | 'progress'> & Partial<Pick<SlipPrintRow, 'progress_error' | 'printed_at'>>
export type DayPage = Pick<SlipPage, 'order_id' | 'kind' | 'state' | 'claimed_at'>

/** The kinds of page that replace an order's slip, and the states of a page not out yet: an order with one is not ready
 * to leave on the paper it has. */
export const FIRST_PAGES: readonly PageKind[] = ['slip', 'released', 'address', 'club', 'courier']
export const WAITING_STATES: readonly string[] = ['queued', 'working', 'red', 'question']
/** H4 (lead): the pages the hand list and By hand wait for. Not `club`: the one the watcher sends a parcel's new carrier
 * by hand only reprints what F's rule reads already, and By hand's own lines say what to take out. */
export const HAND_WAITS: readonly PageKind[] = FIRST_PAGES.filter(kind => kind !== 'club')
const FIRST: ReadonlySet<PageKind> = new Set(FIRST_PAGES), WAITING = WAITING_STATES
const stale = (page: Pick<DayPage, 'state' | 'claimed_at'>, now: Date) => page.state === 'working' && now.getTime() - Date.parse(page.claimed_at ?? '') > STALE_CLAIM_MS
const held = (o: HoldFacts & { financialStatus: string }) => !!holdReason(o) || !PAID.has(o.financialStatus)
const inProgress = (o: Pick<HoldFacts, 'fulfillmentOrders'>) => o.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')
/** R5.2 treats a refund like a cancel: "Cancelled, do not send". */
export const cancelledOrRefunded = (o: { cancelledAt?: string | null; financialStatus: string }) => !!o.cancelledAt || o.financialStatus === 'REFUNDED' || o.financialStatus === 'VOIDED'
/** ASK 1 (lead), one rule at every reader (the hand list, By hand, B's paper, the watcher): a cancelled, refunded or voided
 * order is read as one that may not travel only while its parcel has not left: not fulfilled in whole or in part, and no
 * fulfilment standing (B's read carries no fulfilments; its fulfilment status says it). One whose parcel left hands
 * nothing over: the orders of it still open stay rows of their own. */
export const cancelledUnsent = (o: { cancelledAt?: string | null; financialStatus: string; fulfillmentStatus: string; fulfillments?: readonly { status: string }[] }) =>
  cancelledOrRefunded(o) && !['FULFILLED', 'PARTIALLY_FULFILLED'].includes(o.fulfillmentStatus) && !(o.fulfillments ?? []).some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status))
/** Print slips' open orders (`OPEN_QUERY`): not cancelled, not archived, not fulfilled. */
export const openOrder = (o: { cancelledAt?: string | null; closed?: boolean; fulfillmentStatus: string }) => !o.cancelledAt && !o.closed && o.fulfillmentStatus !== 'FULFILLED'
/** A DTDC X or Delhivery slip whose number was cancelled (an address or courier change, a hold) before its new slip
 * printed: that paper must not leave (B's `flow_request_cancel` empties `tracking.number` and keeps the old one). */
export const numberCancelled = (strip: SlipStrip): boolean => !strip.tracking?.number && !strip.dTracking && !strip.roll && !strip.ridesOn
  && (strip.tracking?.cancelled?.length ?? 0) > 0 && (strip.carrier === 'DTDC' || strip.carrier === 'Delhivery')
const byOrder = <T extends { order_id: string }>(rows: readonly T[]) => {
  const map = new Map<string, T[]>()
  for (const row of rows) map.set(row.order_id, [...(map.get(row.order_id) ?? []), row])
  return map
}
/** Paper a parcel can be packed from: a first page printed (a HOLD slip is not one), or, for a row printed before the
 * print queue (no first page), a mark that is not a hold. */
function packable(slip: Pick<DaySlip, 'mark'>, first: readonly DayPage[]): boolean {
  if (slip.mark === 'BASELINE') return false
  return first.length ? first.some(page => page.state === 'printed' && (page.kind !== 'slip' || !isHeld(slip.mark))) : !isHeld(slip.mark)
}

// --- the day summary --------------------------------------------------------------------------------------------------

type CourierPlace = { place: 'dtdc'; series: 'x' | 'd' | 'roll'; booked: boolean } | { place: 'delhivery'; booked: boolean } | { place: 'indiaPost' | 'tirupati' | 'international' }
type OtherPlace = { place: 'cancelled' | 'byHand' | 'held' | 'needAddress' | 'redBooking' | 'redAddress' | 'waiting' | 'noCourier' }
export type Placed = (CourierPlace | OtherPlace | { place: 'stopped'; line: string }) & { fulfilled?: boolean; markFailed?: boolean }

/** The courier the slip sent the parcel by. A rider counts under its parcel's courier as booked; a D number booked before
 * D186 is D series; null when the slip names none (Need Address, rows before D162 without a number). */
export function slipCourier(strip: SlipStrip): CourierPlace | null {
  if (strip.ridesOn) return strip.ridesOn.courier === 'Delhivery' ? { place: 'delhivery', booked: true } : { place: 'dtdc', series: 'x', booked: true }
  if (strip.roll) return { place: 'dtdc', series: 'roll', booked: false }
  const number = strip.tracking?.number ?? ''
  if (strip.dTracking || /^D/.test(number)) return { place: 'dtdc', series: 'd', booked: !!number }
  switch (number ? (strip.tracking?.courier ?? 'DTDC') : strip.carrier) {
    case 'DTDC': return { place: 'dtdc', series: 'x', booked: !!number }
    case 'Delhivery': return { place: 'delhivery', booked: !!number }
    case 'Speed Post': return { place: 'indiaPost' }
    case 'Tirupati': return { place: 'tirupati' }
    case 'International': return { place: 'international' }
    default: return null
  }
}
/** An order fulfilled without a slip from Loupe: the courier Shopify's fulfilment names. */
function companyCourier(sent: DayOrder['fulfillments']): CourierPlace | null {
  const info = sent.flatMap(item => item.tracking).find(item => item.company)
  switch (info?.company) {
    case 'DTDC': return { place: 'dtdc', series: /^D/.test(info.number ?? '') ? 'd' : 'x', booked: /^X/.test(info.number ?? '') }
    case 'Delhivery': return { place: 'delhivery', booked: true }
    case 'India Post': return { place: 'indiaPost' }
    case 'Tirupati Courier': return { place: 'tirupati' }
    default: return null
  }
}

export type MemberFacts = HoldFacts & { financialStatus: string; cancelledAt?: string | null; fulfillments?: readonly unknown[] }
export function memberWarnings(members: readonly number[], orders: ReadonlyMap<number, MemberFacts>): string[] {
  return members.flatMap(n => {
    const order = orders.get(n), prefix = `Qimati${n}: `
    if (!order) return []
    if (order.cancelledAt) return [prefix + 'cancelled in Shopify, take its pieces out']
    if (order.fulfillmentStatus === 'FULFILLED') return [prefix + 'already fulfilled']
    return [holdReason(order) && 'on hold', !PAID.has(order.financialStatus) && 'not fully paid',
      order.fulfillmentStatus === 'PARTIALLY_FULFILLED' && 'partly fulfilled'].filter(Boolean).map(word => prefix + word)
  })
}

export function stopLine(slip: DaySlip, orders?: ReadonlyMap<number, MemberFacts>): string | null {
  const stop = guardStops() && slip.strip.ownerCancel
  if (!stop) return null
  const carrier = stop.parcel ?? slip.order_number, members = slip.strip.ownerMembers ?? [carrier]
  const name = unitName(carrier, members)
  const instruction = stop.pickedUp ? pickupWords(carrier) + (members.length > 1 ? '\n' + name : '')
    : `${name} · DTDC booking cancelled (${stop.note}). Fulfil outside Loupe. Ask the owner.`
  const unread = orders ? members.filter(n => {
    const member = orders.get(n)
    return !member || member.fulfillmentOrders.length >= 10 || (member.fulfillments?.length ?? 0) >= 10
  }) : []
  return [instruction, ...(orders ? memberWarnings(members, orders) : []), ...unread.map(n => `Qimati${n}: could not be read. Ask the owner.`)].join('\n')
}

/** The one place of an order (see `DaySummary`); first match wins. `handed`: Loupe's own By hand record (R6.5). */
export function placeOf(o: DayOrder, slip: DaySlip | undefined, pages: readonly DayPage[], handed: boolean, now: Date): Placed {
  const stopped = slip && guardStops() && slip.strip.ownerCancel
  if (o.cancelledAt || (!stopped && cancelledOrRefunded(o))) return { place: 'cancelled' }
  const sent = o.fulfillments.filter(item => item.status !== 'CANCELLED' && (!stopped || !['ERROR', 'FAILURE'].includes(item.status)))
  const printed = slip && slip.mark !== 'BASELINE' ? slip : undefined
  if ((!stopped && sent.length) || o.fulfillmentStatus === 'FULFILLED') {
    if (handed || sent.some(item => item.tracking.some(info => info.company === BY_HAND))) return { place: 'byHand' }
    const courier = (stopped ? null : printed && slipCourier(printed.strip)) ?? companyCourier(sent)
    if (stopped && courier?.place === 'dtdc') return { ...courier, booked: false, fulfilled: true }
    return { ...(courier ?? { place: 'noCourier' }), fulfilled: true }
  }
  if (stopped) return { place: 'stopped', line: stopLine(slip, new Map([[slip.order_number, o]]))! }
  if (held(o)) return { place: 'held' }
  if (!o.shippingAddress?.address1) return { place: 'needAddress' }
  const first = pages.filter(page => FIRST.has(page.kind))
  const waiting = first.filter(page => WAITING.includes(page.state))
  if (waiting.some(page => page.state === 'red' || page.state === 'question' || stale(page, now))) return { place: 'redBooking' }
  // R5.1: until the new page is out the order shows red.
  if (waiting.some(page => page.kind === 'address')) return { place: 'redAddress' }
  if (waiting.length || !printed || !packable(printed, first)) return { place: 'waiting' }
  // R5.7, as the red list sees it: the mark failed at print and the order is still not In progress now.
  return { ...(slipCourier(printed.strip) ?? { place: 'noCourier' }), fulfilled: false, markFailed: printed.progress === 'failed' && !inProgress(o) }
}

export interface DayFacts {
  day: string; orders: readonly DayOrder[]; slips: readonly DaySlip[]; pages: readonly DayPage[]
  openStops?: readonly DaySlip[]
  otherMembers?: ReadonlyMap<number, MemberFacts>
  /** Orders Loupe fulfilled By hand (its dispatch rows). */
  handed: ReadonlySet<string>; resent: number; watchAt: string | null; complete: boolean; now: Date
  /** Package J's answers for the day, when it has any. */
  picked?: { dtdc: PickedUp | null; delhivery: PickedUp | null }; pickupToday?: boolean
}
/** The scan takes a live X or Delhivery number (R7.1), a rider's too; every other parcel at a courier is numbered by hand. */
const scanSends = (p: Placed) => (p.place === 'dtdc' ? p.series === 'x' && p.booked : p.place === 'delhivery' && p.booked)
export function daySummaryOf(facts: DayFacts): DaySummary {
  const watchAge = facts.now.getTime() - Date.parse(facts.watchAt ?? '')
  const s: DaySummary = {
    day: facts.day, watchLastRun: facts.watchAt, watchStale: !(watchAge <= WATCH_STALE_MS), orders: 0, complete: facts.complete,
    dtdc: { booked: 0, notBooked: 0, x: 0, d: 0, roll: 0, fulfilled: 0, notFulfilled: 0, pickedUp: facts.picked?.dtdc ?? null },
    delhivery: { booked: 0, notBooked: 0, pickedUp: facts.picked?.delhivery ?? null, fulfilled: 0, notFulfilled: 0, pickupToday: facts.pickupToday ?? null },
    indiaPost: 0, tirupati: 0, international: 0, byHand: 0, noCourier: 0, held: 0, needAddress: 0, waiting: 0, cancelled: 0,
    red: { booking: 0, address: 0, mark: 0 }, resent: facts.resent,
    fulfilled: 0, sent: { x: 0, d: 0, roll: 0, delhivery: 0, indiaPost: 0, tirupati: 0, international: 0, noCourier: 0 }, left: { scan: 0, type: 0 }, needAddressOrders: [], names: [],
  }
  const slipOf = new Map(facts.slips.map(slip => [slip.order_id, slip])), pagesOf = byOrder(facts.pages)
  const stops = new Map<string, DaySlip>()
  const members = new Map(facts.otherMembers)
  if (guardStops()) for (const order of facts.orders) members.set(num(order.name), order)
  for (const order of facts.orders) {
    if (windowDay(order.createdAt) !== facts.day) continue // the query is a little wider than the window; day.ts decides
    s.orders++
    s.names.push(order.name)
    const p = placeOf(order, slipOf.get(order.id), pagesOf.get(order.id) ?? [], facts.handed.has(order.id), facts.now)
    if (p.markFailed) s.red.mark++
    if (p.place === 'needAddress') s.needAddressOrders.push(order.name)
    if (p.fulfilled || p.place === 'byHand') s.fulfilled++
    const courier = p.place === 'dtdc' ? p.series : p.place
    if (courier in s.sent && p.fulfilled) s.sent[courier as SentPlace]++
    else if (courier in s.sent && courier !== 'noCourier') s.left[scanSends(p) ? 'scan' : 'type']++
    switch (p.place) {
      case 'dtdc':
        if (p.series === 'x' && p.fulfilled && !p.booked && guardStops() && slipOf.get(order.id)?.strip.ownerCancel)
          s.dtdc.outsideX = (s.dtdc.outsideX ?? 0) + 1
        s.dtdc[p.series]++; s.dtdc[p.booked ? 'booked' : 'notBooked']++; s.dtdc[p.fulfilled ? 'fulfilled' : 'notFulfilled']++; break
      case 'delhivery': s.delhivery[p.booked ? 'booked' : 'notBooked']++; s.delhivery[p.fulfilled ? 'fulfilled' : 'notFulfilled']++; break
      case 'stopped': {
        const slip = slipOf.get(order.id)!
        stops.set(slip.strip.ownerCancel!.number, slip)
        break
      }
      case 'redBooking': s.red.booking++; break
      case 'redAddress': s.red.address++; break
      default: s[p.place]++
    }
  }
  for (const slip of facts.openStops ?? []) {
    const stop = slip.strip.ownerCancel
    if (stop && (stop.pickedUp || !stops.has(stop.number))) stops.set(stop.number, slip)
  }
  if (stops.size) s.stopped = [...stops.values()].map(slip => stopLine(slip, members)!)
  return s
}

// --- the hand list (R6.4) ---------------------------------------------------------------------------------------------

export type OpenSlip = DaySlip
const HAND: Readonly<Record<SlipCarrier, HandCourier>> = { DTDC: 'DTDC', Delhivery: 'Delhivery', 'Speed Post': 'India Post', Tirupati: 'Tirupati', International: 'International' }
const HAND_RANK: readonly HandCourier[] = ['D tracking', 'Tirupati', 'India Post', 'International', 'Roll sticker', 'Delhivery', 'DTDC']
/** The scan fulfils a live X-series DTDC number and a live Delhivery number (R7.1); every other parcel is numbered by hand. */
const scannable = (live: HeldNumber | null) => !!live && (live.courier === 'Delhivery' || /^X/.test(live.number))
/** The hand list's courier of a slip; null when the scan fulfils its parcel (its own live number, or it rides on one). */
export function handCourier(strip: SlipStrip): HandCourier | null {
  if ((guardStops() && strip.ownerCancel) || scannable(assignedNumber(strip)) || numberCancelled(strip)) return null
  if (strip.roll) return 'Roll sticker'
  if (strip.dTracking || /^D/.test(strip.tracking?.number ?? '')) return 'D tracking'
  return strip.carrier ? HAND[strip.carrier] : null
}
/** DTDC D, a DTDC roll sticker and a DTDC slip without a number are one courier; a held order joins only its own (2.4 p13). */
export const family = (courier: HandCourier | null) => (courier === 'D tracking' || courier === 'Roll sticker' ? 'DTDC' : courier)
/** ASK 2 (lead): the orders GAP3 reads, the only ones that can be a cancelled carrier: on each slip numbered by hand, the
 * carrier it states (HM) when that is not itself, and when it carries, the orders it names going in its parcel (H4c: a
 * cancelled traveller; not the held ones, whose items stayed out); on a slip printed before the key (SHAPE), the orders it
 * names that are older and that it did not record as held. Only those not open. None: no read at all. */
export const carrierNumbers = (slips: readonly Pick<DaySlip, 'order_number' | 'strip'>[], open: ReadonlySet<number>): number[] =>
  [...new Set(slips.filter(slip => handCourier(slip.strip)).flatMap(slip => {
    const k = slip.strip.parcelOf ?? undefined
    const going = (slip.strip.with ?? []).filter(item => item.status !== 'HOLD')
    return k !== undefined ? (k === slip.order_number ? going.map(item => item.number) : [k]) : going.filter(item => item.number < slip.order_number).map(item => item.number)
  }))].filter(n => !open.has(n))

/** H4c (lead, 8 Dec): the cancelled slips to read, level by level. A cancelled carrier's slip names its own travellers, and
 * one of them may be cancelled too: its items are still in the box (7403 cancelled, then its carrier 7401: the heir's page
 * must name both). `read` answers the slips of those numbers whose orders are cancelled and unsent; each number is read
 * once, so the chain ends. None named: no read. */
export async function goneSlips<T extends Pick<DaySlip, 'order_number' | 'strip'>>(slips: readonly T[], open: ReadonlySet<number>, read: (numbers: number[]) => Promise<T[]>): Promise<T[]> {
  const known = new Set(open), out: T[] = []
  let named = carrierNumbers(slips, known)
  while (named.length) {
    for (const n of named) known.add(n)
    const got = await read(named)
    out.push(...got)
    named = carrierNumbers(got, known)
  }
  return out
}

/** Design 2.4 point 24, R3.4 for a parcel without a booked number: Loupe does not club these (rules section 3), so the
 * paper is the truth. An order carries a parcel when its slip is not a hold and every other not-held order its slip
 * names is newer; it then carries the orders its own slip named (`with`, held ones too), that have no number of their own
 * and ride on nothing, on the same courier. This decides only whose travellers an order is: an order printed later whose
 * slip names this one, while this slip never named it, is nobody's traveller and stays a row of its own (this parcel may
 * have left the day before: a D parcel stays unfulfilled until its number is typed).
 * H4 (the lead, 8 Dec): an order that may not travel now (`travels`: held or not fully paid, as each reader reads it
 * fresh; `slips` are open orders only) never carries. A carrier on paper that may not travel hands its parcel to the
 * oldest of its travellers that may, itself among them: the hand list shows it held, By hand leaves it, the paper takes
 * it out of the box. Only that parcel moves (an order no slip of it named stays as it was), and it moves whole even when
 * the new carrier's own slip is older than part of it. Among orders that may travel the paper decides as before. */
export function paperTravellers<T extends Pick<DaySlip, 'order_id' | 'order_number' | 'mark' | 'strip'>>(carrying: T, slips: readonly T[], travels: (slip: T) => boolean): T[] {
  const all = [carrying, ...slips.filter(slip => slip.order_id !== carrying.order_id && !(guardStops() && slip.strip.ownerCancel))], stays = new Set(all.filter(slip => !travels(slip)).map(slip => slip.order_number))
  // HM (lead): a slip by hand states its parcel (`parcelOf`); F reads that. SHAPE: a slip printed before the key has none and
  // is read by the shape of its list, as before; this branch goes once no open slip lacks the key.
  const stated = (slip: T) => slip.strip.parcelOf ?? undefined
  const shape = { carries: (slip: T) => (slip.strip.with ?? []).every(item => item.status === 'HOLD' || item.number > slip.order_number), lists: (slip: T, other: T) => (slip.strip.with ?? []).some(item => item.number === other.order_number) }
  const onPaper = (slip: T) => !isHeld(slip.mark) && (stated(slip) !== undefined ? stated(slip) === slip.order_number : shape.carries(slip))
  const courier = family(handCourier(carrying.strip)), same = (slip: T) => family(handCourier(slip.strip)) === courier
  // Point 24 (SHAPE): an order another slip of its courier told the desk to bring along while it was held travels in that
  // parcel. The paper printed for it once its hold was lifted names that order as newer, but it carries no one. Only for an
  // order with no statement: a stated one is where its page put it (a carrier's page states its held members, HM).
  const brought = (one: T) => stated(one) === undefined && all.some(slip => slip !== one && !stays.has(slip.order_number) && onPaper(slip) && same(slip)
    && (slip.strip.with ?? []).some(item => item.number === one.order_number && item.status === 'HOLD'))
  if (stays.has(carrying.order_number) || !courier || brought(carrying)) return []
  // The paper decides who is named; what a marked order (B3, `takenOut`) does is the hand list's and By hand's call.
  // A stated order is a member of the parcel it states, and of no other; one with no statement, of the slips that list it (SHAPE).
  const named = (slip: T) => all.filter(other => other !== slip && (stated(other) !== undefined ? stated(other) === slip.order_number : shape.lists(slip, other)) && !assignedNumber(other.strip) && !numberCancelled(other.strip) && (!handCourier(other.strip) || same(other)))
  const inherited = all.filter(old => stays.has(old.order_number) && onPaper(old) && same(old) && !brought(old)).flatMap(old => {
    const its = named(old), heir = its.filter(t => !stays.has(t.order_number)).sort((a, b) => a.order_number - b.order_number)[0]
    return heir === carrying ? [old, ...its] : []
  })
  return [...new Set([...(onPaper(carrying) ? named(carrying) : []), ...inherited])].filter(slip => slip !== carrying)
}

/** R6.4 from the open orders read fresh, their slip rows and pages: every printed parcel, not held, not fulfilled, whose
 * number Loupe did not book (or the scan does not take), oldest window first. Every such order is a row of its own unless
 * it travels in another row (design 2.10, amended for F), so no order can vanish from the list. */
export function handRows(open: readonly SlipOrder[], slips: readonly OpenSlip[], pages: readonly DayPage[], now: Date): HandRow[] {
  const orderOf = new Map(open.map(order => [order.id, order])), pagesOf = byOrder(pages)
  // B3: an order a slip took out of a parcel travels with none until its own next page clears the mark: while held or not
  // fully paid it shows under its carrier's `held`; otherwise it is a row of its own (nothing vanishes; By hand and the
  // typed number refuse it there).
  const marked = new Set(slips.filter(slip => slip.strip.takenOut).map(slip => slip.order_id))
  const travels = (slip: OpenSlip) => { const order = orderOf.get(slip.order_id); return !!order && !held(order) } // H4
  const firstOf = (id: string) => (pagesOf.get(id) ?? []).filter(page => FIRST.has(page.kind))
  const pageWaits = (id: string) => firstOf(id).some(page => WAITING.includes(page.state) && HAND_WAITS.includes(page.kind))
  const rows = slips.flatMap(slip => {
    const order = orderOf.get(slip.order_id), courier = handCourier(slip.strip)
    if (!order || !courier || held(order) || pageWaits(order.id) || !packable(slip, firstOf(order.id))) return []
    const of = paperTravellers(slip, slips, travels), going = of.flatMap(other => {
      const fresh = orderOf.get(other.order_id) // not open any more: fulfilled or cancelled, so not in this parcel's work
      return fresh && personKey(fresh) === personKey(order) && (!marked.has(fresh.id) || held(fresh)) ? [fresh] : []
    })
    // H4c (lead): the loader hands F only open slips and cancelled ones whose parcel has not left: one not open is cancelled.
    // Also one whose slip states the box this row's orders are stated in: while the heir's own page waits it has no row, and
    // a traveller of the box shows alone (lead, 8 Dec: review-c's seed 154).
    const boxes = new Set([order, ...going].map(o => slips.find(s => s.order_id === o.id)?.strip.parcelOf).filter(k => k != null))
    const inBox = slips.filter(s => !orderOf.has(s.order_id) && s.strip.parcelOf != null && boxes.has(s.strip.parcelOf))
    return [{ order, courier, going, cancelled: [...new Set([...of.filter(other => !orderOf.has(other.order_id)), ...inBox].map(other => other.order_name))] }]
  })
  // Each order in one place: carrying rows first, oldest first, take their travellers; an order taken by a kept row is not
  // a row of its own and no other row takes it; nothing is dropped that a kept row did not take.
  const placed = new Set<string>(), kept: typeof rows = []
  for (const row of [...rows].sort((a, b) => Number(!a.going.length) - Number(!b.going.length) || num(a.order.name) - num(b.order.name))) {
    if (placed.has(row.order.id)) continue
    const going = row.going.filter(o => !placed.has(o.id) && o.id !== row.order.id)
    for (const o of [row.order, ...going]) placed.add(o.id)
    kept.push({ ...row, going })
  }
  const today = Date.parse(istDay(now)), names = (list: readonly SlipOrder[]) => list.map(o => o.name)
  const ready = (o: SlipOrder) => inProgress(o) && !pageWaits(o.id)
  return kept.map(({ order, courier, going, cancelled }): HandRow => {
    const day = windowDay(order.createdAt), free = going.filter(o => !held(o))
    return { orderId: order.id, orderName: order.name, courier, windowDay: day, ageDays: Math.max(0, Math.round((today - Date.parse(day)) / 86_400_000)),
      travelsWith: names(free.filter(ready)), waiting: names(free.filter(o => !ready(o))), held: names(going.filter(held)), cancelled: [...cancelled].sort((a, b) => num(a) - num(b)), inProgress: inProgress(order), byHand: courier === 'D tracking' }
  }).sort((a, b) => a.windowDay.localeCompare(b.windowDay) || HAND_RANK.indexOf(a.courier) - HAND_RANK.indexOf(b.courier) || num(a.orderName) - num(b.orderName))
}

// --- the red lists ----------------------------------------------------------------------------------------------------

const nameOf = (n: number) => `Qimati${n}`
const RED_PAGE: Readonly<Record<string, RedRowKind>> = { account: 'booking', check: 'check', answer_lost: 'answer_lost', wait: 'booking' }
function pageRow(page: SlipPage): RedRow {
  const base = { orderName: nameOf(page.order_number), pageId: page.id }
  const what = page.kind === 'slip' ? '' : `${TOP_LINE[page.kind]}: `
  if (page.state === 'question') return { ...base, kind: 'question', since: page.created_at, reason: `Is ${page.detail.older ? nameOf(page.detail.older) : 'its older order'} still in the office? Answer it before this order prints.`, actions: ['answer'] }
  if (page.state === 'working') return { ...base, kind: 'booking', since: page.claimed_at ?? page.created_at, reason: `${what}A print stopped part way through this page. Retry it.`, actions: ['retry'] }
  if (page.state !== 'red') return { ...base, kind: 'address', since: page.created_at, reason: 'Its address changed. Do not send the old slip; the new one prints at the office\'s next print.', actions: [] }
  const kind = RED_PAGE[page.red_kind ?? ''] ?? 'booking'
  const reason = page.red_kind === 'wait' ? 'It travels in a parcel whose booking is red; it prints with that parcel.' : page.red_reason ?? 'Its booking failed.'
  return { ...base, kind, since: page.red_since ?? page.created_at, reason: `${what}${reason}`, actions: page.red_kind === 'wait' ? [] : page.red_kind === 'answer_lost' ? ['retry'] : ['retry', 'roll'] }
}
function cancelRow(cancel: NumberCancel): RedRow {
  return { kind: 'cancel', orderName: nameOf(cancel.order_number), since: cancel.created_at, actions: [],
    reason: guardStops() && cancel.reason === 'owner' && cancel.owner_pickup ? pickupWords(cancel.order_number) : `${cancel.courier} has not cancelled ${cancel.number} yet${cancel.last_error ? ` (${cancel.last_error})` : ''}. Loupe tries again every 5 minutes; no parcel may leave with this number.` }
}
function alertRow(alert: AlertRow): RedRow {
  return { kind: alert.kind, orderName: alert.orders.map(nameOf).join(', '), since: alert.created_at, reason: alert.headline, lines: alert.lines, alertId: alert.id, actions: ['resolve'],
    channels: alert.channels.map(channel => ({ channel, state: alert.sent[channel]?.state ?? 'waiting', note: alert.sent[channel]?.note ?? null })) }
}
/** R5.7: a printed slip whose In progress mark failed, still open, not held, and still not In progress now. */
function markRows(open: readonly SlipOrder[], slips: readonly DaySlip[]): RedRow[] {
  const orderOf = new Map(open.map(order => [order.id, order]))
  return slips.flatMap(slip => {
    const order = orderOf.get(slip.order_id)
    if (!retryableMark(slip) || !order || held(order) || inProgress(order)) return []
    return [{ kind: 'mark' as const, orderName: order.name, since: slip.printed_at ?? order.createdAt, actions: [],
      reason: `Shopify did not take its In progress mark${slip.progress_error ? ` (${slip.progress_error})` : ''}. Retry the mark on Print slips.` }]
  })
}
/** Design 2.4 points 13 and 27: the same customer by the packing list's rule, but not one parcel, because the address
 * differs (R0) or the same person's slips name different couriers. Shown to the owner, never clubbed. */
function pairRows(open: readonly SlipOrder[], slips: readonly DaySlip[]): RedRow[] {
  const slipOf = new Map(slips.map(slip => [slip.order_id, slip]))
  /** The courier a club decision compares (2.4 p13): X, a roll sticker and an old unbooked DTDC slip are one; D is not. */
  const courier = (o: SlipOrder): string | null => {
    const strip = slipOf.get(o.id)?.strip
    if (!strip || (guardStops() && strip.ownerCancel)) return null
    const hand = handCourier(strip)
    if (!hand) return assignedNumber(strip)?.courier === 'Delhivery' ? 'Delhivery' : 'DTDC X'
    return hand === 'Roll sticker' || hand === 'DTDC' ? 'DTDC X' : hand
  }
  const row = (group: readonly SlipOrder[], what: string): RedRow => ({ kind: 'different_address', orderName: group.map(o => o.name).join(' + '), actions: [],
    since: group.map(o => o.createdAt).sort().at(-1)!, reason: `Same customer, ${what}. Loupe does not put these in one parcel; check them yourself.` })
  return [...new Set(customers(open.filter(o => PAID.has(o.financialStatus))).group.values())].filter(group => group.length > 1).flatMap(group => {
    const people = new Map<string, SlipOrder[]>()
    for (const o of [...group].sort((a, b) => num(a.name) - num(b.name))) people.set(personKey(o), [...(people.get(personKey(o)) ?? []), o])
    return [
      ...(people.size > 1 ? [row([...people.values()].flat().sort((a, b) => num(a.name) - num(b.name)), 'different address')] : []),
      ...[...people.values()].filter(person => new Set(person.map(courier).filter(Boolean)).size > 1).map(person => row(person, 'different courier')),
    ]
  })
}
/** The Day tab's red items for who reads them: the owner (role admin) may mark an alert Resolved or Not resolved; staff
 * read the same list with no button (lead, 8 Dec). Print slips' own buttons (retry, roll, answer) stay on Print slips. */
export const forRole = (rows: readonly RedRow[], owner: boolean): RedRow[] => rows.map(row => ({ ...row, actions: owner ? row.actions.filter(action => action === 'resolve') : [] }))
export interface RedFacts {
  /** Red, question and stuck pages (`openPages`), and address pages still waiting to print (R5.1). */
  pages: readonly SlipPage[]
  /** Cancels the courier refused that are still tried (R4.3); final ones are carried by their alert. */
  cancels: readonly NumberCancel[]
  alerts: readonly AlertRow[]
  open: readonly SlipOrder[]; slips: readonly DaySlip[]
}
/** Every red source in one list, longest waiting first. */
export function redRows(facts: RedFacts): RedRow[] {
  return [...facts.pages.map(pageRow), ...facts.cancels.map(cancelRow), ...facts.alerts.map(alertRow), ...markRows(facts.open, facts.slips), ...pairRows(facts.open, facts.slips)]
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}
