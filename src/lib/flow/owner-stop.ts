import type { SlipStrip } from '@/lib/slips/types'

/** Shared with the pure print and dispatch modules, which cannot import serverEnv. */
export const guardStops = () => process.env.OWNER_CANCEL === 'on' || process.env.OWNER_CANCEL === 'guard'

export class StoppedOrderError extends Error {}
export const stopWords = (order: number, note: string, label = false) =>
  `Qimati${order}: DTDC booking cancelled (${note}). ${label ? 'Do not give it to DTDC.' : 'Ask the owner.'}`

export function stoppedOrder(rows: readonly { order_number: number; strip: SlipStrip }[]): string | null {
  const row = guardStops() && rows.find(row => row.strip.ownerCancel)
  return row ? stopWords(row.order_number, row.strip.ownerCancel!.note) : null
}
