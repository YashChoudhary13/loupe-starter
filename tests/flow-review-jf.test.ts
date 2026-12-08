import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { judge, pickupCheck, type MorningSlip } from '@/lib/flow/morning'
import type { FlowOrder } from '@/lib/flow/react'
import { fulfilTyped } from '@/lib/dispatch/typed'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { gid as sgid, slip as sslip } from './helpers/scan-world'

// Review probes (J and F). Invented numbers only.
const MORNING = new Date('2026-12-08T03:30:00Z')
const YESTERDAY = '2026-12-07T05:00:00Z'
const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null, shippingAddress: null,
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }], lines: [], cancelledAt: null, closed: false, fulfillments: [],
} as FlowOrder)
const strip = (number: string, more: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number, addressKey: '' }, ...more })
const row = (n: number, s: SlipStrip): MorningSlip => ({ order_id: gid(n), order_number: n, strip: s, printed_at: YESTERDAY, window_day: '2026-12-07', settled_at: null })

describe('J probe 1: a rider a slip took out of the box (B3 takenOut), hold lifted overnight, its page not yet printed', () => {
  it('raises "left without the fulfilment scan" although its pieces are in the office', () => {
    const host = row(9801, strip('X1000000001'))
    const rider = row(9802, strip('', { ridesOn: { order: 9801, number: 'X1000000001', courier: 'DTDC' }, takenOut: { order: 9801, number: 'X1000000001' } }))
    const found = judge({ now: MORNING, slips: [host, rider], orders: new Map([[gid(9801), { ...order(9801), fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f', status: 'SUCCESS', createdAt: '2026-12-07T12:00:00Z', tracking: [{ company: 'DTDC', number: 'X1000000001' }] }] } as FlowOrder], [gid(9802), order(9802)]]),
      states: new Map([['X1000000001', { state: 'picked_up' as const }]]), picked: new Set(), printed: new Map(), couriers: ['DTDC'] })
    // Expected by R6.7 and B3 (scan, By hand and push all treat takenOut as "pieces in the office"): no finding for 9802.
    expect(found.left).toEqual([])
  })
})

describe('J probe 2: the 12:00 pickup check one second early', () => {
  it('a call that lands at 11:59:59 IST skips the day for good (the cron fires once)', async () => {
    const out = await pickupCheck(new Date('2026-12-08T06:29:59Z'), { booking: true, booked: async () => [{ order: 1, number: '531900' }], state: async () => null, alert: async () => 'raised' })
    expect(out).not.toHaveProperty('skipped')
  })
})

describe('F probe 1: a traveller the screen showed whose own slip now states another parcel (HM parcelOf)', () => {
  it('is still accepted (sameBox reads the carrier\'s stale `with`), grouped and pushed with this number', async () => {
    const carrier = sslip(9701, null, [[9702, 'GO']]), moved = sslip(9702, null, [])
    const a = { ...carrier, strip: { ...carrier.strip, dTracking: true, parcelOf: 9701 } as SlipStrip } as SlipPrintRow
    const b = { ...moved, strip: { ...moved.strip, dTracking: true, parcelOf: 9705 } as SlipStrip } as SlipPrintRow // now stated in Qimati9705's box
    const push = vi.fn(async () => [])
    const deps = {
      slipsOf: async (ids: readonly string[]) => [a, b].filter(s => ids.includes(s.order_id)), slipsByNumbers: async (ns: readonly number[]) => [a, b].filter(s => ns.includes(s.order_number)),
      liveSlips: async () => [], cancelledSlips: async () => [], ordersWith: async () => [], parcelRowsOf: async () => [{ parcel_id: 'p', status: 'staged', tracking_number: 'D1234567890' }],
      loadParcel: async () => null, stage: vi.fn(async () => {}), group: vi.fn(async () => {}), discard: vi.fn(async () => {}), push,
    }
    await fulfilTyped({ orderId: sgid(9701), number: 'D1234567890', travelsWith: ['Qimati9702'] }, 'desk', deps as never)
    // Expected (lead: "the action refuses when the parcel changed"; paperTravellers: a stated order is a member of the parcel it states, and of no other)
    expect(deps.group).not.toHaveBeenCalled()
  })
})
