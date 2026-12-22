import 'server-only'
import { randomUUID } from 'node:crypto'
import { delhiveryTrailsOf, dtdcTrails } from '@/lib/couriers/proof'
import { serverEnv } from '@/lib/env'
import { openAlerts, raiseAlert, sendDoor, whatsappText } from '@/lib/flow/alerts'
import { isKept } from '@/lib/flow/cancels'
import { ownerCancelNote } from '@/lib/flow/owner-cancel'
import { istDay } from '@/lib/flow/day'
import { daySummary } from '@/lib/flow/dispatch-views'
import { WAITING_STATES } from '@/lib/flow/summary'
import { supabaseMorningDeps } from '@/lib/flow/morning-store'
import { sendTelegram, telegramHtml } from '@/lib/flow/telegram'
import { ALERT_CHANNELS, type AlertKind } from '@/lib/flow/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, readDispatchOrder, releaseHolds, updateFulfilmentTracking } from '@/lib/shopify/dispatch-orders'
import { cancelledSlips, slipsListing } from '@/lib/slips/store'
import { supabaseServer } from '@/lib/supabase/server'
import { bookedTimes, type AutoDeps, type AutoMode, type PageFact } from './auto'
import { DAY_EVENTS, type DayEvent, type ReportDeps } from './auto-report'
import { HOLD_EVENT, HOLD_UNREADABLE_EVENT, unreadableAlert, type HoldNotice, type UnreadableNotice } from './hold-notice'
import type { ScanDeps } from './scan'
import { extraSlips, ridersOf, scanLiveSlips, scanRowsByNumbers } from './scan-slips'
import { addScanRow, openRowsWithNumber, openScanParcel, parcelRowsOf, supabasePushStore } from './store'

/** D217's reads and writes: the morning check's slip rows, state and events; slip pages; the couriers' full trails; the
 * scan engine wired as the scan screen wires it (`scan-server.ts`), with the actor "courier scan" instead of a session. */
const READ_FAILED = 'The courier scan job could not read its rows.'
const HOLD_ENTITY = 'shopify_hold'
const chunks = <T>(items: readonly T[], size = 100): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
async function read<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new Error(READ_FAILED)
  return (data ?? []) as T[]
}
/** Printed pages (by the number they booked), or every page of these orders printed or still waiting to print. */
const printedPages = async (domain: string, column: 'booked_number' | 'order_id', values: readonly string[]): Promise<PageFact[]> =>
  (await Promise.all(chunks(values).map(part => read<PageFact>(supabaseServer().from('slip_pages').select('order_id,booked_number,batch_id,printed_at,state').eq('shop_domain', domain).in(column, part)
    .in('state', column === 'booked_number' ? ['printed'] : ['printed', ...WAITING_STATES]))))).flat()

/** The scan screen's engine (scan-server.ts): reads retried as usual, the fulfilment sent once with a 60 s limit. */
function courierScanDeps(): ScanDeps {
  const reader = new ShopifyClient()
  const writer = new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(60_000) }) })
  return {
    ...(serverEnv.ownerCancel ? { ownerCancelNote } : {}),
    store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: input => createFulfillment(writer, input), releaseHolds: holds => releaseHolds(writer, holds),
    updateTracking: input => updateFulfilmentTracking(writer, input), now: () => new Date(), newId: randomUUID,
    liveSlips: scanLiveSlips, cancelledSlips, extraSlips, slipsListing, slipsByNumbers: scanRowsByNumbers, ridersOf, parcelRowsOf, openRowsWithNumber, openParcel: openScanParcel, addRow: addScanRow,
  }
}

