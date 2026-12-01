import { JOB_HEADERS as headers, bad, failure } from '@/lib/agent-jobs/http'
import { isCronAuthorized } from '@/lib/cron/auth'
import { serverEnv } from '@/lib/env'
import { endWindow, storeWindowPhoto, type WindowKey } from '@/lib/find/server'

/**
 * D182: the WhatsApp bot's door for the TRACKING window. Bearer QC_BOT_SECRET only (the secret the bot already holds
 * for /api/qc/shortages). Everything is in the query string, as n8n sends a file:
 *   POST ?window=&to=&pnid=&filename=&by=   body = the photograph, Content-Type image/jpeg|png|webp
 *   POST ?window=&to=&pnid=&action=end      no body: END was typed
 * Answers {ok:true, duplicate?} or {ok:false, error} with a sentence the bot can show the sender.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_BYTES = 15 * 1024 * 1024

export async function POST(request: Request) {
  let allowed = false
  try { allowed = isCronAuthorized(request, serverEnv.qcBotSecret) } catch { /* not configured: closed */ }
  if (!allowed) return new Response(null, { status: 401, headers })
  try {
    const query = new URL(request.url).searchParams
    const key: WindowKey = { window: query.get('window') ?? '', to: query.get('to') ?? '', phoneNumberId: query.get('pnid') ?? '' }
    if (query.get('action') === 'end') {
      await endWindow(key)
      return Response.json({ ok: true }, { headers })
    }
    if (Number(request.headers.get('content-length') ?? '0') > MAX_BYTES) return bad('That photo is larger than 15 MB.', 413)
    const bytes = Buffer.from(await request.arrayBuffer())
    const mimeType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const result = await storeWindowPhoto(key, { filename: query.get('filename') ?? '', by: query.get('by') ?? '', mimeType, bytes })
    return Response.json({ ok: true, duplicate: result.duplicate }, { headers })
  } catch (error) {
    return failure(error)
  }
}
