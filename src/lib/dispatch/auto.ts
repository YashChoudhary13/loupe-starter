import { delhiveryProof, dtdcProof, PICKUP_SCANS, readStates, type Proof, type Trail, type TrailRead } from '@/lib/couriers/proof'
import type { CourierId } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { DELHIVERY_WINDOW_FROM, DTDC_WINDOW_FROM } from '@/lib/flow/react'
import { WAITING_STATES } from '@/lib/flow/summary'
import { numbersOf, type MorningSlip } from '@/lib/flow/morning'
import type { AlertInput } from '@/lib/flow/types'
import type { SlipPrintRow } from '@/lib/slips/types'
import { istMinutes } from '@/lib/slips/auto'
import { holdReason, num } from '@/lib/slips/plan'
import { DELHIVERY_WAYBILL } from './carrier'
import { scanParcel, type ScanDeps, type ScanOutcome } from './scan'
import { sameNumber, scanCarrier, type ScanExpectation, type ScanKind } from './scan-plan'
import type { DispatchOrderDetail } from './types'

/**
 * Fulfilment from the courier's scan (D217, design P3). This file decides WHEN; the scan engine (`scanParcel`, unchanged)
 * fulfils, with the actor "courier scan". A number Loupe booked is fulfilled only when its courier's trail proves the
 * pickup of every box (`couriers/proof.ts`), the engine, run first on reads only, would send the parcel plainly (the carrying
 * order at once, or a confirm whose every other order is In progress and simply sent), no order of it carries a hold mark
 * and no number of it was kept live (the late-hold guard, D215), and no order of it had a page printed after the parcel's
 * own and shortly before the proof (2 h before a pickup scan, 4 h before a later first scan). One order that fails stops
 * the whole parcel (owner, 16 Dec): one alert to the owner and an `auto.skipped` event, never a fulfilment.
 * AUTO_FULFIL: off (nothing runs), shadow (decides and records, sends nothing, alerts nothing), on.
 */
export const ACTOR = 'courier scan'
/** P5's actor, for the day report's count of orders fulfilled from a partner's photo. */
export const PHOTO_ACTOR = 'partner photo'
export type AutoMode = 'off' | 'shadow' | 'on'
export const STATE_KEY = 'auto:last'
/** One run reads and decides 20 parcels at a time (DTDC two calls at a time, Delhivery one call), the longest unread first, and
 * starts nothing after RUN_MS; the cron allows 295 s and the next run is 10 minutes later, so two runs never meet. What is
 * left keeps its state and is read and decided at the next run. */
const BATCH = 20
export const RUN_MS = 270_000
/** An order whose page printed this soon before the proof may have joined the parcel after it left (review, 16 Dec: hand-over
 * to pickup scan took up to 1.5 h and more for 21 parcels; a hub inscan as the first proof came up to 3.44 h after it). */
export const LATE_PICKUP_MS = 2 * 3_600_000
export const LATE_HUB_MS = 4 * 3_600_000
/** When a parcel can first leave the office, IST minutes: DTDC's van from 15:00, Delhivery's from 11:30, P1's departure window
 * (flow/react.ts, D215), one value for the late-hold guard and this job (lead, 16 Dec, partner round 4). */
export const LEAVES_FROM: Readonly<Record<CourierId, number>> = { DTDC: DTDC_WINDOW_FROM, Delhivery: DELHIVERY_WINDOW_FROM }
/** The first moment the parcel could have left: its courier's window start on the IST day its slip printed, or the print
 * itself when it printed inside the window. ponytail: a slip printed after the day's last van counts from its print, so a page
 * of the next morning is late too (an alert, never a fulfilment); a window end per courier would spare that. */
export function leftFrom(courier: CourierId, booked: number): number {
  return Math.max(booked, Date.parse(`${istDay(new Date(booked))}T00:00:00+05:30`) + LEAVES_FROM[courier] * 60_000)
}
/** Clubs and boxes (owner, 16 Dec, through the lead: no scanning at hand-over at all, not even for a club or two boxes, "it
 * would increase the chances of errors"). On: a parcel of several orders or boxes goes as a single one does, only when every
 * order in it passes every check (`plainOf`, `latePage`) and every box is proven. Off: every such parcel is an alert, and a
 * person fulfils it at the scan's Type box. */
export const CLUBS_BY_JOB = true
const DAY_MS = 86_400_000
const DAYS = 8
/** DTDC is read from 16:35 IST, after the office's last print (16:30) on the same API key: a refused booking counts as an
 * account failure (review 5). Its pickup scans of 8 to 15 Dec came 15:54 to 20:45, so a 15:54 batch waits at most 41
 * minutes. Also at the morning run. Delhivery (pickups 11:55 to 13:57) at every run. */
export const DTDC_FROM = 16 * 60 + 35
const MORNING_UNTIL = 11 * 60
/** One box with the courier and another not, this long after the first box's scan: told (re-check 3, defect 2). */
const BOX_WAIT_MS = 4 * 3_600_000
/** A courier that answers none of this many numbers in a run from this IST minute on is down for the job (review 3): one
 * alert a day. DTDC's evening reads, Delhivery's after its pickups. */
const SILENT: Readonly<Record<CourierId, { from: number; least: number }>> = { DTDC: { from: DTDC_FROM, least: 10 }, Delhivery: { from: 12 * 60, least: 3 } }
/** A parcel whose checks fail this many runs in a row is told (review 3). */
const ERRORS_TOLD = 3
/** A number its courier was sent and did not answer on this many runs in a row is told (partner round 5). */
const UNREAD_TOLD = 3

/** A number Loupe booked whose parcel the courier may have: the live number of its carrying slip, read from the courier
 * its shape names. `orders`: the carrying order and the orders recorded in its parcel; `printed`: the slip row's print;
 * `held`: the orders its slip recorded as held when it printed. */
export interface AutoParcel { number: string; courier: CourierId; read: CourierId; mismatch: boolean; boxes: string[]; order: number; orderId: string; orders: number[]; printed: string; held?: number[] }
/** A page of an order, printed (`printed_at`; no batch: settled quietly, no paper) or waiting to print (`state` queued, working,
 * red or a question; `printed_at` null). A fact without `state` is a printed page. */
