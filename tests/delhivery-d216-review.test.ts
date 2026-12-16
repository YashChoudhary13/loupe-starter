import { describe, expect, it, vi } from 'vitest'
import { delhiveryCourier, shipment } from '@/lib/couriers/delhivery'
import type { ParcelSpec } from '@/lib/couriers/types'
import { decideParcel } from '@/lib/slips/club'
import { delhiveryLabelBlock } from '@/lib/slips/label-delhivery'
import { printSlips } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { SlipLine, SlipPrintRow } from '@/lib/slips/types'
import { gid, order, printWorld, sameAs, T0 } from './helpers/print-world'

// D216, fixes from the review of package P2. Invented orders and answers only; nothing reaches Delhivery.
const WAYBILL = '53190000000001'
const tote: SlipLine = { title: 'Jaipur Bags 001 (Tote Bag)', variantTitle: null, sku: 'JBG001', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }
const BOOKED = { success: true, package_count: 1, packages: [{ status: 'Success', waybill: WAYBILL, refnum: 'Qimati1-L', sort_code: 'AAA/BBB', remarks: [''], serviceable: true }] }
const SLIP = { packages_found: 1, packages: [{ wbn: WAYBILL, sort_code: 'AAA/BBB', pt: 'Pre-paid', weight: 500, cd: '2026-12-17T11:02:03.456' }] }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
/** A pretend Delhivery: the booking and the packing slip answer as given; every URL asked is kept. */
function delhivery(slip: () => Response | Error, booked: unknown = BOOKED) {
  const asked: string[] = []
  const send = (async (url: string) => {
    asked.push(url)
    if (url.includes('/api/cmu/create.json')) return json(booked)
    const out = slip()
    if (out instanceof Error) throw out
    return out
  }) as unknown as typeof fetch
  return { asked, courier: delhiveryCourier({ apiKey: 'k', one: null }, send) }
}

describe('review 1: a club parcel is described by every order whose pieces travel in it', () => {
  it('rings carrying the same customer\'s tote order: booked as Bags and artificial jewellery, 4202, the declared value the carrying order\'s', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2, { lines: [tote] })], carriers: { '400001': 'Delhivery' }, delhivery: {}, decide: decideParcel })
    const outcome = await printSlips('staff', null, w.deps)
    expect(outcome.booked).toEqual({ Qimati1: WAYBILL })
    const spec = w.delhivery!.calls.book[0]!
    expect([spec.orders.map(o => o.name), spec.pieces, spec.packed?.map(o => o.name)]).toEqual([['Qimati1'], 3, ['Qimati1', 'Qimati2']])
    expect(shipment(spec)).toMatchObject({ products_desc: 'Bags and artificial jewellery', hsn_code: '4202', quantity: '3', total_amount: '1000', seller_inv: 'Qimati1' })
  })
  it('re-check: a courier change books its riders\' pieces as packed too (the owner\'s Change courier page)', async () => {
    const w = printWorld({ open: [order(7401), sameAs(7401, 7402, { lines: [tote] })], delhivery: {}, decide: decideParcel })
    await printSlips('staff', null, w.deps) // 7401 books DTDC X, 7402 rides on it
    expect([w.row(7401).strip.tracking?.number, w.row(7402).strip.ridesOn?.order]).toEqual(['X9000000001', 7401])
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'courier', detail: { courier: 'Delhivery' }, by: 'owner' })
    await printSlips('owner', null, w.deps)
    const spec = w.delhivery!.calls.book[0]!
    expect([spec.orders.map(o => o.name), spec.packed?.map(o => o.name)]).toEqual([['Qimati7401'], ['Qimati7401', 'Qimati7402']])
    expect(shipment(spec)).toMatchObject({ products_desc: 'Bags and artificial jewellery', hsn_code: '4202', total_amount: '1000' })
  })
  it('the label keeps the booked words, so the slip and a reprint of it say the same as the booking', async () => {
    const { courier } = delhivery(() => json(SLIP))
    const spec: ParcelSpec = { reference: 'Qimati1-L', orders: [order(1)], pieces: 3, packed: [order(1), sameAs(1, 2, { lines: [tote] })] }
    expect(await courier.book(spec)).toBe(WAYBILL)
    const label = await courier.label(WAYBILL)
    expect(label).toEqual({ courier: 'Delhivery', fields: { sort_code: 'AAA/BBB', pt: 'Pre-paid', weight: '500', cd: '2026-12-17T11:02:03.456', desc: 'Bags and artificial jewellery' } })
    expect(delhiveryLabelBlock(label as Extract<typeof label, { courier: 'Delhivery' }>, WAYBILL, order(1))).toContain('<span>Bags and artificial jewellery</span>') // order 1 alone is rings
    const row: SlipPrintRow = { id: 'r1', batch_id: 'b1', order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'CLUB', progress: 'marked', progress_error: null, printed_at: T0.toISOString(),
      strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'Delhivery', tracking: { number: WAYBILL, addressKey: 'k', courier: 'Delhivery', label } } }
    expect(renderSlipDocument({ rows: [row], orders: [order(1)], title: 't', printedBy: 'staff', printedAt: row.printed_at, backHref: '/' })).toContain('<span>Bags and artificial jewellery</span>')
  })
})

