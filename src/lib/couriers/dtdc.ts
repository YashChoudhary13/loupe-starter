import { BASE, consignment, readCancel, readLabel, TIMEOUT_MS, type DtdcConfig } from '@/lib/slips/dtdc'
import { DTDC_PRE_PICKUP, DTDC_PROOF } from './proof'
import { CourierError, type Courier, type CourierLabel, type ParcelSpec, type Tracked } from './types'

/**
 * DTDC as a `Courier` (D192): the calls D184 and D190 proved (Shipsy softdata, cancel, the 4x6 label), every failure
 * classified as R2.1 wants it, plus Shipsy's track read. Always the account's own service (PRIORITY, the X series): a
 * Delhi, NCR or Rajasthan parcel is never booked at all (D186), so the GROUND EXPRESS path of `dtdcClient` is not used.
 *
 * | answer | kind |
 * |---|---|
 * | `NO_SERIES_AVAILABLE` (arrives with reason WRONG_INPUT), HTTP 401/403, 500, 503, any other HTTP error, an error object, no connection | account |
 * | a refusal on the list below, or one naming the destination's pincode: about the destination or the service to it (design 2.4 point 32) | order: the next courier |
 * | any other `success: false`: an unknown refusal, red at the same courier with an alert (`REFUSED`, point 32) | account |
 * | timeout, HTTP 502 or 504 (point 33), a broken connection after sending, an answer with no number and no refusal | unknown |
 * Loupe's own missing data (no name, street, ten-digit phone or pincode) is `OUR_DATA`: red, never another courier (point 34).
 */
const ACCOUNT = /NO_SERIES_AVAILABLE/i
/** Refusals about the destination or the service to it (point 32; the special destination one per the owner, 2 Dec 2026).
 * The word "pincode" alone is not enough: the shop's own pickup pincode is an account matter. */
const ORDER_REFUSALS = /SERVICE TYPE\b.*\bNOT APPLICABLE|TAT data not found|Special destination not enabled/i
/** Point 32's added line (review-d): a refusal that also names the person (a phone, a name) waits red: the next courier
 * would get the same phone or name. One that names the shop's side is an account matter. */
const PERSON = /phone|mobile|\bname\b|e-?mail/i
const OUR_SIDE = /origin|pickup|source|customer code|client/i
/** review-b N3: a courier's words are stored and shown; a run of ten or more digits (a phone) never is. A run straight
 * after a letter is a DTDC number (X or D and digits) and stays readable. */
export const masked = (text: string) => text.replace(/(?<![A-Za-z0-9])\+?\d[\d\s-]{8,}\d/g, run => (run.replace(/\D/g, '').length >= 10 ? '[number hidden]' : run))
/** Point 35: one booking call waits at most 20 seconds; cancels and tracking keep the 30 of D184. */
const BOOK_TIMEOUT_MS = 20_000
/** D225: one label read waits at most 10 s (a normal answer takes 2 to 3), so three reads stay inside the print request's time. */
const LABEL_TIMEOUT_MS = 10_000
/** Connection failures that happen before the request leaves: DTDC cannot have the booking. */
const BEFORE_SEND = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID'])
const short = (text: string) => masked(text.replace(/\s+/g, ' ').trim()).slice(0, 200)

/** What DTDC said to a booking, as R2.1 reads it, `pin` being the destination's six digits. Exported for the tests and
 * for the answers saved on the Mac. */
export function readBookingAnswer(status: number, json: unknown, pin = ''): string {
  if (status === 401 || status === 403) throw new CourierError('account', `DTDC refused the account key (HTTP ${status}).`, `HTTP_${status}`)
  if (status === 502 || status === 504) throw new CourierError('unknown', `DTDC's gateway answered ${status}; the booking may have been saved.`, `HTTP_${status}`)
  if (status >= 500) throw new CourierError('account', `DTDC's system is down (HTTP ${status}).`, `HTTP_${status}`)
  const answer = json as { data?: { success?: boolean; reference_number?: string; message?: string; reason?: string }[]; error?: { message?: string; reason?: string } } | null
  const row = answer?.data?.[0]
  if (row?.success === true && typeof row.reference_number === 'string' && /^[A-Z0-9]{8,16}$/.test(row.reference_number)) return row.reference_number
  if (row?.success === false) {
    const said = short(row.message || row.reason || 'refused')
    if (ACCOUNT.test(said)) throw new CourierError('account', `DTDC has no X numbers left (NO_SERIES_AVAILABLE). Ask DTDC for a new series.`, 'NO_SERIES_AVAILABLE')
    if (!PERSON.test(said) && (ORDER_REFUSALS.test(said) || (/^\d{6}$/.test(pin) && said.includes(pin) && !OUR_SIDE.test(said)))) throw new CourierError('order', `DTDC refused this parcel: ${said}`, short(row.reason || 'REFUSED'))
    throw new CourierError('account', `DTDC refused this parcel: ${said}`, 'REFUSED')
  }
  if (status >= 400 || answer?.error) throw new CourierError('account', `DTDC answered ${status}: ${short(answer?.error?.message || 'an error')}`, `HTTP_${status}`)
  throw new CourierError('unknown', 'DTDC answered without a number or a refusal. The booking may exist.', 'NO_ANSWER')
}

