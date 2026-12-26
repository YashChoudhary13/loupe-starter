import 'server-only'
import { canBook, couriers } from '@/lib/couriers'
import { deskBlock } from '@/lib/flow/desk-check'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress } from '@/lib/shopify/slip-orders'
import { labelReader, withLabel } from './label'
import { refreshCancelled } from './owner-print'
import type { SlipDocument } from './render'
import { markRecovered, notReprinted, paperDate } from './print'
import { paperJobs } from './agent-store'
import { confirmLive } from './paper-watch'
import { ackBatch, closeUnprintable, loadRowsByNumbers, record, recordLeftOut, rowsOf, setProgress, waitingOrders } from './store'
import type { SlipBatchRow, SlipDocumentRow } from './types'

/** One stored batch's document again, read fresh from Shopify with each row as stored now; never books (D192). The reprint
 * route and (D239) the timed job, for a batch that never reached paper, both come here. `refused`: why nothing of it prints
 * now. `watched`: the paper watch is on. D239: of a batch not on paper, the orders whose PDF the printer said came out are left
 * out: their slips exist. */
export async function reprintBatch(batch: SlipBatchRow, by: string, watched: boolean): Promise<{ refused: string } | { refused?: undefined; document: SlipDocument }> {
  let rows: SlipDocumentRow[] = batch.rows.filter(row => row.mark !== 'BASELINE')
  if (batch.pages?.length) {
    const stored = new Map((await rowsOf(batch.pages.map(page => page.order_id))).map(row => [row.order_id, row]))
    rows = batch.pages.flatMap(page => { const row = stored.get(page.order_id); return row ? [{ ...row, page: { kind: page.kind, detail: page.detail, firstPrinted: paperDate(row), number: page.booked_number } }] : [] })
  }
  const onPaper = new Set((watched && !batch.acked_at ? await paperJobs(batch) : []).flatMap(job => job.orders))
  rows = rows.filter(row => !onPaper.has(row.order_number))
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
  if (unread.length && (!batch.acked_at || rows.every(row => why.get(row)))) return { refused: `Nothing printed: the courier did not give the label of ${unread.map(row => row.order_name).join(', ')} just now. Try again in a minute.` }
  const left = rows.flatMap(row => (why.get(row) ? [`${row.order_name} (${why.get(row)})`] : [])), leftIds = rows.flatMap(row => (why.get(row) ? [row.order_id] : []))
  rows = rows.filter(row => !why.get(row))
  if (!rows.length) {
    // Nothing of it can go to paper again: the office PC stops trying (point 37). D212, watch on: closed as what it is,
    // no paper (never "on paper"), nothing marked: each order has a newer page.
    if (onPaper.size) { // the rest of it came out: on paper, and only what never printed stays unmarked
      if (leftIds.length) await recordLeftOut(batch.id, leftIds)
      await confirmLive(batch.id, by, 'slips.paper', { left })
    } else if (watched && !batch.acked_at) await closeUnprintable(batch.id, by, left)
    else await ackBatch(batch.id, by)
    return { refused: `Nothing reprinted: ${left.join('; ')}.` }
  }
  const block = await deskBlock(rows, 'reprint')
  if (block) return { refused: block }
  // D212: a confirmation never marks an order a document of this batch left out (finding 4).
  if (watched && !batch.acked_at && leftIds.length) await recordLeftOut(batch.id, leftIds)
  const client = new ShopifyClient(), orders = await readOrders(client, [...new Set(rows.map(row => row.order_id))])
  // A batch never on paper (point 37): this is its first paper, so the orders its request did not mark are marked now.
  // D212: with the paper watch on they are marked once the printer confirms this paper, never here.
  const recovery = batch.acked_at === null && !watched ? await markRecovered(rows, orders, by, { rows: rowsOf, reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined), setProgress }) : null
  await record(batch.id, 'slips.reprinted', { pages: rows.length, left, ...(recovery ? { recovery: true, marked: recovery.marked, failed: recovery.failed.map(item => item.name) } : {}) }, by)
  if (serverEnv.ownerCancel) await refreshCancelled(rows, rowsOf, loadRowsByNumbers)
  return { document: { rows, orders, title: `Qimati packing slips ${batch.printed_at.slice(0, 10)}`, printedBy: batch.printed_by, printedAt: batch.printed_at, backHref: '/dispatch/print', notes: [...(left.length ? [`Not reprinted: ${left.join('; ')}.`] : []), ...(onPaper.size ? [`${onPaper.size} orders of this batch came out already and are left out.`] : [])] } }
}
