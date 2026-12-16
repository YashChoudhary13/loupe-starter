import { describe, expect, it, vi } from 'vitest'
import { dtdcTrails, type Picked, type Trail } from '@/lib/couriers/proof'
import { printSlips } from '@/lib/slips/print'
import { order as slipOrder, printWorld, seedRow, T0 as SEEDED } from './helpers/print-world'
import { ACTOR, autoFulfil, beforeScan, courierScan, dryScan, latePage, parcelsOf, plainOf, RUN_MS, STATE_KEY, type AutoDeps, type AutoMode, type AutoParcel, type AutoState, type DryAnswer, type PageFact } from '@/lib/dispatch/auto'
import { OrderUnavailableError, type DispatchOrderDetail } from '@/lib/dispatch/types'
import { digests, toldOrders, type MorningSlip } from '@/lib/flow/morning'
import type { AlertInput } from '@/lib/flow/types'
import type { SlipPrintRow } from '@/lib/slips/types'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { JOBS } from '../scripts/lib/cron-jobs'
import { X, X2 } from './helpers/scan-case'

// D217: fulfilment from the courier's scan. Every fulfilment goes through the real scan engine (scanParcel) over the
// in-memory Dispatch, slips and Shopify of the scan tests; only the couriers' trails and the job's store are fakes here.
const NOW = new Date('2026-12-07T12:00:00Z') // 17:30 IST: DTDC is read
const PRINTED = '2026-12-07T05:00:00Z' // 10:30 IST, the scan world's slips
const ms = (iso: string) => Date.parse(iso)
const trail = (...events: [string, string][]): Trail => ({ status: events.at(-1)![0], events: events.map(([type, iso]) => ({ type, at: ms(iso) })) })
const BOOKED: [string, string][] = [['softdata_upload', '2026-12-07T05:00:00Z'], ['pickup_awaited', '2026-12-07T05:00:01Z'], ['pickup_scheduled', '2026-12-07T05:00:02Z']]
const PICKED = trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z']) // 17:24 IST
const WAITING = trail(...BOOKED, ['assigned_to_hub', '2026-12-07T11:00:00Z'], ['pickup_accepted', '2026-12-07T11:00:01Z'], ['pickup_arrival', '2026-12-07T11:30:00Z'])
const W = '53190000000017'
const DLV_PICKED: Trail = { status: 'UD', events: [{ type: 'UD:X-UCI', at: ms('2026-12-07T05:00:00Z') }, { type: 'UD:X-PPOM', at: ms('2026-12-07T07:00:00Z') }] }
const page = (n: number, printed: string, batch: string | null, booked: string | null = null): PageFact => ({ order_id: gid(n), booked_number: booked, batch_id: batch, printed_at: printed })

interface Setup { orders: DispatchOrderDetail[]; slips: SlipPrintRow[]; trails?: Record<string, Trail>; pages?: PageFact[]; mode?: AutoMode; settled?: number[] }
function setup({ orders, slips, trails = {}, pages, mode = 'on', settled = [] }: Setup) {
  const w = world(orders, slips)
  const state = new Map<string, unknown>(), events: { event: string; detail: Record<string, unknown>; by: string }[] = [], raised = new Map<string, AlertInput>(), alertCalls: AlertInput[] = []
  // By default every slip printed in one batch at PRINTED, and a slip with a number booked it there.
  const facts = pages ?? slips.map(row => page(row.order_number, PRINTED, 'b1', row.strip.tracking?.number || null))
  const read = () => vi.fn(async (numbers: readonly string[]) => new Map(numbers.filter(n => trails[n]).map(n => [n, trails[n]])))
  const rows = (): MorningSlip[] => slips.map(row => ({ order_id: row.order_id, order_number: row.order_number, strip: row.strip, printed_at: row.printed_at, window_day: '2026-12-07', settled_at: settled.includes(row.order_number) ? PRINTED : null }))
  const deps: AutoDeps = {
    mode, scan: w.deps, slips: vi.fn(async () => rows()),
    booked: async numbers => new Map(facts.filter(item => item.booked_number && numbers.includes(item.booked_number)).map(item => [item.booked_number!, item.printed_at])),
    pages: async ids => facts.filter(item => ids.includes(item.order_id)),
    trails: { DTDC: read(), Delhivery: read() },
    state: async key => state.get(key) ?? null, save: async (key, value) => { state.set(key, structuredClone(value)) },
    alert: async input => { alertCalls.push(input); if (raised.has(input.key)) return 'already'; raised.set(input.key, input); return 'raised' },
    record: async (event, detail, by) => { events.push({ event, detail, by }) },
    guard: vi.fn(async () => null), clock: () => 0, sleep: async () => {},
  }
  return { w, deps, events, raised, alertCalls, last: () => (state.get(STATE_KEY) as AutoState).numbers, named: (event: string) => events.filter(item => item.event === event) }
}
/** D217 review 2: each alert's last line says what works for its reason (the scan's Type box takes X and Delhivery numbers). */
const TYPE_BOX = 'Fulfil it at the scan in Dispatch (Type box) if it left.', OWNER = 'Ask the owner.'

