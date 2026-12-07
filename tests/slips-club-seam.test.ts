import { describe, expect, it, vi } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { decideParcel } from '@/lib/slips/club'
import { addressKey } from '@/lib/slips/dtdc'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder, SlipPrintRow } from '@/lib/slips/types'
import { gid, order, printWorld, sameAs, seedRow } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/** The seam between B's booking and C's club decision, from flow-c's twin run of B with C (7 Dec): what B applies of the
 * decision and what the paper says about it. */
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const unpaid = (o: SlipOrder): SlipOrder => ({ ...o, financialStatus: 'PARTIALLY_PAID' })
const detail = (o: SlipOrder): Partial<DispatchOrderDetail> => ({ phone: o.phone, shippingAddress: { name: o.shippingAddress!.name, phone: o.shippingAddress!.phone, address1: o.shippingAddress!.address1, address2: o.shippingAddress!.address2, city: o.shippingAddress!.city, provinceCode: o.shippingAddress!.provinceCode, zip: o.shippingAddress!.zip, country: o.shippingAddress!.country } })

describe('an order not fully paid never travels (flow-c\'s twin case 9; owner: never one with a balance due)', () => {
  it('an older order that turned unpaid after its slip printed: the new order books alone, the unpaid one gets no ridesOn and no pieces, and the scan of the new number does not show it', async () => {
    const older = unpaid(order(1))
    const w = printWorld({ open: [older, sameAs(1, 2)], decide: decideParcel })
    // 1's slip printed earlier with a number; it turned PARTIALLY_PAID and the watcher cancelled its number (reason hold)
    seedRow(w, older, { carrier: 'DTDC', tracking: { number: '', addressKey: addressKey(older), courier: 'DTDC', ref: 'Qimati1', cancelled: ['X1000000001'] } }, '2026-12-06T05:00:00Z')
    const book = vi.spyOn(w.store, 'book')
    await print(w)
    expect(w.dtdc!.calls.book).toEqual([expect.objectContaining({ reference: 'Qimati2', pieces: 2 })]) // 2's own two pieces
    expect(book).toHaveBeenCalledWith(expect.objectContaining({ orderId: gid(2), riders: [] }))
    expect(w.row(1).strip.ridesOn).toBeUndefined()
    const scan = await scanParcel('X9000000001', 'desk', scanWorld([shopOrder(1, 'UNFULFILLED', detail(older)), shopOrder(2, 'IN_PROGRESS', detail(sameAs(1, 2)))], [1, 2].map(n => w.row(n) as SlipPrintRow)).deps)
    expect(scan.lines.map(line => line.orderName)).toEqual(['Qimati2'])
  })
  it('an unpaid rider is never moved to its carrier\'s new number', async () => {
    const w = printWorld({ open: [order(1), unpaid(sameAs(1, 2)), sameAs(1, 3)], decide: decideParcel })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'], courier: 'DTDC', ref: 'Qimati1' } })
    for (const n of [2, 3]) seedRow(w, n === 2 ? unpaid(sameAs(1, 2)) : sameAs(1, 3), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
    await print(w)
    expect(w.row(3).strip.ridesOn?.number).toBe('X9000000001'); expect(w.row(2).strip.ridesOn?.number).toBe('X1000000001') // left on the cancelled number: the scan stops it
  })
})
