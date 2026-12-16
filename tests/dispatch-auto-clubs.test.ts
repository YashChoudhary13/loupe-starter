import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import type { Picked, Trail } from '@/lib/couriers/proof'
import { autoFulfil, dryScan, latePage, outOfScope, type AutoDeps, type AutoMode, type PageFact } from '@/lib/dispatch/auto'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import type { WatchRow } from '@/lib/flow/react'
import { watch, type WatchDeps } from '@/lib/flow/watch'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { BOOKED, ms, NOW, OWNER, page, PICKED, setup, trail, WAITING } from './helpers/auto-world'
import { as, onHold, packing, print, rows, swap, type World } from './helpers/club-world'
import { order as slipOrder, printWorld, seedRow, T0 as SEEDED } from './helpers/print-world'
import { X, X2 } from './helpers/scan-case'
import { gid, rider, shopOrder, slip } from './helpers/scan-world'

// D217, clubs and boxes (owner, 16 Dec, through the lead): no scanning at hand-over at all, so the job sends a parcel of
// several orders or boxes too, but only when every order in it passes every check; one that fails stops the whole parcel
// with one alert. Where it matters the state is P1's own: its print (`printSlips`) and its watcher (`watch`), unchanged,
// over the in-memory print world. Invented orders and numbers only.
const ist = (hhmm: string, day = '2026-12-07') => new Date(`${day}T${hhmm}:00+05:30`)
const held = (n: number) => ['Why: Qimati' + n + ' was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.', `Check whether Qimati${n}'s pieces went in the parcel. Ask the owner.`]
/** The owner's rule (16 Dec): the newest order of a clubbed parcel on hold keeps the whole parcel back. */
const back = (newest: number, carrying: number, number: string) => [`Why: Qimati${newest} is on hold and is packed in Qimati${carrying}'s parcel (${number}).`, 'Keep the whole parcel back.']
afterEach(() => { vi.unstubAllEnvs() })

/** The job over the print world as P1's print and watcher left it: Shopify's orders (club-world's mapping to the scan's
 * Shopify), the slip rows and their pages, printed or waiting; the guard reads each row's `held_at` and P1's kept numbers, as
 * auto-store.ts reads slip_prints and the `picked_up` cancel rows. */
function job(pw: World, trails: Record<string, Trail>, mode: AutoMode = 'on') {
  const shop = (o: SlipOrder): DispatchOrderDetail => shopOrder(num(o.name), o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : o.fulfillmentStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'OPEN',
    { phone: o.phone, financialStatus: o.financialStatus, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null } })
  const pages: PageFact[] = [...pw.state.pages.values()].filter(p => p.state !== 'dropped').map(p => ({ order_id: p.order_id, booked_number: p.booked_number, batch_id: p.batch_id, printed_at: p.printed_at ?? null, state: p.state }))
  const s = setup({ mode, orders: pw.state.open.map(shop), slips: rows(pw), trails, pages })
  s.deps.guard = vi.fn<AutoDeps['guard']>(async ({ orderIds, numbers }) => ({ held: orderIds.filter(id => !!pw.state.rows.get(id)?.held_at), kept: numbers.filter(n => pw.state.kept.has(n)) }))
  return s
}
type Row = ReturnType<World['row']>
/** P1's watcher (`watch`, unchanged) over the print world, as flow-edited.test.ts runs it: Shopify's orders, the slip rows and
 * the print queue are the print world's. `change`: Shopify changes an order now. */
function watcher(pw: World) {
  const updated = new Map<string, string>(), stamps = new Map<string, string>(), all = () => [...pw.state.rows.values()]
  const complete = (r: Row): WatchRow => ({ ...structuredClone(r), riders: all().filter(x => x.strip.ridesOn?.order === r.order_number).map(x => ({ order_id: x.order_id, order_number: x.order_number, held_at: x.held_at })),
    ...(r.strip.ridesOn ? { parcelCancelled: all().find(x => x.order_number === r.strip.ridesOn!.order)?.strip.tracking?.cancelled ?? [] } : {}) }) as WatchRow
  const deps: WatchDeps = {
    claim: async () => true, free: async () => undefined, oldHoldRows: async () => [], lastPrintAt: async () => pw.state.now.toISOString(), raiseAlert: async () => 'raised',
    updatedSince: async since => [...updated].filter(([, at]) => at >= since).map(([id]) => id),
    readOrders: async ids => [...pw.state.open, ...pw.state.other].filter(o => ids.includes(o.id)).map(o => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: [] })),
    rowsOf: async ids => all().filter(r => ids.includes(r.order_id)).map(complete), sweepRows: async () => all().map(complete),
    saveRow: async (id, patch) => { if (patch.held_at) pw.state.rows.get(id)!.held_at = patch.held_at },
    record: async () => undefined, stamp: async key => stamps.get(key) ?? null, setStamp: async (key, at) => { stamps.set(key, at) },
    queuePage: input => pw.store.queuePage(input), dropPages: async () => 0, requestCancel: input => pw.store.requestCancel(input),
    addedPages: async () => ({ waiting: [], printed: [] }), editedRows: async () => [], markEdited: async () => undefined,
  }
  return {
    change: (n: number, edit: (o: SlipOrder) => SlipOrder) => { swap(pw, n, edit); updated.set(gid(n), pw.state.now.toISOString()) },
    tick: async () => { const out = await watch(pw.state.now, deps); expect(out.failed).toEqual([]); return out },
  }
}
/** A (7401) prints at 10:30 and books its number; B (7402, the same person) prints at `b` and rides on it; both In progress. */
async function riding(b: string) {
  const pw = printWorld({ open: [as(7401)], decide: decideParcel })
  await print(pw)
  pw.state.now = ist(b); pw.state.open.push(as(7402)); await print(pw)
  const number = pw.row(7401).strip.tracking!.number
  expect([pw.row(7402).strip.ridesOn, pw.state.open.map(o => o.fulfillmentStatus)]).toEqual([{ order: 7401, number, courier: 'DTDC' }, ['IN_PROGRESS', 'IN_PROGRESS']])
  return { pw, number }
}

