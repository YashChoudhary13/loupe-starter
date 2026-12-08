import { NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { istDay } from '@/lib/flow/day'
import { dayView, handView, holdView } from '@/lib/flow/dispatch-views'
import { dispatchShopifyError } from '@/lib/shopify/dispatch-orders'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** What the Dispatch tabs read (D196), one tab per request so a slow Day never holds the hand list: `part=hand`, `hold`
 * or `day` (with `day=YYYY-MM-DD`, today by default). The sign-in check of the scan route; what only the owner may press
 * is decided here from the session's role, never by the browser. Reads only. */
export async function GET(request: Request): Promise<Response> {
  let owner: boolean
  try { owner = (await requireOperatorForAction()).role === 'admin' }
  catch (cause) { return answer({ error: cause instanceof NotAuthorisedError ? cause.message : 'Loupe could not check your sign-in. Reload Dispatch.' }, 401) }
  const params = new URL(request.url).searchParams, part = params.get('part')
  try {
    if (part === 'hand') return answer({ owner, ...(await handView()) })
    if (part === 'hold') return answer({ owner, ...(await holdView()) })
    if (part === 'day') return answer({ owner, ...(await dayView(params.get('day') || istDay(), owner)) })
    return answer({ error: 'Reload Dispatch.' }, 400)
  } catch (cause) {
    return answer({ error: dispatchShopifyError(cause) }, 500)
  }
}
