import { fakeCourier, type FakeScript } from '@/lib/couriers/fake'
import type { CourierId, Couriers } from '@/lib/couriers/types'
import type { CancelInput } from '@/lib/flow/cancels'
import type { QueuePageInput, SlipPage } from '@/lib/flow/pages'
import type { AlertInput } from '@/lib/flow/types'
import type { CarrierCheck } from '@/lib/slips/carrier'
import type { DecideParcel } from '@/lib/slips/club'
import { HEALTHY, type CourierHealth, type NewPrintRow, type PageOutcome, type PrintDeps, type PrintStore, type StoredRow } from '@/lib/slips/print'
import type { SlipCarrier, SlipOrder, SlipPrintRow, SlipStrip } from '@/lib/slips/types'

/**
 * An in-memory print queue, Shopify and couriers for the pipeline tests (D192). The store keeps what the SQL functions of
 * 20261207110000_order_flow_queue.sql keep: one row per order, pages claimed by token (a claim older than 5 minutes is taken
 * back), merges that keep cancelled numbers, a cancel that moves the number off the row, one waiting page per kind. Every
 * call yields first, so two requests at once really interleave. Invented orders only: no customer data.
 */
const tick = () => new Promise<void>(resolve => setTimeout(resolve, Math.random() * 2))
export const gid = (n: number) => `gid://shopify/Order/${n}`
export const T0 = new Date('2026-12-07T05:00:00Z') // 10:30 IST
const BLANK: SlipStrip = { detail: '', flags: [], how: [], heldWith: [], with: [] }