export interface PageFact { order_id: string; booked_number: string | null; batch_id: string | null; printed_at: string | null; state?: string }
/** `errors`: its checks failed on 3 runs in a row (a read of Loupe's or Shopify's, never the courier's). `held`: an order of
 * the parcel is on hold or carries a hold mark; `kept`: a number of it was kept live (D215). `changed`: the parcel the engine
 * would send is not the one the job checked. `box_waits`: a box still without a scan 4 hours after another's. `club`, `boxes`:
 * CLUBS_BY_JOB off. */
export type Reason = 'cancelled' | 'returned' | 'early_proof' | 'courier_mismatch' | 'club' | 'boxes' | 'held' | 'kept' | 'stop' | 'partner' | 'late_page' | 'resent' | 'failed' | 'errors' | 'changed' | 'box_waits'
const at = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const shape = (number: string): CourierId | null => (/^X[0-9A-Z]+$/.test(number) ? 'DTDC' : DELHIVERY_WAYBILL.test(number) ? 'Delhivery' : null)

/** The parcels to look at: every live number of a carrying slip that an unsettled row still waits on (its own, its boxes,
 * the number it rides on: a carrying order fulfilled while a partner failed stays looked at). D series and other shapes
 * are numbered by hand (R6.4); a re-send is not automatic. One parcel per number (two slips on one: the engine stops). */
export function parcelsOf(rows: readonly MorningSlip[], settledSince?: string): AutoParcel[] {
  // `settledSince` (shadow, the trial): rows settled since then are still waited on, so a parcel staff fulfilled is read too.
  const waits = (row: MorningSlip) => !row.settled_at || (!!settledSince && Date.parse(row.settled_at) >= Date.parse(settledSince))
  const wanted = new Set(rows.filter(waits).flatMap(row => numbersOf(row.strip).map(held => held.number)))
  const out = new Map<string, AutoParcel>()
  for (const row of rows) {
    const tracking = row.strip.tracking, own = tracking?.number
    if (!tracking || !own || tracking.cancelled?.includes(own) || tracking.resent?.length || out.has(own)) continue
    const boxes = (tracking.boxes ?? []).map(box => box.number).filter(number => number && !tracking.cancelled?.includes(number))
    if (![own, ...boxes].some(number => wanted.has(number))) continue
    const courier = tracking.courier ?? 'DTDC', carrier = scanCarrier(own, courier), read = carrier === 'mismatch' ? shape(own) : carrier === 'DTDC' || carrier === 'Delhivery' ? carrier : null
    if (!read) continue
    // Every order the booking record puts in the parcel: listed on its slip (held ones too), or riding on its number or order.
    const riders = rows.filter(other => other.order_number !== row.order_number && (other.strip.ridesOn?.number === own || other.strip.ridesOn?.order === row.order_number)).map(other => other.order_number)
    out.set(own, { number: own, courier, read, mismatch: carrier === 'mismatch', boxes, order: row.order_number, orderId: row.order_id, orders: [...new Set([row.order_number, ...row.strip.with.map(item => item.number), ...row.strip.heldWith, ...riders])].sort((a, b) => a - b), printed: row.printed_at,
      held: [...new Set([...row.strip.heldWith, ...row.strip.with.filter(item => item.status === 'HOLD').map(item => item.number)])] })
  }
  return [...out.values()]
}

/** `boxes`: some boxes are proven and these are not yet (the parcel waits for them); `first`: the first box's scan then. */
export type Before = { kind: 'scan'; at: number; by: string } | { kind: 'wait'; unknown?: string[]; boxes?: string[]; first?: number } | { kind: 'alert'; reason: Reason; say: string; at?: number; by?: string }
/** The courier's side, pure: every number of the parcel (its boxes too) read and proven, or why not. `booked`: when each
 * number's booking page printed (epoch ms); the slip row's print stands in for a number booked before the print queue. */
export function beforeScan(p: AutoParcel, trails: ReadonlyMap<string, Trail>, booked: ReadonlyMap<string, number>): Before {
  const prove = p.read === 'DTDC' ? dtdcProof : delhiveryProof
  const found: { number: string; proof: Proof }[] = [], unread: string[] = []
  for (const number of [p.number, ...p.boxes]) {
    const trail = trails.get(number)
    if (trail) found.push({ number, proof: prove(trail, booked.get(number) ?? Date.parse(p.printed)) })
    else unread.push(number) // not read this run
  }
  const alert = (reason: Reason, say: string, proof?: { at?: number; by?: string }): Before => ({ kind: 'alert', reason, say, ...(proof?.at !== undefined && proof.by ? { at: proof.at, by: proof.by } : {}) })
  for (const { number, proof } of found) {
    if (proof.proven || proof.why === 'waiting') continue
    if (proof.why === 'blocked') return /^(cancelled|CN)/.test(proof.by) ? alert('cancelled', `${p.read} shows ${number} as cancelled, but its slip still carries it.`) : alert('returned', `${p.read} shows a return on ${number} (${proof.by}).`)
    if (proof.why === 'early') return alert('early_proof', `${p.read}'s pickup scan of ${number} (${at(proof.at)}) is older than Loupe's booking of it.`, proof)
  }
  // An event Loupe does not know, beside a proof or not: the parcel waits, and one alert a day per type tells it (review 4).
  const unknown = found.flatMap(({ proof }) => (!proof.proven && proof.why === 'unknown' ? proof.unknown : []))
  const proven = found.flatMap(({ proof }) => (proof.proven ? [proof] : [])).sort((a, b) => a.at - b.at)
  const wait: Before = { kind: 'wait', ...(unknown.length ? { unknown } : {}) }
  if (!proven.length) return wait
  const first = proven[0]
  // Every box proven, or it waits: a box unproven, or never read at all (partner round 5), beside a proven one.
  if (proven.length < found.length || unread.length) return { ...wait, boxes: [...found.filter(({ proof }) => !proof.proven).map(({ number }) => number), ...unread], first: first.at }
  if (p.mismatch) return alert('courier_mismatch', `Its slip records ${p.courier}, but ${p.number} is a ${p.read} number.`, first)
  return { kind: 'scan', at: first.at, by: first.by }
}

