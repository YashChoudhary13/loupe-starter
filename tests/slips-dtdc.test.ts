import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { addressKey, consignment, dtdcClient, dtdcConfigured, near, parcelGuess, readBooking, readCancel, readLabel, type DtdcClient } from '@/lib/slips/dtdc'
import { bookTracking, reprintOne } from '@/lib/slips/print'
import { labelBlock, renderSlipDocument, trackingBlock } from '@/lib/slips/render'
import type { Mark, SlipOrder, SlipPrintRow, SlipRow, SlipStrip } from '@/lib/slips/types'

const config = { apiKey: 'k', customerCode: 'QO0000', serviceType: 'PRIORITY', senderPhone: '9000000000' }
const order = (n: number, changes: Partial<SlipOrder> = {}): SlipOrder => ({
  id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: '2026-12-02T05:00:00Z', note: null, tags: [], email: null, phone: '+91 90000 000' + String(n).slice(-2), financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 1365.4, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Delhi', provinceCode: 'DL', zip: '110 030', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'OPEN', holdReasons: [] }],
  lines: [{ title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 10, unfulfilledQuantity: 10, requiresShipping: true, imageUrl: null }], ...changes,
})
const strip = (changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...changes })
const row = (n: number, mark: Mark = 'PACK', changes: Partial<SlipStrip> = {}, o: Partial<SlipOrder> = {}): SlipRow => ({ order: order(n, o), mark, strip: strip(changes) })
const stored = (n: number, s: SlipStrip, mark: Mark = 'PACK'): SlipPrintRow => ({ id: `row${n}`, batch_id: 'b0', order_id: `gid://shopify/Order/${n}`, order_name: `Qimati${n}`, order_number: n, mark, strip: s, progress: 'marked', progress_error: null, printed_at: '2026-12-02T06:00:00Z' })
function fakeDtdc(options: { refuseBook?: number[]; refuseCancel?: string[] } = {}) {
  const calls = { booked: [] as string[], cancelled: [] as string[] }
  let next = 100
  const dtdc: DtdcClient = {
    book: async o => { if ((options.refuseBook ?? []).some(n => o.name === `Qimati${n}`)) throw new Error('DTDC did not book: pincode'); calls.booked.push(o.name); return `X1011849${next++}` },
    cancel: async number => { if ((options.refuseCancel ?? []).includes(number)) throw new Error(`DTDC did not cancel ${number}: picked up`); calls.cancelled.push(number) },
  }
  return { dtdc, calls }
}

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

