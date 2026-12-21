'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { canChangeParcel } from '@/lib/auth/parcel-access'
import { canBook, couriers } from '@/lib/couriers'
import { deskBlock } from '@/lib/flow/desk-check'
import { serverEnv } from '@/lib/env'
import { requestCancel } from '@/lib/flow/cancels'
import { liveNumbers } from '@/lib/flow/numbers'
import { StoppedOrderError } from '@/lib/flow/owner-stop'
import { stoppedParcel, COURIER_NAME, courierChoices, leftInParcel, parcelView, resendCourier, whyNot, type ParcelAction, type ParcelFacts, type ParcelView } from '@/lib/flow/parcel-actions'
import { queuePage } from '@/lib/flow/pages'
import type { PageKind } from '@/lib/flow/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { listOpenOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { choiceLabel, courierTags, DOMESTIC, preference, type CustomerChoice, type Domestic } from '@/lib/slips/preference'
import { personKey } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { loadRowByNumber, loadRowsByNumbers, rowsOf } from '@/lib/slips/store'
import { SLIP_CARRIERS, type SlipCarrier } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'

/**
 * Parcel actions (D199): Change courier (R5.4), Add box (R5.5), Send again (R5.6). Each asks the
 * pure checks again from fresh reads, then queues one page (`queuePage`, its `page.queued` event carrying the actor); the
 * page books and prints on Print slips as every page does (design 2.1 rule 1). Change courier cancels the parcel's live
 * numbers first (`requestCancel`, a `cancel.requested` event each), as the watcher does; a second Send again cancels the
 * re-send's number not used yet.
 */
export type ParcelCard = ParcelView & { alsoGoes: string[]; customerChoice?: CustomerChoice }
type Answer = { ok: boolean; message: string; view?: ParcelCard }
const WAITING = ['queued', 'working', 'red', 'question']
const fail = (cause: unknown): Answer => ({ ok: false, message: cause instanceof StoppedOrderError ? cause.message : slipShopifyError(cause) })

async function parcelActor(): Promise<string> {
  const operator = await requireOperatorForAction()
  if (!canChangeParcel(operator)) throw new Error('This account cannot change parcels.')
  return actorFor(operator)
}
function orderNumberOf(input: unknown): number {
  const n = Number(input)
  if (!Number.isInteger(n) || n < 1 || n > 99_999_999) throw new Error('Type the order number, for example 9801.')
  return n
}
const shop = () => new ShopifyClient().config.storeDomain
async function waitingKinds(orderId: string): Promise<PageKind[]> {
  const { data, error } = await supabaseServer().from('slip_pages').select('kind').eq('shop_domain', shop()).eq('order_id', orderId).in('state', WAITING)
  if (error) throw new Error('The waiting pages could not be read. Try again.')
  return (data ?? []).map(page => page.kind as PageKind)
}
/** The order numbers its parcel carried: those its slip names and those riding on it (R3.3). */
async function partnerNumbers(orderNumber: number, named: readonly number[]): Promise<number[]> {
  const { data, error } = await supabaseServer().from('slip_prints').select('order_number').eq('shop_domain', shop()).eq('strip->ridesOn->>order', String(orderNumber)).limit(50)
  if (error) throw new Error('Printed slips could not be read. Try again.')
  return [...new Set([...named, ...(data ?? []).map(row => Number(row.order_number))])].filter(n => n !== orderNumber)
}

/** Fresh: the order's slip row, the order as Shopify has it, its waiting pages, the same person's open orders with their
 * slip rows (who carries a parcel), and whether Loupe may book each courier now. */
