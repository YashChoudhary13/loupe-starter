import { inflateSync } from 'node:zlib'
import { lines, norm, units } from './plan'
import type { SlipLabel, SlipOrder } from './types'

/**
 * DTDC bookings for packing slips (D184). A parcel that goes by DTDC is booked through DTDC's Shipsy API when its slip
 * is printed, so the slip carries the tracking number as a barcode and no sticker from the roll is needed. The owner's
 * rules (2026-12-02): every slip DTDC serves carries its number; when the same customer orders again the old order's
 * number is cancelled and the new order's number carries the parcel; an address or pincode change cancels the number
 * and books a new one, because DTDC has no proven edit. Pure builders here; `dtdcClient` is the only I/O.
 */
export interface DtdcConfig { apiKey: string; customerCode: string; serviceType: string; senderPhone: string }
export interface DtdcClient { book(order: SlipOrder): Promise<string>; cancel(number: string): Promise<void>; /** What DTDC's label says for a booked number (D190). */ label?(number: string): Promise<SlipLabel> }
export const BASE = 'https://dtdcapi.shipsy.io/api/customer/integration/consignment'
export const TIMEOUT_MS = 30_000
const COMMODITY_ARTIFICIAL_JEWELLERY = '17' // DTDC's commodity sheet
/** The sender on every consignment: the shop's own address, as on Shopify's packing slip. */
export const ORIGIN = { name: 'Qimati', address_line_1: '302, A-6, SV Tower, Acharya Kriplani Marg', address_line_2: 'Adarsh Nagar', pincode: '302004', city: 'Jaipur', state: 'Rajasthan' }

/** Delhi, Delhi NCR and Rajasthan parcels are booked as GROUND EXPRESS, which issues the D-series numbers; everything
 * else goes by the account's default service (PRIORITY, the X series). Owner, 2026-12-02; the service name was found
 * by test bookings that day. NCR here is Gurugram (122), Faridabad (121) and Noida / Ghaziabad (201). */
export const NEAR_SERVICE = 'GROUND EXPRESS'
export function near(order: SlipOrder): boolean {
  const state = (order.shippingAddress?.provinceCode ?? '').trim().toUpperCase(), pin = (order.shippingAddress?.zip ?? '').replace(/\D/g, '')
  return state === 'DL' || state === 'RJ' || /^(110|121|122|201|3[0-4])/.test(pin)
}

/** Owner, 8 Dec 2026: an order of many bags is too bulky for the X series and goes as D tracking, exactly like a Delhi,
 * NCR or Rajasthan parcel (never booked, no DTDC label; DTDC if it serves the pincode, special destinations too, else
 * Delhivery, else India Post). Counted on the pieces still to send, by the sub-category the product title ends with
 * ("Jaipur Bags 001 (Tote Bag)"): more than 1 tote or sling bag, more than 2 hair tool bags (Dyson bags) or sets of 3
 * pouches, more than 3 cosmetic pouches. Each group is counted together; coin pouches never count. */
const BULKY: readonly { kinds: readonly string[]; over: number }[] = [
  { kinds: ['tote bag', 'sling bag'], over: 1 },
  { kinds: ['hair tool bag', 'set of 3 pouches'], over: 2 },
  { kinds: ['cosmetic pouch'], over: 3 },
]
const bagKind = (title: string): string => title.match(/\(([^()]*)\)\s*$/)?.[1]?.trim().toLowerCase() ?? ''
export function bulky(order: SlipOrder): boolean {
  return BULKY.some(rule => lines(order).filter(line => rule.kinds.includes(bagKind(line.title))).reduce((sum, line) => sum + line.unfulfilledQuantity, 0) > rule.over)
}
/** A DTDC parcel that goes as D tracking (D186): near, or bulky. */
export const dParcel = (order: SlipOrder): boolean => near(order) || bulky(order)

export const dtdcConfigured = (config: DtdcConfig): boolean => !!(config.apiKey && config.customerCode && config.serviceType && /^\d{10}$/.test(config.senderPhone))

