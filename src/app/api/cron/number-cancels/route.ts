import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 120

/** Every 3 minutes (D192, R4.3): cancels due at the courier, each under a lease; refusals are tried again every 5 minutes
 * for 2 hours with the picked-up check, then one owner alert. Alerts go to `noAlert` until package H is merged. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { couriers } = await import('@/lib/couriers')
    const { runDueCancels, supabaseCancelDeps } = await import('@/lib/flow/cancels')
    const { noAlert } = await import('@/lib/flow/no-alert')
    return { ...await runDueCancels(new Date(), supabaseCancelDeps(couriers(serverEnv), noAlert)) }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
