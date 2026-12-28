/** Isolated proof of the D242 SQL: which picture a redo is about, redo before batch, the words on the picture when it gives up, and
 *  the four-argument call of the running app. Temporary local PostgreSQL only; no .env, no network. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'

const SCHEMA = `
create role anon; create role authenticated; create role service_role bypassrls;
create type image_kind as enum ('original', 'generated');
create table public.product_drafts (id uuid primary key default gen_random_uuid(), status text not null);
create table public.agent_jobs (id uuid primary key default gen_random_uuid(), label text not null unique,
  status text not null default 'collecting', created_by text not null, created_at timestamptz not null default now(), queued_at timestamptz,
  started_at timestamptz, finished_at timestamptz, lease_until timestamptz, runner text, note text, photo_count integer not null default 0,
  result_count integer not null default 0, error text, kind text not null default 'batch', instructions text, redo_of_intake_id uuid, restock jsonb);
create table public.agent_job_photos (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.agent_jobs (id) on delete cascade,
  storage_key text not null, filename text not null, bytes integer, status text not null default 'pending', created_at timestamptz not null default now(), restock jsonb, restock_state text);
create table public.intake_files (id uuid primary key default gen_random_uuid(), filename text not null default 'ring.png', bytes bigint, status text not null default 'enhanced',
  product_draft_id uuid, agent_tag text, agent_note text, agent_source_photo_id uuid references public.agent_job_photos (id) on delete set null, reenhance_job_id uuid, reenhance_note text, agent_batch text);
create table public.image_versions (id uuid primary key default gen_random_uuid(), intake_file_id uuid not null references public.intake_files (id) on delete cascade,
  version_no integer not null, kind image_kind not null, storage_key text not null, is_selected boolean not null default false);
create table public.events (id bigserial primary key, entity_type text, entity_id uuid, event text, detail jsonb, actor text);
create function public.agent_job_claim(p_runner text, p_lease_seconds integer) returns jsonb language sql as 'select null::jsonb';
create function public.agent_job_finish(p_job_id uuid, p_runner text, p_status text, p_note text, p_error text, p_result_count integer) returns void language sql as 'select';
`

async function main() {
  const bin = process.env.LOUPE_TEST_PG_BIN ?? '/opt/homebrew/opt/postgresql@17/bin'
  const root = mkdtempSync(join(tmpdir(), 'loupe-redo-'))
  execFileSync(join(bin, 'initdb'), ['-D', join(root, 'data'), '-U', 'loupe_test', '-A', 'trust', '--no-locale'], { stdio: 'pipe' })
  const child = spawn(join(bin, 'postgres'), ['-D', join(root, 'data'), '-h', '', '-k', root, '-p', '55449'], { stdio: 'ignore' })
  const pool = new Pool({ host: root, port: 55449, user: 'loupe_test', database: 'postgres' })
  const checks: string[] = []
  const one = async <T>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T
  const image = async (extra: { source?: string; draft?: string } = {}) => {
    const { id } = await one<{ id: string }>('insert into public.intake_files (agent_source_photo_id, product_draft_id, agent_tag, agent_note) values ($1, $2, \'ready\', \'matches\') returning id', [extra.source ?? null, extra.draft ?? null])
    const v0 = await one<{ id: string }>(`insert into public.image_versions (intake_file_id, version_no, kind, storage_key) values ($1::uuid, 0, 'original', 'r/' || $1::text || '/0.png') returning id`, [id])
    const v1 = await one<{ id: string }>(`insert into public.image_versions (intake_file_id, version_no, kind, storage_key, is_selected) values ($1::uuid, 1, 'generated', 'r/' || $1::text || '/1.png', true) returning id`, [id])
    return { id, v0: v0.id, v1: v1.id }
  }
  const redo = async (id: string, version: string | null, label: string) => (await one<{ r: { job_id: string } }>('select public.request_reenhance($1, $2, $3, $4, $5) as r', [id, 'isme 3 stone hai', 'owner@example.test', label, version])).r.job_id
  const file = (id: string) => one<{ agent_tag: string; agent_note: string; reenhance_job_id: string | null }>('select agent_tag, agent_note, reenhance_job_id from public.intake_files where id = $1', [id])
  const claim = async () => (await one<{ r: { id: string } | null }>(`select public.agent_job_claim('canada-1', 1800, 15) as r`)).r?.id ?? null
  try {
    for (let attempt = 0; ; attempt++) { try { await pool.query('select 1'); break } catch (error) { if (attempt > 49) throw error; await new Promise(r => setTimeout(r, 100)) } }
    await pool.query(SCHEMA)
    const d145 = readFileSync('supabase/migrations/20261010120000_reenhance.sql', 'utf8').match(/create or replace function public\.request_reenhance\([\s\S]*?\n\$\$;\n/)
    assert.ok(d145); await pool.query(d145[0])
    for (const m of ['20261114090000_enhance_photo_tracking', '20261114130000_enhance_cancel', '20261228190000_redo_fix']) await pool.query(readFileSync(`supabase/migrations/${m}.sql`, 'utf8'))

    // A batch has been waiting for an hour when somebody presses Redo.
    const { id: batch } = await one<{ id: string }>(`insert into public.agent_jobs (label, created_by, status, queued_at, photo_count) values ('2026-12-28 11.00', 'o', 'queued', now() - interval '1 hour', 1) returning id`)
    const { id: phone } = await one<{ id: string }>(`insert into public.agent_job_photos (job_id, storage_key, filename, status) values ($1, 'intake/phone.jpg', 'IMG_1.jpg', 'uploaded') returning id`, [batch])
    await pool.query(`insert into public.agent_job_photos (job_id, storage_key, filename, status) values ($1, 'intake/next.jpg', 'IMG_2.jpg', 'uploaded')`, [batch])  // still to be drawn
    const a = await image({ source: phone })
    const jobA = await redo(a.id, a.v0, 'redo a')
    const row = await one<{ v: string; key: string; name: string }>('select j.redo_version_id as v, p.storage_key as key, p.filename as name from public.agent_jobs j join public.agent_job_photos p on p.job_id = j.id where j.id = $1', [jobA])
    assert.deepEqual(row, { v: a.v0, key: 'intake/phone.jpg', name: 'IMG_1.jpg' }); checks.push('the job holds the phone photograph and the version on his screen, not the newest')
    await assert.rejects(redo(a.id, a.v1, 'redo a again'), (e: { code?: string }) => e.code === '55000'); checks.push('a second press while Claude works is refused')
    assert.equal(await claim(), jobA); checks.push('a redo is taken before a batch that queued an hour earlier')

    // Three tries without a delivery.
    for (let n = 1; n <= 3; n++) {
      const status = (await one<{ s: string }>(`select public.agent_job_pass($1, 'canada-1', 'error', null, null, 'boom', 0) as s`, [jobA])).s
      if (n < 3) { assert.equal(status, 'queued'); await pool.query('update public.agent_jobs set not_before = null where id = $1', [jobA]); assert.equal(await claim(), jobA) } else assert.equal(status, 'failed')
    }
    const failed = await file(a.id)
    assert.deepEqual([failed.agent_tag, failed.reenhance_job_id], ['needs_review', null]); assert.match(failed.agent_note, /^Not fixed/); checks.push('after three tries the picture itself says it was not fixed, and Redo is free again')
    assert.equal(await claim(), batch); checks.push('then the batch goes on')

    // Cancelled on the Enhance page: the picture keeps what it said before.
    const b = await image()
    const jobB = await redo(b.id, null, 'redo b')
    assert.equal((await one<{ v: string }>('select redo_version_id as v from public.agent_jobs where id = $1', [jobB])).v, b.v1); checks.push('with no version named, the one in use is meant')
    assert.equal((await one<{ k: string }>('select storage_key as k from public.agent_job_photos where job_id = $1', [jobB])).k, `r/${b.id}/1.png`); checks.push('without a phone photograph the picture itself is the reference')
    await pool.query(`select public.agent_job_cancel($1, 'o')`, [jobB])
    assert.deepEqual(await file(b.id), { agent_tag: 'ready', agent_note: 'matches', reenhance_job_id: null }); checks.push('a cancelled redo leaves the picture as it was')

    await assert.rejects(redo(b.id, a.v0, 'redo c'), (e: { code?: string }) => e.code === '22023'); checks.push('a version of another picture is refused')
    const { id: listed } = await one<{ id: string }>(`insert into public.product_drafts (status) values ('published') returning id`)
    await assert.rejects(redo((await image({ draft: listed })).id, null, 'redo d'), (e: { code?: string }) => e.code === '55000'); checks.push('a listed product is refused')
    const { id: saved } = await one<{ id: string }>(`insert into public.product_drafts (status) values ('assembling') returning id`)
    const g = await image({ draft: saved })
    await pool.query(`update public.intake_files set status = 'grouped' where id = $1`, [g.id])
    await redo(g.id, null, 'redo g'); checks.push('a picture of a saved product can be redone (D145 refused every one)')
    const h = await image()
    await pool.query(`update public.intake_files set status = 'published' where id = $1`, [h.id])
    await assert.rejects(redo(h.id, null, 'redo h'), (e: { code?: string }) => e.code === '55000'); checks.push('a published picture is refused')
    const e = await image()
    await one(`select public.request_reenhance(p_intake_file_id => $1, p_note => 'dull', p_actor => 'o', p_label => 'redo e') as r`, [e.id]); checks.push('the running app, which names four arguments, still works')
    assert.equal((await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.request_reenhance(uuid, text, text, text, uuid)', 'execute') as ok`)).ok, false); checks.push('a browser role cannot call it')
    for (const c of checks) console.log('ok  ' + c)
    console.log(`${checks.length} checks passed`)
  } finally {
    await pool.end().catch(() => {}); child.kill('SIGINT')
  }
}
main().catch(error => { console.error(error); process.exit(1) })
