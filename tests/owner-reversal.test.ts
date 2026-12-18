import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { markHoldListCheckedAction } from '@/app/(shell)/dispatch/hold-list-actions'
import { holdView } from '@/lib/flow/dispatch-views'
import { checkHoldList, ensureHoldList, holdFingerprint, holdListDue, holdTotals, printHoldList, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { ownerCancelsIn, recoverPackedAlerts } from '@/lib/flow/owner-cancel'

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

it('recovers the printed correction using one team key and a stable instruction for the old label', async () => {
  strip = { tracking: { number: replacement } }
  db.rpc.mockResolvedValueOnce({ data: [{ order_number: 1, number, note: owner.reason, correction: true }] }).mockResolvedValueOnce({ data: [] })
  await recoverPackedAlerts()
  await recoverPackedAlerts()
  expect(db.alert).toHaveBeenCalledExactlyOnceWith({ kind: 'owner_cancel_late', key: 'owner_cancel_reversed:X123456',
    orders: [1], headline: 'Qimati1: old label X123456 is cancelled; take it off. Follow the current slip and the hold list.' })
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

const warning = 'Cancelled DTDC bookings could not be read. Ask the owner before giving any parcel to DTDC.'
const now = new Date(day + 'T11:03:00Z')
it('shows and prints the stored instructions if the live slip is missing, and refuses to certify them', async () => {
  const from = db.from.getMockImplementation()!
  db.from.mockImplementation(table => {
    const query = from(table)
    if (table === 'slip_prints') query.in = () => ({ data: [] })
    return query
  })
  const deps = { ...holdListDeps(), record: vi.fn(), markPrinted: async () => false, markChecked: vi.fn() }
  expect((await holdView(now)).list).toMatchObject({ rows: [owner], ownerUnread: true })
  const html = renderHoldList(await printHoldList(now, 'desk', deps))
  expect(html.split(warning)).toHaveLength(2)
  expect(html.indexOf(warning)).toBeLessThan(html.indexOf('X123456 · Porter'))
  await expect(checkHoldList(day, 'desk', deps, holdFingerprint(rows))).rejects.toThrow(warning)
  expect(deps.markChecked).not.toHaveBeenCalled()
})

it('returns paper after a failed post-stamp read and lets the PC claim the recovered list once', async () => {
  const load = vi.fn(holdListFor)
  const deps = { ...holdListDeps(), load, record: vi.fn(), markWarningPrinted: async () => true, markAutoPrinted: vi.fn(async () => true),
    markPrinted: vi.fn(async () => false).mockImplementationOnce(async () => {
      load.mockRejectedValueOnce(new Error('unread'))
      return true
    }) }
  const print = () => printHoldList(now, 'pc', deps, { auto: true })
  const first = await print()
  expect(first.rows).toEqual([owner])
  expect(renderHoldList(first)).toContain(warning)
  expect(deps.markAutoPrinted).not.toHaveBeenCalled()
  expect(holdListDue(now, first)).toBe(true)
  strip = { tracking: { number: replacement } }
  const retry = await print()
  expect(retry.rows).toEqual([{ ...owner, replacement }])
  expect(renderHoldList(retry)).not.toContain(warning)
  expect(deps.markAutoPrinted).toHaveBeenCalledOnce()
})

it('persists a failed window read through cron, view and automatic print, then fills only the missing labels', async () => {
  let stored: Record<string, unknown> | null = null, failing = true, warned = false
  const from = db.from.getMockImplementation()!
  db.from.mockImplementation(table => {
    if (table === 'hold_lists') {
      const query = {
        select: () => query, eq: () => query, maybeSingle: async () => ({ data: stored }),
        upsert: (row: object) => { stored = { ...row, id: 'list' }; return { select: () => ({ data: [stored] }) } },
        update: (patch: object) => { Object.assign(stored!, patch); return query },
      }
      return query
    }
    if (table === 'number_cancels') {
      const query = { select: () => query, eq: () => query, order: () => query, gte: () => query,
        lt: () => failing ? { error: {} } : { count: 1, data: [{ order_id: 'one', order_number: 1, note: owner.reason, number }] } }
      return query
    }
    return from(table)
  })
  const deps = { ...holdListDeps(), record: vi.fn(), openOrders: vi.fn(async () => ({ orders: [], truncated: false })),
    markWarningPrinted: async () => { if (warned) return false; warned = true; return true },
    markAutoPrinted: vi.fn(async () => true), markPrinted: vi.fn(async () => true) }
  expect(await ensureHoldList(day, 'cron', deps)).toMatchObject({ rows: [], ownerUnread: true })
  expect(stored).toMatchObject({ owner_unread: true })
  expect((await holdView(now)).list?.ownerUnread).toBe(true)
  const print = () => printHoldList(now, 'pc', deps, { auto: true })
  expect(renderHoldList(await print())).toContain(warning)
  expect(deps.markAutoPrinted).not.toHaveBeenCalled()
  await expect(print()).rejects.toThrow('already printed')
  expect(holdListDue(now, { rows: [], autoPrintedAt: null, ownerUnread: true, warningPrinted: true })).toBe(false)
  failing = false
  expect((await holdView(now)).list?.rows).toEqual([owner])
  expect(stored).toMatchObject({ rows: [], owner_unread: true })
  const retry = await print()
  expect(renderHoldList(retry)).not.toContain(warning)
  expect(stored).toMatchObject({ owner_unread: false, rows: [owner] })
  expect(retry.rows).toEqual([owner])
  expect(deps.openOrders).toHaveBeenCalledOnce()
  expect(deps.markAutoPrinted).toHaveBeenCalledOnce()
})

it.each([2, null, undefined])('rejects an incomplete window or missing count (%s)', async count => {
  const q = { select: vi.fn(() => q), eq: () => q, order: () => q, gte: () => q, lt: () => ({ count, data: [owner] }) }
  db.from.mockReturnValue(q)
  await expect(ownerCancelsIn(day)).rejects.toThrow('could not be read')
  expect(q.select).toHaveBeenCalledWith(expect.any(String), { count: 'exact' })
})