async function factsOf(orderNumber: number): Promise<ParcelFacts> {
  const slip = await loadRowByNumber(orderNumber)
  if (!slip) throw new Error(`Qimati${orderNumber} has no slip from Loupe.`)
  const stop = stoppedParcel(slip)
  if (stop) throw new StoppedOrderError(stop)
  const client = new ShopifyClient()
  const [[row], [order], waiting, open] = await Promise.all([rowsOf([slip.order_id]), readFlowOrders(client, [slip.order_id]), waitingKinds(slip.order_id), listOpenOrders(client)])
  if (!row || !order) throw new Error(`Qimati${orderNumber} could not be read. Try again.`)
  const same = open.orders.filter(o => o.id !== order.id && personKey(o) === personKey(order))
  const rows = await rowsOf(same.map(o => o.id))
  const person = same.flatMap(o => { const its = rows.find(r => r.order_id === o.id); return its ? [{ order: o, row: its }] : [] })
  const live = couriers(serverEnv)
  return { order, row, waiting, person, books: id => canBook(id, serverEnv) && !!live[id] }
}
async function cardOf(f: ParcelFacts): Promise<ParcelCard> {
  const id = f.order.customer?.id
  const view = { ...parcelView(f), ...(id ? { customerChoice: { id, courier: preference([f.order]) } } : {}) }
  if (view.why.resend) return { ...view, alsoGoes: [] }
  const others = await partnerNumbers(num(f.order.name), (f.row.strip.with ?? []).map(item => item.number))
  const rows = others.length ? await loadRowsByNumbers(others) : []
  const orders = rows.length ? await readFlowOrders(new ShopifyClient(), rows.map(r => r.order_id)) : []
  return { ...view, alsoGoes: leftInParcel(f.row.strip, orders) }
}
const refused = (action: ParcelAction, f: ParcelFacts, to?: SlipCarrier): Answer | null => { const why = whyNot(action, f, to); return why ? { ok: false, message: why } : null }
async function page(f: ParcelFacts, kind: 'courier' | 'box' | 'resend', by: string, detail?: { courier: SlipCarrier }) {
  const queued = await queuePage({ orderId: f.order.id, orderNumber: num(f.order.name), kind, ...(detail ? { detail } : {}), by })
  revalidatePath('/dispatch/print')
  return queued
}
const listed = (numbers: readonly string[]) => `${numbers.join(' and ')} ${numbers.length > 1 ? 'are' : 'is'} cancelled`

/** What the parcel card shows for one order. */
export async function lookUpParcelAction(orderNumber: number): Promise<Answer> {
  try {
    await parcelActor()
    const view = await cardOf(await factsOf(orderNumberOf(orderNumber)))
    return { ok: true, message: '', view }
  } catch (cause) { return fail(cause) }
}

// Save only a Shopify customer tag. Existing labels, fulfilments and unrelated tags stay intact.
export async function saveCourierChoiceAction(orderNumber: number, previous: CustomerChoice, next: Domestic | null): Promise<Answer> {
  try {
    await parcelActor()
    if (next !== null && !DOMESTIC.includes(next)) throw new Error('Pick a courier.')
    const n = orderNumberOf(orderNumber)
    const row = await loadRowByNumber(n)
    if (!row) throw new Error('Look up the order again.')
    const client = new ShopifyClient({ retryDelaysMs: [0] })
    const [order] = await readFlowOrders(client, [row.order_id])
    const id = order?.customer?.id
    if (!id || order.id !== row.order_id || order.name !== `Qimati${n}` || id !== previous?.id || previous.courier === 'conflict' || preference([order]) !== previous.courier)
      throw new Error('This customer or courier changed. Look up the order again.')
    if (next === previous.courier) return { ok: true, message: 'Already saved.' }
    const old = courierTags(order.customer?.tags)
    // Add first so a failed removal leaves a visible conflict instead of routing by default.
    const change = async (op: 'tagsAdd' | 'tagsRemove', tags: string[]) => {
      type Result = { node: { id: string; tags: string[] } | null; userErrors: unknown[] }
      const data = await client.graphql<Record<typeof op, Result>>(`mutation CustomerCourier($id: ID!, $tags: [String!]!) {
        ${op}(id: $id, tags: $tags) { node { id ... on Customer { tags } } userErrors { field message } }
      }`, { id, tags })
      const result = data[op]
      if (!result?.node || result.node.id !== id || result.userErrors.length) throw new Error('Check the courier tags on the Shopify customer profile.')
      return courierTags(result.node.tags)
    }
    let saved = next ? await change('tagsAdd', [`Courier:${choiceLabel(next)}`]) : []
    if (next && !saved.some(tag => tag.toLowerCase() === `courier:${choiceLabel(next)}`.toLowerCase()))
      throw new Error('The courier was not confirmed. Check the customer profile in Shopify.')
    if (old.length) saved = await change('tagsRemove', old)
    if (preference([{ ...order, customer: { ...order.customer!, tags: saved } }]) !== next)
      throw new Error('Check the courier tags on the Shopify customer profile.')
    return { ok: true, message: next ? `Saved ${choiceLabel(next)} for future orders. Existing labels stay the same.` : 'Future orders will use the usual routing rules.' }
  } catch (cause) { return fail(cause) }
}

