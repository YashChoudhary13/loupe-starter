/**
 * READ-ONLY. The Supabase database (source) against Loupe's own copy on server 3 (LOUPE_DB_URL), after the copy.
 * Compares every public table's row count and a checksum over all its rows, every public sequence's last value, the
 * migrations list, and how many functions, indexes, triggers and constraints public holds. Prints names, counts and
 * ok/DIFF only, never a row. Exit 0 when all match, 1 otherwise.
 *
 *   npx tsx scripts/db-compare.ts
 *
 * The source is read through Supabase's session pooler (supabaseConfig in scripts/lib/pg.ts). COMPARE_SOURCE_URL, a
 * plain connection string, replaces it for a rehearsal against a local copy. Compare once Loupe on server 1 has
 * stopped: while it runs, busy tables differ by whatever was written in between.
 *
 * The checksum is the sum of the first 64 bits of md5(row as text): one sequential read per table, no sort, no row
 * leaves the database. Both sessions fix every setting that changes a row's text (time zone, date and interval
 * style, float digits, bytea format, search path), so equal rows read the same on both sides.
 */
import { Client, type ClientConfig } from 'pg'

import { supabaseConfig } from './lib/pg'

const SESSION = `
  set default_transaction_read_only = on;
  set statement_timeout = 0;
  set timezone = 'UTC';
  set datestyle = 'ISO, YMD';
  set intervalstyle = 'postgres';
  set extra_float_digits = 1;
  set bytea_output = 'hex';
  set search_path = public, extensions;
  set application_name = 'loupe-db-compare';
`

interface Side {
  readonly tables: Map<string, { readonly rows: string; readonly sum: string }>
  readonly sequences: Map<string, string>
  readonly migrations: readonly string[]
  readonly objects: Readonly<Record<string, string>>
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`

async function read(config: ClientConfig): Promise<Side> {
  const client = new Client(config)
  await client.connect()
  try {
    await client.query(SESSION)
    const names = await client.query<{ name: string }>(
      `select tablename as name from pg_tables where schemaname = 'public' order by 1`,
    )
    const tables = new Map<string, { rows: string; sum: string }>()
    for (const { name } of names.rows) {
      const { rows } = await client.query<{ rows: string; sum: string }>(
        `select count(*)::text as rows,
                coalesce(sum(('x' || left(md5(t::text), 16))::bit(64)::bigint::numeric), 0)::text as sum
           from public.${quoteIdent(name)} as t`,
      )
      tables.set(name, rows[0])
    }
    const sequences = await client.query<{ name: string; last: string | null }>(
      `select sequencename as name, last_value::text as last from pg_sequences where schemaname = 'public' order by 1`,
    )
    const migrations = await client.query<{ version: string }>(
      'select version from supabase_migrations.schema_migrations order by version',
    )
    // PG18 adds table NOT NULL rows to pg_constraint; compare those through pg_attribute on both versions.
    const objects = await client.query<Record<string, string>>(`
      select (select count(*) from pg_proc where pronamespace = 'public'::regnamespace)::text as functions,
             (select count(*) from pg_indexes where schemaname = 'public')::text as indexes,
             (select count(*) from pg_trigger g join pg_class c on c.oid = g.tgrelid
               where c.relnamespace = 'public'::regnamespace and not g.tgisinternal)::text as triggers,
             (select count(*) from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n')::text as constraints,
             (select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
               where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
                 and a.attnum > 0 and not a.attisdropped and a.attnotnull)::text as not_null_columns,
             (select count(*) from pg_views where schemaname = 'public')::text as views`)
    return {
      tables,
      sequences: new Map(sequences.rows.map((row) => [row.name, row.last ?? 'never used'])),
      migrations: migrations.rows.map((row) => row.version),
      objects: objects.rows[0],
    }
  } finally {
    await client.end()
  }
}

async function main(): Promise<void> {
  const target = process.env.LOUPE_DB_URL?.trim()
  if (!target) throw new Error('LOUPE_DB_URL is not set: there is no copy to compare with.')
  const sourceUrl = process.env.COMPARE_SOURCE_URL?.trim()
  const started = Date.now()
  const [source, copy] = await Promise.all([
    read(sourceUrl ? { connectionString: sourceUrl } : supabaseConfig()),
    read({ connectionString: target }),
  ])

  let diffs = 0
  const line = (ok: boolean, text: string) => {
    if (!ok) diffs += 1
    console.log(`${ok ? 'ok  ' : 'DIFF'}  ${text}`)
  }

  console.log(`tables (${source.tables.size} in source, ${copy.tables.size} in copy)`)
  for (const name of [...new Set([...source.tables.keys(), ...copy.tables.keys()])].sort()) {
    const a = source.tables.get(name)
    const b = copy.tables.get(name)
    if (!a || !b) line(false, `${name}: missing in the ${a ? 'copy' : 'source'}`)
    else if (a.rows !== b.rows) line(false, `${name}: ${a.rows} rows in source, ${b.rows} in copy`)
    else if (a.sum !== b.sum) line(false, `${name}: ${a.rows} rows on both sides, but their contents differ`)
    else line(true, `${name}: ${a.rows} rows`)
  }

  console.log(`sequences (${source.sequences.size})`)
  for (const name of [...new Set([...source.sequences.keys(), ...copy.sequences.keys()])].sort()) {
    const a = source.sequences.get(name) ?? 'missing'
    const b = copy.sequences.get(name) ?? 'missing'
    line(a === b, a === b ? `${name}: ${a}` : `${name}: ${a} in source, ${b} in copy`)
  }

  const missing = source.migrations.filter((v) => !copy.migrations.includes(v))
  const extra = copy.migrations.filter((v) => !source.migrations.includes(v))
  line(
    missing.length === 0 && extra.length === 0,
    `migrations: ${source.migrations.length} in source, ${copy.migrations.length} in copy` +
      (missing.length ? `; not in copy: ${missing.join(' ')}` : '') +
      (extra.length ? `; only in copy: ${extra.join(' ')}` : ''),
  )
  for (const [kind, count] of Object.entries(source.objects)) {
    const other = copy.objects[kind]
    line(count === other, count === other ? `${kind}: ${count}` : `${kind}: ${count} in source, ${other} in copy`)
  }

  console.log(`\n${diffs === 0 ? 'ALL MATCH' : `${diffs} DIFF`} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
  process.exitCode = diffs === 0 ? 0 : 1
}

main().catch((error: unknown) => {
  console.error(`db-compare failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
})