describe('a plain parcel the courier proved picked up', () => {
  it('is fulfilled through the scan engine, as "courier scan", and recorded; the next run sends nothing more', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ mode: 'on', parcels: 1, read: 1, proven: 1, fulfilled: 1, skipped: 0, alerts: { raised: 0, already: 0, failed: 0 } })
    expect(s.w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X }])
    expect(s.w.parcels).toMatchObject([{ tracking_number: X, carrier: 'DTDC', staged_by: ACTOR, pushed_by: ACTOR }])
    expect(s.w.events.map(e => e.event)).toEqual(['dispatch.pushed'])
    expect(s.events.map(e => [e.event, e.by])).toEqual([['auto.fulfilled', ACTOR], ['auto.run', ACTOR]])
    expect(s.events[0].detail).toMatchObject({ number: X, courier: 'DTDC', proof: { at: '2026-12-07T11:54:00.000Z', by: 'pickup_completed' }, fulfilled: 1 })
    expect(s.last()[X]).toMatchObject({ decision: 'fulfilled', courier: 'DTDC', orders: [1] })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, done: 1 })
    expect(s.w.fulfil).toHaveBeenCalledTimes(1); expect(s.alertCalls).toEqual([]); expect(s.w.events).toHaveLength(1)
  })
  it('a Delhivery waybill proven by X-PPOM is fulfilled with Delhivery as the company', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: W, courier: 'Delhivery' }, [], 'Delhivery')], trails: { [W]: DLV_PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1 })
    expect(s.w.fulfil.mock.calls[0][0]).toEqual({ fulfillmentOrderIds: ['fo1'], company: 'Delhivery', number: W })
    expect(s.deps.trails.Delhivery).toHaveBeenCalledWith([W]); expect(s.deps.trails.DTDC).not.toHaveBeenCalled()
  })
  it('shadow: records auto.would_fulfil once, and sends, writes in Dispatch and alerts nothing', async () => {
    const s = setup({ mode: 'shadow', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ mode: 'shadow', wouldFulfil: 1, fulfilled: 0 })
    expect([s.w.fulfil.mock.calls, s.w.parcels, s.w.rows, s.w.events, s.alertCalls]).toEqual([[], [], [], [], []])
    expect(s.named('auto.would_fulfil')[0].detail).toMatchObject({ number: X, courier: 'DTDC', orders: ['Qimati1'], proof: { by: 'pickup_completed' } })
    await autoFulfil(NOW, s.deps)
    expect(s.named('auto.would_fulfil')).toHaveLength(1)
  })
  it('two runs at once send one fulfilment (the engine\'s one per order per number)', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    await Promise.all([autoFulfil(NOW, s.deps), autoFulfil(NOW, s.deps)])
    expect(s.w.fulfil).toHaveBeenCalledTimes(1)
  })
  it('a parcel the staff already fulfilled with this number is left alone', async () => {
    const sent = shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo1', status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    const s = setup({ orders: [sent], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ done: 1, fulfilled: 0, skipped: 0 })
    expect(s.w.fulfil).not.toHaveBeenCalled(); expect(s.alertCalls).toEqual([])
  })
})

describe('no proof, nothing happens', () => {
  it('only pre-pickup events, or a not_picked_up last: the number waits, nothing is sent or said', async () => {
    const npu = trail(...BOOKED, ['pickup_arrival', '2026-12-07T11:30:00Z'], ['not_picked_up', '2026-12-07T11:31:00Z'])
    const s = setup({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: X2 })], trails: { [X]: WAITING, [X2]: npu } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ read: 2, waiting: 2, proven: 0 })
    expect(s.w.fulfil).not.toHaveBeenCalled(); expect(s.alertCalls).toEqual([]); expect(s.named('auto.skipped')).toEqual([])
    expect(s.last()).toMatchObject({ [X]: { decision: 'wait' }, [X2]: { decision: 'wait' } })
  })
  it('a number the courier did not answer for could not be read: never "waiting for the courier\'s scan"', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: {} })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ read: 0, unread: 1 })
    expect(s.last()[X]).toMatchObject({ decision: 'unread' })
  })
  it('a DTDC answer that does not name its number could not be read; nothing of an answer but its status and event types and times reaches the state, an event or an alert', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: X2 })] })
    const event = (type: string, iso: string) => ({ type, event_time: ms(iso), hub_name: 'HUBNAME-MARKER', customer_update: 'UPDATE-MARKER', notes: 'NOTE-MARKER', failure_reason: 'FAILURE-MARKER' })
    const answer = (named: string | null) => ({ ...(named === null ? {} : { reference_number: named }), customer_reference_number: 'REF-MARKER-77', receiver_name: 'Zed Receiver', receiver_relation: 'Cousin', hub_code: 'HUBCODE-MARKER',
      status: 'pickup_completed', events: [event('softdata_upload', '2026-12-07T05:00:00Z'), event('pickup_completed', '2026-12-07T11:54:00Z'), event('brand_new_type', '2026-12-07T11:58:00Z')] })
    s.deps.trails = { DTDC: dtdcTrails('key', (async (url: string) => { const number = new URL(url).searchParams.get('reference_number')!; return new Response(JSON.stringify(answer(number === X ? null : number))) }) as unknown as typeof fetch) }
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ unread: 1, waiting: 1, fulfilled: 0, alerts: { raised: 1 } })
    expect(s.last()).toMatchObject({ [X]: { decision: 'unread' }, [X2]: { decision: 'wait' } })
    expect([...s.raised.values()][0].headline).toBe('DTDC sent an event Loupe does not know: brand_new_type.') // an event's type may be told
    expect(JSON.stringify({ events: s.events, alerts: [...s.raised.values()], state: s.last() })).not.toMatch(/MARKER|Zed Receiver|Cousin/)
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('DTDC is read from 16:35 IST (the office books and prints on the same key until 16:30) and at the morning run; Delhivery at every run', async () => {
    const make = () => setup({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: W, courier: 'Delhivery' }, [], 'Delhivery')], trails: { [X]: PICKED, [W]: DLV_PICKED } })
    for (const iso of ['2026-12-07T08:30:00Z', '2026-12-07T10:00:00Z', '2026-12-07T11:04:59Z']) { // 14:00, 15:30, 16:34:59 IST
      const s = make()
      expect(await autoFulfil(new Date(iso), s.deps)).toMatchObject({ unread: 1, fulfilled: 1 })
      expect(s.deps.trails.DTDC).not.toHaveBeenCalled(); expect(s.w.fulfil.mock.calls.map(([input]) => input.company)).toEqual(['Delhivery'])
    }
    for (const iso of ['2026-12-07T11:05:00Z', '2026-12-07T03:20:00Z']) { // 16:35 and the 08:50 morning run
      const s = make()
      expect(await autoFulfil(new Date(iso), s.deps)).toMatchObject({ fulfilled: 2 })
      expect(s.deps.trails.DTDC).toHaveBeenCalledWith([X])
    }
  })
  it('as the timed jobs fire, the first evening DTDC read is the 16:40 run: the 16:30 run reads none', async () => {
    const matches = (field: string, value: number, max: number) => field.split(',').some(part => {
      const [range, step] = part.split('/'), [from, to] = range === '*' ? [0, max] : range.includes('-') ? range.split('-').map(Number) : [Number(range), step ? max : Number(range)]
      return value >= from && value <= to && (value - from) % Number(step ?? 1) === 0
    })
    const runs = JOBS.filter(job => job.path === '/api/cron/auto-fulfil').flatMap(job => {
      const [minute, hour] = job.schedule.split(' ')
      return Array.from({ length: 1440 }, (_, m) => m).filter(m => matches(minute, m % 60, 59) && matches(hour, Math.floor(m / 60), 23)).map(m => new Date(Date.UTC(2026, 11, 7, 0, m)))
    }).filter(at => at.getTime() >= Date.UTC(2026, 11, 7, 10, 0) && at.getTime() <= Date.UTC(2026, 11, 7, 11, 30)).sort((a, b) => a.getTime() - b.getTime()) // 15:30 to 17:00 IST
    const read: string[] = []
    for (const at of runs) {
      const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: WAITING } })
      await autoFulfil(at, s.deps)
      if (vi.mocked(s.deps.trails.DTDC!).mock.calls.length) read.push(new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 16))
    }
    expect(runs.map(at => new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 16))).toEqual(['15:30', '15:40', '15:50', '16:00', '16:10', '16:20', '16:30', '16:40', '16:50', '17:00'])
    expect(read[0]).toBe('16:40')
  })
  it('a D-series number on a slip is the hand list\'s: not read, not touched', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: 'D1017550054' })], trails: { D1017550054: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ parcels: 0 })
    expect(s.deps.trails.DTDC).not.toHaveBeenCalled()
  })
  it('AUTO_FULFIL off: nothing is read at all', async () => {
    const s = setup({ mode: 'off', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toEqual({ mode: 'off', day: '2026-12-07' })
    expect(s.deps.slips).not.toHaveBeenCalled(); expect(s.events).toEqual([])
  })
})

