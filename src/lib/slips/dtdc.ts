import { norm, units } from './plan'
import type { SlipOrder } from './types'

/**
 * DTDC bookings for packing slips (D184). A parcel that goes by DTDC is booked through DTDC's Shipsy API when its slip
 * is printed, so the slip carries the tracking number as a barcode and no sticker from the roll is needed. The owner's
 * rules (2026-12-02): every slip DTDC serves carries its number; when the same customer orders again the old order's
 * number is cancelled and the new order's number carries the parcel; an address or pincode change cancels the number
 * and books a new one, because DTDC has no proven edit. Pure builders here; `dtdcClient` is the only I/O.
 */
export interface DtdcConfig { apiKey: string; customerCode: string; serviceType: string; senderPhone: string }
export interface DtdcClient { book(order: SlipOrder): Promise<string>; cancel(number: string): Promise<void> }
const BASE = 'https://dtdcapi.shipsy.io/api/customer/integration/consignment'
const TIMEOUT_MS = 30_000
const COMMODITY_ARTIFICIAL_JEWELLERY = '17' // DTDC's commodity sheet
/** The sender on every consignment: the shop's own address, as on Shopify's packing slip. */
const ORIGIN = { name: 'Qimati', address_line_1: '302, A-6, SV Tower, Acharya Kriplani Marg', address_line_2: 'Adarsh Nagar', pincode: '302004', city: 'Jaipur', state: 'Rajasthan' }

/** Delhi, Delhi NCR and Rajasthan parcels are booked as GROUND EXPRESS, which issues the D-series numbers; everything
 * else goes by the account's default service (PRIORITY, the X series). Owner, 2026-12-02; the service name was found
 * by test bookings that day. NCR here is Gurugram (122), Faridabad (121) and Noida / Ghaziabad (201). */
export const NEAR_SERVICE = 'GROUND EXPRESS'
export function near(order: SlipOrder): boolean {
  const state = (order.shippingAddress?.provinceCode ?? '').trim().toUpperCase(), pin = (order.shippingAddress?.zip ?? '').replace(/\D/g, '')
  return state === 'DL' || state === 'RJ' || /^(110|121|122|201|3[0-4])/.test(pin)
}

export const dtdcConfigured = (config: DtdcConfig): boolean => !!(config.apiKey && config.customerCode && config.serviceType && /^\d{10}$/.test(config.senderPhone))

/** What the booking was made for. A reprint compares it with the order as it stands: a difference means the customer's
 * address changed after the number was issued, so the number is cancelled and a new one booked. */
export function addressKey(order: SlipOrder): string {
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

/** One consignment in Shipsy's softdata shape. Throws when the order cannot be booked as it stands. */
export function consignment(order: SlipOrder, config: DtdcConfig, service: string = config.serviceType): Record<string, unknown> {
  const a = order.shippingAddress
  const phone = tenDigits(a?.phone ?? order.phone), pin = (a?.zip ?? '').replace(/\D/g, '')
  if (!a?.address1 || !a.name) throw new Error('no shipping address')
  if (phone.length !== 10) throw new Error('no ten-digit phone')
  if (pin.length !== 6) throw new Error('no six-digit pincode')
  const { kg, cm } = parcelGuess(units(order))
  const origin = { ...ORIGIN, phone: config.senderPhone, alternate_phone: config.senderPhone }
  return {
    customer_code: config.customerCode, service_type_id: service, load_type: 'NON-DOCUMENT', description: 'Artificial jewellery', commodity_id: COMMODITY_ARTIFICIAL_JEWELLERY, num_pieces: '1',
    dimension_unit: 'cm', length: String(cm[0]), width: String(cm[1]), height: String(cm[2]), weight_unit: 'kg', weight: String(kg), declared_value: String(order.total),
    origin_details: origin, return_details: { ...origin, country: 'India', email: 'info@qimati.in' },
    destination_details: { name: a.name, phone, alternate_phone: phone, address_line_1: a.address1, address_line_2: a.address2 ?? '', pincode: pin, city: a.city ?? '', state: a.provinceCode ?? '' },
    customer_reference_number: order.name, invoice_number: order.name, invoice_date: order.createdAt.slice(0, 10),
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
  }
}
