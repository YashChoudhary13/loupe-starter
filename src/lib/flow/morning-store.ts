import 'server-only'
import { WAYBILL, type DelhiveryCourier } from '@/lib/couriers/delhivery'
import { CourierError, type Courier, type Couriers, type Tracked } from '@/lib/couriers/types'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { openAlerts, raiseAlert, resolveAlert } from './alerts'
import { guardStops } from './owner-stop'
import { istDay } from './day'
import { nightKey } from './night'
import { bookedOn, MORNING_ACTOR, numbersOf, pickupKey, stillHere, type BookedOn, type MorningDeps, type MorningSlip, type PickupDeps, type PickupMark, type PickupMarkDeps, type PickupRequestDeps, type PickupToday } from './morning'

/** The courier checks' reads and writes (D200): slip rows and pages, `order_flow_state`, `flow_alerts` through H, events.
 * ponytail: rows are paged by 1000 and filtered for a number here; slip_prints grows ~100 rows a day. */
const ROW = 'order_id,order_number,strip,printed_at,window_day,settled_at'
const READ_FAILED = 'The courier check could not read its rows.'
const chunks = <T>(items: readonly T[], size = 100): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
const db = () => supabaseServer()
const shop = () => new ShopifyClient().config.storeDomain
async function read<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as T[]
}
async function state(key: string): Promise<unknown> {
  const { data, error } = await db().from('order_flow_state').select('value').eq('shop_domain', shop()).eq('key', key).maybeSingle()
  if (error) throw new Error('The courier check could not read its state.')
  return (data?.value ?? null) as unknown
}
async function record(event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  const { error } = await db().from('events').insert({ entity_type: 'order_flow', entity_id: null, event, detail, actor: by })
  if (error) console.error('courier check event not written', event, error.message)
}

export function supabaseMorningDeps(client: ShopifyClient, couriers: Couriers): MorningDeps {
  const domain = client.config.storeDomain
  return {
    slips: async since => {
      const rows: MorningSlip[] = []
      for (let from = 0; ; from += 1000) {
        const page = await read<MorningSlip>(db().from('slip_prints').select(ROW).eq('shop_domain', domain).neq('mark', 'BASELINE').or(`settled_at.is.null,settled_at.gte.${since}`).order('printed_at').range(from, from + 999))
        rows.push(...page.filter(row => numbersOf(row.strip).length || (guardStops() && row.strip.ownerCancel)))
        if (page.length < 1000) return rows
      }
    },
    orders: ids => readFlowOrders(client, ids),
    printed: async numbers => {
      const pages = (await Promise.all(chunks(numbers).map(part => read<{ booked_number: string; printed_at: string }>(db().from('slip_pages').select('booked_number,printed_at').eq('shop_domain', domain).in('booked_number', part).not('printed_at', 'is', null))))).flat()
      return new Map(pages.map(page => [page.booked_number, page.printed_at]))
    },
    couriers,
    state,
    save: async (key, value) => {
      const { error } = await db().from('order_flow_state').upsert({ shop_domain: domain, key, value, updated_at: new Date().toISOString() }, { onConflict: 'shop_domain,key' })
      if (error) throw new Error('The courier check could not save its state.')
    },
    told: async since => {
      const alerts = await read<{ kind: 'left_without_scan' | 'fulfilled_still_here'; key: string; orders: number[] }>(db().from('flow_alerts').select('kind,key,orders').eq('shop_domain', domain).in('kind', ['left_without_scan', 'fulfilled_still_here']).gte('created_at', since).limit(5000))
      // D230: last night's report named the parcels its courier had not scanned; 09:00 does not name them again.
      const night = await state(nightKey(istDay(new Date(Date.now() - 86_400_000)))) as { courier?: unknown } | null
      return Array.isArray(night?.courier) ? [...alerts, { kind: 'fulfilled_still_here' as const, key: 'fulfilled_still_here:auto:night', orders: night.courier.map(Number) }] : alerts
    },
    alert: raiseAlert,
    stillOpen: async () => (await openAlerts(['still_in_office'])).map(alert => ({ id: alert.id, orders: alert.orders })),
    close: async id => { await resolveAlert({ id, resolved: true, by: MORNING_ACTOR, note: 'Gone: the order left or was cancelled.', admin: true }) },
    record,
  }
}

