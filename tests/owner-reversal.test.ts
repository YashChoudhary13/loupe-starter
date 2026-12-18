import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { markHoldListCheckedAction } from '@/app/(shell)/dispatch/hold-list-actions'
import { holdView } from '@/lib/flow/dispatch-views'
import { checkHoldList, holdFingerprint, holdTotals, printHoldList, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { recoverPackedAlerts } from '@/lib/flow/owner-cancel'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), alert: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: async () => ({}), actorFor: () => 'desk' }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: db.alert }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'test' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => db }))

const day = '2026-12-18', number = 'X123456', replacement = 'X123457'
const owner: HoldRow = { orderName: 'Qimati1', number, reason: 'Porter', courier: 'DTDC', section: 'owner' }
let rows: HoldRow[], strip: object
beforeEach(() => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  vi.resetAllMocks()
  rows = [{ ...owner }]
  strip = { ownerCancel: { number } }
  db.from.mockImplementation((table: string) => {
    const slip = { order_number: 1, strip }
    const query = {
      select: () => query, eq: () => query, in: () => ({ data: [slip] }),
      maybeSingle: async () => ({ data: table === 'hold_lists' ? { id: 'list', day, rows, printed_at: day + 'T11:02:00Z' } : slip }),
    }
    return query
  })
})
afterEach(() => vi.unstubAllEnvs())

it('refreshes the stop, courier change and replacement for Dispatch and a past-day reprint without rewriting the snapshot', async () => {
  expect((await holdListFor(day))?.rows).toEqual([owner])
  strip = {}
  expect((await holdListFor(day))?.rows[0]).toEqual({ ...owner, replacement: null })
  strip = { tracking: { number: replacement } }
  const deps = { ...holdListDeps(), markPrinted: async () => false, markChecked: async () => true, record: vi.fn() }
  const list = await printHoldList(new Date('2026-12-19T11:30:00Z'), 'desk', deps, { day })
  expect(list.rows).toEqual([{ ...owner, replacement }])
  const html = renderHoldList(list)
  expect(html).toContain('0 held · 1 label check')
  expect(html).toContain('Booked again as X123457: take off the old label only.')
  expect(html).not.toMatch(/do not give to DTDC|Every order ticked and its parcel set aside/)
  expect(await checkHoldList(day, 'desk', deps, holdFingerprint(list.rows))).toContain('Old labels removed: 1')
  expect(deps.record.mock.calls.at(-1)?.[2]).toEqual({ day, held: 0, labels: 1 })
  expect(rows).toEqual([owner])
})

it('returns the changed-list warning to Dispatch and supplies the new instructions on reload', async () => {
  const now = new Date(day + 'T11:03:00Z')
  const view = await holdView(now)
  expect(view.guarded).toBe(true)
  strip = {}
  expect(await markHoldListCheckedAction(day, holdFingerprint(view.list!.rows))).toEqual({
    ok: false, message: 'The list changed. Read it again, then confirm.',
  })
  expect((await holdView(now)).list!.rows).toEqual([{ ...owner, replacement: null }])
  vi.stubEnv('OWNER_CANCEL', undefined)
  expect(await holdView(now)).not.toHaveProperty('guarded')
})

it('refuses an old or missing confirmation before any write, then certifies the refreshed rows in one read', async () => {
  const deps = { ...holdListDeps(), load: vi.fn(holdListFor), markChecked: vi.fn(async () => true), record: vi.fn() }
  const shown = async () => holdFingerprint((await holdListFor(day))!.rows)
  const active = await shown()
  strip = {}
  const changed = await shown()
  strip = { tracking: { number: replacement } }
  const rebooked = await shown()
  strip = { tracking: { number: 'X123458' } }
  for (const stale of [undefined, active, changed, rebooked]) {
    await expect(checkHoldList(day, 'desk', deps, stale)).rejects.toThrow('The list changed. Read it again, then confirm.')
  }
  expect(deps.markChecked).not.toHaveBeenCalled()
  expect(deps.record).not.toHaveBeenCalled()
  deps.load.mockClear()
  expect(await checkHoldList(day, 'desk', deps, await shown())).toContain('Old labels removed: 1')
  expect(deps.load).toHaveBeenCalledTimes(1)
  expect(deps.record).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'hold_list.checked', { day, held: 0, labels: 1 }, 'desk')
})

