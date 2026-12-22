import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { dtdcCourier, masked, readBookingAnswer, sendFailure, trackedState } from '@/lib/couriers/dtdc'
import { couriers } from '@/lib/couriers'
import { CourierError } from '@/lib/couriers/types'
import type { ParcelDecision } from '@/lib/slips/club'
import { bagPoints, bulky } from '@/lib/slips/bags'
import { consignment, dParcel, dtdcClient, dtdcConfigured, near, parcelGuess, readBooking, readCancel, readLabel } from '@/lib/slips/dtdc'
import { printSlips } from '@/lib/slips/print'
import { labelBlock, printedNumber, renderSlipDocument, trackingBlock } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { order as worldOrder, printWorld, sameAs, seedRow } from './helpers/print-world'

const config = { apiKey: 'k', customerCode: 'QO0000', serviceType: 'PRIORITY', senderPhone: '9000000000' }
const order = (n: number, changes: Partial<SlipOrder> = {}): SlipOrder => ({
  id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: '2026-12-02T05:00:00Z', note: null, tags: [], email: null, phone: '+91 90000 000' + String(n).slice(-2), financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 1365.4, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Delhi', provinceCode: 'DL', zip: '110 030', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'OPEN', holdReasons: [] }],
  lines: [{ title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 10, unfulfilledQuantity: 10, requiresShipping: true, imageUrl: null }], ...changes,
})
const strip = (changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...changes })
const stored = (n: number, s: SlipStrip, mark: SlipPrintRow['mark'] = 'PACK'): SlipPrintRow => ({ id: `row${n}`, batch_id: 'b0', order_id: `gid://shopify/Order/${n}`, order_name: `Qimati${n}`, order_number: n, mark, strip: s, progress: 'marked', progress_error: null, printed_at: '2026-12-02T06:00:00Z' })

