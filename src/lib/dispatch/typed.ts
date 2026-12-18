import 'server-only'
import { serverEnv } from '@/lib/env'
import { assignedNumber } from '@/lib/flow/numbers'
import { replacementOrders } from '@/lib/flow/owner-cancel'
import { handCourier, numberCancelled } from '@/lib/flow/summary'
import { ShopifyClient } from '@/lib/shopify/client'
import { readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import { personKey } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { cancelledSlips, liveSlips, loadRowsByNumbers, rowsOf } from '@/lib/slips/store'
import type { SlipPrintRow } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { normalizeTracking, parseCarrier } from './carrier'
import { HAND_RULES, wrongNumber } from './hand-number'
import { extraSlips } from './scan-slips'
import type { PushExpectation, PushResult } from './push'
import type { ScanParcelRow } from './scan'
import { discardParcel, groupOrder, parcelRowsOf, stageTracking, supabasePushStore } from './store'
import type { ParcelRow } from './types'

/**
 * A number typed on the hand list and fulfilled in one press (D196, R6.4): the parcel left without a number Loupe booked,
 * so its order, and the orders that travelled with it, are fulfilled with the number from the courier's receipt.
 * It is the old list's way (D135) in one call: the number is staged, the parcel's other orders are grouped with it, and
 * `pushParcel` sends. Whether each order may go (In progress, R7.12; not held, paid, not edited, not taken out) is checked
 * there on fresh reads, as before; nothing here is a second rule for that.
 * Checked here is the number: the parcel is one the scan does not take, the number can be its courier's, and no other
 * parcel has it. When nothing was sent, the number this press staged is taken back, so a refused one never stays behind
 * to stop a scan or By hand.
 */
export interface TypedDeps {
  replacement?(slip: SlipPrintRow): Promise<boolean>
  slipsOf(orderIds: readonly string[]): Promise<SlipPrintRow[]>
  slipsByNumbers(orderNumbers: readonly number[]): Promise<SlipPrintRow[]>
  /** Slips that hold this number live, and slips it was cancelled on: a number Loupe booked is never typed. */
  liveSlips(number: string): Promise<SlipPrintRow[]>
  cancelledSlips(number: string): Promise<SlipPrintRow[]>
  /** Every order in a Dispatch parcel with this number, sent or not. */
  ordersWith(number: string): Promise<{ order_id: string; order_name: string }[]>
  /** Which of `others` are the same customer as `orderId` (name, address, phone: R0), read fresh. */
  samePerson(orderId: string, others: readonly string[]): Promise<string[]>
  parcelRowsOf(orderIds: readonly string[]): Promise<ScanParcelRow[]>
  loadParcel(parcelId: string): Promise<ParcelRow | null>
  stage(input: Parameters<typeof stageTracking>[0]): Promise<void>
  group(input: Parameters<typeof groupOrder>[0]): Promise<void>
  discard(input: Parameters<typeof discardParcel>[0]): Promise<void>
  push(parcelId: string, by: string, expected: PushExpectation): Promise<PushResult[]>
}
export interface TypedLine { orderName: string; sent: boolean; say: string }
export interface TypedOutcome { ok: boolean; say: string; lines: TypedLine[]; fulfilled: number }

const CHANGED = 'This parcel changed since the list was read. Reload Dispatch and check it again.'
const FULL_LIST = 'All In progress orders'
const names = (rows: readonly { order_name: string }[]) => [...new Set(rows.map(row => row.order_name))].join(' and ')
/** Every order number a slip puts in its box: its own, the parcel it states (HM), and the ones it lists. */
const box = (slip: SlipPrintRow) => [slip.order_number, ...(slip.strip.parcelOf ? [slip.strip.parcelOf] : []), ...(slip.strip.with ?? []).map(item => item.number)]
/** A stated order (HM `parcelOf`) is of the parcel it states and of no other (`paperTravellers`); else the shapes overlap. */
const sameBox = (a: SlipPrintRow, b: SlipPrintRow) => { if (b.strip.parcelOf != null) return b.strip.parcelOf === (a.strip.parcelOf ?? a.order_number); const other = box(b); return box(a).some(n => other.includes(n)) }
/** The push speaks of the old list's Push button; on this list the button is Fulfil. */
const forHand = (say: string) => say.replace(/push again/gi, found => (found[0] === 'P' ? 'Press' : 'press') + ' Fulfil again').replace('Another push is handling this order.', 'Someone is sending this order right now. Wait a moment.')

/** `travelsWith`: the orders the row showed as going with it (`HandRow.travelsWith`, [] for none). `carrier`: staff's
 * choice, read only where the row offers one (International or an owner-cancelled booking). */
export async function fulfilTyped(input: { orderId: string; number: string; travelsWith: readonly string[]; carrier?: string }, by: string, deps: TypedDeps): Promise<TypedOutcome> {
  const refused = (say: string): TypedOutcome => ({ ok: false, say: `${say} Nothing was sent.`, lines: [], fulfilled: 0 })
  const number = normalizeTracking(input.number)
  const [slip] = await deps.slipsOf([input.orderId])
  if (!slip) return refused(`This order has no slip from Loupe, so it is not on the hand list. Use ${FULL_LIST}.`)
  const name = slip.order_name
  const courier = deps.replacement && numberCancelled(slip.strip) && await deps.replacement(slip) ? 'Replacement' : handCourier(slip.strip)
  if (courier === 'Replacement' && slip.strip.tracking?.cancelled?.includes(number)) return refused(`${number} was cancelled (${name}). Check the number on this receipt.`)
  if (!courier) {
    const live = assignedNumber(slip.strip)
    return refused(numberCancelled(slip.strip) ? `${name}'s number was cancelled and its new slip has not printed. Do not send this parcel with this slip.`
      : live ? `${name} has its own number ${live.number}. Scan its parcel instead.` : `${name}'s slip names no courier. Ask the owner.`)
  }
  const rule = HAND_RULES[courier], carrier = rule.pick ? parseCarrier(input.carrier ?? rule.carrier) : rule.carrier
  if (courier === 'Replacement' && carrier === 'DTDC') return refused('Choose a courier other than DTDC.')
  const wrong = wrongNumber(courier, number)
  if (wrong) return refused(wrong)

  // The parcel as the screen showed it: each order still of this box, and still one the scan does not take.
  const wanted = [...new Set(input.travelsWith)]
  const [others, holders, dead, users] = await Promise.all([deps.slipsByNumbers(wanted.map(num)), deps.liveSlips(number), deps.cancelledSlips(number), deps.ordersWith(number)])
  if (others.length !== wanted.length || others.some(other => !wanted.includes(other.order_name) || !sameBox(slip, other) || !handCourier(other.strip))) return refused(CHANGED)
  const mine = new Set([slip.order_id, ...others.map(other => other.order_id)])
  const booked = holders.filter(row => !mine.has(row.order_id))
  if (booked.length) return refused(`${number} is ${names(booked)}'s own number. Check the number on this receipt.`)
  if (dead.length) return refused(`${number} was cancelled (${names(dead)}). Check the number on this receipt.`)
  // The same number on another order is right only when the two were one parcel (a hold lifted after the parcel left).
  const elsewhere = users.filter(user => !mine.has(user.order_id))
  const kin = new Set((elsewhere.length ? await deps.slipsOf(elsewhere.map(user => user.order_id)) : []).filter(other => sameBox(slip, other)).map(other => other.order_id))
  // The owner, 8 Dec: one customer's parcels by hand leave under one sticker when the desk clubs them (two D parcels of one
  // customer end with one D number), so the same number on another order of the same customer is right too.
  const apart = elsewhere.filter(user => !kin.has(user.order_id)), same = new Set(apart.length ? await deps.samePerson(slip.order_id, apart.map(user => user.order_id)) : [])
  const foreign = apart.filter(user => !same.has(user.order_id))
  if (foreign.length) return refused(`${number} is already on ${names(foreign)}. Check the number on this receipt.`)

  const rows = await deps.parcelRowsOf([slip.order_id]), open = rows.find(row => row.status !== 'fulfilled')
  if (!open && rows.some(row => row.tracking_number === number)) return { ok: true, say: `${name} was already fulfilled with ${carrier} ${number}. Nothing changed.`, lines: [], fulfilled: 0 }
  const parcel = open ? await deps.loadParcel(open.parcel_id) : null
  const pending = parcel?.orders.filter(item => item.status !== 'fulfilled') ?? []
  const strays = pending.filter(item => !mine.has(item.order_id))
  if (strays.length) return refused(`${name} is in one parcel with ${names(strays)} under ${FULL_LIST}. Send or clear that parcel there first.`)
  // Part of this parcel went out with this very number: the rest goes with it, as it is. A number a customer was told
  // never changes, so with another one what is left is cleared and staged anew.
  const rest = !!parcel?.pushed_at && parcel.tracking_number === number && parcel.carrier === carrier
  const staged = open?.tracking_number !== number
  try {
    if (!rest) {
      if (parcel?.pushed_at) await deps.discard({ parcelId: parcel.id, by })
      await deps.stage({ orderId: slip.order_id, orderName: name, tracking: number, carrier, by })
      for (const other of others) await deps.group({ primaryOrderId: slip.order_id, primaryOrderName: name, orderId: other.order_id, orderName: other.order_name, by })
    }
    const parcelId = (await deps.parcelRowsOf([slip.order_id])).find(row => row.status !== 'fulfilled' && row.tracking_number === number)?.parcel_id
    if (!parcelId) throw new Error(CHANGED)
    const results = await deps.push(parcelId, by, { carrier, tracking: number, orderIds: rest ? pending.map(item => item.order_id) : [...mine] })
    const sent = results.filter(result => result.status === 'fulfilled').length
    if (!sent && staged) await takeBack(slip.order_id, number, by, deps)
    const lines = results.map(result => ({ orderName: result.orderName, sent: result.status === 'fulfilled', say: forHand(result.message) }))
    const say = !sent ? (lines.find(line => line.orderName === name) ?? lines[0])?.say ?? CHANGED
      : sent < results.length ? `${sent} of ${results.length} orders are fulfilled with ${number}. Read each order.`
      : `${sent === 1 ? `${name} is` : `${sent} orders are`} fulfilled with ${carrier} ${number}. Shopify tells the customer.`
    return { ok: sent > 0 && sent === results.length, say, lines: lines.length > 1 ? lines : [], fulfilled: sent }
  } catch (cause) {
    // Whatever throws here throws before the first fulfilment is sent: `pushParcel` checks first, and sending never throws.
    if (staged) await takeBack(slip.order_id, number, by, deps)
    return refused(forHand(cause instanceof Error ? cause.message : 'Loupe could not send it. Try again.'))
  }
}

/** Nothing was sent: the number this press staged goes again, unless a fulfilment was started for it (its answer may be
 * lost, so the row stays and the next press asks Shopify first). Never throws: the refusal is known already. */
async function takeBack(orderId: string, number: string, by: string, deps: TypedDeps): Promise<void> {
  try {
    const left = (await deps.parcelRowsOf([orderId])).find(row => row.status !== 'fulfilled' && row.tracking_number === number)
    const parcel = left ? await deps.loadParcel(left.parcel_id) : null
    if (parcel && !parcel.pushed_at && parcel.orders.every(item => !item.push_started_at)) await deps.discard({ parcelId: parcel.id, by })
  } catch (cause) { console.error('typed number: the staged number was not taken back', cause instanceof Error ? cause.message : String(cause)) }
}

// --- Supabase -------------------------------------------------------------------------------------------------------

async function ordersWith(number: string): Promise<{ order_id: string; order_name: string }[]> {
  const db = supabaseServer(), shop = new ShopifyClient().config.storeDomain, failed = 'Dispatch could not be read. Reload and try again.'
  const parcels = await db.from('dispatch_parcels').select('id').eq('shop_domain', shop).eq('tracking_number', number).limit(50)
  if (parcels.error) throw new Error(failed)
  const ids = (parcels.data ?? []).map(row => row.id as string)
  if (!ids.length) return []
  const rows = await db.from('dispatch_parcel_orders').select('order_id,order_name').in('parcel_id', ids)
  if (rows.error) throw new Error(failed)
  return (rows.data ?? []) as { order_id: string; order_name: string }[]
}
/** `push` is `pushParcel` with its Shopify wiring, from the action. */
export const typedDeps = (push: TypedDeps['push']): TypedDeps => ({
  ...(serverEnv.ownerCancel ? { replacement: async (slip: SlipPrintRow) => (await replacementOrders([slip])).has(slip.order_id) } : {}),
  // A further box's number and a re-send's are numbers Loupe booked too (D199): never typed for another parcel.
  slipsOf: rowsOf, slipsByNumbers: loadRowsByNumbers, liveSlips: async number => (await Promise.all([liveSlips(number), extraSlips(number)])).flat(), cancelledSlips, ordersWith, parcelRowsOf,
  samePerson: async (orderId, others) => { const client = new ShopifyClient(), [me, ...rest] = await Promise.all([orderId, ...others].map(id => readDispatchOrder(client, id))); return rest.filter(o => personKey(o) === personKey(me)).map(o => o.id) },
  loadParcel: id => supabasePushStore().loadParcel(id), stage: stageTracking, group: groupOrder, discard: discardParcel, push,
})