/** The engine's answer on reads only, the first write it tried (`send`: it would fulfil the carrying order at once), every
 * order it read as Shopify has it now, the orders it put in the parcel (`members`: the carrying order first, then each
 * partner with its one slip row, as its row reads went out) and the carrying slip's boxes as it read them. */
export interface DryAnswer { outcome: ScanOutcome; wrote: 'send' | 'release' | 'update' | null; orders?: ReadonlyMap<string, DispatchOrderDetail>; members?: readonly string[]; boxes?: readonly string[] }
/** The late-hold guard's marks (D215), read fresh: the orders whose slip row carries a hold mark (`held_at`: on hold, or its
 * release page has not printed yet), and the parcel's numbers kept live (a `picked_up` cancel row). */
export interface Marks { held: readonly string[]; kept: readonly string[] }
/** `confirm`: the parcel as checked, handed to the live engine, which sends nothing if it finds another (`Changed`). `next`:
 * what a person does, where the reason alone does not say it; `travels`: the one failing thing is an R7.8 partner. */
export type Plain = { kind: 'fulfil'; send: { id: string; name: string }[]; confirm: ScanExpectation } | { kind: 'done' } | { kind: 'alert'; reason: Reason; say: string; next?: string[]; travels?: true }
const oddSay = (name: string, kind: ScanKind, say: string) =>
  kind === 'release' ? `${name} was on hold when the slip printed and would be released now; Loupe never lifts a hold by itself.`
    : kind === 'lifted' ? `${name} was on hold when the slip printed; only a person sends it with this parcel.` : `${name}: ${say}`
/** R7.8 (lead, 16 Dec): an older order held at print travels in the parcel; a person sends it, at the scan's confirm. Every
 * such partner is named (partner round 5). */
const r78 = (carrying: { name: string; number: string; courier: CourierId }, names: readonly string[]) =>
  `${carrying.name}'s parcel is with ${carrying.courier}. ${names.length === 1 ? `${names[0]} was on hold and goes with it` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} were on hold and go with it`}. Type ${carrying.number} at the scan in Dispatch (Type box) and confirm.`
const NO_MARKS: Marks = { held: [], kept: [] }
/** The engine's side and the guard's marks, pure: what the job sends, nothing left to send, or the one reason it sends
 * nothing (owner, 16 Dec: one order that fails stops the whole parcel, the carrying order too). Every order the engine puts
 * in the parcel (each line of a confirm; on a direct send the carrying order and its partners, all already sent) is In
 * progress and plainly sent, or already sent with this very number (one sent with another is a person's, partner round 4);
 * none is on hold or carries a hold mark, but an R7.8 partner held at print, whose release is a person's; no number is kept
 * live. Named first: a hold (its pieces may be on the shelf), then a kept number, the engine's other reasons, R7.8 last. */
export function plainOf({ outcome, wrote, orders, members }: DryAnswer, carrying: { id: string; name: string; number: string; courier: CourierId }, marks: Marks = NO_MARKS): Plain {
  if (wrote === 'update') return { kind: 'alert', reason: 'resent', say: 'It was sent again; Loupe does not change the tracking of a re-send by itself.' }
  if (wrote === 'release') return { kind: 'alert', reason: 'partner', say: 'A hold would be released; Loupe never lifts a hold by itself.' }
  type Fail = { rank: number; reason: Reason; say: string; next?: string[]; name?: string }
  const held = (id: string, name: string): Fail | null => {
    const now = orders?.get(id), hold = now ? holdReason(now) : ''
    if (!hold && !marks.held.includes(id)) return null
    return { rank: 0, reason: 'held', say: hold ? `${name} is on hold (${hold}).` : `${name} was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.`, next: [`Check whether ${name}'s pieces went in the parcel. Ask the owner.`] }
  }
  const kept: Fail | null = marks.kept.length ? { rank: 1, reason: 'kept', say: `Its number ${marks.kept.join(', ')} was kept live after a late hold.` } : null
  const first = (fails: readonly (Fail | null)[]): Plain | null => {
    const all = fails.filter((one): one is Fail => !!one).sort((a, b) => a.rank - b.rank), fail = all[0]
    if (!fail) return null
    if (fail.rank < 3) return { kind: 'alert', reason: fail.reason, say: fail.say, ...(fail.next ? { next: fail.next } : {}) }
    // Only R7.8 partners fail: each is named, in one alert (partner round 5).
    return { kind: 'alert', reason: 'partner', say: all.map(one => one.say).join(' '), next: [r78(carrying, all.map(one => one.name!))], travels: true }
  }
  type Line = { orderId: string; kind: ScanKind; name: string; say: string }
  const lines: Line[] | null = outcome.confirm
    ? outcome.confirm.lines.map((line, i) => ({ ...line, name: outcome.lines[i]?.orderName ?? line.orderId, say: outcome.lines[i]?.say ?? '' }))
    : wrote === 'send' ? [{ orderId: carrying.id, kind: 'fulfil', name: carrying.name, say: '' }, ...(members ?? []).filter(id => id !== carrying.id).map((id): Line => {
      const name = orders?.get(id)?.name ?? id
      return { orderId: id, kind: 'already', name, say: `${name} is already fulfilled with another number.` }
    })] : null
  if (!lines) {
    if (outcome.title === 'Already fulfilled' || outcome.title === 'Fulfilled') return { kind: 'done' }
    return first([held(carrying.id, carrying.name), kept]) ?? { kind: 'alert', reason: 'stop', say: outcome.say }
  }
  const travels = (line: Line): Fail => ({ rank: 3, reason: 'partner', say: oddSay(line.name, line.kind, line.say), name: line.name })
  const sentHere = (id: string) => { const now = orders?.get(id); return !!now && !!sameNumber(now, carrying.number) }
  const fail = first([kept, ...lines.map((line): Fail | null => (line.kind === 'already' ? (line.orderId === carrying.id || sentHere(line.orderId) ? null : { rank: 2, reason: 'partner', say: oddSay(line.name, line.kind, line.say) })
    : line.kind === 'release' ? travels(line)
      : held(line.orderId, line.name) ?? (line.kind === 'lifted' ? travels(line) : line.kind === 'fulfil' ? null : { rank: 2, reason: 'partner', say: oddSay(line.name, line.kind, line.say) })))])
  if (fail) return fail
  const send = lines.filter(line => line.kind === 'fulfil').map(line => ({ id: line.orderId, name: line.name }))
  return send.length ? { kind: 'fulfil', send, confirm: outcome.confirm ?? { number: carrying.number, lines: lines.map(line => ({ orderId: line.orderId, kind: line.kind })) } } : { kind: 'done' }
}
/** With CLUBS_BY_JOB off: a parcel of several boxes, or of several orders (booked so, or found so by the engine), is a person's. */
export const outOfScope = (p: Pick<AutoParcel, 'boxes' | 'orders'>, partners: boolean, clubs: boolean = CLUBS_BY_JOB): Reason | null =>
  clubs ? null : p.boxes.length ? 'boxes' : p.orders.length > 1 || partners ? 'club' : null

