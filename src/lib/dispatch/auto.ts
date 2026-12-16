import { delhiveryProof, dtdcProof, readStates, type Proof, type Trail, type TrailRead } from '@/lib/couriers/proof'
import type { CourierId } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { numbersOf, type MorningSlip } from '@/lib/flow/morning'
import type { AlertInput } from '@/lib/flow/types'
import type { SlipPrintRow } from '@/lib/slips/types'
import { istMinutes } from '@/lib/slips/auto'
import { holdReason, num } from '@/lib/slips/plan'
import { DELHIVERY_WAYBILL } from './carrier'
import { scanParcel, type ScanDeps, type ScanOutcome } from './scan'
import { sameNumber, scanCarrier, SENDS, type ScanExpectation, type ScanKind } from './scan-plan'
import type { DispatchOrderDetail } from './types'
import { latePage, type PageFact } from './auto-pages'
import { alertOf, boxesAlert, cannotRelease, holdNext, nextOf, noticedSay, oddSay } from './auto-words'
import { idTail } from './hold-notice'
export { bookedTimes, LATE_HUB_MS, LATE_PICKUP_MS, latePage, LEAVES_FROM, leftFrom, type PageFact } from './auto-pages'

/**
 * Fulfilment from the courier's scan (D217, design P3). This file decides WHEN; the scan engine (`scanParcel`, unchanged)
 * fulfils, with the actor "courier scan". A number Loupe booked is fulfilled only when its courier's trail proves the
 * pickup of every box (`couriers/proof.ts`), the engine, run first on reads only, would send the parcel (the carrying order at
 * once, or a confirm whose every other order is sent: In progress, or older and held at print, R7.8), the parcel's newest
 * order is not on hold and carries no hold mark or notice (owner, 16 Dec: the newest order decides for the whole parcel;
 * pieces are never taken out of a clubbed parcel), no number of it was kept live (the late-hold guard, D215), and no order
 * of it had a page printed after the parcel's own and shortly before the proof (2 h before a pickup scan, 4 h before a later
 * first scan). One order that fails stops the whole parcel (owner, 16 Dec): one alert and an `auto.skipped` event, never a
 * fulfilment.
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
 * `outside`: the orders its slip recorded as held when it printed that are newer than the carrying order and do not ride on
 * it: they keep their own slip, so their pieces are not in the parcel and none is its newest order. */
export interface AutoParcel { number: string; courier: CourierId; read: CourierId; mismatch: boolean; boxes: string[]; order: number; orderId: string; orders: number[]; printed: string; outside?: number[] }
/** `errors`: its checks failed on 3 runs in a row (a read of Loupe's or Shopify's, never the courier's). `held`: the parcel's
 * newest order is on hold or carries a hold mark or notice; `kept`: a number of it was kept live (D215). `changed`: the parcel the engine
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
    const held = [...new Set([...row.strip.heldWith, ...row.strip.with.filter(item => item.status === 'HOLD').map(item => item.number)])]
    out.set(own, { number: own, courier, read, mismatch: carrier === 'mismatch', boxes, order: row.order_number, orderId: row.order_id, orders: [...new Set([row.order_number, ...row.strip.with.map(item => item.number), ...row.strip.heldWith, ...riders])].sort((a, b) => a - b), printed: row.printed_at,
      outside: held.filter(number => number > row.order_number && !riders.includes(number)) })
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
 * release page has not printed yet), and the parcel's numbers kept live (a `picked_up` cancel row). `noticed`: orders Shopify
 * reported a hold on after their last slip printed (partner item 2; `hold-notice.ts`), with the hold's time. */
export interface Marks { held: readonly string[]; kept: readonly string[]; noticed?: readonly { id: string; at: number }[] }
/** `confirm`: the parcel as checked, handed to the live engine, which sends nothing if it finds another (`Changed`); `release`:
 * the older orders held at print whose hold the engine releases at that send (R7.8). `next`: what a person does, where the
 * reason alone does not say it. */
export type Plain = { kind: 'fulfil'; send: { id: string; name: string }[]; release: { id: string; name: string }[]; confirm: ScanExpectation } | { kind: 'done' } | { kind: 'alert'; reason: Reason; say: string; next?: string[] }
const NO_MARKS: Marks = { held: [], kept: [] }
/** The carrying order and its number; `outside`: AutoParcel's. */
export interface Carrying { id: string; name: string; number: string; courier: CourierId; outside?: readonly number[] }
/** The parcel's newest order, which decides for the whole parcel (owner, 16 Dec): the highest order number among its orders,
 * the carrying order and every partner or rider. The order number decides, never a print time. */
