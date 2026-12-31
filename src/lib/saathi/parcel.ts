import { trackedState, WAYBILL } from '@/lib/couriers/delhivery'
import { delhiveryTrails, DTDC_PROOF, dtdcTrail } from '@/lib/couriers/proof'
import type { CourierId } from '@/lib/couriers/types'
import { BASE as DTDC_BASE } from '@/lib/slips/dtdc'

/**
 * D244: where one parcel is, for Qimati Saathi (the WhatsApp inbox) to tell its buyer. Read only, and only fixed states, times and
 * the hub's name leave here: the couriers' answers also name the receiver. Whose parcel it is, Saathi has checked before it asks.
 */
export type ParcelState = 'booked' | 'moving' | 'out_for_delivery' | 'attempted' | 'delivered' | 'returning' | 'cancelled' | 'unknown'
export interface Parcel { number: string; courier: CourierId; state: ParcelState; lastAt: string | null; deliveredAt: string | null; place: string | null; expected: string | null }
/** `unsupported`: a number no API answers for (DTDC's D numbers and roll stickers, Tirupati, India Post). `busy`: DTDC's
 * calls of these seconds are left to the print desk, which books with the same key. */
export type ParcelAnswer = { parcel: Parcel } | { parcel: null; why: 'unsupported' | 'busy' | 'not_read' }

const iso = (at: number | undefined) => (at === undefined ? null : new Date(at).toISOString())
/** "JAIPUR LALKOTHI BRANCH" -> "Jaipur Lalkothi Branch", "Nagpur_Kalmeshwar_H (Maharashtra)" -> "Nagpur (Maharashtra)". */
export function placeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.replace(/_[^(]*/, ' ').replace(/[^A-Za-z() ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50)
  return text.length < 3 ? null : text.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase())
}

/** At the delivery branch after a failed try, always followed by another one: not a return to the shop. */
const TRIED = new Set(['attempted', 'return_to_branch', 'rtb_manifested', 'unable to deliver today'])
export function dtdcParcel(json: unknown, number: string): Parcel | null {
  const trail = dtdcTrail(json, number)
  if (!trail) return null
  const hubs = (json as { events: { hub_name?: unknown }[] }).events
  const events = trail.events.map((event, at) => ({ type: event.type.toLowerCase(), at: event.at, hub: hubs[at]?.hub_name })).sort((a, b) => b.at - a.at)
  const status = trail.status.toLowerCase(), said = [status, ...events.map(event => event.type)]
  const last = events[0], scan = events.find(event => DTDC_PROOF.has(event.type)), delivered = events.findLast(event => event.type === 'delivered')
  const state: ParcelState = said.some(word => word.startsWith('rto')) ? 'returning'
    : said.includes('cancelled') ? 'cancelled'
    : said.includes('delivered') ? 'delivered'
    : status === 'outfordelivery' || last?.type === 'accept' ? 'out_for_delivery'
    : last && TRIED.has(last.type) ? 'attempted'
    : scan ? 'moving' : last ? 'booked' : 'unknown'
  return { number, courier: 'DTDC', state, lastAt: iso(last?.at), deliveredAt: state === 'delivered' ? iso(delivered?.at) : null, place: placeName(scan?.hub), expected: null }
}

interface Shipment { AWB?: unknown; ExpectedDeliveryDate?: unknown; PromisedDeliveryDate?: unknown; Status?: { Status?: string; StatusType?: string }; Scans?: { ScanDetail?: { ScannedLocation?: unknown } }[] }
const day = (value: unknown) => (typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null)
export function delhiveryParcel(json: unknown, number: string): Parcel | null {
  const trail = delhiveryTrails(json).get(number)
  const shipment = (json as { ShipmentData?: { Shipment?: Shipment }[] } | null)?.ShipmentData?.find(item => String(item?.Shipment?.AWB) === number)?.Shipment
  if (!trail || !shipment) return null
  const events = trail.events.map((event, at) => ({ ...event, hub: shipment.Scans?.[at]?.ScanDetail?.ScannedLocation })).sort((a, b) => b.at - a.at)
  const word = (shipment.Status?.Status ?? '').trim().toLowerCase(), read = trackedState(word, shipment.Status?.StatusType ?? '')
  const state: ParcelState = read === 'returned' ? 'returning' : read !== 'picked_up' ? read
    : word === 'dispatched' ? 'out_for_delivery'
    : word === 'pending' && events.some(event => event.type === 'UD:X-DDD3FD') ? 'attempted' : 'moving'
  const delivered = events.findLast(event => event.type.startsWith('DL:'))
  return {
    number, courier: 'Delhivery', state, lastAt: iso(events[0]?.at), deliveredAt: state === 'delivered' ? iso(delivered?.at) : null, place: placeName(events[0]?.hub),
    expected: state === 'moving' || state === 'out_for_delivery' || state === 'attempted' ? day(shipment.ExpectedDeliveryDate) ?? day(shipment.PromisedDeliveryDate) : null,
  }
}

