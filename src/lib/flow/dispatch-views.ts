import 'server-only'
import { cache } from 'react'
import { listParcels, parcelRowsOf } from '@/lib/dispatch/store'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { listOpenOrders } from '@/lib/shopify/slip-orders'
import { num } from '@/lib/slips/plan'
import { CUTOFF_IST } from '@/lib/slips/auto'
import { supabaseServer } from '@/lib/supabase/server'
import { openAlerts } from './alerts'
import { istDay } from './day'
import { holdListLate, listDue, type HoldList } from './hold-list'
import { holdListFor } from './hold-list-store'
import { nextWorkingDay } from './morning'
import { ownerMembers } from './owner-members'
import type { NumberCancel } from './cancels'
import { openPages, PAGE_FIELDS, type SlipPage } from './pages'
import { BY_HAND, cancelledUnsent, daySummaryOf, goneSlips, handRows, redRows, stopLine, type DayOrder, type DayPage, type DaySlip, type DaySummary, forRole, type HandRow, pickedOf, type PickedUp, type RedRow } from './summary'
import { ALERT_CHANNELS, type AlertKind } from './types'

/**
 * What the Dispatch screens ask (D196, design §2.10): the day summary, the hand list and the red lists, from slip rows,
 * pages, cancels and alerts plus fresh Shopify reads. Server only; the logic is `summary.ts`.
 */
const READ_FAILED = 'Dispatch could not be read. Reload and try again.'
const SLIP_FIELDS = 'order_id,order_number,order_name,mark,strip,progress,progress_error,printed_at'
const PAGE_BITS = 'order_id,kind,state,claimed_at'
/** At most 3 calls of 50 for one window (design §2.10). */
const DAY_PAGES = 3
/** What `DayOrder` needs and nothing more: no lines, no customer (the summary counts orders), so 50 orders stay a cheap query. */
const DAY_ORDER = `id name createdAt cancelledAt note tags displayFinancialStatus displayFulfillmentStatus shippingAddress { address1 }
  fulfillmentOrders(first: 10) { nodes { status } } fulfillments(first: 10) { status trackingInfo { company number } }`
interface RawDayOrder {
  id: string; name: string; createdAt: string; cancelledAt: string | null; note: string | null; tags: string[] | null; displayFinancialStatus: string; displayFulfillmentStatus: string
  shippingAddress: { address1: string | null } | null; fulfillmentOrders: { nodes: { status: string }[] }
  fulfillments: { status: string; trackingInfo: { company: string | null; number: string | null }[] }[]
}
const shop = () => new ShopifyClient().config.storeDomain
const db = () => supabaseServer()

async function byOrderIds<T>(table: 'slip_prints' | 'slip_pages', fields: string, ids: readonly string[]): Promise<T[]> {
  const out: T[] = []
  for (let start = 0; start < ids.length; start += 200) {
    const { data, error } = await db().from(table).select(fields).eq('shop_domain', shop()).in('order_id', ids.slice(start, start + 200))
    if (error) throw new Error(READ_FAILED)
    out.push(...((data ?? []) as unknown as T[]))
  }
  return out
}

/** The window of a print day as two instants: from 16:31 IST the day before to 16:31 IST on the day. Only the reads use
 * it; `windowDay` (day.ts) decides each order, and tests/flow-summary checks the two agree at both edges. */
export function windowBounds(day: string): { opens: string; closes: string } {
  const closes = Date.parse(`${day}T00:00:00+05:30`) + (CUTOFF_IST + 1) * 60_000
  return { opens: new Date(closes - 86_400_000).toISOString(), closes: new Date(closes).toISOString() }
}

