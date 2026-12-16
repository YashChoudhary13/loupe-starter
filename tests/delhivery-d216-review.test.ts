import { describe, expect, it } from 'vitest'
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
