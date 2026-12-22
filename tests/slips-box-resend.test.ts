import { describe, expect, it } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { assignedNumber } from '@/lib/flow/numbers'
import { addressKey } from '@/lib/slips/dtdc'
import { printSlips, reprintOne } from '@/lib/slips/print'
import { slip } from '@/lib/slips/render'
import type { SlipOrder } from '@/lib/slips/types'
import { order, printWorld, sameAs, seedRow } from './helpers/print-world'

/** The print queue's box and re-send pages (R5.5, R5.6), which the owner's parcel actions (D199) queue. Invented orders only. */
const X1 = 'X9100000001', B2 = 'X9000000001'
const live = (o: SlipOrder, number = X1) => ({ carrier: 'DTDC' as const, tracking: { number, addressKey: addressKey(o), courier: 'DTDC' as const, ref: o.name } })
const packing = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${o.name}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const gone = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `fo${o.name}`, status: 'CLOSED', holdReasons: [] }], lines: o.lines.map(line => ({ ...line, unfulfilledQuantity: 0 })) })
const totes = (o: SlipOrder): SlipOrder => ({ ...o, lines: [{ title: 'Jaipur Bags 001 (Tote Bag)', variantTitle: null, sku: 'JBG001', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }] })
const queue = (w: ReturnType<typeof printWorld>, o: SlipOrder, kind: 'box' | 'resend' | 'courier', detail = {}) => w.store.queuePage({ orderId: o.id, orderNumber: Number(o.name.replace(/\D/g, '')), kind, detail, by: 'owner' })

describe('a parcel of two boxes whose number is replaced loses both', () => {
  it('a courier page cancels the parcel\'s own number and its box', async () => {
    const o = packing(order(9801)), w = printWorld({ open: [o], delhivery: {} }); seedRow(w, o, live(o))
    await queue(w, o, 'box'); await printSlips('pc', null, w.deps)
    expect(w.row(9801).strip.tracking).toMatchObject({ number: X1, boxes: [{ number: B2 }] })
    await queue(w, o, 'courier', { courier: 'Delhivery' }); await printSlips('pc', null, w.deps)
    expect(w.state.cancels.map(c => [c.number, c.courier, c.reason])).toEqual([[X1, 'DTDC', 'courier'], [B2, 'DTDC', 'courier']])
    expect(w.row(9801).strip.tracking).toMatchObject({ courier: 'Delhivery', boxes: [], cancelled: [B2, X1] })
  })
  it('a one-order reprint whose address changed cancels both before it queues the address page', async () => {
    const o = packing(order(9801)), asked: string[] = []
    const stored = { id: 'r', batch_id: 'b', order_id: o.id, order_name: o.name, order_number: 9801, mark: 'PACK' as const, progress: 'marked' as const, progress_error: null, printed_at: '2026-12-07T05:00:00Z',
      strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC' as const, tracking: { number: X1, addressKey: 'another address', boxes: [{ number: B2 }] } } }
    await expect(reprintOne(9801, 'owner', { readOrders: async () => [o], loadRow: async () => stored, requestCancel: async input => { asked.push(input.number); return 'requested' }, queuePage: async () => { asked.push('page'); return 'queued' }, label: async () => { throw new Error('no label asked for') } })).rejects.toThrow(/address changed/)
    expect(asked).toEqual([X1, B2, 'page'])
  })
  it('a box booked after one was cancelled takes a reference never used before', async () => {
    const o = packing(order(9801)), w = printWorld({ open: [o] }); seedRow(w, o, live(o))
    await queue(w, o, 'box'); await printSlips('pc', null, w.deps)
    await w.store.requestCancel({ orderId: o.id, orderNumber: 9801, courier: 'DTDC', number: B2, reason: 'address', by: 'x' })
    await queue(w, o, 'box'); await printSlips('pc', null, w.deps)
    expect(w.dtdc!.calls.book.map(parcel => parcel.reference)).toEqual(['Qimati9801-B2', 'Qimati9801-B3'])
  })
})

describe('a further box and a re-send are the order\'s own parcel (R1.11 counts the customer\'s other orders only for a parcel)', () => {
  it('the customer\'s new bag order turns neither the box nor the re-send into D tracking, and cancels nothing of theirs', async () => {
    const o = packing(order(9801)), bags = totes(sameAs(9801, 9805))
    const w = printWorld({ open: [o, { ...bags, financialStatus: 'PENDING' }] }); seedRow(w, o, live(o)) // unpaid: it does not print now, and still counted
    w.state.open = [o, bags]; seedRow(w, bags, { carrier: 'DTDC', dTracking: true })
    await queue(w, o, 'box'); await printSlips('pc', null, w.deps)
    expect(w.state.cancels).toEqual([]); expect(w.row(9801).strip.tracking).toMatchObject({ number: X1, boxes: [{ number: B2 }] })
    const sent = gone(order(9701)), other = packing(sameAs(9701, 9710)), more = totes(sameAs(9701, 9711))
    const v = printWorld({ open: [other, more], other: [sent] }); seedRow(v, sent, live(sent)); seedRow(v, other, live(other, 'X9100000010')); seedRow(v, more, { carrier: 'DTDC', dTracking: true })
    await queue(v, sent, 'resend', { courier: 'DTDC' }); await printSlips('pc', null, v.deps)
    expect(v.state.cancels).toEqual([]); expect(v.pagesOf(9710).map(page => page.kind)).toEqual(['slip'])
    expect(v.row(9701).strip.tracking).toMatchObject({ number: X1, resent: [{ number: B2 }] })
  })
})

describe('a re-send keeps its own courier and the address it was booked for', () => {
  it('refused by DTDC it goes by Delhivery: recorded, read and printed as Delhivery\'s', async () => {
    const sent = gone(order(9801)), w = printWorld({ open: [], other: [sent], delhivery: {}, dtdc: { book: [new CourierError('order', 'TAT data not found', 'TAT')] } }); seedRow(w, sent, live(sent))
    await queue(w, sent, 'resend', { courier: 'DTDC' })
    const out = await printSlips('pc', null, w.deps), strip = w.row(9801).strip
    expect(strip.tracking).toMatchObject({ number: X1, courier: 'DTDC', resent: [{ number: '53190000000001', courier: 'Delhivery', addressKey: addressKey(sent) }] })
    expect(assignedNumber(strip)).toEqual({ courier: 'Delhivery', number: '53190000000001' })
    const paper = slip(out.rows[0]!, sent)
    expect(paper).toContain('Sent again'); expect(paper).toContain('53190000000001'); expect(paper).toContain('DELHIVERY'); expect(paper).not.toContain('<small>DTDC</small>')
  })
})
