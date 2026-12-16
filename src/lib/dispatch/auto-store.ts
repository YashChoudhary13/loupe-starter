import 'server-only'
import { randomUUID } from 'node:crypto'
import { delhiveryTrailsOf, dtdcTrails } from '@/lib/couriers/proof'
import { serverEnv } from '@/lib/env'
import { openAlerts, raiseAlert, sendDoor, whatsappText } from '@/lib/flow/alerts'
import { isKept } from '@/lib/flow/cancels'
import { daySummary } from '@/lib/flow/dispatch-views'
import { WAITING_STATES } from '@/lib/flow/summary'
import { supabaseMorningDeps } from '@/lib/flow/morning-store'
import { sendTelegram, telegramHtml } from '@/lib/flow/telegram'
import { ALERT_CHANNELS, type AlertKind } from '@/lib/flow/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, readDispatchOrder, releaseHolds, updateFulfilmentTracking } from '@/lib/shopify/dispatch-orders'
import { cancelledSlips, slipsListing } from '@/lib/slips/store'
import { supabaseServer } from '@/lib/supabase/server'
import type { AutoDeps, AutoMode, PageFact } from './auto'
import { DAY_EVENTS, type DayEvent, type ReportDeps } from './auto-report'
import type { ScanDeps } from './scan'
import { extraSlips, ridersOf, scanLiveSlips, scanRowsByNumbers } from './scan-slips'
import { addScanRow, openRowsWithNumber, openScanParcel, parcelRowsOf, supabasePushStore } from './store'

/** D217's reads and writes: the morning check's slip rows, state and events; slip pages; the couriers' full trails; the
 * scan engine wired as the scan screen wires it (`scan-server.ts`), with the actor "courier scan" instead of a session. */
const READ_FAILED = 'The courier scan job could not read its rows.'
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
    store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: input => createFulfillment(writer, input), releaseHolds: holds => releaseHolds(writer, holds),
    updateTracking: input => updateFulfilmentTracking(writer, input), now: () => new Date(), newId: randomUUID,
    liveSlips: scanLiveSlips, cancelledSlips, extraSlips, slipsListing, slipsByNumbers: scanRowsByNumbers, ridersOf, parcelRowsOf, openRowsWithNumber, openParcel: openScanParcel, addRow: addScanRow,
  }
}

export function autoDeps(mode: AutoMode): AutoDeps {
  const client = new ShopifyClient(), domain = client.config.storeDomain, morning = supabaseMorningDeps(client, {})
  const { apiKey } = serverEnv.dtdc, delhiveryKey = serverEnv.delhiveryApiKey
  return {
    mode, slips: morning.slips, state: morning.state, save: morning.save, record: morning.record, alert: raiseAlert, scan: courierScanDeps(),
    team: input => sendDoor('team', whatsappText({ headline: input.headline, lines: [...(input.lines ?? [])] }), `${input.kind}:${input.key}`, process.env, fetch),
    booked: async numbers => {
      const first = new Map<string, string>()
      for (const page of await printedPages(domain, 'booked_number', numbers)) {
        const was = page.booked_number ? first.get(page.booked_number) : undefined
        if (page.booked_number && page.printed_at && (!was || Date.parse(page.printed_at) < Date.parse(was))) first.set(page.booked_number, page.printed_at)
      }
      return first
    },
    pages: orderIds => printedPages(domain, 'order_id', orderIds),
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
    alerts: async since => (await openAlerts(Object.keys(ALERT_CHANNELS) as AlertKind[])).filter(alert => Date.parse(alert.created_at) >= Date.parse(since)).map(alert => ({ headline: alert.headline, orders: alert.orders })),
    send: async (report, key, channels) => Object.fromEntries(await Promise.all(channels.map(async channel =>
      [channel, (channel === 'owner' ? await sendTelegram(telegramHtml(report), process.env, fetch) : await sendDoor('team', whatsappText(report), key, process.env, fetch)).state] as const))),
  }
}
