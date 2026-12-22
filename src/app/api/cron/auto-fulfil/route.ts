import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 300

/** D217: every 10 minutes 09:30 to 23:50 IST (D230) and at 08:50. Fulfils, through the scan engine, the parcels Loupe booked that
 * their courier proved picked up; anything not plain is an alert. AUTO_FULFIL off: nothing is read. A doubled call is
 * safe (one fulfilment per order per number, keyed alerts). */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const mode = serverEnv.autoFulfil
    if (mode === 'off') return { mode, skipped: 'AUTO_FULFIL is off' }
    const { autoFulfil } = await import('@/lib/dispatch/auto')
    const { autoDeps } = await import('@/lib/dispatch/auto-store')
    return { ...await autoFulfil(new Date(), autoDeps(mode)) }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
