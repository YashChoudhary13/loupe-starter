import 'server-only'
import { randomUUID } from 'node:crypto'
import { stoppedOrder } from '@/lib/flow/owner-stop'
import { assignedNumber } from '@/lib/flow/numbers'
import { BY_HAND, BY_HAND_ONLY_D, cancelledOrRefunded, cancelledUnsent, HAND_WAITS, handCourier, handOverAllowed, numberCancelled, openOrder, paperTravellers, WAITING_STATES } from '@/lib/flow/summary'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import { personKey } from '@/lib/slips/club'
import { holdReason, num, PAID } from '@/lib/slips/plan'
import { loadRowsByNumbers } from '@/lib/slips/store'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { incompleteOrder } from './plan'
import { guard, type PushStore } from './push'
import type { ScanParcelRow } from './scan'
import { editedNow, editedSay, type LinedSlipRow } from './scan-plan'
import { addScanRow, parcelRowsOf, supabasePushStore } from './store'
import type { DispatchOrderDetail, ParcelOrderRow } from './types'

/**
 * By hand (D196, R6.5): an order handed over at the office (the customer collects, or a nearby delivery by hand) is
 * fulfilled with company "By hand" and no number, and Shopify sends the usual shipped message (it carries the GST bill).
 * Only an order that is In progress (R7.12, strictly: R7.8's exception is the scan's alone), paid, not held, not cancelled,
 * with no number the scan fulfils. The orders its slip put in its parcel go with it when they are In progress (design 2.4
 * point 24, 2.10 amended for F): a held one stays until staff lift its hold in Shopify (By hand never lifts a hold; only
 * the scan does, for an older order held at print, design 2.4 point 39); a
 * lifted one waits for its "Hold -> In progress" page and is fulfilled later, by hand too, as a row of its own. One fulfilment per order: a row claim, one mutation, and only a re-read decides (as the scan).
 * Loupe records it as a Dispatch parcel with carrier "By hand" and no number: who and when, and an `events` row.
 */
export interface ByHandDeps {
  store: Pick<PushStore, 'claim' | 'claimTracking' | 'finish' | 'record'> & { markHanded(parcelId: string, by: string, now: Date): Promise<void> }
  readOrder(orderId: string): Promise<DispatchOrderDetail>
  /** With the lines each row stored (ED2). */
  slipsByNumbers(orderNumbers: readonly number[]): Promise<LinedSlipRow[]>
  parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]>
  /** Which of these orders have a page that replaces their slip still waiting (queued, working, red, a question). */
  waitingPages(orderIds: readonly string[]): Promise<Set<string>>
  /** The order's open By hand parcel, or a new one holding its row; null when its open row is in a parcel with a number. */
  openParcel(order: { id: string; name: string }, by: string): Promise<string | null>
  /** The order's row in this parcel (`parcelOf` names the parcel's order in the history), added when missing; null when the
   * order is open in another parcel. A `fulfilled` row means another click or scan just sent it. */
  addRow(parcelId: string, order: { id: string; name: string }, by: string, parcelOf: string): Promise<ParcelOrderRow | null>
  /** Must be a single-attempt call: a blind retry is never sent. */
  fulfil(input: { fulfillmentOrderIds: readonly string[]; company: typeof BY_HAND; number: null }): Promise<{ id: string }>
  now(): Date
  newId(): string
}
export interface ByHandLine { orderName: string; outcome: 'fulfilled' | 'already' | 'left' | 'failed' | 'busy'; say: string }
export interface ByHandOutcome { ok: boolean; say: string; lines: ByHandLine[]; fulfilled: number }

const active = (o: DispatchOrderDetail) => o.fulfillments.filter(item => item.status !== 'CANCELLED')
/** A fulfilment carrying no number: By hand, or one made in Shopify without a number. */
export const handedOver = (o: DispatchOrderDetail): string | null => active(o).find(item => item.tracking.every(info => !info.number))?.id ?? null
const numbered = (o: DispatchOrderDetail) => active(o).flatMap(item => item.tracking).find(info => info.number)
const heldNow = (o: DispatchOrderDetail) => holdReason(o) || (PAID.has(o.financialStatus) ? '' : `not fully paid, ${o.financialStatus.replace(/_/g, ' ').toLowerCase()}`)
const nameOf = (n: number) => `Qimati${n}`
/** Items still to send, in any state but sent or cancelled. */
const unsent = (o: DispatchOrderDetail) => o.fulfillmentOrders.some(item => item.remaining > 0 && item.status !== 'CLOSED' && item.status !== 'CANCELLED')
const gone = (o: DispatchOrderDetail) => `${o.name} is ${o.cancelledAt ? 'cancelled' : 'refunded'}`

