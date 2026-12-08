'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { markPickup } from '@/lib/flow/morning'
import { pickupMarkDeps } from '@/lib/flow/morning-store'

/** "Delhivery pickup booked today" (D200, R6.8): staff or the owner, signed in, booked the pickup on Delhivery One (Loupe
 * never creates one, R1.10). Who and when come from the session and the server's clock, never from the browser. */
export async function markPickupBookedAction(day: string): Promise<{ ok: boolean; message: string }> {
  try {
    const by = actorFor(await requireOperatorForAction())
    const message = await markPickup(String(day), by, new Date(), pickupMarkDeps)
    revalidatePath('/dispatch/print')
    return { ok: true, message }
  } catch (cause) { return { ok: false, message: cause instanceof Error ? cause.message : 'Loupe could not record it. Try again.' } }
}
