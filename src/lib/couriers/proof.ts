import { BASE as DTDC_BASE, TIMEOUT_MS } from '@/lib/slips/dtdc'
import type { Courier, CourierId, Tracked } from './types'

/**
 * Proof that the courier has a parcel (D217): strict and pure. A trail proves the parcel was picked up at its first event
 * on the proof list, or it proves nothing. The lists are every event type of the real trails of 8 to 16 Dec 2026 (352
 * DTDC X numbers fulfilled 8 to 15 Dec, 67 more of Loupe's X series, 20 Delhivery waybills, and the live watch of 16 Dec),
 * each classified once. A type on neither list is unknown: it never proves and it is flagged so a person looks. A cancel
 * or a return leg anywhere, or a first proof older than Loupe's booking of the number, is never proof. `trackedState` in
 * dtdc.ts and delhivery.ts stays loose on purpose: it only shows and alerts (R6.7).
 */
export interface TrailEvent { type: string; at: number }
/** `status`: the courier's word for the parcel now (DTDC `status`, Delhivery `Status.StatusType`). */
export interface Trail { status: string; events: readonly TrailEvent[] }
export type Proof =
  | { proven: true; at: number; by: string }
  | { proven: false; why: 'waiting' }
  /** A return leg or a cancel (`by`), anywhere in the trail. */
  | { proven: false; why: 'blocked'; by: string }
  /** `at`/`by`: the first proof event when the trail has one; it does not count while an unknown type stands beside it. */
  | { proven: false; why: 'unknown'; unknown: string[]; at?: number; by?: string }
  /** The first proof event is older than Loupe's booking of the number. */
  | { proven: false; why: 'early'; at: number; by: string }

/** DTDC, from the trails (counts are events in tracks_dtdc.json). Proof: `pickup_completed` (the pickup scan, first proof of
 * 336 of 349 picked-up parcels), `booked_at_hub` (the Jaipur branch inscan, first proof of the other 13) and every event only
 * a parcel in DTDC's hands has: `inscan_at_hub`, `intransittohub`, `reachedathub`, `accept` (taken for delivery),
 * `attempted` (a delivery tried), `delivered`. */
export const DTDC_PROOF: ReadonlySet<string> = new Set(['pickup_completed', 'booked_at_hub', 'inscan_at_hub', 'intransittohub', 'reachedathub', 'accept', 'attempted', 'delivered'])
/** Before any pickup, all of them on parcels still in the office (`not_picked_up` on 31 numbers, some already at the hub). */
export const DTDC_PRE_PICKUP: ReadonlySet<string> = new Set(['softdata_upload', 'pickup_awaited', 'pickup_scheduled', 'assigned_to_hub', 'pickup_accepted', 'pickup_arrival', 'not_picked_up'])
/** Not proof: the pre-pickup events, and after a failed delivery, at the delivery branch, always followed there by another
 * try (9 trails): `return_to_branch`, `rtb_manifested` and `Unable to Deliver Today`; seen only after a proof, they never
 * prove. `softdata_update` (X1011887355, 17 Dec, a minute before its `pickup_completed`): the booking's data changed at
 * the pickup; it neither proves nor blocks, and alone it is not a pre-pickup trail, so nothing is cancelled on it. */
export const DTDC_NOT_PROOF: ReadonlySet<string> = new Set([...DTDC_PRE_PICKUP, 'return_to_branch', 'rtb_manifested', 'Unable to Deliver Today', 'softdata_update'])
/** A booking cancelled at DTDC (X1011864850 and 22 numbers of the series): never proof, whatever else the trail says. */
export const DTDC_BLOCK: ReadonlySet<string> = new Set(['cancelled'])
/** Seen only as DTDC's top-level `status` (18 parcels whose last event is `accept`). */
const DTDC_STATUS_ONLY: ReadonlySet<string> = new Set(['outfordelivery'])

/** Delhivery, as `ScanType:StatusCode` (counts are scans in tracks_dlv.json). Proof: `UD:X-PPOM` "Shipment picked up" (first
 * proof of all 20) and every scan after it inside Delhivery: origin centre, X-ray, weight, bags, trips, vehicles, hubs,
 * delays in line haul, out for delivery, the call to the consignee, delivered (`DL:EOD-38`). */