export function autoDeps(mode: AutoMode): AutoDeps {
  const client = new ShopifyClient(), domain = client.config.storeDomain, morning = supabaseMorningDeps(client, {})
  const { apiKey } = serverEnv.dtdc, delhiveryKey = serverEnv.delhiveryApiKey
  return {
    mode, slips: morning.slips, state: morning.state, save: morning.save, alert: raiseAlert, scan: courierScanDeps(),
    pilotReady: async (orderId, number, pickup) => {
      if (serverEnv.autoFulfil !== 'pilot') return false
      const db = supabaseServer()
      // A missing piece does not stop the parcel (owner, 22 Dec 2026): the customer gets a refund or a coupon for it.
      const [qc, cancels, attempted, slips] = await Promise.all([
        read<{ status: string; completed_at: string | null }>(db.from('qc_sessions').select('status,completed_at').eq('shop_domain', domain).eq('order_id', orderId)),
        read(db.from('number_cancels').select('id').eq('shop_domain', domain).eq('number', number).limit(1)),
        read(db.from('dispatch_parcel_orders').select('id').eq('shop_domain', domain).eq('order_id', orderId).limit(1)),
        read<{ order_id: string; printed_at: string }>(db.from('slip_prints').select('order_id,printed_at').eq('shop_domain', domain)
          .eq('strip->tracking->>number', number).eq('mark', 'PACK').eq('progress', 'marked').is('settled_at', null)),
      ])
      return qc.length === 1 && qc[0].status === 'passed' && !!qc[0].completed_at && Date.parse(qc[0].completed_at) <= pickup
        && !cancels.length && !attempted.length && slips.length === 1 && slips[0].order_id === orderId
        && Date.parse(slips[0].printed_at) <= Date.parse(qc[0].completed_at)
    },
    // The audit entry can commit before auto:last, or survive a later unread snapshot.
    record: (event, detail, by) => morning.record(event, detail.proof ? { ...detail, shop_domain: domain } : detail, by),
    booked: async numbers => bookedTimes(await printedPages(domain, 'booked_number', numbers)),
    // D229: a window's photograph filed on its own booked number (`photos.ts`, outcome `booked`); a trial's never counts.
    photos: async numbers => {
      const rows = (await Promise.all(chunks(numbers).map(part => read<{ number: string; created_at: string }>(supabaseServer().from('events').select('number:detail->>number,created_at').eq('entity_type', 'parcel_photo').eq('event', 'parcel.photo')
        .eq('detail->>outcome', 'booked').eq('detail->>mode', 'on').in('detail->>number', part).order('created_at', { ascending: true }))))).flat()
      return new Map(rows.map(row => [row.number, row.created_at])) // the last one of each number
    },
    pages: orderIds => printedPages(domain, 'order_id', orderIds),
    // Shopify's hold notices recorded since then (a few a day): one read a run, and one before each send.
    holds: async since => (await read<{ detail: Record<string, unknown> }>(supabaseServer().from('events').select('detail').eq('entity_type', HOLD_ENTITY).is('entity_id', null).gte('created_at', since).limit(5000)))
      .flatMap(row => (typeof row.detail.fulfillment_order === 'string' && typeof row.detail.at === 'string' ? [{ fulfillmentOrder: row.detail.fulfillment_order, at: row.detail.at }] : [])),
    guard: async ({ courier, numbers, orderIds }) => {
      const held = orderIds.length ? await read<{ order_id: string }>(supabaseServer().from('slip_prints').select('order_id').eq('shop_domain', domain).in('order_id', [...orderIds]).not('held_at', 'is', null)) : []
      const kept = await Promise.all(numbers.map(async number => ((await isKept(courier, number)) ? [number] : [])))
      return { held: held.map(row => row.order_id), kept: kept.flat() }
    },
    trails: { ...(apiKey ? { DTDC: dtdcTrails(apiKey) } : {}), ...(delhiveryKey ? { Delhivery: delhiveryTrailsOf(delhiveryKey) } : {}) },
  }
}

export function reportDeps(mode: AutoMode): ReportDeps {
  const morning = supabaseMorningDeps(new ShopifyClient(), {})
  return {
    mode, state: morning.state, save: morning.save, record: morning.record,
    events: since => read<DayEvent>(supabaseServer().from('events').select('event,actor,detail').in('event', [...DAY_EVENTS]).gte('created_at', since).limit(5000)),
    held: async day => { try { return (await daySummary(day)).held } catch (cause) { console.error('day report: held not read', cause instanceof Error ? cause.message : String(cause)); return null } },
    alerts: async since => (await openAlerts((Object.keys(ALERT_CHANNELS) as AlertKind[]).filter(kind => kind !== 'owner_cancel_late' || serverEnv.ownerCancel))).filter(alert => Date.parse(alert.created_at) >= Date.parse(since)).map(alert => ({ headline: alert.headline, orders: alert.orders })),
    send: async (report, key, channels) => Object.fromEntries(await Promise.all(channels.map(async channel =>
      [channel, (channel === 'owner' ? await sendTelegram(telegramHtml(report), process.env, fetch) : await sendDoor('team', whatsappText(report), key, process.env, fetch)).state] as const))),
  }
}

/** D217 (partner item 2): one Shopify hold, as the webhook route verified and parsed it, kept in `events` (no migration:
 * entity `shopify_hold`, no entity id; its index on entity, id and time serves the job's read). Ids, reason and time only. */
export async function recordHoldNotice(notice: HoldNotice): Promise<void> {
  const { error } = await supabaseServer().from('events').insert({ entity_type: HOLD_ENTITY, entity_id: null, event: HOLD_EVENT, actor: 'shopify',
    detail: { fulfillment_order: notice.fulfillmentOrder, order: notice.order ?? null, hold: notice.hold ?? null, reason: notice.reason ?? null, at: notice.at, topic: notice.topic } })
  if (error) throw new Error('The hold notice could not be recorded.')
}
/** A hold delivery Loupe could not read (partner round 6, item 5): kept as unreadable (ids and key names only) in every mode,
 * and reported to the desk during the trial and live monitoring. Throws when it could not be kept, so the route
 * answers 500 and Shopify delivers it again. */
export async function recordUnreadableHoldNotice(notice: UnreadableNotice): Promise<void> {
  const { error } = await supabaseServer().from('events').insert({ entity_type: HOLD_ENTITY, entity_id: null, event: HOLD_UNREADABLE_EVENT, actor: 'shopify', detail: { ...notice } })
  if (error) throw new Error('The unreadable hold notice could not be recorded.')
  if (serverEnv.autoFulfil !== 'off') await raiseAlert(unreadableAlert(istDay(new Date(notice.at))))
}
