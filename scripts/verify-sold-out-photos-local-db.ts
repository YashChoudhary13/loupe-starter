/** Isolated proof of the D243 SQL: which raw photographs may go with which products, and that Find stops offering a removed one.
 *  Temporary local PostgreSQL only; no .env, no network. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'

const SCHEMA = `
create role anon; create role authenticated; create role service_role bypassrls;
create type image_kind as enum ('original', 'generated');
create type intake_status as enum ('enhanced', 'grouped', 'published', 'skipped');
create type draft_status as enum ('assembling', 'published', 'failed');
create table public.product_drafts (id uuid primary key default gen_random_uuid(), status draft_status not null, reserved_sku text, shopify_product_id text);
create table public.agent_job_photos (id uuid primary key default gen_random_uuid(), storage_key text not null, thumb_key text, status text not null default 'uploaded',
  work_state text not null default 'done', restock_state text, ruler_of uuid, created_at timestamptz not null default now(),
  constraint agent_job_photos_status_check check (status in ('pending', 'uploaded')));
create table public.intake_files (id uuid primary key default gen_random_uuid(), status intake_status not null, source text not null default 'manual', agent_source_photo_id uuid);
create table public.image_versions (id uuid primary key default gen_random_uuid(), intake_file_id uuid not null, kind image_kind not null, storage_key text not null, thumb_key text, created_at timestamptz not null default now(), purged_at timestamptz);
create table public.product_draft_images (product_draft_id uuid not null, image_version_id uuid not null);
create table public.events (id bigserial primary key, entity_type text, entity_id uuid, event text, detail jsonb, actor text);
create function public.find_raw_photos(p_prefix text, p_limit integer default 30) returns table (code text, kind text, photo_id uuid, thumb_key text, taken_at timestamptz) language sql stable as 'select null::text, null::text, null::uuid, null::text, null::timestamptz where false';
`
interface Found { key: string; thumbs: string[]; photo_ids: string[]; version_id: string | null; products: string[] }

async function main() {
  const bin = process.env.LOUPE_TEST_PG_BIN ?? '/opt/homebrew/opt/postgresql@17/bin'
  const root = mkdtempSync(join(tmpdir(), 'loupe-sold-'))
  execFileSync(join(bin, 'initdb'), ['-D', join(root, 'data'), '-U', 'loupe_test', '-A', 'trust', '--no-locale'], { stdio: 'pipe' })
  const child = spawn(join(bin, 'postgres'), ['-D', join(root, 'data'), '-h', '', '-k', root, '-p', '55451'], { stdio: 'ignore' })
  const pool = new Pool({ host: root, port: 55451, user: 'loupe_test', database: 'postgres' })
  const id = async (sql: string, args: unknown[]) => (await pool.query<{ id: string }>(`${sql} returning id`, args)).rows[0].id
  const photo = (key: string, over: { state?: string; restock?: string; rulerOf?: string } = {}) =>
    id('insert into public.agent_job_photos (storage_key, thumb_key, work_state, restock_state, ruler_of) values ($1, $2, $3, $4, $5)', [`intake/${key}.jpg`, `t/${key}.webp`, over.state ?? 'done', over.restock ?? null, over.rulerOf ?? null])
  /** A picture made from `source`, on one product per entry of `products` ('' = a draft that is not out). */
  const picture = async (source: string | null, products: string[], over: { status?: string; drive?: string } = {}) => {
    const intake = await id('insert into public.intake_files (status, source, agent_source_photo_id) values ($1, $2, $3)', [over.status ?? 'published', over.drive ? 'drive' : 'manual', source])
    if (over.drive) await id(`insert into public.image_versions (intake_file_id, kind, storage_key) values ($1, 'original', $2)`, [intake, `originals/${over.drive}.jpg`])
    const version = await id(`insert into public.image_versions (intake_file_id, kind, storage_key) values ($1, 'generated', 'manual/x.png')`, [intake])
    for (const p of products) {
      const draft = await id('insert into public.product_drafts (status, reserved_sku, shopify_product_id) values ($1, $2, $3)', [p ? 'published' : 'assembling', p || 'ZZ1', p ? `gid/${p}` : null])
      await pool.query('insert into public.product_draft_images values ($1, $2)', [draft, version])
    }
  }
  const found = async () => new Map((await pool.query<{ r: Found[] }>('select public.raw_photo_products() as r')).rows[0].r.map(f => [f.key.replace(/^\w+\/|\.jpg$/g, ''), f]))
  const inFind = async (sku: string) => (await pool.query('select kind from public.find_raw_photos($1) where code = $1', [sku])).rows.map(r => r.kind)
  try {
    for (let attempt = 0; ; attempt++) { try { await pool.query('select 1'); break } catch (error) { if (attempt > 49) throw error; await new Promise(r => setTimeout(r, 100)) } }
    await pool.query(SCHEMA)
    await pool.query(readFileSync('supabase/migrations/20261231100000_sold_out_photos.sql', 'utf8'))

    const plain = await photo('plain'); await picture(plain, ['NK1'])
    const two = await photo('two'); await picture(two, ['NK2']); await picture(two, ['NK3', 'NK4'])
    await picture(await photo('half'), ['NK5', ''])                              // one product out, one still a draft
    await picture(await photo('console'), [], { status: 'enhanced' })            // waiting in Pending
    const both = await photo('both'); await picture(both, ['NK6']); await picture(both, [], { status: 'grouped' })
    await photo('nobody')                                                        // no picture was made from it
    const copied = await photo('copied', { state: 'restock', restock: 'generate' }), copy = await photo('copied'); await picture(copy, ['NK7'])
    await photo('again', { state: 'waiting' }); await picture(await photo('again'), ['NK8'])   // the same file waits in another job
    await picture(await photo('card', { restock: 'pending' }), ['NK9'])
    const piece = await photo('piece'); await picture(piece, ['NK10']); const ruler = await photo('ruler', { rulerOf: piece })
    await picture(null, ['NK11'], { drive: 'drive' }); await picture(null, ['NK12', ''], { drive: 'drivehalf' })

    const r = await found()
    assert.deepEqual([...r.keys()].sort(), ['copied', 'drive', 'piece', 'plain', 'ruler', 'two'])
    assert.deepEqual(r.get('two')?.products.sort(), ['gid/NK2', 'gid/NK3', 'gid/NK4'])
    assert.deepEqual([...(r.get('copied')?.photo_ids ?? [])].sort(), [copied, copy].sort())
    assert.deepEqual(r.get('ruler')?.products, ['gid/NK10'])
    assert.deepEqual([r.get('plain')?.thumbs, r.get('drive')?.photo_ids], [['t/plain.webp'], []])

    assert.deepEqual([await inFind('NK1'), await inFind('NK11')], [['phone'], ['original']])
    const marked = await pool.query<{ n: number }>('select public.mark_raw_photos_removed($1, $2, $3) as n', [[plain, ruler], [r.get('drive')?.version_id], 'test'])
    assert.equal(marked.rows[0].n, 3)
    assert.deepEqual([await inFind('NK1'), await inFind('NK11'), await inFind('NK2')], [[], [], ['phone']])
    assert.deepEqual([...(await found()).keys()].sort(), ['copied', 'piece', 'two'])
    assert.deepEqual((await pool.query('select event, detail from public.events')).rows, [{ event: 'retention.raw_photos_removed', detail: { photos: 2, originals: 1 } }])
    assert.equal((await pool.query('select public.mark_raw_photos_removed($1, $2, $3) as n', [[plain], [], 'test'])).rows[0].n, 0)
    // More files than PostgREST gives back as rows.
    await pool.query(`with p as (insert into public.agent_job_photos (storage_key) select 'intake/m' || n || '.jpg' from generate_series(1, 1500) n returning id),
      f as (insert into public.intake_files (status, agent_source_photo_id) select 'published', id from p returning id),
      v as (insert into public.image_versions (intake_file_id, kind, storage_key) select id, 'generated', 'x' from f returning id)
      insert into public.product_draft_images select (select id from public.product_drafts where reserved_sku = 'NK1'), id from v`)
    assert.equal((await found()).size, 1503)
    console.log('sold-out photographs: all checks passed')
  } finally { await pool.end(); child.kill(); await new Promise(r => child.once('exit', r)); rmSync(root, { recursive: true, force: true }) }
}
main().catch(error => { console.error(error); process.exit(1) })