/** Only numbers these APIs answer for. DTDC: the X series Loupe books. Digits alone are Delhivery's only when the shop says so:
 * Tirupati's numbers are digits too (31 Dec 2026). */
export const courierOf = (number: string, company: string): CourierId | null => (/^X\d{8,12}$/.test(number) ? 'DTDC' : WAYBILL.test(number) && /delhivery/i.test(company) ? 'Delhivery' : null)

const WAIT_MS = 8_000
/** DTDC allows 30 calls in about 10 seconds on the key that also books parcels (`X-RateLimit-Remaining` and `-Reset`, live 31 Dec 2026). */
const LEFT_FOR_BOOKING = 15
/** Also when the answers carry no limit headers: never more than half of DTDC's 30 in any 10 seconds. */
const OURS = 15, WINDOW_MS = 10_000
const KEEP_MS = 20 * 60_000, KEEP_ENDED_MS = 24 * 60 * 60_000, KEPT = 2_000, LINE = 10

/** One reader for the whole process: an answer is kept 20 minutes (a finished parcel a day), DTDC is asked one number at a time,
 * and not at all while fewer than 15 of its calls are left. */
export function parcelReader({ dtdcKey, delhiveryKey, send = fetch, now = Date.now }: { dtdcKey: string; delhiveryKey: string; send?: typeof fetch; now?: () => number }) {
  const kept = new Map<string, { until: number; parcel: Parcel }>(), asked = new Map<string, Promise<ParcelAnswer>>()
  let quietUntil = 0, waiting = 0, calls: number[] = [], line: Promise<unknown> = Promise.resolve()

  async function call(url: string, headers: Record<string, string>): Promise<Response | null> {
    try { return await send(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(WAIT_MS) }) } catch { return null }
  }
  async function dtdc(number: string): Promise<ParcelAnswer> {
    calls = calls.filter(at => now() - at < WINDOW_MS)
    if (now() < quietUntil || calls.length >= OURS) return { parcel: null, why: 'busy' }
    calls.push(now())
    const response = await call(`${DTDC_BASE}/track?reference_number=${encodeURIComponent(number)}`, { 'api-key': dtdcKey })
    const left = response?.headers.get('x-ratelimit-remaining'), reset = Date.parse(response?.headers.get('x-ratelimit-reset') ?? '')
    if (response?.status === 429 || (left != null && Number(left) < LEFT_FOR_BOOKING)) quietUntil = Math.min(Math.max(Number.isFinite(reset) ? reset : now() + 60_000, now() + WINDOW_MS), now() + 5 * 60_000) // a reset we cannot read is no reason to go on
    if (response?.status === 429) return { parcel: null, why: 'busy' }
    const parcel = response?.ok ? dtdcParcel(await response.json().catch(() => null), number) : null
    return parcel ? { parcel } : { parcel: null, why: 'not_read' }
  }
  async function delhivery(number: string): Promise<ParcelAnswer> {
    const response = await call(`https://track.delhivery.com/api/v1/packages/json/?waybill=${encodeURIComponent(number)}`, { Authorization: `Token ${delhiveryKey}` })
    const parcel = response?.ok ? delhiveryParcel(await response.json().catch(() => null), number) : null
    return parcel ? { parcel } : { parcel: null, why: 'not_read' }
  }
  async function read(number: string, courier: CourierId): Promise<ParcelAnswer> {
    if (courier === 'Delhivery') return delhivery(number)
    if (waiting >= LINE) return { parcel: null, why: 'busy' }
    waiting++
    const turn = line.then(() => dtdc(number)).finally(() => { waiting-- })
    line = turn.catch(() => null)
    return turn
  }
  return async function parcel(raw: string, company = ''): Promise<ParcelAnswer> {
    const number = raw.replace(/\s+/g, '').toUpperCase(), courier = courierOf(number, company)
    if (!courier || !(courier === 'DTDC' ? dtdcKey : delhiveryKey)) return { parcel: null, why: 'unsupported' }
    const known = kept.get(number)
    if (known && known.until > now()) return { parcel: known.parcel }
    const going = asked.get(number) ?? read(number, courier).finally(() => asked.delete(number))
    asked.set(number, going)
    const answer = await going
    if (answer.parcel) {
      kept.delete(number)
      kept.set(number, { parcel: answer.parcel, until: now() + (answer.parcel.state === 'delivered' || answer.parcel.state === 'cancelled' ? KEEP_ENDED_MS : KEEP_MS) })
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
    }
    return answer
  }
}
