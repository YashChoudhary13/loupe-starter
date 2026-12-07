import { describe, expect, it } from 'vitest'
import { orderBarcode, renderSlipDocument, strip } from '@/lib/slips/render'
import { NEED_ADDRESS, type DocumentPage, type SlipDocumentRow, type SlipOrder, type SlipPrintRow } from '@/lib/slips/types'

const empty = { detail: '', flags: [], how: [], heldWith: [], with: [] }
const row = (n: number, mark: SlipPrintRow['mark'] = 'PACK', changes: Partial<SlipPrintRow & SlipDocumentRow> = {}): SlipPrintRow & SlipDocumentRow => ({ id: `r${n}`, batch_id: 'b1', order_id: `gid://shopify/Order/${n}`, order_name: `Qimati${n}`, order_number: n, mark, strip: empty, progress: 'marked', progress_error: null, printed_at: '2026-10-10T09:00:00Z', ...changes })
const order = (n: number): SlipOrder => ({
  id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: '2026-10-09T18:30:00Z', note: 'Pack  with <care>', tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 100, customer: null,
  shippingAddress: { name: 'A & B', phone: '98', address1: '1 St', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }, billingAddress: null, fulfillmentOrders: [],
  lines: [{ title: 'Ring', variantTitle: 'Red', sku: 'RS1', quantity: 3, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: 'https://cdn/x.jpg' }, { title: 'Tip', variantTitle: null, sku: 'TIP', quantity: 1, unfulfilledQuantity: 1, requiresShipping: false, imageUrl: null }],
})
const doc = (rows: SlipDocumentRow[], orders: SlipOrder[]) => renderSlipDocument({ rows, orders, title: 'T', printedBy: 'owner', printedAt: '2026-10-10T09:00:00Z', backHref: '/dispatch/print' })