/** The In progress fulfilment orders to send, or a sentence. */
function fulfillable(o: DispatchOrderDetail, notReady: string): string[] | string {
  if (incompleteOrder(o)) return `${o.name} is too large to fulfil from Loupe. Fulfil it in Shopify.`
  const eligible = o.fulfillmentOrders.filter(item => item.status === 'IN_PROGRESS' && item.canFulfil && item.remaining > 0)
  if (!eligible.length) return notReady
  // Items outside the In progress part (an edit after print can put them in a new, open part): R7.12 sends none of them.
  if (o.fulfillmentOrders.some(item => item.remaining > 0 && !['IN_PROGRESS', 'CLOSED', 'CANCELLED'].includes(item.status))) return `${o.name} has items that are not In progress (added after its slip printed?). Loupe will not fulfil it; ask the owner.`
  if (new Set(eligible.map(item => item.locationId)).size > 1) return `${o.name} has items to send at two locations. Fulfil it in Shopify.`
  return eligible.map(item => item.id)
}

/** Why the order cannot be fulfilled by hand, or null. Pure. */
export function refuseByHand(o: DispatchOrderDetail, slip: SlipPrintRow | undefined): string | null {
  const stopped = slip && stoppedOrder([slip])
  if (stopped) return stopped
  const n = o.name, other = numbered(o)
  if (cancelledOrRefunded(o)) return `${gone(o)}. Do not send it.`
  if (other) return `${n} is already fulfilled with ${[other.company, other.number].filter(Boolean).join(' ')}. Nothing was changed.`
  if (o.closed) return `${n} is archived in Shopify. Ask the owner.`
  const hold = holdReason(o)
  if (hold) return `${n} is on hold (${hold}). It stays in the office until staff lift the hold in Shopify.`
  if (!PAID.has(o.financialStatus)) return `${n} is not fully paid (${o.financialStatus.replace(/_/g, ' ').toLowerCase()}). It stays in the office until it is paid.`
  if (!slip) return `${n} has no slip from Loupe, so it is not in the hand list. Ask the owner.`
  // B3, the same at every door: an order a slip took out of a parcel goes nowhere until its own next slip has printed.
  const out = slip.strip.takenOut
  if (out) return `${n} was taken out of ${nameOf(out.order)}'s parcel by a slip, and its new slip has not printed yet. Open Print slips and press Print, then try again. If no slip prints for it, tell the owner.`
  const rides = slip.strip.ridesOn, live = assignedNumber(slip.strip)
  if (rides) return `${n} travels in ${nameOf(rides.order)}'s parcel (${rides.number}). Scan that parcel; it fulfils ${n} too.`
  if (numberCancelled(slip.strip)) return `${n}'s number was cancelled and its new slip has not printed. Do not send this parcel with this slip.`
  if (!handCourier(slip.strip)) return live ? `${n} has its own ${live.courier} number ${live.number}. Scan its parcel; a booked number is never fulfilled by hand.` : `${n}'s slip names no courier. Ask the owner.`
  if (!handOverAllowed(slip.strip)) return BY_HAND_ONLY_D
  return null
}

