import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { DELHIVERY_NOT_PROOF, DELHIVERY_PROOF, delhiveryProof, delhiveryTrails, delhiveryTrailsOf, DTDC_BLOCK, DTDC_NOT_PROOF, DTDC_PROOF, dtdcProof, dtdcTrail, dtdcTrails, pickedUp, type Trail } from '@/lib/couriers/proof'

// D217: the strict proof of pickup, replayed over the real trails of 8 to 16 Dec 2026 (the pickup analyst's data cut to
// event types and times: tests/fixtures/courier-trails-2026-12.json, no names, no places, no order numbers).
type DtdcCut = { status: string; created: number; events: [string, number][] } | null
type DelhiveryCut = { status: string; events: [string, string, string][] }
const fixture = JSON.parse(readFileSync(new URL('./fixtures/courier-trails-2026-12.json', import.meta.url), 'utf8')) as {
  dtdc: Record<string, DtdcCut>; dtdcGaps: Record<string, DtdcCut>; delhivery: Record<string, DelhiveryCut>; expect: Record<string, [string, string] | null>
}
/** The answers as the couriers send them, so the parsers are replayed too. */
const dtdcAnswer = (cut: NonNullable<DtdcCut>) => ({ status: cut.status, events: cut.events.map(([type, event_time]) => ({ type, event_time, hub_name: 'X' })) })
const delhiveryAnswer = (awb: string, cut: DelhiveryCut) => ({ ShipmentData: [{ Shipment: { AWB: awb, Status: { Status: 'x', StatusType: cut.status }, Scans: cut.events.map(([ScanType, StatusCode, ScanDateTime]) => ({ ScanDetail: { ScanType, StatusCode, ScanDateTime, Scan: 'x' } })) } }] })
const dtdcOf = (cut: NonNullable<DtdcCut>): Trail => dtdcTrail(dtdcAnswer(cut))!
const delhiveryOf = (awb: string, cut: DelhiveryCut): Trail => delhiveryTrails(delhiveryAnswer(awb, cut)).get(awb)!
const minute = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ')
const dtdcAll = Object.entries({ ...fixture.dtdc, ...fixture.dtdcGaps }).filter((entry): entry is [string, NonNullable<DtdcCut>] => entry[1] !== null)
/** Every moment a poll could have seen: the trail cut after each of its events, oldest first. */
const prefixes = (trail: Trail): Trail[] => {
  const sorted = [...trail.events].sort((a, b) => a.at - b.at)
  return sorted.map((_, i) => ({ status: sorted[i].type, events: sorted.slice(0, i + 1) }))
}

