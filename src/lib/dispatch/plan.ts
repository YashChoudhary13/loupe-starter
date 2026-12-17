import type { Carrier, DispatchOrderSnapshot, PushPlan } from './types'

const refuse = (reason: string): PushPlan => ({ kind: 'refuse', reason })

export const incompleteOrder = (order: DispatchOrderSnapshot) =>
  order.linesComplete === false || !order.fulfillmentOrdersComplete || order.fulfillmentOrders.some(item => !item.complete)

/** What one order needs, decided from a fresh Shopify read. Pure: no I/O, no clock. `statuses` are the fulfilment-order
 * statuses it may fulfil: In progress only, except a partner whose hold a scan released (D191), which is open. */
export function planPush(order: DispatchOrderSnapshot, carrier: Carrier, number: string, statuses: readonly string[] = ['IN_PROGRESS']): PushPlan {
  if (order.cancelledAt) return refuse(`${order.name} is cancelled. Do not ship it.`)
  if (order.closed) return refuse(`${order.name} is archived in Shopify.`)
  if (incompleteOrder(order)) return refuse(`${order.name} is too large to fulfil from Loupe. Fulfil it in Shopify.`)
  const eligible = order.fulfillmentOrders.filter(item => statuses.includes(item.status) && item.canFulfil && item.remaining > 0)
  if (eligible.length === 0) {
    const active = order.fulfillments.filter(item => item.status !== 'CANCELLED')
    const same = active.find(item => item.tracking.some(info => info.company === carrier && info.number === number))
    if (same) return { kind: 'done', fulfillmentId: same.id }
    const other = active.flatMap(item => item.tracking).find(info => info.number)
    if (other) return refuse(`${order.name} is already fulfilled with ${other.company ?? 'another carrier'} ${other.number}.`)
    if (order.fulfillmentOrders.some(item => item.status === 'ON_HOLD')) return refuse(`${order.name} is on hold in Shopify.`)
    return refuse(`${order.name} has nothing In progress to fulfil. Mark it In progress in Shopify.`)
  }
  if (new Set(eligible.map(item => item.locationId)).size > 1) return refuse(`${order.name} has items to send at two locations. Fulfil it in Shopify.`)
  return { kind: 'fulfil', fulfillmentOrderIds: eligible.map(item => item.id) }
}

/** After a push: the id of a SUCCESS fulfilment carrying exactly the sent company and number, else null. `boxes` (D199,
 * R5.5): the further boxes' numbers sent beside it; the fulfilment then carries exactly all of them. */
export function confirmsPush(order: DispatchOrderSnapshot, carrier: Carrier, number: string, boxes: readonly string[] = []): string | null {
  const numbers = [number, ...boxes]
  return order.fulfillments.find(item => item.status === 'SUCCESS' && item.tracking.length === numbers.length && item.tracking.every(info => info.company === carrier && numbers.includes(info.number ?? '')) && numbers.every(n => item.tracking.some(info => info.number === n)))?.id ?? null
}
