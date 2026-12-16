import { randomUUID } from 'node:crypto'
import { istDay } from '@/lib/flow/day'
import type { AlertInput } from '@/lib/flow/types'
import { isBag } from '@/lib/slips/bags'
import { lines } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { CourierError, type Courier, type CourierLabel, type ParcelSpec, type Tracked } from './types'

/**
 * Delhivery at the slip printer (D194, R1.5): a parcel that goes by Delhivery is booked when its slip prints, the slip
 * carries Delhivery's label content and barcode, and the prepaid wallet is watched (R2.5). The calls are the ones the
 * owner's Mac scripts proved (`delhivery_book.py`, `delhivery_mcp.py`, the `d1-mcp-mint` proxy); the answers are read
 * in the shapes saved in `Qimati SHIPPING/delhivery-bookings` and Delhivery's public API pages. A pickup only through
 * `pickup`, for the next working day, when the wallet cron asks for one (D216, DELHIVERY_PICKUP).
 * Every failure is a CourierError whose kind decides R2.1: `account` waits in red with an alert, `order` moves the
 * parcel to the next courier, `unknown` may have booked (the caller asks `findByReference` first).
 */
export interface DelhiveryOneConfig { clientId: string; clientSecret: string; authUrl: string; realm: string; clientCms: string; mcpUrl: string; userEmail: string }
/** `one`: the Delhivery One gateway, needed only for the wallet; null = `balance` is absent. */
export interface DelhiveryConfig { apiKey: string; one: DelhiveryOneConfig | null }
const BASE = 'https://track.delhivery.com'
const TIMEOUT_MS = 30_000
/** One booking call waits at most 20 s (design 2.4 point 35); a later answer is a lost one (`unknown`). */
const BOOK_TIMEOUT_MS = 20_000
/** D216: one label read waits at most 10 s, so the print request's three reads stay well inside its time. */
const LABEL_TIMEOUT_MS = 10_000
/** The registered Delhivery One facility (302004), as `delhivery_book.py` books. */
export const PICKUP_LOCATION = 'Qimati'
/** D216: the pickup time Loupe asks for, the 14:00 slot of every saved answer. */
export const PICKUP_TIME = '14:00:00'
/** Every Loupe booking goes Express, as the Mac books by default. */
export const MODE = 'Express'
/** R2.5: below this many rupees the owner and the two team numbers are told. */
export const WALLET_FLOOR = 1000
/** D216 (owner, 16 Dec): every Delhivery parcel is booked as 0.5 kg in a 24x17x6 cm box, whatever it holds. The guessed
 * 30x22x12 box was billed as 1.584 kg, Rs 402 instead of Rs 109. Delhivery weighs again at its hub; DTDC keeps parcelGuess. */
export const PARCEL = { grams: 500, cm: [24, 17, 6] } as const
/** A Delhivery waybill: all digits (DTDC's numbers start with a letter). */
export const WAYBILL = /^\d{10,16}$/
type DelhiveryLabel = Extract<CourierLabel, { courier: 'Delhivery' }>
/** What the slip prints from Delhivery's packing slip. Nothing about the customer is kept: the slip reads that from the order. */
const LABEL_FIELDS = ['sort_code', 'pt', 'weight', 'cd'] as const
/** No connection was made, so nothing reached Delhivery: its system is down for us. Any other network failure may have
 * arrived. The same list as B's DTDC adapter. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID'])
/** Shopify's Indian province codes (the 2023 ISO codes and the older ones) to the state names the Mac books with. */
const STATE: Readonly<Record<string, string>> = {
  AN: 'Andaman and Nicobar Islands', AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam', BR: 'Bihar', CH: 'Chandigarh', CG: 'Chhattisgarh', CT: 'Chhattisgarh',
  DH: 'Dadra and Nagar Haveli and Daman and Diu', DN: 'Dadra and Nagar Haveli and Daman and Diu', DD: 'Dadra and Nagar Haveli and Daman and Diu', DL: 'Delhi', GA: 'Goa',
  GJ: 'Gujarat', HR: 'Haryana', HP: 'Himachal Pradesh', JK: 'Jammu and Kashmir', JH: 'Jharkhand', KA: 'Karnataka', KL: 'Kerala', LA: 'Ladakh', LD: 'Lakshadweep',
  MP: 'Madhya Pradesh', MH: 'Maharashtra', MN: 'Manipur', ML: 'Meghalaya', MZ: 'Mizoram', NL: 'Nagaland', OD: 'Odisha', OR: 'Odisha', PY: 'Puducherry', PB: 'Punjab',
  RJ: 'Rajasthan', SK: 'Sikkim', TN: 'Tamil Nadu', TS: 'Telangana', TG: 'Telangana', TR: 'Tripura', UP: 'Uttar Pradesh', UK: 'Uttarakhand', UT: 'Uttarakhand', WB: 'West Bengal',
}
/** A phone number in Delhivery's words never reaches a reason Loupe stores, shows or logs (R9); the 14-digit waybill stays. */
const mask = (text: string): string => text.replace(/(?:\+?91[\s-]?)?(?<!\d)(?:\d[\s-]?){9,11}\d(?!\d)/g, '…')