/** What the booking was made for. A reprint compares it with the order as it stands: a difference means the customer's
 * address changed after the number was issued, so the number is cancelled and a new one booked. */
export function addressKey(order: Pick<SlipOrder, 'shippingAddress' | 'phone'>): string {
  const a = order.shippingAddress
  return [a?.name, a?.address1, a?.address2, a?.city, a?.zip, tenDigits(a?.phone ?? order.phone)].map(part => norm(part)).join('|')
}
const tenDigits = (raw: string | null | undefined): string => (raw ?? '').replace(/\D/g, '').slice(-10)

/** Nothing is weighed at the slip printer, so weight and box are guessed from the piece count; DTDC weighs the parcel
 * again at the counter and bills that.
 * ponytail: guess of 100 g packing + 25 g a piece and three box sizes; replace with a scale reading when the desk has one. */
export function parcelGuess(pieces: number): { kg: number; cm: [number, number, number] } {
  return { kg: Math.max(0.25, Math.round((0.1 + 0.025 * pieces) * 100) / 100), cm: pieces <= 12 ? [20, 15, 5] : pieces <= 40 ? [24, 17, 8] : [30, 22, 12] }
}

/** One consignment in Shipsy's softdata shape. Throws when the order cannot be booked as it stands. `pieces` counts every
 * order travelling in the parcel (a club, D192); `reference` is the booking's own (Qimati9801, then -2, -3 …). */
export function consignment(order: SlipOrder, config: DtdcConfig, service: string = config.serviceType, pieces: number = units(order), reference: string = order.name): Record<string, unknown> {
  const a = order.shippingAddress
  const phone = tenDigits(a?.phone ?? order.phone), pin = (a?.zip ?? '').replace(/\D/g, '')
  if (!a?.address1 || !a.name) throw new Error('no shipping address')
  if (phone.length !== 10) throw new Error('no ten-digit phone')
  if (pin.length !== 6) throw new Error('no six-digit pincode')
  const { kg, cm } = parcelGuess(pieces)
  const origin = { ...ORIGIN, phone: config.senderPhone, alternate_phone: config.senderPhone }
  return {
    customer_code: config.customerCode, service_type_id: service, load_type: 'NON-DOCUMENT', description: 'Artificial jewellery', commodity_id: COMMODITY_ARTIFICIAL_JEWELLERY, num_pieces: '1',
    dimension_unit: 'cm', length: String(cm[0]), width: String(cm[1]), height: String(cm[2]), weight_unit: 'kg', weight: String(kg), declared_value: String(order.total),
    origin_details: origin, return_details: { ...origin, country: 'India', email: 'info@qimati.in' },
    destination_details: { name: a.name, phone, alternate_phone: phone, address_line_1: a.address1, address_line_2: a.address2 ?? '', pincode: pin, city: a.city ?? '', state: a.provinceCode ?? '' },
    customer_reference_number: reference, invoice_number: order.name, invoice_date: order.createdAt.slice(0, 10),
    cod_collection_mode: '', cod_amount: '', eway_bill: '', is_risk_surcharge_applicable: false, reference_number: '',
  }
}

/** DTDC's answer to a booking: the number, or the reason there is none. */
export function readBooking(json: unknown): string {
  const first = (json as { data?: { success?: boolean; reference_number?: string; message?: string; reason?: string }[]; error?: { message?: string } } | null)
  const row = first?.data?.[0]
  if (row?.success && typeof row.reference_number === 'string' && /^[A-Z0-9]{8,16}$/.test(row.reference_number)) return row.reference_number
  throw new Error(`DTDC did not book: ${row?.message || row?.reason || first?.error?.message || 'unexpected answer'}`.slice(0, 200))
}
/** DTDC's answer to a cancel. Anything that does not plainly say the number was cancelled is a failure: a parcel must
 * never travel on a number Loupe believes cancelled, nor a cancelled number stay printed as live. */