export const DELHIVERY_PROOF: ReadonlySet<string> = new Set([
  'UD:X-PPOM', 'UD:X-PIOM', 'UD:X-DWS', 'UD:S-XIN', 'UD:X-DBL1F', 'UD:X-DLL2F', 'UD:X-OLL4F', 'UD:X-ILL2F', 'UD:X-ILL1F', 'UD:X-IBD3F',
  'UD:CS-CSL', 'UD:X-OLL2F', 'UD:X-UNEX', 'UD:X-DDD3FD', 'UD:ST-114', 'UD:DLYLH-104', 'UD:DLYLH-105', 'UD:DLYLH-126', 'UD:DLYLH-133',
  'UD:DLYLH-136', 'UD:DLYLH-152', 'UD:DLYDC-101', 'UD:S-MAR', 'UD:S-TAT2', 'DL:EOD-38',
])
/** Not proof: every "Manifested" scan is booking-side: `X-UCI` "Manifest uploaded", `FMPUR-101` "Pickup scheduled",
 * `FMEOD-152` "Shipment not ready for pickup", `DTUP-203` "Package details changed by shipper" (live watch, 16 Dec), and
 * `DTUP-219` "Pincode updated by Addfix" (Qimati10699, 22 Dec, 8 seconds after its booking). */
export const DELHIVERY_NOT_PROOF: ReadonlySet<string> = new Set(['UD:X-UCI', 'UD:FMPUR-101', 'UD:FMEOD-152', 'UD:DTUP-203', 'UD:DTUP-219'])
/** The couriers' own pickup scans. A first proof that is any other event (DTDC's hub inscan for 13 of 349 parcels) came
 * 1.75 to 3.44 h after the parcel left the office. */
export const PICKUP_SCANS: ReadonlySet<string> = new Set(['pickup_completed', 'UD:X-PPOM'])
/** Scan types that are never proof (delhivery.ts: RT a return leg, PU a reverse pickup, CN cancelled), whatever the code. */
export const DELHIVERY_BLOCK_TYPES: ReadonlySet<string> = new Set(['RT', 'PU', 'CN'])
const DELHIVERY_STATUS: ReadonlySet<string> = new Set(['UD', 'DL'])

interface Rules { proof: ReadonlySet<string>; notProof: ReadonlySet<string>; status(status: string): boolean; blocked(type: string): boolean }
function prove(trail: Trail, bookedAt: number, rules: Rules): Proof {
  const blocked = [trail.status, ...trail.events.map(event => event.type)].find(type => rules.blocked(type))
  if (blocked !== undefined) return { proven: false, why: 'blocked', by: blocked }
  const unknown = [...new Set([...trail.events.map(event => event.type).filter(type => !rules.proof.has(type) && !rules.notProof.has(type)), ...(rules.status(trail.status) ? [] : [trail.status])])]
  // Stable: events of one time keep the courier's order, as the analysis read them.
  const first = [...trail.events].sort((a, b) => a.at - b.at).find(event => rules.proof.has(event.type))
  if (unknown.length) return { proven: false, why: 'unknown', unknown, ...(first ? { at: first.at, by: first.type } : {}) }
  if (!first) return { proven: false, why: 'waiting' }
  if (first.at < bookedAt) return { proven: false, why: 'early', at: first.at, by: first.type }
  return { proven: true, at: first.at, by: first.type }
}

const DTDC_STATUS: ReadonlySet<string> = new Set([...DTDC_PROOF, ...DTDC_NOT_PROOF, ...DTDC_STATUS_ONLY])
const DTDC_RULES: Rules = { proof: DTDC_PROOF, notProof: DTDC_NOT_PROOF, status: status => DTDC_STATUS.has(status), blocked: type => DTDC_BLOCK.has(type) }
/** Delhivery's status is `StatusType:Status` (`UD:Manifested`, `DL:Delivered`); its type decides. */
const DELHIVERY_RULES: Rules = { proof: DELHIVERY_PROOF, notProof: DELHIVERY_NOT_PROOF, status: status => DELHIVERY_STATUS.has(status.split(':')[0]), blocked: type => DELHIVERY_BLOCK_TYPES.has(type.split(':')[0]) }
/** `bookedAt`: when Loupe booked the number (epoch ms); a proof older than it is never this parcel's. */
export const dtdcProof = (trail: Trail, bookedAt: number): Proof => prove(trail, bookedAt, DTDC_RULES)
export const delhiveryProof = (trail: Trail, bookedAt: number): Proof => prove(trail, bookedAt, DELHIVERY_RULES)

// --- the answers --------------------------------------------------------------------------------------------------------

/** DTDC's /track answer (live, 8 Dec 2026): `status` and `events[]` with `type` and `event_time` (epoch ms) at the top level.
 * null = nothing readable (an error, the old shape, an event without its type or time): no decision is made on it. Live, 16
 * Dec (two reads): `reference_number` is always the number asked (`customer_reference_number` is Loupe's reference), so an
 * answer without it, or naming another number than `asked`, is not this number's (review 7). Nothing else of the answer is
 * kept: it also names the receiver. */
