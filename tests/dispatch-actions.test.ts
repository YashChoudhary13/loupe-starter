import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ operator: vi.fn(), stage: vi.fn(), push: vi.fn(), scan: vi.fn(), clientOptions: [] as unknown[] }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { tokens = 'shared-tokens'; constructor(options: unknown) { mocks.clientOptions.push(options) } } }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ readDispatchOrder: vi.fn(), createFulfillment: vi.fn(), releaseHolds: vi.fn(), dispatchShopifyError: (cause: unknown) => (cause instanceof Error ? cause.message : 'x') }))
vi.mock('@/lib/dispatch/store', () => ({ stageTracking: mocks.stage, groupOrder: vi.fn(), ungroupOrder: vi.fn(), discardParcel: vi.fn(), supabasePushStore: () => ({}), addScanRow: vi.fn(), openScanParcel: vi.fn(), parcelRowsOf: vi.fn(), releasedIn: vi.fn() }))
vi.mock('@/lib/dispatch/push', () => ({ pushParcel: mocks.push }))
vi.mock('@/lib/dispatch/scan', () => ({ scanParcel: mocks.scan }))
vi.mock('@/lib/slips/store', () => ({ liveSlips: vi.fn(), cancelledSlips: vi.fn(), slipsListing: vi.fn(), loadRowsByNumbers: vi.fn() }))
import { pushParcelAction, scanParcelAction, stageTrackingAction } from '@/app/(shell)/dispatch/actions'

const PARCEL = '3f0c5a0e-6d0b-4a53-9d2e-0a4a3b1f7c11'
const expected = () => ({ carrier: 'DTDC', tracking: 'X1234567', orderIds: ['gid://shopify/Order/1'] })
beforeEach(() => { vi.clearAllMocks(); mocks.clientOptions.length = 0; mocks.operator.mockResolvedValue({ id: 'u1', email: 'owner@example.test', name: 'Owner', role: 'admin' }) })

describe('dispatch actions', () => {
  it('takes the actor from the session, never from the browser', async () => {
    mocks.stage.mockResolvedValue(undefined)
    expect(await stageTrackingAction({ orderId: '1', orderName: 'Qimati1', tracking: 'X1234567', by: 'forged@example.test' } as never)).toEqual({ ok: true, message: 'Saved.' })
    expect(mocks.stage).toHaveBeenCalledWith({ orderId: '1', orderName: 'Qimati1', tracking: 'X1234567', carrier: undefined, by: 'owner@example.test' })
  })
  it('returns the refusal as a sentence', async () => {
    mocks.stage.mockRejectedValue(new Error('A tracking number is 6 to 30 characters.'))
    expect(await stageTrackingAction({ orderId: '1', orderName: 'Qimati1', tracking: 'X1' })).toEqual({ ok: false, message: 'A tracking number is 6 to 30 characters.' })
  })
  it('refuses when nobody is signed in, before any work', async () => {
    mocks.operator.mockRejectedValue(new Error('Sign in again.'))
    expect((await pushParcelAction(PARCEL, expected())).ok).toBe(false); expect(mocks.push).not.toHaveBeenCalled()
  })
  it('pushes with a single-attempt writer that shares the reader\'s token manager, and forwards what was confirmed', async () => {
    mocks.push.mockResolvedValue([{ orderId: 'gid://shopify/Order/1', orderName: 'Qimati1', status: 'fulfilled', message: 'Fulfilled with DTDC X1234567.' }])
    const outcome = await pushParcelAction(PARCEL, expected())
    expect(outcome).toMatchObject({ ok: true, message: '1 order fulfilled.' })
    expect(mocks.clientOptions[0]).toBeUndefined()
    expect(mocks.clientOptions[1]).toEqual(expect.objectContaining({ retryDelaysMs: [0], tokens: 'shared-tokens' }))
    expect(typeof (mocks.clientOptions[1] as { fetchImpl?: unknown }).fetchImpl).toBe('function')
    expect(mocks.push.mock.calls[0].slice(0, 2)).toEqual([PARCEL, 'owner@example.test'])
    expect(mocks.push.mock.calls[0][3]).toEqual(expected())
  })
  it('rejects a parcel id that is not a uuid', async () => { expect((await pushParcelAction('1; drop table', expected())).ok).toBe(false); expect(mocks.push).not.toHaveBeenCalled() })
  it('rejects confirmed values that are not a carrier, a number and 1-50 Shopify order ids', async () => {
    for (const bad of [
      { ...expected(), carrier: 7 },
      { ...expected(), tracking: null },
      { ...expected(), orderIds: [] },
      { ...expected(), orderIds: ['1; drop table'] },
      { ...expected(), orderIds: Array.from({ length: 51 }, (_, n) => `gid://shopify/Order/${n + 1}`) },
      undefined,
    ]) expect((await pushParcelAction(PARCEL, bad as never)).ok).toBe(false)
    expect(mocks.push).not.toHaveBeenCalled()
  })
})

describe('the scan action (D191)', () => {
  const sheet = { number: 'X1234567', lines: [{ orderId: 'gid://shopify/Order/2', kind: 'fulfil' }, { orderId: 'gid://shopify/Order/1', kind: 'release' }, { orderId: 'missing:7', kind: 'skip' }] }
  it('scans as the signed-in operator with a single-attempt writer, and passes the confirm on', async () => {
    mocks.scan.mockResolvedValue({ tone: 'green', title: 'Fulfilled', say: '', number: 'X1234567', order: 'Qimati2', lines: [], fulfilled: 2 })
    expect(await scanParcelAction('x1234567', sheet as never)).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(mocks.scan.mock.calls[0][0]).toBe('x1234567'); expect(mocks.scan.mock.calls[0][1]).toBe('owner@example.test'); expect(mocks.scan.mock.calls[0][3]).toEqual(sheet)
    expect(mocks.clientOptions[1]).toEqual(expect.objectContaining({ retryDelaysMs: [0], tokens: 'shared-tokens' }))
  })
  it('refuses before any work when nobody is signed in, or the confirm is not a sheet', async () => {
    mocks.operator.mockRejectedValueOnce(new Error('Sign in again.'))
    expect(await scanParcelAction('X1234567')).toMatchObject({ tone: 'red', say: 'Sign in again. Nothing was sent.' })
    for (const bad of [{ ...sheet, number: 5 }, { ...sheet, lines: [] }, { ...sheet, lines: [{ orderId: '1; drop', kind: 'fulfil' }] }, { ...sheet, lines: [{ orderId: 'gid://shopify/Order/1', kind: 'ship it' }] }, null])
      expect((await scanParcelAction('X1234567', bad as never)).tone).toBe('red')
    expect(mocks.scan).not.toHaveBeenCalled()
  })
})
