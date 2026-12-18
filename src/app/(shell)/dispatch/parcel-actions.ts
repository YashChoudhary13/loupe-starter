'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { canBook, couriers } from '@/lib/couriers'
import { serverEnv } from '@/lib/env'
import { requestCancel } from '@/lib/flow/cancels'
import { liveNumbers } from '@/lib/flow/numbers'
import { pickupWarning, COURIER_NAME, courierChoices, leftInParcel, parcelView, resendCourier, whyNot, type ParcelAction, type ParcelFacts, type ParcelView } from '@/lib/flow/parcel-actions'
import { queuePage } from '@/lib/flow/pages'
import type { PageKind } from '@/lib/flow/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { listOpenOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { personKey } from '@/lib/slips/club'
import { goesIn } from '@/lib/slips/paper'
import { heldNow, num, paid } from '@/lib/slips/plan'
import { openOrder } from '@/lib/flow/summary'
import { loadRowByNumber, loadRowsByNumbers, rowsOf } from '@/lib/slips/store'
import { SLIP_CARRIERS, type SlipCarrier } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'

/**
 * The owner's parcel actions (D199): Change courier (R5.4), Add box (R5.5), Send again (R5.6). Owner only. Each asks the
 * pure checks again from fresh reads, then queues one page (`queuePage`, its `page.queued` event carrying the owner); the
 * page books and prints on Print slips as every page does (design 2.1 rule 1). Change courier cancels the parcel's live
 * numbers first (`requestCancel`, a `cancel.requested` event each), as the watcher does; a second Send again cancels the
 * re-send's number not used yet.
 */
export type ParcelCard = ParcelView & { alsoGoes: string[]; pickup?: string; pending?: boolean; unconfirmed?: boolean }
type Answer = { ok: boolean; message: string; view?: ParcelCard }
const WAITING = ['queued', 'working', 'red', 'question']
const fail = (cause: unknown): Answer => ({ ok: false, message: slipShopifyError(cause) })