export function dtdcTrail(json: unknown, asked?: string): Trail | null {
  const answer = json as { status?: unknown; events?: unknown; reference_number?: unknown } | null
  if (!answer || !Array.isArray(answer.events)) return null
  const norm = (number: string) => number.replace(/\s+/g, '').toUpperCase()
  if (asked !== undefined && (typeof answer.reference_number !== 'string' || norm(answer.reference_number) !== norm(asked))) return null
  const events: TrailEvent[] = []
  for (const event of answer.events as ({ type?: unknown; event_time?: unknown } | null)[]) {
    if (typeof event?.type !== 'string' || typeof event.event_time !== 'number' || !Number.isFinite(event.event_time)) return null
    events.push({ type: event.type, at: event.event_time })
  }
  return { status: typeof answer.status === 'string' ? answer.status : '', events }
}

/** Delhivery's packages/json answer, by waybill: each scan as `ScanType:StatusCode` at its `ScanDateTime` (IST, no offset), the
 * status as `StatusType:Status`. A shipment with a scan Loupe cannot read is left out (not read), never half read. */
export function delhiveryTrails(json: unknown): Map<string, Trail> {
  const out = new Map<string, Trail>()
  const data = (json as { ShipmentData?: unknown } | null)?.ShipmentData
  for (const item of Array.isArray(data) ? data as { Shipment?: { AWB?: unknown; Status?: { StatusType?: unknown; Status?: unknown }; Scans?: unknown } }[] : []) {
    const shipment = item?.Shipment, awb = String(shipment?.AWB ?? '')
    if (!awb || !Array.isArray(shipment?.Scans)) continue
    const events = (shipment.Scans as { ScanDetail?: { ScanDateTime?: unknown; ScanType?: unknown; StatusCode?: unknown } }[]).map(scan => {
      const { ScanDateTime: time, ScanType: type, StatusCode: code } = scan?.ScanDetail ?? {}
      const at = typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(time) ? Date.parse(`${time.slice(0, 19)}+05:30`) : NaN
      return typeof type === 'string' && typeof code === 'string' && Number.isFinite(at) ? { type: `${type}:${code}`, at } : null
    })
    const status = [shipment.Status?.StatusType, shipment.Status?.Status].map(part => (typeof part === 'string' ? part : '')).filter(Boolean).join(':')
    if (events.every(event => event !== null)) out.set(awb, { status, events: events as TrailEvent[] })
  }
  return out
}

// --- the reads (`track` stays as it is: it reads only the status) ----------------------------------------------------