/** When each number was booked: the print of its LATEST booking page (partner round 5: a number booked again today is never
 * fulfilled on yesterday's proof; a proof older than today's booking is `early_proof`). */
export function bookedTimes(pages: readonly Pick<PageFact, 'booked_number' | 'printed_at'>[]): Map<string, string> {
  const times = new Map<string, string>()
  for (const page of pages) if (page.booked_number && page.printed_at && (!times.has(page.booked_number) || Date.parse(page.printed_at) > Date.parse(times.get(page.booked_number)!))) times.set(page.booked_number, page.printed_at)
  return times
}
/** The late-page rule, pure (partner round 4, failure 2: anchored on when the parcel could leave, not only on the proof). An
 * order of the parcel with a page waiting to print, or whose latest paper page printed in another print than the latest page
 * that booked the number and later than it: at or after the first moment the parcel could have left (`leftFrom`), or less than 2
 * hours before the courier's pickup scan (4 hours when the first proof is a later event), or after the proof. Its pieces may
 * be missing from the box: a rider that joined, a hold released into the parcel, items added. A page settled quietly (no
 * batch) put no paper in the office, so it never counts (partner round 3; P1's test, re-check 4 defect 2): a proven release
 * keeps its number and is told as `kept`, a quiet ride is an R7.8 partner. A row printed before the print queue has no
 * pages: its own print stands in. `booked`: when the number was booked (default: its booking page's print). */
export function latePage(pages: readonly PageFact[], number: string, orders: readonly { id: string; name: string; printed: string | null }[], proof: { at: number; by: string }, courier: CourierId, booked?: number): { name: string; say: string } | null {
  const time = (page: PageFact) => Date.parse(page.printed_at ?? ''), paper = pages.filter(page => page.printed_at && page.batch_id !== null)
  const booking = paper.filter(page => page.booked_number === number).sort((a, b) => time(b) - time(a))[0] // the latest booking (partner round 5)
  const bookedAt = booking ? time(booking) : -Infinity, start = booked ?? (booking ? bookedAt : undefined)
  const pickup = PICKUP_SCANS.has(proof.by), window = pickup ? LATE_PICKUP_MS : LATE_HUB_MS, from = start === undefined ? Infinity : leftFrom(courier, start)
  const scan = `${courier}'s ${pickup ? 'pickup scan' : 'first scan'} at ${at(proof.at)}`
  for (const order of orders) {
    const mine = pages.filter(page => page.order_id === order.id)
    if (mine.some(page => !!page.state && WAITING_STATES.includes(page.state))) return { name: order.name, say: `${order.name} has a page waiting to print; its pieces may not be in the parcel.` }
    const latest = paper.filter(page => page.order_id === order.id).sort((a, b) => time(b) - time(a))[0]
    const printed = latest ? time(latest) : order.printed ? Date.parse(order.printed) : NaN
    if (Number.isNaN(printed)) return { name: order.name, say: `Loupe cannot tell when ${order.name}'s slip printed.` }
    if ((!!latest && !!booking && latest.batch_id !== null && latest.batch_id === booking.batch_id) || printed <= bookedAt) continue
    const when = printed > proof.at ? `after ${scan}` : printed >= from ? `after the parcel could have left (from ${at(from)})` : printed > proof.at - window ? `less than ${window / 3_600_000} hours before ${scan}` : null
    if (when) return { name: order.name, say: `${order.name}'s page printed at ${at(printed)}, ${when}; its pieces may not be in the parcel.` }
  }
  return null
}

/** The scan engine on reads only: every write it would make is held back and the first one is told. Every member of
 * ScanDeps is listed by hand, so a write the engine gains one day fails the build here instead of slipping through. */
