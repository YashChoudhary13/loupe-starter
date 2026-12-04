// tests/demand-wants.test.ts — D188: Loupe's read of the account service's GET /loupe/wants. Injected fetch, no network.
import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { readWants } from '@/lib/demand/wants'

const env = { ACCOUNT_WANTS_URL: 'https://account.example.test/', ACCOUNT_WANTS_SECRET: 'test-secret' }
function fake(answer: () => Response | Promise<Response>) {
  const seen: { url: string; init: RequestInit | undefined }[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { seen.push({ url: String(url), init }); return answer() }) as unknown as typeof fetch
  return { seen, fetchImpl }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const row = { product_id: '1234567890', handle: 'jaipur-bags-001', title: 'Jaipur Bags 001 (Set of 3 Pouches)', image_url: 'https://cdn.shopify.com/s/files/1/x/files/a.jpg?v=17', quantity: 12, people: 3, last_at: '2026-12-04T06:30:00.000Z' }

describe('readWants', () => {
  it('reads a good answer in the order sent, with the bearer, no-store, and a 400 px picture', async () => {
    const { seen, fetchImpl } = fake(() => json({ products: [row, { ...row, product_id: '22', title: 'Tote 002', image_url: 'https://cdn.shopify.com/b.jpg', quantity: 1 }] }))
    expect(await readWants({ env, fetchImpl })).toEqual({ ok: true, dropped: 0, products: [
      { productId: '1234567890', title: 'Jaipur Bags 001 (Set of 3 Pouches)', imageUrl: 'https://cdn.shopify.com/s/files/1/x/files/a.jpg?v=17&width=400', quantity: 12 },
      { productId: '22', title: 'Tote 002', imageUrl: 'https://cdn.shopify.com/b.jpg?width=400', quantity: 1 },
    ] })
    expect(seen[0].url).toBe('https://account.example.test/loupe/wants')
    expect(new Headers(seen[0].init?.headers).get('authorization')).toBe('Bearer test-secret')
    expect(seen[0].init?.cache).toBe('no-store'); expect(seen[0].init?.redirect).toBe('error'); expect(seen[0].init?.signal).toBeInstanceOf(AbortSignal)
  })
  it('an empty list is ok and empty', async () => {
    expect(await readWants({ env, fetchImpl: fake(() => json({ products: [] })).fetchImpl })).toEqual({ ok: true, products: [], dropped: 0 })
  })
  it('drops rows with missing or wrong-typed fields and repeats, keeps the rest, and leaves out a picture that is not https', async () => {
    const answer = { products: [
      row,
      { ...row, product_id: '2', quantity: '5' }, { ...row, product_id: '3', quantity: 0 }, { ...row, product_id: '4', quantity: 1.5 },
      { ...row, product_id: 5 }, { ...row, product_id: '6', title: '' }, { ...row, product_id: '7', title: undefined }, null, 'x',
      { ...row }, // same product again
      { product_id: '8', title: 'No picture', quantity: 2, image_url: 'http://cdn.shopify.com/a.jpg' },
      { product_id: '9', title: 'Script', quantity: 2, image_url: 'javascript:alert(1)' },
      { product_id: '10', title: 'Null picture', quantity: 4, image_url: null }, // the service sends null for a product without one
    ] }
    const result = await readWants({ env, fetchImpl: fake(() => json(answer)).fetchImpl })
    expect(result).toEqual({ ok: true, dropped: 9, products: [
      { productId: '1234567890', title: row.title, imageUrl: 'https://cdn.shopify.com/s/files/1/x/files/a.jpg?v=17&width=400', quantity: 12 },
      { productId: '8', title: 'No picture', imageUrl: null, quantity: 2 },
      { productId: '9', title: 'Script', imageUrl: null, quantity: 2 },
      { productId: '10', title: 'Null picture', imageUrl: null, quantity: 4 },
    ] })
  })
  it('a list where no row can be read is a bad answer, not "no requests"', async () => {
    expect(await readWants({ env, fetchImpl: fake(() => json({ products: [{ id: 1, qty: 3 }] })).fetchImpl })).toMatchObject({ ok: false, error: 'bad_response' })
  })
  it('bad JSON and a missing products list are bad answers', async () => {
    expect(await readWants({ env, fetchImpl: fake(() => new Response('<html>oops</html>', { status: 200 })).fetchImpl })).toEqual({ ok: false, error: 'bad_response', detail: 'The answer was not JSON.' })
    for (const body of [{}, { products: {} }, [], null, 'products']) expect(await readWants({ env, fetchImpl: fake(() => json(body)).fetchImpl })).toMatchObject({ ok: false, error: 'bad_response' })
  })
  it('a non-200 answer is a bad answer naming the status, and what 401 and 404 mean on the account service', async () => {
    const read = (status: number) => readWants({ env, fetchImpl: fake(() => json({ error: { code: 'x' } }, status)).fetchImpl })
    expect(await read(500)).toEqual({ ok: false, error: 'bad_response', detail: 'The account service answered HTTP 500.' })
    expect(await read(401)).toMatchObject({ error: 'bad_response', detail: expect.stringContaining('does not match LOUPE_WANTS_SECRET') })
    expect(await read(404)).toMatchObject({ error: 'bad_response', detail: expect.stringContaining('Wants is off on the account service') })
  })
  it('a network failure is unreachable', async () => {
    const fetchImpl = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    expect(await readWants({ env, fetchImpl })).toEqual({ ok: false, error: 'unreachable', detail: 'fetch failed' })
  })
  it('a service that never answers is cut off at the timeout and is unreachable', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')))
    })) as unknown as typeof fetch
    const started = Date.now()
    expect(await readWants({ env, fetchImpl, timeoutMs: 30 })).toEqual({ ok: false, error: 'unreachable', detail: 'No answer within 0.03 s.' })
    expect(Date.now() - started).toBeLessThan(2_000)
  })
  it('without the URL or the secret, or with a plain-http URL elsewhere, it is not configured and asks nobody', async () => {
    const { seen, fetchImpl } = fake(() => json({ products: [] }))
    for (const bad of [{}, { ACCOUNT_WANTS_URL: env.ACCOUNT_WANTS_URL }, { ACCOUNT_WANTS_SECRET: 's' }, { ...env, ACCOUNT_WANTS_SECRET: '  ' }, { ...env, ACCOUNT_WANTS_URL: 'http://account.example.test' }, { ...env, ACCOUNT_WANTS_URL: 'account.example.test' }]) {
      expect(await readWants({ env: bad, fetchImpl })).toMatchObject({ ok: false, error: 'not_configured' })
    }
    expect(seen).toEqual([])
    expect(await readWants({ env: { ACCOUNT_WANTS_URL: 'http://localhost:8792', ACCOUNT_WANTS_SECRET: 's' }, fetchImpl })).toEqual({ ok: true, products: [], dropped: 0 })
    expect(seen[0].url).toBe('http://localhost:8792/loupe/wants')
  })
})