describe('bookTracking: which slips get a number (D184)', () => {
  it('books DTDC parcels being packed and nothing else', async () => {
    const { dtdc, calls } = fakeDtdc()
    const rows = [row(1), row(2, 'PACK', { carrier: 'Delhivery' }), row(3, 'HOLD'), row(4, 'PACK', { carrier: undefined, flags: ['Need Address'] }), row(5, 'PACK', { carrier: 'Tirupati' }), row(6, 'PACK', { carrier: null })]
    const saved: string[] = []
    const outcome = await bookTracking(rows, { dtdc, saveOrderStrip: async id => { saved.push(id) } })
    expect(calls.booked).toEqual(['Qimati1']); expect(outcome).toEqual({ booked: 1, numbers: { Qimati1: 'X1011849100' }, cancelled: [], failed: [] })
    expect(rows[0].strip.tracking).toEqual({ number: 'X1011849100', addressKey: addressKey(rows[0].order) }); expect(rows.slice(1).every(r => r.strip.tracking === undefined)).toBe(true)
    expect(saved).toEqual(['gid://shopify/Order/1'])
  })
  it('does nothing when DTDC is not configured', async () => {
    const rows = [row(1)]
    expect(await bookTracking(rows, {})).toEqual({ booked: 0, numbers: {}, cancelled: [], failed: [] }); expect(rows[0].strip.tracking).toBeUndefined()
  })
  it('club: only the newest order printed together is booked, and an older order\'s live number is cancelled first', async () => {
    const { dtdc, calls } = fakeDtdc()
    const older = stored(7, strip({ tracking: { number: 'X1011849001', addressKey: 'a' } }))
    const rows = [row(8, 'CLUB', { with: [{ number: 7, status: 'In progress' }, { number: 9, status: 'Unfulfilled' }] }), row(9, 'CLUB', { with: [{ number: 7, status: 'In progress' }, { number: 8, status: 'Unfulfilled' }] })]
    const saved = new Map<string, SlipStrip>()
    const outcome = await bookTracking(rows, { dtdc, loadRows: async numbers => (numbers.includes(7) ? [older] : []), saveOrderStrip: async (id, s) => { saved.set(id, s) } })
    expect(calls).toEqual({ cancelled: ['X1011849001'], booked: ['Qimati9'] }); expect(outcome).toMatchObject({ booked: 1, cancelled: ['X1011849001'], failed: [] })
    expect(rows[0].strip.tracking).toBeUndefined(); expect(rows[1].strip.tracking?.number).toBe('X1011849100')
    expect(saved.get('gid://shopify/Order/7')?.tracking).toEqual({ number: '', addressKey: 'a', cancelled: ['X1011849001'] })
  })
  it('a cancel DTDC refuses is reported by order and old number, and the new order is booked all the same', async () => {
    const { dtdc, calls } = fakeDtdc({ refuseCancel: ['X1011849001'] })
    const older = stored(7, strip({ tracking: { number: 'X1011849001', addressKey: 'a' } }))
    const rows = [row(8, 'CLUB', { with: [{ number: 7, status: 'In progress' }] })]
    const outcome = await bookTracking(rows, { dtdc, loadRows: async () => [older], saveOrderStrip: async () => {} })
    expect(calls.booked).toEqual(['Qimati8']); expect(outcome.failed).toEqual([{ name: 'Qimati7 (old number X1011849001 not cancelled)', error: 'DTDC did not cancel X1011849001: picked up' }])
    expect(older.strip.tracking?.number).toBe('X1011849001')
  })
  it('a booking DTDC refuses leaves the slip without a number and says why; a failed save never stops the print', async () => {
    const { dtdc } = fakeDtdc({ refuseBook: [1] })
    const rows = [row(1), row(2)]
    const outcome = await bookTracking(rows, { dtdc, saveOrderStrip: async () => { throw new Error('db down') } })
    expect(rows[0].strip.tracking).toMatchObject({ number: '', error: 'DTDC did not book: pincode' }); expect(rows[1].strip.tracking?.number).toBe('X1011849100')
    expect(outcome).toMatchObject({ booked: 1, failed: [{ name: 'Qimati1', error: 'DTDC did not book: pincode' }] })
  })
})

describe('a parcel DTDC refuses to book goes to the next courier (owner, 2026-12-02)', () => {
  const refused = async (serves: boolean | null | 'throws') => {
    const { dtdc } = fakeDtdc({ refuseBook: [1] }); const rows = [row(1)]
    await bookTracking(rows, { dtdc, saveOrderStrip: async () => {}, delhiveryServes: async () => { if (serves === 'throws') throw new Error('down'); return serves } })
    return rows[0].strip
  }
  it('Delhivery when it serves the pincode, India Post when it does not, CHECK COURIER when it could not be asked', async () => {
    expect((await refused(true)).carrier).toBe('Delhivery'); expect((await refused(false)).carrier).toBe('Speed Post')
    expect((await refused(null)).carrier).toBeNull(); expect((await refused('throws')).carrier).toBeNull()
    expect((await refused(true)).tracking).toMatchObject({ number: '', error: 'DTDC did not book: pincode' })
  })
  it('a booking that failed because DTDC did not answer stays DTDC, to be tried again', async () => {
    const rows = [row(1)]
    await bookTracking(rows, { dtdc: { book: async () => { throw new Error('The operation was aborted due to timeout') }, cancel: async () => {} }, delhiveryServes: async () => true })
    expect(rows[0].strip).toMatchObject({ carrier: 'DTDC', tracking: { number: '', error: 'The operation was aborted due to timeout' } })
  })
})

