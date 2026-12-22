import 'server-only'
import type { ReportDeps } from '@/lib/dispatch/auto-report'
import { PHOTO } from '@/lib/dispatch/auto-pages'
import { STATE_KEY, type AutoDeps, type AutoState } from '@/lib/dispatch/auto'
import type { ShopifyClient } from '@/lib/shopify/client'
import { readFlowOrders } from '@/lib/shopify/flow-orders'
import { supabaseServer } from '@/lib/supabase/server'
import { istDay } from './day'
import { numbersOf, PICKED_KEY } from './morning'
import type { NightDeps, NightSlip } from './night'

/** The midnight report's reads (D230): the last week's slips and packing checks, today's photographs, and what the courier-scan
 * job and the morning check already saw scanned. Its messages go out through the day report's two channels. */
const chunks = <T>(items: readonly T[], size = 100): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
async function read<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new Error('The midnight check could not read its rows.')
  return (data ?? []) as T[]
}

export function nightDeps(client: ShopifyClient, auto: Pick<AutoDeps, 'booked' | 'photos' | 'trails'>, report: Pick<ReportDeps, 'state' | 'save' | 'record' | 'send'>): NightDeps {
  const domain = client.config.storeDomain, db = supabaseServer
  return {
    trails: auto.trails, state: report.state, save: report.save, record: report.record, send: report.send,
    orders: ids => readFlowOrders(client, ids),
    facts: async (now, since) => {
      const slips: NightSlip[] = []
      for (let from = 0; ; from += 1000) {
        const page = await read<NightSlip>(db().from('slip_prints').select('order_id,order_number,strip,printed_at,settled_at,held_at').eq('shop_domain', domain).neq('mark', 'BASELINE').gte('printed_at', since).order('printed_at').range(from, from + 999))
        slips.push(...page)
        if (page.length < 1000) break
      }
      const numbers = [...new Set(slips.flatMap(slip => numbersOf(slip.strip).map(held => held.number)))], day = istDay(now)
      const [checks, windows, booked, photos, job, picked] = await Promise.all([
        Promise.all(chunks(slips.map(slip => slip.order_id)).map(part => read<{ order_id: string; completed_at: string }>(db().from('qc_sessions').select('order_id,completed_at').eq('shop_domain', domain).eq('status', 'passed').in('order_id', part).not('completed_at', 'is', null)))),
        read<{ created_at: string; id: string }>(db().from('parcel_windows').select('id,created_at').gte('created_at', new Date(`${day}T00:00:00+05:30`).toISOString()).order('created_at', { ascending: false }).limit(5)),
        auto.booked(numbers), auto.photos?.(numbers) ?? new Map<string, string>(), report.state(STATE_KEY), report.state(PICKED_KEY),
      ])
      // A window that got no photograph (opened and closed by mistake) is not the day's pickup.
      const used = windows.length ? new Set((await read<{ window_id: string }>(db().from('parcel_photos').select('window_id').in('window_id', windows.map(window => window.id)).limit(1000))).map(photo => photo.window_id)) : new Set<string>()
      const seen = Object.entries((job as Partial<AutoState> | null)?.numbers ?? {}).filter(([, entry]) => entry.proof && entry.proof.by !== PHOTO).map(([number]) => number)
      const morning = ((picked as { parcels?: unknown } | null)?.parcels ?? []) as unknown[]
      return {
        slips, booked, photos, photosFrom: windows.find(window => used.has(window.id))?.created_at ?? null,
        packed: new Map(checks.flat().map(check => [check.order_id, check.completed_at])),
        scanned: new Set([...seen, ...morning.map(entry => String(entry)).map(entry => entry.slice(entry.indexOf(':') + 1))]),
      }
    },
  }
}