/** One order: its row in the parcel, a claim, one mutation, and a re-read that decides. Never throws. */
async function send(parcelId: string, parcelOf: string, o: DispatchOrderDetail, ids: readonly string[], by: string, deps: ByHandDeps, members: string[]): Promise<ByHandLine> {
  const line = (outcome: ByHandLine['outcome'], say: string): ByHandLine => ({ orderName: o.name, outcome, say })
  let row: ParcelOrderRow | null
  try { row = await deps.addRow(parcelId, { id: o.id, name: o.name }, by, parcelOf) } catch { return line('failed', `Loupe could not start ${o.name}, so nothing was sent for it. Try again.`) }
  if (!row) return line('failed', `${o.name} is in another parcel under All In progress orders at the foot of the Hand list, so nothing was sent for it. Check it there.`)
  if (row.status === 'fulfilled') return line('already', `${o.name} was already fulfilled by hand.`)
  const requestId = deps.newId()
  let claimed: boolean
  try {
    if (deps.store.claimTracking) {
      const answer = await deps.store.claimTracking({ item: row, requestId, now: deps.now(), number: null, carrier: BY_HAND, boxes: [], members })
      if (typeof answer === 'object') return line('failed', answer.blocked)
      claimed = answer === 'claimed'
    } else claimed = await deps.store.claim(row.id, requestId, deps.now())
  } catch { return line('failed', `Loupe could not start ${o.name}, so nothing was sent for it. Try again.`) }
  if (!claimed) return line('busy', `Someone is fulfilling ${o.name} right now. Wait a moment, then reload.`)
  let failure: string | null = null, fulfillmentId: string | null = null
  try { await deps.fulfil({ fulfillmentOrderIds: ids, company: BY_HAND, number: null }) } catch (cause) { failure = cause instanceof Error ? cause.message : 'Shopify did not answer.' }
  try {
    const fresh = await deps.readOrder(o.id)
    fulfillmentId = handedOver(fresh)
    if (deps.store.claimTracking && !fresh.fulfillments.some(f => f.id === fulfillmentId && f.status === 'SUCCESS')) fulfillmentId = null
  } catch { failure ??= 'Shopify could not be re-read after the fulfilment.' }
  const target = row
  if (fulfillmentId) {
    const id = fulfillmentId
    const saved = await guard('by hand finish write failed', () => deps.store.finish(target.id, requestId, { fulfillmentId: id }, deps.now()))
    return line('fulfilled', saved ? `${o.name} is fulfilled by hand. Shopify tells the customer.` : `${o.name} is fulfilled by hand, but Loupe could not save it. Reload Dispatch; Shopify has it.`)
  }
  const say = `${failure ?? 'Shopify did not confirm the fulfilment.'} Check ${o.name} in Shopify, then try again.`
  await guard('by hand finish write failed', () => deps.store.finish(target.id, requestId, { error: say }, deps.now()))
  return line('failed', say)
}

/** A second click on an order already fulfilled by hand: Loupe's own open row, if any, is settled; Shopify is not called. */
async function settle(o: DispatchOrderDetail, fulfillmentId: string, deps: ByHandDeps): Promise<void> {
  const open = (await deps.parcelRowsOf([o.id])).find(row => row.status !== 'fulfilled' && row.carrier === BY_HAND)
  if (!open) return
  const requestId = deps.newId()
  if (await deps.store.claim(open.id, requestId, deps.now())) await deps.store.finish(open.id, requestId, { fulfillmentId }, deps.now())
}

/** R6.5. `expected`: the travelling orders the screen showed (`HandRow.travelsWith`, [] for none); if the parcel changed
 * since, nothing is sent. */