export async function dryScan(number: string, live: ScanDeps): Promise<DryAnswer> {
  let wrote: DryAnswer['wrote'] = null
  const held = (what: NonNullable<DryAnswer['wrote']>) => { wrote ??= what; return new Error('Read only: nothing is sent.') }
  const orders = new Map<string, DispatchOrderDetail>(), members: string[] = []
  let boxes: string[] | undefined
  const deps: ScanDeps = {
    readOrder: async id => { const order = await live.readOrder(id); orders.set(id, order); return order },
    liveSlips: async n => { const rows = await live.liveSlips(n); if (n === number && rows.length === 1) boxes = boxesOf(rows[0]); return rows },
    cancelledSlips: n => live.cancelledSlips(n), extraSlips: n => live.extraSlips(n),
    slipsListing: n => live.slipsListing(n), slipsByNumbers: ns => live.slipsByNumbers(ns), ridersOf: (n, order) => live.ridersOf(n, order),
    // The engine reads the rows of the carrying order, then of every partner with one slip row: the parcel, in its order.
    parcelRowsOf: ids => { for (const id of ids) if (!members.includes(id)) members.push(id); return live.parcelRowsOf(ids) }, openRowsWithNumber: n => live.openRowsWithNumber(n), now: () => live.now(), newId: () => live.newId(),
    fulfil: async () => { throw held('send') }, openParcel: async () => { throw held('send') }, addRow: async () => { throw held('send') },
    releaseHolds: async () => { throw held('release') }, updateTracking: async () => { throw held('update') },
    store: { loadParcel: id => live.store.loadParcel(id), claim: async () => { held('send'); return false }, fail: async () => {}, finish: async () => {}, markPushed: async () => {}, record: async () => {} },
  }
  return { outcome: await scanParcel(number, ACTOR, deps), wrote, orders, members, ...(boxes ? { boxes } : {}) }
}
const boxesOf = (row: Pick<SlipPrintRow, 'strip'>) => (row.strip.tracking?.boxes ?? []).map(box => box.number).filter(Boolean)
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(item => b.includes(item))
/** The engine would send another parcel than the one the job checked (partner round 4, failure 6): nothing is sent. */
export class ParcelChanged extends Error {}
/** The live engine held to the parcel the job checked, on its reads, before anything is written: the carrying slip's boxes
 * as proven, and each partner checked as already sent still fulfilled with this very number when the send reads it (partner
 * round 5: one moved to another number reads `already` all the same). The orders and their kinds are held by the expectation
 * (`Plain.confirm`). */
export const heldTo = (live: ScanDeps, number: string, boxes: readonly string[], already: readonly string[] = []): ScanDeps => ({ ...live,
  liveSlips: async asked => {
    const rows = await live.liveSlips(asked)
    if (asked === number && rows.length === 1 && !sameSet(boxesOf(rows[0]), boxes)) throw new ParcelChanged(boxesSay(boxesOf(rows[0])))
    return rows
  },
  readOrder: async id => {
    const order = await live.readOrder(id)
    if (already.includes(id) && !sameNumber(order, number)) throw new ParcelChanged(`${order.name} is no longer fulfilled with ${number}; nothing was sent.`)
    return order
  } })
const boxesSay = (now: readonly string[]) => `Its boxes changed after Loupe read the courier's scans (${now.length ? `now ${now.join(', ')} beside its own number` : 'now no other box'}); nothing was sent.`
/** The live engine without the two writes a courier's scan never makes, whatever reaches it: a hold release (R7.8 stays a
 * person's tap) and a re-send's tracking. `plainOf` already never confirms a parcel that needs either. */
export const courierScan = (live: ScanDeps): ScanDeps => ({ ...live,
  releaseHolds: async () => { throw new Error('Loupe never lifts a hold from the courier\'s scan.') },
  updateTracking: async () => { throw new Error('Loupe never changes a re-send from the courier\'s scan.') } })

/** `unread`: the courier did not answer for it; `error`: its checks failed (`errors`, runs in a row); never "waiting". */
export type Decision = 'wait' | 'unread' | 'error' | 'would_fulfil' | 'fulfilled' | 'skipped' | 'done'
/** `triedAt`: the last run its courier was sent it, answered or not, for the order of the reads (partner round 5: a number
 * that timed out goes to the back); `askedAt`: the last run its courier answered for it; `unread`: runs in a row it was sent
 * and not answered; `boxes`: its boxes still without a scan beside a proven one; `verdict` (shadow): what the job's own checks
 * said of a parcel someone else fulfilled. */
export interface AutoEntry { courier: CourierId; orders: number[]; booked: string; decision: Decision; reason?: Reason; proof?: { at: string; by: string }; errors?: number; askedAt?: string; triedAt?: string; unread?: number; boxes?: string[]; verdict?: 'send' | Reason }
/** `auto:last`: what the last run decided for each number still looked at; the day report's waiting list. */
export interface AutoState { at: string; mode: AutoMode; numbers: Record<string, AutoEntry> }
export interface AutoDeps {
  mode: AutoMode
  /** Slip rows with a number, unsettled or settled since `since` (the morning check's read). */
  slips(since: string): Promise<MorningSlip[]>
  /** The earliest print of the page that booked each of these numbers. */
  booked(numbers: readonly string[]): Promise<Map<string, string>>
  /** The printed pages of these orders. */
  pages(orderIds: readonly string[]): Promise<PageFact[]>
  trails: Partial<Record<CourierId, TrailRead>>
  /** The scan engine's live deps; the read-only run wraps them. */
  scan: ScanDeps
  /** The late-hold guard's marks (D215), read fresh for a whole parcel: which of these orders' slip rows carry `held_at`,
   * and which of these numbers have a `picked_up` cancel row. */
  guard(parcel: { courier: CourierId; numbers: readonly string[]; orderIds: readonly string[] }): Promise<Marks>
  state(key: string): Promise<unknown>
  save(key: string, value: unknown): Promise<void>
  alert(input: AlertInput): Promise<'raised' | 'already' | 'failed'>
  /** The team's WhatsApp door, for an alert the team acts on too (a box missing); deduped by the door on its key. */
  team?(input: AlertInput): Promise<unknown>
  record(event: string, detail: Record<string, unknown>, by: string): Promise<void>
  clock?(): number
  sleep?(ms: number): Promise<unknown>
}
export interface AutoOutcome {
  mode: AutoMode; day: string; parcels?: number; read?: number; unread?: number; later?: number; waiting?: number; proven?: number
  fulfilled?: number; wouldFulfil?: number; skipped?: number; done?: number; errors?: number; alerts?: Record<'raised' | 'already' | 'failed', number>
}

const TRAIL_REASONS: readonly Reason[] = ['cancelled', 'returned', 'early_proof']
/** What a person does, per reason. The scan's Type box runs the engine without the job's checks (hold marks, kept numbers,
 * late pages), so it is named only where the one failing thing is an R7.8 partner (partner round 4, failure 6: typed and
 * confirmed, failure 1 sent both orders); that line and a hold's come with the alert (`Plain.next`). A late page is checked
 * in the office first and the order held before the number is typed; a stop's own sentence says it all; else the owner. */
