import { describe, expect, it, vi } from 'vitest'
import { couriers } from '@/lib/couriers'
import { delhiveryProof, delhiveryTrails } from '@/lib/couriers/proof'

// Owner, 22 Dec 2026: a number already in transit is never cancelled (Qimati10567 on DTDC, Qimati9171 on Delhivery). The guard
// sits in the courier's own cancel, so no caller can skip it. Invented numbers.
vi.mock('server-only', () => ({}))
const X = 'X9000000001', W = '53190000000017', T = Date.parse('2026-12-19T12:09:00Z')
const env = { dtdc: { apiKey: 'k', customerCode: 'QO', serviceType: 'S', senderPhone: '9000000000' }, delhiveryApiKey: 'k', delhiveryOne: null } as unknown as Parameters<typeof couriers>[0]
const dtdc = (status: string, ...types: string[]) => ({ reference_number: X, status, events: types.map((type, i) => ({ type, event_time: T + i })) })
const dlv = (type: string, status: string, ...codes: string[]) => ({ ShipmentData: [{ Shipment: { AWB: W, Status: { StatusType: type, Status: status }, Scans: codes.map(code => ({ ScanDetail: { ScanDateTime: '2026-12-19T12:09:00', ScanType: code.split(':')[0], StatusCode: code.split(':')[1] } })) } }] })
/** Whether the cancel call left for the courier. */
async function sends(courier: 'DTDC' | 'Delhivery', trail: unknown): Promise<boolean> {
  let sent = false
  const send = (async (url: string) => {
    if (/reference_number=|packages\/json/.test(url)) return trail === null ? new Response('down', { status: 503 }) : Response.json(trail)
    sent = true
    return Response.json({ status: 'OK', success: true, successConsignments: [{ reference_number: X }], waybill: W, remark: 'Shipment has been cancelled.' })
  }) as unknown as typeof fetch
  const one = couriers(env, send)[courier]
  expect(one).toBeDefined()
  const outcome = await one!.cancel(courier === 'DTDC' ? X : W).then(() => 'ok', (cause: Error) => cause.message)
  if (!sent) expect(outcome).toContain('was not cancelled')
  return sent
}
describe('a cancel reaches the courier only on a clear pre-pickup trail', () => {
  it.each([
    ['DTDC', 'collected (10567)', dtdc('booked_at_hub', 'softdata_upload', 'pickup_completed', 'booked_at_hub'), false],
    ['DTDC', 'out for delivery', dtdc('outfordelivery', 'softdata_upload', 'pickup_completed', 'accept'), false],
    ['DTDC', 'an event Loupe does not know', dtdc('softdata_upload', 'softdata_upload', 'something_new'), false],
    ['DTDC', 'no events', dtdc('softdata_upload'), false],
    ['DTDC', 'not read', null, false],
    ['DTDC', 'only booked', dtdc('pickup_scheduled', 'softdata_upload', 'pickup_awaited', 'pickup_scheduled'), true],
    ['DTDC', 'already cancelled before any pickup', dtdc('cancelled', 'softdata_upload', 'cancelled'), true],
    ['Delhivery', 'in transit (9171)', dlv('UD', 'In Transit', 'UD:X-UCI', 'UD:X-PPOM', 'UD:X-PIOM'), false],
    ['Delhivery', 'not read', null, false],
    ['Delhivery', 'only booked', dlv('UD', 'Manifested', 'UD:X-UCI'), true],
    ['Delhivery', 'only booked, its pincode corrected by Delhivery (10699)', dlv('UD', 'Manifested', 'UD:X-UCI', 'UD:DTUP-219', 'UD:FMEOD-152'), true],
    ['Delhivery', 'collected after that correction', dlv('UD', 'In Transit', 'UD:X-UCI', 'UD:DTUP-219', 'UD:X-PPOM'), false],
  ] as const)('%s, %s: %#', async (courier, _what, trail, goes) => { expect(await sends(courier, trail)).toBe(goes) })
})
it('10699: a pincode corrected at booking does not stop the order going out on its pickup scan', () => {
  expect(delhiveryProof(delhiveryTrails(dlv('UD', 'In Transit', 'UD:X-UCI', 'UD:DTUP-219', 'UD:X-PPOM')).get(W)!, 0)).toMatchObject({ proven: true, by: 'UD:X-PPOM' })
})