/** R8.3: every order placed in the window, any state (a cancelled or fulfilled order is counted too). */
async function dayOrders(client: ShopifyClient, day: string): Promise<{ orders: DayOrder[]; complete: boolean }> {
  const { opens, closes } = windowBounds(day), stamp = (iso: string) => iso.replace(/\.\d+Z$/, 'Z')
  const query = `created_at:>='${stamp(opens)}' created_at:<'${stamp(closes)}'`
  const orders: DayOrder[] = []
  let after: string | null = null
  for (let page = 0; page < DAY_PAGES; page++) {
    const data: { orders: { nodes: RawDayOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await client.graphql(`
      query LoupeDayOrders($query: String!, $after: String) {
        orders(first: 50, after: $after, query: $query, sortKey: CREATED_AT) { pageInfo { hasNextPage endCursor } nodes { ${DAY_ORDER} } }
      }`, { query, after })
    for (const raw of data.orders.nodes) {
      orders.push({ id: raw.id, name: raw.name, createdAt: raw.createdAt, cancelledAt: raw.cancelledAt, note: raw.note, tags: raw.tags ?? [], financialStatus: raw.displayFinancialStatus,
        fulfillmentStatus: raw.displayFulfillmentStatus, shippingAddress: raw.shippingAddress, fulfillmentOrders: raw.fulfillmentOrders.nodes.map(item => ({ status: item.status })),
        fulfillments: raw.fulfillments.map(item => ({ status: item.status, tracking: item.trackingInfo.map(info => ({ company: info.company, number: info.number })) })) })
    }
    if (!data.orders.pageInfo.hasNextPage) return { orders, complete: true }
    if (!data.orders.pageInfo.endCursor) throw new Error('Shopify returned an incomplete order page. Reload Dispatch.')
    after = data.orders.pageInfo.endCursor
  }
  return { orders, complete: false }
}

/** R5.6: re-sends whose page printed in the window. */
async function resentIn(day: string): Promise<number> {
  const { opens, closes } = windowBounds(day)
  const { count, error } = await db().from('slip_pages').select('id', { count: 'exact', head: true }).eq('shop_domain', shop())
    .eq('kind', 'resend').eq('state', 'printed').gte('printed_at', opens).lt('printed_at', closes)
  if (error) throw new Error(READ_FAILED)
  return count ?? 0
}
/** The watcher's last tick that went through (package E's `watch:cursor`). */
async function watchStamp(): Promise<string | null> {
  const { data, error } = await db().from('order_flow_state').select('value').eq('shop_domain', shop()).eq('key', 'watch:cursor').maybeSingle()
  if (error) throw new Error(READ_FAILED)
  const at = (data?.value as { at?: unknown } | undefined)?.at
  return typeof at === 'string' ? at : null
}

/** Package J's answers for a window day (lead, 8 Dec): `pickup:delhivery:<day>` = `{ by, at }` when Delhivery's pickup is
 * booked for that day; `morning:<day>` = `{ at, couriers: { DTDC?: { picked, waiting }, Delhivery?: … } }`, the morning
 * check's counts of orders with riders under their parcel's courier. No row: not booked, not checked yet. */
export const pickupKey = (day: string) => `pickup:delhivery:${day}`
export const morningKey = (day: string) => `morning:${day}`
async function jAnswers(day: string): Promise<{ picked: { dtdc: PickedUp | null; delhivery: PickedUp | null }; pickupToday: boolean }> {
  // D216 (review 7): with Loupe booking the pickups, the day's parcels go with the next working day's pickup.
  const pickup = pickupKey(serverEnv.delhiveryPickup ? nextWorkingDay(day) : day)
  const { data, error } = await db().from('order_flow_state').select('key,value').eq('shop_domain', shop()).in('key', [pickup, morningKey(day)])
  if (error) throw new Error(READ_FAILED)
  const rows = Array.isArray(data) ? (data as { key: string; value: unknown }[]) : []
  const morning = rows.find(row => row.key === morningKey(day))?.value
  return { picked: { dtdc: pickedOf(morning, 'DTDC'), delhivery: pickedOf(morning, 'Delhivery') }, pickupToday: rows.some(row => row.key === pickup) }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** R8.1 for one print day (R8.2: any day the date picker passes). */
async function dayFacts(day: string, now: Date) {
  if (typeof day !== 'string' || !DAY.test(day) || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new Error('Pick a day.')
  const { orders, complete } = await dayOrders(new ShopifyClient(), day)
  const ids = orders.map(order => order.id)
  const [slips, pages, parcels, resent, watchAt, j] = await Promise.all([
    byOrderIds<DaySlip>('slip_prints', SLIP_FIELDS, ids), byOrderIds<DayPage>('slip_pages', PAGE_BITS, ids), parcelRowsOf(ids), resentIn(day), watchStamp(), jAnswers(day),
  ])
  const handed = new Set(parcels.filter(row => row.carrier === BY_HAND && row.status === 'fulfilled').map(row => row.order_id))
  return { day, orders, slips, pages, handed, resent, watchAt, complete, now, ...j }
}

async function summarise(facts: Awaited<ReturnType<typeof dayFacts>>, open?: Awaited<ReturnType<typeof openFacts>>) {
  if (!serverEnv.ownerCancel) return daySummaryOf(facts)
  const units = [...facts.slips, ...open?.slips ?? []].filter(s => s.strip.ownerCancel)
  const known = new Set([...facts.orders, ...open?.orders ?? []].map(o => num(o.name)))
  const missing = [...new Set(units.flatMap(s => s.strip.ownerMembers ?? []).filter(n => !known.has(n)))]
  const orders = await ownerMembers(missing, undefined, true).catch(() => new Map())
  for (const o of open?.orders ?? []) orders.set(num(o.name), o)
  return daySummaryOf({ ...facts, otherMembers: orders, openStops: open?.slips })
}

export async function daySummary(day: string, now = new Date()): Promise<DaySummary> {
  return summarise(await dayFacts(day, now))
}

/** Every open order, fresh, with its slip row and pages: one read per request, shared by the hand list and the red lists.
 * ponytail: the same full read Print slips makes every 3 minutes; a narrower read if Dispatch ever feels slow. */
const openFacts = cache(async () => {
  const { orders, truncated } = await listOpenOrders(new ShopifyClient())
  // A list that is not whole would drop orders without a word (the newest open orders are the ones left out).
  if (truncated) throw new Error('More than 1,000 orders are open, so Loupe cannot list them all here. Ask the owner.')
  const ids = orders.map(order => order.id)
  const [slips, pages] = await Promise.all([byOrderIds<DaySlip>('slip_prints', SLIP_FIELDS, ids), byOrderIds<DayPage>('slip_pages', PAGE_BITS, ids)])
  return { orders, slips, pages }
})

/** R6.4: the parcels whose number is typed by hand, oldest first. */
export async function handList(now = new Date()): Promise<HandRow[]> {
  return (await handWork(now)).rows
}
async function handWork(now: Date) {
  const { orders, slips, pages } = await openFacts()
  // GAP3 (lead): the slips of cancelled orders the open slips name, read as orders that may not travel: F hands a cancelled
  // carrier's parcel to the oldest of it that may travel at once, one row (an order whose parcel left is not read, ASK 1).
  // ASK 2: only the orders that can be a carrier (`carrierNumbers`); none, no read. H4c: a cancelled carrier's own cancelled
  // travellers too, level by level (`goneSlips`).
  const gone = await goneSlips(slips, new Set(slips.map(slip => slip.order_number)), async named => {
    const closed: DaySlip[] = []
    for (let start = 0; start < named.length; start += 200) {
      const { data, error } = await db().from('slip_prints').select(SLIP_FIELDS).eq('shop_domain', shop()).in('order_number', named.slice(start, start + 200))
      if (error) throw new Error(READ_FAILED)
      closed.push(...((data ?? []) as unknown as DaySlip[]))
    }
    const unsent = new Set((closed.length ? await readFlowOrders(new ShopifyClient(), closed.map(slip => slip.order_id)) : []).filter(cancelledUnsent).map(o => o.id))
    return closed.filter(slip => unsent.has(slip.order_id))
  })
  return { rows: handRows(orders, [...slips, ...gone], pages, now), ...stopLines(slips) }
}

function stopLines(slips: DaySlip[]) {
  return serverEnv.ownerCancel ? { stopped: [...new Set(slips.flatMap(slip => stopLine(slip) ?? []))] } : {}
}

const CANCEL_FIELDS = 'id,order_id,order_number,courier,number,reason,state,tries,track_tries,next_try_at,last_error,lease_token,created_at,done_at'
/** Every alert but the good news is red until someone marks it. */
const RED_ALERTS = (Object.keys(ALERT_CHANNELS) as AlertKind[]).filter(kind => kind !== 'hold_list_none' && (kind !== 'owner_cancel_late' || serverEnv.ownerCancel))
/** Every red source in one list. */
export async function redLists(): Promise<RedRow[]> {
  return (await redWork()).red
}
async function redWork(day?: Promise<unknown>) {
  const table = db().from('number_cancels'), reading = openFacts()
  const [open, red, address, cancels, alerts] = await Promise.all([
    reading, openPages(),
    // A page being printed this moment is out in seconds; a stuck one comes from openPages.
    db().from('slip_pages').select(PAGE_FIELDS).eq('shop_domain', shop()).eq('kind', 'address').eq('state', 'queued').limit(300),
    (serverEnv.ownerCancel ? table.select(`${CANCEL_FIELDS},owner_pickup`) : table.select(CANCEL_FIELDS))
      .eq('shop_domain', shop()).in('state', ['due', 'working']).not('last_error', 'is', null).limit(300),
    // Alert retirement commits with the stop. Read after both possible sources of Day stops.
    serverEnv.ownerCancel ? Promise.all([reading, day]).then(() => openAlerts(RED_ALERTS)) : openAlerts(RED_ALERTS),
  ])
  if (address.error || cancels.error) throw new Error(READ_FAILED)
  const pages = [...red, ...((address.data ?? []) as unknown as SlipPage[]).filter(page => !red.some(other => other.id === page.id))]
  return { red: redRows({ pages, cancels: (cancels.data ?? []) as NumberCancel[], alerts, open: open.orders, slips: open.slips }), open }
}

// --- what GET /api/dispatch/view answers, one tab at a time ------------------------------------------------------------

/** The hand list, and every number on a Dispatch parcel of the last week with its orders, so the field can name a number
 * already used while staff type (the press checks again, on every parcel). */
export async function handView(): Promise<{ rows: HandRow[]; stopped?: string[]; used: Record<string, string[]> }> {
  const [work, { open, recent }] = await Promise.all([handWork(new Date()), listParcels(7)])
  const used: Record<string, string[]> = {}
  for (const parcel of [...open, ...recent]) if (parcel.tracking_number) used[parcel.tracking_number] = [...new Set([...(used[parcel.tracking_number] ?? []), ...parcel.orders.map(item => item.order_name)])]
  return { ...work, used }
}
/** Today's hold list (G, D197) and where the day is: `due` from 4:31 pm, `late` from 5:00 pm. */
export async function holdView(now = new Date()): Promise<{ day: string; list: HoldList | null; guarded?: boolean; due: boolean; late: boolean }> {
  const day = istDay(now)
  return { day, list: await holdListFor(day), ...(serverEnv.ownerCancel ? { guarded: true } : {}), due: listDue(now), late: holdListLate(day, now) }
}
/** The Day tab: the summary of a window day and, for today, every red item. `owner` (role admin) gets the Resolved / Not
 * resolved buttons; staff read the same list with no button (lead, 8 Dec). */
export async function dayView(day: string, owner: boolean, now = new Date()): Promise<{ summary: DaySummary; red: RedRow[] | null }> {
  const window = dayFacts(day, now)
  const [facts, work] = await Promise.all([window, day === istDay(now) ? redWork(window) : Promise.resolve(null)])
  const summary = await summarise(facts, work?.open)
  return { summary, red: work && forRole(work.red, owner) }
}
