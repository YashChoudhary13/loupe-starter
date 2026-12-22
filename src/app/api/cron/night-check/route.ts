import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 300

/** 23:55 IST (D230): files the photographs whose number was really sent, then tells the team and the owner every parcel not
 * picked up that day. Only with the courier-scan job on: before that the desk's own scan decides what left. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const mode = serverEnv.autoFulfil
    if (mode !== 'on') return { mode, skipped: 'AUTO_FULFIL is not on' }
    const { ShopifyClient } = await import('@/lib/shopify/client')
    const { autoDeps, reportDeps } = await import('@/lib/dispatch/auto-store')
    const { nightCheck } = await import('@/lib/flow/night')
    const { nightDeps } = await import('@/lib/flow/night-store')
    const { fileKnown } = await import('@/lib/find/settle')
    const now = new Date(), photos = await fileKnown().catch(cause => ({ failed: cause instanceof Error ? cause.message : String(cause) }))
    return { photos, ...await nightCheck(now, nightDeps(new ShopifyClient(), autoDeps(mode), reportDeps(mode))) }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
