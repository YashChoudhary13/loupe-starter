import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalObjectStore } from '@/lib/images/local-storage'
import { storageResponse } from '@/lib/images/storage-http'
import { createImageObjectStore } from '@/lib/images/storage-factory'
import { R2ObjectStore } from '@/lib/images/storage'
import { STORAGE_ORIGINS } from '@/lib/images/storage-capability'

let root: string, store: LocalObjectStore
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'loupe-http-')))
  store = new LocalObjectStore({ root, publicBaseUrl: 'https://loupe.qimati-eng.site', signingSecret: 'ab'.repeat(32) })
})
afterEach(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }) })
const put = (url: string, body: string, headers: Record<string, string> = {}) => new Request(url, { method: 'PUT', body, headers: { 'Content-Type': 'image/jpeg', ...headers } })

describe('private image HTTP capabilities', () => {
  it.each(['original.png', 'original.webp', 'photo name.jpg'])('keeps the source filename in download URLs for Shopify: %s', async filename => {
    const key = `manual/example/${filename}`
    const url = new URL(await store.presignGet(key, 900))
    expect(decodeURIComponent(url.pathname.split('/').at(-1)!)).toBe(filename)
    expect(store.capabilities.verify(url, 'GET').key).toBe(key)
    expect(store.capabilities.verify(url, 'HEAD').key).toBe(key)
  })

  it('keeps issued extensionless download links valid and rejects a renamed signed path', async () => {
    await store.putImmutable('manual/photo.png', Buffer.from('image'), 'image/png')
    const url = new URL(await store.presignGet('manual/photo.png', 900))
    url.pathname = '/api/storage/object'
    const legacy = await storageResponse(new Request(url), store)
    expect(legacy.status).toBe(200)
    expect(await legacy.text()).toBe('image')
    url.pathname = '/api/storage/object/photo.webp'
    expect((await storageResponse(new Request(url), store)).status).toBe(403)
    url.pathname = '/api/storage/object/other.png'
    expect((await storageResponse(new Request(url), store)).status).toBe(403)
    const upload = new URL(await store.presignPut('manual/photo.png', 'image/png', 900))
    expect(upload.pathname).toBe('/api/storage/object')
    upload.pathname += '/photo.png'
    expect((await storageResponse(new Request(upload, { method: 'PUT' }), store)).status).toBe(403)
  })

  it('supports cookie-less upload, retry, GET and HEAD with exact bytes and private headers', async () => {
    const upload = await store.presignPut('manual/a.jpg', 'image/jpeg', 900, { maxBytes: 10, expectedBytes: 3 })
    expect((await storageResponse(put(upload, 'abc'), store)).status).toBe(200)
    expect((await storageResponse(put(upload, 'def'), store)).status).toBe(200)
    const url = await store.presignGet('manual/a.jpg', 900)
    const response = await storageResponse(new Request(url), store)
    expect(await response.text()).toBe('def')
    expect(response.headers.get('Content-Type')).toBe('image/jpeg')
    expect(response.headers.get('Content-Length')).toBe('3')
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox')
    const head = await storageResponse(new Request(url, { method: 'HEAD' }), store)
    expect(head.status).toBe(200); expect(await head.text()).toBe(''); expect(head.headers.get('Content-Length')).toBe('3')
  })
  it('rejects forged, expired and wrong-method tickets before reading or writing', async () => {
    const url = await store.presignGet('private/a.jpg', 60)
    expect((await storageResponse(put(url, 'x'), store)).status).toBe(403)
    const forged = new URL(url)
    const [payload, signature] = forged.searchParams.get('token')!.split('.')
    const cap = JSON.parse(Buffer.from(payload, 'base64url').toString()); cap.key = 'private/other.jpg'
    forged.searchParams.set('token', `${Buffer.from(JSON.stringify(cap)).toString('base64url')}.${signature}`)
    expect((await storageResponse(new Request(forged), store)).status).toBe(403)
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 61_000)
    expect((await storageResponse(new Request(url), store)).status).toBe(403)
    expect(await readdir(root)).toEqual([])
  })
  it('does not let upload tickets read bytes or grant listing', async () => {
    const url = await store.presignPut('private/a.jpg', 'image/jpeg', 900)
    expect((await storageResponse(new Request(url), store)).status).toBe(403)
    expect((await storageResponse(new Request(url, { method: 'HEAD' }), store)).status).toBe(403)
    expect((await storageResponse(new Request('https://loupe.qimati-eng.site/api/storage/object'), store)).status).toBe(403)
    expect((await storageResponse(new Request(`${url}&token=duplicate`), store)).status).toBe(403)
  })
  it('rejects wrong MIME, declared overflow, streamed overflow without length, and incomplete uploads', async () => {
    const url = await store.presignPut('manual/a.jpg', 'image/jpeg', 900, { maxBytes: 4, expectedBytes: 4 })
    expect((await storageResponse(put(url, '1234', { 'Content-Type': 'text/html' }), store)).status).toBe(400)
    expect((await storageResponse(put(url, '1234', { 'Content-Length': '999' }), store)).status).toBe(413)
    expect((await storageResponse(put(url, '12345'), store)).status).toBe(413)
    expect((await storageResponse(put(url, '123'), store)).status).toBe(400)
    expect(await store.head('manual/a.jpg')).toBeNull()
    expect(await readdir(join(root, 'tmp'))).toEqual([])
  })
  it.each(STORAGE_ORIGINS)('permits exact trusted origin %s and signed PUT preflight', async origin => {
    const url = await store.presignPut('manual/a.jpg', 'image/jpeg', 900)
    const preflight = await storageResponse(new Request(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' } }), store)
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin)
    expect(preflight.headers.has('Access-Control-Allow-Credentials')).toBe(false)
    expect((await storageResponse(put(url, 'abc', { Origin: origin }), store)).status).toBe(200)
  })
  it.each(['https://evil.example', 'https://loupe.qimati-eng.site.evil.example', 'null', 'http://loupe.qimati-eng.site'])('refuses origin %s', async origin => {
    const url = await store.presignPut('manual/a.jpg', 'image/jpeg', 900)
    const result = await storageResponse(put(url, 'abc', { Origin: origin }), store)
    expect(result.status).toBe(403); expect(result.headers.has('Access-Control-Allow-Origin')).toBe(false)
    expect(await readdir(root)).toEqual([])
  })
  it('serves old active content only as an attachment with inert MIME', async () => {
    await store.putImmutable('history/old.svg', Buffer.from('<svg onload="alert(1)"></svg>'), 'image/svg+xml')
    const response = await storageResponse(new Request(await store.presignGet('history/old.svg', 900)), store)
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(response.headers.get('Content-Disposition')).toBe('attachment')
    await response.arrayBuffer()
    await expect(store.presignPut('bad.svg', 'image/svg+xml', 900)).rejects.toThrow()
  })
  it('fails missing local objects without consulting R2, and hides filesystem errors', async () => {
    expect((await storageResponse(new Request(await store.presignGet('missing', 900)), store)).status).toBe(404)
    vi.spyOn(store, 'readStream').mockRejectedValue(new Error('/private/path/secret must not leak'))
    const error = await storageResponse(new Request(await store.presignGet('missing', 900)), store)
    expect(error.status).toBe(503); expect(await error.text()).toBe('')
  })
})