/** A request that never got its answer: before sending, DTDC cannot have it (account: the network or DTDC is down);
 * after sending, it may (unknown). */
export function sendFailure(cause: unknown): CourierError {
  if (cause instanceof CourierError) return cause
  const name = (cause as { name?: string } | null)?.name
  if (name === 'TimeoutError' || name === 'AbortError') return new CourierError('unknown', 'DTDC did not answer in time. The booking may exist.', 'TIMEOUT')
  const code = (cause as { cause?: { code?: string } } | null)?.cause?.code ?? (cause as { code?: string } | null)?.code
  if (code && BEFORE_SEND.has(code)) return new CourierError('account', `DTDC could not be reached (${code}).`, 'NETWORK')
  return new CourierError('unknown', `The connection to DTDC broke: ${short(cause instanceof Error ? cause.message : String(cause))}`, 'CONNECTION')
}

/** Shipsy's status words, read loosely: tracking is only shown and alerted on (R6.7), never acted on. */
export function trackedState(raw: string): Tracked['state'] {
  const word = raw.toLowerCase()
  if (!word) return 'unknown'
  if (DTDC_PROOF.has(word) && word !== 'delivered' || word === 'outfordelivery') return 'picked_up'
  if (/rto|return/.test(word)) return 'returned' // rto_delivered is back at the shop, not delivered
  if (/deliver/.test(word) && !/undeliver|out_for|out for/.test(word)) return 'delivered'
  if (/cancel/.test(word)) return 'cancelled'
  // Live, 8 Dec 2026: every pickup_* word but pickup_completed, and assigned_to_hub, come before any pickup (DTDC's system,
  // not a scan); only pickup_completed or later is picked up.
  if (/softdata|created|booked|not_picked|not picked|assigned_to_hub|out_for_pickup|out for pickup|pickup_(?!completed)/.test(word)) return 'booked'
  if (/pick|transit|hub|manifest|inscan|bag|out_for|out for|dispatch|rtb/.test(word)) return 'picked_up'
  return 'unknown'
}

