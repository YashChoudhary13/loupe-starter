/** D241: the size picture goes to Shopify behind the product's own pictures and never disturbs them. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProductSetArgs } from '@/lib/shopify/product-set'

const productSet = vi.fn<(client: unknown, args: ProductSetArgs) => Promise<{ id: string }>>(async () => ({ id: 'gid://shopify/Product/10' }))
let media: { id: string; status: string }[] = []
vi.mock('@/lib/shopify/product-set', async (actual) => ({
  ...(await actual<typeof import('@/lib/shopify/product-set')>()),
  productSet: async (client: unknown, args: ProductSetArgs) => {
    media = (args.files ?? []).map((file, i) => ({ id: file.mediaId ?? `new-${i}`, status: 'READY' }))
    return productSet(client, args)
  },
  readProductByHandle: async () => null,
  readProductMedia: async () => media,
  primaryLocationId: async () => 'gid://shopify/Location/1',
}))
vi.mock('@/lib/shopify/publications', () => ({ publishToSalesChannels: async () => [] }))
vi.mock('@/lib/shopify/gst-switch', async (actual) => ({ ...(await actual<typeof import('@/lib/shopify/gst-switch')>()), readGstInclusive: async () => false }))

import { publishProduct } from '@/lib/publish/publish-product'
import type { ShopifyClient } from '@/lib/shopify/client'

const picture = (n: number, id: string | null = null) => ({
  image_version_id: `v${n}`, position: n, shopify_media_id: id, colours: null,
  image_versions: { id: `v${n}`, storage_key: `k/v${n}.png`, intake_file_id: `f${n}`, intake_files: { id: `f${n}`, filename: `${n}.png`, product_description: `Pendant ${n}` } },
})
const measured = (n: number, name = 'pendant', id: string | null = null) => ({
  storage_key: `phone/${n}`, image_key: `sizes/${n}.jpg`, shopify_media_id: id, size: { v: 1, parts: [{ name, h: 20.2, w: 13 }], length: null },
})
let tables: Record<string, unknown>
let broken: string | null
const remembered: unknown[] = []
const recorded: { p_media: { image_version_id: string; media_id: string }[] }[] = []
const IDENTITY = { draft_id: 'd', sku: 'NK004', sku_number: 4, handle: 'necklace-004', title: 'Necklace 004', shopify_tag: 'Necklace', reused: true }

function answer(table: string, data: unknown) {
  const result = () => (table === broken ? { data: null, error: { message: 'down' } } : { data, error: null })
  const q: Record<string, unknown> = { single: async () => result(), then: (r: (v: unknown) => unknown) => Promise.resolve(result()).then(r) }
  for (const step of ['select', 'eq', 'order', 'in', 'not', 'is']) q[step] = () => q
  q.update = (values: unknown) => { remembered.push(values); return q }
  return q
}
const db = {
  from: (t: string) => answer(t, tables[t] ?? []),
  rpc: (n: string, args: never) => {
    if (n === 'record_shopify_media') recorded.push(args)
    return n === 'reserve_draft_identity' ? answer('', IDENTITY) : Promise.resolve({ data: null, error: null })
  },
} as unknown as SupabaseClient

async function files() {
  await publishProduct(db, {} as ShopifyClient, 'd', { shopifyStatus: 'DRAFT', signImageUrl: async (key) => `https://img.test/${key}` })
  return productSet.mock.calls.at(-1)![1].files!
}

beforeEach(() => {
  productSet.mockClear()
  broken = null
  media = []
  remembered.length = recorded.length = 0
  tables = {
    product_drafts: {
      id: 'd', category_id: 'cat', subcategory_id: null, material_id: null, custom_material: '316L', description_override: null, title_suffix: null, price_paise: 12_000,
      weight_g: 0, stock: 12, variant_kind: 'none', sku_scheme: 'legacy', status: 'assembling', reserved_sku: 'NK004', reserved_handle: 'necklace-004', shopify_product_id: null, created_at: '2026-12-01T00:00:00.000Z',
    },
    categories: { id: 'cat', name: 'Necklace', sku_prefix: 'NK', title_pattern: 'Necklace {n}', shopify_tag: 'Necklace', shopify_taxonomy_category_id: null, default_weight_g: 0, default_stock: 0, product_type: null, default_description: null, material_choices: null, material_label: null },
    product_draft_images: [picture(0), picture(1)],
    intake_files: [{ id: 'f0', agent_source_photo_id: 'p0' }, { id: 'f1', agent_source_photo_id: 'p1' }],
    agent_job_photos: [{ id: 'p0', storage_key: 'phone/0' }, { id: 'p1', storage_key: 'phone/1' }],
    photo_sizes: [measured(0)],
  }
})

describe('D241: the size picture on the product', () => {
  it('comes last, says what it shows, and its Shopify id is remembered apart from the product’s pictures', async () => {
    const sent = await files()
    expect(sent.map((f) => f.originalSource)).toEqual(['https://img.test/k/v0.png', 'https://img.test/k/v1.png', 'https://img.test/sizes/0.jpg'])
    expect(sent[2].alt).toMatch(/^Size guide: .*20 × 13 mm.*approximate$/)
    expect(recorded[0].p_media).toEqual([{ image_version_id: 'v0', media_id: 'new-0' }, { image_version_id: 'v1', media_id: 'new-1' }])
    expect(remembered).toEqual([{ shopify_media_id: 'new-2' }])
  })

  it('is kept, not uploaded again, on the next save', async () => {
    tables.product_draft_images = [picture(0, 'm0'), picture(1, 'm1')]
    tables.photo_sizes = [measured(0, 'pendant', 'm2')]
    media = ['m0', 'm1', 'm2'].map((id) => ({ id, status: 'READY' }))
    expect((await files()).map((f) => f.mediaId)).toEqual(['m0', 'm1', 'm2'])
  })

  it('is one for five colours of a pendant, and one each for a pendant and an earring', async () => {
    tables.photo_sizes = [measured(0), measured(1)]
    expect(await files()).toHaveLength(3)
    tables.photo_sizes = [measured(0), measured(1, 'earring')]
    expect(await files()).toHaveLength(4)
  })

  it('never stops a product: when the sizes cannot be read it goes out as before', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    broken = 'photo_sizes'
    expect(await files()).toHaveLength(2)
  })
})