describe('replay of the real trails (8 to 16 Dec 2026)', () => {
  it('proves every number the analysis proved, at the same event and minute: 349 DTDC and 20 Delhivery', () => {
    let dtdc = 0, delhivery = 0
    for (const [number, want] of Object.entries(fixture.expect)) {
      const dcut = fixture.dtdc[number], lcut = fixture.delhivery[number]
      const proof = dcut ? dtdcProof(dtdcOf(dcut), dcut.created) : lcut ? delhiveryProof(delhiveryOf(number, lcut), Date.parse(`${lcut.events[0][2]}+05:30`)) : null
      if (!want) { expect(proof === null || !proof.proven, number).toBe(true); continue }
      expect(proof, number).toMatchObject({ proven: true })
      if (!proof?.proven) continue
      expect([number, proof.by.replace(/^UD:/, ''), minute(proof.at)]).toEqual([number, ...want])
      if (dcut) dtdc++; else delhivery++
    }
    expect([dtdc, delhivery]).toEqual([349, 20])
  })
  it('the 13 parcels that never showed pickup_completed are proven by booked_at_hub', () => {
    const hub = Object.entries(fixture.dtdc).filter(([, cut]) => cut && !cut.events.some(([type]) => type === 'pickup_completed') && cut.events.some(([type]) => DTDC_PROOF.has(type)))
    expect(hub).toHaveLength(13)
    for (const [number, cut] of hub) expect([number, dtdcProof(dtdcOf(cut!), cut!.created)]).toMatchObject([number, { proven: true, by: 'booked_at_hub' }])
  })
  it('no number is ever proven by a pre-pickup event, at any moment of any trail; a not_picked_up followed by nothing stays unproven', () => {
    let cuts = 0, npu = 0
    for (const [number, cut] of dtdcAll) {
      const created = cut.created
      for (const seen of prefixes(dtdcOf(cut))) {
        cuts++
        const proof = dtdcProof(seen, created), anyProof = seen.events.some(event => DTDC_PROOF.has(event.type))
        if (proof.proven) expect([number, DTDC_PROOF.has(proof.by)]).toEqual([number, true])
        if (!anyProof) expect([number, proof.proven]).toEqual([number, false])
        if (seen.events.at(-1)!.type === 'not_picked_up' && !anyProof) { npu++; expect(proof).toEqual({ proven: false, why: 'waiting' }) }
      }
    }
    expect(cuts).toBeGreaterThan(3000)
    expect(npu).toBeGreaterThan(20)
  })
  it('a proof never moves or reverses once seen, at any later moment (no proof event ever reversed)', () => {
    for (const [number, cut] of dtdcAll) {
      let first: { at: number; by: string } | null = null
      for (const seen of prefixes(dtdcOf(cut))) {
        const proof = dtdcProof(seen, cut.created)
        if (first) expect([number, proof]).toEqual([number, { proven: true, ...first }])
        else if (proof.proven) first = { at: proof.at, by: proof.by }
      }
    }
    for (const [awb, cut] of Object.entries(fixture.delhivery)) {
      let first: { at: number; by: string } | null = null
      for (const seen of prefixes(delhiveryOf(awb, cut))) {
        const proof = delhiveryProof({ ...seen, status: 'UD' }, 0)
        if (first) expect([awb, proof]).toEqual([awb, { proven: true, ...first }])
        else if (proof.proven) first = { at: proof.at, by: proof.by }
      }
      expect([awb, first?.by]).toEqual([awb, 'UD:X-PPOM'])
    }
  })
  it('cancelled X1011864850, and the 22 cancelled numbers of the series, are never proven', () => {
    const cancelled = dtdcAll.filter(([, cut]) => cut.events.some(([type]) => type === 'cancelled'))
    expect(cancelled.map(([number]) => number)).toContain('X1011864850')
    expect(cancelled).toHaveLength(23)
    for (const [number, cut] of cancelled) {
      expect([number, dtdcProof(dtdcOf(cut), cut.created)]).toEqual([number, { proven: false, why: 'blocked', by: 'cancelled' }])
      for (const seen of prefixes(dtdcOf(cut))) expect([number, dtdcProof(seen, cut.created).proven]).toEqual([number, false])
    }
  })
  it('the five bookings never picked up stay unproven, and the two numbers DTDC refuses have nothing to read', () => {
    for (const number of ['X1011864826', 'X1011864828', 'X1011864899', 'X1011864900', 'X1011864991']) {
      const cut = fixture.dtdcGaps[number]!
      expect([number, dtdcProof(dtdcOf(cut), cut.created)]).toEqual([number, { proven: false, why: 'waiting' }])
    }
    expect([fixture.dtdc.X1011870728, fixture.dtdc.X1011870729, fixture.expect.X1011870728, fixture.expect.X1011870729]).toEqual([null, null, null, null])
  })
  it('every event type of the real trails is classified: none is unknown (the table of D217)', () => {
    const dtdc = new Set(dtdcAll.flatMap(([, cut]) => [cut.status, ...cut.events.map(([type]) => type)]))
    const delhivery = new Set(Object.values(fixture.delhivery).flatMap(cut => cut.events.map(([type, code]) => `${type}:${code}`)))
    expect([...dtdc].filter(type => !DTDC_PROOF.has(type) && !DTDC_NOT_PROOF.has(type) && !DTDC_BLOCK.has(type) && type !== 'outfordelivery')).toEqual([])
    expect([...delhivery].filter(type => !DELHIVERY_PROOF.has(type) && !DELHIVERY_NOT_PROOF.has(type))).toEqual([])
    expect(dtdc.size).toBe(20) // 19 event types and the status-only outfordelivery
    expect(delhivery.size).toBe(28) // and DTUP-203, seen only in the live watch of 16 Dec
    for (const [number, cut] of dtdcAll) expect([number, dtdcProof(dtdcOf(cut), cut.created)]).not.toMatchObject([number, { why: 'unknown' }])
  })
})

