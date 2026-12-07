import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 300

// D198: every 5 minutes, order-flow alerts that did not go are sent again (after 1, 2 and 5 minutes, then failed).
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { resendDueAlerts } = await import('@/lib/flow/alerts')
    return resendDueAlerts()
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
