import sharp from 'sharp'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// D244: the door Qimati Saathi has into Loupe. Invented numbers, codes and pictures; nothing leaves this file.
const state = vi.hoisted(() => ({ rows: [] as unknown[], live: [{ id: 'd1' }] as unknown[], photo: Buffer.alloc(0), asked: [] as unknown[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/find/server', () => ({ photoObject: async (kind: string, id: string) => { state.asked.push([kind, id]); return { bytes: state.photo, contentType: 'image/jpeg', extension: 'jpg' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => {
  const chain = { select: () => chain, eq: () => chain, limit: async () => ({ data: state.live, error: null }) }
  return { from: () => chain, rpc: async () => ({ data: state.rows, error: null }) }
} }))

import { POST } from '@/app/api/agent/saathi/route'
import { delhiveryParcel, dtdcParcel, parcelReader, placeName } from '@/lib/saathi/parcel'
import { photosOf, type RawRow } from '@/lib/saathi/raw-photo'

const SECRET = 'a'.repeat(64), AT = Date.UTC(2026, 11, 20, 6, 0, 0), HOUR = 3_600_000
/** Events newest first, one hour apart, as DTDC sends them. */
const dtdc = (number: string, types: string[], status = types[0]) => ({ reference_number: number, status, receiver_name: 'A PERSON', events: types.map((type, i) => ({ type, event_time: AT - i * HOUR, hub_name: 'NAGPUR HUB' })) })
const BEFORE = ['pickup_scheduled', 'pickup_awaited', 'softdata_upload'], MOVED = ['reachedathub', 'booked_at_hub', 'pickup_completed', ...BEFORE]
const N = 'X1000000001', W = '12345678901234'
const dlv = (status: string, type: string, scans: [string, string][], more = {}) => ({ ShipmentData: [{ Shipment: { AWB: W, Status: { Status: status, StatusType: type }, ...more,
  Scans: scans.map(([kind, code], i) => ({ ScanDetail: { ScanDateTime: `2026-12-${18 + i}T10:00:00.000`, ScanType: kind, StatusCode: code, ScannedLocation: 'Nagpur_Kalmeshwar_H (Maharashtra)' } })) } }] })

describe('one parcel, in fixed words (D244)', () => {
  it('DTDC: every stage of a parcel', () => {
    const of = (types: string[], status?: string) => dtdcParcel(dtdc(N, types, status), N)?.state
    expect(of(BEFORE)).toBe('booked')
    expect(of(MOVED)).toBe('moving')
    expect(of(['accept', ...MOVED], 'outfordelivery')).toBe('out_for_delivery')
    for (const word of ['attempted', 'return_to_branch', 'rtb_manifested', 'Unable to Deliver Today']) expect([word, of([word, 'accept', ...MOVED])]).toEqual([word, 'attempted'])
    expect(of(['delivered', 'accept', 'attempted', ...MOVED])).toBe('delivered')
    expect(of(['rto_delivered', ...MOVED])).toBe('returning')
    expect(of(['cancelled', ...BEFORE])).toBe('cancelled')
    expect(of([], '')).toBe('unknown')
  })
  it('gives the time of the delivery scan and the place, and nothing about the receiver', () => {
    const parcel = dtdcParcel(dtdc(N, ['delivered', ...MOVED]), N)
    expect(parcel).toEqual({ number: N, courier: 'DTDC', state: 'delivered', lastAt: '2026-12-20T06:00:00.000Z', deliveredAt: '2026-12-20T06:00:00.000Z', place: 'Nagpur Hub', expected: null })
    expect(dtdcParcel(dtdc('X1000000009', MOVED), N)).toBeNull() // another parcel's answer
    expect(placeName('Nagpur_Kalmeshwar_H (Maharashtra)')).toBe('Nagpur (Maharashtra)')
    expect(placeName('9876543210')).toBeNull()
  })
  it('Delhivery: states, the expected day while it moves, the delivery time in IST', () => {
    const promised = { ExpectedDeliveryDate: '2026-12-22T23:59:59' }
    expect(delhiveryParcel(dlv('Manifested', 'UD', [['UD', 'X-UCI']], promised), W)).toMatchObject({ state: 'booked', expected: null })
    expect(delhiveryParcel(dlv('In Transit', 'UD', [['UD', 'X-PPOM'], ['UD', 'X-PIOM']], promised), W)).toMatchObject({ state: 'moving', expected: '2026-12-22', place: 'Nagpur (Maharashtra)' })
    expect(delhiveryParcel(dlv('Dispatched', 'UD', [['UD', 'X-PPOM'], ['UD', 'X-DDD3FD']], promised), W)?.state).toBe('out_for_delivery')
    expect(delhiveryParcel(dlv('Pending', 'UD', [['UD', 'X-DDD3FD'], ['UD', 'ST-114']], promised), W)?.state).toBe('attempted')
    expect(delhiveryParcel(dlv('Delivered', 'DL', [['UD', 'X-DDD3FD'], ['DL', 'EOD-38']], promised), W)).toMatchObject({ state: 'delivered', deliveredAt: '2026-12-19T04:30:00.000Z', expected: null })
    expect(delhiveryParcel(dlv('In Transit', 'RT', [['UD', 'X-PPOM'], ['RT', 'X-PIOM']], promised), W)).toMatchObject({ state: 'returning', deliveredAt: null, expected: null })
  })
})

