import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkHoldList, holdTotals, printHoldList, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { recoverPackedAlerts } from '@/lib/flow/owner-cancel'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), alert: vi.fn() }))
vi.mock('server-only', () => ({}))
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
      maybeSingle: async () => ({ data: table === 'hold_lists' ? { day, rows, printed_at: day + 'T11:02:00Z' } : slip }),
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
  expect(await checkHoldList(day, 'desk', deps)).toContain('Old labels removed: 1')
  expect(deps.record.mock.calls.at(-1)?.[2]).toEqual({ day, held: 0, labels: 1 })
  expect(rows).toEqual([owner])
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
