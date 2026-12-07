import { dtdcConfigured, type DtdcConfig } from '@/lib/slips/dtdc'
import { delhiveryCourier, type DelhiveryOneConfig } from './delhivery'
import { dtdcCourier } from './dtdc'
import type { CourierId, Couriers } from './types'

/** The couriers Loupe books at print (R1.5), from the server's env (D192). A courier whose settings are missing is
 * absent: its parcels print naming it, without a number, as before D184. Package D adds Delhivery here. */
export interface CourierEnv { dtdc: DtdcConfig; delhiveryApiKey: string; delhiveryOne: DelhiveryOneConfig | null }
export function couriers(env: CourierEnv, send: typeof fetch = fetch): Couriers {
  return {
    ...(dtdcConfigured(env.dtdc) ? { DTDC: dtdcCourier(env.dtdc, send) } : {}),
    // D194: whenever the key (the pin check's) is set, so numbers already booked can be cancelled, tracked and labelled;
    // booking itself is behind `canBook` (design 2.4 point 31).
    ...(env.delhiveryApiKey ? { Delhivery: delhiveryCourier({ apiKey: env.delhiveryApiKey, one: env.delhiveryOne }, send) } : {}),
  }
}
/** Whether a new booking may be made with this courier (design 2.4 point 31): DTDC always; Delhivery only when
 * `DELHIVERY_BOOKING` is exactly `on` (`serverEnv.delhiveryBooking`). The print pipeline asks this before every booking;
 * a parcel it says no to prints naming the courier with no number, as before D194. */
export const canBook = (courier: CourierId, env: { delhiveryBooking: boolean }): boolean => courier === 'DTDC' || env.delhiveryBooking
