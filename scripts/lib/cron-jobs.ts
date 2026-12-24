/**
 * Loupe's timed jobs: one table, two schedulers. scripts/configure-cron.ts turns it into pg_cron jobs on Supabase
 * (the old setup); scripts/cron-crontab.ts turns it into crontab lines that call scripts/cron-call.sh (server 3,
 * own Postgres, 2026-12). Schedules are UTC in both.
 */
export interface CronJob {
  readonly name: string
  readonly schedule: string
  readonly path: `/api/cron/${string}`
  readonly timeoutMilliseconds: number
}

/**
 * D144: these routes no longer exist. `cron.schedule` only ever upserts, so the
 * jobs would keep hitting 404 every minute until somebody unschedules them —
 * which configure-cron.ts does on every run. (The crontab block is rewritten whole, so it needs no such list.)
 */
export const RETIRED_JOBS: readonly string[] = [
  'loupe-drive-watch',
  'loupe-drive-reconcile',
  // The lease sweep only re-queued the enhancement worker's expired claims;
  // the matcher's claim_match_job retakes its own expired leases inline.
  'loupe-intake-sweep',
  'loupe-image-enhance',
]

export const JOBS: readonly CronJob[] = [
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
  {
    // D217: fulfilment from the courier's scan, every 10 minutes (AUTO_FULFIL off: nothing). A run stops starting parcels after
    // 270 s, so two runs never meet. D230: 09:30 to 23:20 Asia/Kolkata, not 11:30 to 20:20: parcel photographs fulfil too, and
    // they come at any hour, so none waits for the next morning.
    name: 'loupe-auto-fulfil',
    schedule: '*/10 4-17 * * *',
    path: '/api/cron/auto-fulfil',
    timeoutMilliseconds: 295_000,
  },
  {
    // The same, 23:30 to 23:50 Asia/Kolkata: the last run before the midnight report.
    name: 'loupe-auto-fulfil-evening',
    schedule: '0-20/10 18 * * *',
    path: '/api/cron/auto-fulfil',
    timeoutMilliseconds: 295_000,
  },
  {
    // D217: 08:50 Asia/Kolkata, the pickups scanned overnight, before the 09:00 morning check looks for parcels that left
    // without the fulfilment scan (a run starts nothing after 270 s, so it is done by 08:55).
    name: 'loupe-auto-fulfil-morning',
    schedule: '20 3 * * *',
    path: '/api/cron/auto-fulfil',
    timeoutMilliseconds: 295_000,
  },
  {
    // D217: 21:05 Asia/Kolkata, the day report to the owner's bot and the team's WhatsApp door (AUTO_FULFIL off: nothing).
    name: 'loupe-day-report',
    schedule: '35 15 * * *',
    path: '/api/cron/day-report',
    timeoutMilliseconds: 60_000,
  },
  {
    // D217: 21:20 Asia/Kolkata, the day report again to a channel that did not take it at 21:05 (nothing when both did).
    name: 'loupe-day-report-retry',
    schedule: '50 15 * * *',
    path: '/api/cron/day-report',
    timeoutMilliseconds: 60_000,
  },
  {
    // D230: 23:55 Asia/Kolkata, the parcels not picked up today, to the team and the owner (AUTO_FULFIL not `on`: nothing).
    name: 'loupe-night-check',
    schedule: '25 18 * * *',
    path: '/api/cron/night-check',
    timeoutMilliseconds: 295_000,
  },
  {
    // D215: 10:30 Asia/Kolkata, Delhivery's last check before its pickup, on paper (AUTO_FULFIL not `on`: nothing).
    name: 'loupe-last-check-delhivery',
    schedule: '0 5 * * *',
    path: '/api/cron/last-check',
    timeoutMilliseconds: 295_000,
  },
  {
    // D215: 15:15 Asia/Kolkata, DTDC's last check before its pickup, on paper (AUTO_FULFIL not `on`: nothing).
    name: 'loupe-last-check-dtdc',
    schedule: '45 9 * * *',
    path: '/api/cron/last-check',
    timeoutMilliseconds: 295_000,
  },
  {
    // D239: every minute, day and night. The office PC's switch shows "Loupe is not answering" after 4 minutes without it.
    // One run works at a time (its own lock); a minute that finds one at work only says so to the relay.
    name: 'loupe-agent-print',
    schedule: '* * * * *',
    path: '/api/cron/agent-print',
    timeoutMilliseconds: 285_000,
  },
]

/** The crontab block for server 3 (user ubuntu): one line per job, each calling scripts/cron-call.sh on this server's
 * Loupe. scripts/cron-install.sh puts it between these markers and keeps every other crontab line. */
export const CRONTAB_BEGIN = '# >>> loupe timed jobs'
export const CRONTAB_END = '# <<< loupe timed jobs'
const ROOT = '/home/ubuntu/loupe'

export function crontabBlock(jobs: readonly CronJob[] = JOBS): string {
  const lines = jobs.map((job) => {
    const seconds = Math.ceil(job.timeoutMilliseconds / 1000)
    return `${job.schedule} ${ROOT}/current/scripts/cron-call.sh ${job.path} ${seconds} >>${ROOT}/shared/cron.log 2>&1 # ${job.name}`
  })
  return [
    `${CRONTAB_BEGIN} (schedules UTC; made by scripts/cron-crontab.ts from scripts/lib/cron-jobs.ts; failures in shared/cron.log) >>>`,
    ...lines,
    `${CRONTAB_END} <<<`,
  ].join('\n')
}
