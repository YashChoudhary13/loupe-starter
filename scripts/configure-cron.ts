/**
 * Stores the public Loupe URL and the shared cron secret in Supabase Vault,
 * then creates/updates the pg_cron jobs — and unschedules the ones D144 retired.
 *
 * Secrets are parameters to Vault functions. They are never interpolated into
 * migration SQL, cron.job.command, logs, or this file.
 *
 *   npm run cron:configure
 */
import { pgClient } from './lib/pg'
import { validatedCronSecret } from '../src/lib/cron/secret'

const VAULT_BASE_URL = 'loupe_cron_base_url'
const VAULT_SECRET = 'loupe_cron_secret'

interface CronJob {
  readonly name: string
  readonly schedule: string
  readonly path: `/api/cron/${string}`
  readonly timeoutMilliseconds: number
}

/**
 * D144: these routes no longer exist. `cron.schedule` only ever upserts, so the
 * jobs would keep hitting 404 every minute until somebody unschedules them —
 * which is what this script now does on every run.
 */
const RETIRED_JOBS: readonly string[] = [
  'loupe-drive-watch',
  'loupe-drive-reconcile',
  // The lease sweep only re-queued the enhancement worker's expired claims;
  // the matcher's claim_match_job retakes its own expired leases inline.
  'loupe-intake-sweep',
  'loupe-image-enhance',
]

const JOBS: readonly CronJob[] = [
  {
    // 03:00 Asia/Kolkata. pg_cron schedules are UTC.
    name: 'loupe-shopify-reconcile',
    schedule: '30 21 * * *',
    path: '/api/cron/shopify-reconcile',
    timeoutMilliseconds: 285_000,
  },
  {
    // 03:30 Asia/Kolkata, after reconciliation has had its half hour. Deleting
    // bytes is the least urgent thing Loupe does and the least reversible, so
    // it runs once a day in the quietest window rather than continuously.
    name: 'loupe-retention',
    schedule: '0 22 * * *',
    path: '/api/cron/retention',
    timeoutMilliseconds: 285_000,
  },
  {
    // Sunday 02:00 Asia/Kolkata. Registers every published original the matcher
    // does not have yet (D111); publish already does this, the sweep is the net.
    name: 'loupe-match-register',
    schedule: '30 20 * * 6',
    path: '/api/cron/match-register',
    timeoutMilliseconds: 120_000,
  },
  {
    // D198: order-flow alerts that did not go are sent again (after 1, 2 and 5 minutes, then failed and shown).
    name: 'loupe-alerts',
    schedule: '*/5 * * * *',
    path: '/api/cron/alerts',
    // A run is at most 10 alerts × (8 + 20) s; the alerts' lease (5 min) is longer than that.
    timeoutMilliseconds: 285_000,
  },
  {
    // D192, every 3 minutes: tracking numbers due to be cancelled at the courier
    // (holds, address changes, cancelled orders, clubs); a refusal is retried for 2 h.
    name: 'loupe-number-cancels',
    schedule: '*/3 * * * *',
    path: '/api/cron/number-cancels',
    timeoutMilliseconds: 110_000,
  },
  {
    // D194, R2.5: the Delhivery wallet every half hour, 08:30 to 17:00 Asia/Kolkata; below Rs 1,000 one alert a day.
    name: 'loupe-delhivery-wallet',
    schedule: '*/30 3-11 * * *',
    path: '/api/cron/delhivery-wallet',
    timeoutMilliseconds: 60_000,
  },
  {
    // Every 3 minutes, day and night (D195): the order watcher. Dispatch shows it red when its cursor is 15 minutes old.
    name: 'loupe-order-watch',
    schedule: '*/3 * * * *',
    path: '/api/cron/order-watch',
    timeoutMilliseconds: 120_000,
  },
  {
    // 16:31 Asia/Kolkata, after the 4:30 pm cutoff (D197, R4.8): makes the day's hold list, or "Hold list: none today".
    name: 'loupe-hold-list',
    schedule: '1 11 * * *',
    path: '/api/cron/hold-list',
    timeoutMilliseconds: 110_000,
  },
  {
    // 17:00 Asia/Kolkata (D197, R4.8): the same route alerts when nobody pressed Hold list checked.
    name: 'loupe-hold-list-check',
    schedule: '30 11 * * *',
    path: '/api/cron/hold-list',
    timeoutMilliseconds: 110_000,
  },
  {
    // 09:00 Asia/Kolkata (D200, R6.6, R6.7): Loupe's booked parcels against the couriers; shows and alerts only.
    name: 'loupe-morning-check',
    schedule: '30 3 * * *',
    path: '/api/cron/morning-check',
    timeoutMilliseconds: 110_000,
  },
  {
    // 12:00 Asia/Kolkata (D200, R6.8): Delhivery parcels booked today and no pickup marked → one owner alert.
    name: 'loupe-pickup-check',
    schedule: '30 6 * * *',
    path: '/api/cron/pickup-check',
    timeoutMilliseconds: 60_000,
  },
]

