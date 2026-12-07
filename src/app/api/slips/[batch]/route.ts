import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { loadBatch, record, rowsOf } from '@/lib/slips/store'
import type { SlipDocumentRow } from '@/lib/slips/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300
type Context = { params: Promise<{ batch: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The slip document of one batch again, rendered fresh from Shopify with each row as stored now: a reprint (D152), which
 * never books (D192). A batch printed since D192 is its pages, each with its top line; an older batch is its rows. */
export async function GET(_request: Request, context: Context) {
  try {
    const operator = await requireOperatorForAction()
    const { batch: batchId } = await context.params
    if (!UUID.test(batchId)) return new Response('No such batch.', { status: 404 })
    const batch = await loadBatch(batchId)
    if (!batch) return new Response('No such batch.', { status: 404 })
    let rows: SlipDocumentRow[] = batch.rows.filter(row => row.mark !== 'BASELINE')
    if (batch.pages?.length) {
      const stored = new Map((await rowsOf(batch.pages.map(page => page.order_id))).map(row => [row.order_id, row]))
      rows = batch.pages.flatMap(page => { const row = stored.get(page.order_id); return row ? [{ ...row, page: { kind: page.kind, detail: page.detail, firstPrinted: row.firstPrinted, number: page.booked_number } }] : [] })
    }
    const orders = await readOrders(new ShopifyClient(), [...new Set(rows.map(row => row.order_id))])
    await record(batchId, 'slips.reprinted', { pages: rows.length }, actorFor(operator))
    const html = renderSlipDocument({ rows, orders, title: `Qimati packing slips ${batch.printed_at.slice(0, 10)}`, printedBy: batch.printed_by, printedAt: batch.printed_at, backHref: '/dispatch/print' })
    return new Response(html, { headers: SLIP_DOCUMENT_HEADERS })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(slipShopifyError(error), { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}
