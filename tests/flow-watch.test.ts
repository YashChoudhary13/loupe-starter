import { describe, expect, it, vi } from 'vitest'
import { liveNumbers } from '@/lib/flow/numbers'
import { addressHash, slipLines, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import type { AlertInput } from '@/lib/flow/types'
import { KEYS, watch, type WatchDeps } from '@/lib/flow/watch'
import type { ShopifyClient } from '@/lib/shopify/client'
import { MAX_ID_PAGES, readFlowOrders, updatedOrderIds } from '@/lib/shopify/flow-orders'
import type { SlipStrip } from '@/lib/slips/types'

vi.mock('server-only', () => ({}))

// Invented orders and numbers. Ticks every 3 minutes from 13:30 IST (08:00Z).
const t = (minutes: number) => new Date(Date.parse('2026-12-07T08:00:00Z') + minutes * 60_000)
type Strip = SlipStrip
const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: '9000000001', financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: `Buyer ${n}`, phone: null, address1: `${n} Main St`, address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }],
  lines: [{ title: 'Ring', variantTitle: null, sku: 'RS101', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }],
  cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const row = (n: number, number = `X${n}`): WatchRow => ({ id: `row-${n}`, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number, addressKey: '' } }, held_at: null, address_key: addressHash(order(n)), lines: slipLines(order(n)) })
const hold = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: o.fulfillmentOrders.map(fo => ({ ...fo, status: 'ON_HOLD' })) })
const release = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: o.fulfillmentOrders.map(fo => ({ ...fo, status: 'OPEN' })) })

/** Shopify, the slip rows, B's queue and cancels, H's alerts and the state table, in memory, each keeping the
 * uniqueness its real table has: one waiting page per order and kind, one cancel per number, one alert per key. */
function world(orders: FlowOrder[], rows: WatchRow[], at = t(-60)) {
  const shop = new Map(orders.map(o => [o.id, { order: o, updatedAt: at.toISOString() }]))
  const slips = new Map(rows.map(r => [r.order_id, { ...r, settled_at: null as string | null }]))
  const pages = new Set<string>(), cancels: { number: string; reason: string }[] = [], alerts = new Map<string, AlertInput>()
  const state = new Map<string, string>(), events: { order: string; did: string[] }[] = [], reads = { sweeps: 0 }
  const copy = <T>(value: T): T => structuredClone(value)
  const fail = { queue: 0, read: 0 }
  const withRiders = (r: WatchRow): WatchRow => ({ ...copy(r), riders: [...slips.values()].filter(o => !o.settled_at && (o.strip as Strip).ridesOn?.order === r.order_number).map(o => ({ order_id: o.order_id, order_number: o.order_number, held_at: o.held_at })) })
  const deps: WatchDeps = {
    updatedSince: async since => { if (fail.read && fail.read--) throw new Error('Shopify did not answer.'); return [...shop.values()].filter(s => s.updatedAt >= since).map(s => s.order.id) },
    readOrders: async ids => ids.flatMap(id => (shop.has(id) ? [copy(shop.get(id)!.order)] : [])),
    rowsOf: async ids => ids.flatMap(id => { const r = slips.get(id); return r && !r.settled_at ? [withRiders(r)] : [] }),
    sweepRows: async () => { reads.sweeps++; return [...slips.values()].filter(r => !r.settled_at && liveNumbers(r.strip).length).map(withRiders) },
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
      if (cancels.some(c => c.number === input.number)) return 'already'
      const r = slips.get(input.orderId)!, tracking = r.strip.tracking!
      r.strip = { ...r.strip, tracking: { ...tracking, number: tracking.number === input.number ? '' : tracking.number, cancelled: [...(tracking.cancelled ?? []), input.number] } }
      cancels.push({ number: input.number, reason: input.reason }); return 'requested'
    },
    raiseAlert: async input => { if (!alerts.has(input.key)) alerts.set(input.key, input) },
  }
  const change = (n: number, at: Date, edit: (o: FlowOrder) => FlowOrder, touch = true) => { const s = shop.get(gid(n))!; s.order = edit(s.order); if (touch) s.updatedAt = at.toISOString() }
  return { deps, slips, pages, cancels, alerts, state, events, reads, fail, change }
}