/** D216 (owner, 16 Dec): what a parcel holds, from its pieces still to send (a re-send of a fulfilled order: its pieces),
 * by the bag sub-categories (`isBag`, the bag rule's titles in slips/bags.ts): bags only "Bags", jewellery only "Artificial
 * jewellery", both "Bags and artificial jewellery". Any bag makes it HSN 4202, else 7117. The booking sends these words and
 * the slip's label prints them. */
export function contents(orders: readonly SlipOrder[]): { desc: string; hsn: string } {
  const left = orders.flatMap(order => lines(order)), pieces = left.length ? left : orders.flatMap(order => order.lines.filter(line => line.requiresShipping))
  const bags = pieces.filter(isBag).length
  if (!bags) return { desc: 'Artificial jewellery', hsn: '7117' }
  return { desc: bags === pieces.length ? 'Bags' : 'Bags and artificial jewellery', hsn: '4202' }
}

/** One shipment in the shape `delhivery_book.py` books. Our own data missing (no name or address, no ten-digit phone, no
 * six-digit pincode) throws `OUR_DATA` (B's code, as DTDC's adapter) before any call: no courier refused it, so it never moves courier (design 2.4
 * point 34); the print pipeline checks the same first and shows what to correct in Shopify. */
export function shipment(parcel: ParcelSpec): Record<string, string | number> {
  const first = parcel.orders[0], a = first?.shippingAddress
  const phone = (a?.phone ?? first?.phone ?? '').replace(/\D/g, '').slice(-10), pin = (a?.zip ?? '').replace(/\D/g, '')
  if (!first || !a?.address1 || !a.name) throw new CourierError('account', 'The order has no name or address. Correct it in Shopify.', 'OUR_DATA')
  if (phone.length !== 10) throw new CourierError('account', 'The order has no ten-digit phone. Correct it in Shopify.', 'OUR_DATA')
  if (pin.length !== 6) throw new CourierError('account', 'The order has no six-digit pincode. Correct it in Shopify.', 'OUR_DATA')
  const names = parcel.orders.map(order => order.name), { desc, hsn } = contents(parcel.packed ?? parcel.orders)
  return {
    name: a.name, add: [a.address1, a.address2].filter(Boolean).join(', '), pin, city: a.city ?? '', state: STATE[(a.provinceCode ?? '').toUpperCase()] ?? a.provinceCode ?? '', country: 'India', phone,
    order: parcel.reference, payment_mode: 'Prepaid', cod_amount: '0', order_date: first.createdAt,
    total_amount: String(Math.round(parcel.orders.reduce((sum, order) => sum + order.total, 0) * 100) / 100),
    products_desc: names.length > 1 ? `${desc} (${names.join(', ')})` : desc, hsn_code: hsn, quantity: String(parcel.pieces),
    weight: String(PARCEL.grams), shipment_length: PARCEL.cm[0], shipment_width: PARCEL.cm[1], shipment_height: PARCEL.cm[2],
    shipping_mode: MODE, address_type: 'home', seller_name: 'Qimati', seller_inv: first.name,
  }
}