describe('DTDC booking: the consignment and the answers', () => {
  it('guesses weight and box from the piece count, never under 250 g', () => {
    expect(parcelGuess(1)).toEqual({ kg: 0.25, cm: [20, 15, 5] }); expect(parcelGuess(10)).toEqual({ kg: 0.35, cm: [20, 15, 5] })
    expect(parcelGuess(33)).toEqual({ kg: 0.93, cm: [24, 17, 8] }); expect(parcelGuess(124)).toEqual({ kg: 3.2, cm: [30, 22, 12] })
  })
  it('builds one prepaid consignment with ten-digit phone, six-digit pincode and the order name as reference', () => {
    const c = consignment(order(9453), config) as Record<string, unknown> & { destination_details: Record<string, string>; origin_details: Record<string, string> }
    expect(c).toMatchObject({ customer_code: 'QO0000', service_type_id: 'PRIORITY', commodity_id: '17', weight: '0.35', declared_value: '1365.4', customer_reference_number: 'Qimati9453', cod_amount: '' })
    expect(c.destination_details).toMatchObject({ phone: '9000000053', pincode: '110030', name: 'Buyer 9453' }); expect(c.origin_details.phone).toBe('9000000000')
  })
  it('sends a second address line with no letter or digit as empty (a lone "." made DTDC refuse a parcel, 10 Dec 2026)', () => {
    const line2 = (address2: string | null) => (consignment(order(1, { shippingAddress: { ...order(1).shippingAddress!, address2 } }), config) as { destination_details: Record<string, string> }).destination_details.address_line_2
    expect(line2('.')).toBe(''); expect(line2(' - ')).toBe(''); expect(line2(null)).toBe('')
    expect(line2(' Near Gate 2 ')).toBe('Near Gate 2'); expect(line2('१२ मार्ग')).toBe('१२ मार्ग')
  })
  it('refuses an order it cannot book rather than sending a half address', () => {
    expect(() => consignment(order(1, { shippingAddress: null }), config)).toThrow('no shipping address')
    expect(() => consignment(order(1, { phone: '123' }), config)).toThrow('no ten-digit phone')
    expect(() => consignment(order(1, { shippingAddress: { ...order(1).shippingAddress!, zip: 'S10 2TN' } }), config)).toThrow('no six-digit pincode')
  })
  it('reads a number only from a plain success, and a cancel only from a plain yes', () => {
    expect(readBooking({ status: 'OK', data: [{ success: true, reference_number: 'X1011849275' }] })).toBe('X1011849275')
    expect(() => readBooking({ status: 'OK', data: [{ success: false, message: 'Invalid pincode' }] })).toThrow('Invalid pincode')
    expect(() => readBooking({ error: { message: 'Wrong api key' } })).toThrow('Wrong api key'); expect(() => readBooking(null)).toThrow('unexpected answer')
    expect(() => readCancel({ status: 'OK', success: true, successConsignments: [{ reference_number: 'X1' }] }, 'X1')).not.toThrow()
    expect(() => readCancel({ status: 'OK', failures: [{ reference_number: 'X1', message: 'Already picked up' }] }, 'X1')).toThrow('Already picked up')
    expect(() => readCancel({ error: { message: 'Wrong api key' } }, 'X1')).toThrow('Wrong api key'); expect(() => readCancel(null, 'X1')).toThrow('unexpected answer')
  })
  it('is configured only with every value, and sends the key as a header to the booking and cancel paths', async () => {
    expect(dtdcConfigured(config)).toBe(true); expect(dtdcConfigured({ ...config, apiKey: '' })).toBe(false); expect(dtdcConfigured({ ...config, senderPhone: '12345' })).toBe(false)
    const seen: { url: string; key: string; body: unknown }[] = []
    const send = (async (url: string, init: RequestInit) => { seen.push({ url, key: (init.headers as Record<string, string>)['api-key'], body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify(url.endsWith('/softdata') ? { data: [{ success: true, reference_number: 'X1011849275' }] } : { status: 'OK', success: true })) }) as unknown as typeof fetch
    const client = dtdcClient(config, send)
    expect(await client.book(order(9453, { shippingAddress: { ...order(1).shippingAddress!, provinceCode: 'KA', zip: '560068' } }))).toBe('X1011849275'); await client.cancel('X1011849275')
    expect(seen.map(s => s.url.split('/').pop())).toEqual(['softdata', 'cancel']); expect(seen.every(s => s.key === 'k')).toBe(true)
    expect(seen[1].body).toEqual({ AWBNo: ['X1011849275'], customerCode: 'QO0000' })
  })
})

describe('R1.11 (owner, 8 Dec 2026): bags in points; a parcel past 3 points goes as D tracking, like Delhi, NCR and Rajasthan', () => {
  const bag = (kind: string, quantity: number, left = quantity) => ({ title: `Jaipur Bags 0${quantity}${kind.length} (${kind})`, variantTitle: null, sku: 'JBG001', quantity, unfulfilledQuantity: left, requiresShipping: true, imageUrl: null })
  const mumbai = (...lines: ReturnType<typeof bag>[]) => order(1, { shippingAddress: { ...order(1).shippingAddress!, provinceCode: 'MH', zip: '400077' }, lines })
  it('tote and sling 3, hair tool bag and set of 3 pouches 1.5, cosmetic pouch 1; coin pouch and jewellery 0', () => {
    expect([bagPoints(mumbai(bag('Tote Bag', 1))), bagPoints(mumbai(bag('Sling Bag', 1))), bagPoints(mumbai(bag('Hair Tool Bag', 1))), bagPoints(mumbai(bag('Set of 3 Pouches', 1))), bagPoints(mumbai(bag('Cosmetic Pouch', 1))), bagPoints(mumbai(bag('Coin Pouch', 5))), bagPoints(order(1))]).toEqual([3, 3, 1.5, 1.5, 1, 0, 0])
  })
  it('more than 3 points is bulky: the owner\'s three limits, and the groups add up', () => {
    expect([bulky([mumbai(bag('Tote Bag', 1))]), bulky([mumbai(bag('Tote Bag', 2))]), bulky([mumbai(bag('Hair Tool Bag', 2))]), bulky([mumbai(bag('Hair Tool Bag', 3))]), bulky([mumbai(bag('Cosmetic Pouch', 3))]), bulky([mumbai(bag('Cosmetic Pouch', 4))])]).toEqual([false, true, false, true, false, true])
    expect([bulky([mumbai(bag('Tote Bag', 1), bag('Hair Tool Bag', 2), bag('Cosmetic Pouch', 3))]), bulky([mumbai(bag('Tote Bag', 1), bag('Cosmetic Pouch', 1))]), bulky([mumbai(bag('Hair Tool Bag', 1), bag('Cosmetic Pouch', 1), bag('Coin Pouch', 9))])]).toEqual([true, true, false])
  })
  it('only the pieces still to send count; the parcel\'s orders are added together', () => {
    expect(bulky([mumbai(bag('Tote Bag', 3, 1))])).toBe(false) // two already sent
    expect([bulky([mumbai(bag('Tote Bag', 1)), mumbai(bag('Cosmetic Pouch', 1))]), bulky([mumbai(bag('Tote Bag', 1)), order(2)])]).toEqual([true, false])
    expect([dParcel(mumbai(bag('Tote Bag', 1)), [mumbai(bag('Tote Bag', 1)), mumbai(bag('Sling Bag', 1))]), dParcel(mumbai(bag('Tote Bag', 1))), dParcel(order(1))]).toEqual([true, false, true]) // order(1) is in Delhi
  })
})

describe('Delhi, NCR and Rajasthan go by GROUND EXPRESS, the D series (owner, 2026-12-02)', () => {
  const to = (provinceCode: string | null, zip: string) => order(1, { shippingAddress: { ...order(1).shippingAddress!, provinceCode, zip } })
  it('knows a near parcel by state or pincode', () => {
    expect(near(to('DL', '110030'))).toBe(true); expect(near(to('RJ', '313001'))).toBe(true); expect(near(to(null, '302039'))).toBe(true)
    expect(near(to('HR', '122001'))).toBe(true); expect(near(to('HR', '121004'))).toBe(true); expect(near(to('UP', '201301'))).toBe(true)
    expect(near(to('UP', '226010'))).toBe(false); expect(near(to('HR', '134109'))).toBe(false); expect(near(to('MH', '400077'))).toBe(false); expect(near(to('GJ', '360001'))).toBe(false)
  })
  const client = (answers: Record<string, unknown>) => {
    const services: string[] = []
    const send = (async (_url: string, init: RequestInit) => { const service = JSON.parse(String(init.body)).consignments[0].service_type_id as string; services.push(service); const answer = answers[service]; if (answer === 'down') throw new Error('network'); return new Response(JSON.stringify(answer)) }) as unknown as typeof fetch
    return { services, dtdc: dtdcClient(config, send) }
  }
  it('books a near parcel as GROUND EXPRESS and a far one by the default service', async () => {
    const a = client({ 'GROUND EXPRESS': { data: [{ success: true, reference_number: 'D1017550053' }] }, PRIORITY: { data: [{ success: true, reference_number: 'X1011849275' }] } })
    expect(await a.dtdc.book(to('DL', '110030'))).toBe('D1017550053'); expect(await a.dtdc.book(to('MH', '400077'))).toBe('X1011849275'); expect(a.services).toEqual(['GROUND EXPRESS', 'PRIORITY'])
  })
  it('a near parcel GROUND EXPRESS refuses is booked by the default service; DTDC being down is not a refusal', async () => {
    const a = client({ 'GROUND EXPRESS': { data: [{ success: false, message: "SERVICE TYPE 'GROUND EXPRESS' NOT APPLICABLE FOR THIS PINCODE PAIR" }] }, PRIORITY: { data: [{ success: true, reference_number: 'X1011849275' }] } })
    expect(await a.dtdc.book(to('RJ', '327001'))).toBe('X1011849275'); expect(a.services).toEqual(['GROUND EXPRESS', 'PRIORITY'])
    const b = client({ 'GROUND EXPRESS': 'down' })
    await expect(b.dtdc.book(to('RJ', '327001'))).rejects.toThrow('network'); expect(b.services).toEqual(['GROUND EXPRESS'])
  })
})

describe('couriers/dtdc: every answer classified as R2.1 wants it (D192), from the answers saved on the Mac', () => {
  const answer = (row: Record<string, unknown>) => ({ status: 'OK', data: [row] }), answerOf = answer
  const kind = (status: number, json: unknown, pin = '') => { try { return readBookingAnswer(status, json, pin) } catch (cause) { return cause instanceof CourierError ? `${cause.kind}:${cause.code}` : 'thrown' } }
  it('a number only from a plain success', () => {
    expect(readBookingAnswer(200, answer({ success: true, reference_number: 'X1011864824', customer_reference_number: 'Qimati9765' }))).toBe('X1011864824')
  })
  it('NO_SERIES_AVAILABLE is the account, though it arrives with reason WRONG_INPUT (7 Dec); only the listed refusals or one naming the destination pincode are this order (point 32)', () => {
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: 'NO_SERIES_AVAILABLE', reference_number: '' }))).toBe('account:NO_SERIES_AVAILABLE')
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: 'TAT data not found for source pincode 302004, destination pincode 110001 and service type B2C PREMIUM' }))).toBe('order:WRONG_INPUT')
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: "SERVICE TYPE 'GROUND_EXPRESS' NOT APPLICABLE FOR THIS PINCODE PAIR" }))).toBe('order:WRONG_INPUT')
    expect(kind(200, answer({ success: false, message: 'Special destination not enabled' }))).toBe('order:REFUSED')
    expect(kind(200, answer({ success: false, message: 'Pincode 110030 is not serviceable' }), '110030')).toBe('order:REFUSED')
    // An unknown refusal waits at DTDC (the same courier, an alert, R2.3): a message without the destination's pincode,
    // the shop's own pickup pincode, anything new on DTDC's side.
    expect(kind(200, answer({ success: false, message: 'Pincode 110030 is not serviceable' }))).toBe('account:REFUSED')
    expect(kind(200, answer({ success: false, message: 'Origin pincode 302004 is not mapped to the customer code' }), '110030')).toBe('account:REFUSED')
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: 'Customer code is blocked' }), '110030')).toBe('account:REFUSED')
    // Point 32's added line: the destination and a phone or a name as well waits red (the next courier gets the same).
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: 'Invalid consignee phone 9876543210 for destination pincode 400001' }), '400001')).toBe('account:REFUSED')
    expect(kind(200, answer({ reason: 'WRONG_INPUT', success: false, message: 'Consignee name missing for pincode 400001' }), '400001')).toBe('account:REFUSED')
  })
  it('keeps a DTDC number readable while it hides a phone (review-b round 4)', () => {
    expect(masked('Consignment X4000000001 refused for phone 9876543210; see D1017550053')).toBe('Consignment X4000000001 refused for phone [number hidden]; see D1017550053')
  })
  it('never stores a phone a refusal names (review-b N3)', () => {
    try { readBookingAnswer(200, answer({ success: false, message: 'Invalid consignee phone +91 98765 43210 for destination pincode 400001' }), '400001') } catch (cause) {
      expect((cause as Error).message).toBe('DTDC refused this parcel: Invalid consignee phone [number hidden] for destination pincode 400001')
    }
    expect.assertions(1)
  })
  it('a refused key, any HTTP error, DTDC down or an error object are the account; an answer without a number or a refusal is unknown', () => {
    expect(kind(401, null)).toBe('account:HTTP_401'); expect(kind(403, {})).toBe('account:HTTP_403'); expect(kind(503, null)).toBe('account:HTTP_503'); expect(kind(500, null)).toBe('account:HTTP_500')
    // Point 33: a gateway's 502 or 504 may hide a saved booking: unknown, answer-lost, never sent again by itself.
    expect(kind(502, null)).toBe('unknown:HTTP_502'); expect(kind(504, { data: [{ success: true, reference_number: 'X1011864824' }] })).toBe('unknown:HTTP_504')
    expect(kind(400, { error: { message: 'bad request' } })).toBe('account:HTTP_400'); expect(kind(200, { error: { message: 'Wrong api key' } })).toBe('account:HTTP_200')
    expect(kind(200, { status: 'OK' })).toBe('unknown:NO_ANSWER'); expect(kind(200, null)).toBe('unknown:NO_ANSWER')
  })
  it('no connection before sending is the account; a timeout or a broken connection after sending is unknown', () => {
    expect(sendFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).toMatchObject({ kind: 'account', code: 'NETWORK' })
    expect(sendFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))).toMatchObject({ kind: 'account' })
    expect(sendFailure(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))).toMatchObject({ kind: 'unknown', code: 'TIMEOUT' })
    expect(sendFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))).toMatchObject({ kind: 'unknown', code: 'CONNECTION' })
  })
  const fake = (answers: Record<string, { status?: number; json?: unknown; throws?: Error }>) => {
    const seen: { url: string; method: string; body: Record<string, unknown> | null; key: string }[] = []
    const send = (async (url: string, init: RequestInit) => {
      seen.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null, key: (init.headers as Record<string, string>)['api-key']! })
      const path = Object.keys(answers).find(part => url.includes(part))!, a = answers[path]!
      if (a.throws) throw a.throws
      return new Response(JSON.stringify(a.json ?? null), { status: a.status ?? 200 })
    }) as unknown as typeof fetch
    return { seen, courier: dtdcCourier(config, send) }
  }
  it('books with the booking\'s own reference and the parcel\'s pieces, always the account\'s service, never GROUND EXPRESS (D186)', async () => {
    const { seen, courier } = fake({ softdata: { json: { status: 'OK', data: [{ success: true, reference_number: 'X1011864830' }] } } })
    const delhi = { ...order(9812), shippingAddress: { ...order(9812).shippingAddress!, provinceCode: 'DL', zip: '110030' } }
    expect(await courier.book({ reference: 'Qimati9812-2', orders: [delhi], pieces: 33 })).toBe('X1011864830')
    const sent = (seen[0]!.body!.consignments as Record<string, unknown>[])[0]!
    expect(sent).toMatchObject({ service_type_id: 'PRIORITY', customer_reference_number: 'Qimati9812-2', invoice_number: 'Qimati9812', weight: '0.93', length: '24' }); expect(seen[0]!.key).toBe('k')
  })
  it('a timeout is unknown, an order Loupe cannot send is OUR_DATA (point 34), a cancel refused is classified and BOOKING_NOT_SYNCED named', async () => {
    await expect(fake({ softdata: { throws: Object.assign(new Error('x'), { name: 'TimeoutError' }) } }).courier.book({ reference: 'Qimati1', orders: [order(1)], pieces: 1 })).rejects.toMatchObject({ kind: 'unknown' })
    const ours = fake({})
    await expect(ours.courier.book({ reference: 'Qimati1', orders: [order(1, { shippingAddress: null })], pieces: 1 })).rejects.toMatchObject({ kind: 'account', code: 'OUR_DATA' })
    await expect(ours.courier.book({ reference: 'Qimati1', orders: [order(1, { phone: '123' })], pieces: 1 })).rejects.toMatchObject({ code: 'OUR_DATA', message: expect.stringContaining('Correct it in Shopify') })
    expect(ours.seen).toEqual([]) // nothing was sent
    await expect(fake({ softdata: { json: answerOf({ success: false, message: 'Destination pincode 110030 is not serviceable' }) } }).courier.book({ reference: 'Qimati1', orders: [order(1)], pieces: 1 })).rejects.toMatchObject({ kind: 'order' })
    await expect(fake({ cancel: { json: { status: 'OK', failures: [{ reference_number: 'X1', message: 'BOOKING_NOT_SYNCED' }] } } }).courier.cancel('X1')).rejects.toMatchObject({ kind: 'order', code: 'BOOKING_NOT_SYNCED' })
    await expect(fake({ cancel: { status: 502 } }).courier.cancel('X1')).rejects.toMatchObject({ kind: 'account', code: 'HTTP_502' })
    await expect(fake({ cancel: { json: { status: 'OK', success: true, successConsignments: [{ success: true, reference_number: 'X1' }] } } }).courier.cancel('X1')).resolves.toBeUndefined()
    expect(await fake({}).courier.findByReference('Qimati1')).toBeNull()
  })
  it('one booking call waits at most 20 s; a label, a cancel or a track read keeps the 30 s of D184 (point 35)', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    try {
      const { courier } = fake({ softdata: { json: answerOf({ success: true, reference_number: 'X1011864830' }) }, cancel: { json: { status: 'OK', success: true, successConsignments: [{ reference_number: 'X1' }] } } })
      await courier.book({ reference: 'Qimati1', orders: [order(1)], pieces: 1 }); await courier.cancel('X1')
      expect(timeout.mock.calls.map(call => call[0])).toEqual([20_000, 30_000])
    } finally { timeout.mockRestore() }
  })
  it('reads the label as a DTDC CourierLabel, and the track status loosely, shown only', async () => {
    const send = (async () => new Response(labelPdf(LABEL_TEXTS) as unknown as BodyInit)) as unknown as typeof fetch
    expect(await dtdcCourier(config, send).label('X1011849386')).toEqual({ courier: 'DTDC', ...LABEL })
    expect(['softdata_upload', 'pickup_completed', 'rtb_manifested', 'in_transit', 'delivered', 'rto_delivered', 'cancelled', '', 'weird'].map(trackedState)).toEqual(['booked', 'picked_up', 'picked_up', 'picked_up', 'delivered', 'returned', 'cancelled', 'unknown', 'unknown'])
    const tracked = await fake({ track: { json: { status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: Date.UTC(2026, 11, 7, 9) }] } } }).courier.track(['X1'])
    expect(tracked.get('X1')).toEqual({ state: 'picked_up', raw: 'pickup_completed', at: '2026-12-07T09:00:00.000Z' })
  })
  it('couriers(env) holds DTDC only when every DTDC value is set', () => {
    const none = { delhiveryApiKey: '', delhiveryOne: null }
    expect(Object.keys(couriers({ dtdc: config, ...none }))).toEqual(['DTDC']); expect(couriers({ dtdc: { ...config, apiKey: '' }, ...none })).toEqual({})
  })
})

