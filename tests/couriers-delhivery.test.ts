import { describe, expect, it, vi } from 'vitest'
import { checkWallet, delhiveryCourier, liveByReference, readBooking, readCancel, readLabel, readToolText, readTrack, readWallet, shipment, trackedState, type DelhiveryOneConfig } from '@/lib/couriers/delhivery'
import { CourierError, type ParcelSpec } from '@/lib/couriers/types'
import type { AlertInput } from '@/lib/flow/types'
import { delhiveryLabelBlock } from '@/lib/slips/label-delhivery'
import { renderSlipDocument } from '@/lib/slips/render'
import type { SlipOrder } from '@/lib/slips/types'

// Every value below is invented. The shapes are the answers saved in `Qimati SHIPPING/delhivery-bookings` (create,
// cancel) and Delhivery's public API pages (packing slip, track); no customer's name, phone or address.
const order = (n: number, changes: Partial<SlipOrder> = {}): SlipOrder => ({
  id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: '2026-12-07T05:00:00Z', note: null, tags: [], email: null, phone: '+91 90000 00001', financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 1200.555, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Test Lane`, address2: 'Block B', city: 'Testpur', provinceCode: 'KA', zip: '560 001', country: 'India' },
  fulfillmentOrders: [], lines: [{ title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 10, unfulfilledQuantity: 10, requiresShipping: true, imageUrl: null }], ...changes,
})
const parcel = (changes: Partial<ParcelSpec> = {}): ParcelSpec => ({ reference: 'Qimati9001', orders: [order(9001)], pieces: 10, ...changes })
const WAYBILL = '90000000000017'
const created = { cash_pickups: 0.0, cash_pickups_count: 0.0, cod_amount: 0.0, cod_count: 0, package_count: 1, pickups_count: 0, prepaid_count: 1, replacement_count: 0, success: true, upload_wbn: 'UPL0000000000000000001',
  packages: [{ client: 'TESTCLIENT EXPRESS', cod_amount: 0.0, payment: 'Pre-paid', refnum: 'Qimati9001', remarks: [''], serviceable: true, sort_code: 'AAA/BBB', status: 'Success', waybill: WAYBILL }] }
const refused = (remark: string, changes: Record<string, unknown> = {}) => ({ ...created, success: false, prepaid_count: 0, rmk: 'An internal Error has occurred, Please get in touch with client.support@delhivery.com',
  packages: [{ ...created.packages[0], status: 'Fail', waybill: '', remarks: [remark], ...changes }] })
const walletCrash = refused("Crashing while saving package due to exception 'Prepaid client manifest charge API failed due to insufficient balance'. Package might have been partially saved.")
const packingSlip = { packages_found: 1, packages: [{ wbn: WAYBILL, oid: 'Qimati9001', sort_code: 'AAA/BBB', pt: 'Pre-paid', weight: 350, cd: '2026-12-07T11:02:03.456', pin: 560001, name: 'Buyer 9001', address: '9001 Test Lane', contact: '9000000001', barcode: 'data:image/png;base64,AAAA', destination: 'Testpur (Karnataka)' }] }
const shipmentOf = (awb: string, ref: string, status: string, type: string) => ({ Shipment: { AWB: awb, ReferenceNo: ref, PickUpDate: null, Status: { Status: status, StatusType: type, StatusDateTime: '2026-12-07T12:00:00', Instructions: `${status} note`, StatusLocation: 'Test_Hub' } } })
const one: DelhiveryOneConfig = { clientId: 'cid', clientSecret: 'csecret', authUrl: 'https://auth.test/', realm: 'realm1', clientCms: 'cms::client::1', mcpUrl: 'https://gateway.test/mcp', userEmail: '' }

type Seen = { url: string; method: string; headers: Record<string, string>; body: string }
/** A fake network: each answer in turn, or one per path; records every request. */
function network(answer: (url: string) => Response | Promise<Response> | Error) {
  const seen: Seen[] = []
  const send = (async (url: string, init: RequestInit = {}) => {
    seen.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body ?? '') })
    const out = await answer(url)
    if (out instanceof Error) throw out
    return out
  }) as unknown as typeof fetch
  return { seen, send }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const failure = async (promise: Promise<unknown>): Promise<CourierError> => {
  const error = await promise.then(() => null, (cause: unknown) => cause)
  if (!(error instanceof CourierError)) throw new Error(`expected a CourierError, got ${String(error)}`)
  return error
}
const netError = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } })

describe('Delhivery booking (R1.5): the shipment Loupe sends', () => {
  it('books one prepaid Express shipment under the reference, with weight, box, phone and pincode as Delhivery wants them', () => {
    expect(shipment(parcel())).toMatchObject({
      name: 'Buyer 9001', add: '9001 Test Lane, Block B', pin: '560001', city: 'Testpur', state: 'Karnataka', country: 'India', phone: '9000000001', order: 'Qimati9001',
      payment_mode: 'Prepaid', cod_amount: '0', total_amount: '1200.56', products_desc: 'Artificial jewellery', hsn_code: '7117', quantity: '10',
      weight: '500', shipment_length: 24, shipment_width: 17, shipment_height: 6, shipping_mode: 'Express', seller_inv: 'Qimati9001', // D216: always 0.5 kg, 24x17x6
    })
  })
  it('sends the state by name, as the Mac books, from the new and the old province codes; an unknown code as it is', () => {
    const at = (code: string) => shipment(parcel({ orders: [order(9001, { shippingAddress: { ...order(9001).shippingAddress!, provinceCode: code } })] })).state
    expect(['RJ', 'TS', 'TG', 'UK', 'CG', 'OD', 'OR', 'dl', 'XX'].map(at)).toEqual(['Rajasthan', 'Telangana', 'Telangana', 'Uttarakhand', 'Chhattisgarh', 'Odisha', 'Odisha', 'Delhi', 'XX'])
  })
  it('names every order of a club, sums their totals and keeps the later reference of a re-booking', () => {
    const s = shipment(parcel({ reference: 'Qimati9001-2', orders: [order(9001), order(8990, { total: 100 })], pieces: 33 }))
    expect(s).toMatchObject({ order: 'Qimati9001-2', products_desc: 'Artificial jewellery (Qimati9001, Qimati8990)', total_amount: '1300.56', weight: '500', shipment_length: 24, seller_inv: 'Qimati9001' })
  })
  it('refuses our own missing data before any call, as OUR_DATA that never moves courier (design 2.4 point 34)', async () => {
    const { seen, send } = network(() => json(created))
    const courier = delhiveryCourier({ apiKey: 'k', one: null }, send)
    for (const bad of [order(1, { shippingAddress: null }), order(1, { phone: '123' }), order(1, { shippingAddress: { ...order(1).shippingAddress!, zip: 'S10 2TN' } })]) {
      const error = await failure(courier.book(parcel({ orders: [bad] })))
      expect([error.kind, error.code]).toEqual(['account', 'OUR_DATA']); expect(error.message).toMatch(/Correct it in Shopify\.$/)
    }
    expect(seen).toHaveLength(0)
  })
  it('posts the form create.json takes with the token header and never asks for a pickup (R1.10)', async () => {
    const { seen, send } = network(() => json(created))
    expect(await delhiveryCourier({ apiKey: 'k', one: null }, send).book(parcel())).toBe(WAYBILL)
    expect(seen[0]).toMatchObject({ url: 'https://track.delhivery.com/api/cmu/create.json', method: 'POST' })
    expect(seen[0].headers.Authorization).toBe('Token k')
    const form = new URLSearchParams(seen[0].body)
    expect(form.get('format')).toBe('json')
    expect(JSON.parse(form.get('data')!)).toMatchObject({ pickup_location: { name: 'Qimati' }, shipments: [{ order: 'Qimati9001' }] })
    expect(seen.some(s => s.url.includes('/fm/'))).toBe(false)
  })
})

describe('Delhivery booking failures (R2.1, design 2.2): account waits in red, order moves on, unknown may be booked', () => {
  const kind = (answer: unknown) => { try { readBooking(answer); return null } catch (error) { return [(error as CourierError).kind, (error as CourierError).code] } }
  it('reads a waybill only from a plain success', () => {
    expect(readBooking(created)).toBe(WAYBILL)
    expect(kind({ ...created, packages: [{ ...created.packages[0], waybill: '' }] })).toEqual(['unknown', 'UNEXPECTED'])
  })
  it('an empty wallet is the account: same courier, red, alert', () => {
    expect(kind(walletCrash)).toEqual(['account', 'WALLET'])
    expect((() => { try { readBooking(walletCrash) } catch (error) { return (error as Error).message } })()).toContain('insufficient balance')
  })
  it('a refused pin or address is the order: next courier', () => {
    expect(kind(refused('Pincode is not serviceable', { serviceable: false }))).toEqual(['order', 'NOT_SERVICEABLE'])
    expect(kind(refused('Incomplete address'))).toEqual(['order', 'ADDRESS'])
    expect(kind(refused('Invalid pin code'))).toEqual(['order', 'ADDRESS'])
    // Only the destination moves a parcel (design 2.4 point 32): a phone or a name is not on Delhivery's short list.
    for (const remark of ['Invalid consignee phone', 'Consignee name missing', 'Shipping mode invalid', 'Invalid phone and pincode', 'Consignee phone invalid for pin 302004',
      'Invalid consignee name; address too short', 'email address invalid', 'Mobile number invalid for this pincode']) expect(kind(refused(remark))).toEqual(['account', 'REFUSED'])
  })
  it('any other refusal waits in red for a person, never moving couriers by itself', () => {
    expect(kind(refused('ClientWarehouse matching query does not exist'))).toEqual(['account', 'REFUSED'])
    expect(kind({ ...created, success: false, error: true, rmk: 'client is not active', packages: [] })).toEqual(['account', 'REFUSED'])
    // Our side named, address words or not: a fault of the account would otherwise move every Delhivery parcel (R2.1).
    for (const remark of ['Pickup location address is not registered', 'Return address missing for client', 'Seller phone number is invalid', 'ClientWarehouse state inactive', 'Origin city not found'])
      expect(kind(refused(remark))).toEqual(['account', 'REFUSED'])
    expect(kind(refused('Pincode not serviceable for client', { serviceable: false }))).toEqual(['order', 'NOT_SERVICEABLE'])
    expect(kind({ ...created, success: false, rmk: 'An internal Error has occurred, Please get in touch with client.support@delhivery.com', packages: [] })).toEqual(['account', 'REFUSED'])
  })
  it('a reference already taken may be our own lost booking: unknown, so the caller asks findByReference', () => {
    expect(kind(refused('Duplicate order id'))).toEqual(['unknown', 'REFERENCE_TAKEN'])
  })
  it('never carries a phone number from what Delhivery says into the reason; the waybill stays', () => {
    const message = (answer: unknown) => { try { readBooking(answer); return '' } catch (error) { return (error as Error).message } }
    expect(message(refused('Invalid consignee phone 9876543210'))).toBe('Delhivery did not book: Invalid consignee phone …')
    expect(message(refused('Consignee phone +91 98765 43210 is not valid'))).toBe('Delhivery did not book: Consignee phone … is not valid')
    expect(message(refused(`Duplicate order id for ${WAYBILL}`))).toContain(WAYBILL)
    expect(() => readCancel({ status: false, waybill: WAYBILL, error: 'Call 919876543210 to cancel' }, WAYBILL)).toThrow('Call … to cancel')
  })
  it('classifies the network and HTTP the same way', async () => {
    const cases: [Response | Error, string, string][] = [
      [json({}, 401), 'account', 'HTTP_401'], [json({}, 403), 'account', 'HTTP_403'], [json({}, 500), 'account', 'HTTP_500'], [json({}, 503), 'account', 'HTTP_503'],
      [json({}, 502), 'unknown', 'HTTP_502'], [json({}, 504), 'unknown', 'HTTP_504'],
      [netError('ECONNREFUSED'), 'account', 'ECONNREFUSED'], [netError('ENOTFOUND'), 'account', 'ENOTFOUND'], [netError('UND_ERR_CONNECT_TIMEOUT'), 'account', 'UND_ERR_CONNECT_TIMEOUT'],
      [Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'unknown', 'NO_ANSWER'], [netError('ECONNRESET'), 'unknown', 'NO_ANSWER'],
      [new Response('<html>busy</html>', { status: 200 }), 'unknown', 'NO_JSON'],
    ]
    for (const [answer, expectedKind, code] of cases) {
      const error = await failure(delhiveryCourier({ apiKey: 'k', one: null }, network(() => answer).send).book(parcel()))
      expect([error.kind, error.code]).toEqual([expectedKind, code])
    }
  })
})

describe('Delhivery: find by reference, label, cancel, track', () => {
  it('finds a waybill under a reference only while Delhivery reports it booked and not picked up', async () => {
    const list = (...items: unknown[]) => ({ ShipmentData: items })
    expect(liveByReference(list(shipmentOf(WAYBILL, 'Qimati9001-L', 'Manifested', 'UD')), 'Qimati9001-L')).toBe(WAYBILL)
    // "Not Picked" is booked as far as tracking can tell: a cancelled booking reads the same (vault 7234), so the caller
    // decides what to adopt on its own references (design 2.4 point 22).
    expect(liveByReference(list(shipmentOf(WAYBILL, 'Qimati9001-L', 'Not Picked', 'UD')), 'Qimati9001-L')).toBe(WAYBILL)
    for (const [status, type] of [['In Transit', 'UD'], ['Dispatched', 'UD'], ['Delivered', 'DL'], ['Returned', 'RT'], ['In Transit', 'RT'], ['Cancelled', 'CN'], ['Lost', 'LT']])
      expect(liveByReference(list(shipmentOf(WAYBILL, 'Qimati9001-L', status!, type!)), 'Qimati9001-L')).toBeNull()
    expect(liveByReference(list(shipmentOf(WAYBILL, 'Qimati9001', 'Manifested', 'UD')), 'Qimati9001-L')).toBeNull()
    expect(liveByReference(list(shipmentOf(WAYBILL, 'Qimati9001-2', 'Manifested', 'UD')), 'Qimati9001')).toBeNull()
    expect(liveByReference({ Error: 'No such reference' }, 'Qimati9001')).toBeNull()
    const { seen, send } = network(() => json(list(shipmentOf(WAYBILL, 'Qimati9001', 'Manifested', 'UD'))))
    expect(await delhiveryCourier({ apiKey: 'k', one: null }, send).findByReference('Qimati9001')).toBe(WAYBILL)
    expect(seen[0].url).toBe('https://track.delhivery.com/api/v1/packages/json/?ref_ids=Qimati9001')
    // A failed look-up is not "not found": the caller must not book again on it.
    expect((await failure(delhiveryCourier({ apiKey: 'k', one: null }, network(() => json({}, 500)).send).findByReference('Qimati9001'))).kind).toBe('account')
  })
  it('keeps the label fields the slip prints and nothing about the customer', async () => {
    expect(readLabel(packingSlip, WAYBILL)).toEqual({ courier: 'Delhivery', fields: { sort_code: 'AAA/BBB', pt: 'Pre-paid', weight: '350', cd: '2026-12-07T11:02:03.456' } })
    expect(() => readLabel({ packages: [{ ...packingSlip.packages[0], sort_code: null }] }, WAYBILL)).toThrow('without its sort code')
    expect(() => readLabel(packingSlip, '90000000000024')).toThrow('without its sort code')
    expect(() => readLabel({ packages: [], packages_found: 0 }, WAYBILL)).toThrow()
    const { seen, send } = network(() => json(packingSlip))
    await delhiveryCourier({ apiKey: 'k', one: null }, send).label(WAYBILL)
    expect(seen[0].url).toBe(`https://track.delhivery.com/api/p/packing_slip?wbns=${WAYBILL}`)
  })
  it('resolves a cancel only on a plain yes for this waybill', async () => {
    expect(() => readCancel({ status: true, waybill: WAYBILL, order_id: 'Qimati9001', remark: 'Shipment has been cancelled.' }, WAYBILL)).not.toThrow()
    expect(() => readCancel({ status: false, waybill: WAYBILL, error: 'Shipment already cancelled' }, WAYBILL)).not.toThrow()
    const refusals = [
      { status: 'Failure', waybill: WAYBILL, error: 'Shipment data cannot be changed as Current status is In Transit' },
      { status: true, waybill: WAYBILL, remark: 'Shipment cannot be cancelled' },
      { status: false, waybill: WAYBILL, error: 'Shipment is already picked up, cannot be cancelled' },
      { status: true, waybill: WAYBILL, remark: 'Shipment will be cancelled once the request is processed' },
      { status: true, waybill: WAYBILL, remark: 'Shipment marked to be cancelled' },
      { status: true, waybill: '', remark: 'Shipment has been cancelled.' },
      { status: true, remark: 'Shipment has been cancelled.' },
    ]
    for (const answer of refusals) expect(() => readCancel(answer, WAYBILL)).toThrow(CourierError)
    expect(() => readCancel({ status: true, waybill: '90000000000024', remark: 'Shipment has been cancelled.' }, WAYBILL)).toThrow('another waybill')
    expect(() => readCancel(null, WAYBILL)).toThrow('unexpected answer')
    const { seen, send } = network(() => json({ status: true, waybill: WAYBILL, order_id: 'Qimati9001', remark: 'Shipment has been cancelled.' }))
    await delhiveryCourier({ apiKey: 'k', one: null }, send).cancel(WAYBILL)
    expect(seen[0]).toMatchObject({ url: 'https://track.delhivery.com/api/p/edit', method: 'POST' })
    expect(JSON.parse(seen[0].body)).toEqual({ waybill: WAYBILL, cancellation: 'true' })
  })
  it('reads Delhivery status words as Loupe shows them', () => {
    // Seen in Qimati's reads: Manifested, Not Picked, In Transit, Delivered. The rest from Delhivery's lifecycle page.
    const words = [['Manifested', 'UD'], ['Not Picked', 'UD'], ['In Transit', 'UD'], ['Pending', 'UD'], ['Scheduled', 'UD'], ['Dispatched', 'UD'], ['Delivered', 'DL'], ['Collected', 'DL'],
      ['RTO', 'RT'], ['In Transit', 'RT'], ['DTO', 'RT'], ['Returned', 'RT'], ['Cancelled', 'CN'], ['Lost', 'LT'], ['', '']]
    expect(words.map(([s, t]) => trackedState(s!, t!))).toEqual(['booked', 'booked', 'picked_up', 'picked_up', 'picked_up', 'picked_up', 'delivered', 'delivered',
      'returned', 'returned', 'returned', 'returned', 'cancelled', 'unknown', 'unknown'])
    const tracked = readTrack({ ShipmentData: [shipmentOf(WAYBILL, 'Qimati9001', 'In Transit', 'UD')] })
    expect(tracked.get(WAYBILL)).toEqual({ state: 'picked_up', raw: 'In Transit: In Transit note', at: '2026-12-07T12:00:00' })
    expect(readTrack({ Error: 'No such waybill or Order Id found' }).size).toBe(0)
  })
  it('tracks up to 50 waybills a call', async () => {
    const numbers = Array.from({ length: 120 }, (_, i) => String(90000000000000 + i))
    const { seen, send } = network(url => json({ ShipmentData: new URL(url).searchParams.get('waybill')!.split(',').map(awb => shipmentOf(awb, 'Qimati1', 'Manifested', 'UD')) }))
    const tracked = await delhiveryCourier({ apiKey: 'k', one: null }, send).track(numbers)
    expect(seen.map(s => new URL(s.url).searchParams.get('waybill')!.split(',').length)).toEqual([50, 50, 20])
    expect(tracked.size).toBe(120)
  })
  it('keeps the other calls when one call of 50 finds nothing', async () => {
    const numbers = Array.from({ length: 60 }, (_, i) => String(90000000000000 + i))
    const { send } = network(url => {
      const asked = new URL(url).searchParams.get('waybill')!.split(',')
      return json(asked.length === 10 ? { Error: 'No such waybill or Order Id found' } : { ShipmentData: asked.map(awb => shipmentOf(awb, 'Qimati1', 'Manifested', 'UD')) })
    })
    expect((await delhiveryCourier({ apiKey: 'k', one: null }, send).track(numbers)).size).toBe(50)
  })
})