type Package = { status?: string; waybill?: string; remarks?: string | string[]; serviceable?: boolean }
/** Delhivery's answer to a booking: the waybill, or a classified failure (design 2.2). A package refusal moves the parcel
 * only on Delhivery's known destination answers, `serviceable: false` or a refusal naming the pin or the address (design
 * 2.4 point 32); one naming our side (pickup, return, seller, client, warehouse, origin) or any other reason is
 * `account` REFUSED, so it waits in red with Delhivery's own words instead of silently going by another courier. REFERENCE_TAKEN: see `liveByReference` for when a found waybill may be adopted. */
export function readBooking(json: unknown): string {
  const answer = json as { success?: boolean; rmk?: string; packages?: unknown[] } | null
  const first = answer?.packages?.[0], pkg = first && typeof first === 'object' ? first as Package : undefined
  if (answer?.success === true && pkg?.status === 'Success' && WAYBILL.test(pkg.waybill ?? '')) return pkg.waybill!
  const remarks = [pkg?.remarks ?? []].flat().filter(Boolean).join(' ').trim(), why = `Delhivery did not book: ${mask(remarks || answer?.rmk || 'unexpected answer').slice(0, 200)}`
  if (/manifest charge|insufficient balance|wallet/i.test(`${remarks} ${answer?.rmk ?? ''}`)) throw new CourierError('account', why, 'WALLET')
  if (/duplicate order id|already exists/i.test(remarks)) throw new CourierError('unknown', why, 'REFERENCE_TAKEN')
  if (pkg?.status === 'Fail' && pkg.serviceable === false) throw new CourierError('order', why, 'NOT_SERVICEABLE')
  // Our side, or the person (phone, name, email), named anywhere in the refusal: it waits, even beside a pin or address.
  if (/pickup|return|seller|client|warehouse|origin|phone|mobile|\bname\b|email/i.test(remarks)) throw new CourierError('account', why, 'REFUSED')
  if (pkg?.status === 'Fail' && /\bpin\b|pin ?code|serviceab|address/i.test(remarks)) throw new CourierError('order', why, 'ADDRESS')
  if (answer?.success === false) throw new CourierError('account', why, 'REFUSED')
  throw new CourierError('unknown', why, 'UNEXPECTED')
}
/** Delhivery's packing slip as JSON (not the PDF): the sort code it routes by, and the few other label fields the slip
 * prints. Throws a plain Error without the sort code (and `label()` a CourierError when the call fails): the caller
 * catches both, the slip prints its plain header and the number stays good. */
export function readLabel(json: unknown, number: string): DelhiveryLabel {
  const pkg = (json as { packages?: Record<string, unknown>[] } | null)?.packages?.find(item => String(item?.wbn) === number)
  if (!pkg || typeof pkg.sort_code !== 'string' || !pkg.sort_code.trim()) throw new Error(`Delhivery label for ${number} without its sort code`)
  const fields: Record<string, string> = {}
  for (const key of LABEL_FIELDS) if (typeof pkg[key] === 'string' || typeof pkg[key] === 'number') fields[key] = String(pkg[key]).trim()
  return { courier: 'Delhivery', fields }
}
/** Delhivery's answer to a cancel. Resolves only on the proven yes (status true, this waybill, "Shipment has been
 * cancelled", 8 saved answers) or on "already cancelled"; "will be cancelled", "marked to be cancelled" and "cannot be
 * cancelled" throw. A parcel must never travel on a number Loupe believes cancelled. Delhivery cancels a parcel in
 * transit too (vault 7327), so a picked-up parcel shows only in `track`, never in this answer. */