export const newestOf = <T extends { name: string }>(orders: readonly T[]): T => orders.reduce((a, b) => (num(b.name) > num(a.name) ? b : a))
/** The engine's side and the guard's marks, pure: what the job sends, nothing left to send, or the one reason it sends
 * nothing (owner, 16 Dec: one order that fails stops the whole parcel, the carrying order too). The newest order decides
 * (owner, 16 Dec, from how the floor works: pieces are never taken out of a clubbed parcel): on hold, or with a hold mark or a
 * hold noticed after its slip, it stops the parcel; an older order's hold, mark or notice does not, and an older order held at
 * print (R7.8) is released by the engine at the send, as at a person's confirm. Every other order the engine puts in the
 * parcel is sent (each line of a confirm; on a direct send the carrying order and its partners, all already sent), or already
 * sent with this very number (one sent with another is a person's, partner round 4); an older order on hold whose line the
 * engine leaves stops the parcel (the engine cannot release that hold); no number is kept live. Named first: the newest
 * order's hold, then a kept number, then the other reasons. */
export function plainOf({ outcome, wrote, orders, members }: DryAnswer, carrying: Carrying, marks: Marks = NO_MARKS): Plain {
  if (wrote === 'update') return { kind: 'alert', reason: 'resent', say: 'It was sent again; Loupe does not change the tracking of a re-send by itself.' }
  // The engine releases a hold only at a confirm, which its read-only run never sends.
  if (wrote === 'release') return { kind: 'alert', reason: 'partner', say: 'The engine would release a hold without a confirm; nothing was sent.' }
  type Fail = { rank: number; reason: Reason; say: string; next?: string[] }
  type Line = { orderId: string; kind: ScanKind; name: string; say: string }
  const lines: Line[] | null = outcome.confirm
    ? outcome.confirm.lines.map((line, i) => ({ ...line, name: outcome.lines[i]?.orderName ?? line.orderId, say: outcome.lines[i]?.say ?? '' }))
    : wrote === 'send' ? [{ orderId: carrying.id, kind: 'fulfil', name: carrying.name, say: '' }, ...(members ?? []).filter(id => id !== carrying.id).map((id): Line => {
      const name = orders?.get(id)?.name ?? id
      return { orderId: id, kind: 'already', name, say: `${name} is already fulfilled with another number.` }
    })] : null
  // Every order of the parcel as the engine put it together (on a stop, the orders it read), but one that keeps its own slip.
  const inside = (lines ?? (members?.length ? members : [carrying.id]).map(id => ({ orderId: id, name: orders?.get(id)?.name ?? (id === carrying.id ? carrying.name : id) })))
    .filter(one => !carrying.outside?.includes(num(one.name)))
  const newest = newestOf(inside), holdOf = (id: string) => { const now = orders?.get(id); return now ? holdReason(now) : '' }
  const top = ((): Fail | null => {
    if (lines?.find(line => line.orderId === newest.orderId)?.kind === 'already') return null // it left already
    const hold = holdOf(newest.orderId), noticed = marks.noticed?.find(one => one.id === newest.orderId)
    const say = hold ? `${newest.name} is on hold (${hold}).` : marks.held.includes(newest.orderId) ? `${newest.name} was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.`
      : noticed ? noticedSay(newest.name, noticed.at) : ''
    return say ? { rank: 0, reason: 'held', say, next: holdNext(newest.name) } : null
  })()
  const kept: Fail | null = marks.kept.length ? { rank: 1, reason: 'kept', say: `Its number ${marks.kept.join(', ')} was kept live after a late hold.` } : null
  const stuck = (id: string, name: string): Fail | null => {
    const hold = id !== newest.orderId && inside.some(one => one.orderId === id) ? holdOf(id) : ''
    return hold ? { rank: 2, reason: 'partner', say: cannotRelease(name, hold) } : null
  }
  const first = (fails: readonly (Fail | null)[]): Plain | null => {
    const fail = fails.filter((one): one is Fail => !!one).sort((a, b) => a.rank - b.rank)[0]
    return fail ? { kind: 'alert', reason: fail.reason, say: fail.say, ...(fail.next ? { next: fail.next } : {}) } : null
  }
  if (!lines) {
    if (outcome.title === 'Already fulfilled' || outcome.title === 'Fulfilled') return { kind: 'done' }
    return first([top, kept, stuck(carrying.id, carrying.name)]) ?? { kind: 'alert', reason: 'stop', say: outcome.say }
  }
  const sentHere = (id: string) => { const now = orders?.get(id); return !!now && !!sameNumber(now, carrying.number) }
  const odd = (line: Line): Fail => ({ rank: 2, reason: 'partner', say: oddSay(line.name, line.say) })
  const fail = first([top, kept, ...lines.map((line): Fail | null => (line.kind === 'already' ? (line.orderId === carrying.id || sentHere(line.orderId) ? null : odd(line))
    : SENDS.includes(line.kind) ? null : stuck(line.orderId, line.name) ?? odd(line)))])
  if (fail) return fail
  const pick = (kinds: readonly ScanKind[]) => lines.filter(line => kinds.includes(line.kind)).map(line => ({ id: line.orderId, name: line.name }))
  const send = pick(SENDS)
  return send.length ? { kind: 'fulfil', send, release: pick(['release']), confirm: outcome.confirm ?? { number: carrying.number, lines: lines.map(line => ({ orderId: line.orderId, kind: line.kind })) } } : { kind: 'done' }
}
/** With CLUBS_BY_JOB off: a parcel of several boxes, or of several orders (booked so, or found so by the engine), is a person's. */
export const outOfScope = (p: Pick<AutoParcel, 'boxes' | 'orders'>, partners: boolean, clubs: boolean = CLUBS_BY_JOB): Reason | null =>
  clubs ? null : p.boxes.length ? 'boxes' : p.orders.length > 1 || partners ? 'club' : null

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
/** The live engine without the writes a courier's scan never makes, whatever reaches it: a hold release of any fulfilment
 * order but those the job checked (`release`: an older order's held at print, the newest order free; owner, 16 Dec) and a
 * re-send's tracking. `plainOf` never confirms a parcel that needs another. */
