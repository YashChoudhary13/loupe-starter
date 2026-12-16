import { describe, expect, it, vi } from 'vitest'
import { dtdcTrails, type Trail } from '@/lib/couriers/proof'
import { ACTOR, autoFulfil, beforeScan, bookedTimes, courierScan, dryScan, latePage, LEAVES_FROM, leftFrom, parcelsOf, plainOf, RUN_MS, type AutoMode, type AutoParcel, type DryAnswer, type PageFact } from '@/lib/dispatch/auto'
import { OrderUnavailableError } from '@/lib/dispatch/types'
import { digests, toldOrders, type MorningSlip } from '@/lib/flow/morning'
import type { SlipPrintRow } from '@/lib/slips/types'
import { BOOKED, DLV_PICKED, ms, NOW, OWNER, page, PICKED, PRINTED, setup, trail, W, WAITING } from './helpers/auto-world'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { JOBS } from '../scripts/lib/cron-jobs'
import { X, X2 } from './helpers/scan-case'

// D217: fulfilment from the courier's scan. Every fulfilment goes through the real scan engine (scanParcel) over the
// in-memory Dispatch, slips and Shopify of the scan tests; only the couriers' trails and the job's store are fakes here.
// Clubs, boxes and the late-hold guard's marks: dispatch-auto-clubs.test.ts.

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
  it('shadow, the trial: a parcel staff fulfilled (its row settled today) is still read once; the job records what its own checks say', async () => {
    const sent = shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo1', status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    const s = setup({ mode: 'shadow', orders: [sent], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, settled: [1] })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ parcels: 1, done: 1, wouldFulfil: 0 })
    expect(s.named('auto.after_staff').map(e => e.detail)).toEqual([{ number: X, courier: 'DTDC', orders: [1], proof: { at: '2026-12-07T11:54:00.000Z', by: 'pickup_completed' }, verdict: 'send', say: null }])
    expect(s.last()[X]).toMatchObject({ decision: 'done', verdict: 'send' })
    const reads = vi.mocked(s.deps.trails.DTDC!).mock.calls.length
    await autoFulfil(NOW, s.deps)
    expect(vi.mocked(s.deps.trails.DTDC!).mock.calls.length).toBe(reads); expect(s.named('auto.after_staff')).toHaveLength(1); expect(s.last()[X]).toMatchObject({ verdict: 'send' })
    // Its hold mark still pending (the partner's failure 1, sent by staff): the job would have refused it.
    const marked = setup({ mode: 'shadow', orders: [sent], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, settled: [1] })
    marked.deps.guard = async () => ({ held: [gid(1)], kept: [] })
    await autoFulfil(NOW, marked.deps)
    expect(marked.named('auto.after_staff')[0].detail).toMatchObject({ verdict: 'held' }); expect(marked.alertCalls).toEqual([])
    // On, a settled row is not read at all.
    expect(await autoFulfil(NOW, setup({ orders: [sent], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, settled: [1] }).deps)).toMatchObject({ parcels: 0 })
  })
  it('shadow, the trial: a club staff sent judged "send" only if every member went with this number; else "partner" (re-check 4, trial defect 1)', async () => {
    const sent = (n: number) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `fo${n}`, status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    // The reviewer's probe: Qimati1's address differs, the live job sends nothing, staff sent Qimati2 alone.
    const other = { ...shopOrder(1).shippingAddress!, address1: '9 Johari Bazaar' }
    const alone = setup({ mode: 'shadow', orders: [sent(2), shopOrder(1, 'IN_PROGRESS', { shippingAddress: other })], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED }, settled: [2] })
    await autoFulfil(NOW, alone.deps)
    expect(alone.named('auto.after_staff').map(e => [e.detail.verdict, e.detail.say])).toEqual([['partner', `Qimati1 is not fulfilled with ${X}.`]])
    // Both sent, but Qimati1 was on hold when the slip printed (R7.8): the live job leaves that to a person.
    const travelled = setup({ mode: 'shadow', orders: [sent(2), sent(1)], slips: [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)], trails: { [X]: PICKED }, settled: [1, 2] })
    await autoFulfil(NOW, travelled.deps)
    expect(travelled.named('auto.after_staff').map(e => [e.detail.verdict, e.detail.say])).toEqual([['partner', 'Qimati1 was on hold when the slip printed; only a person sends it with this parcel.']])
    // Every member sent with this number: "send".
    const both = setup({ mode: 'shadow', orders: [sent(2), sent(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED }, settled: [1, 2] })
    await autoFulfil(NOW, both.deps)
    expect(both.named('auto.after_staff').map(e => e.detail.verdict)).toEqual(['send'])
  })
  it('shadow, the trial: a parcel staff sent with a page after the parcel could have left is judged "late_page"', async () => {
    const sent = shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: 'fo1', status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    const s = setup({ mode: 'shadow', orders: [sent], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, settled: [1], pages: [page(1, PRINTED, 'b1', X), page(1, '2026-12-07T10:00:00Z', 'b2')] })
    await autoFulfil(NOW, s.deps)
    expect(s.named('auto.after_staff').map(e => [e.detail.verdict, e.detail.say])).toEqual([['late_page', 'Qimati1\'s page printed at 7 Dec, 03:30 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.']])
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
    expect(s.last()[X]).toMatchObject({ decision: 'unread' }); expect(s.last()[X].askedAt).toBeUndefined() // asked, never answered: still read first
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
  it('the carrying order is on hold, a hold after its slip printed: one alert asks whether its pieces went, kept once across runs', async () => {
    const s = setup({ orders: [shopOrder(1, 'ON_HOLD')], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, alerts: { raised: 1 } })
    expect(alerted(s)).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:held`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`, lines: ['Why: Qimati1 is on hold (on hold in Shopify).', 'Check whether Qimati1\'s pieces went in the parcel. Ask the owner.'] }])
    expect(s.w.fulfil).not.toHaveBeenCalled(); expect(s.w.releaseHolds).not.toHaveBeenCalled(); expect(s.w.events).toEqual([])
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } })
    expect(s.named('auto.skipped')).toHaveLength(1)
    expect(s.named('auto.skipped')[0].detail).toMatchObject({ reason: 'held', number: X, proof: { by: 'pickup_completed' } })
  })
  it('shadow: the same decision is recorded, and nobody is alerted', async () => {
    const s = setup({ mode: 'shadow', orders: [shopOrder(1, 'ON_HOLD')], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    await autoFulfil(NOW, s.deps)
    expect(s.named('auto.skipped').map(e => e.detail.reason)).toEqual(['held']); expect(s.alertCalls).toEqual([])
  })
  it('the carrying order is not paid any more: the engine\'s stop, in its own words', async () => {
    const s = setup({ orders: [shopOrder(1, 'IN_PROGRESS', { financialStatus: 'PARTIALLY_PAID' })], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
    expect(alerted(s)).toMatchObject([{ key: `left_without_scan:auto:1:${X}:stop`, lines: ['Why: Qimati1 is not paid (partially paid). Do not send this parcel.'] }])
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
  it('the partner\'s round 5, reused number: one live slip, yesterday\'s booking and proof, today\'s booking of the same number: never sent on yesterday\'s proof', async () => {
    const today = { ...slip(2, { number: X }), printed_at: '2026-12-08T05:00:00Z' } // 10:30 IST on the 8th
    const yesterday = page(1, PRINTED, 'b0', X), rebooked = page(2, '2026-12-08T05:00:00Z', 'b1', X)
    for (const pages of [[yesterday, rebooked], [rebooked, yesterday]]) {
      const s = setup({ orders: [shopOrder(2)], slips: [today], trails: { [X]: PICKED }, pages }) // PICKED: the 7th, 17:24
      expect(await autoFulfil(new Date('2026-12-08T12:00:00Z'), s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:2:${X}:early_proof`, orders: [2], headline: `DTDC's tracking of ${X} needs a look; Qimati2 was not fulfilled.`,
        lines: [`Why: DTDC's pickup scan of ${X} (7 Dec, 05:24 pm) is older than Loupe's booking of it.`, OWNER] }])
    }
    expect(bookedTimes([yesterday, rebooked])).toEqual(new Map([[X, '2026-12-08T05:00:00Z']])) // the store's choice: the latest booking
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

describe('the carrying order\'s own pages', () => {
  it('a single parcel too: items added on a page printed after 15:00, when DTDC could have taken it, are never sent, however long before the scan (partner round 4, failure 2)', async () => {
    const make = (printed: string) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['pickup_completed', '2026-12-07T13:20:00Z']) }, pages: [page(1, PRINTED, 'b1', X), page(1, printed, 'b2')] })
    const late = make('2026-12-07T09:40:00Z') // 15:10 IST; the pickup scan at 18:50, 3 h 40 later
    expect(await autoFulfil(new Date('2026-12-07T13:30:00Z'), late.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
    expect([...late.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:late_page`, lines: ['Why: Qimati1\'s page printed at 7 Dec, 03:10 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.', 'Check whether Qimati1\'s pieces are still here. If they are, put it on hold, then type the number at the scan in Dispatch.'] })
    expect(await autoFulfil(new Date('2026-12-07T13:30:00Z'), make('2026-12-07T09:20:00Z').deps)).toMatchObject({ fulfilled: 1 }) // 14:50, before the van could come
  })
  it('before 15:00, a page under 2 hours before an early pickup scan: alert; 2 hours or more before: it goes', async () => {
    const make = (printed: string) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: trail(...BOOKED, ['pickup_completed', '2026-12-07T10:24:00Z']) }, pages: [page(1, PRINTED, 'b1', X), page(1, printed, 'b2')] })
    const late = make('2026-12-07T08:30:00Z') // 14:00 IST, pickup_completed 15:54
    expect(await autoFulfil(NOW, late.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
    expect([...late.raised.values()][0]).toMatchObject({ lines: [expect.stringMatching(/^Why: Qimati1's page printed at 7 Dec, 02:00 pm, less than 2 hours before DTDC's pickup scan at 7 Dec, 03:54 pm; /), expect.any(String)] })
    expect(await autoFulfil(NOW, make('2026-12-07T08:24:00Z').deps)).toMatchObject({ fulfilled: 1 }) // exactly 2 hours before
  })
  it('the 10 Dec pattern: hand-over 16:10, a page 16:20, the first proof booked_at_hub at 19:25 (no pickup scan): alert, not fulfil', async () => {
    // X1011864978: DTDC never sent pickup_completed; its hub inscan came 3 h after the hand-over.
    const hubFirst = trail(...BOOKED, ['booked_at_hub', '2026-12-07T13:55:00Z'])
    const make = (printed: string) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: hubFirst }, pages: [page(1, PRINTED, 'b1', X), page(1, printed, 'b7')] })
    const s = make('2026-12-07T10:50:00Z')
    expect(await autoFulfil(new Date('2026-12-07T14:00:00Z'), s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 }) // the 19:30 IST run
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:late_page`, lines: [expect.stringMatching(/^Why: Qimati1's page printed at 7 Dec, 04:20 pm, after the parcel could have left/), expect.any(String)] })
    expect(s.w.fulfil).not.toHaveBeenCalled()
    expect(await autoFulfil(new Date('2026-12-07T14:00:00Z'), make('2026-12-07T09:20:00Z').deps)).toMatchObject({ fulfilled: 1 }) // 14:50, more than 4 hours before
  })
  it('a page of the parcel still waiting to print (a red page that waits for the courier\'s status, an address page): never automatic', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED }, pages: [page(1, PRINTED, 'b1', X), page(1, null, null, null, 'red')] })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect([...s.raised.values()][0].lines).toEqual(['Why: Qimati1 has a page waiting to print; its pieces may not be in the parcel.', 'Check whether Qimati1\'s pieces are still here. If they are, put it on hold, then type the number at the scan in Dispatch.'])
  })
})

describe('the run itself', () => {
  it('Shopify does not confirm: one alert, and the next run finishes it', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    s.w.behaviour.fulfil = 'fails'
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:failed`, lines: [expect.stringMatching(/^Why: 0 of 1 order fulfilled .* Qimati1: Shopify timed out/), OWNER] })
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
  it('a slow courier: only a number it answered counts as read, so the run that stops part way never misses the same numbers for ever (partner round 4, failure 7)', async () => {
    // 20 parcels in one batch; each DTDC call takes a run's time over 18, so a run reads 18 and stops. Four runs.
    const ns = Array.from({ length: 20 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_300 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), trails: Object.fromEntries(ns.map(n => [number(n), WAITING])), pages: ns.map(n => page(n, new Date(ms(PRINTED) + n * 60_000).toISOString(), 'b1', number(n))) })
    let t = 0
    const read = s.deps.trails.DTDC!, answered: string[][] = []
    s.deps.clock = () => t
    s.deps.trails.DTDC = async numbers => { t += RUN_MS / 18; return read(numbers) }
    for (const run of [0, 1, 2, 3]) {
      const at = new Date(NOW.getTime() + run * 600_000)
      await autoFulfil(at, s.deps)
      answered.push(ns.map(number).filter(n => s.last()[n].askedAt === at.toISOString()))
    }
    expect(answered.map(run => run.length)).toEqual([18, 18, 18, 18])
    const missed = answered.map(run => ns.map(number).filter(n => !run.includes(n)))
    expect(missed[0]).toEqual([number(19), number(20)])
    for (let run = 1; run < 4; run++) expect(missed[run].some(n => missed[run - 1].includes(n))).toBe(false) // never the same twice running
    expect(s.last()[number(19)]).toMatchObject({ decision: 'wait' }) // read at the second run
  })
  it('the partner\'s round 5, failure 7: four runs whose every call times out reach all 26 parcels in turn, never the same first 18 (reads ordered by the last attempt)', async () => {
    const ns = Array.from({ length: 26 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_400 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), pages: ns.map(n => page(n, new Date(ms(PRINTED) + n * 60_000).toISOString(), 'b1', number(n))) })
    let t = 0
    const tried: string[][] = []
    s.deps.clock = () => t
    s.deps.trails.DTDC = async numbers => { tried.at(-1)!.push(...numbers); t += RUN_MS / 18; return new Map() } // each call times out: no answer
    for (const run of [0, 1, 2, 3]) { tried.push([]); await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps) }
    expect(tried.map(run => new Set(run).size)).toEqual([18, 18, 18, 18])
    expect(new Set(tried[0])).toEqual(new Set(ns.slice(0, 18).map(number)))
    expect(new Set(tried[1])).toEqual(new Set([...ns.slice(18), ...ns.slice(0, 10)].map(number))) // never tried first, then the longest since a try
    expect(new Set([...tried[0], ...tried[1]]).size).toBe(26)
    for (const n of ns) expect(tried.filter(run => run.includes(number(n))).length).toBeGreaterThanOrEqual(2) // every number tried in turn
    expect(s.last()[number(1)]).toMatchObject({ decision: 'unread' }); expect(s.last()[number(1)].askedAt).toBeUndefined() // never answered
  })
  it('a number its courier never answers on 3 runs in a row, while it answers others: the existing "could not be read" alert, once a day', async () => {
    const s = setup({ orders: [1, 2, 3].map(n => shopOrder(n)), slips: [slip(1, { number: X }), slip(2, { number: X2 }), slip(3, { number: 'X1000000003' })], trails: { [X]: WAITING, [X2]: WAITING } })
    for (const run of [0, 1]) expect(await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)).toMatchObject({ alerts: { raised: 0 } })
    expect(s.last()['X1000000003']).toMatchObject({ decision: 'unread', unread: 2 })
    expect(await autoFulfil(new Date(NOW.getTime() + 1_200_000), s.deps)).toMatchObject({ alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: 'left_without_scan:auto:unread:DTDC:2026-12-07', orders: [3], headline: 'DTDC\'s tracking of 1 number could not be read on 3 runs in a row.',
      lines: ['X1000000003.', 'Its parcels are not fulfilled from the courier\'s scan while this lasts.', OWNER] }])
    expect(await autoFulfil(new Date(NOW.getTime() + 1_800_000), s.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } })
  })
  it('the partner\'s round 5: a box never read at all beside a proven main gets the 4-hour alert too', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: PICKED } }) // X2: never an answer
    expect(await autoFulfil(new Date('2026-12-07T15:30:00Z'), s.deps)).toMatchObject({ waiting: 1, alerts: { raised: 0 } }) // 21:00, 3 h 36 after
    expect(s.last()[X]).toMatchObject({ decision: 'wait', boxes: [X2] })
    expect(await autoFulfil(new Date('2026-12-08T03:20:00Z'), s.deps)).toMatchObject({ alerts: { raised: 1 } }) // 08:50
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:box_waits`, headline: 'One box of Qimati1 is with DTDC, the other is not.', lines: [`${X2}: no scan; ${X}: scanned at 7 Dec, 05:24 pm.`, 'Nothing is fulfilled.', OWNER] })
  })
  it('one box with the courier and the other not, 4 hours after the first box\'s scan: one alert to the owner and the team; a line at 21:05; never in shadow', async () => {
    const make = (first: Trail, mode: AutoMode = 'on') => {
      const s = setup({ mode, orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: first, [X2]: WAITING } })
      s.deps.team = vi.fn(async () => undefined)
      return s
    }
    const told = [{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:box_waits`, orders: [1], headline: 'One box of Qimati1 is with DTDC, the other is not.',
      lines: [`${X2}: no scan; ${X}: scanned at 7 Dec, 05:24 pm.`, 'Nothing is fulfilled.', OWNER] }]
    const s = make(PICKED) // the first box scanned 17:24
    for (const at of ['2026-12-07T12:00:00Z', '2026-12-07T15:30:00Z']) expect(await autoFulfil(new Date(at), s.deps)).toMatchObject({ waiting: 1, fulfilled: 0, alerts: { raised: 0 } }) // 17:30, 21:00
    expect(s.last()[X]).toMatchObject({ decision: 'wait', boxes: [X2] })
    expect(await autoFulfil(new Date('2026-12-08T03:20:00Z'), s.deps)).toMatchObject({ waiting: 1, alerts: { raised: 1 } }) // 08:50 the next day
    expect([...s.raised.values()]).toEqual(told); expect(s.deps.team).toHaveBeenCalledTimes(1); expect(s.deps.team).toHaveBeenCalledWith(told[0])
    expect(await autoFulfil(new Date('2026-12-08T11:30:00Z'), s.deps)).toMatchObject({ alerts: { raised: 0, already: 1 } }); expect(s.deps.team).toHaveBeenCalledTimes(1) // 17:00
    // A first box scanned at 15:54: the 20:00 run tells it.
    const early = make(trail(...BOOKED, ['pickup_completed', '2026-12-07T10:24:00Z']))
    expect(await autoFulfil(new Date('2026-12-07T14:30:00Z'), early.deps)).toMatchObject({ alerts: { raised: 1 } })
    const quiet = make(PICKED, 'shadow')
    await autoFulfil(new Date('2026-12-08T03:20:00Z'), quiet.deps)
    expect([quiet.alertCalls, vi.mocked(quiet.deps.team!).mock.calls]).toEqual([[], []])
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
      headline: 'DTDC\'s tracking could not be read: 0 of 10 numbers answered.', lines: ['Its parcels are not fulfilled from the courier\'s scan while this lasts.', OWNER] }])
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
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED]]), booked)).toEqual({ kind: 'wait', boxes: [X2], first: at }) // the second box not read: a box waiting too
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, WAITING]]), booked)).toEqual({ kind: 'wait', boxes: [X2], first: at }) // every box proven, or it waits
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, WAITING], [X2, PICKED]]), booked)).toEqual({ kind: 'wait', boxes: [X], first: at })
    expect(beforeScan(parcel({ boxes: [X2] }), new Map([[X, PICKED], [X2, PICKED]]), booked)).toEqual({ kind: 'scan', at, by: 'pickup_completed' })
    expect(beforeScan(parcel({ mismatch: true, courier: 'Delhivery' }), new Map([[X, PICKED]]), booked)).toMatchObject({ kind: 'alert', reason: 'courier_mismatch', at, by: 'pickup_completed' })
    // No booking page (a slip before the print queue): the slip row's own print stands in.
    expect(beforeScan(parcel({ printed: '2026-12-07T11:55:00Z' }), new Map([[X, PICKED]]), new Map())).toMatchObject({ kind: 'alert', reason: 'early_proof' })
  })
  it('plainOf: only a direct fulfilment or a confirm of In progress partners is plain', () => {
    const carrying = { id: gid(1), name: 'Qimati1', number: X, courier: 'DTDC' as const }
    const card = (title: string, confirm?: DryAnswer['outcome']['confirm'], lines: DryAnswer['outcome']['lines'] = []): DryAnswer['outcome'] => ({ tone: 'amber', title, say: `${title} said.`, number: X, order: 'Qimati1', lines, fulfilled: 0, ...(confirm ? { confirm } : {}) })
    const confirmOf = (...kinds: [number, string][]): DryAnswer => ({ outcome: card('Confirm', { number: X, lines: kinds.map(([n, kind]) => ({ orderId: gid(n), kind: kind as never })) }, kinds.map(([n]) => ({ orderName: `Qimati${n}`, tone: 'plain' as const, say: `Qimati${n} line.` }))), wrote: null })
    expect(plainOf({ outcome: card('Stop'), wrote: 'send' }, carrying)).toEqual({ kind: 'fulfil', send: [{ id: gid(1), name: 'Qimati1' }], confirm: { number: X, lines: [{ orderId: gid(1), kind: 'fulfil' }] } })
    expect(plainOf({ outcome: card('Not finished'), wrote: 'update' }, carrying)).toMatchObject({ kind: 'alert', reason: 'resent' })
    expect(plainOf({ outcome: card('Stop'), wrote: 'release' }, carrying)).toMatchObject({ kind: 'alert', reason: 'partner' })
    expect(plainOf(confirmOf([2, 'fulfil'], [1, 'fulfil']), carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(2), name: 'Qimati2' }, { id: gid(1), name: 'Qimati1' }], confirm: { number: X } })
    const sent = (n: number, number = X) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
    expect(plainOf({ ...confirmOf([2, 'already'], [1, 'fulfil']), orders: new Map([[gid(2), sent(2)]]) }, carrying)).toMatchObject({ kind: 'fulfil', send: [{ id: gid(1), name: 'Qimati1' }] })
    // Already sent, but with another number (partner round 4, failure 6): the whole parcel is a person's.
    expect(plainOf({ ...confirmOf([1, 'fulfil'], [2, 'already']), orders: new Map([[gid(2), sent(2, 'X1000000099')]]) }, carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati2: Qimati2 line.' })
    for (const kind of ['out', 'skip', 'block']) expect(plainOf(confirmOf([2, 'fulfil'], [1, kind]), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati1: Qimati1 line.' })
    // R7.8: held at print, released or lifted since, sent only at a person's confirm, with its own words.
    const travels = 'Qimati1\'s parcel is with DTDC. Qimati2 was on hold and goes with it. Type X1000000001 at the scan in Dispatch (Type box) and confirm.'
    expect(plainOf(confirmOf([1, 'fulfil'], [2, 'release']), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati2 was on hold when the slip printed and would be released now; Loupe never lifts a hold by itself.', next: [travels], travels: true })
    expect(plainOf(confirmOf([1, 'fulfil'], [2, 'lifted']), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati2 was on hold when the slip printed; only a person sends it with this parcel.', next: [travels], travels: true })
    expect(plainOf({ ...confirmOf([1, 'already'], [2, 'already']), orders: new Map([[gid(2), sent(2)]]) }, carrying)).toEqual({ kind: 'done' })
    expect(plainOf({ outcome: card('Already fulfilled'), wrote: null }, carrying)).toEqual({ kind: 'done' })
    for (const title of ['Stop', 'Not a Loupe number', 'Send as usual']) expect(plainOf({ outcome: card(title), wrote: null }, carrying)).toEqual({ kind: 'alert', reason: 'stop', say: `${title} said.` })
  })
  it('plainOf with the guard\'s marks: one failing order stops the parcel; a hold first, then a kept number, the engine\'s reasons, R7.8', () => {
    const carrying = { id: gid(1), name: 'Qimati1', number: X, courier: 'DTDC' as const }
    const confirm = (lines: [number, string][], orders: [number, string][] = []): DryAnswer => ({ wrote: null, orders: new Map(orders.map(([n, status]) => [gid(n), shopOrder(n, status)])),
      outcome: { tone: 'amber', title: 'Confirm', say: '', number: X, order: 'Qimati1', fulfilled: 0, confirm: { number: X, lines: lines.map(([n, kind]) => ({ orderId: gid(n), kind: kind as never })) }, lines: lines.map(([n]) => ({ orderName: `Qimati${n}`, tone: 'plain' as const, say: `Qimati${n} line.` })) } })
    const mark = (held: number[], kept: string[] = []) => ({ held: held.map(gid), kept })
    const pending = (n: number) => ({ kind: 'alert', reason: 'held', say: `Qimati${n} was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.`, next: [`Check whether Qimati${n}'s pieces went in the parcel. Ask the owner.`] })
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'fulfil']]), carrying, mark([2]))).toEqual(pending(2)) // the partner's failure 1
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'fulfil']]), carrying, mark([1]))).toEqual(pending(1))
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'out']], [[2, 'ON_HOLD']]), carrying)).toEqual({ ...pending(2), say: 'Qimati2 is on hold (on hold in Shopify).' }) // a hold after print the watcher has not seen
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'release']], [[2, 'ON_HOLD']]), carrying, mark([2]))).toMatchObject({ reason: 'partner', next: [expect.stringMatching(/^Qimati1's parcel is with DTDC\. Qimati2 was on hold/)] }) // its mark is its print's
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'lifted']]), carrying, mark([2]))).toEqual(pending(2)) // lifted, its release page waits
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'fulfil']]), carrying, mark([], [X]))).toEqual({ kind: 'alert', reason: 'kept', say: `Its number ${X} was kept live after a late hold.` })
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'skip'], [3, 'fulfil']]), carrying, mark([3], [X]))).toMatchObject({ reason: 'held', say: expect.stringMatching(/^Qimati3 /) })
    expect(plainOf(confirm([[1, 'fulfil'], [2, 'release'], [3, 'skip']]), carrying)).toEqual({ kind: 'alert', reason: 'partner', say: 'Qimati3: Qimati3 line.' })
    expect(plainOf(confirm([[1, 'already'], [2, 'fulfil']]), carrying, mark([1]))).toMatchObject({ kind: 'fulfil', send: [{ id: gid(2) }] }) // already sent with this number
    // No confirm: the carrying order alone.
    const card = (title: string, wrote: DryAnswer['wrote'], orders: [number, string][] = []): DryAnswer => ({ wrote, orders: new Map(orders.map(([n, status]) => [gid(n), shopOrder(n, status)])), outcome: { tone: 'red', title, say: `${title} said.`, number: X, order: 'Qimati1', lines: [], fulfilled: 0 } })
    expect(plainOf(card('Busy', 'send'), carrying, mark([1]))).toEqual(pending(1))
    expect(plainOf(card('Busy', 'send'), carrying, mark([], [X]))).toMatchObject({ reason: 'kept' })
    expect(plainOf(card('Stop', null, [[1, 'ON_HOLD']]), carrying, mark([1], [X]))).toEqual({ ...pending(1), say: 'Qimati1 is on hold (on hold in Shopify).' })
    expect(plainOf(card('Already fulfilled', null), carrying, mark([1]))).toEqual({ kind: 'done' })
  })
  it('leftFrom: the first moment the parcel could have left, DTDC from 15:00, Delhivery from 11:30, or its slip printed inside the window', () => {
    expect([leftFrom('DTDC', ms('2026-12-07T05:00:00Z')), leftFrom('DTDC', ms('2026-12-07T10:30:00Z')), leftFrom('Delhivery', ms('2026-12-07T05:00:00Z')), leftFrom('Delhivery', ms('2026-12-07T06:30:00Z'))].map(t => new Date(t).toISOString()))
      .toEqual(['2026-12-07T09:30:00.000Z', '2026-12-07T10:30:00.000Z', '2026-12-07T06:00:00.000Z', '2026-12-07T06:30:00.000Z']) // 15:00, 16:00, 11:30, 12:00 IST
    expect(LEAVES_FROM).toEqual({ DTDC: 900, Delhivery: 690 })
  })
  it('latePage: a page waiting, or printed in another, later print than the booking at or after the parcel could have left, near the proof or after it', () => {
    // Booked at 10:30 IST (05:00Z): DTDC could take it from 15:00 (09:30Z). Pickup scan 17:24 (11:54Z).
    const at = ms('2026-12-07T11:54:00Z'), proof = { at, by: 'pickup_completed' }, one = [{ id: gid(1), name: 'Qimati1', printed: PRINTED }], booked = ms(PRINTED)
    const booking = page(2, PRINTED, 'b1', X), said = (found: ReturnType<typeof latePage>) => found?.say ?? null
    const late = (...pages: PageFact[]) => said(latePage([booking, ...pages], X, one, proof, 'DTDC', booked))
    expect(late(page(1, PRINTED, 'b1'))).toBeNull()
    expect(late(page(1, '2026-12-07T11:00:00Z', 'b1'))).toBeNull() // printed with the booking
    expect(late(page(1, '2026-12-07T04:00:00Z', 'b0'))).toBeNull() // before the booking
    // The partner's round 4, failure 2: 16:45 is more than 2 hours before an 18:50 proof, but after 15:00.
    expect(said(latePage([booking, page(1, '2026-12-07T11:15:00Z', 'b2')], X, one, { at: ms('2026-12-07T13:20:00Z'), by: 'pickup_completed' }, 'DTDC', booked))).toMatch(/^Qimati1's page printed at 7 Dec, 04:45 pm, after the parcel could have left \(from 7 Dec, 03:00 pm\); its pieces may not be in the parcel\.$/)
    expect(late(page(1, '2026-12-07T09:31:00Z', 'b2'))).toMatch(/after the parcel could have left/) // 15:01
    expect(late(page(1, '2026-12-07T11:00:00Z', null))).toBeNull() // a quiet page put no paper in the office: never late
    expect(late(page(1, '2026-12-07T09:29:00Z', 'b2'))).toBeNull() // 14:59, and more than 2 hours before the scan
    expect(late(page(1, '2026-12-07T12:00:00Z', 'b2'))).toMatch(/after DTDC's pickup scan at 7 Dec, 05:24 pm/)
    expect(late(page(1, null, null, null, 'red'))).toBe('Qimati1 has a page waiting to print; its pieces may not be in the parcel.')
    expect(late(page(1, PRINTED, 'b1'), page(1, null, null, null, 'queued'))).toMatch(/waiting to print/)
    // Before 15:00, a page under 2 hours before a pickup scan (here 16:00 IST), 4 before a later first scan.
    expect(said(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, one, { at: ms('2026-12-07T10:30:00Z'), by: 'pickup_completed' }, 'DTDC', booked))).toMatch(/at 7 Dec, 02:30 pm, less than 2 hours before DTDC's pickup scan/)
    expect(latePage([booking, page(1, '2026-12-07T08:29:00Z', 'b2')], X, one, { at: ms('2026-12-07T10:30:00Z'), by: 'pickup_completed' }, 'DTDC', booked)).toBeNull()
    for (const by of ['booked_at_hub', 'intransittohub', 'UD:X-PIOM']) {
      expect(said(latePage([booking, page(1, '2026-12-07T09:00:00Z', 'b2')], X, one, { at, by }, 'DTDC', booked))).toMatch(/less than 4 hours before DTDC's first scan/)
      expect(latePage([booking, page(1, '2026-12-07T07:50:00Z', 'b2')], X, one, { at, by }, 'DTDC', booked)).toBeNull()
    }
    // Delhivery from 11:30 (06:00Z).
    expect(said(latePage([booking, page(1, '2026-12-07T06:15:00Z', 'b2')], X, one, { at: ms('2026-12-07T08:00:00Z'), by: 'UD:X-PPOM' }, 'Delhivery', booked))).toMatch(/after the parcel could have left \(from 7 Dec, 11:30 am\)/)
    expect(latePage([booking, page(1, '2026-12-07T05:50:00Z', 'b2')], X, one, { at: ms('2026-12-07T08:00:00Z'), by: 'UD:X-PPOM' }, 'Delhivery', booked)).toBeNull()
    // Booked inside the window (15:30): from its own print. Booked the day before: from that day's 15:00.
    const inside = page(2, '2026-12-07T10:00:00Z', 'b5', X)
    expect(latePage([inside, page(1, '2026-12-07T09:50:00Z', 'b4')], X, one, proof, 'DTDC', ms('2026-12-07T10:00:00Z'))).toBeNull()
    expect(said(latePage([inside, page(1, '2026-12-07T10:10:00Z', 'b6')], X, one, proof, 'DTDC', ms('2026-12-07T10:00:00Z')))).toMatch(/from 7 Dec, 03:30 pm/)
    expect(said(latePage([page(2, '2026-12-06T05:00:00Z', 'b0', X), page(1, '2026-12-07T04:00:00Z', 'b2')], X, one, proof, 'DTDC', ms('2026-12-06T05:00:00Z')))).toMatch(/from 6 Dec, 03:00 pm/)
    expect(said(latePage([booking], X, [{ ...one[0], printed: null }], proof, 'DTDC', booked))).toBe('Loupe cannot tell when Qimati1\'s slip printed.')
    expect(said(latePage([], X, [{ ...one[0], printed: '2026-12-07T11:30:00Z' }], proof, 'DTDC', booked))).toMatch(/^Qimati1's page printed at/) // before the print queue: its row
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
