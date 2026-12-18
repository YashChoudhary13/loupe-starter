'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { checkHoldList } from '@/lib/flow/hold-list'
import { holdListStore } from '@/lib/flow/hold-list-store'

/** "Hold list checked" (D197, R4.8): staff ticked every order on the paper. The actor comes from the session, never from the browser. */
export async function markHoldListCheckedAction(day: string, fingerprint?: string): Promise<{ ok: boolean; message: string }> {
  try {
    const by = actorFor(await requireOperatorForAction())
    const message = await checkHoldList(String(day), by, holdListStore, fingerprint)
    revalidatePath('/dispatch')
    return { ok: true, message }
  } catch (cause) { return { ok: false, message: cause instanceof Error ? cause.message : 'Loupe could not record it. Try again.' } }
}
