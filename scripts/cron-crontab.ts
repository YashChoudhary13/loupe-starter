/**
 * Prints Loupe's crontab block for server 3 (own Postgres, no pg_cron): the jobs of scripts/lib/cron-jobs.ts, each
 * calling scripts/cron-call.sh on 127.0.0.1. Prints only; scripts/cron-install.sh checks the clock zone and installs.
 *
 *   npx tsx scripts/cron-crontab.ts
 */
import { crontabBlock } from './lib/cron-jobs'

console.log(crontabBlock())
