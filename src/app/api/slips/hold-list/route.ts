import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { isOwnOrigin } from '@/lib/faces/server'
import { holdListLate, HoldListRefused, printHoldList } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { holdListDeps } from '@/lib/flow/hold-list-store'
import { slipShopifyError } from '@/lib/shopify/slip-orders'
import { agentPrintOn } from '@/lib/print-relay/client'
import { AGENT_PRINTS } from '@/lib/slips/auto'
import { SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

const text = (message: string, status: number) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** Today's hold list as a document (D197): made on the first request after 4:30 pm and stored, then the same list on
 * every later request. The office PC's page and Dispatch print it from a hidden frame (D152). A POST from Loupe's own
 * pages only: the first print is recorded, and the office PC prints only an unprinted list. Dispatch may post
 * `day=YYYY-MM-DD` for an earlier day's stored list; the office PC's page posts `auto=1` and gets the day's one PC copy. */
export async function POST(request: Request) {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return text('Open Loupe before printing.', 403)
    const form = new URLSearchParams(await request.text()) // Dispatch: day= for an earlier day's list; the office PC: auto=1
    if (form.get('auto') === '1' && agentPrintOn()) return text(AGENT_PRINTS, 409) // D239
    const now = new Date()
    const list = await printHoldList(now, by, holdListDeps(), { day: form.get('day') ?? undefined, auto: form.get('auto') === '1' })
    return new Response(renderHoldList(list, holdListLate(list.day, now)), { headers: SLIP_DOCUMENT_HEADERS })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return text(error.message, 401)
    if (error instanceof HoldListRefused) return text(error.message, 409)
    return text(slipShopifyError(error), 400)
  }
}