export function dtdcCourier(config: DtdcConfig, send: typeof fetch = fetch): Courier {
  const headers = { 'api-key': config.apiKey, Accept: 'application/json' }
  const call = async (url: string, init: RequestInit, timeout = TIMEOUT_MS): Promise<Response> => {
    try { return await send(url, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(timeout) }) }
    catch (cause) { throw sendFailure(cause) }
  }
  const json = async (response: Response): Promise<unknown> => response.json().catch(() => null)
  return {
    id: 'DTDC',
    book: async (parcel: ParcelSpec) => {
      const [carrying] = parcel.orders
      if (!carrying) throw new CourierError('account', 'No order to book.', 'OUR_DATA')
      let body: Record<string, unknown>
      try { body = consignment(carrying, config, config.serviceType, parcel.pieces, parcel.reference) }
      catch (cause) { throw new CourierError('account', `The order cannot be sent to DTDC: ${cause instanceof Error ? cause.message : 'incomplete'}. Correct it in Shopify.`, 'OUR_DATA') }
      const response = await call(`${BASE}/softdata`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consignments: [body] }) }, BOOK_TIMEOUT_MS)
      return readBookingAnswer(response.status, await json(response), String((body.destination_details as { pincode?: unknown } | undefined)?.pincode ?? ''))
    },
    findByReference: async () => null, // no proven DTDC lookup by reference: an unknown answer waits for a person (design §5, risk 3)
    label: async number => {
      const response = await call(`${BASE}/shippinglabel/stream?reference_number=${encodeURIComponent(number)}&label_code=SHIP_LABEL_4X6&label_format=pdf`, {}, LABEL_TIMEOUT_MS)
      if (!response.ok) throw new CourierError('account', `DTDC answered ${response.status} for the label.`, `HTTP_${response.status}`)
      const label: CourierLabel = { courier: 'DTDC', ...readLabel(new Uint8Array(await response.arrayBuffer())) }
      return label
    },
    cancel: async (number, evidence) => {
      const response = await call(`${BASE}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ AWBNo: [number], customerCode: config.customerCode }) })
      if (response.status === 401 || response.status === 403 || response.status >= 500) throw new CourierError('account', `DTDC answered ${response.status} to the cancel.`, `HTTP_${response.status}`)
      type Label = { reference_number?: string; message?: unknown; reason?: unknown; success?: boolean }
      const answer = await json(response) as { failures?: Label[]; successConsignments?: Label[]; error?: unknown; status?: string; success?: boolean } | null
      if (evidence === 'owner') {
        // A single-label request needs an unambiguous answer. The legacy parser falls back to the first failure.
        const failed = answer?.failures ?? [], sent = answer?.successConsignments ?? []
        const why = failed[0]?.message || failed[0]?.reason
        const refused = failed.length === 1 && failed[0]?.reference_number === number && failed[0].success !== true
          && typeof why === 'string' && why.trim() && !sent.length
          && ![failed[0].message, failed[0].reason].some(text => typeof text === 'string' && /rate[ _-]*limit|too[ _-]*many[ _-]*requests|(?:^|[^a-z0-9])429(?![a-z0-9])/i.test(text))
        const confirmed = !failed.length && answer?.success !== false && (sent.length === 1
          ? sent[0]?.reference_number === number && sent[0].success !== false : !sent.length && answer?.status === 'OK' && answer.success === true)
        if (!response.ok || answer?.error || !Array.isArray(failed) || !Array.isArray(sent) || !(refused || confirmed))
          throw new CourierError('account', 'DTDC did not confirm the cancel.', 'NO_ANSWER')
      }
      try { readCancel(answer, number) }
      catch (cause) {
        const said = short(cause instanceof Error ? cause.message : 'refused')
        throw new CourierError('order', said, /BOOKING_NOT_SYNCED/i.test(said) ? 'BOOKING_NOT_SYNCED' : 'REFUSED')
      }
    },
    track: async (numbers, evidence) => {
      const out = new Map<string, Tracked>()
      for (const number of numbers) {
        const response = await call(`${BASE}/track?reference_number=${encodeURIComponent(number)}`, { method: 'GET' })
        // Live, 8 Dec 2026: no `data` key; `status` and `events` (newest first, `event_time` in epoch ms) at the top.
        const answer = (await json(response)) as { reference_number?: unknown; status?: unknown; error?: unknown; events?: { type?: string; event_time?: unknown }[] } | null
        const raw = typeof answer?.status === 'string' ? answer.status : '', time = answer?.events?.[0]?.event_time
        if (evidence === 'owner') {
          if (!response.ok || answer?.error || answer?.reference_number !== number) continue
          // Pickup can precede the current status. Only physical scans for this X count.
          const picked = DTDC_PROOF.has(raw) || (Array.isArray(answer.events) && answer.events.some(event => DTDC_PROOF.has(event?.type ?? '')))
          const state = picked ? 'picked_up' : raw === 'cancelled' ? 'cancelled' : DTDC_PRE_PICKUP.has(raw) ? 'booked' : 'unknown'
          out.set(number, { state, raw, at: null })
          continue
        }
        const valid = response.ok && !answer?.error && (answer?.reference_number === undefined || answer.reference_number === number)
        const picked = Array.isArray(answer?.events) && answer.events.some(event => DTDC_PROOF.has(event?.type ?? ''))
        const current = trackedState(raw)
        const state = picked && current !== 'delivered' && current !== 'returned' ? 'picked_up' : current
        out.set(number, { state: valid ? state : 'unknown', raw: raw || `HTTP ${response.status}`, at: typeof time === 'number' && Number.isFinite(time) ? new Date(time).toISOString() : null })
      }
      return out
    },
  }
}