export async function fulfilByHand(orderId: string, by: string, deps: ByHandDeps, expected: readonly string[]): Promise<ByHandOutcome> {
  const order = await deps.readOrder(orderId)
  const slip = (await deps.slipsByNumbers([num(order.name)])).find(row => row.order_id === order.id)
  const finish = async (outcome: ByHandOutcome, code: string, parcelId: string | null = null): Promise<ByHandOutcome> => {
    await guard('by hand audit write failed', () => deps.store.record(parcelId, 'dispatch.by_hand', { order: order.name, outcome: code, orders: outcome.lines.map(item => ({ order: item.orderName, outcome: item.outcome })) }, by))
    return outcome
  }
  const refused = (say: string, code = 'refused'): Promise<ByHandOutcome> => finish({ ok: false, say, lines: [], fulfilled: 0 }, code)

  const handed = cancelledOrRefunded(order) ? null : handedOver(order)
  if (handed && unsent(order)) return refused(`${order.name} is partly fulfilled without a tracking number. Loupe will not fulfil the rest; ask the owner.`)
  if (handed) {
    await settle(order, handed, deps).catch(cause => console.error('by hand: settling the row failed', cause))
    return finish({ ok: true, say: `${order.name} was already fulfilled without a tracking number (By hand). Nothing changed.`, lines: [], fulfilled: 0 }, 'already')
  }
  const refusal = refuseByHand(order, slip)
  if (refusal || !slip) return refused(refusal ?? '')
  // ED, ED2 (lead): its lines changed since its last page printed, so the box lacks what the edit added: the flag, or its lines
  // as just read against the lines its slip stored (`editedNow`, the watcher's rule). A held or cancelled order is refused above.
  if (editedNow(slip.strip.edited === true, slip.lines, order)) return refused(editedSay(order.name, 'try'))
  if ((await deps.waitingPages([order.id])).has(order.id)) return refused(`A new page for ${order.name} has not printed yet. Open Print slips and press Print, then try again.`)
  const ids = fulfillable(order, `${order.name} is not In progress in Shopify, so Loupe will not fulfil it. Retry its In progress mark on Print slips, or ask the owner.`)
  if (typeof ids === 'string') return refused(ids)
  const typed = (await deps.parcelRowsOf([order.id])).find(row => row.status !== 'fulfilled' && (row.carrier !== BY_HAND || row.tracking_number))
  if (typed) return refused(`${order.name} has ${typed.tracking_number ? `${typed.tracking_number} typed` : 'a parcel'} under All In progress orders at the foot of the Hand list. Push or clear it there instead.`)

  // The orders this slip put in its parcel, read fresh. Same person only (R0, `personKey`).
  const named = slip.strip.with ?? []
  const heldAtPrint = new Set([...(slip.strip.heldWith ?? []), ...named.filter(item => item.status === 'HOLD').map(item => item.number)])
  // The slips of the named orders that are still open, as the hand list reads them (Print slips' open orders: not
  // cancelled, not archived, not fully fulfilled): a carrier that already left must not decide this parcel.
  // H4b: and the slips theirs name, since this slip may be older than part of the parcel of a carrier it names.
  const first = named.length ? (await deps.slipsByNumbers(named.map(item => item.number))).filter(row => row.order_id !== order.id) : []
  const more = [...new Set(first.flatMap(row => (row.strip.with ?? []).map(item => item.number)))].filter(n => n !== slip.order_number && !first.some(row => row.order_number === n))
  const namedSlips = [...first, ...(more.length ? (await deps.slipsByNumbers(more)).filter(row => row.order_id !== order.id) : [])]
  const freshOf = new Map((await Promise.all(namedSlips.map(row => deps.readOrder(row.order_id)))).map(fresh => [fresh.id, fresh]))
  const stillOpen = namedSlips.filter(row => { const fresh = freshOf.get(row.order_id); return !!fresh && openOrder(fresh) })
  // GAP3 (lead): a cancelled order named here is read as one that may not travel, so a cancelled carrier's parcel passes on
  // (ASK 1: only while its parcel has not left).
  const cancelled = namedSlips.filter(row => { const fresh = freshOf.get(row.order_id); return !!fresh && cancelledUnsent(fresh) && !stillOpen.includes(row) })
  // H4 (lead): of the parcel's orders, only one that may travel now carries it (F's rule, as the hand list reads it).
  const travellers = paperTravellers(slip, [slip, ...stillOpen, ...cancelled], row => row === slip || (stillOpen.includes(row) && !heldNow(freshOf.get(row.order_id)!))).map(row => ({ row, fresh: freshOf.get(row.order_id)! }))
  const stopped = stoppedOrder(stillOpen.filter(row => expected.includes(row.order_name) || row.strip.parcelOf === (slip.strip.parcelOf ?? slip.order_number)))
  if (stopped) return refused(stopped)
  const pageWaits = await deps.waitingPages(travellers.map(({ fresh }) => fresh.id))
  // What the hand list shows as `travelsWith`: the same person, open, not held, In progress, no new page waiting.
  const going = travellers.filter(({ row, fresh }) => !cancelledOrRefunded(fresh) && !fresh.closed && !active(fresh).length && personKey(fresh) === personKey(order) && !heldNow(fresh)
    && !row.strip.takenOut && fresh.fulfillmentOrders.some(item => item.status === 'IN_PROGRESS') && !pageWaits.has(fresh.id))
  // ED, ED2 (lead): an order it would send that was edited since its page printed stops the whole parcel (the box must be
  // opened), by the same test on the fresh read already in hand.
  const edited = going.find(({ row, fresh }) => editedNow(row.strip.edited === true, row.lines, fresh))
  if (edited) return refused(editedSay(edited.fresh.name, 'try'))
  if ([...expected].sort().join() !== going.map(({ fresh }) => fresh.name).sort().join()) return refused('This parcel changed since the list was read. Reload Dispatch and check it again.', 'changed')

  const parcelId = await deps.openParcel({ id: order.id, name: order.name }, by)
  if (!parcelId) return refused(`${order.name} is in another parcel under All In progress orders at the foot of the Hand list. Push or clear it there instead.`)
  const members = [order.id, ...going.map(({ fresh }) => fresh.id)]
  const lines: ByHandLine[] = [await send(parcelId, order.name, order, ids, by, deps, members)]
  const carried = lines[0].outcome === 'fulfilled' || lines[0].outcome === 'already'
  for (const { row, fresh } of travellers) {
    const n = fresh.name, left = (say: string) => lines.push({ orderName: n, outcome: 'left', say })
    const hold = heldNow(fresh), other = numbered(fresh)
    if (personKey(fresh) !== personKey(order)) left(`${n}'s name, address or phone differs from ${order.name}'s. Loupe leaves it unfulfilled; ask the owner.`)
    else if (cancelledOrRefunded(fresh)) left(`${gone(fresh)}. Take its items out of the parcel.`)
    else if (handedOver(fresh)) lines.push({ orderName: n, outcome: 'already', say: `${n} was already fulfilled by hand.` })
    else if (other) lines.push({ orderName: n, outcome: 'already', say: `${n} is already fulfilled with ${[other.company, other.number].filter(Boolean).join(' ')}.` })
    else if (fresh.closed) left(`${n} is archived in Shopify. Loupe leaves it unfulfilled; ask the owner.`)
    else if (hold) left(`${n} is on hold (${hold}). Take its items out; it stays until staff lift its hold in Shopify.`)
    // B3: a slip took it out of this parcel; it travels again only once its own next page has printed.
    else if (row.strip.takenOut) left(`${n} was taken out of this parcel by a slip, and its new slip has not printed yet. Loupe leaves it unfulfilled.`)
    else if (!handOverAllowed(row.strip)) left(`${n} is not a D parcel. ${BY_HAND_ONLY_D}`)
    else if (!carried) left(`Not sent: ${order.name} was not fulfilled first.`)
    else {
      const waitForPage = `${n} is waiting for its "Hold -> In progress" page. Once it prints, ${n} is in the hand list: fulfil it there.`
      const its = pageWaits.has(fresh.id) ? (heldAtPrint.has(row.order_number) ? waitForPage : `A new page for ${n} has not printed yet. Loupe leaves it unfulfilled; send it with its new slip.`)
        : fulfillable(fresh, heldAtPrint.has(row.order_number) ? waitForPage : `${n} is not In progress in Shopify. Loupe leaves it unfulfilled; ask the owner.`)
      if (typeof its === 'string') left(its)
      else lines.push(await send(parcelId, order.name, fresh, its, by, deps, members))
    }
  }
  // H4c (review-ed, 8 Dec): a cancelled order stated in this box that F no longer counts in it (the heir's own page waits):
  // its items are still in the box, as the hand list's row says.
  const box = slip.strip.parcelOf ?? slip.order_number
  for (const row of cancelled) if (row.strip.parcelOf === box && !travellers.some(t => t.row === row)) lines.push({ orderName: freshOf.get(row.order_id)!.name, outcome: 'left', say: `${gone(freshOf.get(row.order_id)!)}. Take its items out of the parcel.` })
  const fulfilled = lines.filter(item => item.outcome === 'fulfilled').length
  if (fulfilled) await guard('by hand markHanded write failed', () => deps.store.markHanded(parcelId, by, deps.now()))
  const failed = lines.some(item => item.outcome === 'failed' || item.outcome === 'busy')
  const say = lines.length === 1 || lines[0].outcome === 'busy' || (deps.store.claimTracking && !carried) ? lines[0].say
    : failed ? `${fulfilled} of ${lines.length} orders fulfilled by hand. Read each order below.`
    : `${fulfilled} order${fulfilled === 1 ? '' : 's'} fulfilled by hand. Read each order below.`
  return finish({ ok: !failed, say, lines, fulfilled }, failed ? 'failed' : 'fulfilled', parcelId)
}