describe('reprintOne: the number follows the address (D184)', () => {
  const carrierFor = async () => ({ carrier: 'DTDC' as const, dtdc: 'served' as const, delhivery: 'not asked' as const })
  const run = (row0: SlipPrintRow, current: SlipOrder, dtdc?: DtdcClient) => {
    const saved: SlipStrip[] = []
    return { saved, result: reprintOne(row0.order_number, { loadRow: async () => row0, saveStrip: async (_id, s) => { saved.push(s) }, readOrders: async () => [current], carrierFor, dtdc }) }
  }
  it('prints as stored when the address is the one the number was booked for', async () => {
    const { dtdc, calls } = fakeDtdc(); const o = order(5)
    const { result, saved } = run(stored(5, strip({ tracking: { number: 'X1011849001', addressKey: addressKey(o) } })), o, dtdc)
    expect((await result).refreshed).toBe(false); expect(calls).toEqual({ booked: [], cancelled: [] }); expect(saved).toEqual([])
  })
  it('address changed: cancels the old number, books a new one, keeps the old one on record', async () => {
    const { dtdc, calls } = fakeDtdc(); const was = order(5), now = order(5, { shippingAddress: { ...was.shippingAddress!, address1: '9 New Road', zip: '110045' } })
    const { result, saved } = run(stored(5, strip({ tracking: { number: 'X1011849001', addressKey: addressKey(was) } })), now, dtdc)
    const out = await result
    expect(calls).toEqual({ cancelled: ['X1011849001'], booked: ['Qimati5'] })
    expect(out.row.strip.tracking).toEqual({ number: 'X1011849100', addressKey: addressKey(now), cancelled: ['X1011849001'] }); expect(saved).toHaveLength(1)
  })
  it('address changed but DTDC refuses the cancel: the old number stays, no second booking, the reason is on the slip record', async () => {
    const { dtdc, calls } = fakeDtdc({ refuseCancel: ['X1011849001'] }); const was = order(5), now = order(5, { shippingAddress: { ...was.shippingAddress!, zip: '110045' } })
    const out = await run(stored(5, strip({ tracking: { number: 'X1011849001', addressKey: addressKey(was) } })), now, dtdc).result
    expect(calls.booked).toEqual([]); expect(out.row.strip.tracking).toMatchObject({ number: 'X1011849001', error: expect.stringContaining('old number was not cancelled') })
  })
  it('a slip whose booking failed is booked on reprint; a fulfilled order, a held slip and a slip from before D184 are left alone', async () => {
    const a = fakeDtdc(); const o = order(5)
    expect((await run(stored(5, strip({ tracking: { number: '', addressKey: addressKey(o), error: 'DTDC did not answer.' } })), o, a.dtdc).result).row.strip.tracking).toEqual({ number: 'X1011849100', addressKey: addressKey(o) })
    const b = fakeDtdc(); const moved = order(5, { fulfillmentStatus: 'FULFILLED', shippingAddress: { ...o.shippingAddress!, zip: '110045' } })
    expect((await run(stored(5, strip({ tracking: { number: 'X1011849001', addressKey: addressKey(o) } })), moved, b.dtdc).result).refreshed).toBe(false); expect(b.calls).toEqual({ booked: [], cancelled: [] })
    const c = fakeDtdc()
    expect((await run(stored(5, strip({ tracking: { number: '', addressKey: '', error: 'x' } }), 'HOLD'), o, c.dtdc).result).row.strip.tracking?.number).toBe(''); expect(c.calls.booked).toEqual([])
    const d = fakeDtdc()
    expect((await run(stored(5, strip()), o, d.dtdc).result).refreshed).toBe(false); expect(d.calls.booked).toEqual([])
  })
  it('address changed to a pincode DTDC does not carry: the number is cancelled and none is booked', async () => {
    const { dtdc, calls } = fakeDtdc(); const was = order(5), now = order(5, { shippingAddress: { ...was.shippingAddress!, zip: '796005' } })
    const saved: SlipStrip[] = []
    const out = await reprintOne(5, { loadRow: async () => stored(5, strip({ tracking: { number: 'X1011849001', addressKey: addressKey(was) } })), saveStrip: async (_id, s) => { saved.push(s) }, readOrders: async () => [now], dtdc,
      carrierFor: async () => ({ carrier: 'Delhivery', dtdc: 'not served', delhivery: 'served' }) })
    expect(calls).toEqual({ cancelled: ['X1011849001'], booked: [] }); expect(out.row.strip).toMatchObject({ carrier: 'Delhivery', tracking: { number: '', cancelled: ['X1011849001'] } })
  })
})

