import { describe, expect, it, vi } from 'vitest'
import { contents, PARCEL, shipment } from '@/lib/couriers/delhivery'
import { CourierError, type ParcelSpec } from '@/lib/couriers/types'
import { addressKey, consignment } from '@/lib/slips/dtdc'
import { delhiveryLabelBlock } from '@/lib/slips/label-delhivery'
import { printSlips, reprintOne, type PrintOutcome } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { ReprintDeps } from '@/lib/slips/reprint'
import type { SlipLine, SlipPrintRow, SlipStrip, SlipTracking } from '@/lib/slips/types'
import { gid, order, printWorld, T0 } from './helpers/print-world'

// D216 rules 1 to 3 (package P2, Delhivery at print): size, contents, the label. Invented orders only; nothing reaches Delhivery.
const WAYBILL = '53190000000001'
const line = (title: string, quantity = 1, changes: Partial<SlipLine> = {}): SlipLine => ({ title, variantTitle: null, sku: 'SKU1', quantity, unfulfilledQuantity: quantity, requiresShipping: true, imageUrl: null, ...changes })
const bag = (kind: string, quantity = 1) => line(`Jaipur Bags 001 (${kind})`, quantity)
const ring = () => line('Rings 221', 2)
const holding = (n: number, ...lines: SlipLine[]) => order(n, { lines })
const parcel = (changes: Partial<ParcelSpec> = {}): ParcelSpec => ({ reference: 'Qimati1-L', orders: [order(1)], pieces: 2, ...changes })
const SORTED = { courier: 'Delhivery' as const, fields: { sort_code: 'AAA/BBB', pt: 'Pre-paid', weight: '500' } }
const unread = () => new CourierError('unknown', `Delhivery label for ${WAYBILL} without its sort code`, 'NO_JSON')
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const doc = (outcome: PrintOutcome) => renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: 't', printedBy: 'staff', printedAt: outcome.printedAt, backHref: '/' })

describe('rule 1: every Delhivery booking is 0.5 kg in a 24x17x6 cm box; DTDC keeps its guess', () => {
  it('sends 500 g and 24x17x6 whatever the piece count', () => {
    for (const pieces of [1, 12, 40, 200]) expect(shipment(parcel({ pieces }))).toMatchObject({ weight: '500', shipment_length: 24, shipment_width: 17, shipment_height: 6, quantity: String(pieces) })
    expect(PARCEL).toEqual({ grams: 500, cm: [24, 17, 6] })
  })
  it('DTDC still guesses weight and box from the pieces (parcelGuess)', () => {
    const config = { apiKey: 'k', customerCode: 'C1', serviceType: 'PRIORITY', senderPhone: '9000000000' }
    expect(consignment(order(1), config, 'PRIORITY', 10)).toMatchObject({ weight: '0.35', length: '20', width: '15', height: '5' })
    expect(consignment(order(1), config, 'PRIORITY', 60)).toMatchObject({ weight: '1.6', length: '30', width: '22', height: '12' })
  })
})

describe('rule 2: the description and HSN follow the bags in the parcel, on the booking and on the label', () => {
  it('jewellery only: Artificial jewellery, 7117', () => {
    expect(contents([order(1)])).toEqual({ desc: 'Artificial jewellery', hsn: '7117' })
    expect(shipment(parcel())).toMatchObject({ products_desc: 'Artificial jewellery', hsn_code: '7117' })
  })
  it('bags only, each of the six bag sub-categories (a coin pouch too): Bags, 4202', () => {
    for (const kind of ['Tote Bag', 'Sling Bag', 'Hair Tool Bag', 'Set of 3 Pouches', 'Cosmetic Pouch', 'Coin Pouch']) expect(contents([holding(1, bag(kind))])).toEqual({ desc: 'Bags', hsn: '4202' })
    expect(shipment(parcel({ orders: [holding(1, bag('Tote Bag', 2), bag('Coin Pouch'))] }))).toMatchObject({ products_desc: 'Bags', hsn_code: '4202' })
  })
  it('bags and jewellery: Bags and artificial jewellery, 4202; several orders keep their names', () => {
    expect(shipment(parcel({ orders: [holding(1, bag('Cosmetic Pouch'), ring())] }))).toMatchObject({ products_desc: 'Bags and artificial jewellery', hsn_code: '4202' })
    expect(shipment(parcel({ orders: [holding(1, ring()), holding(2, bag('Sling Bag'))] }))).toMatchObject({ products_desc: 'Bags and artificial jewellery (Qimati1, Qimati2)', hsn_code: '4202' })
  })
  it('a re-send of a fulfilled order (nothing left to send) is described by the order\'s pieces', () => {
    const sent = (title: string) => line(title, 1, { unfulfilledQuantity: 0 })
    expect(contents([holding(1, sent('Jaipur Bags 001 (Tote Bag)'))])).toEqual({ desc: 'Bags', hsn: '4202' })
    expect(contents([holding(1, sent('Jaipur Bags 001 (Tote Bag)'), sent('Rings 221'), line('Gift wrap', 1, { unfulfilledQuantity: 0, requiresShipping: false }))])).toEqual({ desc: 'Bags and artificial jewellery', hsn: '4202' })
  })
  it('only pieces still to send count, and a jewellery title ending in brackets is no bag', () => {
    expect(contents([holding(1, ring(), line('Jaipur Bags 002 (Tote Bag)', 1, { unfulfilledQuantity: 0 }), line('Jaipur Bags 003 (Sling Bag)', 1, { requiresShipping: false }))])).toEqual({ desc: 'Artificial jewellery', hsn: '7117' })
    expect(contents([holding(1, line('Anklets 087 (Single Piece)'), line('Rings 222 (Adjustable)'))])).toEqual({ desc: 'Artificial jewellery', hsn: '7117' })
  })
  it('the slip\'s Delhivery label prints the same words', () => {
    expect(delhiveryLabelBlock(SORTED, WAYBILL, holding(1, bag('Tote Bag')))).toContain('<span>Bags</span>')
    expect(delhiveryLabelBlock(SORTED, WAYBILL, holding(1, bag('Tote Bag'), ring()))).toContain('<span>Bags and artificial jewellery</span>')
    expect(delhiveryLabelBlock(SORTED, WAYBILL, order(1))).toContain('<span>Artificial jewellery</span>')
  })
})

