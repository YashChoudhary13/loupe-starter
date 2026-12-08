import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 120

/** 09:00 IST (D200, R6.6, R6.7): the parcels Loupe booked against what DTDC and Delhivery say. Only shows and alerts;
 * every alert has a key and the rows it writes are counted again from the same facts, so a doubled call does no harm. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { couriers } = await import('@/lib/couriers')
    const { ShopifyClient } = await import('@/lib/shopify/client')
    const { morningCheck } = await import('@/lib/flow/morning')
    const { supabaseMorningDeps } = await import('@/lib/flow/morning-store')
    return { ...await morningCheck(new Date(), supabaseMorningDeps(new ShopifyClient(), couriers(serverEnv))) }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
