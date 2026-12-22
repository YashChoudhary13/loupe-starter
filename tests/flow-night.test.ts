import { describe, expect, it, vi } from 'vitest'
import type { Trail } from '@/lib/couriers/proof'
import { dueToday, missed, nightCheck, nightReport, type NightDeps, type NightFacts, type NightSlip } from '@/lib/flow/night'
import type { FlowOrder } from '@/lib/flow/react'
import type { SlipStrip } from '@/lib/slips/types'

/** D230, the midnight report. Invented orders and numbers. 18:25Z is 23:55 IST. */
const NIGHT = new Date('2026-12-22T18:25:00Z'), TODAY = '2026-12-22T06:00:00Z', PHOTOS = '2026-12-22T12:00:00Z', MONDAY = '2026-12-21T06:00:00Z'
const gid = (n: number) => `gid://shopify/Order/${n}`
const strip = (number: string | null, changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...(number ? { tracking: { number, addressKey: '' } } : {}), ...changes })
const slip = (n: number, number: string | null, changes: Partial<NightSlip> = {}): NightSlip => ({ order_id: gid(n), order_number: n, strip: strip(number), printed_at: TODAY, settled_at: null, held_at: null, ...changes })
const delhivery = (n: number, number: string, printed_at: string, changes: Partial<NightSlip> = {}) => slip(n, null, { printed_at, strip: strip(null, { carrier: 'Delhivery', tracking: { number, addressKey: '', courier: 'Delhivery' } }), ...changes })
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: MONDAY, note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null, shippingAddress: null,
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }], lines: [], cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const facts = (slips: NightSlip[], more: Partial<NightFacts> = {}): NightFacts => ({ now: NIGHT, slips, packed: new Map(slips.map(one => [one.order_id, one.printed_at])), photos: new Map(), photosFrom: PHOTOS, booked: new Map(), scanned: new Set(), ...more })
const waiting: Trail = { status: 'pickup_awaited', events: [{ type: 'softdata_upload', at: Date.parse(TODAY) }, { type: 'pickup_awaited', at: Date.parse(TODAY) }] }
const picked: Trail = { status: 'pickup_completed', events: [{ type: 'pickup_completed', at: Date.parse('2026-12-22T13:55:00Z') }] }
const numbers = (list: readonly { orders: { number: number }[] }[]) => list.map(parcel => parcel.orders.map(one => one.number))

describe('which parcels were to leave today', () => {
  it('takes what was packed before the photographs, photographed or fulfilled, and not what was packed after, held, or scanned already', () => {
    const slips = [slip(9801, 'X1'), slip(9802, 'X2'), slip(9803, 'X3'), slip(9804, 'X4', { held_at: TODAY }), slip(9805, 'X5'), slip(9806, 'X6', { settled_at: PHOTOS }), slip(9807, 'X7')]
    const packed = new Map([[gid(9801), TODAY], [gid(9802), '2026-12-22T12:30:00Z'], [gid(9804), TODAY], [gid(9805), TODAY]])
    expect(numbers(dueToday(facts(slips, { packed, photos: new Map([['X3', PHOTOS]]), scanned: new Set(['X5']) })))).toEqual([[9801], [9803], [9806]])
  })
  it('gives Delhivery until the working day after its booking', () => {
    const slips = [delhivery(9801, '53190000000001', TODAY), delhivery(9802, '53190000000002', MONDAY)]
    expect(numbers(dueToday(facts(slips, { photos: new Map([['53190000000001', PHOTOS]]) })))).toEqual([[9802]])
  })
  it('counts a club once, from the moment its last order was packed', () => {
    const rider = slip(9802, null, { strip: strip(null, { ridesOn: { order: 9801, number: 'X1', courier: 'DTDC' } }) })
    const packed = (last: string) => new Map([[gid(9801), TODAY], [gid(9802), last]])
    expect(numbers(dueToday(facts([slip(9801, 'X1'), rider], { packed: packed(TODAY) })))).toEqual([[9801, 9802]])
    expect(dueToday(facts([slip(9801, 'X1'), rider], { packed: packed('2026-12-22T12:30:00Z') }))).toEqual([])
  })
  it('takes a D or Tirupati parcel only while it is packed and open: no courier scan can be read for it', () => {
    const d = (n: number, changes: Partial<NightSlip> = {}) => slip(n, null, { strip: strip(null, { dTracking: true }), ...changes })
    expect(dueToday(facts([d(9801), d(9802, { settled_at: PHOTOS })])).map(parcel => [parcel.courier, parcel.read, parcel.orders[0].number])).toEqual([['D tracking', null, 9801]])
  })
})

