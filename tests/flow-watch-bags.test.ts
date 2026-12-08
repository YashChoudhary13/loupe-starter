import { describe, expect, it, vi } from 'vitest'
import { liveNumbers } from '@/lib/flow/numbers'
import { addressHash, slipLines, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import type { AlertInput } from '@/lib/flow/types'
import { watch, type WatchDeps } from '@/lib/flow/watch'

vi.mock('server-only', () => ({}))

// Invented orders and numbers. Ticks every 3 minutes from 13:30 IST (08:00Z).
const t = (minutes: number) => new Date(Date.parse('2026-12-07T08:00:00Z') + minutes * 60_000)
const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }],
  lines: [{ title: 'Ring', variantTitle: null, sku: 'RS101', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }],
  cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const row = (n: number, number = `X${n}`, changes: Partial<WatchRow> = {}): WatchRow => ({ id: `row-${n}`, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number, addressKey: '' } }, printed_at: t(-120).toISOString(), held_at: null, address_key: addressHash(order(n)), lines: slipLines(order(n)), ...changes })
const riding = (n: number, on: number, changes: Partial<WatchRow> = {}): WatchRow => row(n, '', { strip: { ...row(n).strip, tracking: undefined, ridesOn: { order: on, number: `X${on}`, courier: 'DTDC' } }, ...changes })

/** Shopify, the slip rows, B's queue and cancels, H's alerts and the state table, in memory, each keeping the
 * uniqueness its real table has: one waiting page per order and kind, one cancel per number, one alert per key, one
 * lease holder. The office printed at 09:30 IST, so R4.8's window is shut until 4:30 pm. */