export function order(n: number, changes: Partial<SlipOrder> = {}, address: Partial<NonNullable<SlipOrder['shippingAddress']>> = {}): SlipOrder {
  return {
    id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-07T03:00:00Z', cancelledAt: null, note: null, tags: [], email: null, phone: `+91 90000 ${String(n).padStart(5, '0')}`,
    financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 1000, customer: null, billingAddress: null,
    shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main Road`, address2: null, city: 'Mumbai', provinceCode: 'MH', zip: '400001', country: 'India', countryCode: 'IN', ...address },
    fulfillmentOrders: [{ id: `fo${n}`, status: 'OPEN', holdReasons: [] }],
    lines: [{ title: 'Ring', variantTitle: null, sku: `RS${n}`, quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }], ...changes,
  }
}
/** The same person as `order(n)` (R0): same name, address, pincode and phone. */
export const sameAs = (n: number, m: number, changes: Partial<SlipOrder> = {}): SlipOrder => ({ ...order(m, changes), phone: order(n).phone, shippingAddress: order(n).shippingAddress })
export const held = (n: number, changes: Partial<SlipOrder> = {}): SlipOrder => ({ ...order(n, changes), fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `fo${n}`, status: 'ON_HOLD', holdReasons: ['other'] }] })

type Row = SlipPrintRow & { window_day: string | null; held_at: string | null; lines: unknown; address_key: string | null }
const mergeTracking = (old: Record<string, unknown> | undefined, add: Record<string, unknown>): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...(old ?? {}), ...add }
  for (const [key, value] of Object.entries(add)) if (value === null) delete merged[key]
  const cancelled = [...new Set([...((old?.cancelled as string[]) ?? []), ...((add.cancelled as string[]) ?? [])])].sort()
  if (cancelled.length) merged.cancelled = cancelled; else delete merged.cancelled
  return merged
}

export function printWorld(options: { open: SlipOrder[]; other?: SlipOrder[]; carriers?: Record<string, SlipCarrier | null>; delhiveryServes?: boolean | null; dtdc?: FakeScript | null; delhivery?: FakeScript | null; decide?: DecideParcel; delhiveryPhones?: string[] }) {
  const state = {
    now: new Date(T0), open: [...options.open], other: [...(options.other ?? [])],
    rows: new Map<string, Row>(), pages: new Map<string, SlipPage>(), batches: [] as { id: string; by: string; count: number }[],
    cancels: [] as (CancelInput & { id: string })[], health: new Map<CourierId, CourierHealth>(), events: [] as { batchId: string | null; event: string; detail: Record<string, unknown> }[],
    alerts: [] as AlertInput[], slept: [] as number[], reported: [] as string[], refuseProgress: new Set<string>(), pins: [] as string[], crashOnPrint: false,
  }
  let ids = 0
  const next = (prefix: string) => `${prefix}${++ids}`
  const dtdc = options.dtdc === null ? undefined : fakeCourier('DTDC', options.dtdc ?? {})
  const delhivery = options.delhivery === null || options.delhivery === undefined ? undefined : fakeCourier('Delhivery', options.delhivery)
  const couriers: Couriers = { ...(dtdc ? { DTDC: dtdc } : {}), ...(delhivery ? { Delhivery: delhivery } : {}) }
  const waiting = (page: SlipPage) => ['queued', 'working', 'red', 'question'].includes(page.state)
  const row = (orderId: string) => state.rows.get(orderId)

  const store: PrintStore = {
    printedOrderIds: async ids => { await tick(); return new Set(ids.filter(id => state.rows.has(id))) },
    createBatch: async input => { await tick(); const id = next('batch'); state.batches.push({ id, by: input.by, count: 0 }); return id },
    finishBatch: async (id, count) => { const batch = state.batches.find(b => b.id === id); if (batch) batch.count = count },
    claimNew: async (batchId, rows: readonly NewPrintRow[], by) => {
      await tick()
      const inserted = new Set<string>()
      for (const r of rows) {
        if (state.rows.has(r.orderId)) continue
        state.rows.set(r.orderId, { id: next('row'), batch_id: batchId, order_id: r.orderId, order_name: r.orderName, order_number: r.orderNumber, mark: r.mark, strip: structuredClone(r.strip), progress: 'not_needed', progress_error: null, printed_at: state.now.toISOString(), window_day: r.windowDay, held_at: null, lines: null, address_key: null })
        inserted.add(r.orderId)
        if (r.mark !== 'BASELINE') { const id = next('page'); state.pages.set(id, blankPage(id, r.orderId, r.orderNumber, 'slip', by)) }
      }
      return inserted
    },
    claimDue: async token => {
      await tick()
      const now = state.now.getTime()
      const due = [...state.pages.values()].filter(p => p.state === 'queued' || (p.state === 'red' && p.next_try_at !== null && Date.parse(p.next_try_at) <= now && Date.parse(p.red_since!) > now - 2 * 86_400_000) || (p.state === 'working' && Date.parse(p.claimed_at!) < now - 5 * 60_000 && p.tries < 20))
      for (const p of due) Object.assign(p, { state: 'working', claim_token: token, claimed_at: state.now.toISOString(), tries: p.tries + 1 })
      return due.map(p => structuredClone(p))
    },
    rows: async ids => {
      await tick()
      return ids.flatMap(id => { const r = row(id); if (!r) return []; const slip = [...state.pages.values()].find(p => p.order_id === id && p.kind === 'slip'); return [{ ...structuredClone(r), firstPrinted: slip ? slip.printed_at : r.printed_at } as StoredRow] })
    },
    markPage: async (id, token, fields) => { await tick(); const p = state.pages.get(id); if (!p || p.claim_token !== token) return false; Object.assign(p, fields); return true },
    setTracking: async (orderId, tracking) => { await tick(); const r = row(orderId); if (!r) return null; r.strip = { ...r.strip, tracking: mergeTracking(r.strip.tracking as unknown as Record<string, unknown>, tracking) as unknown as SlipStrip['tracking'] }; return structuredClone(r.strip) },
    patchStrip: async (orderId, patch) => {
      await tick()
      const r = row(orderId); if (!r) return null
      const rest: Record<string, unknown> = { ...patch }
      delete rest.tracking
      const merged: Record<string, unknown> = { ...r.strip, ...rest }
      for (const [key, value] of Object.entries(rest)) if (value === null) delete merged[key]
      r.strip = merged as unknown as SlipStrip
      return structuredClone(r.strip)
    },
    moveRiders: async (on, number, courier) => { await tick(); for (const r of state.rows.values()) if (r.strip.ridesOn?.order === on) r.strip = { ...r.strip, ridesOn: { order: on, number, courier } } },
    requestCancel: async input => {
      await tick()
      const known = state.cancels.some(c => c.courier === input.courier && c.number === input.number)
      if (!known) state.cancels.push({ ...input, id: next('cancel') })
      const r = row(input.orderId), t = r?.strip.tracking
      if (r && t && (t.number === input.number || t.boxes?.some(b => b.number === input.number))) r.strip = { ...r.strip, tracking: { ...t, number: t.number === input.number ? '' : t.number, ...(t.boxes ? { boxes: t.boxes.filter(b => b.number !== input.number) } : {}), cancelled: [...new Set([...(t.cancelled ?? []), input.number])].sort() } }
      return known ? 'already' : 'requested'
    },
    queuePage: async (input: QueuePageInput) => {
      await tick()
      if (!state.rows.has(input.orderId)) throw new Error('no slip row')
      if ([...state.pages.values()].some(p => p.order_id === input.orderId && p.kind === input.kind && waiting(p))) return 'already'
      const id = next('page'); state.pages.set(id, { ...blankPage(id, input.orderId, input.orderNumber, input.kind, input.by), detail: input.detail ?? {} }); return 'queued'
    },
    settle: async (page, token, outcome: PageOutcome) => {
      await tick()
      const p = state.pages.get(page.id)
      if (!p || p.claim_token !== token) return false
      if (outcome.state === 'printed' && state.crashOnPrint) throw new Error('the server stopped')
      if (outcome.state === 'printed') Object.assign(p, { state: 'printed', batch_id: outcome.batchId, printed_by: outcome.by, printed_at: state.now.toISOString() })
      if (outcome.state === 'red') Object.assign(p, { state: 'red', red_kind: outcome.kind, red_reason: outcome.reason, red_code: outcome.code, next_try_at: outcome.nextTryAt, red_since: outcome.redSince, booking_ref: outcome.bookingRef })
      if (outcome.state === 'question') Object.assign(p, { state: 'question', detail: outcome.detail })
      if (outcome.state === 'dropped') Object.assign(p, { state: 'dropped', dropped_reason: outcome.reason })
      p.claim_token = null
      return true
    },
    setPrinted: async (orderId, fields) => { const r = row(orderId); if (r) Object.assign(r, { mark: fields.mark, lines: fields.lines, address_key: fields.addressKey, ...(fields.heldAt ? { held_at: fields.heldAt } : {}) }) },
    setProgress: async (orderId, progress, error) => { const r = row(orderId); if (r) Object.assign(r, { progress, progress_error: error }) },
    health: async id => structuredClone(state.health.get(id) ?? HEALTHY),
    saveHealth: async (id, health) => { state.health.set(id, structuredClone(health)) },
    record: async (batchId, event, detail) => { state.events.push({ batchId, event, detail }) },
  }
  const deps: PrintDeps = {
    store,
    listOpenOrders: async () => { await tick(); return { orders: structuredClone(state.open), truncated: false } },
    readOrders: async ids => { await tick(); return [...state.open, ...state.other].filter(o => ids.includes(o.id)).map(o => structuredClone(o)) },
    reportProgress: async id => { if (state.refuseProgress.has(id)) throw new Error('Shopify refused.'); state.reported.push(id) },
    carrierFor: async pin => { state.pins.push(pin); const carrier = options.carriers && pin in options.carriers ? options.carriers[pin]! : 'DTDC'; return { carrier, dtdc: carrier === 'DTDC' ? 'served' : carrier === null ? 'no answer' : 'not served', delhivery: carrier === 'DTDC' ? 'not asked' : carrier === null ? 'no answer' : 'served' } as CarrierCheck },
    delhiveryServes: async () => (options.delhiveryServes === undefined ? true : options.delhiveryServes),
    delhiveryPhones: new Set(options.delhiveryPhones ?? []),
    couriers, decide: options.decide ?? (() => ({ kind: 'book' })),
    alert: async input => { state.alerts.push(input) },
    now: () => new Date(state.now), sleep: async ms => { state.slept.push(ms) }, newToken: () => next('token'),
  }
  const pagesOf = (n: number) => [...state.pages.values()].filter(p => p.order_number === n)
  return { state, deps, store, dtdc, delhivery, pagesOf, row: (n: number) => row(gid(n))!, advance: (ms: number) => { state.now = new Date(state.now.getTime() + ms) } }
}

function blankPage(id: string, orderId: string, orderNumber: number, kind: SlipPage['kind'], by: string): SlipPage {
  return { id, order_id: orderId, order_number: orderNumber, kind, detail: {}, state: 'queued', red_kind: null, red_reason: null, red_code: null, tries: 0, next_try_at: null, red_since: null, booking_ref: null, booked_number: null, claim_token: null, claimed_at: null, batch_id: null, created_by: by, created_at: T0.toISOString(), printed_by: null, printed_at: null, dropped_reason: null }
}
/** A stored slip row as an earlier request left it, with its first slip printed at `printedAt`. */
export function seedRow(world: ReturnType<typeof printWorld>, o: SlipOrder, strip: Partial<SlipStrip>, printedAt = T0.toISOString(), mark: SlipPrintRow['mark'] = 'PACK') {
  world.state.rows.set(o.id, { id: `seed${o.name}`, batch_id: 'batch0', order_id: o.id, order_name: o.name, order_number: Number(o.name.replace(/\D/g, '')), mark, strip: { ...structuredClone(BLANK), ...structuredClone(strip) }, progress: 'marked', progress_error: null, printed_at: printedAt, window_day: '2026-12-07', held_at: null, lines: null, address_key: null })
  const id = `seedpage${o.name}`
  world.state.pages.set(id, { ...blankPage(id, o.id, Number(o.name.replace(/\D/g, '')), 'slip', 'seed'), state: 'printed', printed_at: printedAt, printed_by: 'seed', batch_id: 'batch0' })
}