it('distinguishes active, changed, rebooked, different labels and ordinary lines at equal counts', () => {
  const variants = [owner, { ...owner, replacement: null }, { ...owner, replacement }, { ...owner, number: replacement },
    { ...owner, orderName: 'Qimati2' }, { ...owner, section: 'keep' as const }]
  expect(new Set(variants.map(row => holdFingerprint([row]))).size).toBe(variants.length)
})

it('counts and prints separate parcels even when a snapshot names the stopped carrier', async () => {
  rows.push({ section: 'window', orderName: 'Qimati2', courier: 'DTDC', reason: 'Held', parcel: 1 })
  const list = (await holdListFor(day))!
  expect(holdTotals(list.rows)).toEqual({ held: 2 })
  expect(renderHoldList(list)).not.toContain('in 1&#39;s parcel')
  expect(rows[1].parcel).toBe(1)
})

it('restores the underlying hold alongside the label and keeps independent last-check instructions', async () => {
  const held: HoldRow = { ...owner, section: 'older', reason: 'held' }
  const keep: HoldRow = { ...owner, section: 'keep', reason: 'check' }
  rows = [{ ...owner, held }, keep]
  strip = { tracking: { number: replacement } }
  const display = (await holdListFor(day))!.rows
  expect(display).toEqual([{ ...owner, held, replacement }, held, keep])
  expect(holdTotals(display)).toEqual({ held: 1, labels: 1 })
  expect(renderHoldList((await holdListFor(day))!)).toContain('1 held · 1 label check')
})

it('recovers the printed correction using one team key for this reversal and the current number', async () => {
  strip = { tracking: { number: replacement } }
  db.rpc.mockResolvedValueOnce({ data: [{ order_number: 1, number, note: owner.reason, correction: true }] }).mockResolvedValueOnce({ data: [] })
  await recoverPackedAlerts()
  await recoverPackedAlerts()
  expect(db.alert).toHaveBeenCalledExactlyOnceWith({ kind: 'owner_cancel_late', key: 'owner_cancel_reversed:X123456',
    orders: [1], headline: 'Qimati1: booked again as X123457. Take off the old label X123456 only; the parcel goes.' })
})

it('shows a newer active stop once even though the saved list contains only the first label', async () => {
  strip = { ownerCancel: { number: replacement, note: 'Wait' } }
  const list = (await holdListFor(day))!
  expect(holdTotals(list.rows)).toEqual({ held: 1, labels: 1 })
  expect(renderHoldList(list)).toContain('X123457 · Wait')
  expect(rows).toEqual([owner])
})

it('uses the current instructions when a reversal races the first print stamp', async () => {
  const list = await printHoldList(new Date(day + 'T11:30:00Z'), 'desk', { ...holdListDeps(), record: vi.fn(),
    markPrinted: async () => { strip = { tracking: { number: replacement } }; return true } })
  expect(list.rows).toEqual([{ ...owner, replacement }])
})

it('does not tell the team to ship through another hold or a later stop', async () => {
  for (const keep_back of [true, false]) {
    strip = keep_back ? { tracking: { number: replacement } } : { ownerCancel: { number: replacement } }
    db.rpc.mockResolvedValueOnce({ data: [{ order_number: 1, number, note: owner.reason, correction: true, keep_back }] })
    await recoverPackedAlerts()
    const headline = db.alert.mock.calls.at(-1)?.[0].headline
    expect(headline).not.toContain('the parcel goes')
    expect(headline).toContain(keep_back ? 'Follow the other hold instructions' : 'The stop on X123457 still applies')
  }
})
