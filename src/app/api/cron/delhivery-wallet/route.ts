import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

/** R2.5 (D194): pg_cron every half hour in office hours. One wallet read; below Rs 1,000 a `wallet_low` alert, once a day. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { checkWallet, delhiveryCourier } = await import('@/lib/couriers/delhivery')
    const { raiseAlert: alert } = await import('@/lib/flow/alerts') // D198: stored under its key, sent to the owner and the wallet list
    return checkWallet(delhiveryCourier({ apiKey: serverEnv.delhiveryApiKey, one: serverEnv.delhiveryOne }), alert)
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
