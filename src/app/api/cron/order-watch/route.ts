import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 120

/** Every 3 minutes (D195, R4.1, R4.5, R4.8, R5.1 to R5.3, R6.3): orders changed after their slip printed get their numbers
 * cancelled, pages queued and alerts raised. Reads Shopify, never writes to an order. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { runWatch } = await import('@/lib/flow/watch')
    return { ...await runWatch(new Date()) }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
