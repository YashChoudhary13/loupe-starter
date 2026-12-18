'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { raiseAlert } from '@/lib/flow/alerts'
import { answerPage, retryPage, rollPage } from '@/lib/flow/pages'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress, slipShopifyError } from '@/lib/shopify/slip-orders'
import { retryProgress } from '@/lib/slips/print'
import { loadBatch, record, rowsOf, setProgress } from '@/lib/slips/store'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type State = { ok: boolean; message: string }
const fail = (cause: unknown): State => ({ ok: false, message: cause instanceof Error ? cause.message : 'Loupe could not be reached. Try again.' })

/** Marks In progress again every order of a batch whose write failed. The actor comes from the session, never from the browser. */
export async function retryProgressAction(batchId: string): Promise<State> {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!UUID.test(String(batchId))) throw new Error('Reload Print slips and try again.')
    const batch = await loadBatch(batchId)
    if (!batch) throw new Error('This batch no longer exists. Reload Print slips.')
    const rows = batch.pages?.length ? await rowsOf(batch.pages.map(page => page.order_id)) : batch.rows
    const client = new ShopifyClient()
    const result = await retryProgress(batchId, rows, by, { readOrders: ids => readOrders(client, ids), store: { rows: rowsOf, setProgress, record }, reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined) })
    revalidatePath('/dispatch/print')
    return { ok: result.failed.length === 0, message: result.failed.length ? `${result.fixed} marked; still failing: ${result.failed.map(item => `${item.name} (${item.error})`).join('; ')}` : result.fixed ? `${result.fixed} order${result.fixed === 1 ? '' : 's'} marked In progress.` : 'Nothing to retry.' }
  } catch (cause) { return { ok: false, message: slipShopifyError(cause) } }
}

/** Retry (R2.3, hard rule 4): a red page goes back to the queue and prints with the next print once it books. */
export async function retryPageAction(pageId: string): Promise<State> {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!UUID.test(String(pageId))) throw new Error('Reload Print slips and try again.')
    const page = await retryPage(pageId, by)
    revalidatePath('/dispatch/print')
    return { ok: true, message: `Qimati${page.order_number} is tried again with the next print.` }
  } catch (cause) { return fail(cause) }
}

/** R2.4: for a long outage, the owner prints the page without a number; the desk uses a sticker from the roll. Owner only. */
export async function printWithRollStickerAction(pageId: string): Promise<State> {
  try {
    const operator = await requireOperatorForAction()
    if (operator.role !== 'admin') throw new Error('Only the owner can print a slip with a roll sticker.')
    if (!UUID.test(String(pageId))) throw new Error('Reload Print slips and try again.')
    const page = await rollPage(pageId, actorFor(operator))
    revalidatePath('/dispatch/print')
    // review-b B3: a booking sent before may exist at the courier; the owner is told where to look before using a sticker.
    const maybe = page.booking_ref && !(page.state === 'red' && page.red_kind === 'answer_lost') ? ` A booking may already exist under ${page.booking_ref}: look it up on the courier's site and cancel it there.` : ''
    return { ok: true, message: `Qimati${page.order_number} prints with the next print, marked ROLL STICKER and without a number.${maybe}` }
  } catch (cause) { return fail(cause) }
}

/** R3.6: any operator answers whether the older order is still in the office. "It has left" books the new order alone and
 * tells the owner the older one left without the fulfilment scan. */
export async function answerStillHereAction(pageId: string, answer: 'here' | 'left'): Promise<State> {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!UUID.test(String(pageId)) || (answer !== 'here' && answer !== 'left')) throw new Error('Reload Print slips and try again.')
    const page = await answerPage(pageId, answer, by)
    const older = page.detail.older
    if (answer === 'left' && older) void raiseAlert({ kind: 'left_without_scan', key: `left_without_scan:${older}`, headline: `Qimati${older} left the office without the fulfilment scan.`, lines: [`Said on Print slips by ${by} while clubbing Qimati${page.order_number}.`, 'Fulfil it by hand in Dispatch with the number it went with.'], orders: [older, page.order_number] })
    revalidatePath('/dispatch/print')
    return { ok: true, message: answer === 'here' ? `Qimati${page.order_number} is decided again with Qimati${older} in the office; it prints with the next print.` : `Qimati${page.order_number} is booked on its own with the next print.` }
  } catch (cause) { return fail(cause) }
}
