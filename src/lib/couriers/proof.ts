import { BASE as DTDC_BASE, TIMEOUT_MS } from '@/lib/slips/dtdc'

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
/** Not proof. Before any pickup, all of them on parcels still in the office: `softdata_upload`, `pickup_awaited`,
 * `pickup_scheduled`, `assigned_to_hub`, `pickup_accepted`, `pickup_arrival`, `not_picked_up` (31 numbers, some already at
 * the hub). After a failed delivery, at the delivery branch, always followed there by another try (9 trails):
 * `return_to_branch`, `rtb_manifested` and `Unable to Deliver Today`; seen only after a proof, they never prove. */
export const DTDC_NOT_PROOF: ReadonlySet<string> = new Set(['softdata_upload', 'pickup_awaited', 'pickup_scheduled', 'assigned_to_hub', 'pickup_accepted', 'pickup_arrival', 'not_picked_up', 'return_to_branch', 'rtb_manifested', 'Unable to Deliver Today'])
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
 * `FMEOD-152` "Shipment not ready for pickup", and `DTUP-203` "Package details changed by shipper" (live watch, 16 Dec). */
export const DELHIVERY_NOT_PROOF: ReadonlySet<string> = new Set(['UD:X-UCI', 'UD:FMPUR-101', 'UD:FMEOD-152', 'UD:DTUP-203'])
/** The couriers' own pickup scans. A first proof that is any other event (DTDC's hub inscan for 13 of 349 parcels) came
 * 1.75 to 3.44 h after the parcel left the office. */
export const PICKUP_SCANS: ReadonlySet<string> = new Set(['pickup_completed', 'UD:X-PPOM'])
/** Scan types that are never proof (delhivery.ts: RT a return leg, PU a reverse pickup, CN cancelled), whatever the code. */
export const DELHIVERY_BLOCK_TYPES: ReadonlySet<string> = new Set(['RT', 'PU', 'CN'])
const DELHIVERY_STATUS: ReadonlySet<string> = new Set(['UD', 'DL'])

interface Rules { proof: ReadonlySet<string>; notProof: ReadonlySet<string>; status: ReadonlySet<string>; blocked(type: string): boolean }
function prove(trail: Trail, bookedAt: number, rules: Rules): Proof {
  const blocked = [trail.status, ...trail.events.map(event => event.type)].find(type => rules.blocked(type))
  if (blocked !== undefined) return { proven: false, why: 'blocked', by: blocked }
  const unknown = [...new Set([...trail.events.map(event => event.type).filter(type => !rules.proof.has(type) && !rules.notProof.has(type)), ...(rules.status.has(trail.status) ? [] : [trail.status])])]
  // Stable: events of one time keep the courier's order, as the analysis read them.
  const first = [...trail.events].sort((a, b) => a.at - b.at).find(event => rules.proof.has(event.type))
  if (unknown.length) return { proven: false, why: 'unknown', unknown, ...(first ? { at: first.at, by: first.type } : {}) }
  if (!first) return { proven: false, why: 'waiting' }
  if (first.at < bookedAt) return { proven: false, why: 'early', at: first.at, by: first.type }
  return { proven: true, at: first.at, by: first.type }
}

const DTDC_RULES: Rules = { proof: DTDC_PROOF, notProof: DTDC_NOT_PROOF, status: new Set([...DTDC_PROOF, ...DTDC_NOT_PROOF, ...DTDC_STATUS_ONLY]), blocked: type => DTDC_BLOCK.has(type) }
const DELHIVERY_RULES: Rules = { proof: DELHIVERY_PROOF, notProof: DELHIVERY_NOT_PROOF, status: DELHIVERY_STATUS, blocked: type => DELHIVERY_BLOCK_TYPES.has(type.split(':')[0]) }
/** `bookedAt`: when Loupe booked the number (epoch ms); a proof older than it is never this parcel's. */
export const dtdcProof = (trail: Trail, bookedAt: number): Proof => prove(trail, bookedAt, DTDC_RULES)
export const delhiveryProof = (trail: Trail, bookedAt: number): Proof => prove(trail, bookedAt, DELHIVERY_RULES)

// --- the answers --------------------------------------------------------------------------------------------------------

/** DTDC's /track answer (live, 8 Dec 2026): `status` and `events[]` with `type` and `event_time` (epoch ms) at the top level.
 * null = nothing readable (an error, the old shape, an event without its type or time): no decision is made on it. An answer
 * whose `reference_number` names another number than `asked` is not this number's (review 7); one that names none is read,
 * as the reads recorded so far named none. */
export function dtdcTrail(json: unknown, asked?: string): Trail | null {
  const answer = json as { status?: unknown; events?: unknown; reference_number?: unknown } | null
  if (!answer || !Array.isArray(answer.events)) return null
  const norm = (number: string) => number.replace(/\s+/g, '').toUpperCase()
  if (asked !== undefined && typeof answer.reference_number === 'string' && norm(answer.reference_number) !== norm(asked)) return null
  const events: TrailEvent[] = []
  for (const event of answer.events as ({ type?: unknown; event_time?: unknown } | null)[]) {
    if (typeof event?.type !== 'string' || typeof event.event_time !== 'number' || !Number.isFinite(event.event_time)) return null
    events.push({ type: event.type, at: event.event_time })
  }
  return { status: typeof answer.status === 'string' ? answer.status : '', events }
}

/** Delhivery's packages/json answer, by waybill: each scan as `ScanType:StatusCode` at its `ScanDateTime` (IST, no offset). A
 * shipment with a scan Loupe cannot read is left out (not read), never half read. */
export function delhiveryTrails(json: unknown): Map<string, Trail> {
  const out = new Map<string, Trail>()
  const data = (json as { ShipmentData?: unknown } | null)?.ShipmentData
  for (const item of Array.isArray(data) ? data as { Shipment?: { AWB?: unknown; Status?: { StatusType?: unknown }; Scans?: unknown } }[] : []) {
    const shipment = item?.Shipment, awb = String(shipment?.AWB ?? '')
    if (!awb || !Array.isArray(shipment?.Scans)) continue
    const events = (shipment.Scans as { ScanDetail?: { ScanDateTime?: unknown; ScanType?: unknown; StatusCode?: unknown } }[]).map(scan => {
      const { ScanDateTime: time, ScanType: type, StatusCode: code } = scan?.ScanDetail ?? {}
      const at = typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(time) ? Date.parse(`${time.slice(0, 19)}+05:30`) : NaN
      return typeof type === 'string' && typeof code === 'string' && Number.isFinite(at) ? { type: `${type}:${code}`, at } : null
    })
    if (events.every(event => event !== null)) out.set(awb, { status: typeof shipment.Status?.StatusType === 'string' ? shipment.Status.StatusType : '', events: events as TrailEvent[] })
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