describe('clubs (owner, 16 Dec): every order of the parcel passes every check, or nothing of it is fulfilled', () => {
  it('the partner\'s failure 1, on P1\'s print and watcher: B\'s hold lifted while its release page waits; nothing is fulfilled, one alert', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const { pw, number } = await riding('11:00'), e = watcher(pw)
    // 16:20 B is put on hold: the watcher writes its hold mark. 16:31 staff take B's pieces out; A leaves.
    pw.state.now = ist('16:20'); e.change(7402, onHold); await e.tick()
    expect(pw.row(7402).held_at).toBe(ist('16:20').toISOString())
    // 16:50 someone lifts B's hold: the watcher queues its release page, which waits; the mark stays until it prints.
    pw.state.now = ist('16:50'); e.change(7402, packing); await e.tick()
    expect([pw.row(7402).held_at, pw.pagesOf(7402).filter(p => p.state === 'queued').map(p => p.kind)]).toEqual([ist('16:20').toISOString(), ['released']])
    // 17:24 DTDC's pickup scan of A's number. The engine alone would send both: it sees B free of the hold, riding A.
    const s = job(pw, { [number]: PICKED })
    expect((await dryScan(number, s.deps.scan)).outcome.confirm?.lines.map(line => [num(line.orderId), line.kind])).toEqual([[7401, 'fulfil'], [7402, 'fulfil']])
    s.deps.team = vi.fn(async () => 'sent')
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ proven: 1, fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([s.w.fulfil.mock.calls, s.w.releaseHolds.mock.calls, s.w.parcels]).toEqual([[], [], []])
    // B is the newest order of the parcel: the whole parcel is kept back, the owner and the team told once.
    const alert = { kind: 'left_without_scan', key: `left_without_scan:auto:7401:${number}:held`, orders: [7401, 7402], headline: `DTDC has parcel ${number}; Qimati7401 was not fulfilled.`, lines: back(7402, 7401, number) }
    expect([[...s.raised.values()], vi.mocked(s.deps.team).mock.calls]).toEqual([[alert], [[alert]]])
    expect(s.deps.guard).toHaveBeenCalledWith({ courier: 'DTDC', numbers: [number], orderIds: [gid(7401), gid(7402)] })
    // 17:40 its release page prints (P1's print clears the mark): a late page, so still nothing, and the next run's one alert says so.
    pw.state.now = ist('17:40'); await print(pw)
    expect(pw.row(7402).held_at).toBeNull()
    const later = job(pw, { [number]: PICKED })
    expect(await autoFulfil(ist('17:50'), later.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...later.raised.values()].map(alert => [alert.key, alert.lines?.[0]])).toEqual([[`left_without_scan:auto:7401:${number}:late_page`, expect.stringMatching(/^Why: Qimati7402's page printed at .*, after DTDC's pickup scan at .*; its pieces may not be in the parcel\.$/)]])
    expect(later.w.fulfil).not.toHaveBeenCalled()
  })
  it('the partner\'s round 4, failure 2, on P1\'s print and watcher: B held 16:31, released and printed 16:45, first proof 18:50; nothing is fulfilled, one alert', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const { pw, number } = await riding('11:00'), e = watcher(pw)
    pw.state.now = ist('16:31'); e.change(7402, onHold); await e.tick() // its pieces come out; A leaves
    pw.state.now = ist('16:40'); e.change(7402, packing); await e.tick()
    pw.state.now = ist('16:45'); await print(pw) // its release page prints on paper; P1 clears its mark
    expect([pw.row(7402).held_at, pw.pagesOf(7402).filter(p => p.kind === 'released').map(p => [p.state, p.printed_at])]).toEqual([null, [['printed', ist('16:45').toISOString()]]])
    // 16:45 is 2 h 05 before the pickup scan: the 2-hour rule alone let both go (the partner: two fulfilments, no alert).
    const s = job(pw, { [number]: trail(...BOOKED, ['pickup_completed', '2026-12-07T13:20:00Z']) })
    expect(await autoFulfil(ist('19:00'), s.deps)).toMatchObject({ proven: 1, fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:7401:${number}:late_page`, orders: [7401, 7402], headline: `DTDC has parcel ${number}; Qimati7401 was not fulfilled.`,
      lines: ['Why: Qimati7402\'s page printed at 7 Dec, 04:45 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.', 'Check whether Qimati7402\'s pieces went in the parcel. Ask the owner.'] }])
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('re-check 3, probe F2 (the partner\'s failure 2), on P1\'s print with its freeze (bc66705): A kept after a late hold; next morning C of the same person prints; B stays on A and nothing is fulfilled for B on C\'s number', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const { pw, number: a } = await riding('11:00'), e = watcher(pw)
    pw.state.now = ist('16:40'); e.change(7401, onHold); await e.tick() // a late hold: A keeps its number
    expect(pw.row(7401).strip.tracking?.number).toBe(a)
    pw.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unknown', why: 'not read' } as const]))
    const parcelOfA = structuredClone(pw.row(7401).strip.with)
    pw.state.now = ist('10:00', '2026-12-08'); pw.state.open.push(as(7403)); await print(pw)
    const c = pw.row(7403).strip.tracking?.number
    expect([c && c !== a, pw.row(7402).strip.ridesOn, pw.row(7401).strip.with]).toEqual([true, { order: 7401, number: a, courier: 'DTDC' }, parcelOfA])
    const s = job(pw, { [c!]: trail(...BOOKED, ['pickup_completed', ist('17:24', '2026-12-08').toISOString()]) })
    expect(await autoFulfil(ist('17:30', '2026-12-08'), s.deps)).toMatchObject({ fulfilled: 1 })
    expect(s.w.calls).toEqual(['fulfil fo7403']) // C alone: B's pieces travel on A's kept number
  })
  it('a clean club: A and B In progress, B printed with A or more than 2 hours before the pickup scan: both fulfilled with A\'s number, one fulfilment each', async () => {
    const together = printWorld({ open: [as(7401), as(7402)], decide: decideParcel })
    await print(together)
    for (const pw of [together, (await riding('11:00')).pw]) {
      const number = pw.row(7401).strip.tracking!.number, s = job(pw, { [number]: PICKED })
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ proven: 1, fulfilled: 2, skipped: 0, alerts: { raised: 0 } })
      expect(s.w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo7401'], company: 'DTDC', number }, { fulfillmentOrderIds: ['fo7402'], company: 'DTDC', number }])
      expect(s.named('auto.fulfilled')[0].detail).toMatchObject({ number, fulfilled: 2 })
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, done: 1 }); expect(s.w.fulfil).toHaveBeenCalledTimes(2)
    }
  })
  it('B printed after 15:00, when DTDC could have taken the parcel: nothing is fulfilled, not even A; one alert names B', async () => {
    const { pw, number } = await riding('16:00'), s = job(pw, { [number]: PICKED })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:7401:${number}:late_page`, orders: [7401, 7402], headline: `DTDC has parcel ${number}; Qimati7401 was not fulfilled.`,
      lines: ['Why: Qimati7402\'s page printed at 7 Dec, 04:00 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.', 'Check whether Qimati7402\'s pieces went in the parcel. Ask the owner.'] }])
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('R7.8, the newest order free (owner, 16 Dec): an older order held at print goes; the job releases its hold through the engine, as a confirm does, and fulfils both with the one number, no alert', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw)
    const number = pw.row(7402).strip.tracking!.number, s = job(pw, { [number]: PICKED })
    expect(pw.row(7401).held_at).not.toBeNull() // its HOLD slip's own mark: an older order's, so it stops nothing
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2, skipped: 0, alerts: { raised: 0 } })
    expect(s.w.calls).toEqual(['fulfil fo7402', 'release fo7401', 'fulfil fo7401'])
    expect(s.w.releaseHolds.mock.calls).toEqual([[[{ fulfillmentOrderId: 'fo7401', holdIds: ['h1'] }]]])
    expect(s.w.events.filter(e => e.event === 'dispatch.hold_released').map(e => e.detail.order)).toEqual(['Qimati7401'])
    expect(s.named('auto.fulfilled')[0].detail).toMatchObject({ number, fulfilled: 2 })
  })
  it('the newest order is the carrying order, put on hold after print: nothing is fulfilled or released; the owner and the team are told to keep the whole parcel back', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw)
    swap(pw, 7402, onHold) // Shopify: on hold; the watcher has not read it yet
    const number = pw.row(7402).strip.tracking!.number, s = job(pw, { [number]: PICKED })
    s.deps.team = vi.fn(async () => 'sent')
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    const lines = [`Why: Qimati7402 is on hold, and Qimati7401 is packed in its parcel (${number}).`, 'Keep the whole parcel back.']
    expect([...s.raised.values()].map(alert => [alert.key, alert.lines])).toEqual([[`left_without_scan:auto:7402:${number}:held`, lines]])
    expect(s.deps.team).toHaveBeenCalledTimes(1); expect(s.w.calls).toEqual([])
    // Shadow: the same decision recorded; nobody told.
    const quiet = job(pw, { [number]: PICKED }, 'shadow')
    quiet.deps.team = vi.fn(async () => 'sent')
    await autoFulfil(NOW, quiet.deps)
    expect(quiet.named('auto.skipped').map(e => [e.detail.reason, e.detail.say])).toEqual([['held', lines[0].slice(5)]]); expect([quiet.alertCalls, vi.mocked(quiet.deps.team).mock.calls, quiet.w.calls]).toEqual([[], [], []])
  })
  it('Shopify refuses the release: the newest order went, the older one did not, and one alert says so', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw)
    const number = pw.row(7402).strip.tracking!.number, s = job(pw, { [number]: PICKED })
    s.w.behaviour.release = 'fails'
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()].map(alert => [alert.key, alert.lines])).toEqual([[`left_without_scan:auto:7402:${number}:failed`, [expect.stringMatching(/^Why: 1 of 2 orders fulfilled with .* Shopify did not release the hold of Qimati7401/), OWNER]]])
  })
  it('an R7.8 partner beside a late page: the late page answers, though the newest order is free', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw)
    const number = pw.row(7402).strip.tracking!.number, s = job(pw, { [number]: PICKED }), pages = s.deps.pages
    // A page of Qimati7402 printed at 16:00, after the parcel could have left.
    s.deps.pages = async ids => [...await pages(ids), { order_id: gid(7402), booked_number: null, batch_id: 'b9', printed_at: ist('16:00').toISOString(), state: 'printed' }].filter(page => ids.includes(page.order_id))
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()].map(alert => [alert.key, alert.lines])).toEqual([[`left_without_scan:auto:7402:${number}:late_page`, ['Why: Qimati7402\'s page printed at 7 Dec, 04:00 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.',
      'Check whether Qimati7402\'s pieces went in the parcel. Ask the owner.']]])
    expect([s.w.fulfil.mock.calls, s.w.releaseHolds.mock.calls]).toEqual([[], []])
  })
  it('the partner\'s round 6, item 4: two partners\' changed pages printed after the parcel could have left: one alert names both, and never the Type box', async () => {
    const s = setup({ orders: [shopOrder(2), shopOrder(1), shopOrder(3)], slips: [slip(2, { number: X }, [[1, 'In progress'], [3, 'In progress']]), rider(1, 2, X), rider(3, 2, X)], trails: { [X]: PICKED },
      pages: [page(2, '2026-12-07T05:00:00Z', 'b1', X), page(1, '2026-12-07T05:00:00Z', 'b1'), page(3, '2026-12-07T05:00:00Z', 'b1'), page(1, '2026-12-07T10:40:00Z', 'b2'), page(3, '2026-12-07T10:50:00Z', 'b3')] })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:2:${X}:late_page`, orders: [1, 2, 3], headline: `DTDC has parcel ${X}; Qimati2 was not fulfilled.`,
      lines: ['Why: Qimati1\'s page printed at 7 Dec, 04:10 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel. Qimati3\'s page printed at 7 Dec, 04:20 pm, after the parcel could have left (from 7 Dec, 03:00 pm); its pieces may not be in the parcel.',
        'Check whether these orders\' pieces went in the parcel: Qimati1, Qimati3. Ask the owner.'] }])
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('an older order put on hold after print and still on hold, a partner or the carrying order: the engine releases only a hold its slip recorded at print, so nothing is fulfilled; one alert names it', async () => {
    const cannot = 'Why: Qimati1 is on hold (on hold in Shopify), and the courier\'s scan cannot release this hold.'
    const partner = setup({ orders: [shopOrder(2), shopOrder(1, 'ON_HOLD')], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
    const carrying = setup({ orders: [shopOrder(1, 'ON_HOLD'), shopOrder(2)], slips: [slip(1, { number: X }), rider(2, 1, X)], trails: { [X]: PICKED } })
    for (const [s, order] of [[partner, 2], [carrying, 1]] as const) {
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:${order}:${X}:partner`, lines: [cannot, OWNER] }])
      expect([s.w.fulfil.mock.calls, s.w.releaseHolds.mock.calls]).toEqual([[], []])
    }
  })
  it('an older order held after print, on P1\'s print and watcher (ruling 5: it says nothing, so the parcel stays complete): the engine cannot release that hold, nor send it once lifted to open; only In progress again does the parcel go', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const { pw, number } = await riding('11:00'), e = watcher(pw), why = (s: ReturnType<typeof job>) => [...s.raised.values()].map(alert => alert.lines?.[0])
    pw.state.now = ist('16:20'); e.change(7401, onHold); await e.tick()
    expect([pw.row(7401).held_at, pw.pagesOf(7401).length, pw.row(7401).strip.tracking?.number]).toEqual([null, 1, number]) // no mark, no page, no cancel
    const held = job(pw, { [number]: PICKED })
    expect(await autoFulfil(NOW, held.deps)).toMatchObject({ fulfilled: 0, skipped: 1 }); expect(why(held)).toEqual(['Why: Qimati7401 is on hold (on hold in Shopify), and the courier\'s scan cannot release this hold.'])
    // Staff lift the hold in Shopify, which answers OPEN: the engine sends a carrying order only In progress.
    pw.state.now = ist('16:50'); e.change(7401, o => ({ ...packing(o), fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'OPEN', holdReasons: [], holdCodes: [] }] })); await e.tick()
    const open = job(pw, { [number]: PICKED })
    expect(await autoFulfil(NOW, open.deps)).toMatchObject({ fulfilled: 0, skipped: 1 }); expect(why(open)).toEqual(['Why: Qimati7401 is not In progress in Shopify, so Loupe will not fulfil it. Ask the owner.'])
    pw.state.now = ist('17:00'); e.change(7401, packing); await e.tick() // In progress again
    expect(await autoFulfil(NOW, job(pw, { [number]: PICKED }).deps)).toMatchObject({ fulfilled: 2, alerts: { raised: 0 } })
  })
  it('a newer order held at print and named on the slip keeps its own slip, so it is not in the parcel and never its newest: its line answers in the engine\'s words', async () => {
    const s = setup({ orders: [shopOrder(1), shopOrder(2, 'ON_HOLD')], slips: [slip(1, { number: X }, [[2, 'HOLD']]), slip(2, null)], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:1:${X}:partner`, lines: ['Why: Qimati2: Qimati2 was on hold when this slip printed and is newer than this parcel; it has its own slip. Loupe leaves it unfulfilled.', OWNER] }])
  })
  it('any other partner the engine would leave out: nothing is fulfilled, one alert in the engine\'s words, sent to the owner', async () => {
    const other = { ...shopOrder(1).shippingAddress!, address1: '9 Johari Bazaar' }
    for (const [partner, why] of [
      [shopOrder(1, 'IN_PROGRESS', { shippingAddress: other }), /^Why: Qimati1: Qimati1's address differs from the parcel\./],
      [shopOrder(1, 'IN_PROGRESS', { cancelledAt: '2026-12-07T10:00:00Z' }), /^Why: Qimati1: Qimati1 is cancelled\./],
      [shopOrder(1, 'OPEN'), /^Why: Qimati1: Qimati1 is not In progress in Shopify\./],
    ] as const) {
      const s = setup({ orders: [shopOrder(2), partner], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:2:${X}:partner`, lines: [expect.stringMatching(why), OWNER] }])
      expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('a partner the engine finds that the booking record did not show is checked as any other: here clean, so both go', async () => {
    const s = setup({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
    const rows = s.deps.slips
    s.deps.slips = async since => (await rows(since)).filter(row => row.order_number === 2)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2 })
    expect(s.deps.guard).toHaveBeenCalledWith({ courier: 'DTDC', numbers: [X], orderIds: [gid(2), gid(1)] })
  })
  it('a parcel of two boxes goes once both are proven, with both numbers; one proven, it waits and nothing is said', async () => {
    const make = (first: Trail, second: Trail) => setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: first, [X2]: second } })
    for (const [first, second] of [[PICKED, WAITING], [WAITING, PICKED]]) {
      const s = make(first, second)
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ waiting: 1, fulfilled: 0, skipped: 0 }); expect(s.alertCalls).toEqual([])
    }
    const s = make(PICKED, PICKED)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1, skipped: 0 })
    expect(s.w.fulfil.mock.calls.map(([input]) => input)).toEqual([{ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X, numbers: [X, X2] }])
    expect(s.deps.guard).toHaveBeenCalledWith({ courier: 'DTDC', numbers: [X, X2], orderIds: [gid(1)] })
  })
  it('shadow: a clean club is recorded as would-fulfil with both orders; nothing is sent, nobody alerted', async () => {
    const s = setup({ mode: 'shadow', orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ wouldFulfil: 1, fulfilled: 0 })
    expect(s.named('auto.would_fulfil')[0].detail).toMatchObject({ orders: ['Qimati2', 'Qimati1'] }); expect([s.w.fulfil.mock.calls, s.alertCalls]).toEqual([[], []])
  })
  it('CLUBS_BY_JOB off: a club or a parcel of boxes is a person\'s, at the Type box; on, the job decides it', () => {
    expect([outOfScope({ boxes: [], orders: [1] }, false, false), outOfScope({ boxes: [], orders: [1, 2] }, false, false), outOfScope({ boxes: [], orders: [1] }, true, false), outOfScope({ boxes: [X2], orders: [1, 2] }, true, false)]).toEqual([null, 'club', 'club', 'boxes'])
    expect(outOfScope({ boxes: [X2], orders: [1, 2] }, true)).toBeNull()
  })
})