/** Delhivery parcels: numbers booked by pages printed from `from` to `to` (whole IST days), as their slips still carry them,
 * with the day each printed. Pages are read 1000 at a time (D216: a week of DTDC pages passes 1000); only a page whose number
 * is a Delhivery waybill (all digits) has its slip read. */
async function bookedFrom(from: string, to: string): Promise<BookedOn[]> {
  const start = new Date(`${from}T00:00:00+05:30`), end = new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000)
  const pages: { order_id: string; booked_number: string; printed_at: string }[] = []
  for (let at = 0; ; at += 1000) {
    const page = await read<{ order_id: string; booked_number: string; printed_at: string }>(db().from('slip_pages').select('order_id,booked_number,printed_at').eq('shop_domain', shop()).not('booked_number', 'is', null).gte('printed_at', start.toISOString()).lt('printed_at', end.toISOString()).order('printed_at').range(at, at + 999))
    pages.push(...page.filter(row => WAYBILL.test(row.booked_number)))
    if (page.length < 1000) break
  }
  if (!pages.length) return []
  const ids = [...new Set(pages.map(page => page.order_id))]
  const slips = (await Promise.all(chunks(ids).map(part => read<Pick<MorningSlip, 'order_number' | 'strip'>>(db().from('slip_prints').select('order_number,strip').eq('shop_domain', shop()).in('order_id', part))))).flat()
  return bookedOn(new Map(pages.map(page => [page.booked_number, istDay(new Date(page.printed_at))])), slips)
}
/** Today's Delhivery parcels: numbers booked by pages printed this IST day, as their slips still carry them. */
const booked = (day: string) => bookedFrom(day, day)
/** D216: the parcels of those days still in the office, by Delhivery's track (50 numbers a call). A read that failed, or that
 * names none of them, is TRACK: nothing is counted from it (lead's ruling after the review). */
const waitingWith = (courier: Pick<Courier, 'track'>) => async (from: string, to: string): Promise<BookedOn[]> => {
  const parcels = await bookedFrom(from, to)
  if (!parcels.length) return []
  let states: Map<string, Tracked>
  try { states = await courier.track([...new Set(parcels.map(parcel => parcel.number))]) } catch (cause) {
    throw new CourierError('unknown', `Delhivery's tracking did not answer: ${cause instanceof Error ? cause.message : 'no answer'}`.slice(0, 200), 'TRACK')
  }
  if (!states.size) throw new CourierError('unknown', 'Delhivery\'s tracking answered for none of the parcels.', 'TRACK')
  return stillHere(parcels, states)
}

/** `courier`: given with DELHIVERY_PICKUP on (D216), the 12:00 check then asks about the parcels still in the office. */
export const pickupDeps = (booking: boolean, courier?: Pick<Courier, 'track'>): PickupDeps => ({ booking, booked, state, alert: raiseAlert, ...(courier ? { waiting: waitingWith(courier) } : {}) })

async function saveOnce(key: string, value: unknown): Promise<boolean> {
  const { data, error } = await db().from('order_flow_state').upsert({ shop_domain: shop(), key, value }, { onConflict: 'shop_domain,key', ignoreDuplicates: true }).select('key')
  if (error) throw new Error('The mark could not be saved. Try again.')
  return (data ?? []).length > 0
}
export const pickupMarkDeps: PickupMarkDeps = { state, saveOnce, record }
/** D216: the wallet cron's pickup request (`ensurePickup`). */
export const pickupRequestDeps = (courier: DelhiveryCourier): PickupRequestDeps => ({ waiting: waitingWith(courier), request: (day, count) => courier.pickup(day, count), state, saveOnce, alert: raiseAlert, record })

/** What Print slips shows: today's Delhivery parcels (none while Delhivery booking is off) and the mark. */
export async function pickupToday(booking: boolean, now = new Date()): Promise<PickupToday> {
  const day = istDay(now)
  if (!booking) return { day, parcels: 0, mark: null }
  const [parcels, mark] = await Promise.all([booked(day), state(pickupKey(day))])
  return { day, parcels: new Set(parcels.map(parcel => parcel.number)).size, mark: (mark as PickupMark | null) ?? null }
}
