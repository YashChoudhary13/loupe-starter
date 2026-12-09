import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LocalObjectStore } from '@/lib/images/local-storage'

const mocks = vi.hoisted(() => ({ store: vi.fn() }))
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: mocks.store }))
import { GET, PUT, HEAD, OPTIONS } from '@/app/api/storage/object/route'
import { GET as download, HEAD as downloadHead } from '@/app/api/storage/object/[filename]/route'

describe('storage route cutover boundary', () => {
  it('keeps the endpoint closed for R2 and returns no configuration details on failure', async () => {
    mocks.store.mockReturnValue({})
    for (const route of [GET, PUT, HEAD, OPTIONS]) expect((await route(new Request('https://loupe.qimati-eng.site/api/storage/object'))).status).toBe(404)
    mocks.store.mockImplementation(() => { throw new Error('secret configuration') })
    const response = await GET(new Request('https://loupe.qimati-eng.site/api/storage/object'))
    expect(response.status).toBe(503); expect(await response.text()).toBe('')
  })
  it('serves verified local bytes with no operator cookie', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'loupe-route-')))
    try {
      const store = new LocalObjectStore({ root, publicBaseUrl: 'https://loupe.qimati-eng.site', signingSecret: 'ab'.repeat(32) })
      mocks.store.mockReturnValue(store)
      await store.putImmutable('originals/one.png', Buffer.from('exact'), 'image/png')
      const url = await store.presignGet('originals/one.png', 900)
      expect(new URL(url).pathname).toBe('/api/storage/object/one.png')
      const response = await download(new Request(url))
      expect(response.status).toBe(200); expect(await response.text()).toBe('exact')
      const head = await downloadHead(new Request(url, { method: 'HEAD' }))
      expect(head.status).toBe(200); expect(await head.text()).toBe('')
      expect(head.headers.get('Content-Type')).toBe('image/png')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