describe('rule 3: a Delhivery slip prints with its label (the sort code), or the owner hears which order to reprint', () => {
  const delhiveryWorld = (labels: (typeof SORTED | CourierError)[]) => printWorld({ open: [order(10321)], carriers: { '400001': 'Delhivery' }, delhivery: { label: labels } })
  it('reads the label again, 2 s apart, until it holds the sort code; the slip carries it and nobody is alerted', async () => {
    const w = delhiveryWorld([unread(), unread(), SORTED])
    const outcome = await print(w)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati10321: WAYBILL }, red: [] })
    expect([w.delhivery!.calls.label, w.state.slept]).toEqual([[WAYBILL, WAYBILL, WAYBILL], [2000, 2000]])
    expect(w.row(10321).strip.tracking?.label).toEqual(SORTED)
    expect(doc(outcome)).toContain('<small>SORT</small><b>AAA/BBB</b>')
    expect(w.state.alerts).toEqual([])
  })
  it('three failed reads: the number is kept and never cancelled, the slip prints its plain header, one alert names the order', async () => {
    const w = delhiveryWorld([unread(), unread(), unread(), SORTED])
    const outcome = await print(w)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati10321: WAYBILL }, red: [] })
    expect([w.delhivery!.calls.label.length, w.state.slept]).toEqual([3, [2000, 2000]])
    expect(w.row(10321).strip.tracking).toMatchObject({ number: WAYBILL, courier: 'Delhivery' }); expect(w.row(10321).strip.tracking?.label ?? null).toBeNull()
    expect([w.state.cancels, w.delhivery!.calls.cancel]).toEqual([[], []])
    const html = doc(outcome)
    expect(html).not.toContain('<small>SORT</small>'); expect(html).toContain('<div class=track><small>DELHIVERY</small>') // today's fallback: number barcode, Ship to
    expect(w.state.alerts).toEqual([{ kind: 'courier_down', key: `label:${WAYBILL}`, headline: 'Delhivery label for 10321 could not be read. Use Reprint one order.', orders: [10321] }])
  })
  it('DTDC is as before: one label read, no pause, no alert', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { label: [new CourierError('account', 'label down', 'HTTP_500')] } })
    await print(w)
    expect([w.dtdc!.calls.label.length, w.state.slept, w.state.alerts]).toEqual([1, [], []])
    expect(w.row(1).strip.tracking?.number).toBe('X9000000001'); expect(w.row(1).strip.tracking?.label ?? null).toBeNull()
  })
})

describe('rule 3: Reprint one order reads a missing Delhivery label again', () => {
  const key = addressKey(order(1))
  const stored = (tracking: SlipTracking | undefined, more: Partial<SlipStrip> = {}): SlipPrintRow => ({ id: 'r1', batch_id: 'b1', order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'Delhivery', tracking, ...more }, progress: 'marked', progress_error: null, printed_at: T0.toISOString() })
  const deps = (row: SlipPrintRow, label: ReprintDeps['label']): ReprintDeps => ({ loadRow: async () => row, readOrders: async () => [order(1)], requestCancel: vi.fn(async () => 'requested' as const), queuePage: vi.fn(async () => 'queued' as const), label })
  it('a slip printed without its label (stored as null) reprints with it', async () => {
    const read = vi.fn(async () => SORTED)
    const { row, order: o } = await reprintOne(1, 'staff', deps(stored({ number: WAYBILL, addressKey: key, courier: 'Delhivery', label: null } as unknown as SlipTracking), read))
    expect(read).toHaveBeenCalledWith(WAYBILL); expect(row.strip.tracking?.label).toEqual(SORTED)
    expect(renderSlipDocument({ rows: [row], orders: [o], title: 't', printedBy: 'staff', printedAt: row.printed_at, backHref: '/' })).toContain('<small>SORT</small><b>AAA/BBB</b>')
  })
  it('still unreadable it prints as stored; a slip with its label, a DTDC slip and a rider are never read again', async () => {
    const down = await reprintOne(1, 'staff', deps(stored({ number: WAYBILL, addressKey: key, courier: 'Delhivery' }), async () => { throw new CourierError('account', 'Delhivery answered 500.', 'HTTP_500') }))
    expect(down.row.strip.tracking).toEqual({ number: WAYBILL, addressKey: key, courier: 'Delhivery' })
    const read = vi.fn(async () => SORTED)
    for (const row of [stored({ number: WAYBILL, addressKey: key, courier: 'Delhivery', label: SORTED }), stored({ number: 'X9000000001', addressKey: key, courier: 'DTDC' }, { carrier: 'DTDC' }), stored(undefined, { ridesOn: { order: 2, number: WAYBILL, courier: 'Delhivery' } })]) await reprintOne(1, 'staff', deps(row, read))
    expect(read).not.toHaveBeenCalled()
  })
})

