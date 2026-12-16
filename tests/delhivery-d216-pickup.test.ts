import { describe, expect, it } from 'vitest'
import { delhiveryCourier, readPickup, type PickupAnswer } from '@/lib/couriers/delhivery'
import { CourierError } from '@/lib/couriers/types'
import { bookedOn, ensurePickup, nextWorkingDay, pickupCheck, stillHere, type BookedOn, type PickupDeps, type PickupRequestDeps } from '@/lib/flow/morning'
import type { AlertInput } from '@/lib/flow/types'
import type { SlipStrip } from '@/lib/slips/types'

// D216 rule 4 (package P2): the next working day's Delhivery pickup. Every value is invented; the answers have the shapes
// saved in `Qimati SHIPPING/delhivery-bookings/delhivery-pickup-*.json` (new, pr_exist, the wallet refusal). Nothing reaches Delhivery.
type Seen = { url: string; method: string; headers: Record<string, string>; body: string }
function network(answer: () => Response | Error) {
  const seen: Seen[] = []
  const send = (async (url: string, init: RequestInit = {}) => {
    seen.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body ?? '') })
    const out = answer()
    if (out instanceof Error) throw out
    return out
  }) as unknown as typeof fetch
  return { seen, send }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const NEW = { pickup_id: 900000101, client_name: 'TESTCLIENT-do', pickup_location_name: 'Qimati', incoming_center_name: 'Test_Centre_C', pickup_time: '14:00:00', pickup_date: '2026-12-17', expected_package_count: 3 }
const exists = (id: number, day: string) => {
  const message = `A Pickup Request ${id} for this Pickup Location Already Exist for ${day} in slot 14:00 - 18:00`
  return { data: { message }, pr_exist: true, pickup_id: id, error: { code: 669, message }, success: false, status: true }
}
const WALLET = { prepaid: 'Client wallet balance is 135.98 which is less than 500.0' }
const failure = (run: () => unknown): CourierError => { try { run() } catch (error) { if (error instanceof CourierError) return error } throw new Error('expected a CourierError') }

describe('rule 4: Delhivery\'s pickup request and its three saved answer shapes', () => {
  it('a new pickup: its id and the day Delhivery answers (which it may move)', () => {
    expect(readPickup(NEW, 200, '2026-12-17')).toEqual({ id: 900000101, existed: false, day: '2026-12-17' })
    expect(readPickup({ ...NEW, pickup_date: '2026-12-18' }, 200, '2026-12-17')).toEqual({ id: 900000101, existed: false, day: '2026-12-18' })
  })
  it('pr_exist is the same pickup again: the asked day when its words name it, else the words it gives', () => {
    expect(readPickup(exists(900000102, '17 Dec'), 200, '2026-12-17')).toEqual({ id: 900000102, existed: true, day: '2026-12-17' })
    expect(readPickup(exists(900000102, '01 Jan'), 200, '2027-01-01')).toEqual({ id: 900000102, existed: true, day: '2027-01-01' })
    expect(readPickup(exists(900000102, '18 Dec'), 200, '2026-12-17')).toEqual({ id: 900000102, existed: true, day: '18 Dec' })
    expect(readPickup(exists(900000102, '17 Dec'), 400, '2026-12-17').existed).toBe(true) // read from the body, whatever the status
  })
  it('the wallet refusal and every other answer throw, the code saying why; a phone number never reaches the words', () => {
    expect([failure(() => readPickup(WALLET, 400, '2026-12-17')).code, failure(() => readPickup(WALLET, 400, '2026-12-17')).message]).toEqual(['WALLET', 'Delhivery refused the pickup: Client wallet balance is 135.98 which is less than 500.0'])
    expect(failure(() => readPickup({ error: 'Pickup location not found' }, 400, '2026-12-17')).code).toBe('HTTP_400')
    expect(failure(() => readPickup(null, 502, '2026-12-17')).message).toBe('Delhivery did not book the pickup: it answered 502')
    expect(failure(() => readPickup({ success: true }, 200, '2026-12-17')).code).toBe('REFUSED')
    expect(failure(() => readPickup({ error: 'Call 9876543210 first' }, 400, '2026-12-17')).message).toBe('Delhivery did not book the pickup: Call … first')
  })
  it('posts the fields delhivery_book.py sends, with the token, and reads the 400 body of a wallet refusal', async () => {
    const { seen, send } = network(() => json(NEW))
    expect(await delhiveryCourier({ apiKey: 'k', one: null }, send).pickup('2026-12-17', 3)).toEqual({ id: 900000101, existed: false, day: '2026-12-17' })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ url: 'https://track.delhivery.com/fm/request/new/', method: 'POST', headers: { Authorization: 'Token k', 'Content-Type': 'application/json' } })
    expect(JSON.parse(seen[0]!.body)).toEqual({ pickup_time: '14:00:00', pickup_date: '2026-12-17', pickup_location: 'Qimati', expected_package_count: 3 })
    await expect(delhiveryCourier({ apiKey: 'k', one: null }, network(() => json(WALLET, 400)).send).pickup('2026-12-17', 3)).rejects.toMatchObject({ code: 'WALLET' })
    await expect(delhiveryCourier({ apiKey: 'k', one: null }, network(() => new TypeError('fetch failed')).send).pickup('2026-12-17', 3)).rejects.toMatchObject({ kind: 'unknown', code: 'NO_ANSWER' })
    const never = network(() => json(NEW))
    for (const [day, count] of [['17-12-2026', 1], ['2026-12-17', 0], ['2026-12-17', 1.5]] as const) await expect(delhiveryCourier({ apiKey: 'k', one: null }, never.send).pickup(day, count)).rejects.toMatchObject({ code: 'OUR_DATA' })
    expect(never.seen).toHaveLength(0)
  })
})

