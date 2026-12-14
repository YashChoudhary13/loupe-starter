import type { CancelInput } from '@/lib/flow/cancels'
import type { QueuePageInput } from '@/lib/flow/pages'
import { liveNumbers } from '@/lib/flow/numbers'
import { addressKey } from './dtdc'
import type { PrintDeps } from './print'
import { heldNow, isHeld } from './plan'
import { NEED_ADDRESS, type SlipOrder, type SlipPrintRow } from './types'

export class NoSuchSlip extends Error { constructor(message: string) { super(message); this.name = 'NoSuchSlip' } }
/** The slip of one order needs a new page instead of a reprint; the message says what happens next. */
export class NewPageQueued extends Error { constructor(message: string) { super(message); this.name = 'NewPageQueued' } }
export interface ReprintDeps {
  readOrders: PrintDeps['readOrders']
  loadRow(orderNumber: number): Promise<SlipPrintRow | null>
  requestCancel(input: CancelInput): Promise<'requested' | 'already' | 'unknown'>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
}
/** One order's slip again (D181), as stored: Reprint never books (D192). A slip whose order got its address since it printed
 * as Need Address, or whose live number was booked for another address, is not reprinted: an `address` page is queued (the
 * old number cancelled first) and prints with the next print, with "Address changed, new slip" on top (R5.1). A HOLD slip
 * whose hold is lifted is not reprinted either: its released page is queued (D212). */
export async function reprintOne(orderNumber: number, by: string, deps: ReprintDeps): Promise<{ row: SlipPrintRow; order: SlipOrder }> {
  const stored = await deps.loadRow(orderNumber)
  if (!stored || stored.mark === 'BASELINE') throw new NoSuchSlip(`Qimati${orderNumber} has no slip printed from Loupe.`)
  const [order] = await deps.readOrders([stored.order_id])
  if (!order) throw new NoSuchSlip(`Qimati${orderNumber} could not be read from Shopify.`)
  const open = order.fulfillmentStatus !== 'FULFILLED'
  const gotAddress = stored.strip.flags.includes(NEED_ADDRESS) && !!order.shippingAddress?.address1
  const live = stored.strip.tracking?.number, moved = !!live && stored.strip.tracking!.addressKey !== addressKey(order)
  if (open && (gotAddress || moved)) {
    if (moved) for (const { courier, number } of liveNumbers(stored.strip)) await deps.requestCancel({ orderId: order.id, orderNumber, courier, number, reason: 'address', by }) // its further boxes too (R5.5)
    const queued = await deps.queuePage({ orderId: order.id, orderNumber, kind: 'address', by })
    throw new NewPageQueued(`${order.name}'s address ${gotAddress ? 'arrived' : 'changed'} after its slip printed${moved ? `, so its number ${live} is cancelled` : ''}. ${queued === 'already' ? 'Its new slip is already waiting' : 'A new slip is queued'}: it prints with the next print (press Print, or the office PC within 3 minutes).`)
  }
  // D212 (owner, 14 Dec 2026): a HOLD slip whose hold staff have lifted is never printed again. Its "Hold -> In progress"
  // page is queued here when the watcher has not come round yet (every 3 minutes), and Print one prints it.
  if (open && isHeld(stored.mark) && !heldNow(order)) {
    const queued = await deps.queuePage({ orderId: order.id, orderNumber, kind: 'released', by })
    throw new NewPageQueued(`${order.name} is no longer on hold, so its HOLD slip is not printed again. ${queued === 'already' ? 'Its In progress page is already waiting' : 'Its In progress page is queued'}: press Print one for ${order.name} (or Print) and Loupe books and prints it.`)
  }
  return { row: stored, order }
}