// --- Supabase and Shopify -------------------------------------------------------------------------------------------

const shop = () => new ShopifyClient().config.storeDomain
async function openParcel(order: { id: string; name: string }, by: string): Promise<string | null> {
  const db = supabaseServer()
  for (let attempt = 0; attempt < 2; attempt++) {
    const open = (await parcelRowsOf([order.id])).find(row => row.status !== 'fulfilled')
    if (open) return open.carrier === BY_HAND && !open.tracking_number ? open.parcel_id : null
    const parcel = await db.from('dispatch_parcels').insert({ shop_domain: shop(), tracking_number: null, carrier: BY_HAND, carrier_source: 'auto', staged_by: by }).select('id').single()
    if (parcel.error || !parcel.data) throw new Error(`${order.name} could not be started. Try again.`)
    const row = await db.from('dispatch_parcel_orders').insert({ parcel_id: parcel.data.id, shop_domain: shop(), order_id: order.id, order_name: order.name, position: 0 })
    if (!row.error) {
      await guard('by hand staged event not written', () => supabasePushStore().record(parcel.data.id as string, 'dispatch.staged', { origin: 'by_hand', order: order.name, carrier: BY_HAND }, by))
      return parcel.data.id as string
    }
    await db.from('dispatch_parcels').delete().eq('id', parcel.data.id) // another click made the row first: read again
    if (row.error.code !== '23505') throw new Error(`${order.name} could not be started. Try again.`)
  }
  throw new Error(`${order.name} could not be started. Try again.`)
}