/** Reads the trails of these numbers; a number missing from the answer was not read (refused, timed out, not readable). */
export type TrailRead = (numbers: readonly string[]) => Promise<Map<string, Trail>>
/** DTDC answers one number a call and refuses bursts: `readStates` sends two calls at a time. */
export const dtdcTrails = (apiKey: string, send: typeof fetch = fetch): TrailRead => async numbers => {
  const out = new Map<string, Trail>()
  for (const number of numbers) {
    try {
      const response = await send(`${DTDC_BASE}/track?reference_number=${encodeURIComponent(number)}`, { headers: { 'api-key': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      const trail = response.ok ? dtdcTrail(await response.json().catch(() => null), number) : null
      if (trail) out.set(number, trail)
    } catch { /* not read: the next run asks again */ }
  }
  return out
}
/** Delhivery answers up to 50 waybills in one call. */
export const delhiveryTrailsOf = (apiKey: string, send: typeof fetch = fetch): TrailRead => async numbers => {
  const out = new Map<string, Trail>()
  for (let at = 0; at < numbers.length; at += 50) {
    const part = numbers.slice(at, at + 50)
    try {
      const response = await send(`https://track.delhivery.com/api/v1/packages/json/?waybill=${part.map(encodeURIComponent).join(',')}`, { headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
      if (response.ok) for (const [number, trail] of delhiveryTrails(await response.json().catch(() => null))) if (part.includes(number)) out.set(number, trail)
    } catch { /* not read: the next run asks again */ }
  }
  return out
}

// --- pacing, and the proof for the order watcher ------------------------------------------------------------------------

const chunks = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
/** DTDC answers one number a call and refuses bursts (live, 7 Dec 2026): two calls at a time, and what it refused once more
 * one by one, at most twice. Delhivery answers up to 50 numbers in one call. */
const CALLS: Readonly<Record<CourierId, { size: number; atOnce: number }>> = { DTDC: { size: 1, atOnce: 2 }, Delhivery: { size: 50, atOnce: 1 } }
const PASSES = 3
const PAUSE_MS = 500
export interface Clock { clock(): number; sleep(ms: number): Promise<unknown> }
/** The couriers' answers for these numbers, inside the caller's time (`until`), at each courier's pace: the morning check's
 * statuses (D200) and the full trails (D217, whose answers have no `state`: an answer is a read). Nothing here throws: a
 * number that was refused, timed out or not reached has no answer, or `unknown`. Here, beside the couriers, so the order
 * watcher can read proof without importing the morning check. */
export async function readStates<T extends object = Tracked>(courier: Pick<Courier, 'id'> & { track(numbers: readonly string[]): Promise<Map<string, T>> }, numbers: readonly string[], until: number, { clock, sleep }: Clock): Promise<Map<string, T>> {
  const answers = new Map<string, T>(), { size, atOnce } = CALLS[courier.id]
  const known = (number: string) => answers.has(number) && (answers.get(number) as { state?: unknown }).state !== 'unknown'
  for (let pass = 0; pass < PASSES; pass++) {
    if (pass && !numbers.some(known)) break // the courier is down, not busy
    for (const calls of chunks(chunks(numbers.filter(number => !known(number)), size), pass ? 1 : atOnce)) {
      if (pass) await sleep(PAUSE_MS)
      if (clock() >= until) return answers
      for (const answer of await Promise.all(calls.map(part => courier.track(part).catch(() => new Map<string, T>())))) for (const [number, tracked] of answer) answers.set(number, tracked)
    }
  }
  return answers
}

/** `proven`: the courier's first proof event and its time. `unproven`: only a trail of pre-pickup events under a pre-pickup
 * status (DTDC's seven; Delhivery's Manifested scans under the status Manifested), so a caller may cancel. `unknown`:
 * anything else, also an empty or thin trail, a status that says the parcel moved, a cancel or a return leg, an event Loupe
 * does not know, a proof older than the booking, or no read at all: a person looks, nothing is decided from it (review 2). */
export type Picked = { state: 'proven'; at: number; by: string } | { state: 'unproven' } | { state: 'unknown'; why: string }
/** `why` of a number cancelled before any pickup scan. */
export const CANCELLED_AT_COURIER = 'cancelled at the courier'
/** For the order watcher (P1, D215): has the courier got these parcels, by the same strict lists and the same pace (DTDC two
 * calls at a time, Delhivery 50 a call)? `read`: `dtdcTrails` or `delhiveryTrailsOf`; `booked`: when Loupe booked each
 * number (epoch ms), for the early check; `until`: the reads stop then (default 30 s from now). No cache: each call reads. */
export async function pickedUp(courier: CourierId, numbers: readonly string[], read: TrailRead, options: Partial<Clock> & { booked?: ReadonlyMap<string, number>; until?: number } = {}): Promise<Map<string, Picked>> {
  const { clock = Date.now, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = options
  const trails = await readStates({ id: courier, track: read }, numbers, options.until ?? clock() + 30_000, { clock, sleep })
  const prove = courier === 'DTDC' ? dtdcProof : delhiveryProof, proofList = courier === 'DTDC' ? DTDC_PROOF : DELHIVERY_PROOF
  const pre = courier === 'DTDC' ? { events: DTDC_PRE_PICKUP, status: (status: string) => DTDC_PRE_PICKUP.has(status) } : { events: DELHIVERY_NOT_PROOF, status: (status: string) => status === 'UD:Manifested' }
  const unknown = (why: string): Picked => ({ state: 'unknown', why })
  return new Map(numbers.map((number): [string, Picked] => {
    const trail = trails.get(number)
    if (!trail) return [number, { state: 'unknown', why: 'not read' }]
    const proof = prove(trail, options.booked?.get(number) ?? -Infinity)
    if (proof.proven) return [number, { state: 'proven', at: proof.at, by: proof.by }]
    if (proof.why === 'waiting') {
      const odd = trail.events.find(event => !pre.events.has(event.type))
      return [number, !trail.events.length ? unknown('no events') : odd ? unknown(`${odd.type} without a pickup scan`) : !pre.status(trail.status) ? unknown(`status ${trail.status || 'missing'} without a pickup scan`) : { state: 'unproven' }]
    }
    if (proof.why === 'unknown') return [number, unknown(`an event Loupe does not know: ${proof.unknown.join(', ') || 'no status'}`)]
    if (proof.why === 'early') return [number, unknown('its pickup scan is older than the booking')]
    const picked = trail.events.some(event => proofList.has(event.type)), cancel = /^(cancelled|CN)/.test(proof.by)
    return [number, unknown(cancel ? (picked ? 'cancelled after a pickup scan' : CANCELLED_AT_COURIER) : `a return or cancel after a pickup scan (${proof.by.split(':')[0]})`)]
  }))
}
