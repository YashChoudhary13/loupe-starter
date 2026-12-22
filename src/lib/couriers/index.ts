import { dtdcConfigured, type DtdcConfig } from '@/lib/slips/dtdc'
import { delhiveryCourier, type DelhiveryOneConfig } from './delhivery'
import { dtdcCourier } from './dtdc'
import { CANCELLED_AT_COURIER, delhiveryTrailsOf, dtdcTrails, pickedUp, type Picked, type TrailRead } from './proof'
import { CourierError, type Courier, type CourierId, type Couriers } from './types'

/** The last guard before a cancel leaves Loupe (owner, 22 Dec 2026: a number already in transit is never cancelled, Qimati10567).
 * Every caller passes here, a one-off script too: the courier's own trail is read first, and only a clear pre-pickup trail, or
 * one already cancelled, lets the call go. Collected, unread or unclear: refused, nothing sent. */
const guarded = (courier: Courier, read: TrailRead): Courier => ({ ...courier, cancel: async (number, evidence) => {
  const answer = (await pickedUp(courier.id, [number], read)).get(number) ?? { state: 'unknown' as const, why: 'not read' }
  if (answer.state !== 'unproven' && !(answer.state === 'unknown' && answer.why === CANCELLED_AT_COURIER))
    throw new CourierError('unknown', `${number} was not cancelled: ${answer.state === 'proven' ? `${courier.id} already has the parcel` : `its ${courier.id} tracking is not clear (${answer.why})`}.`, 'NOT_CLEAR')
  return courier.cancel(number, evidence)
} })

/** The couriers Loupe books at print (R1.5), from the server's env (D192). A courier whose settings are missing is
 * absent: its parcels print naming it, without a number, as before D184. Package D adds Delhivery here. */
export interface CourierEnv { dtdc: DtdcConfig; delhiveryApiKey: string; delhiveryOne: DelhiveryOneConfig | null }
export function couriers(env: CourierEnv, send: typeof fetch = fetch): Couriers {
  return {
    ...(dtdcConfigured(env.dtdc) ? { DTDC: guarded(dtdcCourier(env.dtdc, send), dtdcTrails(env.dtdc.apiKey, send)) } : {}),
    // D194: whenever the key (the pin check's) is set, so numbers already booked can be cancelled, tracked and labelled;
    // booking itself is behind `canBook` (design 2.4 point 31).
    ...(env.delhiveryApiKey ? { Delhivery: guarded(delhiveryCourier({ apiKey: env.delhiveryApiKey, one: env.delhiveryOne }, send), delhiveryTrailsOf(env.delhiveryApiKey, send)) } : {}),
  }
}
/** Whether a new booking may be made with this courier (design 2.4 point 31): DTDC always; Delhivery only when
 * `DELHIVERY_BOOKING` is exactly `on` (`serverEnv.delhiveryBooking`). The print pipeline asks this before every booking;
 * a parcel it says no to prints naming the courier with no number, as before D194. */
export const canBook = (courier: CourierId, env: { delhiveryBooking: boolean }): boolean => courier === 'DTDC' || env.delhiveryBooking
/** D215 (review, defect 1): P3's strict proof (`pickedUp`) of these numbers, read with the couriers' keys; a courier without its
 * key is never read and answers unknown. Used by the watcher and print queue in every mode. `until`: no
 * call starts after it; `timeoutMs`: each call gives up after it (re-check 3: the print request's own limits). Unread = unknown. */
export type ProofRead = (courier: CourierId, numbers: readonly string[], booked: ReadonlyMap<string, number>, until?: number) => Promise<Map<string, Picked>>
export function proofReader(env: { dtdc: { apiKey: string }; delhiveryApiKey: string }, send: typeof fetch = fetch, timeoutMs?: number): ProofRead {
  const call: typeof fetch = timeoutMs ? (input, init) => send(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }) : send
  const trails: Partial<Record<CourierId, TrailRead>> = { ...(env.dtdc.apiKey ? { DTDC: dtdcTrails(env.dtdc.apiKey, call) } : {}), ...(env.delhiveryApiKey ? { Delhivery: delhiveryTrailsOf(env.delhiveryApiKey, call) } : {}) }
  return async (courier, numbers, booked, until) => {
    const read = trails[courier]
    return read ? pickedUp(courier, numbers, read, { booked, ...(until !== undefined ? { until } : {}) }) : new Map(numbers.map((number): [string, Picked] => [number, { state: 'unknown', why: `${courier} is not set up in Loupe` }]))
  }
}
