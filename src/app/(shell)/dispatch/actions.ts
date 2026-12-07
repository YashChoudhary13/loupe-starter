'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, dispatchShopifyError, readDispatchOrder, releaseHolds } from '@/lib/shopify/dispatch-orders'
import { pushParcel, type PushExpectation, type PushResult } from '@/lib/dispatch/push'
import { scanParcel, type ScanOutcome } from '@/lib/dispatch/scan'
import type { ScanExpectation, ScanKind } from '@/lib/dispatch/scan-plan'
import { addScanRow, discardParcel, groupOrder, openScanParcel, parcelRowsOf, releasedIn, stageTracking, supabasePushStore, ungroupOrder } from '@/lib/dispatch/store'
import { cancelledSlips, liveSlips, loadRowsByNumbers, slipsListing } from '@/lib/slips/store'

export interface DispatchState { readonly ok: boolean; readonly message: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d{0,22}$/

/** The browser's copy of what the confirm sheet showed. Only its shape is trusted here; `pushParcel` decides whether it still matches the row. */
function confirmed(input: unknown): PushExpectation {
  const value = (input ?? {}) as Partial<Record<keyof PushExpectation, unknown>>
  const orderIds = Array.isArray(value.orderIds) ? value.orderIds : []
  if (typeof value.carrier !== 'string' || typeof value.tracking !== 'string' || orderIds.length < 1 || orderIds.length > 50 || orderIds.some(id => typeof id !== 'string' || !ORDER_GID.test(id))) throw new Error('Reload Dispatch and try again.')
  return { carrier: value.carrier, tracking: value.tracking, orderIds: orderIds as string[] }
}

/** Runs one change as the signed-in operator. The actor always comes from the session, never from the browser. */
async function run(work: (by: string) => Promise<string>): Promise<DispatchState> {
  try {
    const by = actorFor(await requireOperatorForAction())
    const message = await work(by)
    revalidatePath('/dispatch')
    return { ok: true, message }
  } catch (cause) { return { ok: false, message: dispatchShopifyError(cause) } }
}

export async function stageTrackingAction(input: { orderId: string; orderName: string; tracking: string; carrier?: string }): Promise<DispatchState> {
  return run(async by => { await stageTracking({ orderId: String(input.orderId), orderName: String(input.orderName), tracking: String(input.tracking ?? ''), carrier: input.carrier === undefined ? undefined : String(input.carrier), by }); return 'Saved.' })
}
export async function groupOrderAction(input: { primaryOrderId: string; primaryOrderName: string; orderId: string; orderName: string }): Promise<DispatchState> {
  return run(async by => { await groupOrder({ primaryOrderId: String(input.primaryOrderId), primaryOrderName: String(input.primaryOrderName), orderId: String(input.orderId), orderName: String(input.orderName), by }); return 'Added to the parcel.' })
}
export async function ungroupOrderAction(orderId: string): Promise<DispatchState> {
  return run(async by => { await ungroupOrder({ orderId: String(orderId), by }); return 'Removed from the parcel.' })
}
export async function discardParcelAction(parcelId: string): Promise<DispatchState> {
  return run(async by => { if (!UUID.test(String(parcelId))) throw new Error('Reload Dispatch and try again.'); await discardParcel({ parcelId, by }); return 'Discarded.' })
}

/** Two clients: reads retry as usual; writes (fulfil, release a hold) are sent once, with a 60 s limit, because undici's
 * default of 300 s outlives the 120 s stale-claim takeover. An abort is an ordinary failure: the re-read decides. */
function shopifyClients(): { reader: ShopifyClient; writer: ShopifyClient } {
  const reader = new ShopifyClient()
  return { reader, writer: new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(60_000) }) }) }
}

const KINDS: readonly ScanKind[] = ['fulfil', 'release', 'finish', 'already', 'stop', 'cancelled', 'skip']
/** The browser's copy of what the confirm sheet showed. Only its shape is trusted; `scanParcel` compares it with a fresh classification. */
function scanExpectation(input: unknown): ScanExpectation {
  const value = (input ?? {}) as { number?: unknown; lines?: unknown }
  const lines = (Array.isArray(value.lines) ? value.lines : []) as { orderId?: unknown; kind?: unknown }[]
  const fine = (line: { orderId?: unknown; kind?: unknown }) => !!line && typeof line.orderId === 'string' && /^(gid:\/\/shopify\/Order\/[1-9]\d{0,22}|missing:\d{1,9})$/.test(line.orderId) && KINDS.includes(line.kind as ScanKind)
  if (typeof value.number !== 'string' || value.number.length > 40 || lines.length < 1 || lines.length > 50 || !lines.every(fine)) throw new Error('Scan the parcel again.')
  return { number: value.number, lines: lines.map(line => ({ orderId: line.orderId as string, kind: line.kind as ScanKind })) }
}

/** Scan to fulfil (D191): one scanned code, and after a confirm sheet what it showed. The server reads every slip row and
 * order itself; the actor comes from the session. A throw here happens before anything is written (scanParcel catches
 * every failure once it starts sending), so "nothing was sent" is true. */
export async function scanParcelAction(code: string, confirmed?: ScanExpectation): Promise<ScanOutcome> {
  const raw = typeof code === 'string' ? code.slice(0, 64) : ''
  try {
    const by = actorFor(await requireOperatorForAction())
    const expected = confirmed === undefined ? undefined : scanExpectation(confirmed)
    const { reader, writer } = shopifyClients()
    const outcome = await scanParcel(raw, by, {
      store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: input => createFulfillment(writer, input),
      releaseHolds: ids => releaseHolds(writer, ids), now: () => new Date(), newId: randomUUID,
      liveSlips, cancelledSlips, slipsListing, slipsByNumbers: loadRowsByNumbers, parcelRowsOf, releasedIn, openParcel: openScanParcel, addRow: addScanRow,
    }, expected)
    if (outcome.fulfilled) revalidatePath('/dispatch')
    return outcome
  } catch (cause) {
    return { tone: 'red', title: 'Not sent', say: `${dispatchShopifyError(cause)} Nothing was sent.`, number: raw.replace(/\s+/g, '').toUpperCase(), order: null, lines: [], fulfilled: 0 }
  }
}

/** One parcel per call, pushed only if it still matches what the owner confirmed. Reads retry as usual; the fulfilment mutation is sent exactly once. */
export async function pushParcelAction(parcelId: string, expected: PushExpectation): Promise<DispatchState & { results: PushResult[] }> {
  let results: PushResult[] = []
  const state = await run(async by => {
    if (!UUID.test(String(parcelId))) throw new Error('Reload Dispatch and try again.')
    const { reader, writer } = shopifyClients()
    results = await pushParcel(parcelId, by, { store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: input => createFulfillment(writer, input), now: () => new Date(), newId: randomUUID }, confirmed(expected))
    const fulfilled = results.filter(result => result.status === 'fulfilled').length
    return fulfilled === results.length ? `${fulfilled} order${fulfilled === 1 ? '' : 's'} fulfilled.` : `${fulfilled} of ${results.length} orders fulfilled. See each row.`
  })
  return { ...state, results }
}