describe('the reader leaves DTDC to the print desk', () => {
  const reply = (body: unknown, left = '29', status = 200) => new Response(JSON.stringify(body), { status, headers: { 'X-RateLimit-Remaining': left, 'X-RateLimit-Reset': new Date(AT + 60_000).toUTCString() } })
  it('asks once for one number, keeps the answer 20 minutes, and never asks for a D number', async () => {
    let clock = AT, calls = 0
    const read = parcelReader({ dtdcKey: 'k', delhiveryKey: 'k', now: () => clock, send: (async () => { calls++; return reply(dtdc(N, MOVED)) }) as unknown as typeof fetch })
    const [a, b] = await Promise.all([read(N), read(' x1000000001 ')])
    expect([a.parcel?.state, b.parcel?.state, calls]).toEqual(['moving', 'moving', 1])
    clock += 19 * 60_000; await read(N); expect(calls).toBe(1)
    clock += 2 * 60_000; await read(N); expect(calls).toBe(2)
    expect(await read('D1000000001')).toEqual({ parcel: null, why: 'unsupported' })
    expect(await read('212345678901', 'Tirupati Courier')).toEqual({ parcel: null, why: 'unsupported' }) // digits too, not Delhivery's
    expect(calls).toBe(2)
  })
  it('stops when few calls are left or DTDC refuses, and starts again after the reset', async () => {
    for (const [left, status] of [['14', 200], ['0', 429]] as const) {
      let clock = AT, calls = 0
      const read = parcelReader({ dtdcKey: 'k', delhiveryKey: '', now: () => clock, send: (async (url: string) => { calls++; return reply(dtdc(new URL(url).searchParams.get('reference_number')!, MOVED), left, status) }) as unknown as typeof fetch })
      await read(N)
      expect(await read('X1000000002')).toEqual({ parcel: null, why: 'busy' })
      expect(calls).toBe(1)
      clock += 61_000; await read('X1000000002'); expect(calls).toBe(2)
      expect(await read(W, 'Delhivery')).toEqual({ parcel: null, why: 'unsupported' }) // no Delhivery key here
    }
  })
  it('never takes more than 15 of DTDC\'s calls in ten seconds, also when no limit header comes', async () => {
    let clock = AT, calls = 0
    const read = parcelReader({ dtdcKey: 'k', delhiveryKey: '', now: () => clock, send: (async (url: string) => { calls++; return Response.json(dtdc(new URL(url).searchParams.get('reference_number')!, MOVED)) }) as unknown as typeof fetch })
    const whys: (string | undefined)[] = []
    for (let i = 0; i < 30; i++) { const answer = await read(`X10000000${10 + i}`); whys.push(answer.parcel ? 'read' : answer.why) }
    expect([calls, whys.filter(why => why === 'busy').length]).toEqual([15, 15])
    clock += 10_001; expect((await read('X1000000099')).parcel?.state).toBe('moving')
  })
  it('waits also when DTDC writes the reset time as plain seconds', async () => {
    let calls = 0
    const read = parcelReader({ dtdcKey: 'k', delhiveryKey: '', now: () => AT, send: (async (url: string) => { calls++; return Response.json(dtdc(new URL(url).searchParams.get('reference_number')!, MOVED), { headers: { 'x-ratelimit-remaining': '3', 'x-ratelimit-reset': '7' } }) }) as unknown as typeof fetch })
    await read('X1000000001'); expect(await read('X1000000002')).toEqual({ parcel: null, why: 'busy' }); expect(calls).toBe(1)
  })
  it('a courier that is down is "not read", never a state, and is asked again next time', async () => {
    let calls = 0
    const read = parcelReader({ dtdcKey: 'k', delhiveryKey: 'k', send: (async () => { calls++; throw new Error('down') }) as unknown as typeof fetch })
    expect(await read(N)).toEqual({ parcel: null, why: 'not_read' })
    expect(await read(W, 'Delhivery')).toEqual({ parcel: null, why: 'not_read' })
    await read(N); expect(calls).toBe(3)
  })
})