describe('the club rule of D184 is replaced by the owner\'s final rules (7 Dec 2026)', () => {
  it('an older order\'s live number is never cancelled because a newer order of the customer prints', async () => {
    const w = printWorld({ open: [worldOrder(1), sameAs(1, 2)] })
    seedRow(w, worldOrder(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } })
    await printSlips('staff', null, w.deps)
    expect(w.state.cancels).toEqual([]); expect(w.row(1).strip.tracking?.number).toBe('X1000000001')
  })
  it('R3.3: decided "ride", the newer order travels on the older number: no booking, nothing cancelled', async () => {
    const w = printWorld({ open: [worldOrder(1), sameAs(1, 2)], decide: () => ({ kind: 'ride', on: 1, cancel: [], rebook: false }) })
    seedRow(w, worldOrder(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', courier: 'DTDC' } })
    await printSlips('staff', null, w.deps)
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.state.cancels).toEqual([]); expect(w.row(2).strip.ridesOn?.number).toBe('X1000000001')
  })
  it('R3.5: club orders printing together are decided one by one in order number, so the newer sees the number the older just got', async () => {
    const seen: (string | null)[] = []
    const decide = vi.fn((self: { number: number }, group: readonly { number: number; live: { number: string } | null }[]): ParcelDecision => {
      seen.push(group.find(m => m.number === 1)?.live?.number ?? null)
      return self.number === 1 ? { kind: 'book' } : { kind: 'ride', on: 1, cancel: [], rebook: false }
    })
    const w = printWorld({ open: [sameAs(1, 2), worldOrder(1)], decide })
    await printSlips('staff', null, w.deps)
    expect(decide.mock.calls.map(call => call[0].number)).toEqual([1, 2]); expect(seen).toEqual([null, 'X9000000001'])
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati1', pieces: 4 })]); expect(w.row(2).strip.ridesOn?.number).toBe('X9000000001')
  })
})

