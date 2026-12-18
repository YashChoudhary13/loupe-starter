import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { holdReason, PAID } from '@/lib/slips/plan'
import type { StoredRow } from '@/lib/slips/print'
import { addressHash } from './numbers'
import type { FlowOrder } from './react'
import { openOrder } from './summary'

// The stop reads dispatch orders, Change courier reads flow orders. Store only the
// scanner's hashed key and placement facts, never the address, note or tags.
export function boxFacts(order: DispatchOrderDetail | FlowOrder) {
  const holds = order.fulfillmentOrders.filter(f => f.status === 'ON_HOLD')
    .map(f => {
      const codes = 'complete' in f ? f.holds?.map(h => h.reason) : f.holdCodes
      return codes?.slice().sort().join(',') || '?'
    }).sort()
  return {
    address: order.shippingAddress?.address1 ? addressHash(order) : null,
    open: openOrder(order), paid: PAID.has(order.financialStatus), held: !!holdReason(order), holds,
    unfulfilled: ['UNFULFILLED', 'IN_PROGRESS', 'ON_HOLD', 'SCHEDULED', 'OPEN'].includes(order.fulfillmentStatus)
      && !order.fulfillments.some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status)),
  }
}
export type BoxFacts = ReturnType<typeof boxFacts>
export type StoppedFacts = BoxFacts & { marked: boolean; takenOut: { order: number; number: string | null } | null }

export const changedBox = (detail: string) =>
  `This box changed while it was stopped: ${detail}. Loupe cannot send it again by itself. Ask the owner: its orders are fulfilled by hand.`

export function boxChange(row: StoredRow, order: FlowOrder, now: BoxFacts, destination: BoxFacts['address']) {
  const was = row.strip.ownerCancel?.facts
  if (order.cancelledAt) return 'cancelled in Shopify'
  if (!now.unfulfilled) return 'fulfilled in Shopify'
  if (!now.open) return 'closed in Shopify'
  if (!was?.open || !was.unfulfilled) return 'the original order could not be verified'
  if (!now.address || now.address !== was.address || now.address !== destination) return 'address changed'
  if (!now.paid || !was.paid) return now.paid ? 'paid now' : 'not fully paid'
  if (now.held !== was.held) return now.held ? 'on hold now' : 'hold lifted'
  if (now.holds.join('|') !== was.holds.join('|') || was.marked !== !!row.held_at) return 'hold changed'
  if (was.takenOut || row.strip.takenOut) return 'pieces taken out'
  if (row.held_at && !now.held) return 'a page is waiting'
}