describe('the rules on made-up trails', () => {
  const T0 = Date.UTC(2026, 11, 17, 11, 0, 0)
  const ev = (type: string, minutes: number) => ({ type, at: T0 + minutes * 60_000 })
  const dtdc = (status: string, ...events: ReturnType<typeof ev>[]): Trail => ({ status, events })
  it('the first proof event and its time; a pickup_accepted, pickup_arrival or assigned_to_hub never counts', () => {
    expect(dtdcProof(dtdc('pickup_arrival', ev('softdata_upload', 0), ev('assigned_to_hub', 300), ev('pickup_accepted', 300), ev('pickup_arrival', 310)), T0)).toEqual({ proven: false, why: 'waiting' })
    expect(dtdcProof(dtdc('booked_at_hub', ev('softdata_upload', 0), ev('booked_at_hub', 420), ev('pickup_completed', 400)), T0)).toEqual({ proven: true, at: T0 + 400 * 60_000, by: 'pickup_completed' })
    expect(dtdcProof(dtdc('softdata_upload'), T0)).toEqual({ proven: false, why: 'waiting' })
  })
  it('a softdata_update beside the pickup scan (X1011887355, 17 Dec) neither proves nor blocks', () => {
    expect(dtdcProof(dtdc('booked_at_hub', ev('softdata_upload', 0), ev('pickup_scheduled', 0), ev('softdata_update', 421), ev('pickup_completed', 422), ev('booked_at_hub', 530)), T0)).toEqual({ proven: true, at: T0 + 422 * 60_000, by: 'pickup_completed' })
    expect(dtdcProof(dtdc('pickup_scheduled', ev('softdata_upload', 0), ev('softdata_update', 421)), T0)).toMatchObject({ proven: false })
  })
  it('a type on neither list is unknown: never proof, flagged, with the proof beside it when there is one', () => {
    expect(dtdcProof(dtdc('pickup_completed', ev('softdata_upload', 0), ev('picked_by_partner', 300), ev('pickup_completed', 310)), T0)).toEqual({ proven: false, why: 'unknown', unknown: ['picked_by_partner'], at: T0 + 310 * 60_000, by: 'pickup_completed' })
    expect(dtdcProof(dtdc('softdata_upload', ev('softdata_upload', 0), ev('pickup_rescheduled', 300)), T0)).toEqual({ proven: false, why: 'unknown', unknown: ['pickup_rescheduled'] })
    // A status DTDC has never sent (a return, a loss) stops the proof even when every event is known.
    expect(dtdcProof(dtdc('rto_initiated', ev('pickup_completed', 300)), T0)).toMatchObject({ proven: false, why: 'unknown', unknown: ['rto_initiated'] })
    expect(dtdcProof(dtdc('', ev('pickup_completed', 300)), T0)).toMatchObject({ proven: false, why: 'unknown' })
  })
  it('a cancel anywhere, before or after a pickup, is never proof', () => {
    expect(dtdcProof(dtdc('cancelled', ev('pickup_completed', 300), ev('cancelled', 320)), T0)).toEqual({ proven: false, why: 'blocked', by: 'cancelled' })
    expect(dtdcProof(dtdc('booked_at_hub', ev('cancelled', 100), ev('booked_at_hub', 320)), T0)).toEqual({ proven: false, why: 'blocked', by: 'cancelled' })
  })
  it('a proof older than Loupe\'s booking of the number is never this parcel\'s', () => {
    expect(dtdcProof(dtdc('pickup_completed', ev('pickup_completed', 300)), T0 + 301 * 60_000)).toEqual({ proven: false, why: 'early', at: T0 + 300 * 60_000, by: 'pickup_completed' })
  })
  it('Delhivery: X-PPOM or a later scan proves; Manifested scans never; RT, PU or CN anywhere, or as the status, never', () => {
    const d = (status: string, ...events: [string, number][]): Trail => ({ status, events: events.map(([type, minutes]) => ev(type, minutes)) })
    expect(delhiveryProof(d('UD', ['UD:X-UCI', 0], ['UD:FMPUR-101', 10], ['UD:DTUP-203', 20], ['UD:FMEOD-152', 30]), T0)).toEqual({ proven: false, why: 'waiting' })
    expect(delhiveryProof(d('UD', ['UD:X-UCI', 0], ['UD:X-PIOM', 300], ['UD:X-PPOM', 200]), T0)).toEqual({ proven: true, at: T0 + 200 * 60_000, by: 'UD:X-PPOM' })
    expect(delhiveryProof(d('UD', ['UD:X-PPOM', 200], ['RT:X-PPOM', 300]), T0)).toEqual({ proven: false, why: 'blocked', by: 'RT:X-PPOM' })
    expect(delhiveryProof(d('UD', ['PU:X-PPOM', 200]), T0)).toMatchObject({ proven: false, why: 'blocked' })
    expect(delhiveryProof(d('CN', ['UD:X-PPOM', 200]), T0)).toEqual({ proven: false, why: 'blocked', by: 'CN' })
    expect(delhiveryProof(d('UD', ['UD:X-PPOM', 200], ['UD:DLYLH-999', 300]), T0)).toMatchObject({ proven: false, why: 'unknown', unknown: ['UD:DLYLH-999'], by: 'UD:X-PPOM' })
    expect(delhiveryProof(d('XX', ['UD:X-PPOM', 200]), T0)).toMatchObject({ proven: false, why: 'unknown', unknown: ['XX'] })
    // The status as the answer reads it now (`StatusType:Status`): its type decides, exactly as before.
    expect(delhiveryProof(d('UD:In Transit', ['UD:X-PPOM', 200]), T0)).toEqual({ proven: true, at: T0 + 200 * 60_000, by: 'UD:X-PPOM' })
    expect(delhiveryProof(d('RT:RTO', ['UD:X-PPOM', 200]), T0)).toEqual({ proven: false, why: 'blocked', by: 'RT:RTO' })
    expect(delhiveryProof(d('XX:Lost', ['UD:X-PPOM', 200]), T0)).toMatchObject({ proven: false, why: 'unknown', unknown: ['XX:Lost'] })
  })
})