export const courierScan = (live: ScanDeps, release: readonly string[] = []): ScanDeps => ({ ...live,
  releaseHolds: async holds => {
    if (!holds.every(hold => release.includes(hold.fulfillmentOrderId))) throw new Error('Loupe lifts from the courier\'s scan only the holds it checked.')
    return live.releaseHolds(holds)
  },
  updateTracking: async () => { throw new Error('Loupe never changes a re-send from the courier\'s scan.') } })

/** `unread`: the courier did not answer for it; `error`: its checks failed (`errors`, runs in a row); never "waiting". */
export type Decision = 'wait' | 'unread' | 'error' | 'would_fulfil' | 'fulfilled' | 'skipped' | 'done'
/** `triedAt`: the last run its courier was sent it, answered or not, for the order of the reads (partner round 5: a number
 * that timed out goes to the back); `askedAt`: the last run its courier answered for it; `unread`: runs in a row it was sent
 * and not answered, `unreadBoxes` the same for each extra box; `boxes`: its numbers still without a scan beside a proven
 * one; `verdict` (shadow): what the job's own checks said of a parcel someone else fulfilled. */
export interface AutoEntry { courier: CourierId; orders: number[]; booked: string; decision: Decision; reason?: Reason; proof?: { at: string; by: string }; errors?: number; askedAt?: string; triedAt?: string; unread?: number; unreadBoxes?: Record<string, number>; boxes?: string[]; verdict?: 'send' | Reason }
/** `auto:last`: what the last run decided for each number still looked at; the day report's waiting list. */
/** `unreadTold`: the numbers already named in a "could not be read" alert that IST day (each at most once a day). */
export interface AutoState { at: string; mode: AutoMode; numbers: Record<string, AutoEntry>; unreadTold?: { day: string; numbers: string[] } }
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
  /** Shopify's hold notices recorded since then (`hold-notice.ts`): the fulfilment order and the hold's time. Absent: none. */
  holds?(since: string): Promise<{ fulfillmentOrder: string; at: string }[]>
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

