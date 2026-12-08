/**
 * Takes Loupe's timed jobs out of Supabase's pg_cron, the OLD database, at the move to server 3. Once the public
 * address points at server 3, Supabase's jobs would call it on every tick next to server 3's own crontab, so every
 * job would run twice. Always Supabase, even where LOUPE_DB_URL names server 3's database. Safe to run twice.
 * The way back is `npm run cron:configure` on server 1, which schedules them again.
 *
 *   npx tsx scripts/cron-unschedule.ts           unschedule the jobs of scripts/lib/cron-jobs.ts
 *   npx tsx scripts/cron-unschedule.ts --check   change nothing; exit 1 while any of them is still scheduled
 */
import { Client } from 'pg'

import { JOBS } from './lib/cron-jobs'
import { supabaseConfig } from './lib/pg'

// cron.unschedule raises on an unknown name, so only the jobs that exist are unscheduled, by id.
const UNSCHEDULE_SQL =
  'select jobname, cron.unschedule(jobid) from cron.job where jobname = any($1::text[]) order by jobname'
const SCHEDULED_SQL = 'select jobname from cron.job where jobname = any($1::text[]) order by jobname'

async function main(): Promise<number> {
  const names = JOBS.map((job) => job.name)
  const client = new Client(supabaseConfig())
  await client.connect()
  try {
    if (!process.argv.includes('--check')) {
      const done = await client.query<{ jobname: string }>(UNSCHEDULE_SQL, [names])
      console.log(`unscheduled on Supabase: ${done.rows.length} ${done.rows.map((row) => row.jobname).join(' ')}`.trim())
    }
    const left = await client.query<{ jobname: string }>(SCHEDULED_SQL, [names])
    if (left.rows.length === 0) {
      console.log(`none of Loupe's ${names.length} timed jobs is scheduled on Supabase`)
      return 0
    }
    console.log(`still scheduled on Supabase: ${left.rows.length} ${left.rows.map((row) => row.jobname).join(' ')}`)
    return 1
  } finally {
    await client.end()
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`cron-unschedule failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  },
)
