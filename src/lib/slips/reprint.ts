import type { CancelAnswer, CancelInput } from '@/lib/flow/cancels'
import type { QueuePageInput } from '@/lib/flow/pages'
import { liveNumbers } from '@/lib/flow/numbers'
import { WAITS } from '@/lib/flow/react'
import { addressKey } from './dtdc'
import { withLabel, type LabelRead } from './label'
import type { PrintDeps } from './print'
import { NEED_ADDRESS, type SlipOrder, type SlipPrintRow } from './types'

export class NoSuchSlip extends Error { constructor(message: string) { super(message); this.name = 'NoSuchSlip' } }
/** The slip of one order needs a new page instead of a reprint; the message says what happens next. */
export class NewPageQueued extends Error { constructor(message: string) { super(message); this.name = 'NewPageQueued' } }
export interface ReprintDeps {
  readOrders: PrintDeps['readOrders']
  loadRow(orderNumber: number): Promise<SlipPrintRow | null>
  requestCancel(input: CancelInput): Promise<CancelAnswer>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
  /** The courier's label, read again for a slip that printed without it (D216, D225). */
  label: LabelRead
}
/** One order's slip again (D181), as stored: Reprint never books (D192). A slip whose order got its address since it printed
 * as Need Address, or whose live number was booked for another address, is not reprinted: an `address` page is queued (the
 * old number cancelled first) and prints with the next print, with "Address changed, new slip" on top (R5.1). */
export async function reprintOne(orderNumber: number, by: string, deps: ReprintDeps): Promise<{ row: SlipPrintRow; order: SlipOrder }> {
  const stored = await deps.loadRow(orderNumber)
  if (!stored || stored.mark === 'BASELINE') throw new NoSuchSlip(`Qimati${orderNumber} has no slip printed from Loupe.`)
  const [order] = await deps.readOrders([stored.order_id])
  if (!order) throw new NoSuchSlip(`Qimati${orderNumber} could not be read from Shopify.`)
  const open = order.fulfillmentStatus !== 'FULFILLED'
  const gotAddress = stored.strip.flags.includes(NEED_ADDRESS) && !!order.shippingAddress?.address1
  const live = stored.strip.tracking?.number, moved = !!live && stored.strip.tracking!.addressKey !== addressKey(order)
  if (open && (gotAddress || moved)) {
    if (moved) for (const { courier, number } of liveNumbers(stored.strip)) { // its further boxes too (R5.5)
      const answer = await deps.requestCancel({ orderId: order.id, orderNumber, courier, number, reason: 'address', by })
      if (answer === 'kept') throw new NewPageQueued(`${order.name}'s parcel is already with ${courier} (${number}). Loupe changed nothing. Ask the owner.`) // D215
      if (answer !== 'requested' && answer !== 'already' && answer !== 'morning' && answer !== 'unread') throw new NewPageQueued('Check the label before making a replacement. Nothing was printed.')
      if (answer === 'morning' || answer === 'unread') throw new NewPageQueued(`${order.name}: ${WAITS[answer]}`) // D215 seam C: no page, nothing cancelled
    }
    const queued = await deps.queuePage({ orderId: order.id, orderNumber, kind: 'address', by })
    throw new NewPageQueued(`${order.name}'s address ${gotAddress ? 'arrived' : 'changed'} after its slip printed${moved ? `, so its number ${live} is cancelled` : ''}. ${queued === 'already' ? 'Its new slip is already waiting' : 'A new slip is queued'}: it prints with the next print (press Print, or the office PC within 3 minutes).`)
  }
  // D225: a slip that printed without its label reads it again here; still unreadable, nothing prints.
  const row = await withLabel(stored, deps.label)
  if (!row) throw new NewPageQueued(`${order.name} is not reprinted: ${stored.strip.tracking?.courier} did not give the label of ${live} just now. Try again in a minute.`)
  return { row, order }
}
