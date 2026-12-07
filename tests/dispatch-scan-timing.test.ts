import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanParcel, type ScanDeps, type ScanOutcome } from '@/lib/dispatch/scan'
import { covered, serverTiming, stageTimer, timed } from '@/lib/dispatch/scan-timing'
import { gid, shopOrder, slip, world } from './helpers/scan-world'

/**
 * How long a scan takes with D133's measured latencies (250 ms a database round trip, 470 ms a Shopify read) and 1 s a
 * Shopify write, under a controlled clock. Each fake call costs what its real store function costs in round trips today:
 * openScanParcel two (the parcel, then its row back from the insert) with its history row alongside, addScanRow two (the
 * parcel's rows, then the insert) with its history row alongside, openRowsWithNumber two once a parcel carries the number, every other call one. The sign-in
 * check runs beside the first reads, as scan-server starts it.
 *
 * Before this change (0bf9248), measured the same way with that version's round trips (openScanParcel four, addScanRow
 * four, the sign-in first, every read one after another, a second Shopify read before each fulfilment): a plain parcel
 * 6.2 s; a club of three 2.5 s to the sheet and 13.3 s from the tap; a club with a held older order 11.6 s from the tap.
 */
const DB = 250, READ = 470, WRITE = 1000
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
function slow(w: ReturnType<typeof world>): ScanDeps {
  const d = w.deps
  const wrap = <A extends unknown[], R>(fn: (...a: A) => Promise<R>, ms: number) => async (...a: A) => { const r = await fn(...a); await sleep(ms); return r }
  return {
    ...d,
    readOrder: wrap(d.readOrder, READ), fulfil: wrap(d.fulfil, WRITE), releaseHolds: wrap(d.releaseHolds, WRITE),
    liveSlips: wrap(d.liveSlips, DB), cancelledSlips: wrap(d.cancelledSlips, DB), slipsListing: wrap(d.slipsListing, DB), slipsByNumbers: wrap(d.slipsByNumbers, DB),
    ridersOf: wrap(d.ridersOf, DB), parcelRowsOf: wrap(d.parcelRowsOf, DB),
    openRowsWithNumber: async n => { const twice = w.parcels.some(p => p.tracking_number === n); const r = await d.openRowsWithNumber(n); await sleep(twice ? 2 * DB : DB); return r },
    openParcel: async input => { const r = await d.openParcel(input); await sleep(2 * DB); return { ...r, recorded: sleep(DB) } },
    addRow: async (...args) => { const r = await d.addRow(...args); await sleep(2 * DB); return r && { ...r, recorded: sleep(DB) } },
    store: { ...d.store, claim: wrap(d.store.claim, DB), fail: wrap(d.store.fail, DB), finish: wrap(d.store.finish, DB), markPushed: wrap(d.store.markPushed, DB), record: wrap(d.store.record, DB) },
  }
}
const signedIn = () => sleep(DB).then(() => 'packing@example.test')
async function clocked(run: () => Promise<ScanOutcome>): Promise<{ ms: number; outcome: ScanOutcome }> {
  const t0 = Date.now(), pending = run()
  await vi.runAllTimersAsync()
  const outcome = await pending
  return { ms: Date.now() - t0, outcome }
}
afterEach(() => { vi.useRealTimers() })

describe('a scan\'s time with Loupe\'s measured latencies (D133)', () => {
  const X = 'X1000000001'
  it('a plain parcel: 3.2 s (6.2 s before)', async () => {
    vi.useFakeTimers()
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const { ms, outcome } = await clocked(() => scanParcel(X, signedIn(), slow(w)))
    expect(outcome.title).toBe('Fulfilled'); expect(w.fulfil).toHaveBeenCalledTimes(1)
    console.log(`plain parcel: ${ms} ms`)
    expect(ms).toBeLessThanOrEqual(3300)
  })
  it('a club of three: 1.2 s to the sheet (2.5 s before), 5.9 s from the tap (13.3 s before)', async () => {
    vi.useFakeTimers()
    const w = world([shopOrder(3), shopOrder(2), shopOrder(1)], [slip(3, { number: X }, [[1, 'In progress'], [2, 'In progress']]), slip(1, null), slip(2, null)])
    const deps = slow(w)
    const sheet = await clocked(() => scanParcel(X, signedIn(), deps))
    const tap = await clocked(() => scanParcel(X, signedIn(), deps, sheet.outcome.confirm))
    expect(tap.outcome).toMatchObject({ title: 'Fulfilled', fulfilled: 3 })
    for (const n of [1, 2, 3]) expect(w.shop.get(gid(n))!.fulfillments).toHaveLength(1)
    console.log(`club of three: sheet ${sheet.ms} ms, tap ${tap.ms} ms`)
    expect(sheet.ms).toBeLessThanOrEqual(1300); expect(tap.ms).toBeLessThanOrEqual(6000)
  })
  it('a club with an older order held at print: its release and fulfilment after the carrying order, 7.4 s from the tap (11.6 s before)', async () => {
    vi.useFakeTimers()
    const w = world([shopOrder(2), shopOrder(1, 'ON_HOLD')], [slip(2, { number: X }, [[1, 'HOLD']]), slip(1, null)])
    const deps = slow(w)
    const sheet = await clocked(() => scanParcel(X, signedIn(), deps))
    const tap = await clocked(() => scanParcel(X, signedIn(), deps, sheet.outcome.confirm))
    expect(tap.outcome).toMatchObject({ title: 'Fulfilled', fulfilled: 2 })
    console.log(`held club: tap ${tap.ms} ms`)
    expect(tap.ms).toBeLessThanOrEqual(7500)
  })
  it('a refused sign-in wins over whatever the reads found: nothing is written, nothing is answered', async () => {
    const w = world([shopOrder(1)], [slip(1, { number: X })])
    const refused = () => { const p = Promise.reject(new Error('Sign in again.')); p.catch(() => undefined); return p }
    await expect(scanParcel(X, refused(), w.deps)).rejects.toThrow('Sign in again.')
    w.deps.liveSlips = async () => { throw new Error('Printed slips could not be read.') }
    await expect(scanParcel(X, refused(), w.deps)).rejects.toThrow('Sign in again.')
    expect(w.events).toEqual([]); expect(w.fulfil).not.toHaveBeenCalled(); expect(w.parcels).toEqual([])
  })
})

describe('the stage timer', () => {
  it('counts the time a stage was running, overlapping calls once', () => {
    expect(covered([[0, 100], [50, 150], [300, 400]])).toBe(250)
    expect(covered([[10, 20], [0, 100]])).toBe(100)
    expect(covered([])).toBe(0)
  })
  it('wraps the named calls only, keeps their results and failures, and writes the header', async () => {
    let t = 0
    const timer = stageTimer(() => t)
    const deps = timed({ read: async () => { t += 470; return 'order' }, fail: async () => { t += 250; throw new Error('db down') }, plain: () => 'untouched' }, timer, { read: 'read', fail: 'lookup' })
    expect(await deps.read()).toBe('order')
    await expect(deps.fail()).rejects.toThrow('db down')
    expect(deps.plain()).toBe('untouched')
    expect(timer.snapshot()).toEqual({ lookup: 250, read: 470, fulfil: 0, save: 0, total: 720 })
    expect(serverTiming(timer.snapshot())).toBe('lookup;dur=250, read;dur=470, fulfil;dur=0, save;dur=0, total;dur=720')
  })
})
