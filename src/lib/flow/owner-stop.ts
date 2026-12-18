import type { SlipStrip } from '@/lib/slips/types'

/** Shared with the pure print and dispatch modules, which cannot import serverEnv. */
export const guardStops = () => process.env.OWNER_CANCEL === 'on' || process.env.OWNER_CANCEL === 'guard'

export class RiderLimitError extends Error {}
export class StoppedOrderError extends Error {}
export const unitName = (order: number, members?: number[]) => {
  const others = members?.filter(n => n !== order)
  return `Qimati${order}` + (others?.length ? ` with ${others.join(', ')}` : '')
}

export const pickupWords = (order: number) =>
  `Qimati${order}: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.`

export const stopWords = (order: number, note: string, label = false, more = 0, pickedUp = false) => pickedUp ? pickupWords(order) :
  `Qimati${order}${more ? ` + ${more} more` : ''}: DTDC booking cancelled (${note}). ${label ? 'Do not give it to DTDC.' : 'Ask the owner.'}`

export function stoppedOrder(rows: readonly { order_number: number; strip: SlipStrip }[]): string | null {
  const row = guardStops() && rows.find(row => row.strip.ownerCancel)
  if (!row) return null
  const stop = row.strip.ownerCancel!
  return stopWords(stop.parcel ?? row.order_number, stop.note, false, (row.strip.ownerMembers?.length ?? 1) - 1, stop.pickedUp)
}
