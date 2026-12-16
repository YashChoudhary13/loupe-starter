import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'
import type { DelhiveryCourier } from '@/lib/couriers/delhivery'
import { istDay } from '@/lib/flow/day'
import type { AlertInput } from '@/lib/flow/types'

export const runtime = 'nodejs'
export const maxDuration = 60

/** R2.5 (D194): pg_cron every half hour in office hours. One wallet read; below Rs 1,000 a `wallet_low` alert, once a day.
 * D216: beside it, with DELHIVERY_PICKUP on, the next working day's Delhivery pickup (`ensurePickup`). A wallet read that
 * fails never stops the pickup; the route answers the wallet's failure once the pickup is done. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { checkWallet, delhiveryCourier } = await import('@/lib/couriers/delhivery')
    const { raiseAlert: alert } = await import('@/lib/flow/alerts') // D198: stored under its key, sent to the owner and the wallet list
    const courier = delhiveryCourier({ apiKey: serverEnv.delhiveryApiKey, one: serverEnv.delhiveryOne })
    const pickup = serverEnv.delhiveryPickup && serverEnv.delhiveryApiKey ? ensure(courier, alert) : Promise.resolve({ skipped: 'DELHIVERY_PICKUP is not on, or DELHIVERY_API_KEY is empty' })
    const wallet = await checkWallet(courier, alert).finally(() => pickup)
    return { ...wallet, pickup: await pickup }
  },
})

/** Never throws: its own failures are alerts inside; anything else that broke (a database read) is one alert a day under
 * reason ERROR (review 6) and is tried again at the next run. */
async function ensure(courier: DelhiveryCourier, alert: (input: AlertInput) => Promise<unknown>): Promise<Record<string, unknown>> {
  const now = new Date(), today = istDay(now)
  let asked: string | null = null // final look 2: the ERROR key names the day asked for, as ensurePickup's own keys do
  try {
    const [{ ensurePickup, pickupAskedFor }, { pickupRequestDeps }] = await Promise.all([import('@/lib/flow/morning'), import('@/lib/flow/morning-store')])
    asked = pickupAskedFor(now)
    return await ensurePickup(now, pickupRequestDeps(courier))
  } catch (cause) {
    console.error('delhivery pickup not checked:', cause instanceof Error ? cause.message : String(cause))
    const raised = await alert({ kind: 'no_pickup', key: `no_pickup:request:${today}:${asked ?? today}:ERROR`, headline: 'The Delhivery pickup could not be checked.',
      lines: ['Loupe tries again at its next run (every 30 minutes, 08:30 to 17:00). If this repeats, check the pickups on Delhivery One.'] }).catch(() => 'failed')
    return { error: 'The Delhivery pickup could not be checked; it is tried again at the next run.', alert: raised }
  }
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
