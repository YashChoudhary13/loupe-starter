import 'server-only'
import { randomUUID } from 'node:crypto'
import { custodyReader } from '@/lib/flow/custody'
import { canBook, couriers } from '@/lib/couriers'
import { serverEnv } from '@/lib/env'
import { raiseAlert } from '@/lib/flow/alerts'
import { paperWatchOn } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { listForPrint } from '@/lib/shopify/saved-address'
import { readOrders, reportProgress } from '@/lib/shopify/slip-orders'
import { carrierLookup, delhiveryCheck } from './carrier'
import { decideParcel } from './club'
import { phoneDigits } from './plan'
import { printSlips, type PrintOutcome } from './print'
import { supabasePrintStore } from './store'

/** One print request against the live shop, couriers and store: the Print slips button, the office PC's page and (D239) the
 * timed job all come here. `auto`: printed by itself, so D219's wait applies. */
export async function printLive(by: string, fromNumber: number | null, { auto = false, onlyNumber = null }: { auto?: boolean; onlyNumber?: number | null } = {}): Promise<PrintOutcome> {
  const client = new ShopifyClient()
  return printSlips(by, fromNumber, {
    ...(onlyNumber === null && auto ? { autoBufferMin: serverEnv.printBufferMin } : {}),
    store: supabasePrintStore(), listOpenOrders: () => listForPrint(client), readOrders: ids => readOrders(client, ids),
    reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined),
    carrierFor: carrierLookup(serverEnv.delhiveryApiKey), delhiveryServes: pin => delhiveryCheck(pin, serverEnv.delhiveryApiKey),
    delhiveryPhones: new Set(serverEnv.delhiveryPhones.split(',').map(phone => phoneDigits(phone)).filter((phone): phone is string => !!phone)),
    couriers: couriers(serverEnv), canBook: id => canBook(id, serverEnv), decide: decideParcel,
    alert: async input => { void raiseAlert(input) }, // point 20: stored first, sent without holding up the print
    now: () => new Date(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), newToken: randomUUID,
    paperWatch: paperWatchOn(), // D212: In progress once the printer confirms the paper
    // D215, defect 1c: never read with the switch off; each courier call gives up after 4 s, none starts past the request's time.
    pickedUp: custodyReader(),
  }, onlyNumber)
}
