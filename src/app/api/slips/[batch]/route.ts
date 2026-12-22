import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { canBook, couriers } from '@/lib/couriers'
import { deskBlock } from '@/lib/flow/desk-check'
import { serverEnv } from '@/lib/env'
import { paperWatchOn } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress, slipShopifyError } from '@/lib/shopify/slip-orders'
import { labelReader, withLabel } from '@/lib/slips/label'
import { refreshCancelled } from '@/lib/slips/owner-print'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { livePaperDeps, mayReprint, reconcilePaper } from '@/lib/slips/paper-watch'
import { markRecovered, notReprinted, paperDate } from '@/lib/slips/print'
import { ackBatch, closeUnprintable, loadBatch, record, loadRowsByNumbers, recordLeftOut, rowsOf, setProgress, waitingOrders } from '@/lib/slips/store'
import { AT_PRINTER, type SlipDocumentRow } from '@/lib/slips/types'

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
 * job of it may still be on its way (lead's rulings 3, 4); a batch on paper reprints for a person as before. */
export async function GET(request: Request, context: Context) {
  try {
    const operator = await requireOperatorForAction()
    const { batch: batchId } = await context.params
    if (!UUID.test(batchId)) return new Response('No such batch.', { status: 404 })
    const watched = paperWatchOn(), auto = request.headers.get('x-loupe-auto') === '1'
    const alive = watched ? (await reconcilePaper(livePaperDeps(), batchId)).alive : false
    const batch = await loadBatch(batchId)
    if (!batch) return new Response('No such batch.', { status: 404 })
    if (watched && batch.acked_at && auto) return refused('Not printed again: it is on paper already.')
    if (watched && !batch.acked_at && (auto ? !mayReprint(batch, alive) : AT_PRINTER.has(batch.paper?.state ?? ''))) return refused(`Not printed again: ${batch.paper?.note ?? 'Loupe has no word from the printer on it yet.'}`)
    let rows: SlipDocumentRow[] = batch.rows.filter(row => row.mark !== 'BASELINE')
    if (batch.pages?.length) {
      const stored = new Map((await rowsOf(batch.pages.map(page => page.order_id))).map(row => [row.order_id, row]))
      rows = batch.pages.flatMap(page => { const row = stored.get(page.order_id); return row ? [{ ...row, page: { kind: page.kind, detail: page.detail, firstPrinted: paperDate(row), number: page.booked_number } }] : [] })
    }
    const waiting = await waitingOrders(rows.map(row => row.order_id)), live = couriers(serverEnv)
    const why = new Map(rows.map(row => [row, notReprinted(row, waiting, id => canBook(id, serverEnv) && !!live[id])]))
    // D225: a slip that printed without its label reads it again. Still unreadable, it is left out of a batch that is on paper and
    // named; a batch never on paper waits whole, because an order left out of it would have no slip and no page to bring one.
    const unread: SlipDocumentRow[] = []
    rows = await Promise.all(rows.map(async row => {
      if (why.get(row)) return row
      const labelled = await withLabel(row, labelReader(live))
      if (labelled) why.set(labelled, null)
      else { unread.push(row); why.set(row, 'its courier did not give the label just now; try again in a minute') }
      return labelled ?? row
    }))
    if (unread.length && (!batch.acked_at || rows.every(row => why.get(row)))) return refused(`Nothing printed: the courier did not give the label of ${unread.map(row => row.order_name).join(', ')} just now. Try again in a minute.`)
    const left = rows.flatMap(row => (why.get(row) ? [`${row.order_name} (${why.get(row)})`] : [])), leftIds = rows.flatMap(row => (why.get(row) ? [row.order_id] : []))
    rows = rows.filter(row => !why.get(row))
    if (!rows.length) {
      // Nothing of it can go to paper again: the office PC stops trying (point 37). D212, watch on: closed as what it is,
      // no paper (never "on paper"), nothing marked: each order has a newer page.
      if (watched && !batch.acked_at) await closeUnprintable(batch.id, actorFor(operator), left)
      else await ackBatch(batch.id, actorFor(operator))
      return refused(`Nothing reprinted: ${left.join('; ')}.`)
    }
    const block = await deskBlock(rows, 'reprint')
    if (block) return refused(block)
    // D212: a confirmation never marks an order a document of this batch left out (finding 4).
    if (watched && !batch.acked_at && leftIds.length) await recordLeftOut(batch.id, leftIds)
    const client = new ShopifyClient(), orders = await readOrders(client, [...new Set(rows.map(row => row.order_id))])
    // A batch never on paper (point 37): this is its first paper, so the orders its request did not mark are marked now.
    // D212: with the paper watch on they are marked once the printer confirms this paper, never here.
    const recovery = batch.acked_at === null && !paperWatchOn() ? await markRecovered(rows, orders, actorFor(operator), { rows: rowsOf, reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined), setProgress }) : null
    await record(batchId, 'slips.reprinted', { pages: rows.length, left, ...(recovery ? { recovery: true, marked: recovery.marked, failed: recovery.failed.map(item => item.name) } : {}) }, actorFor(operator))
    if (serverEnv.ownerCancel) await refreshCancelled(rows, rowsOf, loadRowsByNumbers)
    const html = renderSlipDocument({ rows, orders, title: `Qimati packing slips ${batch.printed_at.slice(0, 10)}`, printedBy: batch.printed_by, printedAt: batch.printed_at, backHref: '/dispatch/print', notes: left.length ? [`Not reprinted: ${left.join('; ')}.`] : [] })
    return new Response(html, { headers: { ...SLIP_DOCUMENT_HEADERS, 'X-Loupe-Batch': batch.id } })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(slipShopifyError(error), { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}