/** The one place By hand adds a row through the scan's store: `addScanRow` returns the order's row in this parcel or adds
 * it after the parcel's real last row, and answers null when the order is open in another parcel. Its history row is
 * awaited here. */
async function rowIn(parcelId: string, order: { id: string; name: string }, by: string, parcelOf: string): Promise<ParcelOrderRow | null> {
  const added = await addScanRow(parcelId, order, by, { parcelOf, tracking: BY_HAND })
  await added?.recorded
  return added?.row ?? null
}

async function waitingPages(orderIds: readonly string[]): Promise<Set<string>> {
  if (!orderIds.length) return new Set()
  const { data, error } = await supabaseServer().from('slip_pages').select('order_id').eq('shop_domain', shop()).in('order_id', [...orderIds])
    .in('kind', [...HAND_WAITS]).in('state', [...WAITING_STATES])
  if (error) throw new Error('Printed slips could not be read. Reload and try again.')
  return new Set((data ?? []).map(row => row.order_id as string))
}

/** Reads retry as usual; the fulfilment is sent once, with a 60 s limit (as the scan and the push). */
export function byHandDeps(): ByHandDeps {
  const reader = new ShopifyClient()
  const writer = new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(60_000) }) })
  const push = supabasePushStore()
  return {
    store: {
      claim: push.claim, claimTracking: push.claimTracking, finish: push.finish, record: push.record,
      async markHanded(parcelId, by, now) {
        const { error } = await supabaseServer().from('dispatch_parcels').update({ pushed_by: by, pushed_at: now.toISOString() }).eq('id', parcelId).is('pushed_at', null)
        if (error) throw new Error('The hand-over time could not be saved.')
      },
    },
    readOrder: id => readDispatchOrder(reader, id), slipsByNumbers: loadRowsByNumbers, parcelRowsOf, openParcel, addRow: rowIn, waitingPages,
    fulfil: input => createFulfillment(writer, input), now: () => new Date(), newId: randomUUID,
  }
}
