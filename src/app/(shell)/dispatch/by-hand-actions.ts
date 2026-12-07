'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { byHandDeps, fulfilByHand, type ByHandLine } from '@/lib/dispatch/by-hand'
import { dispatchShopifyError } from '@/lib/shopify/dispatch-orders'

const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d{0,22}$/
const ORDER_NAME = /^[\w#-]{1,40}$/

/** R6.5: one order of the hand list fulfilled By hand, with the orders its parcel carries. The actor comes from the
 * session. `travelsWith`: the travelling orders the screen showed; when given, nothing is sent if they changed since. */
export async function fulfilByHandAction(orderId: string, travelsWith?: readonly string[]): Promise<{ readonly ok: boolean; readonly message: string; readonly lines: ByHandLine[] }> {
  try {
    const operator = await requireOperatorForAction()
    if (!ORDER_GID.test(String(orderId))) throw new Error('Reload Dispatch and try again.')
    if (travelsWith !== undefined && (!Array.isArray(travelsWith) || travelsWith.length > 50 || travelsWith.some(name => typeof name !== 'string' || !ORDER_NAME.test(name)))) throw new Error('Reload Dispatch and try again.')
    const outcome = await fulfilByHand(orderId, actorFor(operator), byHandDeps(), travelsWith)
    if (outcome.fulfilled) revalidatePath('/dispatch')
    return { ok: outcome.ok, message: outcome.say, lines: outcome.lines }
  } catch (cause) {
    return { ok: false, message: `${dispatchShopifyError(cause)} Nothing was sent.`, lines: [] }
  }
}
