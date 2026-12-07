import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 120

/** 16:31 and 17:00 IST (D197, R4.8): makes the day's hold list, "Hold list: none today", or the not-checked alert. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { runHoldListCron } = await import('@/lib/flow/hold-list')
    const { holdListDeps } = await import('@/lib/flow/hold-list-store')
    // ponytail: stand-in until package H's raiseAlert merges; swap this line for it. G goes live after H (design §4 step 9).
    const alert = async (input: { key: string }) => { console.error('hold list alert not sent, no alert channel yet:', input.key) }
    return runHoldListCron(new Date(), { ...holdListDeps(), alert })
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