function world(orders: FlowOrder[], rows: WatchRow[], at = t(-60)) {
  const shop = new Map(orders.map(o => [o.id, { order: o, updatedAt: at.toISOString() }]))
  const slips = new Map(rows.map(r => [r.order_id, { ...r, settled_at: null as string | null }]))
  const pages = new Set<string>(), cancels: { number: string; reason: string }[] = [], alerts = new Map<string, AlertInput>()
  const state = new Map<string, string>(), events: { order: string; did: string[] }[] = [], reads = { sweeps: 0 }
  const lease = { token: '', until: '' }, print = { at: '2026-12-07T04:00:00Z' as string | null }, printed = new Map<string, string>()
  const copy = <T>(value: T): T => structuredClone(value)
  const fail = { queue: 0, read: 0, cancel: 0, alert: 0 }
  const unsettled = () => [...slips.values()].filter(r => !r.settled_at)
  const complete = (r: WatchRow): WatchRow => {
    const on = r.strip.ridesOn?.order
    return {
      ...copy(r), riders: [...slips.values()].filter(o => o.strip.ridesOn?.order === r.order_number).map(o => ({ order_id: o.order_id, order_number: o.order_number, held_at: o.held_at })),
      ...(on ? { parcelCancelled: [...slips.values()].find(o => o.order_number === on)?.strip.tracking?.cancelled ?? [] } : {}),
    }
  }
  const deps: WatchDeps = {
    claim: async (token, now, until) => { if (lease.until && lease.until > now) return false; Object.assign(lease, { token, until }); return true },
    free: async token => { if (lease.token === token) lease.until = '' },
    updatedSince: async since => { if (fail.read && fail.read--) throw new Error('Shopify did not answer.'); return [...shop.values()].filter(s => s.updatedAt >= since).map(s => s.order.id) },
    readOrders: async ids => ids.flatMap(id => (shop.has(id) ? [copy(shop.get(id)!.order)] : [])),
    rowsOf: async ids => ids.flatMap(id => { const r = slips.get(id); return r && !r.settled_at ? [complete(r)] : [] }),
    sweepRows: async ({ days, printedSince }) => {
      reads.sweeps++
      const ridden = new Set(unsettled().flatMap(r => (r.strip.ridesOn ? [r.strip.ridesOn.order] : [])))
      return unsettled().filter(r => liveNumbers(r.strip).length || ridden.has(r.order_number) || days.includes(r.window_day ?? '') || (printed.get(r.order_id) ?? '') >= printedSince).map(complete)
    },
    oldHoldRows: async () => unsettled().filter(r => (r.mark === 'HOLD' || r.mark === 'CLUB + HOLD') && !r.held_at).map(copy),
    lastPrintAt: async () => print.at,
    saveRow: async (id, patch) => { Object.assign(slips.get(id)!, patch) },
    record: async (r, changed) => { events.push({ order: r.order_name, did: changed.map(a => a.do) }) },
    stamp: async key => state.get(key) ?? null,
    setStamp: async (key, value) => { state.set(key, value) },
    queuePage: async input => {
      if (fail.queue && fail.queue--) throw new Error('database down')
      const key = `${input.orderNumber}:${input.kind}`
      if (pages.has(key)) return 'already'
      pages.add(key); return 'queued'
    },
    dropPages: async id => { const mine = [...pages].filter(key => gid(Number(key.split(':')[0])) === id); mine.forEach(key => pages.delete(key)); return mine.length },
    // flow_request_cancel: the cancel is queued and the number leaves `tracking.number` in the same step.
    requestCancel: async input => {
      if (fail.cancel && fail.cancel--) throw new Error('The cancel could not be queued.')
      if (cancels.some(c => c.number === input.number)) return 'already'
      const r = slips.get(input.orderId)!, tracking = r.strip.tracking!
      if (tracking.number !== input.number && !(tracking.boxes ?? []).some(box => box.number === input.number)) return 'unknown' // B, since 9bed252
      r.strip = { ...r.strip, tracking: { ...tracking, number: tracking.number === input.number ? '' : tracking.number, cancelled: [...(tracking.cancelled ?? []), input.number] } }
      cancels.push({ number: input.number, reason: input.reason }); return 'requested'
    },
    raiseAlert: async input => { if (fail.alert && fail.alert--) return 'failed'; if (alerts.has(input.key)) return 'already'; alerts.set(input.key, input); return 'raised' },
    addedPages: async () => ({ waiting: [...pages].filter(key => key.endsWith(':added')).map(key => gid(Number(key.split(':')[0]))), printed: [] }),
    editedRows: async ids => unsettled().filter(r => r.strip.edited === true || ids.includes(r.order_id)).map(complete),
    markEdited: async (id, on) => { const r = slips.get(id)!, strip = { ...r.strip }; if (on) strip.edited = true; else delete strip.edited; r.strip = strip },
  }
  const change = (n: number, at: Date, edit: (o: FlowOrder) => FlowOrder, touch = true) => { const s = shop.get(gid(n))!; s.order = edit(s.order); if (touch) s.updatedAt = at.toISOString() }
  /** What B does when it prints a page: the page leaves the queue, held_at is cleared, a new number may be booked. */
  const printPage = (n: number, kind: string, patch: Partial<WatchRow> = {}, at = t(0)) => { pages.delete(`${n}:${kind}`); printed.set(gid(n), at.toISOString()); Object.assign(slips.get(gid(n))!, { held_at: null }, patch) }
  return { deps, slips, pages, cancels, alerts, state, events, reads, fail, lease, print, change, printPage }
}

/** Review of 2bcd7ae (R1.11): a rider's edit that takes its X parcel past 3 points. Invented orders only. */
const tote = (n: number) => [{ title: 'Jaipur Bags 001 (Tote Bag)', variantTitle: null, sku: 'JBG001', quantity: n, unfulfilledQuantity: n, requiresShipping: true, imageUrl: null }]
describe('review of 2bcd7ae: the watcher and a rider edit', () => {
  it('W1b the same, with rowsOf giving the rows the read rows ride on (the fix\'s contract): the edit cancels in its own tick', async () => {
    const same = order(9802, { shippingAddress: order(9801).shippingAddress }), w = world([order(9801), same], [row(9801), riding(9802, 9801, { address_key: addressHash(same) })])
    const plain = w.deps.rowsOf
    w.deps.rowsOf = async ids => { const rows = await plain(ids), on = rows.flatMap(r => (r.strip.ridesOn ? [gid(r.strip.ridesOn.order)] : [])); return [...rows, ...(await plain(on)).filter(r => !ids.includes(r.order_id))] }
    await watch(t(0), w.deps)
    w.change(9802, t(1), o => ({ ...o, lines: [...o.lines, ...tote(2)] }))
    await watch(t(3), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'courier' }])
    expect([...w.pages].sort()).toEqual(['9801:courier', '9802:added'])
  })
})