/** One run (every 10 minutes 11:30 to 21:00 IST, and 08:50). Safe twice at once: the engine sends one fulfilment per order
 * per number (R7.11), alerts are keyed, events are written when a number's decision changes. */
export async function autoFulfil(now: Date, deps: AutoDeps): Promise<AutoOutcome> {
  const day = istDay(now)
  if (deps.mode === 'off') return { mode: 'off', day }
  const { clock = Date.now, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = deps
  const start = clock(), since = new Date(now.getTime() - DAYS * DAY_MS).toISOString()
  const [rows, stored, notices] = await Promise.all([deps.slips(since), deps.state(STATE_KEY), deps.holds?.(since) ?? []])
  const readAt = now.toISOString()
  const before = ((stored as Partial<AutoState> | null)?.numbers ?? {}) as Record<string, AutoEntry>, lastTold = (stored as Partial<AutoState> | null)?.unreadTold
  const unreadTold = new Set(lastTold?.day === day ? lastTold.numbers : [])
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
    // Each extra box counted too: runs in a row it was sent and not answered (partner round 6, item 8).
    const unreadBoxes = Object.fromEntries(p.boxes.flatMap(box => { const runs = trails.has(box) ? 0 : asked.has(box) ? (was?.unreadBoxes?.[box] ?? 0) + 1 : was?.unreadBoxes?.[box] ?? 0; return runs ? [[box, runs]] : [] }))
    const base = { courier: p.read, orders: p.orders, booked: new Date(bookedAt(p)).toISOString(), ...(lastAsked ? { askedAt: lastAsked } : {}), ...(tried ? { triedAt: tried } : {}), ...(unread ? { unread } : {}),
      ...(Object.keys(unreadBoxes).length ? { unreadBoxes } : {}) }
    const set = (decision: Decision, extra: Partial<AutoEntry> = {}) => { entries[p.number] = { ...base, decision, ...extra } }
    // Not asked this run (DTDC before 16:35, the run's time used up): it keeps what the last run said, and the next run
    // decides; never asked yet, it could not be read. A courier asked that did not answer: `unread` below.
    const keep = () => { entries[p.number] = was ? { ...was, ...base } : { ...base, decision: 'unread' } }
    const skip = async (reason: Reason, say: string, proof?: AutoEntry['proof'], next?: string[]) => {
      set('skipped', { reason, ...(proof ? { proof } : {}) }); n.skipped++
      if (was?.decision !== 'skipped' || was.reason !== reason) await deps.record('auto.skipped', { mode: deps.mode, number: p.number, courier: p.read, orders: p.orders, reason, say, proof: proof ?? null }, ACTOR)
      if (deps.mode === 'on') alerts[await deps.alert(alertOf(p, reason, say, next))]++
    }
    // One box with the courier and another not, 4 hours after the first box's scan: one alert, to the owner and the team
    // (partner round 4, failure 7; re-check 3, defect 2). The parcel keeps waiting; the 21:05 report lists it.
    const boxWarning = async (waiting: readonly string[], first: number) => {
      if (now.getTime() - first < BOX_WAIT_MS || deps.mode !== 'on') return
      const input = boxesAlert(p, waiting, first), outcome = await deps.alert(input)
      alerts[outcome]++
      if (outcome === 'raised') await deps.team?.(input).catch(cause => console.error('auto-fulfil: the team was not told', p.number, cause instanceof Error ? cause.message : String(cause)))
    }
    const pre = beforeScan(p, trails, booked)
    if (!trails.has(p.number)) {
      // Not read this run; a box of it proven beside it still warns (partner round 6, item 8: the main unread, a box proven).
      const waiting = pre.kind === 'wait' && pre.boxes && pre.first !== undefined ? pre : null
      if (asked.has(p.number)) set('unread', waiting ? { boxes: waiting.boxes } : {}); else keep()
      n.unread++
      if (waiting) await boxWarning(waiting.boxes!, waiting.first!)
      continue
    }
    n.read++
    if (pre.kind === 'wait') {
      set('wait', pre.boxes ? { boxes: pre.boxes } : {}); n.waiting++
      if (pre.boxes && pre.first !== undefined) await boxWarning(pre.boxes, pre.first)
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
      // Its newest order, which decides for the whole parcel (owner, 16 Dec); never one that keeps its own slip.
      const newest = () => newestOf(named().filter(order => !p.outside?.includes(num(order.name))))
      const [guarded, pages] = await Promise.all([deps.guard({ courier: p.read, numbers: [p.number, ...p.boxes], orderIds: members }), deps.pages(members)])
      // Shopify's hold notices on an order of the parcel after its last slip printed (partner item 2): a hold placed and lifted
      // between two watcher reads, which leaves no mark and no page. Its last paper page, else its row, else the booking.
      const lastSlip = (id: string) => {
        const paper = pages.filter(page => page.order_id === id && page.printed_at && page.batch_id !== null).map(page => Date.parse(page.printed_at!))
        return paper.length ? Math.max(...paper) : printed.has(id) ? Date.parse(printed.get(id)!) : bookedAt(p)
      }
      const noticedIn = (list: readonly { fulfillmentOrder: string; at: string }[]) => members.flatMap(id => {
        const mine = new Set((dry.orders?.get(id)?.fulfillmentOrders ?? []).map(fo => idTail(fo.id))), after = lastSlip(id)
        const times = list.filter(one => mine.has(idTail(one.fulfillmentOrder))).map(one => Date.parse(one.at)).filter(time => time > after).sort((a, b) => a - b) // up to the moment of the read (partner round 6: no cut-off from the run's start)
        return times.length ? [{ id, at: times[0] }] : []
      })
      const marks: Marks = { ...guarded, noticed: noticedIn(notices) }
      const plain = plainOf(dry, { id: p.orderId, name: `Qimati${p.order}`, number: p.number, courier: p.read, outside: p.outside ?? [] }, marks)
      if (plain.kind === 'done') {
        // Shadow: fulfilled by someone else, what the job would have done, once. Their scan ran the engine's checks on what
        // they sent, so the job sends only if every member went with this very number (a member left out, as for a partner at
        // another address, is the live job's `partner`); then its own checks: a hold mark or notice on the newest order (an
        // older order's, held at print or after, goes with the parcel: owner, 16 Dec), kept numbers, late pages.
        const name = (id: string) => dry.orders?.get(id)?.name ?? id, top = newest().id
        const out = members.find(id => { const order = dry.orders?.get(id); return !order || !sameNumber(order, p.number) })
        const partner = out ? `${name(out)} is not fulfilled with ${p.number}.` : null
        const heldMark = marks.held.includes(top) || !!marks.noticed?.some(one => one.id === top)
        const late = trial && !heldMark && !marks.kept.length && !partner ? latePage(pages, p.number, named(), pre, p.read, bookedAt(p)) : null
        const verdict = trial ? (heldMark ? 'held' : marks.kept.length ? 'kept' : partner ? 'partner' : late ? 'late_page' : 'send') : undefined
        if (verdict) await deps.record('auto.after_staff', { number: p.number, courier: p.read, orders: p.orders, proof, verdict, say: verdict === 'partner' ? partner : late?.say ?? null }, ACTOR)
        set('done', { proof, ...(verdict ? { verdict } : {}) }); n.done++; continue
      }
      if (plain.kind === 'alert') { await skip(plain.reason, plain.say, proof, plain.next); continue }
      const late = latePage(pages, p.number, named(), pre, p.read, bookedAt(p))
      if (late) { await skip('late_page', late.say, proof, nextOf('late_page', late.names)); continue }
      const scope = outOfScope(p, members.length > 1)
      if (scope) { await skip(scope, scope === 'boxes' ? `It has ${1 + p.boxes.length} boxes; the courier's scan does not fulfil a parcel of several boxes.` : 'It travels with other orders; the courier\'s scan does not fulfil a club.', proof); continue }
      // A hold Shopify reported since this run's read on the parcel's newest order (an older order's goes with the parcel),
      // read again just before the send (or, in shadow, before "would fulfil"): the parcel stops before anything is written
      // (partner round 6, item 1).
      const top = newest(), lately = deps.holds ? noticedIn(await deps.holds(readAt)).find(one => one.id === top.id) : undefined
      if (lately) { await skip('held', noticedSay(top.name, lately.at), proof, holdNext(top.name)); continue }
      if (deps.mode === 'shadow') {
        set('would_fulfil', { proof }); n.wouldFulfil++
        if (was?.decision !== 'would_fulfil') await deps.record('auto.would_fulfil', { number: p.number, courier: p.read, orders: plain.send.map(order => order.name), ...(plain.release.length ? { released: plain.release.map(order => order.name) } : {}), proof }, ACTOR)
        continue
      }
      // The parcel as checked: the engine sends nothing if it finds other orders or kinds (`Changed`), or other boxes.
      const already = plain.confirm.lines.filter(line => line.kind === 'already' && line.orderId !== p.orderId).map(line => line.orderId)
      // The holds the engine may release at this send: those of the older orders held at print, as the job read them (R7.8).
      const freed = plain.release.flatMap(order => (dry.orders?.get(order.id)?.fulfillmentOrders ?? []).filter(fo => fo.status === 'ON_HOLD').map(fo => fo.id))
      const live = await scanParcel(p.number, ACTOR, heldTo(courierScan(deps.scan, freed), p.number, p.boxes, already), plain.confirm)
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
    // Each number on its own: a parcel's main and each of its boxes (partner round 6, item 8).
    const stuck = Object.entries(entries).filter(([, entry]) => entry.courier === id).flatMap(([number, entry]) => [...((entry.unread ?? 0) >= UNREAD_TOLD ? [[number, entry] as const] : []),
      ...Object.entries(entry.unreadBoxes ?? {}).filter(([, runs]) => runs >= UNREAD_TOLD).map(([box]) => [box, entry] as const)])
    if (count >= silent.least && !got && minutes >= silent.from) alerts[await deps.alert({ kind: 'left_without_scan', key, orders: [],
      headline: `${id}'s tracking could not be read: 0 of ${count} numbers answered.`, lines: ['Its parcels are not fulfilled from the courier\'s scan while this lasts.', 'Ask the owner.'] })]++
    else {
      // One alert this run for the numbers newly stuck, each named at most once a day (re-check 5: one stuck later in the day is
      // told on its own third run; re-check 6: a partial outage is one message, not one per number).
      // Only the first 10 are named; the rest are named by the next run's alert (re-check 7), each with its parcel's orders.
      const fresh = stuck.filter(([number]) => !unreadTold.has(number)), shown = fresh.slice(0, 10)
      if (fresh.length) {
        const names = fresh.map(([number]) => number), one = names.length === 1, hhmm = String(Math.floor(minutes / 60)).padStart(2, '0') + String(minutes % 60).padStart(2, '0')
        const outcome = await deps.alert({ kind: 'left_without_scan', key: `${key}:${hhmm}`, orders: [...new Set(shown.flatMap(([, entry]) => entry.orders))].sort((a, b) => a - b),
          headline: `${id}'s tracking of ${one ? names[0] : `${names.length} numbers`} could not be read on ${UNREAD_TOLD} runs in a row.`,
          lines: [...(one ? [] : [`${names.slice(0, 10).join(', ')}${names.length > 10 ? ` … and ${names.length - 10} more` : ''}.`]), `${one ? 'Its parcel is' : 'Their parcels are'} not fulfilled from the courier's scan while this lasts.`, 'Ask the owner.'] })
        alerts[outcome]++
        // Told only by the run whose alert went (re-check 7: a second run in the same minute gets `already` for this key).
        if (outcome === 'raised') for (const [number] of shown) unreadTold.add(number)
      }
    }
  }
  // A courier event Loupe does not know, on a parcel with no proof yet: once a day per type, so a person classifies it.
  if (deps.mode === 'on') for (const { courier, type, number, order } of unknownTypes.values()) {
    alerts[await deps.alert({ kind: 'left_without_scan', key: `left_without_scan:auto:type:${courier}:${type.replace(/[^A-Za-z0-9:_-]/g, '_').slice(0, 60)}:${day}`, orders: [order],
      headline: `${courier} sent an event Loupe does not know: ${type || 'no status'}.`, lines: [`First seen on ${number} (Qimati${order}).`, 'Parcels showing it are not fulfilled from the courier\'s scan until Loupe knows it.'] })]++
  }
  await deps.save(STATE_KEY, { at: now.toISOString(), mode: deps.mode, numbers: entries, ...(unreadTold.size ? { unreadTold: { day, numbers: [...unreadTold] } } : {}) } satisfies AutoState)
  const outcome: AutoOutcome = { mode: deps.mode, day, parcels: parcels.length, ...n, alerts }
  await deps.record('auto.run', { ...outcome }, ACTOR)
  return outcome
}