describe('reading the answers', () => {
  it('DTDC: the live shape is read; anything else is not readable, never half read', () => {
    expect(dtdcTrail({ status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: 5, hub_name: 'JAIPUR' }] })).toEqual({ status: 'pickup_completed', events: [{ type: 'pickup_completed', at: 5 }] })
    for (const answer of [null, {}, { data: { status: 'x' } }, { status: 'x', events: [{ type: 'pickup_completed' }] }, { status: 'x', events: [{ event_time: 5 }] }, { status: 'x', events: [null] }]) expect(dtdcTrail(answer)).toBeNull()
  })
  it('Delhivery: scans by waybill, IST times; a shipment with an unreadable scan is left out', () => {
    const shipment = (awb: string, scans: Record<string, unknown>[]) => ({ Shipment: { AWB: awb, Status: { StatusType: 'UD' }, Scans: scans.map(ScanDetail => ({ ScanDetail })) } })
    const found = delhiveryTrails({ ShipmentData: [shipment('1', [{ ScanType: 'UD', StatusCode: 'X-PPOM', ScanDateTime: '2026-12-02T12:01:56.123' }]), shipment('2', [{ ScanType: 'UD', ScanDateTime: '2026-12-02T12:01:56' }])] })
    expect([...found.keys()]).toEqual(['1'])
    expect(found.get('1')).toEqual({ status: 'UD', events: [{ type: 'UD:X-PPOM', at: Date.parse('2026-12-02T06:31:56Z') }] })
    expect(delhiveryTrails({ rmk: 'No such waybill' }).size).toBe(0)
  })
  it('DTDC reads one number a call; a refused, broken or failed call leaves the number unread', async () => {
    const asked: string[] = []
    const send = (async (url: string, init: RequestInit) => {
      const number = new URL(url).searchParams.get('reference_number')!
      asked.push(`${number} ${(init.headers as Record<string, string>)['api-key']}`)
      if (number === 'X3') throw new TypeError('fetch failed')
      return new Response(JSON.stringify(number === 'X1' ? { reference_number: 'X1', status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: 9 }] } : { message: 'Too many requests' }), { status: number === 'X1' ? 200 : 429 })
    }) as unknown as typeof fetch
    const found = await dtdcTrails('key', send)(['X1', 'X2', 'X3'])
    expect([...found.keys()]).toEqual(['X1']); expect(asked).toEqual(['X1 key', 'X2 key', 'X3 key'])
  })
  it('DTDC: only an answer whose reference_number is the number asked is read (live, 16 Dec: it always is)', async () => {
    // The live answer's top-level keys (pickup analyst, two reads of 16 Dec); customer_reference_number is Loupe's reference.
    const live = (number: string) => ({ attempt_count: 0, cod_amount: 0, creation_date: 1, customer_reference_number: 'Qimati10321', events: [{ type: 'pickup_completed', event_time: 9, hub_name: 'x', customer_update: 'x' }], hub_code: 'x', is_cod: false, reference_number: number, service_type_id: 'PRIORITY', status: 'pickup_completed', weight: 0.3 })
    const send = (async (url: string) => {
      const number = new URL(url).searchParams.get('reference_number')!
      const nameless: Record<string, unknown> = live(number); delete nameless.reference_number
      return new Response(JSON.stringify(number === 'X1' ? live('X9') : number === 'X3' ? nameless : live(number)))
    }) as unknown as typeof fetch
    expect([...(await dtdcTrails('key', send)(['X1', 'X2', 'X3'])).keys()]).toEqual(['X2'])
    expect(dtdcTrail({ reference_number: ' x2', status: 'pickup_completed', events: [] }, 'X2')).toEqual({ status: 'pickup_completed', events: [] })
    for (const answer of [{ reference_number: 'X9', status: 's', events: [] }, { status: 's', events: [] }, { reference_number: 5, status: 's', events: [] }]) expect(dtdcTrail(answer, 'X2')).toBeNull()
  })
  it('Delhivery reads 50 waybills a call and keeps only the numbers it asked for', async () => {
    const calls: string[][] = []
    const send = (async (url: string) => {
      const asked = new URL(url).searchParams.get('waybill')!.split(',')
      calls.push(asked)
      return new Response(JSON.stringify({ ShipmentData: [...asked, 'other'].map(AWB => ({ Shipment: { AWB, Status: { StatusType: 'UD' }, Scans: [] } })) }))
    }) as unknown as typeof fetch
    const numbers = Array.from({ length: 51 }, (_, i) => String(53190000000000 + i))
    const found = await delhiveryTrailsOf('key', send)(numbers)
    expect(calls.map(call => call.length)).toEqual([50, 1]); expect(found.size).toBe(51); expect(found.has('other')).toBe(false)
  })
})

