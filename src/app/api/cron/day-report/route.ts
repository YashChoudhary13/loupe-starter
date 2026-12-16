import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

/** D217: 21:05 IST, the day report to the owner's bot and the team's WhatsApp door, once a day; only with AUTO_FULFIL
 * shadow or on. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const mode = serverEnv.autoFulfil
    if (mode === 'off') return { mode, skipped: 'AUTO_FULFIL is off' }
    const { sendDayReport } = await import('@/lib/dispatch/auto-report')
    const { reportDeps } = await import('@/lib/dispatch/auto-store')
    return sendDayReport(new Date(), reportDeps(mode))
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
