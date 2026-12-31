import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'

export const runtime = 'nodejs'
export const maxDuration = 300

const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const { runRetentionPurge } = await import('@/lib/retention/purge')
    const { consoleObjectStore } = await import('@/lib/console/images')
    const { LocalObjectStore } = await import('@/lib/images/local-storage')
    const { supabaseServer } = await import('@/lib/supabase/server')
    const store = consoleObjectStore()
    if (store instanceof LocalObjectStore) await store.cleanupTemporaryFiles()
    const purge = await runRetentionPurge({}, { db: supabaseServer(), store })
    // D243: raw photographs of products sold out for a week. Shopify not answering must not fail the rest of the night's work.
    const { readProductStock, removeSoldOutPhotos } = await import('@/lib/retention/sold-out')
    const { ShopifyClient } = await import('@/lib/shopify/client')
    const soldOut = await removeSoldOutPhotos({}, { db: supabaseServer(), store, readStock: ids => readProductStock(new ShopifyClient(), ids) }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      console.error('sold-out photographs were not removed:', reason)
      return { error: reason }
    })
    // D165: the VPS image cache sweep rides along, best effort — a cache problem never fails retention.
    const { sweepImageCache } = await import('@/lib/images/cache')
    const imageCache = await sweepImageCache().catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      console.warn('image cache sweep failed:', reason)
      return { error: reason }
    })
    return { ...purge, soldOut, imageCache }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