describe('the slip shows the number', () => {
  it('draws DTDC, a barcode and the number in the header, and nothing without a live number', () => {
    const block = trackingBlock(strip({ tracking: { number: 'X1011849275', addressKey: 'a' } }))
    expect(block).toContain('<small>DTDC</small>'); expect(block).toContain('<svg class=tbar'); expect(block).toContain('<b>X1011849275</b>')
    expect(trackingBlock(strip())).toBe(''); expect(trackingBlock(strip({ tracking: { number: '', addressKey: 'a', cancelled: ['X1'] } }))).toBe(''); expect(trackingBlock(strip({ tracking: { number: '<x>', addressKey: 'a' } }))).toBe('')
  })
  it('puts the block between the shop name and the order number, and warns by order when a booking failed', () => {
    const rows = [stored(1, strip({ tracking: { number: 'X1011849275', addressKey: 'a' } })), stored(2, strip({ tracking: { number: '', addressKey: 'a', error: 'DTDC did not book: pincode' } }))]
    const html = renderSlipDocument({ rows, orders: [order(1), order(2)], title: 't', printedBy: 'me', printedAt: '2026-12-02T06:00:00Z', backHref: '/dispatch/print' })
    const first = html.slice(html.indexOf('data-order="Qimati1"'), html.indexOf('data-order="Qimati2"'))
    expect(first.indexOf('QIMATI')).toBeLessThan(first.indexOf('X1011849275')); expect(first.indexOf('X1011849275')).toBeLessThan(first.indexOf('Order Qimati1'))
    expect(html).toContain('DTDC number problem'); expect(html).toContain('Qimati2 (DTDC did not book: pincode)'); expect(html.slice(html.indexOf('data-order="Qimati2"'))).not.toContain('class=track')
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
  it('asks DTDC for the label of the number with the account key', async () => {
    const asked: { url: string; key: string }[] = []
    const send = (async (url: string, init: RequestInit) => { asked.push({ url, key: (init.headers as Record<string, string>)['api-key']! }); return new Response(labelPdf(LABEL_TEXTS) as unknown as BodyInit) }) as unknown as typeof fetch
    expect(await dtdcClient(config, send).label!('X1011849386')).toEqual(LABEL)
    expect(asked).toEqual([{ url: 'https://dtdcapi.shipsy.io/api/customer/integration/consignment/shippinglabel/stream?reference_number=X1011849386&label_code=SHIP_LABEL_4X6&label_format=pdf', key: 'k' }])
    await expect(dtdcClient(config, (async () => new Response('no', { status: 500 })) as unknown as typeof fetch).label!('X1')).rejects.toThrow('500')
  })
  it('keeps the label with the booked number, and keeps the number when the label cannot be read', async () => {
    const { dtdc } = fakeDtdc()
    const good = [row(1)], bad = [row(2)]
    await bookTracking(good, { dtdc: { ...dtdc, label: async () => LABEL } }); await bookTracking(bad, { dtdc: { ...dtdc, label: async () => { throw new Error('down') } } })
    expect(good[0]!.strip.tracking).toMatchObject({ number: 'X1011849100', label: LABEL }); expect(bad[0]!.strip.tracking).toMatchObject({ number: 'X1011849101' }); expect(bad[0]!.strip.tracking!.label).toBeUndefined()
  })
  it('draws the label in place of the shop name, the order block and the addresses, and keeps the old header without a label', () => {
    const block = labelBlock(strip({ tracking: { number: 'X1011849386', addressKey: 'a', label: LABEL } }), order(9520))
    for (const text of ['<b>Q01</b>', '<b>C48</b>', '<b>PRIORITY</b>', 'Mode: <b>AR</b>', 'Weight: <b>1.2/1.584</b>', '<strong>110030</strong>', '<b>X1011849386</b>', '<i>X</i>', 'Don&#39;t collect money', 'Ref. No: Qimati9520', 'Ship value: 1365.40', 'PIN:302004', 'svg class=tbar', 'svg class=bar']) expect(block).toContain(text)
    expect(labelBlock(strip({ tracking: { number: 'X1011849386', addressKey: 'a' } }), order(1))).toBe(''); expect(labelBlock(strip({ tracking: { number: '', addressKey: 'a', label: LABEL } }), order(1))).toBe('')
    const html = renderSlipDocument({ rows: [stored(1, strip({ tracking: { number: 'X1011849386', addressKey: 'a', label: LABEL } })), stored(2, strip({ tracking: { number: 'X1011849387', addressKey: 'a' } }))], orders: [order(1), order(2)], title: 't', printedBy: 'me', printedAt: '2026-12-02T06:00:00Z', backHref: '/' })
    const first = html.slice(html.indexOf('data-order="Qimati1"'), html.indexOf('data-order="Qimati2"')), second = html.slice(html.indexOf('data-order="Qimati2"'))
    expect(first).toContain('class=dl-main'); expect(first).not.toContain('Ship to'); expect(first).not.toContain('class=shop'); expect(second).toContain('Ship to'); expect(second).toContain('class=track'); expect(second).not.toContain('class=dl-main')
  })
})
