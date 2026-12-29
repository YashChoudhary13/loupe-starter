/** D241: the size picture stands second in Shopify and never disturbs the product's own pictures. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProductSetArgs } from '@/lib/shopify/product-set'

const productSet = vi.fn<(client: unknown, args: ProductSetArgs) => Promise<{ id: string }>>(async () => ({ id: 'gid://shopify/Product/10' }))
let media: { id: string; status: string; alt?: string }[] = []
let unreachable: string | null = null
vi.mock('@/lib/shopify/product-set', async (actual) => ({
  ...(await actual<typeof import('@/lib/shopify/product-set')>()),
  productSet: async (client: unknown, args: ProductSetArgs) => {
    media = (args.files ?? []).map((file, i) => ({ id: file.mediaId ?? `new-${i}`, status: file.originalSource && file.originalSource === unreachable ? 'FAILED' : 'READY' }))
    return productSet(client, args)
  },
  readProductByHandle: async () => null,
  readProductMedia: async () => media,
  primaryLocationId: async () => 'gid://shopify/Location/1',
}))
vi.mock('@/lib/shopify/publications', () => ({ publishToSalesChannels: async () => [] }))
vi.mock('@/lib/shopify/gst-switch', async (actual) => ({ ...(await actual<typeof import('@/lib/shopify/gst-switch')>()), readGstInclusive: async () => false }))

import { PublishInProgressError } from '@/lib/console/publish-draft'
import { publishProduct } from '@/lib/publish/publish-product'
import type { ShopifyClient } from '@/lib/shopify/client'
import { syncSizePictures } from '@/lib/sizes/shopify'

const picture = (n: number, id: string | null = null) => ({
  image_version_id: `v${n}`, position: n, shopify_media_id: id, colours: null,
  image_versions: { id: `v${n}`, storage_key: `k/v${n}.png`, intake_file_id: `f${n}`, intake_files: { id: `f${n}`, filename: `${n}.png`, product_description: `Pendant ${n}` } },
})
const measured = (n: number, name = 'pendant', id: string | null = null) => ({
  storage_key: `phone/${n}`, image_key: `sizes/${n}.jpg`, shopify_media_id: id, size: { v: 1, parts: [{ name, h: 20.2, w: 13 }], length: null },
})
let tables: Record<string, unknown>
let broken: string | null
let busy = false
let released = 0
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
    if (n === 'begin_draft_publish') return Promise.resolve(busy ? { data: null, error: { code: '55000', message: 'busy' } } : { data: 'lease', error: null })
    if (n === 'end_draft_publish') released += 1
    return n === 'reserve_draft_identity' ? answer('', IDENTITY) : Promise.resolve({ data: null, error: null })
  },
} as unknown as SupabaseClient

async function files() {
  await publishProduct(db, {} as ShopifyClient, 'd', { shopifyStatus: 'DRAFT', signImageUrl: async (key) => `https://img.test/${key}` })
  return productSet.mock.calls.at(-1)![1].files!
}

beforeEach(() => {
  productSet.mockClear()
  broken = unreachable = null
  busy = false
  released = 0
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
  it('comes second, says what it shows, and its Shopify id is remembered apart from the product’s pictures', async () => {
    const sent = await files()
    expect(sent.map((f) => f.originalSource)).toEqual(['https://img.test/k/v0.png', 'https://img.test/sizes/0.jpg', 'https://img.test/k/v1.png'])
    expect(sent[1].alt).toMatch(/^Size guide: .*20 × 13 mm.*approximate$/)
    expect(recorded[0].p_media).toEqual([{ image_version_id: 'v0', media_id: 'new-0' }, { image_version_id: 'v1', media_id: 'new-2' }])
    expect(remembered).toEqual([{ shopify_media_id: 'new-1' }])
  })

  it('is kept, not uploaded again, on the next save', async () => {
    tables.product_draft_images = [picture(0, 'm0'), picture(1, 'm1')]
    tables.photo_sizes = [measured(0, 'pendant', 'm2')]
    media = ['m0', 'm1', 'm2'].map((id) => ({ id, status: 'READY' }))
    expect((await files()).map((f) => f.mediaId)).toEqual(['m0', 'm2', 'm1'])
    expect(recorded[0].p_media.map((m) => m.media_id)).toEqual(['m0', 'm1'])
    expect(remembered).toEqual([{ shopify_media_id: 'm2' }])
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

  it('is not mixed up with another picture when the first push was cut off before Loupe wrote anything down', async () => {
    media = [{ id: 'm0', status: 'READY' }, { id: 'm1', status: 'READY' }, { id: 'm2', status: 'READY' }]
    expect((await files()).map((f) => f.mediaId)).toEqual([null, null, null])
    // Left off in between: its file must not become the second product picture.
    tables.photo_sizes = []
    media = [{ id: 'm0', status: 'READY' }, { id: 'm2', status: 'READY', alt: 'Size guide: Pendant 20 × 13 mm, approximate' }]
    expect((await files()).map((f) => f.mediaId)).toEqual([null, null])
    // Without any size picture the repair works as before.
    media = [{ id: 'm0', status: 'READY' }, { id: 'm1', status: 'READY' }]
    expect((await files()).map((f) => f.mediaId)).toEqual(['m0', 'm1'])
  })

  it('never takes the place of a picture Shopify could not fetch', async () => {
    unreachable = 'https://img.test/k/v1.png'
    await files()
    expect(recorded[0].p_media).toEqual([{ image_version_id: 'v0', media_id: 'new-0' }, { image_version_id: 'v1', media_id: null }])
    expect(remembered).toEqual([{ shopify_media_id: 'new-1' }])
  })
})

describe('D241: a size that changes after the draft was saved', () => {
  /** A Shopify draft the business finished in admin: another first picture, one more, and an old size picture. */
  let product: { id: string; status: string; media: { nodes: { id: string; alt: string | null; status: string }[] } } | null
  const asked: string[] = []
  const shop = {
    graphql: async (query: string, v: { product?: { id: string }; media?: { alt: string; originalSource: string }[]; mediaIds?: string[]; moves?: { id: string; newPosition: string }[] }) => {
      const name = /(query|mutation) (\w+)/.exec(query)![2]
      asked.push(name)
      if (name === 'LoupeSizeMedia') return { product: structuredClone(product) }
      if (name === 'LoupeAddSizePicture') {
        expect(v.product).toEqual({ id: 'gid://shopify/Product/10' })
        product!.media.nodes.push(...v.media!.map((m, i) => ({ id: `added-${i}`, alt: m.alt, status: 'UPLOADED' })))
        return { productUpdate: { product: structuredClone(product), userErrors: [] } }
      }
      if (name === 'LoupePlaceSizePicture') {
        for (const { id, newPosition } of v.moves!) {
          const [moved] = product!.media.nodes.splice(product!.media.nodes.findIndex((m) => m.id === id), 1)
          product!.media.nodes.splice(Number(newPosition), 0, moved)
        }
        return { productReorderMedia: { mediaUserErrors: [] } }
      }
      product!.media.nodes = product!.media.nodes.filter((m) => !v.mediaIds!.includes(m.id))
      return { productDeleteMedia: { mediaUserErrors: [] } }
    },
  } as unknown as ShopifyClient
  const sync = () => syncSizePictures(db, shop, 'd', async (key) => `https://img.test/${key}`, 'a@b.test')
  const ids = () => product!.media.nodes.map((m) => m.id)

  beforeEach(() => {
    asked.length = 0
    ;(tables.product_drafts as Record<string, unknown>).shopify_product_id = 'gid://shopify/Product/10'
    product = { id: 'gid://shopify/Product/10', status: 'DRAFT', media: { nodes: [
      { id: 'admin-1', alt: 'Their own picture', status: 'READY' }, { id: 'admin-2', alt: null, status: 'READY' }, { id: 'old', alt: 'Size guide: Pendant 9 × 9 mm, approximate', status: 'READY' },
    ] } }
  })

  it('swaps only the size picture: price, title and the pictures set in admin are not sent', async () => {
    expect(await sync()).toEqual({ added: 1, removed: 1 })
    expect(ids()).toEqual(['admin-1', 'added-0', 'admin-2'])
    expect(remembered).toEqual([{ shopify_media_id: 'added-0' }])
    expect(productSet).not.toHaveBeenCalled()
    expect(released).toBe(1)
  })

  it('takes it off, and leaves the right one where it is', async () => {
    tables.photo_sizes = [measured(0, 'pendant', 'old')]
    expect(await sync()).toEqual({ added: 0, removed: 0 })
    expect(ids()).toEqual(['admin-1', 'admin-2', 'old'])
    tables.photo_sizes = []
    expect(await sync()).toEqual({ added: 0, removed: 1 })
    expect(ids()).toEqual(['admin-1', 'admin-2'])
  })

  it('changes nothing on a live product, on one Shopify does not have, or when the sizes cannot be read', async () => {
    product!.status = 'ACTIVE'
    expect(await sync()).toBeNull()
    product!.status = 'DRAFT'
    broken = 'photo_sizes'
    await expect(sync()).rejects.toThrow('down')
    broken = null
    product = null
    expect(await sync()).toBeNull()
    expect(new Set(asked)).toEqual(new Set(['LoupeSizeMedia']))
    expect(released).toBe(3)
  })

  it('waits for a push that is running instead of going past it', async () => {
    busy = true
    await expect(sync()).rejects.toBeInstanceOf(PublishInProgressError)
    expect(asked).toEqual([])
  })
})