/** R5.4: every live number of the parcel is cancelled now, then the courier page is queued; it books and prints with the
 * next print. A queue that fails after the cancel says so, and a second press queues it (no live number is left to cancel). */
export async function changeCourierAction(orderNumber: number, courier: SlipCarrier): Promise<Answer> {
  try {
    const by = await parcelActor(), n = orderNumberOf(orderNumber)
    if (!SLIP_CARRIERS.includes(courier)) throw new Error('Pick a courier.')
    const f = await factsOf(n)
    const no = refused('courier', f, courier)
    if (no) return no
    if (!courierChoices(f.row.strip).includes(courier)) return { ok: false, message: `Qimati${n} already goes with ${COURIER_NAME[courier]}.` }
    const cancelled: string[] = []
    try {
      for (const live of liveNumbers(f.row.strip)) {
        const result = await requestCancel({ orderId: f.order.id, orderNumber: n, courier: live.courier, number: live.number, reason: 'courier', by, deliberate: true })
        if (result !== 'requested' && result !== 'already') return { ok: false, message: `Qimati${n}'s parcel may already be with ${live.courier} (${live.number}). Loupe changed nothing. Ask the owner.` } // D215
        cancelled.push(live.number)
      }
      const queued = await page(f, 'courier', by, { courier })
      if (queued === 'already') return { ok: true, message: `A new slip for Qimati${n} is already waiting to print.` }
    } catch (cause) {
      if (!cancelled.length) throw cause
      return { ok: false, message: `${listed(cancelled)}, but the new slip could not be queued. Press Change courier again.` }
    }
    return { ok: true, message: `${cancelled.length ? `${listed(cancelled)}. ` : ''}Qimati${n}'s new slip with ${COURIER_NAME[courier]} prints with the next print.` }
  } catch (cause) { return fail(cause) }
}

/** R5.5: a second box is booked and printed with the next print; the scan of either number fulfils the order with both. */
export async function addBoxAction(orderNumber: number): Promise<Answer> {
  try {
    const by = await parcelActor(), n = orderNumberOf(orderNumber), f = await factsOf(n)
    const no = refused('box', f)
    if (no) return no
    const block = await deskBlock([f.row], 'box')
    if (block) return {ok:false, message:block}
    const queued = await page(f, 'box', by)
    return { ok: true, message: queued === 'already' ? `A second box for Qimati${n} is already waiting to print.` : `Qimati${n}'s second box is booked and printed with the next print.` }
  } catch (cause) { return fail(cause) }
}

/** R5.6: a new number for a parcel that came back, booked with the courier it went with at the next print. `alsoGoes`: the
 * other orders of the parcel as the confirm named them; nothing is queued if they changed. A re-send's number never
 * scanned is cancelled first. The scan of the new number puts it on each order's fulfilment. */
export async function sendAgainAction(orderNumber: number, alsoGoes: readonly string[]): Promise<Answer> {
  try {
    const by = await parcelActor(), n = orderNumberOf(orderNumber)
    if (!Array.isArray(alsoGoes) || alsoGoes.length > 50 || alsoGoes.some(name => typeof name !== 'string')) throw new Error('Look the order up again.')
    const f = await factsOf(n)
    const no = refused('resend', f)
    if (no) return no
    const card = await cardOf(f)
    if ([...card.alsoGoes].sort().join() !== [...alsoGoes].sort().join()) return { ok: false, message: `The parcel changed since you looked: it carried ${card.alsoGoes.join(', ') || `only Qimati${n}`}. Look it up again.` }
    if (card.unused) {
      const courier = f.row.strip.tracking?.resent?.find(sent => sent.number === card.unused)?.courier ?? resendCourier(f.row.strip)
      const result = await requestCancel({ orderId: f.order.id, orderNumber: n, courier, number: card.unused, reason: 'rebook', by, deliberate: true })
      if (result !== 'requested' && result !== 'already') return { ok: false, message: 'The earlier shipment is not clear. Do not resend. Check with the courier.' }
    }
    try {
      const queued = await page(f, 'resend', by)
      if (queued === 'already') return { ok: true, message: `A new number for Qimati${n} is already waiting to print.` }
    } catch (cause) {
      if (!card.unused) throw cause
      return { ok: false, message: `${listed([card.unused])}, but the new number could not be queued. Press Send again once more.` }
    }
    return { ok: true, message: `${card.unused ? `${listed([card.unused])}. ` : ''}Qimati${n}'s new number is booked and printed with the next print. Scan it at the table to send the parcel.` }
  } catch (cause) { return fail(cause) }
}