describe('the slip shows the number', () => {
  const show = (strip: SlipStrip) => trackingBlock(printedNumber(strip))
  it('draws the courier, a barcode and the number in the header, and nothing without a live number', () => {
    const block = show(strip({ tracking: { number: 'X1011849275', addressKey: 'a' } }))
    expect(block).toContain('<small>DTDC</small>'); expect(block).toContain('<svg class=tbar'); expect(block).toContain('<b>X1011849275</b>')
    expect(show(strip({ tracking: { number: '53190000000001', addressKey: 'a', courier: 'Delhivery' } }))).toContain('<small>DELHIVERY</small>')
    expect(show(strip())).toBe(''); expect(show(strip({ tracking: { number: '', addressKey: 'a', cancelled: ['X1'] } }))).toBe(''); expect(show(strip({ tracking: { number: '<x>', addressKey: 'a' } }))).toBe('')
  })
  it('puts the block between the shop name and the order number; a slip printed before the queue without a number says to use a roll sticker', () => {
    const rows = [stored(1, strip({ tracking: { number: 'X1011849275', addressKey: 'a' } })), stored(2, strip({ tracking: { number: '', addressKey: 'a', error: 'DTDC did not book: pincode' } }))]
    const html = renderSlipDocument({ rows, orders: [order(1), order(2)], title: 't', printedBy: 'me', printedAt: '2026-12-02T06:00:00Z', backHref: '/dispatch/print' })
    const first = html.slice(html.indexOf('data-order="Qimati1"'), html.indexOf('data-order="Qimati2"'))
    expect(first.indexOf('QIMATI')).toBeLessThan(first.indexOf('X1011849275')); expect(first.indexOf('X1011849275')).toBeLessThan(first.indexOf('Order Qimati1'))
    expect(html).toContain('use a sticker from the roll. Qimati2 (DTDC did not book: pincode)'); expect(html.slice(html.indexOf('data-order="Qimati2"'))).not.toContain('class=track')
  })
})

