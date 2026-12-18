import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ claim: vi.fn(), note: vi.fn(), operator: vi.fn(), cookie: vi.fn(), scan: vi.fn(), clientOptions: [] as unknown[] }))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: mocks.operator, requireOperatorIdForAction: mocks.cookie, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: (origin: string | null) => origin === 'https://ship.qimati-eng.site' }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { tokens = 'shared-tokens'; constructor(options: unknown) { mocks.clientOptions.push(options) } } }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ readDispatchOrder: vi.fn(), createFulfillment: vi.fn(), releaseHolds: vi.fn(), updateFulfilmentTracking: vi.fn(), dispatchShopifyError: (cause: unknown) => (cause instanceof Error ? cause.message : 'x') }))
vi.mock('@/lib/flow/owner-cancel', () => ({ ownerCancelNote: mocks.note }))
vi.mock('@/lib/dispatch/store', () => ({ supabasePushStore: () => ({ claimTracking: mocks.claim }), addScanRow: vi.fn(), openScanParcel: vi.fn(), parcelRowsOf: vi.fn(), openRowsWithNumber: vi.fn() }))
vi.mock('@/lib/slips/store', () => ({ cancelledSlips: vi.fn(), slipsListing: vi.fn() }))
vi.mock('@/lib/dispatch/scan', () => ({ scanParcel: mocks.scan }))
vi.mock('@/lib/dispatch/scan-slips', () => ({ extraSlips: vi.fn(), ridersOf: vi.fn(), scanLiveSlips: vi.fn(), scanRowsByNumbers: vi.fn() }))
import { POST } from '@/app/api/dispatch/scan/route'
import { scanLiveSlips, scanRowsByNumbers } from '@/lib/dispatch/scan-slips'

const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request('https://ship.qimati-eng.site/api/dispatch/scan', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', host: 'ship.qimati-eng.site', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
const sheet = { number: 'X1234567', lines: [{ orderId: 'gid://shopify/Order/2', kind: 'fulfil' }, { orderId: 'gid://shopify/Order/1', kind: 'lifted' }, { orderId: 'missing:7', kind: 'skip' }] }
beforeEach(() => { vi.clearAllMocks(); mocks.clientOptions.length = 0; mocks.cookie.mockResolvedValue({ id: 'u1' }); mocks.operator.mockResolvedValue({ id: 'u1', email: 'packing@example.test' }) })

describe('POST /api/dispatch/scan (D191)', () => {
  it('scans as the signed-in operator with a single-attempt writer, and passes the confirm on', async () => {
    mocks.scan.mockResolvedValue({ tone: 'green', title: 'Fulfilled', say: '', number: 'X1234567', order: 'Qimati2', lines: [], fulfilled: 2 })
    const response = await post({ code: 'x1234567', confirm: sheet, by: 'forged@example.test' })
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ tone: 'green', fulfilled: 2 })
    expect(mocks.scan.mock.calls[0][0]).toBe('x1234567'); expect(await mocks.scan.mock.calls[0][1]).toBe('packing@example.test'); expect(mocks.scan.mock.calls[0][3]).toEqual(sheet)
    expect(mocks.clientOptions[0]).toBeUndefined(); expect(mocks.clientOptions[1]).toEqual(expect.objectContaining({ retryDelaysMs: [0], tokens: 'shared-tokens' }))
  })
  it('reads the carrying slip and the listed partners through the scan\'s own readers, which carry the stored lines (ED2)', async () => {
    mocks.scan.mockResolvedValue({ tone: 'amber', title: 'Not a Loupe number', say: '', number: 'X1', order: null, lines: [], fulfilled: 0 })
    await post({ code: 'X1234567' })
    const deps = mocks.scan.mock.calls[0][2]
    await deps.liveSlips('X1234567'); await deps.slipsByNumbers([7])
    expect(vi.mocked(scanLiveSlips)).toHaveBeenCalledWith('X1234567'); expect(vi.mocked(scanRowsByNumbers)).toHaveBeenCalledWith([7])
  })
  it('accepts the page on its own host (the twin, a face behind a proxy) and refuses any other origin', async () => {
    mocks.scan.mockResolvedValue({ tone: 'amber', title: 'Not a Loupe number', say: '', number: 'X1', order: null, lines: [], fulfilled: 0 })
    expect((await post({ code: 'X1234567' }, { origin: 'http://localhost:7004', host: 'localhost:7004' })).status).toBe(200)
    expect((await post({ code: 'X1234567' }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await post({ code: 'X1234567' }, { origin: '' })).status).toBe(403)
    expect((await post({ code: 'X1234567' }, { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await post('{not json')).status).toBe(400)
    expect((await post({ code: 5 })).status).toBe(400)
    expect(mocks.scan).toHaveBeenCalledTimes(1)
  })
  it('sends nothing when nobody is signed in, or the confirm is not what a sheet shows', async () => {
    mocks.cookie.mockRejectedValueOnce(new Error('Sign in again.'))
    expect(await (await post({ code: 'X1234567' })).json()).toMatchObject({ tone: 'red', say: 'Sign in again. Nothing was sent.' })
    for (const bad of [{ ...sheet, number: 5 }, { ...sheet, lines: [] }, { ...sheet, lines: [{ orderId: '1; drop', kind: 'fulfil' }] }, { ...sheet, lines: [{ orderId: 'gid://shopify/Order/1', kind: 'finish' }] }])
      expect((await (await post({ code: 'X1234567', confirm: bad })).json()).tone).toBe('red')
    expect(mocks.scan).not.toHaveBeenCalled()
  })
  it('D222 times the owner lookup and guarded claim under lookup and save', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      mocks.note.mockImplementation(async () => { clock += 7 })
      mocks.claim.mockImplementation(async () => { clock += 11 })
      mocks.scan.mockImplementationOnce(async (_, by, deps) => {
        await by
        await deps.ownerCancelNote()
        await deps.store.claimTracking()
        return { fulfilled: 0 }
      })
      expect((await (await post({ code: 'X1234567' })).json()).ms).toMatchObject({ lookup: 7, save: 11 })
    } finally { spy.mockRestore(); vi.unstubAllEnvs() }
  })
  it('reports the server\'s milliseconds per stage in the answer and as Server-Timing', async () => {
    mocks.scan.mockResolvedValue({ tone: 'green', title: 'Fulfilled', say: '', number: 'X1234567', order: 'Qimati2', lines: [], fulfilled: 1 })
    const response = await post({ code: 'X1234567' })
    const body = await response.json()
    expect(body.ms).toEqual({ lookup: expect.any(Number), read: expect.any(Number), fulfil: expect.any(Number), save: expect.any(Number), total: expect.any(Number) })
    expect(response.headers.get('server-timing')).toMatch(/^lookup;dur=\d+, read;dur=\d+, fulfil;dur=\d+, save;dur=\d+, total;dur=\d+$/)
  })
})