describe('what is told', () => {
  const check = (slips: NightSlip[], orders: FlowOrder[], trails: Record<string, Trail>, more: Partial<NightFacts> = {}) => missed(dueToday(facts(slips, more)), new Map(Object.entries(trails)), new Map(orders.map(one => [one.id, one])))
  it('tells a box still in the office from one the courier took without a scan', () => {
    const slips = [slip(9801, 'X1'), slip(9802, 'X2'), slip(9803, 'X3'), slip(9804, 'X4')]
    const found = check(slips, [order(9801), order(9802), order(9803), order(9804, { cancelledAt: TODAY })], { X1: waiting, X2: waiting, X3: picked, X4: waiting }, { photos: new Map([['X2', PHOTOS], ['X3', PHOTOS]]) })
    expect(found.missed.map(item => [item.parcel.orders[0].number, item.why])).toEqual([[9801, 'office'], [9802, 'courier']])
    expect(found.unread).toEqual([])
  })
  it('never calls a parcel missed when its courier did not answer; it says so instead', () => {
    const found = check([slip(9801, 'X1')], [order(9801)], {})
    expect([found.missed, numbers(found.unread)]).toEqual([[], [[9801]]])
    expect(nightReport(NIGHT, found)).toEqual([{ headline: 'Pickup check, 22 Dec: 1 parcel could not be checked.', lines: ['The courier did not answer for: 9801 (DTDC)'] }])
  })
  it('says since when, oldest first, and splits a long list so no parcel is cut off', () => {
    const old = slip(9700, 'X0', { printed_at: MONDAY }), many = Array.from({ length: 60 }, (_, at) => slip(9801 + at, `X${at + 1}`))
    const slips = [...many, old], found = check(slips, slips.map(one => order(one.order_number)), Object.fromEntries(slips.map(one => [one.strip.tracking!.number, waiting])))
    const report = nightReport(NIGHT, found), text = report.flatMap(part => part.lines).join(' ')
    expect(report[0].headline).toBe('Not picked up today, 22 Dec: 61 parcels.')
    expect(report[0].lines[0]).toMatch(/^Packed but still in the office, look for: 9700 \(DTDC, since 21 Dec\), 9801 \(DTDC\)/)
    for (const one of slips) expect(text).toContain(String(one.order_number))
    for (const part of report) expect([part.headline, ...part.lines].join('; ').length).toBeLessThanOrEqual(400)
  })
  it('has nothing to say when all of it was picked up', () => {
    expect(nightReport(NIGHT, check([slip(9801, 'X1')], [order(9801)], { X1: picked }))).toEqual([])
  })
})

describe('the run', () => {
  const setup = (changes: Partial<NightDeps> = {}) => {
    const state = new Map<string, unknown>(), sent: string[][] = [], { now, ...rest } = facts([slip(9801, 'X1'), slip(9802, 'X2')])
    void now
    const deps: NightDeps = {
      facts: async () => rest, orders: vi.fn(async (ids: readonly string[]) => ids.map(id => order(Number(id.split('/').pop())))), trails: { DTDC: async asked => new Map(asked.map(number => [number, number === 'X1' ? waiting : picked])) },
      state: async key => state.get(key) ?? null, save: async (key, value) => { state.set(key, value) }, send: async (part, key, channels) => { sent.push([key, part.headline, ...channels]); return { owner: 'sent', team: 'sent' } },
      record: vi.fn(async () => {}), sleep: async () => {}, ...changes,
    }
    return { deps, sent, state }
  }
  it('tells the owner and the team once a day', async () => {
    const { deps, sent } = setup()
    expect(await nightCheck(NIGHT, deps)).toMatchObject({ day: '2026-12-22', checked: 2, office: [9801], courier: [], unread: [], messages: 1 })
    expect(sent).toEqual([['night_report:2026-12-22:1', 'Not picked up today, 22 Dec: 1 parcel.', 'owner', 'team']])
    expect(deps.orders).toHaveBeenCalledWith([gid(9801)]) // Shopify is asked only about the parcel without a scan
    expect(await nightCheck(NIGHT, deps)).toEqual({ day: '2026-12-22', sent: 'already' })
    expect(sent).toHaveLength(1)
  })
  it('sends again, with the same key, only to a channel that did not confirm', async () => {
    const tried: string[] = []
    const { deps } = setup({ send: async (_, key, channels) => { tried.push(`${key} ${channels.join('+')}`); return Object.fromEntries(channels.map(channel => [channel, channel === 'team' && tried.length === 1 ? 'waiting' : 'sent'])) } })
    expect(await nightCheck(NIGHT, deps)).toMatchObject({ channels: [{ owner: 'sent', team: 'sent' }] })
    expect(tried).toEqual(['night_report:2026-12-22:1 owner+team', 'night_report:2026-12-22:1 team'])
  })
  it('stays quiet on a Sunday', async () => {
    const { deps, sent } = setup()
    expect(await nightCheck(new Date('2026-12-20T18:25:00Z'), deps)).toMatchObject({ skipped: expect.any(String) })
    expect(sent).toEqual([])
  })
})
