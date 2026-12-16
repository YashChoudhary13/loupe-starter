import { vi } from 'vitest'
import type { Trail } from '@/lib/couriers/proof'
import { STATE_KEY, type AutoDeps, type AutoMode, type AutoState, type PageFact } from '@/lib/dispatch/auto'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import type { MorningSlip } from '@/lib/flow/morning'
import type { AlertInput } from '@/lib/flow/types'
import type { SlipPrintRow } from '@/lib/slips/types'
import { gid, world } from './scan-world'

/** D217: the courier-scan job over the in-memory Dispatch, slips and Shopify of the scan tests (`scan-world.ts`); only the
 * couriers' trails and the job's own store are fakes. Invented orders and numbers only. */
export const NOW = new Date('2026-12-07T12:00:00Z') // 17:30 IST: DTDC is read
export const PRINTED = '2026-12-07T05:00:00Z' // 10:30 IST, the scan world's slips
export const ms = (iso: string) => Date.parse(iso)
export const trail = (...events: [string, string][]): Trail => ({ status: events.at(-1)![0], events: events.map(([type, iso]) => ({ type, at: ms(iso) })) })
export const BOOKED: [string, string][] = [['softdata_upload', '2026-12-07T05:00:00Z'], ['pickup_awaited', '2026-12-07T05:00:01Z'], ['pickup_scheduled', '2026-12-07T05:00:02Z']]
export const PICKED = trail(...BOOKED, ['pickup_completed', '2026-12-07T11:54:00Z']) // 17:24 IST
export const WAITING = trail(...BOOKED, ['assigned_to_hub', '2026-12-07T11:00:00Z'], ['pickup_accepted', '2026-12-07T11:00:01Z'], ['pickup_arrival', '2026-12-07T11:30:00Z'])
export const W = '53190000000017'
export const DLV_PICKED: Trail = { status: 'UD', events: [{ type: 'UD:X-UCI', at: ms('2026-12-07T05:00:00Z') }, { type: 'UD:X-PPOM', at: ms('2026-12-07T07:00:00Z') }] }
export const page = (n: number, printed: string | null, batch: string | null, booked: string | null = null, state = printed ? 'printed' : 'queued'): PageFact => ({ order_id: gid(n), booked_number: booked, batch_id: batch, printed_at: printed, state })
/** D217 review 2: each alert's last line says what works for its reason (the scan's Type box takes X and Delhivery numbers). */
export const TYPE_BOX = 'Fulfil it at the scan in Dispatch (Type box) if it left.', OWNER = 'Ask the owner.'

export interface Setup { orders: DispatchOrderDetail[]; slips: SlipPrintRow[]; trails?: Record<string, Trail>; pages?: PageFact[]; mode?: AutoMode; settled?: number[] }
export function setup({ orders, slips, trails = {}, pages, mode = 'on', settled = [] }: Setup) {
  const w = world(orders, slips)
  const state = new Map<string, unknown>(), events: { event: string; detail: Record<string, unknown>; by: string }[] = [], raised = new Map<string, AlertInput>(), alertCalls: AlertInput[] = []
  // By default every slip printed in one batch at PRINTED, and a slip with a number booked it there.
  const facts = pages ?? slips.map(row => page(row.order_number, PRINTED, 'b1', row.strip.tracking?.number || null))
  const read = () => vi.fn(async (numbers: readonly string[]) => new Map(numbers.filter(n => trails[n]).map(n => [n, trails[n]])))
  const rows = (): MorningSlip[] => slips.map(row => ({ order_id: row.order_id, order_number: row.order_number, strip: row.strip, printed_at: row.printed_at, window_day: '2026-12-07', settled_at: settled.includes(row.order_number) ? PRINTED : null }))
  const deps: AutoDeps = {
    mode, scan: w.deps, slips: vi.fn(async () => rows()),
    booked: async numbers => new Map(facts.filter(item => item.booked_number && item.printed_at && numbers.includes(item.booked_number)).map(item => [item.booked_number!, item.printed_at!])),
    pages: async ids => facts.filter(item => ids.includes(item.order_id)),
    trails: { DTDC: read(), Delhivery: read() },
    state: async key => state.get(key) ?? null, save: async (key, value) => { state.set(key, structuredClone(value)) },
    alert: async input => { alertCalls.push(input); if (raised.has(input.key)) return 'already'; raised.set(input.key, input); return 'raised' },
    record: async (event, detail, by) => { events.push({ event, detail, by }) },
    guard: vi.fn<AutoDeps['guard']>(async () => ({ held: [], kept: [] })), clock: () => 0, sleep: async () => {},
  }
  return { w, deps, events, raised, alertCalls, last: () => (state.get(STATE_KEY) as AutoState).numbers, named: (event: string) => events.filter(item => item.event === event) }
}