export function readCancel(json: unknown, number: string): void {
  const answer = json as { status?: unknown; waybill?: unknown; remark?: string; error?: string } | null
  const said = mask(String(answer?.remark || answer?.error || '')).slice(0, 200), waybill = String(answer?.waybill ?? '')
  if (waybill && waybill !== number) throw new CourierError('unknown', `Delhivery answered for another waybill than ${number}.`, 'UNEXPECTED')
  const yes = (answer?.status === true && waybill === number && /has been cancell?ed/i.test(said)) || /already\s+(been\s+)?cancell?ed/i.test(said)
  if (yes && !/\bnot\b|cannot|can't|unable/i.test(said)) return
  throw said ? new CourierError('order', `Delhivery did not cancel ${number}: ${said}`, 'REFUSED') : new CourierError('unknown', `Delhivery did not cancel ${number}: unexpected answer`, 'UNEXPECTED')
}
type Shipment = { AWB?: unknown; ReferenceNo?: unknown; Status?: { Status?: string; StatusType?: string; StatusDateTime?: string; Instructions?: string } }
const shipments = (json: unknown): Shipment[] | null => {
  const data = (json as { ShipmentData?: { Shipment?: Shipment }[] } | null)?.ShipmentData
  return Array.isArray(data) ? data.flatMap(item => item?.Shipment ? [item.Shipment] : []) : null
}
/** Delhivery's status words to what Loupe shows and alerts on (R4.3, R6.7; nothing is fulfilled or cancelled from it).
 * Seen in Qimati's own reads: Manifested/UD ("Manifest uploaded"), Not Picked (a cancelled booking, at once and weeks
 * later, vault 7234, 6652), In Transit/UD ("Added to Bag", "Bag Received at Facility", "Vehicle Departed"; also a parcel
 * cancelled in transit, vault 7327), Delivered/DL ("Delivered to consignee"). From Delhivery's lifecycle page only:
 * Pending, Scheduled and Dispatched (on the move; "Out for delivery" seen as an instruction, vault 4207), Cancelled, RTO,
 * DTO, Collected, and the types RT (a return leg, even when the status says In Transit), PU and CN (reverse pickups).
 * Read after a cancel (design 2.4 point 23): a cancel before pickup stays "Not Picked", which reads 'booked' (vault 3659,
 * 6652, 7234); 'returned' then means Delhivery had the parcel (vault 7358: picked up 12:43, cancelled 17:34, from then
 * on type RT with ReverseInTransit). */
export function trackedState(status: string, type: string): Tracked['state'] {
  const s = status.trim().toLowerCase(), t = type.trim().toUpperCase()
  if (s.includes('cancel') || t === 'CN') return 'cancelled'
  if (/^(rto|dto|returned)/.test(s) || t === 'RT') return 'returned'
  if (s === 'delivered' || s === 'collected' || t === 'DL') return 'delivered'
  if (s === 'manifested' || s === 'not picked') return 'booked'
  if (s === 'in transit' || s === 'pending' || s === 'scheduled' || s === 'dispatched' || t === 'PU') return 'picked_up'
  return 'unknown'
}
/** One answer of the track call. An answer without shipments ("No such waybill or Order Id found") is nothing found for
 * that call, so one unknown number never loses the others. */
export function readTrack(json: unknown): Map<string, Tracked> {
  return new Map((shipments(json) ?? []).map(s => [String(s.AWB), { state: trackedState(s.Status?.Status ?? '', s.Status?.StatusType ?? ''), raw: [s.Status?.Status, s.Status?.Instructions].filter(Boolean).join(': '), at: s.Status?.StatusDateTime || null }]))
}
/** A waybill booked under this reference that Delhivery reports as booked and not yet picked up (Manifested or Not
 * Picked), or null; a parcel in transit, delivered or returned is never the answer just lost. It makes no claim about
 * cancellation: a cancelled booking keeps its reference (vault 8405) and reads "Not Picked" like a live one not yet
 * picked up (vault 7234). Which waybill to adopt is the caller's decision, on Loupe's own references (design 2.4 point 22). */
export function liveByReference(json: unknown, reference: string): string | null {
  const live = (shipments(json) ?? []).find(s => String(s.ReferenceNo) === reference && trackedState(s.Status?.Status ?? '', s.Status?.StatusType ?? '') === 'booked' && WAYBILL.test(String(s.AWB)))
  return live ? String(live.AWB) : null
}
/** The text of a Delhivery One tool's answer, sent as server-sent events or as plain JSON-RPC (as `d1-mcp-mint` reads it). */
export function readToolText(body: string): string {
  const parse = (text: string) => { try { return JSON.parse(text) as { result?: { content?: { text?: unknown }[]; isError?: boolean }; error?: { message?: string } } } catch { return null } }
  const rpc = body.split('\n').filter(line => line.startsWith('data: ')).map(line => parse(line.slice(6))).find(item => item?.result || item?.error) ?? parse(body)
  const text = rpc?.result?.content?.[0]?.text
  if (!rpc || rpc.error || rpc.result?.isError || typeof text !== 'string') throw new CourierError('account', `Delhivery One: ${String(rpc?.error?.message ?? (typeof text === 'string' ? text : 'unexpected answer')).slice(0, 200)}`, 'GATEWAY')
  return text
}
/** The wallet in rupees from `get-wallet-details`. Its exact fields were never recorded (only "works", vault 1144), so
 * every number labelled balance is a candidate (a JSON key, or the words before it in plain text), never one labelled a
 * threshold, minimum, limit, hold, alert or low mark; an available, current or wallet balance (or a bare `balance`) wins,
 * else the first. Nothing readable throws.
 * ponytail: label search, not a fixed path; pin it to the field once the owner's first server read shows the answer. */
export function readWallet(text: string): number {
  const found: { label: string; amount: number }[] = []
  const add = (label: string, value: unknown): void => {
    if (!/balance/i.test(label) || /threshold|min|limit|hold|block|alert|low/i.test(label) || (typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return
    const amount = typeof value === 'number' ? value : Number(value.replace(/rs\.?|₹|,|\s/gi, ''))
    if (Number.isFinite(amount)) found.push({ label, amount })
  }
  const visit = (value: unknown, key: string): void => { if (value && typeof value === 'object') for (const [inner, item] of Object.entries(value)) visit(item, inner); else add(key, value) }
  let json: unknown
  try { json = JSON.parse(text) } catch { json = undefined }
  if (json !== undefined) visit(json, '')
  else for (const match of text.matchAll(/([a-z ]{0,30}balance[^\d-]{0,40}?)(-?[\d,]+(?:\.\d+)?)/gi)) add(match[1]!, match[2]!.replace(/,/g, ''))
  const pick = found.find(item => /available|current|wallet|^balance$/i.test(item.label)) ?? found[0]
  if (!pick) throw new CourierError('account', 'Delhivery One gave no wallet balance.', 'GATEWAY')
  return pick.amount
}

/** A pickup request's answer (D216): the pickup id; `existed` when Delhivery already held one (the request is idempotent);
 * `day`: the pickup day the answer names, the asked day when it names that one, else Delhivery's own words ('' for none). */
export interface PickupAnswer { id: number; existed: boolean; day: string }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Delhivery's answer to `fm/request/new` in the three shapes saved in `Qimati SHIPPING/delhivery-bookings`: a new pickup
 * (`pickup_id` and its `pickup_date`, which Delhivery moves on its own: a Sunday or a late hour went to the next day), one
 * that already exists (`pr_exist`, error 669, "... Already Exist for 17 Nov in slot 14:00 - 18:00"), and the wallet
 * refusal (HTTP 400, `prepaid`: "Client wallet balance is 135.98 which is less than 500.0"). Read from the body, whatever
 * the status: an id is an answer. Anything else throws, its code the alert's reason (WALLET, HTTP_<n>, REFUSED). */
export function readPickup(json: unknown, status: number, asked: string): PickupAnswer {
  const answer = (json && typeof json === 'object' ? json : {}) as { pickup_id?: unknown; pickup_date?: unknown; pr_exist?: unknown; prepaid?: unknown; rmk?: unknown; data?: { message?: unknown } | null; error?: unknown }
  const error = answer.error && typeof answer.error === 'object' ? (answer.error as { message?: unknown }).message : answer.error
  const said = mask(String([answer.prepaid, answer.data?.message, error, answer.rmk].find(text => typeof text === 'string' && text.trim()) ?? '')).slice(0, 200)
  const id = Number(answer.pickup_id)
  if (Number.isSafeInteger(id) && id > 0) {
    if (answer.pr_exist !== true) return { id, existed: false, day: typeof answer.pickup_date === 'string' ? answer.pickup_date.slice(0, 10) : '' }
    const at = new Date(`${asked}T00:00:00Z`), named = `${String(at.getUTCDate()).padStart(2, '0')} ${MONTHS[at.getUTCMonth()]}`
    return { id, existed: true, day: said.includes(`for ${named} `) ? asked : /\bfor (\d{1,2} [A-Z][a-z]{2})\b/.exec(said)?.[1] ?? '' }
  }
  if (/wallet|balance/i.test(said)) throw new CourierError('account', `Delhivery refused the pickup: ${said}`, 'WALLET')
  throw new CourierError('account', `Delhivery did not book the pickup: ${said || `it answered ${status}`}`, status >= 200 && status < 300 ? 'REFUSED' : `HTTP_${status}`)
}

/** Delhivery's adapter: the Courier, plus the pickup request no other courier has (D216). */
export interface DelhiveryCourier extends Courier { pickup(day: string, count: number): Promise<PickupAnswer> }
export function delhiveryCourier(config: DelhiveryConfig, send: typeof fetch = fetch): DelhiveryCourier {
  /** One request; a network failure or a refused HTTP status becomes a classified CourierError. */
  const request = async (url: string, init: RequestInit, timeout = TIMEOUT_MS): Promise<Response> => {
    let response: Response
    try { response = await send(url, { ...init, signal: AbortSignal.timeout(timeout) }) } catch (cause) {
      const code = (cause as { cause?: { code?: string } } | null)?.cause?.code ?? ''
      throw NOT_SENT.has(code) ? new CourierError('account', `Delhivery could not be reached (${code}).`, code) : new CourierError('unknown', 'Delhivery did not answer.', 'NO_ANSWER')
    }
    // 502 and 504 come from a gateway that may have passed the request on: the booking may exist (design 2.4 point 33).
    if (!response.ok) throw new CourierError(response.status === 502 || response.status === 504 ? 'unknown' : 'account', `Delhivery answered ${response.status}.`, `HTTP_${response.status}`)
    return response
  }
  const express = async (path: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<unknown> => {
    const response = await request(BASE + path, { ...init, headers: { Authorization: `Token ${config.apiKey}`, Accept: 'application/json', ...init.headers } }, timeout)
    return response.json().catch(() => { throw new CourierError('unknown', `Delhivery answered ${response.status} without JSON.`, 'NO_JSON') })
  }
  const track = (query: string) => express(`/api/v1/packages/json/?${query}`)
  const one = config.one
  /** D216: this adapter's own bookings (one print request), by waybill: the contents words the label keeps, and the sort
   * code the booking answer carried (every saved answer has it), the label's fallback. */
  const bookings = new Map<string, { desc: string; sort?: string }>()
  return {
    id: 'Delhivery',
    book: async parcel => {
      const data = JSON.stringify({ shipments: [shipment(parcel)], pickup_location: { name: PICKUP_LOCATION } })
      const answer = await express('/api/cmu/create.json', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ format: 'json', data }).toString() }, BOOK_TIMEOUT_MS)
      const waybill = readBooking(answer), sort = (answer as { packages?: { sort_code?: unknown }[] } | null)?.packages?.[0]?.sort_code
      bookings.set(waybill, { desc: contents(parcel.packed ?? parcel.orders).desc, ...(typeof sort === 'string' && sort.trim() ? { sort: sort.trim() } : {}) })
      return waybill
    },
    findByReference: async reference => liveByReference(await track(`ref_ids=${encodeURIComponent(reference)}`), reference),
    // D216: a label of this request's own booking keeps the booked contents words, for the slip and every reprint of it; a
    // packing slip that cannot be read falls back to the sort code the booking answered (review 3), so it costs one read.
    label: async number => {
      const own = bookings.get(number)
      let label: DelhiveryLabel
      try { label = readLabel(await express(`/api/p/packing_slip?wbns=${encodeURIComponent(number)}`, {}, LABEL_TIMEOUT_MS), number) } catch (cause) {
        if (!own?.sort) throw cause
        label = { courier: 'Delhivery', fields: { sort_code: own.sort } }
      }
      return own ? { ...label, fields: { ...label.fields, desc: own.desc } } : label
    },
    cancel: async number => readCancel(await express('/api/p/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ waybill: number, cancellation: 'true' }) }), number),
    track: async numbers => {
      const out = new Map<string, Tracked>()
      for (let at = 0; at < numbers.length; at += 50) for (const [number, tracked] of readTrack(await track(`waybill=${numbers.slice(at, at + 50).map(encodeURIComponent).join(',')}`))) out.set(number, tracked)
      return out
    },
    // D216: the fields `delhivery_book.py` sends (lines 144-145). Asked again it answers pr_exist, so a retry never makes two.
    pickup: async (day, count) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(count) || count < 1) throw new CourierError('account', 'A pickup needs a day and a parcel count.', 'OUR_DATA')
      let response: Response
      try {
        response = await send(`${BASE}/fm/request/new/`, { method: 'POST', headers: { Authorization: `Token ${config.apiKey}`, Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ pickup_time: PICKUP_TIME, pickup_date: day, pickup_location: PICKUP_LOCATION, expected_package_count: count }), signal: AbortSignal.timeout(TIMEOUT_MS) })
      } catch { throw new CourierError('unknown', 'Delhivery did not answer the pickup request.', 'NO_ANSWER') }
      return readPickup(await response.json().catch(() => null), response.status, day)
    },
    // The wallet lives only behind the Delhivery One MCP gateway (design risk 4): a client_credentials token, then one
    // tools/call with the headers `d1-mcp-mint` sends. ponytail: a token minted per read; cache it if reads get frequent.
    ...(one ? {
      balance: async () => {
        const auth = await request(`${one.authUrl.replace(/\/+$/, '')}/realms/${encodeURIComponent(one.realm)}/protocol/openid-connect/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: one.clientId, client_secret: one.clientSecret }).toString() })
        const token = ((await auth.json().catch(() => null)) as { access_token?: unknown } | null)?.access_token
        if (typeof token !== 'string' || !token) throw new CourierError('account', 'Delhivery One sign-in gave no token.', 'GATEWAY')
        const answer = await request(one.mcpUrl, {
          method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get-wallet-details', arguments: {} } }),
          headers: { Authorization: `Bearer ${token}`, 'x-hq-client-id': one.clientCms, 'X-UCP-User-Email': one.userEmail || '--', 'X-UCP-Realm': one.realm, 'X-Request-ID': randomUUID(), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        })
        return readWallet(readToolText(await answer.text()))
      },
    } : {}),
  }
}

/** R2.5: one wallet read; below Rs 1,000 a `wallet_low` alert (owner's bot and the two team numbers), keyed by the IST day
 * so it goes once a day however often the cron reads. Without the gateway settings nothing is read and the answer says so. */
export async function checkWallet(courier: Pick<Courier, 'balance'>, alert: (input: AlertInput) => Promise<unknown>, now: Date = new Date()): Promise<{ balance: number | null; alerted: boolean; note?: string }> {
  if (!courier.balance) return { balance: null, alerted: false, note: 'Delhivery One settings (D1_*) are not set, so the wallet is not read.' }
  const balance = await courier.balance()
  if (balance >= WALLET_FLOOR) return { balance, alerted: false }
  const rupees = balance.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  await alert({ kind: 'wallet_low', key: `wallet_low:${istDay(now)}`, headline: `Delhivery wallet is low: Rs ${rupees}. Top it up before the next Delhivery booking.` })
  return { balance, alerted: true }
}
