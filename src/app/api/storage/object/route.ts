import { consoleObjectStore } from '@/lib/console/images'
import { LocalObjectStore } from '@/lib/images/local-storage'
import { storageResponse } from '@/lib/images/storage-http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

async function handle(request: Request): Promise<Response> {
  try {
    const store = consoleObjectStore()
    if (store instanceof LocalObjectStore) return storageResponse(request, store)
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } })
  }
}

export const GET = handle
export const HEAD = handle
export const PUT = handle
export const OPTIONS = handle