describe('rule 4: which parcels wait, and for which day', () => {
  it('the next working day: tomorrow, Sunday skipping to Monday, across a month and a year', () => {
    expect(['2026-12-16', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-31', '2027-02-28'].map(nextWorkingDay)).toEqual(['2026-12-17', '2026-12-19', '2026-12-21', '2026-12-21', '2027-01-01', '2027-03-01'])
  })
  it('a parcel waits until Delhivery shows it picked up, delivered, returned or cancelled; no answer or a failed read keeps it waiting', () => {
    const parcels: BookedOn[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((number, i) => ({ order: i + 1, number, day: '2026-12-15' }))
    const states = new Map([['A', { state: 'booked' as const }], ['B', { state: 'picked_up' as const }], ['C', { state: 'delivered' as const }], ['D', { state: 'returned' as const }], ['E', { state: 'cancelled' as const }], ['F', { state: 'unknown' as const }]])
    expect(stillHere(parcels, states).map(parcel => parcel.number)).toEqual(['A', 'F', 'G'])
  })
  it('Loupe\'s booking record is the list: numbers its slips still carry, each with the day its page printed', () => {
    const strip = (tracking: SlipStrip['tracking'], more: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], tracking, ...more })
    const slips = [
      { order_number: 1, strip: strip({ number: '53190000000001', addressKey: 'k', courier: 'Delhivery' }) },
      { order_number: 2, strip: strip(undefined, { ridesOn: { order: 1, number: '53190000000001', courier: 'Delhivery' } }) }, // rides in 1's parcel
      { order_number: 3, strip: strip({ number: '', addressKey: 'k', courier: 'Delhivery', cancelled: ['53190000000003'] }) }, // cancelled since: no pickup
      { order_number: 4, strip: strip({ number: 'X9000000004', addressKey: 'k', courier: 'DTDC' }) },
    ]
    const days = new Map([['53190000000001', '2026-12-15'], ['53190000000003', '2026-12-16'], ['X9000000004', '2026-12-16']])
    expect(bookedOn(days, slips)).toEqual([{ order: 1, number: '53190000000001', day: '2026-12-15' }, { order: 2, number: '53190000000001', day: '2026-12-15' }])
  })
})

/** A pretend store and Delhivery for `ensurePickup`: state keys, the requests made, alerts kept once per key (as raiseAlert). */
function pickupWorld(parcels: BookedOn[], answers: (PickupAnswer | CourierError)[] = [], stored: Record<string, unknown> = {}) {
  const state = new Map<string, unknown>(Object.entries(stored)), requests: [string, number][] = [], asked: [string, string][] = [], alerts: AlertInput[] = [], events: [string, Record<string, unknown>][] = []
  const deps: PickupRequestDeps = {
    waiting: async (from, to) => { asked.push([from, to]); return parcels.filter(parcel => parcel.day >= from && parcel.day <= to) },
    request: async (day, count) => { requests.push([day, count]); const answer = answers.shift() ?? { id: 900000101, existed: false, day }; if (answer instanceof CourierError) throw answer; return answer },
    state: async key => state.get(key) ?? null,
    saveOnce: async (key, value) => (state.has(key) ? false : (state.set(key, value), true)),
    alert: async input => { if (alerts.some(alert => alert.kind === input.kind && alert.key === input.key)) return 'already'; alerts.push(input); return 'raised' },
    record: async (event, detail) => { events.push([event, detail]) },
  }
  return { deps, state, requests, asked, alerts, events }
}
const ist = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`)
const wed = (time: string) => ist('2026-12-16', time)
const today = (order: number, number: string): BookedOn => ({ order, number, day: '2026-12-16' })
const earlier = (order: number, number: string): BookedOn => ({ order, number, day: '2026-12-15' })

describe('rule 4: ensurePickup books the next working day\'s pickup (DELHIVERY_PICKUP on)', () => {
  it('parcels booked today: one request for tomorrow at 14:00 for that many parcels, its id stored under tomorrow, never today', async () => {
    const w = pickupWorld([today(10321, '53190000000001'), today(10322, '53190000000001'), today(10330, '53190000000002')])
    expect(await ensurePickup(wed('10:00'), w.deps)).toEqual({ day: '2026-12-17', parcels: 2, id: 900000101, existed: false })
    expect(w.requests).toEqual([['2026-12-17', 2]])
    expect(w.asked).toEqual([['2026-12-09', '2026-12-16']]) // a week back, today included
    expect([...w.state.entries()]).toEqual([['pickup:delhivery:2026-12-17', { by: 'delhivery-pickup', at: wed('10:00').toISOString(), id: 900000101, count: 2 }]])
    expect(w.events).toEqual([['pickup.requested', { courier: 'Delhivery', day: '2026-12-17', id: 900000101, parcels: 2, existed: false, saved: true }]])
    // Every later run that day: the day has its id, nothing is asked, whatever is booked meanwhile.
    expect(await ensurePickup(wed('16:30'), pickupWorld([today(10400, '53190000000003')], [], Object.fromEntries(w.state)).deps)).toEqual({ day: '2026-12-17', stored: true })
    expect(w.alerts).toEqual([])
  })
  it('a pickup Delhivery already holds for that day (pr_exist) is stored like a new one', async () => {
    const w = pickupWorld([today(10321, '53190000000001')], [{ id: 900000102, existed: true, day: '2026-12-17' }])
    expect(await ensurePickup(wed('10:00'), w.deps)).toEqual({ day: '2026-12-17', parcels: 1, id: 900000102, existed: true })
    expect(w.state.get('pickup:delhivery:2026-12-17')).toMatchObject({ id: 900000102, count: 1 })
  })
  it('nothing in the office, nothing asked', async () => {
    const w = pickupWorld([])
    expect(await ensurePickup(wed('10:00'), w.deps)).toEqual({ day: '2026-12-17', parcels: 0 })
    expect([w.requests, w.alerts, w.events]).toEqual([[], [], []])
  })
  it('the wallet refusal: one alert that day for that reason, nothing stored, asked again each run until it goes through', async () => {
    const refusal = () => new CourierError('account', 'Delhivery refused the pickup: Client wallet balance is 135.98 which is less than 500.0', 'WALLET')
    const w = pickupWorld([today(10321, '53190000000001')], [refusal(), refusal()])
    expect(await ensurePickup(wed('10:00'), w.deps)).toEqual({ day: '2026-12-17', parcels: 1, failed: 'WALLET', alert: 'raised' })
    expect(await ensurePickup(wed('10:30'), w.deps)).toEqual({ day: '2026-12-17', parcels: 1, failed: 'WALLET', alert: 'already' })
    expect(w.alerts).toEqual([{ kind: 'no_pickup', key: 'no_pickup:request:2026-12-16:WALLET', headline: 'Delhivery refused the pickup for Thu, 17 Dec: the wallet is too low.', orders: [10321],
      lines: ['Delhivery refused the pickup: Client wallet balance is 135.98 which is less than 500.0', 'Delhivery: 1 parcel waits for it.', 'Top up the Delhivery wallet. Loupe asks again every 30 minutes until 5 pm.'] }])
    expect(w.state.size).toBe(0)
    expect(await ensurePickup(wed('11:00'), w.deps)).toMatchObject({ day: '2026-12-17', id: 900000101 }) // topped up
    expect(w.requests).toEqual([['2026-12-17', 1], ['2026-12-17', 1], ['2026-12-17', 1]])
    expect(w.events.map(([event]) => event)).toEqual(['pickup.failed', 'pickup.failed', 'pickup.requested'])
  })
  it('any other failure: its own reason, one alert, asked again next run', async () => {
    const w = pickupWorld([today(10321, '53190000000001'), today(10322, '53190000000002')], [new CourierError('unknown', 'Delhivery did not answer the pickup request.', 'NO_ANSWER')])
    expect(await ensurePickup(wed('10:00'), w.deps)).toMatchObject({ failed: 'NO_ANSWER', alert: 'raised' })
    expect(w.alerts).toEqual([{ kind: 'no_pickup', key: 'no_pickup:request:2026-12-16:NO_ANSWER', headline: 'The Delhivery pickup for Thu, 17 Dec is not booked yet.', orders: [10321, 10322],
      lines: ['Delhivery did not answer the pickup request.', 'Delhivery: 2 parcels wait for it.', 'Loupe asks again every 30 minutes until 5 pm. If it still fails, book it on Delhivery One.'] }])
  })
  it('Delhivery naming another day is not stored for the asked one: an alert says which', async () => {
    const moved = pickupWorld([today(10321, '53190000000001')], [{ id: 900000103, existed: false, day: '2026-12-18' }, { id: 900000104, existed: true, day: '18 Dec' }, { id: 900000105, existed: false, day: '' }])
    expect(await ensurePickup(wed('10:00'), moved.deps)).toMatchObject({ failed: 'MOVED', alert: 'raised' })
    await ensurePickup(wed('10:30'), moved.deps); await ensurePickup(wed('11:00'), moved.deps)
    expect(moved.alerts.map(alert => alert.headline)).toEqual(['Delhivery put pickup 900000103 on Fri, 18 Dec, not Thu, 17 Dec.'])
    expect(moved.state.size).toBe(0)
    for (const answer of [{ id: 900000104, existed: true, day: '18 Dec' }, { id: 900000105, existed: false, day: '' }]) {
      const w = pickupWorld([today(10321, '53190000000001')], [answer])
      await ensurePickup(wed('10:00'), w.deps)
      expect(w.alerts[0]!.headline).toBe(`Delhivery put pickup ${answer.id} on ${answer.day || 'a day it did not name'}, not Thu, 17 Dec.`)
    }
  })
  it('an earlier day\'s parcel waits for today\'s pickup until its 14:00 slot; with no pickup today it is asked for at once', async () => {
    const todays = { 'pickup:delhivery:2026-12-16': { by: 'delhivery-pickup', at: ist('2026-12-15', '10:00').toISOString(), id: 900000100, count: 1 } }
    const w = pickupWorld([earlier(10300, '53190000000009')], [], todays)
    expect(await ensurePickup(wed('10:00'), w.deps)).toEqual({ day: '2026-12-17', parcels: 0 })
    expect(await ensurePickup(wed('13:59'), w.deps)).toEqual({ day: '2026-12-17', parcels: 0 })
    expect(await ensurePickup(wed('14:00'), w.deps)).toMatchObject({ day: '2026-12-17', parcels: 1 }) // missed by today's pickup
    const none = pickupWorld([earlier(10300, '53190000000009')])
    expect(await ensurePickup(wed('08:30'), none.deps)).toMatchObject({ day: '2026-12-17', parcels: 1 })
    // Booked today as well, before 14:00 with today's pickup stored: only today's parcel is counted.
    const both = pickupWorld([earlier(10300, '53190000000009'), today(10321, '53190000000001')], [], todays)
    expect(await ensurePickup(wed('10:00'), both.deps)).toMatchObject({ parcels: 1 }); expect(both.requests).toEqual([['2026-12-17', 1]])
  })
  it('Saturday books Monday; on Sunday Monday already has its id', async () => {
    const w = pickupWorld([{ order: 10500, number: '53190000000010', day: '2026-12-19' }])
    expect(await ensurePickup(ist('2026-12-19', '11:00'), w.deps)).toMatchObject({ day: '2026-12-21', parcels: 1 })
    expect(await ensurePickup(ist('2026-12-20', '11:00'), w.deps)).toEqual({ day: '2026-12-21', stored: true })
    expect(w.requests).toEqual([['2026-12-21', 1]])
  })
})

describe('rule 4: the 12:00 check, Loupe booking the pickups', () => {
  const NOON = wed('12:00')
  const check = (waiting: BookedOn[], over: Partial<PickupDeps> = {}) => {
    const alerts: AlertInput[] = [], asked: [string, string][] = []
    const deps: PickupDeps = { booking: true, booked: async () => { throw new Error('the manual check is not asked') }, waiting: async (from, to) => { asked.push([from, to]); return waiting }, state: async () => null, alert: async input => { alerts.push(input); return 'raised' }, ...over }
    return { alerts, asked, run: (at = NOON) => pickupCheck(at, deps) }
  }
  it('earlier days\' parcels still in the office and no pickup stored for today: one alert, book today\'s before 2 pm', async () => {
    const c = check([earlier(10300, '53190000000009'), earlier(10301, '53190000000009'), earlier(10302, '53190000000008')])
    expect(await c.run()).toEqual({ day: '2026-12-16', parcels: 2, marked: false, alert: 'raised' })
    expect(c.asked).toEqual([['2026-12-09', '2026-12-15']]) // today's own parcels go with tomorrow's pickup
    expect(c.alerts).toEqual([{ kind: 'no_pickup', key: 'no_pickup:2026-12-16', headline: 'No Delhivery pickup is booked for today.', orders: [10300, 10301, 10302],
      lines: ['Delhivery: 2 parcels wait in the office', 'Book a pickup for today on Delhivery One before 2 pm.'] }])
  })
  it('no alert when today has its pickup or nothing waits', async () => {
    const stored = check([earlier(10300, '53190000000009')], { state: async () => ({ by: 'delhivery-pickup', at: '2026-12-15T05:00:00.000Z', id: 900000100, count: 1 }) })
    expect(await stored.run()).toEqual({ day: '2026-12-16', parcels: 1, marked: true })
    const none = check([])
    expect(await none.run()).toEqual({ day: '2026-12-16', parcels: 0 })
    expect([stored.alerts, none.alerts]).toEqual([[], []])
  })
  it('review 2: on a Sunday Saturday\'s parcels wait for Monday by design, so no alert; on Monday the check runs', async () => {
    const saturday = { order: 10500, number: '53190000000010', day: '2026-12-19' }
    const sunday = check([saturday])
    expect(await sunday.run(ist('2026-12-20', '12:00'))).toEqual({ day: '2026-12-20', skipped: 'no Delhivery pickup is due today' })
    expect([sunday.alerts, sunday.asked]).toEqual([[], []])
    const monday = check([saturday])
    expect(await monday.run(ist('2026-12-21', '12:00'))).toEqual({ day: '2026-12-21', parcels: 1, marked: false, alert: 'raised' })
  })
})