/** A page shaped like DTDC's label: plain text strings in one deflated stream, after a stream that is not text. */
const labelPdf = (texts: string[]): Uint8Array => Buffer.concat([Buffer.from('%PDF-1.5\n1 0 obj\n<</Length 4>>stream\n\x00\x01\x02\x03\nendstream\nendobj\n2 0 obj\n<</Filter/FlateDecode>>stream\n'),
  deflateSync(Buffer.from(texts.map(text => `BT /F1 10 Tf (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n'), 'latin1')), Buffer.from('\nendstream\nendobj\n%%EOF')])
const LABEL_TEXTS = ['TO :', 'FROM:', 'Buyer (9),', '9 Main St', 'IN', 'Pcs: 001  OF  001', 'PRIORITY', 'Weight: 1.2/1.584 03-12-2026', '16:59:37', 'X1011849386', 'Mode:', 'X', 'ORG', 'DST', 'Q01', 'C48', '600082', 'X1011849386', 'AR']
const LABEL = { org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '1.2/1.584', date: '03-12-2026' }

describe('the slip carries the content of DTDC\'s label (D190)', () => {
  it('reads the branch codes, mode, service, weight and date from the label, and refuses a page without the codes', () => {
    expect(readLabel(labelPdf(LABEL_TEXTS))).toEqual(LABEL)
    expect(readLabel(labelPdf(LABEL_TEXTS.filter(text => text !== 'AR' && !text.startsWith('Weight'))))).toMatchObject({ dst: 'C48', mode: 'IN', weight: '', date: '' })
    expect(() => readLabel(labelPdf(['TO :', 'Q01']))).toThrow('ORG and DST'); expect(() => readLabel(new Uint8Array([1, 2, 3]))).toThrow('ORG and DST')
  })
  it('reads a destination branch with three digits, and never takes an address line for a branch (10019, 10 Dec: K119)', () => {
    const texts = LABEL_TEXTS.map(text => (text === '9 Main St' ? 'B101' : text === 'C48' ? 'K119' : text))
    expect(readLabel(labelPdf(texts))).toEqual({ ...LABEL, dst: 'K119' })
  })
  it('asks DTDC for the label of the number with the account key', async () => {
    const asked: { url: string; key: string }[] = []
    const send = (async (url: string, init: RequestInit) => { asked.push({ url, key: (init.headers as Record<string, string>)['api-key']! }); return new Response(labelPdf(LABEL_TEXTS) as unknown as BodyInit) }) as unknown as typeof fetch
    expect(await dtdcClient(config, send).label!('X1011849386')).toEqual(LABEL)
    expect(asked).toEqual([{ url: 'https://dtdcapi.shipsy.io/api/customer/integration/consignment/shippinglabel/stream?reference_number=X1011849386&label_code=SHIP_LABEL_4X6&label_format=pdf', key: 'k' }])
    await expect(dtdcClient(config, (async () => new Response('no', { status: 500 })) as unknown as typeof fetch).label!('X1')).rejects.toThrow('500')
  })
  it('keeps the label with the booked number, and keeps the number when the label cannot be read', async () => {
    const down = () => new CourierError('account', 'label down', 'HTTP_500')
    const w = printWorld({ open: [worldOrder(1), worldOrder(2)], dtdc: { label: [{ courier: 'DTDC', ...LABEL }, down(), down(), down()] } })
    await printSlips('staff', null, w.deps)
    expect(w.row(1).strip.tracking).toMatchObject({ number: 'X9000000001', label: { courier: 'DTDC', ...LABEL } })
    expect(w.row(2).strip.tracking).toMatchObject({ number: 'X9000000002' }); expect(w.row(2).strip.tracking!.label).toBeUndefined()
  })
  it('draws the label in place of the shop name, the order block and the addresses, and keeps the old header without a label', () => {
    const block = labelBlock(printedNumber(strip({ tracking: { number: 'X1011849386', addressKey: 'a', label: LABEL } })), order(9520))
    for (const text of ['<b>Q01</b>', '<b>C48</b>', '<b>PRIORITY</b>', 'Mode: <b>AR</b>', 'Weight: <b>1.2/1.584</b>', '<strong>110030</strong>', '<b>X1011849386</b>', '<i>X</i>', 'Don&#39;t collect money', 'Ref. No: Qimati9520', 'Ship value: 1365.40', 'PIN:302004', 'svg class=tbar', 'svg class=bar']) expect(block).toContain(text)
    expect(labelBlock(printedNumber(strip({ tracking: { number: 'X1011849386', addressKey: 'a' } })), order(1))).toBe(''); expect(labelBlock(printedNumber(strip({ tracking: { number: '', addressKey: 'a', label: LABEL } })), order(1))).toBe('')
    const html = renderSlipDocument({ rows: [stored(1, strip({ tracking: { number: 'X1011849386', addressKey: 'a', label: LABEL } })), stored(2, strip({ tracking: { number: 'X1011849387', addressKey: 'a' } }))], orders: [order(1), order(2)], title: 't', printedBy: 'me', printedAt: '2026-12-02T06:00:00Z', backHref: '/' })
    const first = html.slice(html.indexOf('data-order="Qimati1"'), html.indexOf('data-order="Qimati2"')), second = html.slice(html.indexOf('data-order="Qimati2"'))
    expect(first).toContain('class=dl-main'); expect(first).not.toContain('Ship to'); expect(first).not.toContain('class=shop'); expect(second).toContain('Ship to'); expect(second).toContain('class=track'); expect(second).not.toContain('class=dl-main')
  })
})
