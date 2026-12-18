'use server'

import { revalidatePath } from 'next/cache'
import { actorFor, requireOperatorForAction } from '@/lib/auth/authorize'
import { canBook, couriers } from '@/lib/couriers'
import { serverEnv } from '@/lib/env'
import { requestCancel } from '@/lib/flow/cancels'
import { boxChange, boxFacts, changedBox, type BoxFacts } from '@/lib/flow/owner-box'
import { liveNumbers } from '@/lib/flow/numbers'
import { pickupWarning, COURIER_NAME, courierChoices, leftInParcel, parcelView, resendCourier, whyNot, type ParcelAction, type ParcelFacts, type ParcelView } from '@/lib/flow/parcel-actions'
import { queuePage } from '@/lib/flow/pages'
import type { PageKind } from '@/lib/flow/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { listOpenOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { personKey } from '@/lib/slips/club'
import { dParcel } from '@/lib/slips/dtdc'
import { heldNow, mayTravel, num } from '@/lib/slips/plan'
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
  if ((!row || !order) && serverEnv.ownerCancel && slip.strip.ownerCancel) throw new Error(changedBox(`Qimati${orderNumber}: the order could not be read`))
  if (!row || !order) throw new Error(`Qimati${orderNumber} could not be read. Try again.`)
  const same = open.orders.filter(o => o.id !== order.id && personKey(o) === personKey(order))
  const rows = await rowsOf(same.map(o => o.id))
  const person = same.flatMap(o => { const its = rows.find(r => r.order_id === o.id); return its ? [{ order: o, row: its }] : [] })
  const live = couriers(serverEnv)
  return { order, row, waiting, person, books: id => canBook(id, serverEnv) && !!live[id] }
}
// Use the saved roster even when an edit removed a rider from the open customer group.
async function unchangedBox(f: ParcelFacts, courier?: SlipCarrier) {
  const carrier = f.row.order_number, members = f.row.strip.ownerMembers, stop = f.row.strip.ownerCancel!
  const refuse = (n: number, why: string) => new Error(changedBox(`Qimati${n}: ${why}`))
  if (!members || members[0] !== carrier) throw refuse(carrier, 'the original orders could not be verified')
  const slips = await loadRowsByNumbers(members.slice(1)), ids = slips.map(s => s.order_id)
  const [rows, orders, pages] = await Promise.all([rowsOf(ids), readFlowOrders(new ShopifyClient(), ids),
    supabaseServer().from('slip_pages').select('order_number').eq('shop_domain', shop()).in('order_number', members)
      .or(`state.in.(queued,working,red,question),detail->>frozen.eq.${stop.number}`).limit(1)])
  rows.unshift(f.row)
  orders.unshift(f.order)
  const facts: Record<string, BoxFacts> = {}
  const carrierFacts = boxFacts(f.order)
  for (const n of members) {
    const row = rows.find(r => r.order_number === n), order = orders.find(o => o.id === row?.order_id)
    if (!order || !row) throw refuse(n, 'the order could not be read')
    if (row.strip.ownerCancel?.number !== stop.number || row.strip.ownerMembers?.join() !== members.join() ||
        liveNumbers(row.strip).length || (row.strip.ridesOn && row.strip.ridesOn.order !== carrier)) throw refuse(n, 'the parcel changed')
    const now = n === carrier ? carrierFacts : boxFacts(order)
    facts[order.id] = now
    const why = boxChange(row, order, now, carrierFacts.address)
    if (why) throw refuse(n, why)
    // Only an older order listed as held takes the scanner's release path.
    const listed = f.row.strip.with?.find(item => item.number === n)
    if (now.held && (n >= carrier || !listed || !(listed.status === 'HOLD' || f.row.strip.heldWith?.includes(n)))) throw refuse(n, 'on hold now')
    if (!mayTravel(order)) throw refuse(n, 'fulfilment cannot be checked')
  }
  if (pages.error) throw new Error('The waiting pages could not be read. Try again.')
  if (pages.data?.length) throw refuse(pages.data[0].order_number, 'a page is waiting')
  const others = f.person.filter(p => !facts[p.order.id] && !heldNow(p.order)).map(p => p.order)
  if (courier && ((courier !== 'DTDC' && courier !== 'Delhivery') || !f.books(courier) || (courier === 'DTDC' && dParcel(f.order, [...orders, ...others]))))
    throw refuse(carrier, `Loupe cannot book a number for this box with ${COURIER_NAME[courier]}`)
  return facts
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
  if (serverEnv.ownerCancel && f.row.strip.ownerCancel && !f.row.strip.ownerCancel.parcel) {
    await unchangedBox(f)
    view.choices = view.choices.filter(c => c.id === 'DTDC' || c.id === 'Delhivery')
  }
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
    const stop = serverEnv.ownerCancel && f.row.strip.ownerCancel
    const facts = stop && !stop.parcel ? await unchangedBox(f, courier) : null
    const no = refused('courier', f, courier)
    if (no) return no
    if (!courierChoices(f.row.strip).includes(courier)) return { ok: false, message: `Qimati${n} already goes with ${COURIER_NAME[courier]}.` }
    const cancelled: string[] = []
    try {
      for (const live of liveNumbers(f.row.strip)) {
        if (await requestCancel({ orderId: f.order.id, orderNumber: n, courier: live.courier, number: live.number, reason: 'courier', by, deliberate: true }) === 'kept') return { ok: false, message: `Qimati${n}'s parcel is already with ${live.courier} (${live.number}). Loupe changed nothing. Ask the owner.` } // D215
        cancelled.push(live.number)
      }
      if (stop) {
        const warning = await pickupOf(f)
        if (warning && acknowledged !== warning.pickup) return { ok: false, message: warning.stranded }
        const { data, error } = await supabaseServer().rpc('flow_owner_change', { p_facts: facts, p_shop: shop(), p_order_id: f.order.id,
          p_order_number: n, p_number: stop.number, p_courier: courier, p_by: by, p_acknowledged: acknowledged ?? null })
        if (error?.code === 'P0001' && /^Qimati\d+: /.test(error.message)) throw new Error(changedBox(error.message))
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