describe('the mark strip (packing_list.py mark(), plus the courier cell in the middle, D162)', () => {
  it('keeps the Mac wording in the left cell, Need Address in the right cell', () => {
    expect(strip('PACK', { ...empty, flags: [NEED_ADDRESS] })).toBe(`<div class=l><b>PACK</b></div><div class=c></div><div class=r><em>${NEED_ADDRESS}</em></div>`)
    expect(strip('CLUB', { ...empty, heldWith: [85], with: [{ number: 85, status: 'HOLD' }] })).toBe('<div class=l><b>CLUB</b><i>→</i><div class=w><b>85</b><small>HOLD</small></div></div><div class=c></div><div class=r></div>')
    expect(strip('PACK', empty)).toBe('<div class=l><b>PACK</b></div><div class=c></div><div class=r></div>')
    expect(strip('CLUB + HOLD', { ...empty, flags: ['addresses differ, check before clubbing'] })).toBe('<div class=l><b>CLUB + HOLD</b></div><div class=c></div><div class=r></div>')
  })
  it('names every parcel that is not DTDC X in the middle, and never says CHECK COURIER (R1.7, R1.8, R1.9, R2.4)', () => {
    expect(strip('PACK', { ...empty, carrier: 'DTDC' })).toContain('<div class=c></div>')
    expect(strip('HOLD', { ...empty, carrier: 'Delhivery' })).toContain('<div class=c>DELHIVERY</div>')
    expect(strip('CLUB', { ...empty, carrier: 'Speed Post' })).toContain('<div class=c>INDIA POST</div>')
    expect(strip('PACK', { ...empty, carrier: 'Tirupati' })).toContain('<div class=c>TIRUPATI</div>')
    expect(strip('PACK', { ...empty, carrier: 'International' })).toContain('<div class=c>INTERNATIONAL</div>')
    expect(strip('PACK', { ...empty, carrier: 'DTDC', dTracking: true })).toContain('<div class=c>D tracking - DTDC</div>')
    expect(strip('PACK', { ...empty, carrier: 'DTDC', roll: true })).toContain('<div class=c>ROLL STICKER</div>')
    expect(strip('PACK', { ...empty, carrier: null })).toContain('<div class=c></div>') // a slip printed before D192 that said CHECK COURIER
    expect(strip('PACK', empty)).toContain('<div class=c></div>')
  })
})
describe('the slip document', () => {
  it('renders one slip per printed row in order, only shipping lines, the note, and escapes everything', () => {
    const html = doc([row(2, 'HOLD'), row(1), row(3, 'BASELINE')], [order(1), order(2)])
    expect(html.match(/class="slip /g)).toHaveLength(2)
    expect(html.indexOf('Order Qimati1')).toBeLessThan(html.indexOf('Order Qimati2'))
    expect(html).toContain('class="slip HOLD"'); expect(html).not.toContain('Qimati3')
    expect(html).toContain('<div>Ring</div><div>Red</div><div>RS1</div></td><td class=q>2 of 3</td>'); expect(html).not.toContain('TIP')
    expect(html).toContain('<div>A &amp; B</div>'); expect(html).toContain('Pack with &lt;care&gt;'); expect(html).toContain('October 10, 2026')
    expect(html).toContain('2 slips · Qimati1 to Qimati2'); expect(html).not.toContain('<script>')
  })
  it('prints the order name as a barcode on every slip, and none for a name the barcode cannot carry (D180)', () => {
    const html = doc([row(1), row(2)], [order(1), order(2)])
    expect(html.match(/<svg class=bar /g)).toHaveLength(2)
    expect(html.indexOf('<svg class=bar')).toBeLessThan(html.indexOf('Order Qimati1'))
    expect(orderBarcode('Qimati8796')).toContain('style="width:44.2mm"'); expect(orderBarcode('Qimati 8796')).toBe(''); expect(orderBarcode('')).toBe('')
  })
  it('keeps Chrome\'s print headers and footers off the paper: zero page margin, the margins on the slip', () => {
    const html = doc([row(1)], [order(1)])
    expect(html).toContain('@page{size:A4;margin:0}'); expect(html).toContain('@media print{.toolbar{display:none}.slip{padding:10mm 30mm 14mm;box-sizing:border-box}}')
  })
  it('ends at the items and the note: no thank-you line or shop address to spill onto a second page', () => {
    const html = doc([row(1)], [order(1)])
    expect(html).not.toContain('<footer'); expect(html).not.toContain('Thank you'); expect(html).not.toContain('info@qimati.in')
  })
  it('carries no script: the Print slips page opens the dialog from a hidden frame (D152)', () => {
    expect(doc([row(1)], [order(1)])).not.toContain('<script')
    expect(doc([row(1)], [order(1)])).toContain('onclick="window.print()"')
  })
  it('prints the courier inside the strip, so on a HOLD slip it is white on the black band; CHECK COURIER is nowhere', () => {
    const html = doc([row(1, 'HOLD', { strip: { ...empty, carrier: 'Delhivery' } }), row(2, 'PACK', { strip: { ...empty, carrier: null } })], [order(1), order(2)])
    expect(html).toContain('<section class="slip HOLD" data-order="Qimati1"><div class=mark><div class=l><b>HOLD</b></div><div class=c>DELHIVERY</div><div class=r></div></div>')
    expect(html).toContain('.HOLD .mark,.CLUBHOLD .mark{background:#000;color:#fff}'); expect(html).toContain('grid-template-columns:1fr auto 1fr')
    expect(html).not.toMatch(/CHECK COURIER/i)
  })
  it('names orders Shopify could not return and orders not marked In progress', () => {
    const html = doc([row(1, 'PACK', { progress: 'failed', progress_error: 'no' }), row(2)], [order(1)])
    expect(html).toContain('Not marked In progress in Shopify (mark by hand or use Retry on the Print slips page): Qimati1')
    expect(html).toContain('Could not be read from Shopify: Qimati2'); expect(html).toContain('Order Qimati2')
  })
})

describe('pages after the first slip (D192)', () => {
  const many = (n: number): SlipOrder => ({ ...order(n), lines: Array.from({ length: 11 }, (_, i) => ({ title: `Piece ${i + 1}`, variantTitle: null, sku: `P${i + 1}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })) })
  const page = (kind: DocumentPage['kind'], detail: DocumentPage['detail'] = {}, firstPrinted: string | null = '2026-12-05T06:00:00Z'): DocumentPage => ({ kind, detail, firstPrinted, number: null })
  it('puts the top line in a black box above the strip, and none on a first slip', () => {
    const released = doc([row(1, 'PACK', { page: page('released') })], [order(1)])
    expect(released).toContain('<section class="slip PACK" data-order="Qimati1"><div class=topline>Hold -&gt; In progress</div><div class=mark>')
    expect(doc([row(1, 'PACK', { page: page('slip') })], [order(1)])).not.toContain('class=topline')
  })
  it('prints at most 8 item lines on a later page, then how many more are on the slip printed before', () => {
    const html = doc([row(1, 'PACK', { page: page('address') })], [many(1)])
    expect(html.match(/<div>Piece \d+<\/div>/g)).toHaveLength(8); expect(html).toContain('3 more lines on the slip printed December 5, 2026')
    expect(doc([row(1, 'PACK', { page: page('slip') })], [many(1)]).match(/<div>Piece \d+<\/div>/g)).toHaveLength(11)
    expect(doc([row(1, 'PACK', { page: page('released', {}, null) })], [many(1)]).match(/<div>Piece \d+<\/div>/g)).toHaveLength(11) // no full slip printed before
  })
  it('an "Order edited" page prints only the added items and the removed ones as "Removed, do not pack"', () => {
    const html = doc([row(1, 'PACK', { page: page('added', { added: [{ title: 'Anklet', sku: 'AK9', quantity: 3 }], removed: [{ title: 'Ring', sku: 'RS1', quantity: 1 }] }) })], [order(1)])
    expect(html).toContain('<div>Anklet</div><div>AK9</div></td><td class=q>3</td>'); expect(html).toContain('<tr class=gone><td class=pic><i></i></td><td><div>Ring</div><div>RS1</div><b>Removed, do not pack</b>')
    expect(html).not.toContain('2 of 3')
  })
  it('a rider names its parcel in type and prints no barcode of another order; a Delhivery number without its label keeps the header', () => {
    const rider = doc([row(2, 'CLUB', { strip: { ...empty, carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } } })], [order(2)])
    expect(rider).toContain('<small>Travels with</small><b>Qimati1</b><span>DTDC X1000000001</span>'); expect(rider).not.toContain('class=tbar')
    const delhivery = doc([row(3, 'PACK', { strip: { ...empty, carrier: 'Delhivery', tracking: { number: '53190000000001', addressKey: 'k', courier: 'Delhivery', label: { courier: 'Delhivery', fields: {} } } } })], [order(3)])
    expect(delhivery).toContain('<small>DELHIVERY</small>'); expect(delhivery).toContain('<b>53190000000001</b>'); expect(delhivery).toContain('Ship to')
  })
})