describe('Shopify\'s hold notices (partner item 2): a hold placed and lifted between two watcher reads still stops the parcel', () => {
  const notice = (n: number, hhmm: string) => ({ fulfillmentOrder: `fo${n}`, at: ist(hhmm).toISOString() })
  it('his exact sequence: B held at 16:31 (its pieces out), A leaves, B lifted at 16:32 before the watcher reads; proof 18:50: nothing fulfilled, one alert', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const run = async (notices: { fulfillmentOrder: string; at: string }[]) => {
      const { pw, number } = await riding('11:00'), e = watcher(pw)
      pw.state.now = ist('16:31'); swap(pw, 7402, onHold) // Shopify: on hold; the watcher does not read until 16:34
      pw.state.now = ist('16:32'); swap(pw, 7402, packing)
      pw.state.now = ist('16:34'); e.change(7402, packing); await e.tick()
      expect([pw.row(7402).held_at, pw.pagesOf(7402).filter(p => p.kind === 'released').length]).toEqual([null, 0]) // no mark, no page
      const s = job(pw, { [number]: trail(...BOOKED, ['pickup_completed', '2026-12-07T13:20:00Z']) })
      s.deps.holds = vi.fn(async () => notices)
      return { s, number, result: await autoFulfil(ist('19:00'), s.deps) }
    }
    const blind = await run([]) // the partner's replay without the notice: both go, no alert
    expect([blind.result.fulfilled, blind.s.alertCalls]).toEqual([2, []])
    const { s, number, result } = await run([notice(7402, '16:31')])
    expect(result).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:7401:${number}:held`, orders: [7401, 7402], headline: `DTDC has parcel ${number}; Qimati7401 was not fulfilled.`, lines: back(7402, 7401, number) }])
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('the same sequence on the older order, Qimati7401 (held 16:31, lifted 16:32 before the watcher reads): the newest is free, so both go', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    const { pw, number } = await riding('11:00'), e = watcher(pw)
    pw.state.now = ist('16:31'); swap(pw, 7401, onHold)
    pw.state.now = ist('16:32'); swap(pw, 7401, packing)
    pw.state.now = ist('16:34'); e.change(7401, packing); await e.tick()
    expect([pw.row(7401).held_at, pw.pagesOf(7401).filter(p => p.kind === 'released').length]).toEqual([null, 0])
    const s = job(pw, { [number]: trail(...BOOKED, ['pickup_completed', '2026-12-07T13:20:00Z']) })
    s.deps.holds = vi.fn(async () => [notice(7401, '16:31')])
    expect(await autoFulfil(ist('19:00'), s.deps)).toMatchObject({ fulfilled: 2, skipped: 0, alerts: { raised: 0 } })
  })
  it('the partner\'s round 6, item 1: run starts 17:30; B held 17:31:15 and lifted before the watcher; A picked up 17:31:35; the job reaches them at 17:33:20: nothing sent, one alert', async () => {
    const { pw, number } = await riding('11:00'), s = job(pw, { [number]: trail(...BOOKED, ['pickup_completed', '2026-12-07T12:01:35Z']) })
    let reads = 0
    // Recorded at 17:31:15, after the run's first read at 17:30: the read just before the send has it.
    s.deps.holds = vi.fn(async () => (++reads > 1 ? [{ fulfillmentOrder: 'fo7402', at: '2026-12-07T12:01:15Z' }] : []))
    expect(await autoFulfil(ist('17:30'), s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()][0].lines).toEqual(back(7402, 7401, number))
    expect([s.w.fulfil.mock.calls, s.w.parcels]).toEqual([[], []])
  })
  it('a notice that lands between the check and the send: nothing sent, the same alert', async () => {
    const { pw, number } = await riding('11:00'), s = job(pw, { [number]: PICKED })
    let reads = 0
    s.deps.holds = vi.fn(async () => (++reads > 1 ? [notice(7402, '17:29')] : []))
    s.deps.team = vi.fn(async () => 'sent')
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()][0].lines).toEqual(back(7402, 7401, number)); expect(s.deps.team).toHaveBeenCalledTimes(1)
    expect([s.w.fulfil.mock.calls, s.w.parcels]).toEqual([[], []])
  })
  it('a hold before an order\'s slip printed, or on an order not in the parcel, changes nothing: the clean club goes', async () => {
    const { pw, number } = await riding('11:00'), s = job(pw, { [number]: PICKED })
    s.deps.holds = vi.fn(async () => [notice(7402, '10:55'), notice(7999, '16:31')])
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2, skipped: 0 })
  })
  it('shadow: a parcel staff sent with a hold noticed after its slip on its newest order is judged "held"; on an older order, "send"', async () => {
    const sent = (n: number) => shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [{ id: `fo${n}`, status: 'CLOSED', canFulfil: false, remaining: 0, locationId: 'loc1', complete: true }], fulfillments: [{ id: `f${n}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    for (const [n, verdict] of [[2, 'held'], [1, 'send']] as const) {
      const s = setup({ mode: 'shadow', orders: [sent(2), sent(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED }, settled: [1, 2] })
      s.deps.holds = vi.fn(async () => [{ fulfillmentOrder: `gid://shopify/FulfillmentOrder/fo${n}`, at: '2026-12-07T10:30:00Z' }]) // 16:00, after its 10:30 slip
      await autoFulfil(NOW, s.deps)
      expect(s.named('auto.after_staff').map(e => e.detail.verdict)).toEqual([verdict]); expect(s.alertCalls).toEqual([])
    }
  })
})