describe('review 3: the booking answer\'s sort code backs the label up', () => {
  const spec: ParcelSpec = { reference: 'Qimati1-L', orders: [order(1)], pieces: 2 }
  it('a packing slip that cannot be read (an error, a timeout, an answer without the sort code): one read, the booked sort code and words', async () => {
    for (const slip of [() => json({}, 500), () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), () => json({ packages_found: 0, packages: [] })]) {
      const { asked, courier } = delhivery(slip)
      await courier.book(spec)
      expect(await courier.label(WAYBILL)).toEqual({ courier: 'Delhivery', fields: { sort_code: 'AAA/BBB', desc: 'Artificial jewellery' } })
      expect(asked.filter(url => url.includes('/api/p/packing_slip'))).toHaveLength(1)
    }
  })
  it('neither source: the failure stands (a booking answer without the sort code, a waybill another request booked)', async () => {
    const bare = delhivery(() => json({}, 500), { ...BOOKED, packages: [{ ...BOOKED.packages[0], sort_code: '' }] })
    await bare.courier.book(spec)
    await expect(bare.courier.label(WAYBILL)).rejects.toMatchObject({ code: 'HTTP_500' })
    await expect(delhivery(() => json({}, 500)).courier.label(WAYBILL)).rejects.toMatchObject({ code: 'HTTP_500' })
  })
  it('in the print: no second read, no pause, no alert, and the slip carries SORT', async () => {
    const w = printWorld({ open: [order(10321)], carriers: { '400001': 'Delhivery' }, delhivery: {} })
    w.deps.couriers = { ...w.deps.couriers, Delhivery: delhivery(() => json({}, 503)).courier }
    const outcome = await printSlips('staff', null, w.deps)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati10321: WAYBILL }, red: [] })
    expect([w.state.slept, w.state.alerts]).toEqual([[], []])
    expect(w.row(10321).strip.tracking?.label).toEqual({ courier: 'Delhivery', fields: { sort_code: 'AAA/BBB', desc: 'Artificial jewellery' } })
    expect(renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: 't', printedBy: 'staff', printedAt: outcome.printedAt, backHref: '/' })).toContain('<small>SORT</small><b>AAA/BBB</b>')
  })
})

describe('review 8: one label read waits at most 10 s', () => {
  it('the packing slip is asked with a 10 s timeout; the booking keeps its 20 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    try {
      const { courier } = delhivery(() => json(SLIP))
      await courier.book({ reference: 'Qimati1-L', orders: [order(1)], pieces: 2 })
      await courier.label(WAYBILL)
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([20_000, 10_000])
    } finally { timeout.mockRestore() }
  })
})