function required(key: string): string {
  const value = process.env[key]?.trim()
  if (!value) throw new Error(`${key} is missing from .env`)
  return value
}

function productionBaseUrl(): string {
  const raw = required('CRON_BASE_URL')
  const url = new URL(raw)
  if (url.protocol !== 'https:') {
    throw new Error('CRON_BASE_URL must use https:// because pg_net calls it over the public internet')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('CRON_BASE_URL must be a plain origin with no credentials, query, or fragment')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

async function upsertVaultSecret(
  client: ReturnType<typeof pgClient>,
  name: string,
  value: string,
  description: string,
): Promise<void> {
  const existing = await client.query<{ id: string }>(
    'select id from vault.secrets where name = $1 limit 1',
    [name],
  )

  if (existing.rowCount && existing.rows[0]) {
    await client.query('select vault.update_secret($1::uuid, $2, $3, $4)', [
      existing.rows[0].id,
      value,
      name,
      description,
    ])
    return
  }

  await client.query('select vault.create_secret($1, $2, $3)', [value, name, description])
}

function commandFor(job: CronJob): string {
  // Every value is selected from the constant JOBS table above, never user input.
  return `
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = '${VAULT_BASE_URL}'
        limit 1
      ) || '${job.path}',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = '${VAULT_SECRET}'
          limit 1
        )
      ),
      body := jsonb_build_object(
        'source', 'supabase-pg-cron',
        'requested_at', now()
      ),
      timeout_milliseconds := ${job.timeoutMilliseconds}
    ) as request_id;
  `
}

async function main(): Promise<void> {
  const baseUrl = productionBaseUrl()
  const secret = validatedCronSecret(process.env.CRON_SECRET)
  const client = pgClient()
  await client.connect()

  try {
    const extensions = await client.query<{ extname: string }>(
      `select extname from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault')`,
    )
    const installed = new Set(extensions.rows.map((row) => row.extname))
    for (const requiredExtension of ['pg_cron', 'pg_net', 'supabase_vault']) {
      if (!installed.has(requiredExtension)) {
        throw new Error(
          `${requiredExtension} is not installed. Run the Phase 3A migration first; ` +
            `do not create cron jobs around a missing extension.`,
        )
      }
    }

    await client.query('begin')
    try {
      await upsertVaultSecret(
        client,
        VAULT_BASE_URL,
        baseUrl,
        'Stable production origin used by Loupe pg_cron jobs.',
      )
      await upsertVaultSecret(
        client,
        VAULT_SECRET,
        secret,
        'Shared bearer secret for Loupe POST /api/cron/* routes.',
      )

      for (const job of JOBS) {
        await client.query('select cron.schedule($1, $2, $3)', [
          job.name,
          job.schedule,
          commandFor(job),
        ])
      }
      for (const name of RETIRED_JOBS) {
        // cron.unschedule raises on an unknown name; only unschedule what exists.
        await client.query(
          'select cron.unschedule(jobid) from cron.job where jobname = $1',
          [name],
        )
      }
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    }

    const configured = await client.query<{
      jobid: number
      jobname: string
      schedule: string
      active: boolean
    }>(
      `select jobid, jobname, schedule, active
         from cron.job
        where jobname = any($1::text[])
        order by jobname`,
      [JOBS.map((job) => job.name)],
    )

    console.log(`Cron target: ${baseUrl}`)
    console.table(configured.rows)
    if (configured.rows.length !== JOBS.length || configured.rows.some((job) => !job.active)) {
      throw new Error(`Expected ${JOBS.length} active Loupe jobs, found ${configured.rows.length}`)
    }
  } finally {
    await client.end()
  }
}

main().catch((error: unknown) => {
  console.error(`\ncron:configure failed\n${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