describe('the checked parcel is the sent parcel (partner round 4, failure 6)', () => {
  it('a box the courier\'s scans were not read for is never sent: added before the check, or between the check and the send', async () => {
    // The booking record read one box; the slip the engine reads has two. Shadow says so too: never "would fulfil".
    const added = (mode: AutoMode) => {
      const s = setup({ mode, orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: PICKED } }), rows = s.deps.slips
      s.deps.slips = async since => (await rows(since)).map(row => ({ ...row, strip: { ...row.strip, tracking: { ...row.strip.tracking!, boxes: [] } } }))
      return s
    }
    const quiet = added('shadow')
    expect(await autoFulfil(NOW, quiet.deps)).toMatchObject({ wouldFulfil: 0, skipped: 1 }); expect(quiet.last()[X]).toMatchObject({ decision: 'skipped', reason: 'changed' })
    const before = added('on')
    expect(await autoFulfil(NOW, before.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...before.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:changed`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`,
      lines: [`Why: Its boxes changed after Loupe read the courier's scans (now ${X2} beside its own number); nothing was sent.`, OWNER] }])
    // One box at the check; a second on the slip by the time the engine sends.
    const between = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    const real = between.w.deps.liveSlips
    let reads = 0
    between.w.deps.liveSlips = async n => (await real(n)).map(row => (++reads > 1 ? { ...row, strip: { ...row.strip, tracking: { ...row.strip.tracking!, boxes: [{ number: X2 }] } } } : row))
    expect(await autoFulfil(NOW, between.deps)).toMatchObject({ fulfilled: 0, skipped: 1, errors: 0, alerts: { raised: 1 } })
    expect([between.w.fulfil.mock.calls, between.w.parcels, between.w.rows]).toEqual([[], [], []])
    expect([...between.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:changed`, lines: [expect.stringMatching(/^Why: Its boxes changed after Loupe read the courier's scans \(now X1000000002 beside its own number\); nothing was sent\.$/), OWNER] })
  })
  it('an order that joins or leaves the parcel between the check and the send: nothing is sent, one alert', async () => {
    for (const change of ['joins', 'leaves'] as const) {
      // Qimati1 rides on Qimati2's number: the check reads it riding or not, the send reads the other.
      const s = setup({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }), rider(1, 2, X)], trails: { [X]: PICKED } })
      const real = s.w.deps.ridersOf
      let reads = 0
      s.w.deps.ridersOf = async (n, order) => { const found = await real(n, order); return (++reads === 1) === (change === 'joins') ? [] : found }
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
      expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:2:${X}:changed`, lines: ['Why: Its orders changed between Loupe\'s check and the send; nothing was sent.', OWNER] }])
      expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('the partner\'s round 5, failure 6: a partner\'s fulfilment moved from this number to another between the check and the send: "changed", nothing sent', async () => {
    const sent = (number: string) => shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
    const s = setup({ orders: [shopOrder(2), sent(X)], slips: [slip(2, { number: X }), rider(1, 2, X)], trails: { [X]: PICKED } })
    const real = s.w.deps.readOrder
    let reads = 0
    s.w.deps.readOrder = async id => (id === gid(1) && ++reads > 1 ? sent('X1000000099') : real(id)) // the check reads it on X, the send on another
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:2:${X}:changed`, lines: [`Why: Qimati1 is no longer fulfilled with ${X}; nothing was sent.`, OWNER] }])
    expect([s.w.fulfil.mock.calls, s.w.parcels, s.w.rows]).toEqual([[], [], []])
  })
  it('a partner already fulfilled with another number is never "already": the whole parcel goes to the owner', async () => {
    const elsewhere = shopOrder(1, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: 'X1000000099' }] }] })
    const s = setup({ orders: [shopOrder(2), elsewhere], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()]).toMatchObject([{ key: `left_without_scan:auto:2:${X}:partner`, lines: ['Why: Qimati1: Qimati1 is already fulfilled with another number.', OWNER] }])
    expect(s.w.fulfil).not.toHaveBeenCalled()
  })
  it('two older orders held at print, the newest free: both holds released through the engine, all three fulfilled with the one number', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), onHold(as(7402)), as(7403)], decide: decideParcel })
    await print(pw)
    const number = pw.row(7403).strip.tracking!.number, s = job(pw, { [number]: PICKED })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 3, skipped: 0, alerts: { raised: 0 } })
    expect([...s.w.calls].sort()).toEqual(['fulfil fo7401', 'fulfil fo7402', 'fulfil fo7403', 'release fo7401', 'release fo7402'])
  })
  it('the newest order decides: an older order\'s hold mark stops nothing; a mark on the newest, or a kept number, stops the parcel', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw)
    const number = pw.row(7402).strip.tracking!.number
    const cases: [{ held: string[]; kept: string[] }, number, string[]][] = [
      [{ held: [], kept: [] }, 2, []],
      [{ held: [gid(7402)], kept: [] }, 0, [`left_without_scan:auto:7402:${number}:held`]],
      [{ held: [], kept: [number] }, 0, [`left_without_scan:auto:7402:${number}:kept`]],
    ]
    for (const [marks, fulfilled, keys] of cases) {
      const s = job(pw, { [number]: PICKED })
      s.deps.guard = vi.fn<AutoDeps['guard']>(async ({ orderIds }) => ({ held: orderIds.filter(id => id === gid(7401) || marks.held.includes(id)), kept: [...marks.kept] }))
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled })
      expect([...s.raised.keys()]).toEqual(keys)
      if (!fulfilled) expect([s.w.fulfil.mock.calls, s.w.releaseHolds.mock.calls]).toEqual([[], []])
    }
  })
})

describe('the late-hold guard\'s marks (D215), on any order or number of the parcel: never automatic', () => {
  it('a hold mark (its release page waits) or a number kept live: one alert, even with Shopify In progress', async () => {
    for (const [marks, reason, lines] of [[{ held: [gid(1)], kept: [] }, 'held', held(1)], [{ held: [], kept: [X] }, 'kept', [`Why: Its number ${X} was kept live after a late hold.`, OWNER]]] as const) {
      const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
      s.deps.guard = vi.fn<AutoDeps['guard']>(async () => marks)
      expect(await autoFulfil(NOW, s.deps)).toMatchObject({ skipped: 1, fulfilled: 0 })
      expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:${reason}`, orders: [1], headline: `DTDC has parcel ${X}; Qimati1 was not fulfilled.`, lines }])
      expect(s.deps.guard).toHaveBeenCalledWith({ courier: 'DTDC', numbers: [X], orderIds: [gid(1)] }); expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('a kept number stops a club too; shadow records, alerts nobody; a guard read that fails decides nothing', async () => {
    const club = setup({ orders: [shopOrder(2), shopOrder(1)], slips: [slip(2, { number: X }, [[1, 'In progress']]), rider(1, 2, X)], trails: { [X]: PICKED } })
    club.deps.guard = async () => ({ held: [], kept: [X] })
    expect(await autoFulfil(NOW, club.deps)).toMatchObject({ skipped: 1, fulfilled: 0 }); expect(club.last()[X]).toMatchObject({ reason: 'kept' })
    const quiet = setup({ mode: 'shadow', orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    quiet.deps.guard = async () => ({ held: [gid(1)], kept: [] })
    await autoFulfil(NOW, quiet.deps)
    expect(quiet.named('auto.skipped').map(e => e.detail.reason)).toEqual(['held']); expect(quiet.alertCalls).toEqual([])
    const failing = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
    failing.deps.guard = async () => { throw new Error('The courier scan job could not read its rows.') }
    expect(await autoFulfil(NOW, failing.deps)).toMatchObject({ errors: 1, fulfilled: 0 }); expect(failing.last()[X]).toMatchObject({ decision: 'error' })
  })
})

