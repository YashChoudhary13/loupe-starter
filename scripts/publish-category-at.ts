/**
 * Publish every unpublished draft of one category at a set time, through the Console's own Publish
 * (publishDraftForOperator: lease, the same blocks as the button, productSet ACTIVE, sales channels, read-back).
 * Owner's word 2026-12-03: Jaipur Bags go live when the countdown ends (Friday 2026-12-04 10:30 IST).
 *
 *   npx tsx --conditions=react-server --env-file=<env> scripts/publish-category-at.ts <SKU-PREFIX> <ISO time> <receipt-dir> [--apply]
 *
 * Without --apply: read-only. Lists the category's drafts and what Publish would say about each right now.
 * With --apply: waits until the time (a line every 15 minutes), lists again (drafts saved after arming are
 * included) and publishes each draft without a block, three at a time. A blocked draft is skipped and reported,
 * never forced (zero stock, no print, no price stay blocked). One retry on a failed publish. Writes a JSON
 * receipt. Safe to run twice: a published draft is not touched. Design labels (D177) are not run here.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describeBlocks, publishDraftForOperator } from '../src/lib/console/publish'
import { supabaseServer } from '../src/lib/supabase/server'

const [prefix, at, receiptDir, flag] = process.argv.slice(2)
if (!prefix || !at || !receiptDir || Number.isNaN(Date.parse(at))) {
  throw new Error('Usage: <SKU-PREFIX> <ISO time with offset> <receipt-dir> [--apply]')
}
const apply = flag === '--apply'
const db = supabaseServer()
const stamp = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })

async function drafts() {
  const category = await db.from('categories').select('id, name').eq('sku_prefix', prefix).single()
  if (category.error) throw new Error(`category ${prefix}: ${category.error.message}`)
  const rows = await db.from('product_drafts')
    .select('id, reserved_sku, status, shopify_product_id')
    .eq('category_id', category.data.id).neq('status', 'published').order('reserved_sku')
  if (rows.error) throw rows.error
  return { name: category.data.name as string, rows: rows.data }
}

async function plan() {
  const { name, rows } = await drafts()
  const ready: typeof rows = []
  const blocked: { sku: string | null; why: string }[] = []
  for (const d of rows) {
    if (d.status === 'publishing') { blocked.push({ sku: d.reserved_sku, why: 'a publish is in flight' }); continue }
    const blocks = await describeBlocks(d.id, false).catch((e: unknown) => [{ message: e instanceof Error ? e.message : String(e) }])
    if (blocks.length) blocked.push({ sku: d.reserved_sku, why: blocks.map((b) => b.message).join(' / ') })
    else ready.push(d)
  }
  console.log(`${stamp()}  ${name}: ${ready.length} ready (${ready.map((d) => d.reserved_sku ?? d.id).join(', ')}), ${blocked.length} blocked`)
  for (const b of blocked) console.log(`  blocked ${b.sku ?? '(no SKU yet)'}: ${b.why}`)
  return { ready, blocked }
}

async function main() {
  const first = await plan()

  const admin = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase()
  const user = admin ? await db.from('app_users').select('id, email, name, role').eq('email', admin).eq('active', true).maybeSingle() : null
  if (!user?.data) throw new Error('SEED_ADMIN_EMAIL must name an active app_users row; the publish is attributed to it.')
  const operator = { id: user.data.id, email: user.data.email, name: user.data.name, role: user.data.role as 'admin' | 'operator' }
  if (!apply) { console.log(`dry run, nothing changed (publishes as ${operator.email})`); return }

  console.log(`${stamp()}  armed: publishing at ${new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST (${first.ready.length} ready now). Keep this Mac awake and online.`)
  while (Date.now() < Date.parse(at)) {
    const left = Date.parse(at) - Date.now()
    if (left > 60_000 && Math.round(left / 60_000) % 15 === 0) console.log(`${stamp()}  ${Math.round(left / 60_000)} minutes to go`)
    await new Promise((r) => setTimeout(r, Math.min(left, 60_000)))
  }

  const { ready, blocked } = await plan()
  const results: Record<string, unknown>[] = blocked.map((b) => ({ ...b, result: 'blocked, not published' }))
  const queue = [...ready]
  async function worker() {
    for (let d = queue.shift(); d; d = queue.shift()) {
      const row: Record<string, unknown> = { sku: d.reserved_sku, draftId: d.id }
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const out = await publishDraftForOperator(d.id, operator, {})
          Object.assign(row, { result: 'published', shopifyStatus: out.shopifyStatus, handle: out.result.handle, channels: out.result.salesChannels.map((c) => c.name), images: out.media.length, error: undefined })
          break
        } catch (e) {
          row.result = 'FAILED'
          row.error = e instanceof Error ? e.message : String(e)
          if (attempt === 1) await new Promise((r) => setTimeout(r, 5_000))
        }
      }
      console.log(`${stamp()}  ${row.sku}: ${row.result}${row.shopifyStatus ? ` (${row.shopifyStatus})` : ''}${row.error ? ` — ${row.error}` : ''}`)
      results.push(row)
    }
  }
  await Promise.all([worker(), worker(), worker()])

  mkdirSync(receiptDir, { recursive: true })
  const file = join(receiptDir, `publish-${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ prefix, at, finishedAt: new Date().toISOString(), results }, null, 2))
  const ok = results.filter((r) => r.result === 'published' && r.shopifyStatus === 'ACTIVE').length
  console.log(`${stamp()}  done: ${ok} live, ${results.length - ok} not. Receipt ${file}`)
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
