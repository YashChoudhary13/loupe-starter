import { describe, expect, it } from 'vitest'

import { goneFromSale, readProductStock, removeSoldOutPhotos, type ProductStock, type SoldOutDeps } from '@/lib/retention/sold-out'

const NOW = Date.parse('2026-12-31T00:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()
const product = (over: Partial<ProductStock> = {}): ProductStock => ({ status: 'ACTIVE', totalInventory: 0, tracksInventory: true, updatedAt: daysAgo(8), ...over })
const file = (n: string, products: string[], over: object = {}) => ({ key: `intake/${n}.jpg`, thumbs: [`thumbs/${n}.webp`], photo_ids: [n], version_id: null, products, ...over })

function deps(files: object[], stock: Record<string, ProductStock | null>, broken: string[] = []) {
  const deleted: string[] = [], marked: { photos: string[]; versions: string[] }[] = []
  const d: SoldOutDeps = {
    now: () => NOW,
    readStock: async ids => new Map(ids.map(id => [id, stock[id] ?? null])),
    store: { delete: async key => { if (broken.includes(key)) throw new Error('disk'); deleted.push(key) } },
    db: { rpc: (async (fn: string, args: Record<string, string[]>) => {
      if (fn === 'raw_photo_products') return { data: files, error: null }
      marked.push({ photos: args.p_photo_ids, versions: args.p_version_ids }); return { data: 1, error: null }
    }) as unknown as SoldOutDeps['db']['rpc'] },
  }
  return { d, deleted, marked }
}
const live = product({ totalInventory: 4, updatedAt: daysAgo(30) })

describe('goneFromSale', () => {
  const before = NOW - 7 * 86_400_000
  it('is a product with no stock, or archived, that nothing touched for a week', () => {
    expect(goneFromSale(product(), before)).toBe(true)
    expect(goneFromSale(product({ totalInventory: -2 }), before)).toBe(true)
    expect(goneFromSale(product({ status: 'ARCHIVED', totalInventory: 9 }), before)).toBe(true)
  })
  it('is never a product in stock, just sold out, a draft, untracked, or one Shopify did not answer for', () => {
    for (const p of [live, product({ updatedAt: daysAgo(6) }), product({ status: 'DRAFT' }), product({ status: 'UNLISTED' }), product({ tracksInventory: false }), product({ totalInventory: null }), product({ updatedAt: 'x' }), null, undefined])
      expect(goneFromSale(p, before)).toBe(false)
  })
})

describe('removeSoldOutPhotos', () => {
  it('deletes only photographs whose every product is gone, thumbnail first, and records them', async () => {
    const { d, deleted, marked } = deps([file('a', ['out']), file('b', ['out', 'live']), file('c', ['live']), file('d', ['missing']), file('e', []),
      { key: 'originals/o.jpg', thumbs: [], photo_ids: [], version_id: 'v', products: ['out'] }], { out: product(), live })
    expect(await removeSoldOutPhotos({}, d)).toMatchObject({ checked: 6, inStock: 1, soldOut: 2, removed: 2, unknownProducts: 1, failures: [] })
    expect(deleted).toEqual(['thumbs/a.webp', 'intake/a.jpg', 'originals/o.jpg'])
    expect(marked).toEqual([{ photos: ['a'], versions: ['v'] }])
  })
  it('refuses any other place in the store', async () => {
    const { d, deleted } = deps([file('a', ['out'], { key: 'manual/a.png' }), file('b', ['out'], { key: 'references/a.png' })], { out: product(), live })
    await removeSoldOutPhotos({}, { ...d, db: { rpc: (async (fn: string) => ({ data: fn === 'raw_photo_products' ? [file('a', ['out'], { key: 'manual/a.png' }), file('z', ['live'])] : 0, error: null })) as unknown as SoldOutDeps['db']['rpc'] } })
    expect(deleted).toEqual([])
  })
  it('deletes nothing when Shopify says the whole shop is empty, or fails', async () => {
    const { d, deleted } = deps([file('a', ['out'])], { out: product() })
    await expect(removeSoldOutPhotos({}, d)).rejects.toThrow('none of 1 products')
    await expect(removeSoldOutPhotos({}, { ...d, readStock: async () => { throw new Error('down') } })).rejects.toThrow('down')
    expect(deleted).toEqual([])
  })
  it('does not record a photograph it could not delete, and a dry run touches nothing', async () => {
    const bad = deps([file('a', ['out']), file('b', ['out']), file('c', ['live'])], { out: product(), live }, ['intake/a.jpg'])
    expect(await removeSoldOutPhotos({}, bad.d)).toMatchObject({ soldOut: 2, removed: 1, failures: [{ key: 'intake/a.jpg', reason: 'disk' }] })
    expect(bad.marked).toEqual([{ photos: ['b'], versions: [] }])
    const dry = deps([file('a', ['out']), file('c', ['live'])], { out: product(), live })
    expect(await removeSoldOutPhotos({ dryRun: true }, dry.d)).toMatchObject({ soldOut: 1, removed: 0 })
    expect([dry.deleted, dry.marked]).toEqual([[], []])
  })
})

it('reads what can be sold, 50 products at a time, beside its id', async () => {
  const asked: number[] = []
  const ids = Array.from({ length: 60 }, (_, i) => `gid://shopify/Product/${i}`)
  const sizes: Record<string, [number | null, string?][]> = { 1: [[-3], [2]], 2: [[-3], [0]], 4: [[0, 'CONTINUE']], 5: [[null]], 6: Array.from({ length: 30 }, () => [0] as [number]) }
  const stock = await readProductStock({ graphql: (async (_q: string, v: { ids: string[] }) => { asked.push(v.ids.length); return { nodes: v.ids.map(id => {
    const n = id.slice(id.lastIndexOf('/') + 1)
    return n === '3' ? null : { ...product({ status: n }), variants: { nodes: (sizes[n] ?? [[1]]).map(([inventoryQuantity, inventoryPolicy = 'DENY']) => ({ inventoryQuantity, inventoryPolicy })) } }
  }) } }) as never }, ids)
  expect(asked).toEqual([50, 10])
  expect(ids.slice(1, 7).map(id => stock.get(id)?.totalInventory)).toEqual([2, 0, undefined, null, null, null])
  expect(stock.get(ids[3])).toBeNull()
  expect(stock.get(ids[59])?.status).toBe('59')
})