export function readCancel(json: unknown, number: string): void {
  const answer = json as { status?: string; success?: boolean; successConsignments?: { reference_number?: string }[]; failures?: { reference_number?: string; message?: string; reason?: string }[]; error?: { message?: string } } | null
  const failure = answer?.failures?.find(item => item.reference_number === number) ?? answer?.failures?.[0]
  if (failure) throw new Error(`DTDC did not cancel ${number}: ${failure.message || failure.reason || 'refused'}`.slice(0, 200))
  if (answer?.successConsignments?.some(item => item.reference_number === number) || (answer?.status === 'OK' && answer.success !== false && !answer.error)) return
  throw new Error(`DTDC did not cancel ${number}: ${answer?.error?.message || 'unexpected answer'}`.slice(0, 200))
}

/** Reads DTDC's 4x6 label PDF for what the booking answer does not carry (D190). The label is a JasperReports page whose
 * text sits as plain `(…) Tj` strings in one deflated stream, so no PDF library is needed. The two letter-and-two-digit
 * codes are the origin and destination branches, in that order; the mode is the last two-letter word (an address can
 * wrap a lone "IN" earlier on the page). Throws when the codes are not there: the slip then keeps its old header.
 * ponytail: reads text order, not positions; if DTDC redraws its label and the codes move, read positions instead. */
export function readLabel(pdf: Uint8Array): SlipLabel {
  const bytes = Buffer.from(pdf), texts: string[] = []
  for (let at = bytes.indexOf('stream'); at !== -1 && !texts.length; at = bytes.indexOf('stream', at + 6)) {
    const start = at + (bytes[at + 6] === 13 ? 8 : 7), end = bytes.indexOf('endstream', start)
    if (end === -1) break
    let page = ''
    try { page = inflateSync(bytes.subarray(start, end)).toString('latin1') } catch { continue } // not a deflated stream (or the word inside one)
    for (const match of page.matchAll(/\(((?:[^()\\]|\\.)*)\)\s*Tj/g)) texts.push(match[1]!.replace(/\\(.)/g, '$1').trim())
  }
  const codes = texts.filter(text => /^[A-Z]\d{2}$/.test(text))
  if (codes.length < 2) throw new Error('DTDC label without its ORG and DST codes')
  return {
    org: codes[0]!, dst: codes[1]!, mode: texts.filter(text => /^[A-Z]{2}$/.test(text)).pop() ?? '',
    service: texts.find(text => /^(PRIORITY|GROUND EXPRESS|EXPRESS)$/.test(text)) ?? '',
    weight: /Weight:\s*([\d./]+)/.exec(texts.join('\n'))?.[1] ?? '', date: /\b\d{2}-\d{2}-\d{4}\b/.exec(texts.join('\n'))?.[0] ?? '',
  }
}

export function dtdcClient(config: DtdcConfig, send: typeof fetch = fetch): DtdcClient {
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await send(BASE + path, { method: 'POST', headers: { 'api-key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
    return response.json().catch(() => { throw new Error(`DTDC answered ${response.status} without JSON.`) })
  }
  return {
    // A near parcel DTDC will not take as GROUND EXPRESS (the service does not run to every pincode) is booked by the default service.
    book: async order => {
      if (near(order) && NEAR_SERVICE !== config.serviceType) {
        try { return readBooking(await post('/softdata', { consignments: [consignment(order, config, NEAR_SERVICE)] })) }
        catch (cause) { if (!(cause instanceof Error && cause.message.startsWith('DTDC did not book'))) throw cause }
      }
      return readBooking(await post('/softdata', { consignments: [consignment(order, config)] }))
    },
    cancel: async number => readCancel(await post('/cancel', { AWBNo: [number], customerCode: config.customerCode }), number),
    label: async number => {
      const response = await send(`${BASE}/shippinglabel/stream?reference_number=${encodeURIComponent(number)}&label_code=SHIP_LABEL_4X6&label_format=pdf`, { headers: { 'api-key': config.apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!response.ok) throw new Error(`DTDC answered ${response.status} for the label.`)
      return readLabel(new Uint8Array(await response.arrayBuffer()))
    },
  }
}
