import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ mode: 'off' as string, insert: vi.fn<(row: unknown) => Promise<{ error: unknown }>>(async () => ({ error: null })), raise: vi.fn<(alert: unknown) => Promise<string>>(async () => 'raised') }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: () => ({ insert: (row: unknown) => mocks.insert(row) }) }) }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: (alert: unknown) => mocks.raise(alert), openAlerts: vi.fn(), sendDoor: vi.fn(), whatsappText: vi.fn() }))
vi.mock('@/lib/env', () => ({ serverEnv: { get autoFulfil() { return mocks.mode }, dtdc: {}, delhiveryApiKey: '' } }))
import { recordUnreadableHoldNotice } from '@/lib/dispatch/auto-store'

// D217, re-check 7: an unreadable hold notice is kept in every mode, and told to the owner in both active modes.
describe('recordUnreadableHoldNotice', () => {
  beforeEach(() => { mocks.insert.mockClear(); mocks.raise.mockClear() })
  it('stores the row in every mode; alerts during both trial and live monitoring', async () => {
    const notice = { topic: 'fulfillment_holds/added', at: '2026-12-07T11:01:00.000Z', keys: ['hold'] }
    for (const mode of ['off', 'shadow', 'on']) { mocks.mode = mode; await recordUnreadableHoldNotice(notice) } // serverEnv.autoFulfil's three values
    expect(mocks.insert).toHaveBeenCalledTimes(3)
    expect(mocks.insert.mock.calls[0]?.[0]).toMatchObject({ entity_type: 'shopify_hold', event: 'shopify.hold_unreadable', detail: notice })
    expect(mocks.raise.mock.calls.map(([alert]) => (alert as { key: string }).key)).toEqual(Array(2).fill('left_without_scan:auto:hold_notice:2026-12-07'))
  })
  it('a row that could not be stored throws (the route answers 500) and tells nobody', async () => {
    mocks.mode = 'on'; mocks.insert.mockResolvedValueOnce({ error: { message: 'down' } })
    await expect(recordUnreadableHoldNotice({ topic: 'fulfillment_holds/added', at: '2026-12-07T11:01:00.000Z', keys: [] })).rejects.toThrow(/could not be recorded/)
    expect(mocks.raise).not.toHaveBeenCalled()
  })
})
