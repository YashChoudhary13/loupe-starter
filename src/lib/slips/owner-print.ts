import type { SlipPage } from '@/lib/flow/pages'
import type { Ctx, Ready } from './book'
import { plan } from './plan'
import type { SlipOrder } from './types'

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

/** A stop may have committed after flow_book accepted the label, while other pages printed.
 * Refresh just the potentially live X slips before composing the document. */
export async function refreshCancelled(ctx: Ctx, printed: Ready[]) {
  const ids = printed.filter(d => d.strip.tracking?.number.startsWith('X')).map(d => d.order.id)
  if (!ids.length) return
  for (const row of await ctx.deps.store.rows(ids)) {
    if (!row.strip.ownerCancel) continue
    ctx.strips.set(row.order_id, row.strip)
    delete ctx.out.booked[row.order_name]
    for (const page of printed) if (page.order.id === row.order_id) page.booked = null
  }
}