describe('Delhivery wallet (R2.5)', () => {
  const walletText = JSON.stringify({ data: { wallet: { min_threshold_balance: 100, wallet_balance: '742.50' } } })
  const gateway = (text: string, sse = true) => network(url => url.startsWith('https://auth.test')
    ? json({ access_token: 'minted', expires_in: 300 })
    : new Response(sse ? `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })}\n\n` : JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })))
  it('mints a token and calls get-wallet-details with the headers the proxy sends', async () => {
    const { seen, send } = gateway(walletText)
    const courier = delhiveryCourier({ apiKey: 'k', one }, send)
    expect(await courier.balance!()).toBe(742.5)
    expect(seen[0]).toMatchObject({ url: 'https://auth.test/realms/realm1/protocol/openid-connect/token', method: 'POST' })
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toEqual({ grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret' })
    expect(seen[1].url).toBe('https://gateway.test/mcp')
    expect(seen[1].headers).toMatchObject({ Authorization: 'Bearer minted', 'x-hq-client-id': 'cms::client::1', 'X-UCP-User-Email': '--', 'X-UCP-Realm': 'realm1', Accept: 'application/json, text/event-stream' })
    expect(JSON.parse(seen[1].body)).toMatchObject({ method: 'tools/call', params: { name: 'get-wallet-details', arguments: {} } })
    expect(await delhiveryCourier({ apiKey: 'k', one }, gateway(walletText, false).send).balance!()).toBe(742.5)
  })
  it('has no balance without the gateway settings', () => {
    expect(delhiveryCourier({ apiKey: 'k', one: null }).balance).toBeUndefined()
  })
  it('reads the balance and never the threshold; a negative wallet too; nothing readable is a failure', () => {
    expect(readWallet(JSON.stringify({ min_balance: 100, balance: -143.87 }))).toBe(-143.87)
    expect(readWallet(JSON.stringify({ result: [{ name: 'prepaid', available_balance: 'Rs 1,250.00' }] }))).toBe(1250)
    expect(readWallet('Wallet balance: ₹ 364.97 (threshold 100)')).toBe(364.97)
    expect(readWallet('Minimum balance threshold: 100. Current balance: Rs 742.50')).toBe(742.5)
    expect(readWallet(JSON.stringify({ low_balance_alert: 500, balance: 742.5 }))).toBe(742.5)
    expect(readWallet(JSON.stringify({ total_balance: 5000, available_balance: 400 }))).toBe(400)
    expect(() => readWallet(JSON.stringify({ threshold_balance: 100 }))).toThrow('no wallet balance')
    expect(() => readWallet('Error: The tool call failed (HTTP 401).')).toThrow('no wallet balance')
  })
  it('turns a gateway error into a failure, not a number', () => {
    expect(() => readToolText(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'unauthorised' } })}`)).toThrow('unauthorised')
    expect(() => readToolText(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'tool failed' }] } }))).toThrow('tool failed')
    expect(() => readToolText('not json')).toThrow(CourierError)
  })
  it('alerts below Rs 1,000, once a day by key, in one plain line', async () => {
    const raised: AlertInput[] = []
    const alert = async (input: AlertInput) => { raised.push(input) }
    expect(await checkWallet({ balance: async () => 1000 }, alert)).toEqual({ balance: 1000, alerted: false })
    expect(await checkWallet({ balance: async () => 999.5 }, alert, new Date('2026-12-07T19:00:00Z'))).toEqual({ balance: 999.5, alerted: true })
    expect(raised).toEqual([{ kind: 'wallet_low', key: 'wallet_low:2026-12-08', headline: 'Delhivery wallet is low: Rs 999.50. Top it up before the next Delhivery booking.' }])
    expect(raised[0].headline).not.toMatch(/\n/)
    expect(await checkWallet({}, alert)).toMatchObject({ balance: null, alerted: false })
    expect(raised).toHaveLength(1)
  })
})

describe('Delhivery label on the slip (R1.5)', () => {
  const label = readLabel(packingSlip, WAYBILL) as Extract<ReturnType<typeof readLabel>, { courier: 'Delhivery' }>
  it('carries the waybill barcode, the sort code, the receiver and big pincode, the reference and the order barcode', () => {
    const html = delhiveryLabelBlock(label, WAYBILL, order(9001))
    expect(html).toContain('<small>DELHIVERY</small><svg class=tbar')
    expect(html).toContain(`<b>${WAYBILL}</b>`)
    expect(html).toContain('<small>SORT</small><b>AAA/BBB</b>')
    expect(html).toContain('<b>Buyer 9001</b>')
    expect(html).toContain('<strong>560001</strong>')
    expect(html).toContain('Pre-paid<b>Don&#39;t collect money</b>')
    expect(html).toContain('<b>Express</b>')
    expect(html).toContain('Weight: <b>350 g</b>')
    expect(html).toContain('Ship Date: 07-12-2026')
    expect(html).toContain('Ref. No: Qimati9001')
    expect(html).toContain('<svg class=bar') // the QC gun's order barcode (D180)
    expect(html).not.toContain('CHECK COURIER')
  })
  it('escapes what the customer typed', () => {
    const html = delhiveryLabelBlock(label, WAYBILL, order(9001, { shippingAddress: { ...order(9001).shippingAddress!, name: '<script>x</script>' } }))
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;'); expect(html).not.toContain('<script>')
  })
  it('never says prepaid on a label that says otherwise', () => {
    expect(delhiveryLabelBlock({ courier: 'Delhivery', fields: { ...label.fields, pt: 'COD' } }, WAYBILL, order(9001))).not.toContain('collect money')
  })
  it('draws nothing without a sort code or a waybill, so the slip prints its plain header and the number stays', () => {
    expect(delhiveryLabelBlock({ courier: 'Delhivery', fields: {} }, WAYBILL, order(9001))).toBe('')
    expect(delhiveryLabelBlock(label, 'X1011849275', order(9001))).toBe('')
    expect(delhiveryLabelBlock(label, '', order(9001))).toBe('')
  })
  it('uses only boxes the slip stylesheet draws', () => {
    const css = renderSlipDocument({ rows: [], orders: [], title: 't', printedBy: 'p', printedAt: '2026-12-07T06:00:00Z', backHref: '/' })
    const used = new Set([...delhiveryLabelBlock(label, WAYBILL, order(9001)).matchAll(/class=([a-z-]+)/g)].map(match => match[1]!))
    for (const name of used) expect(css).toContain(`.${name}`)
  })
})

describe('the wallet cron route', () => {
  const secret = 'a'.repeat(64), keys = ['CRON_SECRET', 'DELHIVERY_BOOKING', 'DELHIVERY_PICKUP', 'DELHIVERY_API_KEY', 'D1_CLIENT_ID', 'D1_CLIENT_SECRET', 'D1_AUTH_URL', 'D1_REALM', 'D1_CLIENT_CMS', 'D1_MCP_URL', 'D1_USER_EMAIL']
  const raised: AlertInput[] = []
  const call = async (env: Record<string, string>, auth = `Bearer ${secret}`) => {
    vi.resetModules(); vi.doMock('server-only', () => ({}))
    vi.doMock('@/lib/flow/alerts', () => ({ raiseAlert: async (input: AlertInput) => { raised.push(input); return 'raised' } }))
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]))
    for (const key of keys) delete process.env[key]
    Object.assign(process.env, { CRON_SECRET: secret, ...env })
    try {
      const { POST } = await import('@/app/api/cron/delhivery-wallet/route')
      return await POST(new Request('https://loupe.test/api/cron/delhivery-wallet', { method: 'POST', headers: { authorization: auth } }))
    } finally { for (const key of keys) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key] }
  }
  it('refuses a caller without the cron secret', async () => {
    expect((await call({}, 'Bearer wrong')).status).toBe(401)
  })
  it('says the wallet is not read without the D1 settings, and reads it and raises the alert through raiseAlert below Rs 1,000', async () => {
    expect(await (await call({})).json()).toMatchObject({ ok: true, balance: null, alerted: false })
    const fake = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => String(input).startsWith('https://auth.test')
      ? json({ access_token: 'minted' }) : new Response(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"wallet_balance": 420.5}' }] } })}\n`))
    try {
      const d1 = { D1_CLIENT_ID: 'cid', D1_CLIENT_SECRET: 'cs', D1_AUTH_URL: 'https://auth.test', D1_REALM: 'r', D1_CLIENT_CMS: 'cms', D1_MCP_URL: 'https://gateway.test/mcp' }
      expect(await (await call(d1)).json()).toMatchObject({ ok: true, balance: 420.5, alerted: true })
      // The wallet is read whether or not Delhivery books (design 2.4 point 19).
      expect(await (await call({ ...d1, DELHIVERY_BOOKING: 'on' })).json()).toMatchObject({ ok: true, balance: 420.5, alerted: true })
      expect(raised).toHaveLength(2) // the fake raiseAlert keeps both; the real one stores the second under the same key as a no-op
      for (const input of raised) expect(input).toMatchObject({ kind: 'wallet_low', key: expect.stringMatching(/^wallet_low:\d{4}-\d{2}-\d{2}$/), headline: expect.stringContaining('Rs 420.50') })
      // A URL not on https is not configured: the client secret never goes over plain http.
      expect(await (await call({ ...d1, D1_AUTH_URL: 'http://auth.test' })).json()).toMatchObject({ balance: null })
      expect(fake).toHaveBeenCalledTimes(4)
    } finally { fake.mockRestore() }
  })
})

