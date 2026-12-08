import { describe, expect, it } from 'vitest'
import { dtdcCourier, trackedState } from '@/lib/couriers/dtdc'

// D200: DTDC's /track answer as read live on 8 Dec 2026 (invented numbers): no `data` key, `status` and `events` at the
// top level, events newest first with `event_time` in epoch milliseconds.
const config = { apiKey: 'k', customerCode: 'QO0000', serviceType: 'PRIORITY', senderPhone: '9000000000' }
const AT = Date.UTC(2026, 11, 7, 12, 31, 5)
const ev = (type: string, i: number) => ({ type, event_time: AT - i * 60_000, hub_name: 'JAIPUR', notes: '', images: [] })
const PICKED = { status: 'pickup_completed', events: ['pickup_completed', 'pickup_scheduled', 'pickup_awaited', 'softdata_upload'].map(ev) }
const WAITING = { status: 'pickup_scheduled', events: ['pickup_scheduled', 'not_picked_up', 'pickup_arrival', 'pickup_accepted', 'assigned_to_hub', 'pickup_scheduled', 'pickup_awaited', 'softdata_upload'].map(ev) }
const courierAnswering = (answer: (number: string) => { status?: number; body: string }) =>
  dtdcCourier(config, (async (url: string) => { const a = answer(new URL(url).searchParams.get('reference_number')!); return new Response(a.body, { status: a.status ?? 200 }) }) as unknown as typeof fetch)

describe('DTDC track read (D200, live answers of 8 Dec 2026)', () => {
  it('only pickup_completed or later is picked up; every word before a pickup is booked', () => {
    for (const word of ['pickup_completed', 'in_transit', 'reached_at_hub', 'inscan_at_hub', 'out_for_delivery', 'rtb_manifested']) expect([word, trackedState(word)]).toEqual([word, 'picked_up'])
    for (const word of ['assigned_to_hub', 'pickup_accepted', 'pickup_arrival', 'not_picked_up', 'pickup_scheduled', 'pickup_awaited', 'softdata_upload', 'out_for_pickup', 'booked']) expect([word, trackedState(word)]).toEqual([word, 'booked'])
    expect(['delivered', 'rto_delivered', 'returned', 'cancelled', '', 'weird'].map(trackedState)).toEqual(['delivered', 'returned', 'returned', 'cancelled', 'unknown', 'unknown'])
  })
  it('reads the top-level status and the newest event time of the real answer shape', async () => {
    const found = await courierAnswering(n => ({ body: JSON.stringify(n === 'X1000000001' ? PICKED : WAITING) })).track(['X1000000001', 'X1000000002'])
    expect(found.get('X1000000001')).toEqual({ state: 'picked_up', raw: 'pickup_completed', at: '2026-12-07T12:31:05.000Z' })
    expect(found.get('X1000000002')).toEqual({ state: 'booked', raw: 'pickup_scheduled', at: '2026-12-07T12:31:05.000Z' })
  })
  it('a read that failed stays unknown: not 2xx, not JSON, no status, or the old data-only shape', async () => {
    const answers: Record<string, { status?: number; body: string }> = {
      X1: { status: 429, body: JSON.stringify({ message: 'Too many requests' }) },
      X2: { status: 500, body: JSON.stringify(PICKED) },
      X3: { body: '<html>busy</html>' },
      X4: { body: JSON.stringify({ events: [] }) },
      X5: { body: JSON.stringify({ data: { status: 'pickup_completed' } }) },
    }
    const found = await courierAnswering(n => answers[n]!).track(Object.keys(answers))
    expect(Object.keys(answers).map(n => found.get(n)!.state)).toEqual(['unknown', 'unknown', 'unknown', 'unknown', 'unknown'])
    expect(found.get('X1')).toEqual({ state: 'unknown', raw: 'HTTP 429', at: null })
  })
})