describe('watch: the loop around react', () => {
  it('R4.1: a hold between ticks cancels the number once; a doubled tick, also two at once, changes nothing more', async () => {
    const w = world([order(9801), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    expect((await watch(t(3), w.deps)).changed).toBe(2)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.slips.get(gid(9801))!.strip.tracking).toMatchObject({ number: '', cancelled: ['X9801'] }) // no scan can send on it now
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString())
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['cancel', 'held'] }])
    await watch(t(3), w.deps)
    await Promise.all([watch(t(6), w.deps), watch(t(6), w.deps)])
    expect(w.cancels).toHaveLength(1)
    expect(w.events).toHaveLength(1)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString())
  })

  it('a missed tick and a failed tick heal: the cursor stays where the last good tick began, so the next tick reads the change', async () => {
    const w = world([order(9801), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    // The tick at t(3) never ran; the tick at t(6) fails at Shopify.
    w.fail.read = 1
    await expect(watch(t(6), w.deps)).rejects.toThrow('Shopify did not answer.')
    expect(w.state.get(KEYS.cursor)).toBe(t(0).toISOString())
    // An hour later the watcher runs again and reads from t(0) minus the overlap.
    await watch(t(60), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.state.get(KEYS.cursor)).toBe(t(60).toISOString())
    // A hold placed and lifted between two ticks leaves nothing to do: the order is not held now, so its number stays.
    w.change(9802, t(61), hold); w.change(9802, t(62), release)
    await watch(t(63), w.deps)
    expect(w.slips.get(gid(9802))!.strip.tracking!.number).toBe('X9802')
  })

  it('R4.5: a release queues one "Hold -> In progress" page; a failed queue keeps held_at and the cursor, and the next tick heals', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    await watch(t(3), w.deps)
    w.change(9801, t(4), release)
    w.fail.queue = 1
    const failed = await watch(t(6), w.deps)
    expect(failed.failed).toEqual([{ order: 'Qimati9801', error: 'database down' }])
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString())
    expect(w.state.get(KEYS.cursor)).toBe(t(3).toISOString())
    await watch(t(9), w.deps)
    expect([...w.pages]).toEqual(['9801:released'])
    expect(w.slips.get(gid(9801))!.held_at).toBeNull()
    await Promise.all([watch(t(12), w.deps), watch(t(12), w.deps)])
    expect([...w.pages]).toEqual(['9801:released'])
    expect(w.events.map(e => e.did)).toEqual([['cancel', 'held'], ['queue', 'held']])
  })

  it('the 30-minute sweep catches a hold that did not move the order\'s updatedAt; the 3-minute read does not sweep', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    expect(w.reads.sweeps).toBe(1)
    w.change(9801, t(1), hold, false) // the hold sits on the fulfilment order; updatedAt stays an hour old
    for (let m = 3; m < 30; m += 3) await watch(t(m), w.deps)
    expect(w.cancels).toEqual([])
    expect(w.reads.sweeps).toBe(1)
    const swept = await watch(t(30), w.deps)
    expect(swept.swept).toBe(1)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    // Held now with no live number: the next sweep does not even read it.
    await watch(t(60), w.deps)
    expect(w.reads.sweeps).toBe(3)
  })

  it('a first tick over rows printed before B went live (no address_key, no lines, no held_at) queues nothing', async () => {
    const old = (n: number, changes: Partial<WatchRow> = {}): WatchRow => ({ ...row(n), address_key: null, lines: null, ...changes })
    const moved = order(9801, { shippingAddress: { ...order(9801).shippingAddress!, zip: '110001' } })
    const edited = order(9802, { lines: [...order(9802).lines, { title: 'Anklet', variantTitle: null, sku: 'AK087', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })
    const needAddress = old(9803, { strip: { ...row(9803).strip, tracking: undefined, flags: ['Need Address'], carrier: undefined } })
    const w = world([moved, edited, order(9803), order(9804)], [old(9801), old(9802), needAddress, old(9804)], t(-5))
    const first = await watch(t(0), w.deps)
    expect(first.read).toBe(4)
    expect(first.changed).toBe(0)
    expect(w.pages.size).toBe(0)
    expect(w.cancels).toEqual([])
    expect(w.events).toEqual([])
  })

  it('R5.2: a cancelled order is cancelled, its pages dropped, the row settled and not read again', async () => {
    const w = world([order(9801)], [row(9801)])
    w.pages.add('9801:address')
    await watch(t(0), w.deps)
    w.change(9801, t(1), o => ({ ...o, cancelledAt: t(1).toISOString() }))
    await watch(t(3), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'cancelled' }])
    expect(w.pages.size).toBe(0)
    expect(w.slips.get(gid(9801))!.settled_at).toBe(t(3).toISOString())
    await watch(t(6), w.deps)
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['cancel', 'drop', 'settle'] }])
  })

  it('R5.2 (lead): a cancelled carrying order queues one club page for its oldest rider not held, also on doubled ticks', async () => {
    const rider = (n: number, held_at: string | null = null): WatchRow => ({ ...row(n), held_at, strip: { ...row(n).strip, tracking: undefined, ridesOn: { order: 9801, number: 'X9801', courier: 'DTDC' } } as Strip })
    const w = world([order(9801), order(9802), order(9803)], [row(9801), rider(9802, t(-30).toISOString()), rider(9803)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), o => ({ ...o, cancelledAt: t(1).toISOString() }))
    await watch(t(3), w.deps)
    await Promise.all([watch(t(6), w.deps), watch(t(6), w.deps)])
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'cancelled' }])
    expect([...w.pages]).toEqual(['9803:club'])
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['cancel', 'queue', 'settle'] }])
  })

  it('R6.3: fulfilments are compared from the first tick on: an old one only settles its row, a new mismatch alerts once', async () => {
    const sent = (number: string, at: Date) => (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f-${o.name}`, status: 'SUCCESS', createdAt: at.toISOString(), tracking: [{ company: 'DTDC', number }] }] })
    const w = world([sent('X1', t(-30))(order(9801)), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    expect(w.state.get(KEYS.since)).toBe(t(0).toISOString())
    expect(w.alerts.size).toBe(0)
    expect(w.slips.get(gid(9801))!.settled_at).toBe(t(0).toISOString())
    w.change(9802, t(1), sent('X1', t(1)))
    await Promise.all([watch(t(3), w.deps), watch(t(3), w.deps)])
    expect([...w.alerts.values()]).toEqual([{ kind: 'mismatch', key: 'mismatch:f-Qimati9802', headline: "Qimati9802 was fulfilled with X1; Loupe's number is X9802.", orders: [9802] }])
    expect(w.slips.get(gid(9802))!.settled_at).toBe(t(3).toISOString())
    expect(w.state.get(KEYS.since)).toBe(t(0).toISOString())
  })
})

describe('the watcher\'s Shopify reads', () => {
  const raw = (n: number, changes: Record<string, unknown> = {}) => ({
    id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', cancelledAt: null, closed: false, note: null, tags: [], email: null, phone: null,
    displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', currentTotalPriceSet: { shopMoney: { amount: '100.0' } }, customer: null,
    shippingAddress: { name: 'Buyer', phone: null, address1: '1 Main St', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India', countryCodeV2: 'IN' }, billingAddress: null,
    fulfillmentOrders: { nodes: [{ id: 'fo', status: 'CLOSED', fulfillmentHolds: [] }] },
    lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ title: 'Ring', variantTitle: null, sku: 'RS101', quantity: 1, unfulfilledQuantity: 0, requiresShipping: true, image: null }] },
    fulfillments: [{ id: 'gid://shopify/Fulfillment/1', status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', trackingInfo: [{ company: 'DTDC', number: 'X1' }] }], ...changes,
  })
  const client = (answer: (query: string, variables: Record<string, unknown>) => unknown) => {
    const graphql = vi.fn(async (query: string, variables: Record<string, unknown> = {}) => answer(query, variables))
    return { client: { graphql } as unknown as ShopifyClient, graphql }
  }

  it('finds changed orders by id alone, every status, from the second the cursor names, page after page', async () => {
    const pages = [{ nodes: [{ id: gid(1) }, { id: gid(2) }], pageInfo: { hasNextPage: true, endCursor: 'c1' } }, { nodes: [{ id: gid(2) }, { id: gid(3) }], pageInfo: { hasNextPage: false, endCursor: null } }]
    const { client: c, graphql } = client((_, variables) => ({ orders: pages[variables.after ? 1 : 0] }))
    expect(await updatedOrderIds(c, '2026-12-07T07:50:00.123Z')).toEqual([gid(1), gid(2), gid(3)])
    expect(graphql.mock.calls[0][1]).toEqual({ query: "updated_at:>='2026-12-07T07:50:00Z'", after: null })
    expect(graphql.mock.calls[0][0]).toMatch(/sortKey: UPDATED_AT/)
    expect(graphql.mock.calls[0][0]).not.toMatch(/status:/)
  })

  it('stops red rather than read a window past its page cap', async () => {
    const { client: c, graphql } = client(() => ({ orders: { nodes: [{ id: gid(1) }], pageInfo: { hasNextPage: true, endCursor: 'more' } } }))
    await expect(updatedOrderIds(c, '2026-12-07T07:50:00Z')).rejects.toThrow(`More than ${MAX_ID_PAGES * 250} orders changed`)
    expect(graphql).toHaveBeenCalledTimes(MAX_ID_PAGES)
  })

  it('reads orders by id with the slips\' fragment plus cancelled, archived and fulfilments; a missing order is left out', async () => {
    const { client: c, graphql } = client((query, variables) => ({ nodes: (variables.ids as string[]).map(id => (id === gid(2) ? null : raw(Number(id.split('/').pop()), id === gid(3) ? { cancelledAt: '2026-12-07T09:00:00Z', closed: true } : {}))) }))
    const ids = Array.from({ length: 30 }, (_, i) => gid(i + 1))
    const orders = await readFlowOrders(c, ids)
    expect(graphql).toHaveBeenCalledTimes(2) // 25 a call
    expect(graphql.mock.calls[0][0]).toContain('closed fulfillments(first: 10) { id status createdAt trackingInfo { company number } }')
    expect(orders).toHaveLength(29)
    const one = orders[0]
    expect(one.fulfillments).toEqual([{ id: 'gid://shopify/Fulfillment/1', status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', tracking: [{ company: 'DTDC', number: 'X1' }] }])
    expect(one.shippingAddress?.countryCode).toBe('IN')
    expect(orders.find(o => o.id === gid(3))).toMatchObject({ cancelledAt: '2026-12-07T09:00:00Z', closed: true })
  })
})
