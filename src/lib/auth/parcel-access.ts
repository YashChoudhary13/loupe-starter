import 'server-only'
import { actorFor, requireOperatorForAction, type Operator } from './authorize'
import { serverEnv } from '@/lib/env'

/** The signed-in account has already been checked against active app_users.
 * Keep the grant separate from admin so it cannot enable other print controls. */
export function canChangeParcel(operator: Operator | null): boolean {
  if (operator?.role === 'admin') return true
  const designated = serverEnv.parcelOperatorId
  return !!designated && operator?.role === 'operator' && operator.id === designated
}

/** Who is acting, for a server action behind that grant; throws for every other account. */
export async function parcelActor(): Promise<string> {
  const operator = await requireOperatorForAction()
  if (!canChangeParcel(operator)) throw new Error('This account cannot change parcels.')
  return actorFor(operator)
}