const nextOf = (reason: Reason, late = ''): string[] => (reason === 'stop' ? []
  : reason === 'late_page' ? [`Check whether ${late}'s pieces are still here. If they are, put it on hold, then type the number at the scan in Dispatch.`]
    : ['Ask the owner.'])
/** One alert per parcel, number and reason (H's key), named by its carrying order. */
const alertOf = (p: AutoParcel, reason: Reason, say: string, next = nextOf(reason)): AlertInput => ({
  kind: 'left_without_scan', key: `left_without_scan:auto:${p.order}:${p.number}:${reason}`, orders: p.orders,
  headline: TRAIL_REASONS.includes(reason) ? `${p.read}'s tracking of ${p.number} needs a look; Qimati${p.order} was not fulfilled.` : `${p.read} has parcel ${p.number}; Qimati${p.order} was not fulfilled.`,
  lines: [`Why: ${say}`, ...next],
})

/** A parcel some of whose boxes the courier has and some not (the lead's words, re-check 3). */
const boxesAlert = (p: AutoParcel, waiting: readonly string[], first: number): AlertInput => {
  const scanned = [p.number, ...p.boxes].filter(number => !waiting.includes(number))
  return { kind: 'left_without_scan', key: `left_without_scan:auto:${p.order}:${p.number}:box_waits`, orders: p.orders,
    headline: `${scanned.length === 1 ? 'One box' : `${scanned.length} boxes`} of Qimati${p.order} ${scanned.length === 1 ? 'is' : 'are'} with ${p.read}, ${waiting.length === 1 ? 'the other is' : `${waiting.length} others are`} not.`,
    lines: [`${waiting.join(', ')}: no scan; ${scanned.join(', ')}: scanned at ${at(first)}.`, 'Nothing is fulfilled.', 'Ask the owner.'] }
}

/** One run (every 10 minutes 11:30 to 21:00 IST, and 08:50). Safe twice at once: the engine sends one fulfilment per order
 * per number (R7.11), alerts are keyed, events are written when a number's decision changes. */