describe('a quiet settle is bookkeeping, never a late page (lead\'s ruling after re-check 4; d9e63a7 stands)', () => {
  it('P1\'s parcel of its re-check-4 test (held 16:45, released at 09:05 the next morning and found with the courier, settled quietly): "kept" is the check that answers first', async () => {
    // P1's keptWorld (tests/slips-release-strip.test.ts), step for step.
    const pw = printWorld({ open: [slipOrder(1)] })
    seedRow(pw, slipOrder(1), { carrier: 'DTDC', tracking: { number: X, addressKey: 'k', ref: 'Qimati1' } }, SEEDED.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    pw.state.pages.get('seedpageQimati1')!.booked_number = X
    pw.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'proven', at: ms('2026-12-07T11:40:00Z'), by: 'pickup_completed' } as Picked]))
    pw.state.now = new Date('2026-12-08T03:35:00Z')
    await pw.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'released', by: 'order-watch' })
    await printSlips('staff', null, pw.deps).catch(() => null)
    expect([[...pw.state.kept], pw.row(1).held_at]).toEqual([[X], null]) // kept as a picked_up row; the hold mark cleared by the settle
    const pages: PageFact[] = pw.pagesOf(1).filter(p => p.state !== 'dropped').map(p => ({ order_id: p.order_id, booked_number: p.booked_number, batch_id: p.batch_id, printed_at: p.printed_at ?? null, state: p.state }))
    expect(pages).toContainEqual({ order_id: gid(1), booked_number: null, batch_id: null, printed_at: '2026-12-08T03:35:00.000Z', state: 'printed' })
    const proof = trail(['softdata_upload', '2026-12-07T05:00:00Z'], ['pickup_completed', '2026-12-07T11:40:00Z'])
    expect(latePage(pages, X, [{ id: gid(1), name: 'Qimati1', printed: SEEDED.toISOString() }], { at: ms('2026-12-07T11:40:00Z'), by: 'pickup_completed' }, 'DTDC', SEEDED.getTime())).toBeNull()
    // The job at 17:00 the next day: the hold mark is gone and the quiet page is no late page, so the kept number answers.
    const run = (kept: (n: string) => boolean) => {
      const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X })], trails: { [X]: proof }, pages })
      s.deps.guard = vi.fn<AutoDeps['guard']>(async ({ orderIds, numbers }) => ({ held: orderIds.filter(id => !!pw.state.rows.get(id)?.held_at), kept: numbers.filter(kept) }))
      return s
    }
    const s = run(n => pw.state.kept.has(n))
    expect(await autoFulfil(new Date('2026-12-08T11:30:00Z'), s.deps)).toMatchObject({ fulfilled: 0, skipped: 1, alerts: { raised: 1 } })
    expect([...s.raised.values()].map(alert => [alert.key, alert.lines])).toEqual([[`left_without_scan:auto:1:${X}:kept`, [`Why: Its number ${X} was kept live after a late hold.`, OWNER]]])
    // It is the only check holding this parcel: without its picked_up row the job would send it.
    expect(await autoFulfil(new Date('2026-12-08T11:30:00Z'), run(() => false).deps)).toMatchObject({ fulfilled: 1 })
  })
  it('the other quiet settle, an older order held at print released into the parcel (R4.5, after 15:00): the newest is free, so both go; the order number decides, never the print time', async () => {
    const pw = printWorld({ open: [onHold(as(7401)), as(7402)], decide: decideParcel })
    await print(pw) // 10:30: Qimati7402 books its number; Qimati7401 prints on hold, named on 7402's slip as coming from hold
    const number = pw.row(7402).strip.tracking!.number, e = watcher(pw)
    pw.state.now = ist('16:00'); e.change(7401, packing); await e.tick() // its hold lifted after 15:00: its release page waits
    pw.state.now = ist('16:05'); await print(pw) // P1 rides it on 7402's number quietly: no paper, the mark cleared
    expect([pw.row(7401).held_at, pw.row(7401).strip.ridesOn, pw.pagesOf(7401).filter(p => p.kind === 'released').map(p => [p.state, p.batch_id])]).toEqual([null, { order: 7402, number, courier: 'DTDC' }, [['printed', null]]])
    // Qimati7401's last page printed at 16:05, after Qimati7402's (10:30), yet 7402 is the newest: the order number decides. A
    // hold noticed on 7401 after its slip (15:55) is an older order's: both go, its hold already lifted (no release).
    const notice = (n: number) => vi.fn(async () => [{ fulfillmentOrder: `fo${n}`, at: ist('15:55').toISOString() }])
    const s = job(pw, { [number]: PICKED })
    s.deps.holds = notice(7401)
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 2, skipped: 0, alerts: { raised: 0 } })
    expect(s.w.calls).toEqual(['fulfil fo7402', 'fulfil fo7401'])
    // The same notice on Qimati7402, the newest though printed first: nothing is fulfilled.
    const newest = job(pw, { [number]: PICKED })
    newest.deps.holds = notice(7402)
    expect(await autoFulfil(NOW, newest.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
    expect([...newest.raised.keys()]).toEqual([`left_without_scan:auto:7402:${number}:held`])
  })
})
