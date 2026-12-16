import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 300

/** D215 (lead, ruling 2): each courier's last check before its pickup, at DTDC_CHECK_AT and DELHIVERY_CHECK_AT (IST,
 * `last-check.ts`): every parcel of that courier through the scan engine on reads only. The office PC prints it only when it
 * has a line; an empty check prints and sends nothing. AUTO_FULFIL not exactly on: nothing is read. Called twice the same
 * day, a courier's check is made once. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    if (serverEnv.autoFulfil !== 'on') return { skipped: 'AUTO_FULFIL is not on' }
    const { runCourierChecks } = await import('@/lib/flow/last-check')
    const { courierCheckDeps } = await import('@/lib/flow/last-check-store')
    return runCourierChecks(new Date(), courierCheckDeps)
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
