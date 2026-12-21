import 'server-only'
import type { Operator } from './authorize'
import { serverEnv } from '@/lib/env'

/** The signed-in account has already been checked against active app_users.
 * Keep the grant separate from admin so it cannot enable other print controls. */
export function canChangeParcel(operator: Operator | null): boolean {
  if (operator?.role === 'admin') return true
  const designated = serverEnv.parcelOperatorId
  return !!designated && operator?.role === 'operator' && operator.id === designated
}