describe('POST /api/agent/saathi', () => {
  const ask = (body: unknown, secret = SECRET) => POST(new Request('http://127.0.0.1/api/agent/saathi', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) }))
  const row = (code: string, photo_id: string, kind = 'phone', taken_at = '2026-12-01T00:00:00Z') => ({ code, kind, photo_id, taken_at }) as RawRow
  beforeEach(async () => {
    process.env.SAATHI_SECRET = SECRET; state.live = [{ id: 'd1' }]; state.asked = []
    state.photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#a88' } }).withExif({ IFD0: { Copyright: 'PRIVATE-MARK' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  })
  it('stays shut without its own secret, also when none is set', async () => {
    expect((await ask({ action: 'raw_photo', code: 'RS284' }, 'b'.repeat(64))).status).toBe(401)
    delete process.env.SAATHI_SECRET
    expect((await ask({ action: 'raw_photo', code: 'RS284' })).status).toBe(401)
  })
  it('sends the exact product only: RS28 never answers with RS284', async () => {
    state.rows = [row('RS284', 'other')]
    expect((await ask({ action: 'raw_photo', code: 'RS28' })).status).toBe(404)
    expect(photosOf([row('RS28', 'b', 'phone', '2026-12-02'), row('RS28', 'o', 'original'), row('RS28', 'a'), row('RS28', 'a'), row('RS284', 'x')], 'RS28').map(r => r.photo_id)).toEqual(['a', 'b'])
    for (const code of ['RS', 'rs284', 'RS284 Pink', "RS284'", '%', '']) expect([code, (await ask({ action: 'raw_photo', code })).status]).toEqual([code, 400])
    expect(state.asked).toEqual([])
  })
  it('sends an upright JPEG under 5 MB without the metadata, and says how many there are', async () => {
    state.rows = [row('RS284', 'a'), row('RS284', 'b', 'phone', '2026-12-02')]
    const response = await ask({ action: 'raw_photo', code: 'RS284', index: 1 }), bytes = Buffer.from(await response.arrayBuffer()), meta = await sharp(bytes).metadata()
    expect([response.status, response.headers.get('content-type'), response.headers.get('x-photos')]).toEqual([200, 'image/jpeg', '2'])
    expect(state.asked).toEqual([['phone', 'b']])
    expect([meta.format, meta.width, meta.height, meta.exif, bytes.includes('PRIVATE-MARK'), bytes.length < 5_000_000]).toEqual(['jpeg', 1365, 2048, undefined, false, true])
    expect((await ask({ action: 'raw_photo', code: 'RS284', index: 2 })).status).toBe(404)
  })
  it('sends nothing for a product that was never published, and knows no other action', async () => {
    state.rows = [row('RS284', 'a')]; state.live = []
    expect((await ask({ action: 'raw_photo', code: 'RS284' })).status).toBe(404)
    for (const action of ['cancel', 'book', undefined]) expect((await ask({ action, number: N })).status).toBe(400)
  })
})