async function owner(): Promise<string> {
  const operator = await requireOperatorForAction()
  if (operator.role !== 'admin') throw new Error('Only the owner can change a parcel.')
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
  const client = new ShopifyClient()
  const [[row], [order], waiting, open] = await Promise.all([rowsOf([slip.order_id]), readFlowOrders(client, [slip.order_id]), waitingKinds(slip.order_id), listOpenOrders(client)])
  if (!row || !order) throw new Error(`Qimati${orderNumber} could not be read. Try again.`)
  const same = open.orders.filter(o => o.id !== order.id && personKey(o) === personKey(order))
  const rows = await rowsOf(same.map(o => o.id))
  const person = same.flatMap(o => { const its = rows.find(r => r.order_id === o.id); return its ? [{ order: o, row: its }] : [] })
  const live = couriers(serverEnv)
  return { order, row, waiting, person, books: id => canBook(id, serverEnv) && !!live[id] }
}
// Read the saved roster, including orders that no longer share the carrier's address.
// SQL checks the required placement pages again while it holds the whole box.
async function replacementRiders(f: ParcelFacts) {
  const members = f.row.strip.ownerMembers?.filter(n => n !== f.row.order_number) ?? []
  if (!members.length) return []
  const slips = await loadRowsByNumbers(members), ids = slips.map(s => s.order_id)
  const [rows, orders] = await Promise.all([rowsOf(ids), readFlowOrders(new ShopifyClient(), ids)])
  const all = [f.row, ...rows]
  const ctx = { open: new Map(orders.map(o => [o.id, o])), rows: new Map(all.map(r => [r.order_id, r])), strips: new Map(all.map(r => [r.order_id, r.strip])), marks: new Map() }
  const apart: number[] = []
  for (const n of members) {
    const row = rows.find(r => r.order_number === n), order = orders.find(o => o.id === row?.order_id)
    const refuse = (why: string) => new Error(`Qimati${n} cannot follow this parcel: ${why}. Fix it first.`)
    if (!order || !row) throw refuse('the order could not be read')
    if (!openOrder(order)) continue
    if (!order.shippingAddress?.address1) throw refuse('it has no address')
    if (!paid(order)) throw refuse('it is not fully paid')
    if (heldNow(order) && row.strip.takenOut) throw refuse('it is still on hold')
    if (!goesIn(ctx, order, f.order)) throw refuse(heldNow(order) ? 'it is on hold' : 'its fulfilment cannot be checked')
    if (personKey(order) !== personKey(f.order)) {
      if (heldNow(order)) throw refuse('its address differs and it is on hold')
      apart.push(n)
    }
  }
  return apart
}
async function pickupOf(f: ParcelFacts) {
  const stop = serverEnv.ownerCancel && f.row.strip.ownerCancel
  if (!stop || stop.parcel) return
  const db = supabaseServer()
  const { data: cancel, error: failed } = await db.from('number_cancels').select('state,cancel_confirmed').eq('shop_domain', shop())
    .eq('order_id', f.order.id).eq('reason', 'owner').eq('number', stop.number).single()
  if (failed || !cancel) throw new Error('The DTDC cancel could not be checked. Reload and try again.')
  const { data, error } = await db.rpc('flow_owner_pickup', { p_shop: shop(), p_order_id: f.order.id, p_number: stop.number })
  if (error || typeof data !== 'boolean') throw new Error('The DTDC pickup could not be checked. Reload and try again.')
  const pickup = stop.number
  if (data) return { pickup, stranded: pickupWarning(pickup) }
  if (['due', 'working', 'tracking'].includes(cancel.state)) return {
    pickup, pending: true, stranded: `DTDC has not confirmed the cancel of ${pickup} yet. Booking again may make a second parcel.`,
  }
  if (cancel.state === 'gave_up' || !cancel.cancel_confirmed) return {
    pickup, unconfirmed: true, stranded: `DTDC never confirmed the cancel of ${pickup}. Booking again may make a second parcel.`,
  }
}
async function cardOf(f: ParcelFacts): Promise<ParcelCard> {
  const view = parcelView(f)
  const warning = await pickupOf(f)
  if (warning) return { ...view, ...warning, alsoGoes: [] }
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

/** What the owner's card shows of one order. */
export async function lookUpParcelAction(orderNumber: number): Promise<Answer> {
  try {
    await owner()
    const view = await cardOf(await factsOf(orderNumberOf(orderNumber)))
    return { ok: true, message: '', view }
  } catch (cause) { return fail(cause) }
}

/** R5.4: every live number of the parcel is cancelled now, then the courier page is queued; it books and prints with the
 * next print. A queue that fails after the cancel says so, and a second press queues it (no live number is left to cancel). */
export async function changeCourierAction(orderNumber: number, courier: SlipCarrier, acknowledged?: string): Promise<Answer> {
  try {
    const by = await owner(), n = orderNumberOf(orderNumber)
    if (!SLIP_CARRIERS.includes(courier)) throw new Error('Pick a courier.')
    const f = await factsOf(n)
    const no = refused('courier', f, courier)
    if (no) return no
    if (!courierChoices(f.row.strip).includes(courier)) return { ok: false, message: `Qimati${n} already goes with ${COURIER_NAME[courier]}.` }
    const cancelled: string[] = []
    try {
      for (const live of liveNumbers(f.row.strip)) {
        if (await requestCancel({ orderId: f.order.id, orderNumber: n, courier: live.courier, number: live.number, reason: 'courier', by, deliberate: true }) === 'kept') return { ok: false, message: `Qimati${n}'s parcel is already with ${live.courier} (${live.number}). Loupe changed nothing. Ask the owner.` } // D215
        cancelled.push(live.number)
      }
      const stop = serverEnv.ownerCancel && f.row.strip.ownerCancel
      if (stop) {
        const warning = await pickupOf(f)
        if (warning && acknowledged !== warning.pickup) return { ok: false, message: warning.stranded }
        const apart = await replacementRiders(f)
        const { data, error } = await supabaseServer().rpc('flow_owner_change', { p_apart: apart, p_shop: shop(), p_order_id: f.order.id,
          p_order_number: n, p_number: stop.number, p_courier: courier, p_by: by, p_acknowledged: acknowledged ?? null })
        if (error?.code === 'P0001' && (/^Qimati\d+ cannot follow this parcel: /.test(error.message) || error.message === 'Print the waiting pages first')) throw new Error(error.message)
        if (error || !data) throw new Error('The courier could not be changed. Reload and try again.')
        revalidatePath('/dispatch/print')
      } else if (await page(f, 'courier', by, { courier }) === 'already') return { ok: true, message: `A new slip for Qimati${n} is already waiting to print.` }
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
    const by = await owner(), n = orderNumberOf(orderNumber), f = await factsOf(n)
    const no = refused('box', f)
    if (no) return no
    const queued = await page(f, 'box', by)
    return { ok: true, message: queued === 'already' ? `A second box for Qimati${n} is already waiting to print.` : `Qimati${n}'s second box is booked and printed with the next print.` }
  } catch (cause) { return fail(cause) }
}

/** R5.6: a new number for a parcel that came back, booked with the courier it went with at the next print. `alsoGoes`: the
 * other orders of the parcel as the confirm named them; nothing is queued if they changed. A re-send's number never
 * scanned is cancelled first. The scan of the new number puts it on each order's fulfilment. */
export async function sendAgainAction(orderNumber: number, alsoGoes: readonly string[]): Promise<Answer> {
  try {
    const by = await owner(), n = orderNumberOf(orderNumber)
    if (!Array.isArray(alsoGoes) || alsoGoes.length > 50 || alsoGoes.some(name => typeof name !== 'string')) throw new Error('Look the order up again.')
    const f = await factsOf(n)
    const no = refused('resend', f)
    if (no) return no
    const card = await cardOf(f)
    if ([...card.alsoGoes].sort().join() !== [...alsoGoes].sort().join()) return { ok: false, message: `The parcel changed since you looked: it carried ${card.alsoGoes.join(', ') || `only Qimati${n}`}. Look it up again.` }
    if (card.unused) {
      const courier = f.row.strip.tracking?.resent?.find(sent => sent.number === card.unused)?.courier ?? resendCourier(f.row.strip)
      await requestCancel({ orderId: f.order.id, orderNumber: n, courier, number: card.unused, reason: 'rebook', by, deliberate: true })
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
