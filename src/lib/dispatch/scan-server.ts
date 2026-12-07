import 'server-only'
import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, dispatchShopifyError, readDispatchOrder, releaseHolds } from '@/lib/shopify/dispatch-orders'
import { cancelledSlips, liveSlips, loadRowsByNumbers, slipsListing } from '@/lib/slips/store'
import { scanParcel, type ScanOutcome } from './scan'
import { ridersOf } from './scan-slips'
import type { ScanExpectation, ScanKind } from './scan-plan'
import { addScanRow, openRowsWithNumber, openScanParcel, parcelRowsOf, supabasePushStore } from './store'

/** Reads retry as usual; the fulfilment (and a hold release, R7.8) is sent once, with a 60 s limit, because undici's default of 300 s outlives the
 * 120 s stale-claim takeover. An abort is an ordinary failure: the re-read decides. The same pair as pushParcelAction. */
function shopifyClients(): { reader: ShopifyClient; writer: ShopifyClient } {
  const reader = new ShopifyClient()
  return { reader, writer: new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(60_000) }) }) }
}

const KINDS: readonly ScanKind[] = ['fulfil', 'release', 'lifted', 'already', 'stop', 'block', 'out', 'skip']
const ORDER_ID = /^(gid:\/\/shopify\/Order\/[1-9]\d{0,22}|missing:\d{1,9})$/
/** The browser's copy of what the confirm showed. Only its shape is trusted; `scanParcel` compares it with a fresh classification. */
export function scanExpectation(input: unknown): ScanExpectation {
  const value = (input ?? {}) as { number?: unknown; lines?: unknown }
  const lines = (Array.isArray(value.lines) ? value.lines : []) as { orderId?: unknown; kind?: unknown }[]
  const fine = (line: { orderId?: unknown; kind?: unknown }) => !!line && typeof line.orderId === 'string' && ORDER_ID.test(line.orderId) && KINDS.includes(line.kind as ScanKind)
  if (typeof value.number !== 'string' || value.number.length > 40 || lines.length < 1 || lines.length > 50 || !lines.every(fine)) throw new Error('Scan the parcel again.')
  return { number: value.number, lines: lines.map(line => ({ orderId: line.orderId as string, kind: line.kind as ScanKind })) }
}

/** One scan as the signed-in operator (D191): the code and, after a confirm, what it showed. The actor comes from the
 * session. A throw here happens before anything is written (scanParcel catches every failure once it starts sending),
 * so "nothing was sent" is true. */
export async function scanAsOperator(code: unknown, confirmed: unknown): Promise<ScanOutcome> {
  const raw = typeof code === 'string' ? code.slice(0, 64) : ''
  try {
    const by = actorFor(await requireOperatorForAction())
    const expected = confirmed === undefined || confirmed === null ? undefined : scanExpectation(confirmed)
    const { reader, writer } = shopifyClients()
    const outcome = await scanParcel(raw, by, {
      store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: input => createFulfillment(writer, input), now: () => new Date(), newId: randomUUID,
      liveSlips, cancelledSlips, slipsListing, slipsByNumbers: loadRowsByNumbers, ridersOf, parcelRowsOf, openRowsWithNumber, openParcel: openScanParcel, addRow: addScanRow, releaseHolds: ids => releaseHolds(writer, ids),
    }, expected)
    if (outcome.fulfilled) revalidatePath('/dispatch')
    return outcome
  } catch (cause) {
    return { tone: 'red', title: 'Not sent', say: `${dispatchShopifyError(cause)} Nothing was sent.`, number: raw.replace(/\s+/g, '').toUpperCase(), order: null, lines: [], fulfilled: 0 }
  }
}
