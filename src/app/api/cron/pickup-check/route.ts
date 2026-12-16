import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

/** 12:00 IST (D200, R6.8): Delhivery parcels booked today and no pickup marked → one owner alert, keyed by the day; with
 * DELHIVERY_BOOKING off nothing is booked and nothing is due. D216, DELHIVERY_PICKUP on (Loupe books the pickups): parcels
 * of earlier days still in the office, as Delhivery's track says, and no pickup stored for today. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { pickupCheck } = await import('@/lib/flow/morning')
    const { pickupDeps } = await import('@/lib/flow/morning-store')
    const courier = serverEnv.delhiveryPickup ? (await import('@/lib/couriers/delhivery')).delhiveryCourier({ apiKey: serverEnv.delhiveryApiKey, one: null }) : undefined
    return pickupCheck(new Date(), pickupDeps(serverEnv.delhiveryBooking, courier))
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
