import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

/** 12:00 IST (D200, R6.8): Delhivery parcels booked today and no pickup marked → one owner alert, keyed by the day.
 * Loupe never creates a pickup (R1.10); with DELHIVERY_BOOKING off nothing is booked and nothing is due. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { pickupCheck } = await import('@/lib/flow/morning')
    const { pickupDeps } = await import('@/lib/flow/morning-store')
    return pickupCheck(new Date(), pickupDeps(serverEnv.delhiveryBooking))
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