describe('pickedUp: the strict proof for the order watcher (P1: before a deferred cancel, before a released page rebooks)', () => {
  const T0 = Date.UTC(2026, 11, 17, 5, 0, 0)
  const ev = (type: string, minutes: number) => ({ type, at: T0 + minutes * 60_000 })
  const quick = { clock: () => 0, sleep: async () => undefined }
  it('DTDC: proven with the event and time, unproven, or unknown (not read, an event Loupe does not know, a cancel after a pickup, a proof older than the booking)', async () => {
    const trails: Record<string, Trail> = {
      X1: { status: 'pickup_completed', events: [ev('softdata_upload', 0), ev('pickup_completed', 400)] },
      X2: { status: 'not_picked_up', events: [ev('softdata_upload', 0), ev('pickup_arrival', 400), ev('not_picked_up', 401)] },
      X4: { status: 'softdata_upload', events: [ev('softdata_upload', 0), ev('pickup_rescheduled', 300)] },
      X5: { status: 'cancelled', events: [ev('softdata_upload', 0), ev('cancelled', 200)] },
      X6: { status: 'cancelled', events: [ev('pickup_completed', 400), ev('cancelled', 500)] },
      X7: { status: 'pickup_completed', events: [ev('pickup_completed', 400)] },
    }
    const read = vi.fn(async (numbers: readonly string[]) => new Map(numbers.filter(n => trails[n]).map(n => [n, trails[n]])))
    const found = await pickedUp('DTDC', ['X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7'], read, { ...quick, booked: new Map([['X7', T0 + 401 * 60_000]]) })
    expect(Object.fromEntries(found)).toEqual({
      X1: { state: 'proven', at: T0 + 400 * 60_000, by: 'pickup_completed' },
      X2: { state: 'unproven' },
      X3: { state: 'unknown', why: 'not read' },
      X4: { state: 'unknown', why: 'an event Loupe does not know: pickup_rescheduled' },
      X5: { state: 'unknown', why: 'cancelled at the courier' },
      X6: { state: 'unknown', why: 'cancelled after a pickup scan' },
      X7: { state: 'unknown', why: 'its pickup scan is older than the booking' },
    })
  })
  it('Delhivery: X-PPOM proves; a return leg beside it, or a cancel, is unknown', async () => {
    const trails: Record<string, Trail> = {
      '1': { status: 'UD', events: [ev('UD:X-UCI', 0), ev('UD:X-PPOM', 300)] },
      '2': { status: 'RT', events: [ev('UD:X-PPOM', 300), ev('RT:X-ILL1F', 900)] },
      '3': { status: 'CN', events: [ev('UD:X-UCI', 0)] },
    }
    const found = await pickedUp('Delhivery', ['1', '2', '3'], async numbers => new Map(numbers.map(n => [n, trails[n]])), quick)
    expect(Object.fromEntries(found)).toEqual({ 1: { state: 'proven', at: T0 + 300 * 60_000, by: 'UD:X-PPOM' }, 2: { state: 'unknown', why: 'a return or cancel after a pickup scan (RT)' }, 3: { state: 'unknown', why: 'cancelled at the courier' } })
  })
  it('a DTDC answer without reference_number, or naming another number, is not read: unknown, never unproven; only status and event types and times are kept', async () => {
    // The live shape (16 Dec): the answer also names the receiver; none of it may be kept, logged or told.
    const answer = (named: string | null) => ({ ...(named === null ? {} : { reference_number: named }), customer_reference_number: 'REF-MARKER-77', receiver_name: 'Zed Receiver', receiver_relation: 'Cousin', hub_code: 'HUBCODE-MARKER', status: 'pickup_awaited',
      events: [{ type: 'pickup_awaited', event_time: 5, hub_name: 'HUBNAME-MARKER', customer_update: 'UPDATE-MARKER', notes: 'NOTE-MARKER', failure_reason: null }] })
    const send = (async (url: string) => { const number = new URL(url).searchParams.get('reference_number')!; return new Response(JSON.stringify(answer(number === 'X1' ? null : number === 'X2' ? 'X9' : number))) }) as unknown as typeof fetch
    expect(Object.fromEntries(await pickedUp('DTDC', ['X1', 'X2', 'X3'], dtdcTrails('key', send), quick))).toEqual({ X1: { state: 'unknown', why: 'not read' }, X2: { state: 'unknown', why: 'not read' }, X3: { state: 'unproven' } })
    const kept = await dtdcTrails('key', send)(['X3'])
    expect(kept.get('X3')).toEqual({ status: 'pickup_awaited', events: [{ type: 'pickup_awaited', at: 5 }] })
    expect(JSON.stringify([...kept])).not.toMatch(/MARKER|Zed Receiver|Cousin/)
  })
  it('unproven only for a trail of pre-pickup events under a pre-pickup status; an empty, thin or moved trail is unknown (review 2)', async () => {
    const dtdc: Record<string, Trail> = {
      E1: { status: 'pickup_completed', events: [] }, E2: { status: 'delivered', events: [] }, E3: { status: 'softdata_upload', events: [] },
      E4: { status: 'outfordelivery', events: [ev('softdata_upload', 0)] }, E5: { status: 'pickup_completed', events: [ev('softdata_upload', 0)] }, E6: { status: 'delivered', events: [ev('softdata_upload', 0)] },
      E7: { status: 'rtb_manifested', events: [ev('softdata_upload', 0), ev('rtb_manifested', 5)] }, E8: { status: 'pickup_scheduled', events: [ev('softdata_upload', 0), ev('return_to_branch', 1)] },
      P1: { status: 'pickup_scheduled', events: [ev('softdata_upload', 0), ev('pickup_awaited', 1), ev('pickup_scheduled', 2)] },
      P2: { status: 'not_picked_up', events: [ev('softdata_upload', 0), ev('assigned_to_hub', 1), ev('pickup_accepted', 2), ev('pickup_arrival', 3), ev('not_picked_up', 4)] },
    }
    const found = Object.fromEntries(await pickedUp('DTDC', Object.keys(dtdc), async numbers => new Map(numbers.map(n => [n, dtdc[n]])), quick))
    expect(Object.entries(found).filter(([, picked]) => picked.state === 'unproven').map(([number]) => number)).toEqual(['P1', 'P2'])
    expect(Object.values(found).filter(picked => picked.state !== 'unproven').every(picked => picked.state === 'unknown')).toBe(true)
    expect(found).toMatchObject({ E1: { why: 'no events' }, E5: { why: 'status pickup_completed without a pickup scan' }, E8: { why: 'return_to_branch without a pickup scan' } })
    // Delhivery: only Manifested scans under the status "Manifested" (as its answer reads, `UD:Manifested`).
    const delhivery: Record<string, Trail> = {
      D1: { status: 'DL:Delivered', events: [] }, D2: { status: 'UD:In Transit', events: [ev('UD:X-UCI', 0)] }, D3: { status: 'UD', events: [ev('UD:X-UCI', 0)] },
      D4: { status: 'UD:Manifested', events: [ev('UD:X-UCI', 0), ev('UD:DTUP-203', 1)] },
    }
    expect(Object.fromEntries(await pickedUp('Delhivery', Object.keys(delhivery), async numbers => new Map(numbers.map(n => [n, delhivery[n]])), quick))).toEqual({
      D1: { state: 'unknown', why: 'no events' }, D2: { state: 'unknown', why: 'status UD:In Transit without a pickup scan' }, D3: { state: 'unknown', why: 'status UD without a pickup scan' }, D4: { state: 'unproven' },
    })
    // The status word comes from Delhivery's answer.
    const answer = { ShipmentData: [{ Shipment: { AWB: '7', Status: { Status: 'Manifested', StatusType: 'UD' }, Scans: [{ ScanDetail: { ScanType: 'UD', StatusCode: 'X-UCI', ScanDateTime: '2026-12-16T18:31:10' } }] } }] }
    expect(delhiveryTrails(answer).get('7')).toEqual({ status: 'UD:Manifested', events: [{ type: 'UD:X-UCI', at: Date.parse('2026-12-16T13:01:10Z') }] })
    expect(await pickedUp('Delhivery', ['7'], async () => delhiveryTrails(answer), quick)).toEqual(new Map([['7', { state: 'unproven' }]]))
  })
  it('reads DTDC two calls at a time, one number a call, and Delhivery 50 a call', async () => {
    let now = 0, most = 0
    const dtdc = vi.fn(async (numbers: readonly string[]) => { now++; most = Math.max(most, now); await new Promise(resolve => setTimeout(resolve, 2)); now--; return new Map(numbers.map(n => [n, { status: 'softdata_upload', events: [] }])) })
    await pickedUp('DTDC', ['X1', 'X2', 'X3', 'X4', 'X5'], dtdc, quick)
    expect(dtdc.mock.calls.map(([numbers]) => numbers.length)).toEqual([1, 1, 1, 1, 1]); expect(most).toBe(2)
    const delhivery = vi.fn(async (numbers: readonly string[]) => new Map(numbers.map(n => [n, { status: 'UD', events: [] }])))
    await pickedUp('Delhivery', Array.from({ length: 51 }, (_, i) => String(i)), delhivery, quick)
    expect(delhivery.mock.calls.map(([numbers]) => numbers.length)).toEqual([50, 1])
  })
})