describe('couriers(env) and the booking switch (D194, design 2.4 point 31)', () => {
  const dtdc = { apiKey: '', customerCode: '', serviceType: '', senderPhone: '' }
  it('holds Delhivery whenever the key is set, so numbers already booked can be cancelled and tracked; the wallet read only with the D1 settings', async () => {
    const { couriers } = await import('@/lib/couriers/index')
    expect(couriers({ dtdc, delhiveryApiKey: '', delhiveryOne: one }).Delhivery).toBeUndefined()
    expect(couriers({ dtdc, delhiveryApiKey: 'k', delhiveryOne: null }).Delhivery).toMatchObject({ id: 'Delhivery' })
    expect(couriers({ dtdc, delhiveryApiKey: 'k', delhiveryOne: null }).Delhivery!.balance).toBeUndefined()
    expect(typeof couriers({ dtdc, delhiveryApiKey: 'k', delhiveryOne: one }).Delhivery!.balance).toBe('function')
  })
  it('books Delhivery only when DELHIVERY_BOOKING is exactly "on"; DTDC always; with it off the key still gives a courier that cancels', async () => {
    vi.resetModules(); vi.doMock('server-only', () => ({}))
    const { serverEnv } = await import('@/lib/env')
    const { canBook, couriers } = await import('@/lib/couriers/index')
    const saved = { booking: process.env.DELHIVERY_BOOKING, key: process.env.DELHIVERY_API_KEY }
    try {
      process.env.DELHIVERY_API_KEY = 'k'
      const at = (value: string | undefined) => { if (value === undefined) delete process.env.DELHIVERY_BOOKING; else process.env.DELHIVERY_BOOKING = value; return canBook('Delhivery', serverEnv) }
      expect([undefined, '', 'ON', 'On', 'true', '1', 'yes', ' on', 'on '].map(at)).toEqual(Array(9).fill(false))
      expect(canBook('DTDC', serverEnv)).toBe(true)
      const booked = { ShipmentData: [{ Shipment: { AWB: WAYBILL, Status: { StatusType: 'UD', Status: 'Manifested' }, Scans: [{ ScanDetail: { ScanDateTime: '2026-12-07T10:30:00', ScanType: 'UD', StatusCode: 'X-UCI' } }] } }] }
      const { seen, send } = network(url => json(url.includes('/packages/json/') ? booked : { status: true, waybill: WAYBILL, order_id: 'Qimati9001-L', remark: 'Shipment has been cancelled.' }))
      await couriers(serverEnv, send).Delhivery!.cancel(WAYBILL)
      expect(seen.map(request => request.url.split('?')[0])).toEqual(['https://track.delhivery.com/api/v1/packages/json/', 'https://track.delhivery.com/api/p/edit'])
      expect(at('on')).toBe(true)
    } finally {
      for (const [name, value] of [['DELHIVERY_BOOKING', saved.booking], ['DELHIVERY_API_KEY', saved.key]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value
    }
  })
})
