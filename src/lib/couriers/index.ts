import { dtdcConfigured, type DtdcConfig } from '@/lib/slips/dtdc'
import { delhiveryCourier, type DelhiveryOneConfig } from './delhivery'
import { dtdcCourier } from './dtdc'
import type { Couriers } from './types'

/** The couriers Loupe books at print (R1.5), from the server's env (D192). A courier whose settings are missing is
 * absent: its parcels print naming it, without a number, as before D184. Package D adds Delhivery here. */
export interface CourierEnv { dtdc: DtdcConfig; delhiveryApiKey: string; delhiveryOne: DelhiveryOneConfig | null; delhiveryBooking: boolean }
export function couriers(env: CourierEnv, send: typeof fetch = fetch): Couriers {
  return {
    ...(dtdcConfigured(env.dtdc) ? { DTDC: dtdcCourier(env.dtdc, send) } : {}),
    // D194: only behind DELHIVERY_BOOKING=on (design 2.4 point 19), with the key the pin check already uses.
    ...(env.delhiveryBooking && env.delhiveryApiKey ? { Delhivery: delhiveryCourier({ apiKey: env.delhiveryApiKey, one: env.delhiveryOne }, send) } : {}),
  }
}
