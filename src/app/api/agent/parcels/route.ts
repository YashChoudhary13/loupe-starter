import { JOB_HEADERS as headers, authorized, bad, failure, readBody } from '@/lib/agent-jobs/http'
import { parseRunner } from '@/lib/agent-jobs/label'
import { parseRead, UnreadableParcel } from '@/lib/find/reader'
import { claimWindow, fileWindowReading, finishWindow } from '@/lib/find/server'

/**
 * D182: the Canada runner's side of the WhatsApp TRACKING window. Bearer AGENT_SECRET only.
 *   {action:'claim', runner}                       -> {window: {id, photos:[{id, filename, url}]} | null}
 *   {action:'read', id, orders, pincode, sticker, name, phone}  -> the verdict after the Shopify check (never trusted as
 *                                                    sent; the name and phone are compared, never kept: D230)
 *   {action:'done', window, note?}                 -> the report, and whether the bot took it
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  try {
    const body = await readBody(request)
    if (body.action === 'claim') return Response.json({ ok: true, window: await claimWindow(parseRunner(body.runner)) }, { headers })
    if (body.action === 'read') {
      let read
      try { read = parseRead(JSON.stringify({ orders: body.orders, pincode: body.pincode, sticker: body.sticker, name: body.name, phone: body.phone })) }
      catch (error) { if (error instanceof UnreadableParcel) return bad(error.message); throw error }
      return Response.json({ ok: true, ...(await fileWindowReading(String(body.id ?? ''), read)) }, { headers })
    }
    if (body.action === 'done') {
      const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 300) : null
      return Response.json({ ok: true, ...(await finishWindow(String(body.window ?? ''), note)) }, { headers })
    }
    return bad('Unknown action. Use claim, read or done.')
  } catch (error) {
    return failure(error)
  }
}
