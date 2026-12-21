import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { canBook, couriers } from '@/lib/couriers'
import { deskBlock } from '@/lib/flow/desk-check'
import { serverEnv } from '@/lib/env'
import { requestCancel } from '@/lib/flow/cancels'
import { queuePage } from '@/lib/flow/pages'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { NewPageQueued, NoSuchSlip, notReprinted, reprintOne } from '@/lib/slips/print'
import { refreshCancelled } from '@/lib/slips/owner-print'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { paperWatchOn } from '@/lib/print-relay/client'
import { loadRowByNumber, record, loadRowsByNumbers, rowsOf, slipPaper, waitingOrders } from '@/lib/slips/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60
type Context = { params: Promise<{ number: string }> }
const text = (message: string, status: number) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** One order's slip again, as stored (D181; D192: Reprint never books). A slip whose address arrived or changed since it
 * printed queues an "Address changed, new slip" page instead, which the next print books and prints (R5.1). */
export async function GET(_request: Request, context: Context) {
  try {
    const by = actorFor(await requireOperatorForAction())
    const orderNumber = Number((await context.params).number)
    if (!Number.isInteger(orderNumber) || orderNumber < 1 || orderNumber > 99_999_999) return text('Give the order number, for example 9058.', 400)
    const client = new ShopifyClient(), live = couriers(serverEnv)
    // D216: a Delhivery slip that printed without its label reads it again.
    const label = (number: string) => (live.Delhivery ? live.Delhivery.label(number) : Promise.reject(new Error('Delhivery is not set up.')))
    const { row, order } = await reprintOne(orderNumber, by, { loadRow: loadRowByNumber, readOrders: ids => readOrders(client, ids), requestCancel, queuePage, label })
    const why = notReprinted(row, await waitingOrders([row.order_id]), id => canBook(id, serverEnv) && !!live[id])
    if (why) return text(`${row.order_name} is not reprinted: ${why}.`, 409) // point 37
    // D212 (lead's ruling 5): with the paper watch on, the order's own slip (its latest page that makes the slip, never an
    // add-on) must be on paper; while it is not, it is its batch's to print.
    const paper = paperWatchOn() ? await slipPaper(row.order_id) : 'on'
    if (paper === 'not yet') return text(`${row.order_name} is not reprinted: its slip is not confirmed on paper yet. Under Not on paper, press "Paper came out" once you hold it, or Print now to print its batch again.`, 409)
    if (paper === 'closed') return text(`${row.order_name} is not reprinted: its slip's batch was closed with no paper, so its newer slip prints instead. Print it from Not printed yet or Waiting.`, 409)
    const block = await deskBlock([row], 'reprint')
    if (block) return text(block, 409)
    await record(row.batch_id, 'slips.reprinted_one', { order: row.order_name, courier: row.strip.carrier ?? null, number: row.strip.tracking?.number || null }, by)
    if (serverEnv.ownerCancel) await refreshCancelled([row], rowsOf, loadRowsByNumbers)
    const html = renderSlipDocument({ rows: [row], orders: [order], title: `Qimati packing slip ${row.order_name}`, printedBy: by, printedAt: row.printed_at, backHref: '/dispatch/print' })
    return new Response(html, { headers: SLIP_DOCUMENT_HEADERS })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    if (error instanceof NoSuchSlip) return text(error.message, 404)
    if (error instanceof NewPageQueued) return text(error.message, 409)
    return text(slipShopifyError(error), 400)
  }
}