describe('anything not plainly safe is an alert, never a fulfilment', () => {
  const alerted = (s: ReturnType<typeof setup>) => [...s.raised.values()]
  it('the carrying order is on hold: the engine\'s stop becomes one alert, kept once across runs', async () => {
    const s = setup({ orders: [shopOrder(1, 'ON_HOLD')], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, alerts: { raised: 1 } })
    expect(alerted(s)).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:stop`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`, lines: [expect.stringMatching(/^Why: Qimati1 is on hold \(on hold in Shopify\)\. Do not send this parcel\.$/)] }])
    expect(s.w.fulfil).not.toHaveBeenCalled(); expect(s.w.releaseHolds).not.toHaveBeenCalled(); expect(s.w.events).toEqual([])
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } })
    expect(s.named('auto.skipped')).toHaveLength(1)
    expect(s.named('auto.skipped')[0].detail).toMatchObject({ reason: 'stop', number: X, proof: { by: 'pickup_completed' } })
  })
  it('shadow: the same decision is recorded, and nobody is alerted', async () => {
    const s = setup({ mode: 'shadow', orders: [shopOrder(1, 'ON_HOLD')], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    await autoFulfil(NOW, s.deps)
    expect(s.named('auto.skipped').map(e => e.detail.reason)).toEqual(['stop']); expect(s.alertCalls).toEqual([])
  })
  it('edited after its slip printed, or two slips on the number: the engine stops, an alert says why', async () => {
    const edited = slip(1, { number: X }); edited.strip.edited = true
    for (const [orders, slips, why] of [[[shopOrder(1)], [edited], /edited after its slip printed/], [[shopOrder(1), shopOrder(2)], [slip(1, { number: X }), slip(2, { number: X })], /Two orders carry this number/]] as const) {
      const s = setup({ orders: [...orders], slips: [...slips], trails: { [X]: PICKED } })
      await autoFulfil(NOW, s.deps)
      expect(alerted(s)[0].lines).toEqual([expect.stringMatching(why)]); expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('a cancel in DTDC\'s trail', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['cancelled', '2026-12-07T09:57:00Z']) } })
    await autoFulfil(NOW, s.deps)
    expect(alerted(s)).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:cancelled`, orders: [1], headline: `DTDC's tracking of ${X} needs a look; Qimati1 was not fulfilled.`, lines: [`Why: DTDC shows ${X} as cancelled, but its slip still carries it.`, OWNER] }])
  })
  it('an event Loupe does not know, beside a proof or not: the parcel waits, and one alert per type a day tells it (30 parcels, 1 alert)', async () => {
    // Review probe P2: a new DTDC type beside the pickup scan on 30 parcels gave 30 owner alerts in one run.
    const ns = Array.from({ length: 30 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_100 + n}`
    const odd = trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z'], ['manifest_at_hub', '2026-12-07T11:58:00Z'])
    const unseen = trail(...BOOKED, ['pickup_rescheduled', '2026-12-07T11:50:00Z'])
    const s = setup({ orders: [...ns, 31].map(n => shopOrder(n)), slips: [...ns.map(n => slip(n, { number: number(n) })), slip(31, { number: X2 })], trails: { ...Object.fromEntries(ns.map(n => [number(n), odd])), [X2]: unseen } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ waiting: 31, skipped: 0, fulfilled: 0, alerts: { raised: 2 } })
    expect(alerted(s).map(a => [a.key, a.headline, a.lines?.[0]])).toEqual([
      ['left_without_scan:auto:type:DTDC:manifest_at_hub:2026-12-07', 'DTDC sent an event Loupe does not know: manifest_at_hub.', `First seen on ${number(1)} (Qimati1).`],
      ['left_without_scan:auto:type:DTDC:pickup_rescheduled:2026-12-07', 'DTDC sent an event Loupe does not know: pickup_rescheduled.', `First seen on ${X2} (Qimati31).`],
    ])
    expect(s.named('auto.skipped')).toEqual([]); expect(s.w.fulfil).not.toHaveBeenCalled()
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ alerts: { raised: 0, already: 2 } })
  })
  it('shadow: an event Loupe does not know alerts nobody either', async () => {
    const s = setup({ mode: 'shadow', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['pickup_rescheduled', '2026-12-07T11:50:00Z']) } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ waiting: 1, alerts: { raised: 0 } }); expect(s.alertCalls).toEqual([])
  })
  it('a pickup scan older than Loupe\'s booking of the number', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, pages: [page(1, '2026-12-07T11:55:00Z', 'b1', X)] })
    await autoFulfil(NOW, s.deps)
    expect(alerted(s)[0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:early_proof`, lines: [expect.stringMatching(/older than Loupe's booking of it/), OWNER] })
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('the courier on the slip disagrees with the number\'s shape: read by its shape, never fulfilled', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, courier: 'Delhivery' }, [], 'Delhivery')], trails: { [X]: PICKED } })
    await autoFulfil(NOW, s.deps)
    expect(alerted(s)[0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:courier_mismatch`, lines: [`Why: Its slip records Delhivery, but ${X} is a DTDC number.`, OWNER] })
    expect(s.deps.trails.DTDC).toHaveBeenCalledWith([X]); expect(s.w.fulfil).not.toHaveBeenCalled()
  })
})

describe('launch scope (17 Dec): only a plain single parcel goes; clubs and parcels of boxes are left for the scan at hand-over', () => {
  // Qimati2 carries X; Qimati1, an older order of the same customer, travels with it (its own row rides on X).
  const club = (partner: DispatchOrderDetail, status = 'In progress', extra: Partial<Setup> = {}) => setup({ orders: [shopOrder(2), partner], slips: [slip(2, { number: X }, [[1, status]]), rider(1, 2, X)], trails: { [X]: PICKED }, ...extra })
  const CLUBS = { kind: 'left_without_scan', key: 'left_without_scan:auto:clubs:2026-12-07', orders: [], headline: 'Club and two-box parcels are not fulfilled by the courier scan.' }
  it('a club of In progress orders is skipped quietly, even where the scan would simply send both; one alert a day, from 16:35, names them', async () => {
    const s = club(shopOrder(1))
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0, alerts: { raised: 1 } })
    expect(s.w.fulfil).not.toHaveBeenCalled(); expect(s.w.events).toEqual([])
    expect([...s.raised.values()]).toEqual([{ ...CLUBS, lines: ['Scan them at hand-over as before: Qimati1, Qimati2.'] }])
    expect(s.last()[X]).toMatchObject({ decision: 'skipped', reason: 'club' }); expect(s.named('auto.skipped').map(e => e.detail.reason)).toEqual(['club'])
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } })
  })
  it('every kind of partner is a club: held at print, lifted, put on hold since, another address, a late rider, a partner left after its carrier went; no alert of its own, nothing sent or released', async () => {
    const other = { ...shopOrder(1).shippingAddress!, address1: '9 Johari Bazaar' }
    const carried = shopOrder(2, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo2', status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: 'f2', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    for (const s of [
      setup({ orders: [shopOrder(2), shopOrder(1, 'ON_HOLD')], slips: [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)], trails: { [X]: PICKED } }),
      setup({ orders: [shopOrder(2), shopOrder(1, 'OPEN')], slips: [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)], trails: { [X]: PICKED } }),
      club(shopOrder(1, 'ON_HOLD')), club(shopOrder(1, 'IN_PROGRESS', { shippingAddress: other })),
      setup({ orders: [shopOrder(2), shopOrder(3)], slips: [slip(2, { number: X }), rider(3, 2, X)], trails: { [X]: PICKED }, pages: [page(2, PRINTED, 'b1', X), page(3, '2026-12-07T11:00:00Z', 'b2')] }),
      setup({ orders: [carried, shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED }, settled: [2] }),
    ]) {
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
      expect([...s.raised.keys()]).toEqual([CLUBS.key]); expect(s.last()[X]).toMatchObject({ reason: 'club' })
      expect([s.w.fulfil.mock.calls, s.w.releaseHolds.mock.calls]).toEqual([[], []])
    }
  })
  it('a partner the scan engine finds that the booking record did not show: a club, never confirmed', async () => {
    const s = club(shopOrder(1))
    const rows = s.deps.slips
    s.deps.slips = async since => (await rows(since)).filter(row => row.order_number === 2)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
    expect(s.last()[X]).toMatchObject({ reason: 'club' }); expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('before 16:35 the club waits quietly; the alert comes from the first such run after 16:35', async () => {
    const s = setup({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: W, courier: 'Delhivery' }, [[1, 'In progress']], 'Delhivery'), slip(1, null)], trails: { [W]: DLV_PICKED } })
    expect(await autoFulfil(new Date('2026-12-07T07:00:00Z'), s.deps)).toMatchObject({ skipped: 1, alerts: { raised: 0 } }) // 12:30 IST
    expect(s.alertCalls).toEqual([])
    expect(await autoFulfil(new Date('2026-12-07T11:10:00Z'), s.deps)).toMatchObject({ skipped: 1, alerts: { raised: 1 } }) // 16:40 IST
    expect([...s.raised.values()][0].lines).toEqual(['Scan them at hand-over as before: Qimati1, Qimati2.'])
  })
  it('a parcel of two boxes is skipped quietly once one box is proven; neither proven, it waits; it is never fulfilled by the job', async () => {
    const make = (first: Trail, second: Trail) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: first, [X2]: second } })
    for (const [first, second] of [[PICKED, WAITING], [WAITING, PICKED], [PICKED, PICKED]]) {
      const s = make(first, second)
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0, alerts: { raised: 1 } })
      expect(s.last()[X]).toMatchObject({ decision: 'skipped', reason: 'boxes' }); expect([...s.raised.keys()]).toEqual([CLUBS.key])
      expect([...s.raised.values()][0].lines).toEqual(['Scan them at hand-over as before: Qimati1.']); expect(s.w.fulfil).not.toHaveBeenCalled()
    }
    expect(await autoFulfil(NOW, make(WAITING, WAITING).deps)).toMatchObject({ waiting: 1, skipped: 0 })
  })
  it('shadow: a club is recorded as skipped, nobody is alerted', async () => {
    const s = club(shopOrder(1), 'In progress', { mode: 'shadow' })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1 }); expect(s.alertCalls).toEqual([])
  })
})

describe('the late-hold guard\'s marks (D215): never automatic', () => {
  it('a hold mark still pending (its release page waits) or a number the guard kept: one alert that sends staff to the owner, even with Shopify In progress', async () => {
    for (const [mark, why] of [['held', /^Why: Qimati1 was put on hold and its release page has not printed yet, though Shopify shows it In progress\.$/], ['kept', /^Why: Its number X1000000001 was kept live after a late hold\.$/]] as const) {
      const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
      s.deps.guard = vi.fn(async () => mark)
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
      expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:${mark}`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`, lines: [expect.stringMatching(why), OWNER] }])
      expect(s.deps.guard).toHaveBeenCalledWith({ orderId: gid(1), courier: 'DTDC', number: X }); expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('shadow: recorded, nobody alerted; a guard read that fails decides nothing', async () => {
    const quiet = setup({ mode: 'shadow', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    quiet.deps.guard = async () => 'held'
    await autoFulfil(NOW, quiet.deps)
    expect(quiet.named('auto.skipped').map(e => e.detail.reason)).toEqual(['held']); expect(quiet.alertCalls).toEqual([])
    const failing = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    failing.deps.guard = async () => { throw new Error('The courier scan job could not read its rows.') }
    expect(await autoFulfil(NOW, failing.deps)).toMatchObject({ errors: 1, fulfilled: 0 }); expect(failing.last()[X]).toMatchObject({ decision: 'error' })
  })
})

describe('P1\'s proven release (D215, the partner\'s "proven release" seam)', () => {
  it('a release P1 settles quietly, with no paper, is never a late page: the parcel goes', async () => {
    // P1's own print run: Qimati1 printed with X1000000001 at 10:30 IST, held at 16:50, lifted; at 17:40 its released page
    // asks the courier, which has the parcel, so it settles quietly: printed, in no batch, nothing for the desk.
    const pw = printWorld({ open: [slipOrder(1)] })
    seedRow(pw, slipOrder(1), { carrier: 'DTDC', tracking: { number: X, addressKey: 'k', ref: 'Qimati1' } }, SEEDED.toISOString(), 'PACK', { held_at: '2026-12-07T11:20:00Z' })
    pw.state.pages.get('seedpageQimati1')!.booked_number = X
    pw.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'proven', at: ms('2026-12-07T11:40:00Z'), by: 'pickup_completed' } as Picked]))
    pw.state.now = new Date('2026-12-07T12:10:00Z')
    await pw.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'order-watch' })
    expect(await printSlips('staff', null, pw.deps)).toMatchObject({ printed: 0, batchId: null })
    const pages: PageFact[] = pw.pagesOf(1).filter(p => p.printed_at).map(p => ({ order_id: p.order_id, booked_number: p.booked_number, batch_id: p.batch_id, printed_at: p.printed_at! }))
    expect(pages).toContainEqual({ order_id: gid(1), booked_number: null, batch_id: null, printed_at: '2026-12-07T12:10:00.000Z' })
    expect(latePage(pages, X, [{ id: gid(1), name: 'Qimati1', printed: SEEDED.toISOString() }], { at: ms('2026-12-07T11:40:00Z'), by: 'pickup_completed' }, 'DTDC')).toBeNull()
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, pages })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, skipped: 0 })
  })
})

describe('the carrying order\'s own pages', () => {
  it('items added on a page printed after its slip, less than 2 hours before the pickup scan: alert; 2 hours or more before: it goes', async () => {
    const make = (printed: string) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, pages: [page(1, PRINTED, 'b1', X), page(1, printed, 'b2')] })
    const late = make('2026-12-07T10:00:00Z') // 15:30 IST, pickup_completed 17:24
    expect(await autoFulfil(NOW, late.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
    expect([...late.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:late_page`, lines: [expect.stringMatching(/^Why: Qimati1's page printed at .*less than 2 hours before DTDC's pickup scan .*its pieces may not be in the parcel\.$/), 'Check whether Qimati1\'s pieces are still here. If they are, put it on hold, then type the number at the scan in Dispatch.'] })
    expect(await autoFulfil(NOW, make('2026-12-07T09:54:00Z').deps)).toMatchObject({ fulfilled: 1 }) // exactly 2 hours before
  })
  it('the 10 Dec pattern: hand-over 16:10, a page 16:20, the first proof booked_at_hub at 19:25 (no pickup scan): alert, not fulfil', async () => {
    // X1011864978: DTDC never sent pickup_completed; its hub inscan came 3 h after the hand-over. A first proof that is not a
    // pickup scan counts back 4 hours, so a page printed after the parcel left is caught.
    const hubFirst = trail(...BOOKED, ['booked_at_hub', '2026-12-07T13:55:00Z'])
    const make = (printed: string) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: hubFirst }, pages: [page(1, PRINTED, 'b1', X), page(1, printed, 'b7')] })
    const s = make('2026-12-07T10:50:00Z')
    expect(await autoFulfil(new Date('2026-12-07T14:00:00Z'), s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 }) // the 19:30 IST run
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:late_page`, lines: [expect.stringMatching(/^Why: Qimati1's page printed at .*less than 4 hours before DTDC's first scan at /), expect.any(String)] })
    expect(s.w.fulfil).not.toHaveBeenCalled()
    expect(await autoFulfil(new Date('2026-12-07T14:00:00Z'), make('2026-12-07T09:55:00Z').deps)).toMatchObject({ fulfilled: 1 }) // 4 hours or more before
  })
})

describe('the run itself', () => {
  it('Shopify does not confirm: one alert, and the next run finishes it', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    s.w.behaviour.fulfil = 'fails'
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:failed`, lines: [expect.stringMatching(/^Why: 0 of 1 order fulfilled .* Qimati1: Shopify timed out/), TYPE_BOX] })
    s.w.behaviour.fulfil = 'lands'
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1 })
    expect(s.w.rows).toMatchObject([{ status: 'fulfilled' }])
  })
  it('stops starting parcels when the run\'s time is used up; the rest keep their state and go at the next run', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: X2 })], trails: { [X]: PICKED, [X2]: PICKED } })
    s.deps.clock = () => (s.w.fulfil.mock.calls.length ? RUN_MS : 0)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, later: 1 })
    expect(s.last()[X2]).toMatchObject({ decision: 'wait', proof: { by: 'pickup_completed' } })
    s.deps.clock = () => 0
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1 })
    expect(s.w.fulfil).toHaveBeenCalledTimes(2)
  })
  it('reads and decides 20 parcels at a time: the first proven parcels go before the 21st trail is read', async () => {
    const ns = Array.from({ length: 21 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_000 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), trails: Object.fromEntries(ns.map(n => [number(n), PICKED])) })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 21 })
    const reads = vi.mocked(s.deps.trails.DTDC!).mock
    expect(reads.calls[20]).toEqual([[number(21)]])
    expect(Math.min(...s.w.fulfil.mock.invocationCallOrder)).toBeLessThan(reads.invocationCallOrder[20])
  })
  it('reads the longest unread first (never read: oldest booking first): with more parcels than one run can read, none is starved', async () => {
    // 45 parcels, a run that has time for 20 reads; Qimati1 booked first, Qimati45 last.
    const ns = Array.from({ length: 45 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_200 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), trails: Object.fromEntries(ns.map(n => [number(n), WAITING])), pages: ns.map(n => page(n, new Date(ms(PRINTED) + n * 60_000).toISOString(), 'b1', number(n))) })
    const read = s.deps.trails.DTDC!, asked: string[][] = []
    s.deps.trails.DTDC = async numbers => { asked.at(-1)!.push(...numbers); return read(numbers) }
    s.deps.clock = () => (asked.at(-1)!.length >= 20 ? RUN_MS : 0)
    for (const minutes of [0, 10, 20]) { asked.push([]); await autoFulfil(new Date(NOW.getTime() + minutes * 60_000), s.deps) }
    expect(asked.map(run => run.length)).toEqual([20, 20, 20])
    expect(asked[0]).toEqual(ns.slice(0, 20).map(number)) // never read: the oldest bookings first
    expect(asked[1]).toEqual(ns.slice(20, 40).map(number)) // then the ones not read yet, before any read again
    expect(asked[2]).toEqual([...ns.slice(40), ...ns.slice(0, 15)].map(number)) // the last five, then the longest unread
    expect(new Set(asked.flat()).size).toBe(45)
  })
  it('a read that fails for one parcel decides nothing for it and never stops the others', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2)], slips: [slip(1, { number: X }), slip(2, { number: X2 })], trails: { [X]: PICKED, [X2]: PICKED } })
    const real = s.w.deps.readOrder
    s.w.deps.readOrder = async id => { if (id === gid(1)) throw new Error('Shopify is down'); return real(id) }
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ errors: 1, fulfilled: 1 })
    expect(s.w.calls).toEqual(['fulfil fo2']); expect(s.alertCalls).toEqual([])
    expect(s.last()[X]).toMatchObject({ decision: 'error', errors: 1 })
  })
  it('a parcel that errors on 3 runs in a row: one alert of its own that sends staff to the owner; shadow alerts nobody', async () => {
    // Review probe P3: Shopify no longer returns the order.
    const failing = (mode: AutoMode) => {
      const s = setup({ mode, orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
      const real = s.w.deps.readOrder
      s.w.deps.readOrder = async id => { if (id === gid(1)) throw new OrderUnavailableError(); return real(id) }
      return s
    }
    const s = failing('on')
    for (const errors of [1, 2]) {
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ errors: 1, alerts: { raised: 0 } })
      expect(s.last()[X]).toMatchObject({ decision: 'error', errors })
    }
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ errors: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:errors`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`, lines: [expect.stringMatching(/^Why: Loupe could not check it on 3 runs in a row: This order is unavailable/), OWNER] }])
    expect(s.last()[X]).toMatchObject({ decision: 'error', errors: 3 })
    await autoFulfil(NOW, s.deps)
    expect(s.raised.size).toBe(1); expect(s.named('auto.skipped').map(e => e.detail.reason)).toEqual(['errors'])
    expect(s.w.fulfil).not.toHaveBeenCalled()
    const quiet = failing('shadow')
    for (let run = 0; run < 4; run++) await autoFulfil(NOW, quiet.deps)
    expect(quiet.alertCalls).toEqual([]); expect(quiet.named('auto.skipped').map(e => e.detail.reason)).toEqual(['errors'])
  })
  it('a courier that answers nothing: one alert a day, DTDC after 16:35 with 10 or more numbers, Delhivery after 12:00 with 3 or more', async () => {
    const dtdc = (count: number) => setup({ orders: Array.from({ length: count }, (_, i) => shopOrder(i + 1)), slips: Array.from({ length: count }, (_, i) => slip(i + 1, { number: `X${1_000_000_100 + i}` })), trails: {} })
    const ten = dtdc(10)
    expect(await autoFulfil(new Date('2026-12-07T11:30:00Z'), ten.deps)).toMatchObject({ unread: 10, alerts: { raised: 1 } }) // 17:00 IST
    expect([...ten.raised.values()]).toEqual([{ kind: 'left_without_scan', key: 'left_without_scan:auto:unread:DTDC:2026-12-07', orders: [],
      headline: 'DTDC\'s tracking could not be read: 0 of 10 numbers answered.', lines: ['Its parcels are not fulfilled from the courier\'s scan while this lasts.', 'Fulfil the parcels that left at the scan in Dispatch (Type box).'] }])
    expect(await autoFulfil(new Date('2026-12-07T12:00:00Z'), ten.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } })
    const nine = dtdc(9)
    expect(await autoFulfil(new Date('2026-12-07T11:30:00Z'), nine.deps)).toMatchObject({ alerts: { raised: 0 } })
    const waybills = (count: number) => setup({ orders: Array.from({ length: count }, (_, i) => shopOrder(i + 1)), slips: Array.from({ length: count }, (_, i) => slip(i + 1, { number: String(53_190_000_000_100 + i), courier: 'Delhivery' }, [], 'Delhivery')), trails: {} })
    const three = waybills(3)
    expect(await autoFulfil(new Date('2026-12-07T06:15:00Z'), three.deps)).toMatchObject({ alerts: { raised: 0 } }) // 11:45 IST
    expect(await autoFulfil(new Date('2026-12-07T07:00:00Z'), three.deps)).toMatchObject({ alerts: { raised: 1 } }) // 12:30 IST
    expect([...three.raised.keys()]).toEqual(['left_without_scan:auto:unread:Delhivery:2026-12-07'])
    expect(await autoFulfil(new Date('2026-12-07T07:00:00Z'), waybills(2).deps)).toMatchObject({ alerts: { raised: 0 } })
    // Shadow alerts nothing.
    const quiet = dtdc(10); quiet.deps.mode = 'shadow'
    expect(await autoFulfil(new Date('2026-12-07T11:30:00Z'), quiet.deps)).toMatchObject({ alerts: { raised: 0 } }); expect(quiet.alertCalls).toEqual([])
  })
  it('the live engine handed to a fulfilment can never lift a hold or change a re-send', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    await expect(courierScan(w.deps).releaseHolds([{ fulfillmentOrderId: 'fo1', holdIds: ['h1'] }])).rejects.toThrow(/never lifts a hold/)
    await expect(courierScan(w.deps).updateTracking({ fulfillmentId: 'f1', company: 'DTDC', number: X })).rejects.toThrow(/never changes a re-send/)
    expect(w.releaseHolds).not.toHaveBeenCalled(); expect(w.updateTracking).not.toHaveBeenCalled()
  })
  it('the read-only run of the engine writes nothing anywhere, and tells what it would have done', async () => {
    const plain = world([shopOrder(1)], [slip(1, { number: X })])
    expect(await dryScan(X, plain.deps)).toMatchObject({ wrote: 'send' })
    const partners = world([shopOrder(2), shopOrder(1)], [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)])
    const answer = await dryScan(X, partners.deps)
    expect(answer).toMatchObject({ wrote: null, outcome: { title: 'Confirm', confirm: { lines: [{ orderId: gid(2), kind: 'fulfil' }, { orderId: gid(1), kind: 'fulfil' }] } } })
    for (const w of [plain, partners]) expect([w.parcels, w.rows, w.events, w.fulfil.mock.calls, w.releaseHolds.mock.calls]).toEqual([[], [], [], [], []])
  })
})