describe('explicit storage selection', () => {
  it('defaults to R2; local requires complete configuration and has no fallback', () => {
    expect(createImageObjectStore({ R2_ENDPOINT: 'https://example.com', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test', R2_BUCKET: 'test' })).toBeInstanceOf(R2ObjectStore)
    expect(createImageObjectStore({ IMAGE_STORAGE_DRIVER: 'local', IMAGE_STORAGE_ROOT: root, IMAGE_STORAGE_PUBLIC_URL: STORAGE_ORIGINS[1], IMAGE_STORAGE_SIGNING_SECRET: 'ab'.repeat(32) })).toBeInstanceOf(LocalObjectStore)
    expect(() => createImageObjectStore({ IMAGE_STORAGE_DRIVER: 'local' })).toThrow('IMAGE_STORAGE_ROOT')
    expect(() => createImageObjectStore({ IMAGE_STORAGE_DRIVER: 'typo' })).toThrow('must be r2 or local')
  })
  it('requires a strong key and a configured trusted HTTPS origin', () => {
    for (const publicBaseUrl of ['http://loupe.qimati-eng.site', 'https://attacker.example', 'https://loupe.qimati-eng.site/a', 'https://user:pass@loupe.qimati-eng.site']) {
      expect(() => new LocalObjectStore({ root, publicBaseUrl, signingSecret: 'ab'.repeat(32) })).toThrow()
    }
    expect(() => new LocalObjectStore({ root, publicBaseUrl: STORAGE_ORIGINS[1], signingSecret: 'short' })).toThrow()
  })
})
