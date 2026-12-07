'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { resolveAlert } from '@/lib/flow/alerts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** R6.6: an alert on Dispatch's red list is marked resolved or not resolved. The actor comes from the session. */
export async function resolveAlertAction(alertId: string, resolved: boolean, note?: string): Promise<{ readonly ok: boolean; readonly message: string }> {
  try {
    const operator = await requireOperatorForAction()
    if (!UUID.test(String(alertId)) || typeof resolved !== 'boolean') throw new Error('Reload Dispatch and try again.')
    // resolveAlert makes the note one clean line (no phone number, no email, at most 300 characters).
    const done = await resolveAlert({ id: alertId, resolved, by: actorFor(operator), note: typeof note === 'string' ? note : null, admin: operator.role === 'admin' })
    revalidatePath('/dispatch')
    return { ok: true, message: done === 'already' ? 'This was marked already.' : resolved ? 'Marked resolved.' : 'Marked not resolved.' }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : 'The alert could not be marked. Try again.' }
  }
}