export async function autoFulfil(now: Date, deps: AutoDeps): Promise<AutoOutcome> {
  const day = istDay(now)
  if (deps.mode === 'off') return { mode: 'off', day }
  const { clock = Date.now, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = deps
  const start = clock(), since = new Date(now.getTime() - DAYS * DAY_MS).toISOString()
  const [rows, stored] = await Promise.all([deps.slips(since), deps.state(STATE_KEY)])
  const before = ((stored as Partial<AutoState> | null)?.numbers ?? {}) as Record<string, AutoEntry>
  // Shadow is the trial beside the staff's scan (lead, 16 Dec): a parcel staff fulfilled today is still read, once, so its
  // courier's proof and the job's own checks can be set against what staff did (the 21:05 trial lines, scripts/auto-trial.ts).
  const trial = deps.mode === 'shadow', found = parcelsOf(rows, trial ? new Date(`${day}T00:00:00+05:30`).toISOString() : undefined)
  const judged = found.filter(p => trial && before[p.number]?.verdict)
  const booked = new Map([...await deps.booked(found.flatMap(p => [p.number, ...p.boxes]))].map(([number, time]) => [number, Date.parse(time)]))
  const bookedAt = (p: AutoParcel) => booked.get(p.number) ?? Date.parse(p.printed)
  // The longest unread first, and among numbers never asked the oldest booking first, so no parcel is starved when one run
  // cannot read them all (partner round 3, "shared key").
  // Partner round 5: ordered by the last attempt, answered or not, so a number that timed out waits behind the rest.
  const triedAt = (p: AutoParcel) => Date.parse(before[p.number]?.triedAt ?? before[p.number]?.askedAt ?? '') || 0
  const parcels = found.filter(p => bookedAt(p) >= Date.parse(since) && !judged.includes(p)).sort((a, b) => triedAt(a) - triedAt(b) || bookedAt(a) - bookedAt(b))
  const minutes = istMinutes(now), dtdcOpen = minutes >= DTDC_FROM || minutes < MORNING_UNTIL
  /** The trails of a few parcels at a time, so the first proven parcels go while the rest are still to read. */
  const asked = new Set<string>(), answered: Record<CourierId, { asked: number; answered: number }> = { DTDC: { asked: 0, answered: 0 }, Delhivery: { asked: 0, answered: 0 } }
  const readTrails = async (batch: readonly AutoParcel[]): Promise<Map<string, Trail>> => {
    const trails = new Map<string, Trail>()
    if (clock() >= start + RUN_MS) return trails
    await Promise.all((['DTDC', 'Delhivery'] as const).map(async id => {
      const read = deps.trails[id], numbers = batch.filter(p => p.read === id && (id !== 'DTDC' || dtdcOpen)).flatMap(p => [p.number, ...p.boxes])
      if (!read || !numbers.length) return
      // Only a number the courier was really sent counts as asked: a slow run stops part way (partner round 4, failure 7).
      const track = (part: readonly string[]) => { for (const number of part) if (!asked.has(number)) { asked.add(number); answered[id].asked++ } return read(part) }
      for (const [number, trail] of await readStates({ id, track }, numbers, start + RUN_MS, { clock, sleep })) { trails.set(number, trail); answered[id].answered++ }
    }))
    return trails
  }

  const printed = new Map(rows.map(row => [row.order_id, row.printed_at]))
  const entries: Record<string, AutoEntry> = Object.fromEntries(judged.map(p => [p.number, before[p.number]])), unknownTypes = new Map<string, { courier: CourierId; type: string; number: string; order: number }>()
  const n = { read: 0, unread: 0, later: 0, waiting: 0, proven: 0, fulfilled: 0, wouldFulfil: 0, skipped: 0, done: 0, errors: 0 }, alerts = { raised: 0, already: 0, failed: 0 }
  let trails = new Map<string, Trail>()
  for (const [i, p] of parcels.entries()) {
    if (i % BATCH === 0) trails = await readTrails(parcels.slice(i, i + BATCH))
    // `askedAt` moves only when the courier answered for it, so a number a slow run never reached is read first next time.
    const was = before[p.number], read = trails.has(p.number), sent = asked.has(p.number), lastAsked = read ? now.toISOString() : was?.askedAt
    const tried = sent ? now.toISOString() : was?.triedAt, unread = read ? 0 : sent ? (was?.unread ?? 0) + 1 : was?.unread
    const base = { courier: p.read, orders: p.orders, booked: new Date(bookedAt(p)).toISOString(), ...(lastAsked ? { askedAt: lastAsked } : {}), ...(tried ? { triedAt: tried } : {}), ...(unread ? { unread } : {}) }
    const set = (decision: Decision, extra: Partial<AutoEntry> = {}) => { entries[p.number] = { ...base, decision, ...extra } }
    // Not asked this run (DTDC before 16:35, the run's time used up): it keeps what the last run said, and the next run
    // decides; never asked yet, it could not be read. A courier asked that did not answer: `unread` below.
    const keep = () => { entries[p.number] = was ? { ...was, ...base } : { ...base, decision: 'unread' } }
    const skip = async (reason: Reason, say: string, proof?: AutoEntry['proof'], next?: string[]) => {
      set('skipped', { reason, ...(proof ? { proof } : {}) }); n.skipped++
      if (was?.decision !== 'skipped' || was.reason !== reason) await deps.record('auto.skipped', { mode: deps.mode, number: p.number, courier: p.read, orders: p.orders, reason, say, proof: proof ?? null }, ACTOR)
      if (deps.mode === 'on') alerts[await deps.alert(alertOf(p, reason, say, next))]++
    }
    if (!trails.has(p.number)) { if (asked.has(p.number)) set('unread'); else keep(); n.unread++; continue }
    n.read++
    const pre = beforeScan(p, trails, booked)
    if (pre.kind === 'wait') {
      set('wait', pre.boxes ? { boxes: pre.boxes } : {}); n.waiting++
      // One box with the courier and another not, 4 hours after the first box's scan: one alert, to the owner and the team
      // (partner round 4, failure 7; re-check 3, defect 2). The parcel keeps waiting; the 21:05 report lists it.
      if (pre.boxes && pre.first !== undefined && now.getTime() - pre.first >= BOX_WAIT_MS && deps.mode === 'on') {
        const input = boxesAlert(p, pre.boxes, pre.first), outcome = await deps.alert(input)
        alerts[outcome]++
        if (outcome === 'raised') await deps.team?.(input).catch(cause => console.error('auto-fulfil: the team was not told', p.number, cause instanceof Error ? cause.message : String(cause)))
      }
      for (const type of pre.unknown ?? []) if (!unknownTypes.has(`${p.read}:${type}`)) unknownTypes.set(`${p.read}:${type}`, { courier: p.read, type, number: p.number, order: p.order })
      continue
    }
    if (pre.kind === 'alert') { await skip(pre.reason, pre.say, pre.at !== undefined && pre.by ? { at: new Date(pre.at).toISOString(), by: pre.by } : undefined); continue }
    n.proven++
    const proof = { at: new Date(pre.at).toISOString(), by: pre.by }
    // Proven, but the run's time is used up: picked up, decided at the next run.
    if (clock() >= start + RUN_MS) { set('wait', { proof }); n.later++; continue }
    try {
      const dry = await dryScan(p.number, deps.scan)
      // The boxes the engine would put on the fulfilment are the boxes whose scans were read (partner round 4, failure 6).
      if (dry.boxes && !sameSet(dry.boxes, p.boxes)) { await skip('changed', boxesSay(dry.boxes), proof); continue }
      // The guard's marks on every order the engine puts in the parcel and on each of its numbers (partner round 3, failure 1:
      // Shopify may show an order In progress while its release page still waits).
      const members = dry.members?.length ? dry.members : [p.orderId]
      // Every order of the parcel, as the engine put it together.
      const named = () => members.map(id => ({ id, name: dry.orders?.get(id)?.name ?? (id === p.orderId ? `Qimati${p.order}` : id), printed: printed.get(id) ?? null }))
      const marks = await deps.guard({ courier: p.read, numbers: [p.number, ...p.boxes], orderIds: members })
      const plain = plainOf(dry, { id: p.orderId, name: `Qimati${p.order}`, number: p.number, courier: p.read }, marks)
      if (plain.kind === 'done') {
        // Shadow: fulfilled by someone else, what the job would have done, once. Their scan ran the engine's checks on what
        // they sent, so the job sends only if every member went with this very number (a member left out, as for a partner at
        // another address, is the live job's `partner`) and none was held when the slip printed (R7.8 is a person's); then its
        // own checks: hold marks, kept numbers, late pages (re-check 4, trial defect 1).
        const name = (id: string) => dry.orders?.get(id)?.name ?? id
        const out = members.find(id => { const order = dry.orders?.get(id); return !order || !sameNumber(order, p.number) })
        const travelled = members.find(id => id !== p.orderId && !!dry.orders?.get(id) && !!p.held?.includes(num(name(id))))
        const partner = out ? `${name(out)} is not fulfilled with ${p.number}.` : travelled ? oddSay(name(travelled), 'lifted', '') : null
        const late = trial && !marks.held.length && !marks.kept.length && !partner ? latePage(await deps.pages(members), p.number, named(), pre, p.read, bookedAt(p)) : null
        const verdict = trial ? (marks.held.length ? 'held' : marks.kept.length ? 'kept' : partner ? 'partner' : late ? 'late_page' : 'send') : undefined
        if (verdict) await deps.record('auto.after_staff', { number: p.number, courier: p.read, orders: p.orders, proof, verdict, say: verdict === 'partner' ? partner : late?.say ?? null }, ACTOR)
        set('done', { proof, ...(verdict ? { verdict } : {}) }); n.done++; continue
      }
      if (plain.kind === 'alert' && !plain.travels) { await skip(plain.reason, plain.say, proof, plain.next); continue }
      const late = latePage(await deps.pages(members), p.number, named(), pre, p.read, bookedAt(p))
      if (late) { await skip('late_page', late.say, proof, nextOf('late_page', late.name)); continue }
      // An R7.8 partner is named only when it is the one thing that fails (partner round 4, failure 6).
      if (plain.kind === 'alert') { await skip(plain.reason, plain.say, proof, plain.next); continue }
      const scope = outOfScope(p, members.length > 1)
      if (scope) { await skip(scope, scope === 'boxes' ? `It has ${1 + p.boxes.length} boxes; the courier's scan does not fulfil a parcel of several boxes.` : 'It travels with other orders; the courier\'s scan does not fulfil a club.', proof); continue }
      if (deps.mode === 'shadow') {
        set('would_fulfil', { proof }); n.wouldFulfil++
        if (was?.decision !== 'would_fulfil') await deps.record('auto.would_fulfil', { number: p.number, courier: p.read, orders: plain.send.map(order => order.name), proof }, ACTOR)
        continue
      }
      // The parcel as checked: the engine sends nothing if it finds other orders or kinds (`Changed`), or other boxes.
      const already = plain.confirm.lines.filter(line => line.kind === 'already' && line.orderId !== p.orderId).map(line => line.orderId)
      const live = await scanParcel(p.number, ACTOR, heldTo(courierScan(deps.scan), p.number, p.boxes, already), plain.confirm)
      if (live.title === 'Changed') { await skip('changed', 'Its orders changed between Loupe\'s check and the send; nothing was sent.', proof); continue }
      if (live.fulfilled > 0) {
        set('fulfilled', { proof }); n.fulfilled += live.fulfilled
        await deps.record('auto.fulfilled', { number: p.number, courier: p.read, proof, title: live.title, fulfilled: live.fulfilled, orders: live.lines.map(line => ({ order: line.orderName, tone: line.tone })) }, ACTOR)
      }
      if (live.title === 'Not finished') await skip('failed', [live.say, ...live.lines.filter(line => line.tone === 'red').map(line => `${line.orderName}: ${line.say}`)].join(' '), proof)
      else if (!live.fulfilled) set(live.title === 'Already fulfilled' ? 'done' : 'wait', { proof }) // changed or busy since the read: decided again next run
    } catch (cause) {
      if (cause instanceof ParcelChanged) { await skip('changed', cause.message, proof); continue }
      // A read failed before anything was sent (the engine throws only then): nothing is decided for this parcel now; told
      // once it has failed on 3 runs in a row.
      const why = cause instanceof Error ? cause.message : String(cause), errors = (was?.decision === 'error' ? was.errors ?? 0 : 0) + 1
      console.error('auto-fulfil: parcel not decided', p.number, why)
      set('error', { errors, proof }); n.errors++
      if (errors >= ERRORS_TOLD) {
        const say = `Loupe could not check it on ${errors} runs in a row: ${why}`
        if (errors === ERRORS_TOLD) await deps.record('auto.skipped', { mode: deps.mode, number: p.number, courier: p.read, orders: p.orders, reason: 'errors', say, proof }, ACTOR)
        // Its own key, apart from a failed send's; the scan would hit the same failing read, so the owner looks.
        if (deps.mode === 'on') alerts[await deps.alert(alertOf(p, 'errors', say))]++
      }
    }
  }
  // A courier that answered nothing: once a day, so a silent evening is never mistaken for parcels still in the office.
  // Or numbers it was sent and did not answer on 3 runs in a row while it answered others (partner round 5): the same alert.
  if (deps.mode === 'on') for (const id of ['DTDC', 'Delhivery'] as const) {
    const { asked: count, answered: got } = answered[id], silent = SILENT[id], key = `left_without_scan:auto:unread:${id}:${day}`
    const stuck = Object.entries(entries).filter(([, entry]) => entry.courier === id && (entry.unread ?? 0) >= UNREAD_TOLD)
    if (count >= silent.least && !got && minutes >= silent.from) alerts[await deps.alert({ kind: 'left_without_scan', key, orders: [],
      headline: `${id}'s tracking could not be read: 0 of ${count} numbers answered.`, lines: ['Its parcels are not fulfilled from the courier\'s scan while this lasts.', 'Ask the owner.'] })]++
    else if (stuck.length) alerts[await deps.alert({ kind: 'left_without_scan', key, orders: [...new Set(stuck.flatMap(([, entry]) => entry.orders))].sort((a, b) => a - b),
      headline: `${id}'s tracking of ${stuck.length} number${stuck.length === 1 ? '' : 's'} could not be read on ${UNREAD_TOLD} runs in a row.`,
      lines: [...Array.from({ length: Math.ceil(stuck.length / 15) }, (_, i) => `${stuck.slice(i * 15, i * 15 + 15).map(([number]) => number).join(', ')}.`), `${stuck.length === 1 ? 'Its parcels are' : 'Their parcels are'} not fulfilled from the courier's scan while this lasts.`, 'Ask the owner.'] })]++
  }
  // A courier event Loupe does not know, on a parcel with no proof yet: once a day per type, so a person classifies it.
  if (deps.mode === 'on') for (const { courier, type, number, order } of unknownTypes.values()) {
    alerts[await deps.alert({ kind: 'left_without_scan', key: `left_without_scan:auto:type:${courier}:${type.replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 60)}:${day}`, orders: [order],
      headline: `${courier} sent an event Loupe does not know: ${type || 'no status'}.`, lines: [`First seen on ${number} (Qimati${order}).`, 'Parcels showing it are not fulfilled from the courier\'s scan until Loupe knows it.'] })]++
  }
  await deps.save(STATE_KEY, { at: now.toISOString(), mode: deps.mode, numbers: entries } satisfies AutoState)
  const outcome: AutoOutcome = { mode: deps.mode, day, parcels: parcels.length, ...n, alerts }
  await deps.record('auto.run', { ...outcome }, ACTOR)
  return outcome
}
