import { isOwnOrigin } from '@/lib/faces/server'
import { scanAsOperator } from '@/lib/dispatch/scan-server'
import { serverTiming } from '@/lib/dispatch/scan-timing'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The page's own origin: one of Loupe's, or the host the request came to (the check Next applies to server actions). */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (isOwnOrigin(origin)) return true
  try { return !!origin && new URL(origin).host === (request.headers.get('x-forwarded-host') ?? request.headers.get('host')) } catch { return false }
}

/** Scan to fulfil (D191). A route, not a server action: Next runs one page's server actions one after another, so the next
 * parcel's scan would wait for the last one's Shopify round trips. Scans run side by side; the row claim keeps them safe. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return Response.json({ error: 'Open Dispatch in Loupe before scanning.' }, { status: 403 })
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return Response.json({ error: 'Use the Dispatch page.' }, { status: 415 })
  let body: { code?: unknown; confirm?: unknown }
  try { body = await request.json() } catch { return Response.json({ error: 'Scan the parcel again.' }, { status: 400 }) }
  if (typeof body?.code !== 'string') return Response.json({ error: 'Scan the parcel again.' }, { status: 400 })
  const outcome = await scanAsOperator(body.code, body.confirm)
  return Response.json(outcome, { headers: { 'Cache-Control': 'no-store', ...(outcome.ms ? { 'Server-Timing': serverTiming(outcome.ms) } : {}) } })
}
