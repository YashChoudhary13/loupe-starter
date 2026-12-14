import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { canBook, couriers } from '@/lib/couriers'
import { serverEnv } from '@/lib/env'
import { paperWatchOn } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress, slipShopifyError } from '@/lib/shopify/slip-orders'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { markRecovered, notReprinted, paperDate } from '@/lib/slips/print'
import { ackBatch, loadBatch, record, rowsOf, setProgress, waitingOrders } from '@/lib/slips/store'
import type { SlipDocumentRow } from '@/lib/slips/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300
type Context = { params: Promise<{ batch: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The slip document of one batch again, rendered fresh from Shopify with each row as stored now: a reprint (D152), which
 * never books (D192). A batch printed since D192 is its pages, each with its top line; an older batch is its rows. An order
 * whose page waits, or whose slip has lost its number, is left out and named (point 37). The office PC's page also prints
 * a batch it never acknowledged this way, then acknowledges it. */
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
      rows = batch.pages.flatMap(page => { const row = stored.get(page.order_id); return row ? [{ ...row, page: { kind: page.kind, detail: page.detail, firstPrinted: paperDate(row), number: page.booked_number } }] : [] })
    }
    const waiting = await waitingOrders(rows.map(row => row.order_id)), live = couriers(serverEnv)
    const why = new Map(rows.map(row => [row, notReprinted(row, waiting, id => canBook(id, serverEnv) && !!live[id])]))
    const left = rows.flatMap(row => (why.get(row) ? [`${row.order_name} (${why.get(row)})`] : []))
    rows = rows.filter(row => !why.get(row))
    if (!rows.length) {
      await ackBatch(batch.id, actorFor(operator)) // nothing of it can go to paper again: the office PC stops trying (point 37)
      return new Response(`Nothing reprinted: ${left.join('; ')}.`, { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
    }
    const client = new ShopifyClient(), orders = await readOrders(client, [...new Set(rows.map(row => row.order_id))])
    // A batch never on paper (point 37): this is its first paper, so the orders its request did not mark are marked now.
    // D212: with the paper watch on they are marked once the printer confirms this paper, never here.
    const recovery = batch.acked_at === null && !paperWatchOn() ? await markRecovered(rows, orders, actorFor(operator), { reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined), setProgress }) : null
    await record(batchId, 'slips.reprinted', { pages: rows.length, left, ...(recovery ? { recovery: true, marked: recovery.marked, failed: recovery.failed.map(item => item.name) } : {}) }, actorFor(operator))
    const html = renderSlipDocument({ rows, orders, title: `Qimati packing slips ${batch.printed_at.slice(0, 10)}`, printedBy: batch.printed_by, printedAt: batch.printed_at, backHref: '/dispatch/print', notes: left.length ? [`Not reprinted: ${left.join('; ')}.`] : [] })
    return new Response(html, { headers: { ...SLIP_DOCUMENT_HEADERS, 'X-Loupe-Batch': batch.id } })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(slipShopifyError(error), { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}
