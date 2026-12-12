import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ find: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { agentSecret: 'a'.repeat(64) } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: vi.fn() }))
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: vi.fn() }))
vi.mock('@/lib/agent-intake/drafts', async (original) => ({ ...(await original<typeof import('@/lib/agent-intake/drafts')>()), findAgentDraft: mocks.find }))

import { GET } from '@/app/api/agent/drafts/route'
import { parseDraftKey } from '@/lib/agent-intake/drafts'

const get = (query: string, token: string | null = 'a'.repeat(64)) =>
  GET(new Request(`http://localhost:3000/api/agent/drafts?${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }))

beforeEach(() => vi.clearAllMocks())

describe('agent draft lookup (D209)', () => {
  it('reads a variant SKU as its draft and refuses anything that is not a SKU or handle', () => {
    expect(parseDraftKey(' bk820-c-black ', null)).toEqual({ column: 'reserved_sku', value: 'BK820' })
    expect(parseDraftKey(null, 'Bracelet-Kada-820')).toEqual({ column: 'reserved_handle', value: 'bracelet-kada-820' })
    expect(() => parseDraftKey('820', null)).toThrow(/BK820/)
    expect(() => parseDraftKey(null, 'a,b.or(1)')).toThrow(/handle/)
    expect(() => parseDraftKey(null, null)).toThrow(/sku/)
  })

  it('needs the agent secret', async () => {
    expect((await get('sku=BK820', null)).status).toBe(401)
    expect((await get('sku=BK820', 'b'.repeat(64))).status).toBe(401)
    expect(mocks.find).not.toHaveBeenCalled()
  })

  it('returns every picture with the intake id that replaces= takes, also one with no agent batch', async () => {
    mocks.find.mockResolvedValue({
      id: 'd1', sku: 'BK820', handle: 'bracelet-kada-820', status: 'published', shopifyProductId: 'gid://shopify/Product/1', publishedAt: null, pricePaise: 15000, stock: 0,
      images: [{ intakeId: 'f1', filename: 'by-hand.jpeg', position: 1, colour: 'Black', versionNo: 0, shopifyMediaId: 'gid://shopify/MediaImage/9', agentBatch: null, rawFilename: 'IMG1.jpeg', rawUrl: 'https://store.example/raw' }],
      variants: [{ position: 0, option: 'Black', size: null, stock: 3 }],
    })
    const response = await get('sku=BK820-C-BLACK')
    expect(response.status).toBe(200)
    expect(mocks.find).toHaveBeenCalledWith({ column: 'reserved_sku', value: 'BK820' })
    const body = await response.json()
    expect(body.draft.images).toEqual([{ intake_id: 'f1', filename: 'by-hand.jpeg', position: 1, colour: 'Black', version_no: 0, shopify_media_id: 'gid://shopify/MediaImage/9', agent_batch: null, raw_filename: 'IMG1.jpeg', raw_url: 'https://store.example/raw' }])
    expect(body.draft.variants[0]).toMatchObject({ option: 'Black', stock: 3 })
  })

  it('says 404 for an unknown SKU and 400 for a bad one', async () => {
    mocks.find.mockResolvedValue(null)
    expect((await get('sku=BK999')).status).toBe(404)
    expect((await get('sku=nope')).status).toBe(400)
  })
})