describe('the rules, one by one', () => {
  const parcel = (more: Partial<AutoParcel> = {}): AutoParcel => ({ number: X, courier: 'DTDC', read: 'DTDC', mismatch: false, boxes: [], order: 1, orderId: gid(1), orders: [1], printed: PRINTED, ...more })
  const booked = new Map([[X, ms(PRINTED)]])
  it('beforeScan: read and proven, or why not', () => {
    const at = ms('2026-12-07T11:54:00Z')
    expect(beforeScan(parcel(), new Map(), booked)).toEqual({ kind: 'wait' })
    expect(beforeScan(parcel(), new Map([[X, WAITING]]), booked)).toEqual({ kind: 'wait' })
    expect(beforeScan(parcel(), new Map([[X, PICKED]]), booked)).toEqual({ kind: 'scan', at, by: 'pickup_completed' })
    expect(beforeScan(parcel({ number: W, read: 'Delhivery', courier: 'Delhivery' }), new Map([[W, { status: 'RT', events: DLV_PICKED.events }]]), booked)).toMatchObject({ kind: 'alert', reason: 'returned' })
    expect(beforeScan(parcel({ number: W, read: 'Delhivery', courier: 'Delhivery' }), new Map([[W, { status: 'CN', events: [] }]]), booked)).toMatchObject({ kind: 'alert', reason: 'cancelled' })
    expect(beforeScan(parcel(), new Map([[X, trail(...BOOKED, ['pickup_rescheduled', '2026-12-07T11:00:00Z'])]]), booked)).toEqual({ kind: 'wait', unknown: ['pickup_rescheduled'] })
    expect(beforeScan(parcel(), new Map([[X, trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z'], ['manifest_at_hub', '2026-12-07T11:58:00Z'])]]), booked)).toEqual({ kind: 'wait', unknown: ['manifest_at_hub'] })
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED]]), booked)).toEqual({ kind: 'wait' }) // the second box not read
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, WAITING]]), booked)).toEqual({ kind: 'wait', partial: true })
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, PICKED]]), booked)).toEqual({ kind: 'scan', at, by: 'pickup_completed' })
    expect(beforeScan(parcel({ mismatch: true, courier: 'Delhivery' }), new Map([[X, PICKED]]), booked)).toMatchObject({ kind: 'alert', reason: 'courier_mismatch', at, by: 'pickup_completed' })
    // No booking page (a slip before the print queue): the slip row's own print stands in.
    expect(beforeScan(parcel({ printed: '2026-12-07T11:55:00Z' }), new Map([[X, PICKED]]), new Map())).toMatchObject({ kind: 'alert', reason: 'early_proof' })
  })
  it('plainOf: only a direct fulfilment or a confirm of In progress partners is plain', () => {
    const carrying = { id: gid(1), name: 'Qimati1' }
    const card = (title: string, confirm?: DryAnswer['outcome']['confirm'], lines: DryAnswer['outcome']['lines'] = []): DryAnswer['outcome'] => ({ tone: 'amber', title, say: `${title} said.`, number: X, order: 'Qimati1', lines, fulfilled: 0, ...(confirm ? { confirm } : {}) })
    const confirmOf = (...kinds: [number, string][]) => ({ outcome: card('Confirm', { number: X, lines: kinds.map(([n, kind]) => ({ orderId: gid(n), kind: kind as never })) }, kinds.map(([n]) => ({ orderName: `Qimati${n}`, tone: 'plain' as const, say: `Qimati${n} line.` }))), wrote: null })
    expect(plainOf({ outcome: card('Stop'), wrote: 'send' }, carrying)).toEqual({ kind: 'fulfil', send: [carrying] })
    expect(plainOf({ outcome: card('Not finished'), wrote: 'update' }, carrying)).toMatchObject({ kind: 'alert', reason: 'resent' })
    expect(plainOf({ outcome: card('Stop'), wrote: 'release' }, carrying)).toMatchObject({ kind: 'alert', reason: 'partner' })
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'fulfil']), carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(2), name: 'Qimati2' }, { id: gid(1), name: 'Qimati1' }], confirm: { number: X } })
    expect(plainOf(confirmOf([2, 'already'], [1, 'fulfil']), carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(1), name: 'Qimati1' }] })
    for (const kind of ['release', 'lifted', 'out', 'skip']) expect(plainOf(confirmOf([2, 'fulfil'], [1, kind]), carrying)).toMatchObject({ kind: 'alert', reason: 'partner' })
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'skip']), carrying)).toMatchObject({ say: 'Qimati1: Qimati1 line.' })
    expect(plainOf(confirmOf([2, 'already'], [1, 'already']), carrying)).toEqual({ kind: 'done' })
    expect(plainOf({ outcome: card('Already fulfilled'), wrote: null }, carrying)).toEqual({ kind: 'done' })
    for (const title of ['Stop', 'Not a Loupe number', 'Send as usual']) expect(plainOf({ outcome: card(title), wrote: null }, carrying)).toEqual({ kind: 'alert', reason: 'stop', say: `${title} said.` })
  })
  it('latePage: a page in another, later print than the booking, under 2 hours before a pickup scan or 4 hours before a later first scan', () => {
    const at = ms('2026-12-07T11:54:00Z'), proof = { at, by: 'pickup_completed' }, send = [{ id: gid(1), name: 'Qimati1', printed: PRINTED }]
    const booking = page(2, PRINTED, 'b1', X), said = (found: ReturnType<typeof latePage>) => found?.say ?? null
    expect(latePage([booking, page(1, PRINTED, 'b1')], X, send, proof, 'DTDC')).toBeNull()
    expect(latePage([booking, page(1, '2026-12-07T11:00:00Z', 'b1')], X, send, proof, 'DTDC')).toBeNull() // the same print
    expect(latePage([booking, page(1, '2026-12-07T11:00:00Z', 'b2')], X, send, proof, 'DTDC')).toMatchObject({ name: 'Qimati1', say: expect.stringMatching(/^Qimati1's page printed at .*less than 2 hours before DTDC's pickup scan/) })
    expect(latePage([booking, page(1, '2026-12-07T11:00:00Z', null)], X, send, proof, 'DTDC')).toBeNull() // a quiet page: no paper
    expect(latePage([booking, page(1, '2026-12-07T09:55:00Z', 'b2')], X, send, proof, 'DTDC')).not.toBeNull()
    expect(latePage([booking, page(1, '2026-12-07T09:54:00Z', 'b2')], X, send, proof, 'DTDC')).toBeNull() // 2 hours before
    expect(latePage([page(1, '2026-12-07T04:00:00Z', 'b0'), booking], X, send, proof, 'DTDC')).toBeNull() // printed before the booking
    expect(said(latePage([booking], X, [{ ...send[0], printed: null }], proof, 'DTDC'))).toBe('Loupe cannot tell when Qimati1\'s slip printed.')
    expect(said(latePage([], X, [{ ...send[0], printed: '2026-12-07T11:30:00Z' }], proof, 'DTDC'))).toMatch(/^Qimati1's page printed at/) // before the print queue: its row
    // Delhivery's pickup scan counts 2 hours; a first proof that is a later scan (DTDC's hub inscan, Delhivery's origin centre) 4.
    expect(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, send, { at, by: 'UD:X-PPOM' }, 'Delhivery')).toBeNull()
    for (const by of ['booked_at_hub', 'intransittohub', 'UD:X-PIOM']) {
      expect(said(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, send, { at, by }, 'DTDC'))).toMatch(/less than 4 hours before DTDC's first scan/)
      expect(latePage([booking, page(1, '2026-12-07T07:54:00Z', 'b2')], X, send, { at, by }, 'DTDC')).toBeNull()
    }
  })
  it('parcelsOf: the live numbers unsettled rows wait on, read by their shape; never a D number or a cancelled one', () => {
    const row = (r: SlipPrintRow, settled = false): MorningSlip => ({ order_id: r.order_id, order_number: r.order_number, strip: r.strip, printed_at: r.printed_at, window_day: null, settled_at: settled ? PRINTED : null })
    const found = parcelsOf([
      row(slip(2, { number: X }, [[5, 'HOLD']]), true), row(rider(1, 2, X)), // carried earlier, a rider still open
      row(slip(3, { number: 'D1017550054' })), row(slip(4, { number: '', cancelled: [X2] })),
      row(slip(6, { number: W, courier: 'Delhivery', boxes: [{ number: '53190000000018' }] }, [], 'Delhivery')),
      row(slip(7, { number: 'X1000000007' }), true), row(slip(8, { number: 'X1000000008', courier: 'Delhivery' })),
      row(slip(9, { number: X })), // a second slip on X
      row(slip(10, { number: 'X1000000010', cancelled: ['X1000000010'] })), // its own number cancelled, the slip not yet rewritten
      row(slip(11, { number: 'X1000000011', boxes: [{ number: 'X1000000012' }], cancelled: ['X1000000012'] })), // a cancelled box
    ])
    expect(found.map(p => [p.number, p.read, p.mismatch, p.order, p.orders, p.boxes])).toEqual([
      [X, 'DTDC', false, 2, [1, 2, 5], []], [W, 'Delhivery', false, 6, [6], ['53190000000018']], ['X1000000008', 'DTDC', true, 8, [8], []],
      ['X1000000011', 'DTDC', false, 11, [11], []],
    ])
  })
})

describe('the 09:00 morning check and this job (review 6)', () => {
  it('reads this job\'s alert keys as orders already told, so no order is alerted twice', () => {
    const told = toldOrders([
      { kind: 'left_without_scan', key: `left_without_scan:auto:10321:${X}:stop`, orders: [10321, 10322] },
      { kind: 'left_without_scan', key: 'left_without_scan:auto:unread:DTDC:2026-12-07', orders: [] },
      { kind: 'left_without_scan', key: 'left_without_scan:auto:type:DTDC:manifest_at_hub:2026-12-07', orders: [10400] },
      { kind: 'left_without_scan', key: 'left_without_scan:morning:2026-12-07:9', orders: [9] },
      { kind: 'left_without_scan', key: 'left_without_scan:7', orders: [7, 8] },
    ], 'left_without_scan')
    expect([...told].sort((a, b) => a - b)).toEqual([7, 9, 10321, 10322, 10400])
    expect(digests('left_without_scan', '2026-12-08', [{ courier: 'DTDC', number: X, orders: [10321] }, { courier: 'DTDC', number: X2, orders: [10500] }], told).map(alert => alert.orders)).toEqual([[10500]])
  })
})
