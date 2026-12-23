/**
 * D234 — put the choices of products already in Shopify into ascending order (6 7 8, not 8 6 7).
 *
 *   npx tsx scripts/sort-variants.ts                       # dry run: prints every change
 *   npx tsx scripts/sort-variants.ts --apply               # reorders, reads back, saves a receipt
 *   npx tsx scripts/sort-variants.ts --only 2078 --apply   # only products whose title contains the text
 *   npx tsx scripts/sort-variants.ts --undo <receipt.json> # puts the old order back
 *
 * Only the order changes. The read-back checks every variant's id, SKU, barcode and price; stock is not
 * compared, because a sale may change it meanwhile. Colours and archived products are left alone.
 * ENV_FILE names another credentials file than ./.env.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { config } from 'dotenv'

import { ascending } from '../src/lib/publish/variant-order'
import { ShopifyClient } from '../src/lib/shopify/client'

config({ path: process.env.ENV_FILE ?? '.env', quiet: true })

interface Option { id: string; name: string; optionValues: { id: string; name: string }[] }
interface Product { id: string; title: string; status: string; options: Option[] }
interface Change { id: string; title: string; before: Option[]; after: Option[] }

const LIST = /* GraphQL */ `query SortVariantsList($after: String, $query: String!) {
  products(first: 250, after: $after, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes { id title status options { id name optionValues { id name } } }
  } }`
const READ = /* GraphQL */ `query SortVariantsRead($id: ID!) {
  product(id: $id) { options { id name optionValues { id name } } variants(first: 250) { nodes { id sku barcode price } } } }`
const REORDER = /* GraphQL */ `mutation SortVariants($productId: ID!, $options: [OptionReorderInput!]!) {
  productOptionsReorder(productId: $productId, options: $options) { userErrors { field message } } }`

type State = { options: Option[]; variants: { nodes: { id: string }[] } }
const order = (options: Option[]) => JSON.stringify(options.map((o) => [o.id, o.optionValues.map((v) => v.id)]))
const byId = (state: State) => JSON.stringify([...state.variants.nodes].sort((a, b) => a.id.localeCompare(b.id)))

async function list(client: ShopifyClient, query: string): Promise<Product[]> {
  const all: Product[] = []
  for (let after: string | null = null; ;) {
    const page: { products: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: Product[] } } =
      await client.graphql(LIST, { after, query })
    all.push(...page.products.nodes)
    if (!page.products.pageInfo.hasNextPage) return all
    after = page.products.pageInfo.endCursor
  }
}

async function reorder(client: ShopifyClient, id: string, from: Option[], to: Option[]): Promise<void> {
  const read = async () => (await client.graphql<{ product: State | null }>(READ, { id })).product
  const before = await read()
  if (!before || order(before.options) !== order(from)) throw new Error('its choices changed since they were read; run again')
  const { productOptionsReorder: result } = await client.graphql<{ productOptionsReorder: { userErrors: { message: string }[] } }>(REORDER, {
    productId: id,
    options: to.map((o) => ({ id: o.id, values: o.optionValues.map((v) => ({ id: v.id })) })),
  })
  if (result.userErrors.length) throw new Error(result.userErrors.map((e) => e.message).join('; '))
  const after = await read()
  if (!after || order(after.options) !== order(to)) throw new Error('Shopify did not keep the new order')
  if (byId(after) !== byId(before)) throw new Error('a variant id, SKU, barcode or price differs after the reorder: check it in Shopify')
}

async function main() {
  const args = process.argv.slice(2)
  const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  const client = new ShopifyClient()
  const undo = valueOf('--undo')
  const only = valueOf('--only')

  let changes: Change[]
  if (undo) {
    changes = (JSON.parse(readFileSync(undo, 'utf8')) as Change[]).map((c) => ({ ...c, before: c.after, after: c.before }))
  } else {
    const products = (await Promise.all(['status:active', 'status:draft'].map((q) => list(client, q)))).flat()
    changes = products
      .filter((p) => !only || p.title.includes(only))
      .map((p) => ({
        id: p.id, title: p.title, before: p.options,
        after: p.options.map((o) => (/colou?r/i.test(o.name) ? o : { ...o, optionValues: ascending(o.optionValues, (v) => v.name) })),
      }))
      .filter((c) => order(c.before) !== order(c.after))
    console.log(`${products.length} active and draft products read, ${changes.length} out of order`)
  }
  const names = (o: Option) => o.optionValues.map((v) => v.name).join(' ')
  for (const c of changes) c.before.forEach((o, i) => {
    if (names(o) !== names(c.after[i])) console.log(`${c.title} | ${o.name}: ${names(o)}  ->  ${names(c.after[i])}`)
  })
  if (!undo && !args.includes('--apply')) return console.log('Dry run. Nothing was written; add --apply to write.')

  const done: Change[] = []
  let failed = 0
  const folder = join(homedir(), '.local/state/loupe/receipts')
  mkdirSync(folder, { recursive: true })
  const receipt = join(folder, `sort-variants-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  // Every planned change, written before the first call: a stop in the middle still leaves the way back,
  // and --undo refuses a product whose order is not the one it would undo.
  writeFileSync(receipt, JSON.stringify(changes))
  const one = async (c: Change) => {
    try {
      await reorder(client, c.id, c.before, c.after)
      done.push(c)
    } catch (error) {
      failed += 1
      console.error(`FAILED ${c.title}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (let i = 0; i < changes.length; i += 4) await Promise.all(changes.slice(i, i + 4).map(one))
  writeFileSync(receipt, JSON.stringify(done))
  console.log(`${done.length} reordered, ${failed} failed. Undo: npx tsx scripts/sort-variants.ts --undo ${receipt}`)
  if (failed) process.exitCode = 1
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
