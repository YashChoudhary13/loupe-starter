import type { SlipPage } from '@/lib/flow/pages'
import type { Ctx } from './book'
import { plan } from './plan'
import { printedNumber } from './render'
import type { SlipDocumentRow, SlipOrder, SlipPrintRow } from './types'

/** The person's claim has just read the slips. Keep stopped orders available for their own
 * paper, outside the open orders used by every club, rider, fallback and paper decision. */
export function separateCancelled(ctx: Ctx, same: string[], pages: SlipPage[]): Ctx {
  const separate = new Map<string, SlipOrder>()
  for (const id of [...same, ...pages.map(p => p.order_id)]) {
    const order = ctx.open.get(id) ?? (pages.some(p => p.order_id === id && p.kind === 'resend') ? ctx.byId.get(id) : undefined)
    if (order && ctx.strips.get(id)?.ownerCancel) separate.set(id, order)
  }
  if (!separate.size) return ctx
  const open = new Map(ctx.open)
  for (const id of separate.keys()) open.delete(id)
  const remaining = same.flatMap(id => open.get(id) ?? [])
  for (const row of plan(remaining, () => true)) ctx.planned.set(row.order.id, row)
  return { ...ctx, open, separate }
}

// Check the number actually going to paper, after all batch and progress writes. Never substitute a later label.
export async function refreshCancelled(rows: readonly SlipDocumentRow[], read: Ctx['deps']['store']['rows'], byNumber: (numbers: number[]) => Promise<SlipPrintRow[]>, booked?: Record<string, string>) {
  if (!rows.length) return
  const chosen = rows.map(row => ({ row, printed: printedNumber(row.strip, row.page) }))
  const riders = [...new Set(chosen.flatMap(item => item.printed?.rides ?? []))]
  const carriers = new Map((riders.length ? await byNumber(riders) : []).map(row => [row.order_number, row.strip]))
  const fresh = new Map((await read(rows.map(row => row.order_id))).map(row => [row.order_id, row.strip]))
  for (const { row, printed } of chosen) {
    const strip = fresh.get(row.order_id)
    if (!strip) throw new Error('The booking could not be checked. Reprint the batch.')
    if (!printed) {
      if (strip.ownerCancel) row.strip = strip
      continue
    }
    const { number, rides } = printed
    const live = row.page?.kind === 'resend' ? strip.tracking?.resent?.at(-1)?.number : printedNumber(strip, row.page)?.number
    const carrier = rides && carriers.get(rides)
    const travels = !rides || (strip.ridesOn?.order === rides && carrier && !carrier.ownerCancel && carrier.tracking?.number === number && !carrier.tracking.cancelled?.includes(number))
    if (travels && !strip.ownerCancel && live === number && !strip.tracking?.cancelled?.includes(number)) continue
    if (booked) delete booked[row.order_name]
    if (row.page) row.page.number = null
    row.strip = strip.ownerCancel ? strip : { ...strip, tracking: undefined, ridesOn: undefined, words: 'Booking changed. Do not send with this slip.' }
  }
}
