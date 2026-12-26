import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { agentPrintOn, paperWatchOn } from '@/lib/print-relay/client'
import { slipShopifyError } from '@/lib/shopify/slip-orders'
import { clearForPrint } from '@/lib/slips/agent-store'
import { AGENT_PRINTS } from '@/lib/slips/auto'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { agentHand, livePaperDeps, mayReprint, reconcilePaper } from '@/lib/slips/paper-watch'
import { reprintBatch } from '@/lib/slips/reprint-batch'
import { loadBatch } from '@/lib/slips/store'
import { AT_PRINTER } from '@/lib/slips/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300
type Context = { params: Promise<{ batch: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const refused = (message: string) => new Response(message, { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** The slip document of one batch again, rendered fresh from Shopify with each row as stored now: a reprint (D152), which
 * never books (D192). A batch printed since D192 is its pages, each with its top line; an older batch is its rows. An order
 * whose page waits, or whose slip has lost its number, is left out and named (point 37). The office PC's page also prints
 * a batch it never acknowledged this way, then acknowledges it. D212, paper watch on: the batch is settled first; the
 * office PC's own reprint (`X-Loupe-Auto`) goes only if it may print again by itself at this moment, and nobody's while a
 * job of it may still be on its way (lead's rulings 3, 4); a batch on paper reprints for a person as before. D239: what the
 * office print agent holds of a batch not on paper is stopped first, or nothing prints; with the agent printing, the office
 * PC's page gets nothing. */
export async function GET(request: Request, context: Context) {
  try {
    const operator = await requireOperatorForAction()
    const { batch: batchId } = await context.params
    if (!UUID.test(batchId)) return new Response('No such batch.', { status: 404 })
    const watched = paperWatchOn(), auto = request.headers.get('x-loupe-auto') === '1'
    const agent = agentPrintOn()
    if (auto && agent) return refused(AGENT_PRINTS)
    const alive = watched ? (await reconcilePaper(livePaperDeps(), batchId)).alive : false
    const batch = await loadBatch(batchId)
    if (!batch) return new Response('No such batch.', { status: 404 })
    if (watched && batch.acked_at && auto) return refused('Not printed again: it is on paper already.')
    if (watched && !batch.acked_at && (auto ? !mayReprint(batch, alive) : AT_PRINTER.has(batch.paper?.state ?? '') && !agentHand(batch))) return refused(`Not printed again: ${batch.paper?.note ?? 'Loupe has no word from the printer on it yet.'}`)
    if (watched && !batch.acked_at) { const why = await clearForPrint(batch, agent, auto); if (why) return refused(why) }
    const again = await reprintBatch(batch, actorFor(operator), watched)
    if (again.refused !== undefined) return refused(again.refused)
    const html = renderSlipDocument(again.document)
    return new Response(html, { headers: { ...SLIP_DOCUMENT_HEADERS, 'X-Loupe-Batch': batch.id } })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(slipShopifyError(error), { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}
