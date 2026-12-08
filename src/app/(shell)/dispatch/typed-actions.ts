'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { parseCarrier } from '@/lib/dispatch/carrier'
import { pushParcel } from '@/lib/dispatch/push'
import { slipMarks } from '@/lib/dispatch/scan-slips'
import { supabasePushStore } from '@/lib/dispatch/store'
import { fulfilTyped, typedDeps, type TypedLine } from '@/lib/dispatch/typed'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, dispatchShopifyError, readDispatchOrder } from '@/lib/shopify/dispatch-orders'

const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d{0,22}$/
const ORDER_NAME = /^[\w#-]{1,40}$/

/** R6.4: one parcel of the hand list fulfilled with the number typed for it. The actor comes from the session.
 * `travelsWith`: the row's `travelsWith` as the screen showed it ([] for none); nothing is sent if the parcel changed. */
export async function fulfilTypedAction(input: { orderId: string; number: string; travelsWith: readonly string[]; carrier?: string }): Promise<{ readonly ok: boolean; readonly message: string; readonly lines: TypedLine[] }> {
  try {
    const by = actorFor(await requireOperatorForAction())
    const { orderId, number, travelsWith, carrier } = input ?? {}
    if (!ORDER_GID.test(String(orderId)) || typeof number !== 'string' || number.length > 64 || !Array.isArray(travelsWith) || travelsWith.length > 50 || travelsWith.some(name => typeof name !== 'string' || !ORDER_NAME.test(name))) throw new Error('Reload Dispatch and try again.')
    if (carrier !== undefined) parseCarrier(carrier)
    // As the list's push (actions.ts): reads retry, the fulfilment is sent once, with a 60 s limit.
    const reader = new ShopifyClient()
    const writer = new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }) })
    const outcome = await fulfilTyped({ orderId, number, travelsWith, carrier }, by, typedDeps((parcelId, actor, expected) => pushParcel(parcelId, actor, {
      store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: one => createFulfillment(writer, one), now: () => new Date(), newId: randomUUID, marksOf: slipMarks,
    }, expected)))
    if (outcome.fulfilled) revalidatePath('/dispatch')
    return { ok: outcome.ok, message: outcome.say, lines: outcome.lines }
  } catch (cause) {
    return { ok: false, message: `${dispatchShopifyError(cause)} Nothing was sent.`, lines: [] }
  }
}
