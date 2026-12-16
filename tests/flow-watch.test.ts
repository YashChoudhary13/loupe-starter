import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { liveNumbers } from '@/lib/flow/numbers'
import { addressHash, slipLines, type FlowOrder, type WatchRow } from '@/lib/flow/react'
import type { Picked } from '@/lib/couriers/proof'
import type { CancelInput } from '@/lib/flow/cancels'
import type { AlertInput } from '@/lib/flow/types'
import { KEYS, watch, type WatchDeps } from '@/lib/flow/watch'
import type { ShopifyClient } from '@/lib/shopify/client'
import { MAX_ID_PAGES, readFlowOrders, updatedOrderIds } from '@/lib/shopify/flow-orders'
import type { SlipStrip } from '@/lib/slips/types'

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
const hold = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: o.fulfillmentOrders.map(fo => ({ ...fo, status: 'ON_HOLD' })) })
const release = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: o.fulfillmentOrders.map(fo => ({ ...fo, status: 'OPEN' })) })
const cancel = (o: FlowOrder): FlowOrder => ({ ...o, cancelledAt: '2026-12-07T08:00:00Z' })
const move = (o: FlowOrder): FlowOrder => ({ ...o, shippingAddress: { ...o.shippingAddress!, zip: '110001' } })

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
  /** D215 (defect 1b): P3's answers by number; every number asked; the numbers kept as picked up (a `picked_up` cancel row). */
  const proof = { answers: new Map<string, Picked>(), asked: [] as string[], kept: new Set<string>() }
  /** D215 seam C: numbers whose cancel requestCancel holds back. */
  const late = new Map<string, 'morning' | 'unread' | 'kept'>(), asked: CancelInput[] = []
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
      asked.push(input)
      if (late.has(input.number)) return late.get(input.number)!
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
    proof: {
      read: async (_courier, numbers) => { proof.asked.push(...numbers); return new Map(numbers.map(n => [n, proof.answers.get(n) ?? { state: 'unknown', why: 'not read' }])) },
      kept: async (_courier, number) => proof.kept.has(number),
      keep: async input => { proof.kept.add(input.number) },
    },
  }
  const change = (n: number, at: Date, edit: (o: FlowOrder) => FlowOrder, touch = true) => { const s = shop.get(gid(n))!; s.order = edit(s.order); if (touch) s.updatedAt = at.toISOString() }
  /** What B does when it prints a page: the page leaves the queue, held_at is cleared, a new number may be booked. */
  const printPage = (n: number, kind: string, patch: Partial<WatchRow> = {}, at = t(0)) => { pages.delete(`${n}:${kind}`); printed.set(gid(n), at.toISOString()); Object.assign(slips.get(gid(n))!, { held_at: null }, patch) }
  return { deps, slips, pages, cancels, alerts, state, events, reads, fail, lease, print, change, printPage, proof, late, asked }
}

describe('watch: the loop around react', () => {
  it('R4.1: a hold between ticks cancels the number once; a doubled tick changes nothing more, and two at once run one at a time', async () => {
    const w = world([order(9801), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    expect((await watch(t(3), w.deps)).changed).toBe(2)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.slips.get(gid(9801))!.strip.tracking).toMatchObject({ number: '', cancelled: ['X9801'] }) // no scan can send on it now
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString())
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['cancel', 'held'] }])
    await watch(t(3), w.deps)
    const both = await Promise.all([watch(t(6), w.deps), watch(t(6), w.deps)])
    expect(both.filter(o => o.skipped)).toHaveLength(1)
    expect(w.cancels).toHaveLength(1)
    expect(w.events).toHaveLength(1)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString())
  })

  it('one tick at a time: a tick that died keeps the lease until it runs out, then the next tick runs', async () => {
    const w = world([order(9801)], [row(9801)])
    Object.assign(w.lease, { token: 'dead', until: t(10).toISOString() })
    expect((await watch(t(3), w.deps)).skipped).toBe(true)
    expect(w.state.get(KEYS.cursor)).toBeUndefined()
    expect((await watch(t(12), w.deps)).skipped).toBeUndefined()
    expect(w.state.get(KEYS.cursor)).toBe(t(12).toISOString())
    expect(w.lease.until).toBe('') // freed when done
  })

  it('a tick near the end of its lease stops taking batches and frees it; the next tick goes on from state', async () => {
    const w = world(Array.from({ length: 60 }, (_, i) => order(9801 + i)), Array.from({ length: 60 }, (_, i) => row(9801 + i)))
    await watch(t(0), w.deps)
    for (let i = 0; i < 60; i++) w.change(9801 + i, t(1), hold)
    let wall = 0
    const slow = await watch(t(3), w.deps, { clock: () => (wall += 3 * 60_000) }) // each batch looks 3 minutes long
    expect(slow.failed).toEqual([{ order: 'the rest of this tick', error: 'The tick ran out of its turn; the next tick goes on.' }])
    expect(w.cancels.length).toBeGreaterThan(0)
    expect(w.cancels.length).toBeLessThan(60)
    expect(w.state.get(KEYS.cursor)).toBe(t(0).toISOString())
    expect(w.lease.until).toBe('')
    await watch(t(6), w.deps)
    expect(w.cancels).toHaveLength(60)
  })

  it('a missed tick and a failed tick heal: the cursor stays where the last good tick began, so the next tick reads the change', async () => {
    const w = world([order(9801), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    // The tick at t(3) never ran; the tick at t(6) fails at Shopify. It says so, and keeps the cursor.
    w.fail.read = 1
    expect((await watch(t(6), w.deps)).failed).toEqual([{ order: 'changed orders', error: 'Shopify did not answer.' }])
    expect(w.state.get(KEYS.cursor)).toBe(t(0).toISOString())
    expect(w.lease.until).toBe('') // a failed tick frees its turn too
    // An hour later the watcher runs again and reads from t(0) minus the overlap.
    await watch(t(60), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.state.get(KEYS.cursor)).toBe(t(60).toISOString())
    // A hold placed and lifted between two ticks leaves nothing to do: the order is not held now, so its number stays.
    w.change(9802, t(61), hold); w.change(9802, t(62), release)
    await watch(t(63), w.deps)
    expect(w.slips.get(gid(9802))!.strip.tracking!.number).toBe('X9802')
  })

  it('R4.5: a release queues one "Hold -> In progress" page; a failed queue holds the cursor and the next tick heals', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    await watch(t(3), w.deps)
    w.change(9801, t(4), release)
    w.fail.queue = 1
    const failed = await watch(t(6), w.deps)
    expect(failed.failed).toEqual([{ order: 'Qimati9801', error: 'database down' }])
    expect(w.state.get(KEYS.cursor)).toBe(t(3).toISOString())
    await watch(t(9), w.deps)
    expect([...w.pages]).toEqual(['9801:released'])
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(3).toISOString()) // B clears it when the page prints
    await watch(t(12), w.deps)
    expect([...w.pages]).toEqual(['9801:released'])
    w.printPage(9801, 'released', { strip: { ...row(9801).strip, tracking: { number: 'X5555', addressKey: '', cancelled: ['X9801'] } } })
    await watch(t(15), w.deps)
    expect(w.pages.size).toBe(0)
    expect(w.events.map(e => e.did)).toEqual([['cancel', 'held'], ['queue']])
  })

  it('R4.5, R5.1: held to change the address, the address edited, then released prints one first page only (review-e P1)', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold)
    await watch(t(3), w.deps)
    w.change(9801, t(4), o => move(o))
    await watch(t(6), w.deps)
    w.change(9801, t(7), release)
    for (let m = 9; m <= 30; m += 3) await watch(t(m), w.deps) // the evening: nothing prints until morning
    expect([...w.pages]).toEqual(['9801:released'])
    w.printPage(9801, 'released', { address_key: addressHash(move(order(9801))), strip: { ...row(9801).strip, tracking: { number: 'X5555', addressKey: '', cancelled: ['X9801'] } } })
    await watch(t(33), w.deps)
    expect(w.pages.size).toBe(0)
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

  it('the sweep still runs when the read of changed orders fails: the backstop does not fall with it (review-e S1)', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold, false)
    w.fail.read = 1
    const tick = await watch(t(30), w.deps)
    expect(tick.failed).toEqual([{ order: 'changed orders', error: 'Shopify did not answer.' }])
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.state.get(KEYS.cursor)).toBe(t(0).toISOString())
  })

  it('R4.8: the sweep reads the rows of the last two window days, so a hold on a parcel with no number is seen (review-e S4)', async () => {
    const dSlip = (n: number, day: string) => row(n, '', { window_day: day, strip: { ...row(n).strip, tracking: undefined } })
    const w = world([order(9801), order(9802)], [dSlip(9801, '2026-12-07'), dSlip(9802, '2026-12-05')])
    w.print.at = null // the office is closed
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold, false); w.change(9802, t(1), hold, false)
    await watch(t(30), w.deps)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(30).toISOString())
    expect([...w.alerts.keys()]).toEqual(['hold_after_cutoff:9801:2026-12-07'])
    expect(w.slips.get(gid(9802))!.held_at).toBeNull() // an older window: its parcel has gone or is on the hold list
  })

  it('R4.8: an older window\'s order released and printed today (D tracking, no number) is swept too (review-e S4 edge)', async () => {
    const old = row(9801, '', { window_day: '2026-12-01', mark: 'HOLD', held_at: t(-500).toISOString(), strip: { ...row(9801).strip, tracking: undefined } })
    const w = world([hold(order(9801))], [old])
    w.print.at = null
    await watch(t(0), w.deps)
    w.change(9801, t(1), release)
    await watch(t(3), w.deps)
    w.printPage(9801, 'released', {}, t(4)) // B prints "Hold -> In progress"; a D-series slip still has no number
    w.change(9801, t(5), hold, false) // held again; updatedAt does not move
    await watch(t(30), w.deps)
    expect([...w.alerts.keys()]).toEqual(['hold_after_cutoff:9801:2026-12-07'])
  })

  it('a swept row that failed is swept again on the next tick, not 30 minutes later (review-e P5)', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), hold, false)
    w.fail.cancel = 1
    expect((await watch(t(30), w.deps)).failed).toHaveLength(1)
    await watch(t(33), w.deps)
    expect(w.reads.sweeps).toBe(3)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
  })

  it('a first tick over rows printed before B went live (no address_key, no lines, no held_at) queues nothing', async () => {
    const old = (n: number, changes: Partial<WatchRow> = {}): WatchRow => ({ ...row(n), address_key: null, lines: null, ...changes })
    const edited = order(9802, { lines: [...order(9802).lines, { title: 'Anklet', variantTitle: null, sku: 'AK087', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })
    const needAddress = old(9803, { strip: { ...row(9803).strip, tracking: undefined, flags: ['Need Address'], carrier: undefined } })
    const w = world([move(order(9801)), edited, order(9803), order(9804)], [old(9801), old(9802), needAddress, old(9804)], t(-5))
    const first = await watch(t(0), w.deps)
    expect(first.read).toBe(4)
    expect(first.changed).toBe(0)
    expect(w.pages.size).toBe(0)
    expect(w.cancels).toEqual([])
    expect(w.events).toEqual([])
  })

  it('rows printed as HOLD before go-live: once, the ones still held get their print time as held_at, so their release prints (lead, D195)', async () => {
    const heldSlip = (n: number) => row(n, '', { mark: 'HOLD', strip: { ...row(n).strip, tracking: undefined } })
    const w = world([hold(order(9801)), order(9802), hold(order(9803))], [heldSlip(9801), heldSlip(9802), { ...heldSlip(9803), mark: 'CLUB + HOLD' }])
    w.print.at = null // the office is closed: still no alert from this step
    await watch(t(0), w.deps)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(-120).toISOString())
    expect(w.slips.get(gid(9803))!.held_at).toBe(t(-120).toISOString())
    expect(w.slips.get(gid(9802))!.held_at).toBeNull() // released long ago: left alone, no page
    expect(w.state.get(KEYS.holds)).toBe(t(0).toISOString())
    expect(w.cancels).toEqual([])
    expect(w.alerts.size).toBe(0)
    expect(w.pages.size).toBe(0)
    w.change(9801, t(1), release)
    await watch(t(3), w.deps)
    expect([...w.pages]).toEqual(['9801:released'])
    // Once only: a HOLD row that loses held_at later (B printed its release) is never marked from its print time again.
    w.printPage(9801, 'released'); w.change(9801, t(4), hold)
    await watch(t(6), w.deps)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(6).toISOString())
  })

  it('an old HOLD row whose one-time mark fails is left out of that tick, never taken for a new hold (review-e)', async () => {
    const w = world([hold(order(9801))], [row(9801, '', { mark: 'HOLD', strip: { ...row(9801).strip, tracking: undefined } })], t(-5))
    w.print.at = null // the office is closed: a wrong alert would go out
    const saveRow = w.deps.saveRow
    let once = true
    w.deps.saveRow = async (id, patch) => { if (once) { once = false; throw new Error('database down') } return saveRow(id, patch) }
    const first = await watch(t(0), w.deps)
    expect(first.failed).toEqual([{ order: 'Qimati9801', error: 'database down' }])
    expect(w.alerts.size).toBe(0)
    expect(w.slips.get(gid(9801))!.held_at).toBeNull()
    expect(w.state.get(KEYS.holds)).toBeUndefined()
    await watch(t(3), w.deps)
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(-120).toISOString())
    expect(w.alerts.size).toBe(0)
  })

  it('a one-time pass cut short by the lease clock is not stamped done; the next tick finishes it (review-e)', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(9801 + i, '', { mark: 'HOLD', strip: { ...row(9801).strip, tracking: undefined } }))
    const w = world(rows.map(r => hold(order(r.order_number))), rows)
    let calls = 0
    await watch(t(0), w.deps, { clock: () => (calls++ < 2 ? 0 : 9 * 60_000) }) // past the stop line after the first batch
    expect(w.state.get(KEYS.holds)).toBeUndefined()
    expect([...w.slips.values()].filter(r => r.held_at).length).toBe(25)
    await watch(t(3), w.deps)
    expect(w.state.get(KEYS.holds)).toBe(t(3).toISOString())
    expect([...w.slips.values()].every(r => r.held_at === t(-120).toISOString())).toBe(true)
  })

  it('H\'s answer: an alert that could not be stored stops the order before held_at or settled_at, and the next tick raises it', async () => {
    const sent = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f-${o.name}`, status: 'SUCCESS', createdAt: t(1).toISOString(), tracking: [{ company: 'DTDC', number: 'X1' }] }] })
    const w = world([order(9801), order(9802)], [row(9801), row(9802)])
    await watch(t(0), w.deps)
    w.print.at = null // the office is closed: a new hold alerts
    w.change(9801, t(1), hold); w.change(9802, t(1), sent)
    w.fail.alert = 2
    const first = await watch(t(3), w.deps)
    expect(first.failed.map(f => f.order).sort()).toEqual(['Qimati9801', 'Qimati9802'])
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }]) // the number goes first, whatever the alert does
    expect(w.slips.get(gid(9801))!.held_at).toBeNull()
    expect(w.slips.get(gid(9802))!.settled_at).toBeNull()
    expect(w.state.get(KEYS.cursor)).toBe(t(0).toISOString())
    await watch(t(6), w.deps)
    expect([...w.alerts.keys()].sort()).toEqual(['hold_after_cutoff:9801:2026-12-07', 'mismatch:f-Qimati9802'])
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(6).toISOString())
    expect(w.slips.get(gid(9802))!.settled_at).toBe(t(6).toISOString())
  })

  it('H\'s answer: an alert already raised is no change and writes no event (a part fulfilment compared on every tick)', async () => {
    const part = (o: FlowOrder): FlowOrder => ({ ...o, fulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: [{ id: 'f-part', status: 'SUCCESS', createdAt: t(1).toISOString(), tracking: [{ company: 'DTDC', number: 'X1' }] }] })
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.change(9801, t(1), part)
    expect((await watch(t(3), w.deps)).changed).toBe(1)
    const again = await watch(t(6), w.deps)
    expect(again.changed).toBe(0)
    expect(again.failed).toEqual([])
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['alert'] }])
  })

  it('R5.2: a cancelled order is cancelled, its pages dropped, the row settled and not read again', async () => {
    const w = world([order(9801)], [row(9801)])
    w.pages.add('9801:address')
    await watch(t(0), w.deps)
    w.change(9801, t(1), cancel)
    await watch(t(3), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'cancelled' }])
    expect(w.pages.size).toBe(0)
    expect(w.slips.get(gid(9801))!.settled_at).toBe(t(3).toISOString())
    await watch(t(6), w.deps)
    expect(w.events).toEqual([{ order: 'Qimati9801', did: ['cancel', 'drop', 'settle'] }])
  })

  it('R5.2 (lead): a cancelled carrying order hands its parcel on once, also when its oldest rider is cancelled in the same gap (review-e R1)', async () => {
    const w = world([order(9801), order(9802), order(9803), order(9804)], [row(9801), riding(9802, 9801), riding(9803, 9801, { held_at: t(-30).toISOString() }), riding(9804, 9801)])
    w.change(9803, t(-30), hold)
    await watch(t(0), w.deps)
    w.change(9801, t(1), cancel); w.change(9802, t(1), cancel)
    await watch(t(3), w.deps)
    await watch(t(6), w.deps)
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'cancelled' }])
    expect([...w.pages]).toEqual(['9804:club'])
    expect(w.slips.get(gid(9801))!.settled_at).toBeNull() // a rider still rides on it
    // B prints it: 9804 gets its own number and 9803 (held) now rides on 9804. The carrying row then settles.
    w.printPage(9804, 'club', { strip: { ...row(9804).strip } })
    w.slips.get(gid(9803))!.strip = { ...w.slips.get(gid(9803))!.strip, ridesOn: { order: 9804, number: 'X9804', courier: 'DTDC' } }
    await watch(t(9), w.deps)
    expect(w.slips.get(gid(9801))!.settled_at).toBe(t(9).toISOString())
    expect(w.pages.size).toBe(0)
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

describe('D215: the late-hold guard in the loop', () => {
  // The slip printed at 11:30 IST, its page booking X9801 (`booked`, as the watcher reads it with AUTO_FULFIL on); t(195) is
  // 16:45 IST, t(1169) 08:59 IST and t(1200) 09:30 IST the next day.
  const booked = { booked: { X9801: t(-120).toISOString() } }
  const run = async (autoFulfil: string) => {
    vi.stubEnv('AUTO_FULFIL', autoFulfil)
    try {
      const w = world([order(9801)], [row(9801, 'X9801', booked)])
      w.proof.answers.set('X9801', { state: 'unproven' }) // DTDC never scanned it (defect 1b: asked first)
      await watch(t(0), w.deps)
      w.change(9801, t(190), hold)
      const seen = [...(await watch(t(195), w.deps)).failed, ...w.cancels]
      await watch(t(1169), w.deps)
      const night = [...w.cancels]
      await watch(t(1200), w.deps)
      return { w, seen, night }
    } finally { vi.unstubAllEnvs() }
  }
  it('AUTO_FULFIL=on: a hold seen at 16:45 keeps its number overnight; the sweep cancels it from 09:00 the next morning, the courier not having it', async () => {
    const { w, seen, night } = await run(' on ') // serverEnv.autoFulfil trims it
    expect([seen, night]).toEqual([[], []])
    expect([...w.alerts.values()].map(alert => alert.headline)).toEqual(['Qimati9801 was put on hold after 3:00 pm.'])
    expect(w.slips.get(gid(9801))!.held_at).toBe(t(195).toISOString())
    expect(w.cancels).toEqual([{ number: 'X9801', reason: 'hold' }])
  })
  it('off: the same hold cancels at once, as today', async () => {
    const { w, seen } = await run('')
    expect(seen).toEqual([{ number: 'X9801', reason: 'hold' }])
    expect(w.cancels).toHaveLength(1)
  })
  it('review, defect 2, round 4: held again after a release printed at 17:00 with a new number: that number waits too, told under its own key', async () => {
    vi.stubEnv('AUTO_FULFIL', ' on ')
    try {
      const w = world([order(9801)], [row(9801, 'X9801', booked)])
      w.print.at = null // the office is closed for the evening
      await watch(t(0), w.deps)
      w.change(9801, t(186), hold); await watch(t(189), w.deps) // 16:39: late, X9801 waits
      w.change(9801, t(192), release); await watch(t(195), w.deps) // 16:45: lifted, the released page is queued
      // 17:00: the button prints the released page: X9801 cancelled at print, X9810 booked by that page, held_at cleared.
      w.printPage(9801, 'released', { strip: { ...row(9801).strip, tracking: { number: 'X9810', addressKey: '', cancelled: ['X9801'] } }, booked: { X9810: t(210).toISOString() } }, t(210))
      w.change(9801, t(219), hold); await watch(t(222), w.deps) // 17:12: held again
      expect(w.cancels).toEqual([])
      expect([...w.alerts.keys()]).toEqual(['hold_after_cutoff:9801:2026-12-08:X9801', 'hold_after_cutoff:9801:2026-12-08:X9810'])
    } finally { vi.unstubAllEnvs() }
  })
})

describe('D215 review, defect 1b: when a late hold\'s wait ends, the courier is asked before its number is cancelled', () => {
  // The slip printed at 11:30 IST; held at 16:45 (t(195)); the wait ends at 09:00 the next day; the sweep reads it at 09:30 (t(1200)).
  const late = async (answer: Picked | null, autoFulfil = ' on ') => {
    vi.stubEnv('AUTO_FULFIL', autoFulfil)
    try {
      const w = world([order(9801)], [row(9801, 'X9801', { booked: { X9801: t(-120).toISOString() } })])
      if (answer) w.proof.answers.set('X9801', answer)
      await watch(t(0), w.deps)
      w.change(9801, t(190), hold); await watch(t(195), w.deps)
      await watch(t(1200), w.deps)
      return w
    } finally { vi.unstubAllEnvs() }
  }
  it('proven: not cancelled; kept as picked up; the owner and the team are told, once; the next sweep asks nobody', async () => {
    const at = Date.parse('2026-12-07T11:40:00Z'), w = await late({ state: 'proven', at, by: 'pickup_completed' }) // 17:10 IST
    expect([w.cancels, w.proof.asked, [...w.proof.kept]]).toEqual([[], ['X9801'], ['X9801']])
    expect(w.alerts.get('picked_up_while_cancelling:DTDC:X9801')).toEqual({ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:X9801',
      headline: 'Qimati9801 was put on hold after the pickup time, but DTDC has the parcel (pickup_completed, 5:10 pm on 7 Dec).', lines: ['Its number X9801 is not cancelled.', 'Ask the owner.'], orders: [9801] })
    vi.stubEnv('AUTO_FULFIL', 'on')
    try { await watch(t(1240), w.deps) } finally { vi.unstubAllEnvs() } // the next sweep
    expect([w.cancels, w.proof.asked, w.slips.get(gid(9801))!.strip.tracking!.number]).toEqual([[], ['X9801'], 'X9801']) // still live for P3
  })
  it('unknown (not read, an unknown event): not cancelled, asked again at the next sweep; "could not be read" once a day', async () => {
    const w = await late({ state: 'unknown', why: 'an event Loupe does not know: lost_in_hub' })
    expect([w.cancels, w.proof.asked]).toEqual([[], ['X9801']])
    expect(w.alerts.get('cancel_failed:DTDC:X9801:unread:2026-12-08')).toEqual({ kind: 'cancel_failed', key: 'cancel_failed:DTDC:X9801:unread:2026-12-08',
      headline: 'Qimati9801\'s DTDC number X9801 is not cancelled: DTDC could not be read (an event Loupe does not know: lost_in_hub).',
      lines: ['It was put on hold after the pickup time. Loupe asks DTDC again at the next sweep, every 30 minutes.'], orders: [9801], team: true }) // re-check 4: owner and team, as lateChange's
    vi.stubEnv('AUTO_FULFIL', 'on')
    try { await watch(t(1240), w.deps) } finally { vi.unstubAllEnvs() }
    expect([w.cancels, w.proof.asked, w.alerts.size]).toEqual([[], ['X9801', 'X9801'], 2]) // the hold's alert and one "could not be read"
  })
  it('unproven: cancelled as today, after one read', async () => {
    const w = await late({ state: 'unproven' })
    expect([w.cancels, w.proof.asked, [...w.proof.kept]]).toEqual([[{ number: 'X9801', reason: 'hold' }], ['X9801'], []])
  })
  it('switch not on: the courier is never asked; the hold cancels at once, as before', async () => {
    for (const value of ['', 'off', 'shadow']) {
      const w = await late({ state: 'proven', at: 0, by: 'pickup_completed' }, value)
      expect([w.cancels, w.proof.asked]).toEqual([[{ number: 'X9801', reason: 'hold' }], []])
    }
  })
})

describe('D215 seam C: an order cancelled in Shopify after the pickup keeps its row watched while its cancel waits', () => {
  it('not settled while requestCancel holds the number back; cancelled and settled once it goes', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.late.set('X9801', 'morning')
    w.change(9801, t(1), cancel)
    await watch(t(3), w.deps)
    expect([w.cancels, w.slips.get(gid(9801))!.settled_at]).toEqual([[], null])
    w.late.delete('X9801')
    await watch(t(40), w.deps) // the sweep reads it again
    expect([w.cancels, w.slips.get(gid(9801))!.settled_at]).toEqual([[{ number: 'X9801', reason: 'cancelled' }], t(40).toISOString()])
  })
})

describe('D215 re-check 4, defect 1: a carrier whose cancel did not go keeps its riders on it', () => {
  const parcel = async (answer: 'morning' | 'kept', change: (o: FlowOrder) => FlowOrder) => {
    const w = world([order(9801), order(9802)], [row(9801), riding(9802, 9801)])
    await watch(t(0), w.deps)
    w.late.set('X9801', answer); w.change(9801, t(1), change)
    await watch(t(3), w.deps)
    return w
  }
  it('cancelled in Shopify at night: no page for its rider until the cancel goes; then the rider\'s page follows, as today', async () => {
    const w = await parcel('morning', cancel)
    expect([[...w.pages], w.cancels]).toEqual([[], []])
    w.late.delete('X9801'); await watch(t(40), w.deps)
    expect([[...w.pages], w.cancels]).toEqual([['9802:club'], [{ number: 'X9801', reason: 'cancelled' }]])
  })
  it('its address changed at night: its own page is queued (it waits at print), its rider\'s is not', async () => {
    expect([...(await parcel('morning', move)).pages]).toEqual(['9801:address'])
  })
  it('kept (the courier has it): no rider page, then or later; the watcher names the rider for the kept-number alert', async () => {
    const w = await parcel('kept', cancel)
    await watch(t(40), w.deps)
    expect([[...w.pages], w.cancels, w.asked.map(input => input.riders)]).toEqual([[], [], [[9802], [9802]]])
  })
  it('kept with no rider: the row settles, as before (Loupe can do nothing more; the owner was told)', async () => {
    const w = world([order(9801)], [row(9801)])
    await watch(t(0), w.deps)
    w.late.set('X9801', 'kept'); w.change(9801, t(1), cancel)
    await watch(t(3), w.deps)
    expect([w.cancels, w.slips.get(gid(9801))!.settled_at]).toEqual([[], t(3).toISOString()])
  })
})

describe('D215 seam B: at the 09:00 read, a parcel of two boxes is decided as one order', () => {
  const boxes = async (first: Picked, second: Picked) => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    try {
      const w = world([order(9801)], [row(9801, 'X9801', { strip: { ...row(9801).strip, tracking: { number: 'X9801', addressKey: '', boxes: [{ number: 'X9802' }] } }, booked: { X9801: t(-120).toISOString(), X9802: t(-120).toISOString() } })])
      w.proof.answers.set('X9801', first); w.proof.answers.set('X9802', second)
      await watch(t(0), w.deps)
      w.change(9801, t(190), hold); await watch(t(195), w.deps) // 16:45: late, both boxes wait
      await watch(t(1200), w.deps) // 09:30 the next day: asked
      return w
    } finally { vi.unstubAllEnvs() }
  }
  const proven: Picked = { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }
  it('one box with the courier, one not: both kept, nothing cancelled; the owner and the team are asked to look', async () => {
    const w = await boxes(proven, { state: 'unproven' })
    expect([w.cancels, [...w.proof.kept].sort(), w.proof.asked]).toEqual([[], ['X9801', 'X9802'], ['X9801', 'X9802']])
    expect(w.alerts.get('picked_up_while_cancelling:DTDC:X9801:mixed')).toEqual({ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:X9801:mixed',
      headline: 'Qimati9801 was put on hold after the pickup time: one box is with the courier, one is not.', lines: ['DTDC has X9801; not X9802.', 'Nothing is cancelled. Ask the owner.'], orders: [9801] })
  })
  it('both with the courier: both kept, one alert naming both', async () => {
    const w = await boxes(proven, proven)
    expect([w.cancels, [...w.proof.kept].sort()]).toEqual([[], ['X9801', 'X9802']])
    expect(w.alerts.get('picked_up_while_cancelling:DTDC:X9801')?.lines).toEqual(['Its numbers X9801, X9802 are not cancelled.', 'Ask the owner.'])
  })
  it('neither: both cancelled; one not read: nothing cancelled or kept, asked again', async () => {
    expect((await boxes({ state: 'unproven' }, { state: 'unproven' })).cancels).toEqual([{ number: 'X9801', reason: 'hold' }, { number: 'X9802', reason: 'hold' }])
    const unread = await boxes(proven, { state: 'unknown', why: 'not read' })
    expect([unread.cancels, [...unread.proof.kept], unread.alerts.get('cancel_failed:DTDC:X9801:unread:2026-12-08')?.team]).toEqual([[], [], true]) // owner and team (re-check 4)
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

/** Proofs on the local twin's Postgres and PostgREST (D195), skipped anywhere else: run inside the twin's sandbox with
 * its app.env (fake keys, everything on this Mac). Invented orders 99801+ under the twin's shop; B's SQL is real. */
describe.skipIf(process.env.LOUPE_ENV !== 'twin')('on the twin: the watcher\'s reads and writes in Supabase', () => {
  const id = (n: number) => `gid://shopify/Order/99000${n}`
  let db: ReturnType<typeof import('@/lib/supabase/server').supabaseServer>, shop: string, batch: string, deps: WatchDeps
  const alerts: AlertInput[] = []
  const strip = (changes: Record<string, unknown> = {}) => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: '', addressKey: '' }, ...changes })
  const insert = async (rows: Record<string, unknown>[]) => {
    const { error } = await db.from('slip_prints').insert(rows.map(r => ({ batch_id: batch, shop_domain: shop, order_name: `Qimati${r.order_number}`, order_id: id(r.order_number as number), mark: 'PACK', strip: strip(), ...r })))
    if (error) throw new Error(error.message)
  }
  const mine = (rows: readonly { order_number: number }[]) => rows.map(r => r.order_number).filter(n => n >= 99800).sort((a, b) => a - b)
  const cleanup = async () => {
    await db.from('slip_pages').delete().eq('shop_domain', shop).gte('order_number', 99800)
    await db.from('number_cancels').delete().eq('shop_domain', shop).gte('order_number', 99800)
    await db.from('slip_prints').delete().eq('shop_domain', shop).gte('order_number', 99800)
    await db.from('order_flow_state').delete().eq('shop_domain', shop).like('key', 'watch:%')
  }

  beforeAll(async () => {
    const { supabaseServer } = await import('@/lib/supabase/server')
    const { ShopifyClient } = await import('@/lib/shopify/client')
    const { supabaseWatchDeps } = await import('@/lib/flow/watch')
    db = supabaseServer()
    const client = new ShopifyClient()
    shop = client.config.storeDomain
    await cleanup()
    const { data, error } = await db.from('slip_batches').insert({ shop_domain: shop, printed_by: 'flow-e twin proof', printed_at: new Date().toISOString() }).select('id').single()
    if (error || !data) throw new Error(error?.message ?? 'no batch')
    batch = data.id as string
    deps = supabaseWatchDeps(client, async input => { alerts.push(input); return 'raised' })
  })
  afterAll(async () => { await cleanup(); await db.from('slip_batches').delete().eq('id', batch) })

  it('stamps round-trip; the lease lets one tick in, keeps the next out, and frees or runs out', async () => {
    expect(await deps.stamp(KEYS.cursor)).toBeNull()
    await deps.setStamp(KEYS.cursor, '2026-12-07T08:00:00.000Z')
    await deps.setStamp(KEYS.cursor, '2026-12-07T08:03:00.000Z')
    expect(await deps.stamp(KEYS.cursor)).toBe('2026-12-07T08:03:00.000Z')
    const now = new Date().toISOString(), until = new Date(Date.now() + 600_000).toISOString()
    expect(await deps.claim('11111111-1111-4111-8111-111111111111', now, until)).toBe(true)
    expect(await deps.claim('22222222-2222-4222-8222-222222222222', now, until)).toBe(false)
    const both = await Promise.all([deps.claim('33333333-3333-4333-8333-333333333333', now, until), deps.claim('44444444-4444-4444-8444-444444444444', now, until)])
    expect(both).toEqual([false, false])
    await deps.free('22222222-2222-4222-8222-222222222222') // not the holder: changes nothing
    expect(await deps.claim('55555555-5555-4555-8555-555555555555', now, until)).toBe(false)
    await deps.free('11111111-1111-4111-8111-111111111111')
    const race = await Promise.all([deps.claim('66666666-6666-4666-8666-666666666666', now, until), deps.claim('77777777-7777-4777-8777-777777777777', now, until)])
    expect(race.filter(Boolean)).toHaveLength(1) // two at once: exactly one wins
    // A lease that ran out (a dead tick) is taken by the next.
    expect(await deps.claim('88888888-8888-4888-8888-888888888888', new Date(Date.now() + 700_000).toISOString(), new Date(Date.now() + 1_300_000).toISOString())).toBe(true)
    await deps.free('88888888-8888-4888-8888-888888888888')
  })

  it('reads rows with their riders (settled ones too) and a rider\'s carrying slip\'s cancelled numbers; the sweep finds every kind', async () => {
    const today = '2026-12-07', old = '2026-12-01'
    await insert([
      { order_number: 99801, strip: strip({ tracking: { number: 'X99801', addressKey: '', cancelled: ['X99000'] } }), window_day: old },
      { order_number: 99802, strip: strip({ tracking: undefined, ridesOn: { order: 99801, number: 'X99801', courier: 'DTDC' } }), window_day: old },
      { order_number: 99803, strip: strip({ tracking: undefined, ridesOn: { order: 99801, number: 'X99801', courier: 'DTDC' } }), settled_at: new Date().toISOString(), window_day: old },
      { order_number: 99804, strip: strip({ tracking: undefined, dTracking: true }), window_day: today }, // D tracking, today's window
      { order_number: 99805, strip: strip({ tracking: undefined }), window_day: old }, // older window, nothing to find it by
      { order_number: 99806, strip: strip({ tracking: { number: '', addressKey: '', cancelled: ['X99806'] } }), window_day: old }, // carries a rider only
      { order_number: 99807, strip: strip({ tracking: undefined, ridesOn: { order: 99806, number: 'X99806', courier: 'DTDC' } }), window_day: old },
      { order_number: 99808, strip: strip({ tracking: undefined }), window_day: old }, // older window, a page printed today
      { order_number: 99809, strip: strip({ tracking: { number: 'X99809', addressKey: '' } }), settled_at: new Date().toISOString() },
      { order_number: 99810, mark: 'BASELINE', strip: strip({ tracking: { number: 'X99810', addressKey: '' } }) },
    ])
    const { error } = await db.from('slip_pages').insert({ shop_domain: shop, order_id: id(99808), order_number: 99808, kind: 'released', state: 'printed', printed_at: new Date().toISOString(), printed_by: 'twin', created_by: 'twin' })
    if (error) throw new Error(error.message)

    const rows = await deps.rowsOf([id(99801), id(99802), id(99803), id(99810)])
    expect(mine(rows)).toEqual([99801, 99802]) // settled and baseline rows are not read
    const carrying = rows.find(r => r.order_number === 99801)!, rider = rows.find(r => r.order_number === 99802)!
    expect(mine(carrying.riders ?? [])).toEqual([99802, 99803])
    expect(carrying.printed_at).toBeTruthy()
    expect(rider.parcelCancelled).toEqual(['X99000'])
    expect([...rider.parcelOrders!].sort()).toEqual([99801, 99802, 99803]) // ruling 5: its carrier and every rider, settled ones too
    expect(carrying.parcelCancelled).toBeUndefined()

    const swept = await deps.sweepRows({ days: [today, '2026-12-06'], printedSince: new Date(Date.now() - 172_800_000).toISOString() })
    expect(mine(swept)).toEqual([99801, 99804, 99806, 99808])
  })

  it('pages past PostgREST\'s 1,000-row cap for old HOLD rows; reads the last print time; writes held_at and one event', async () => {
    await insert(Array.from({ length: 1005 }, (_, i) => ({ order_number: 99900 + i, mark: i % 2 ? 'HOLD' : 'CLUB + HOLD', strip: strip({ tracking: undefined }), printed_at: new Date(Date.parse('2026-11-01T05:00:00Z') + i * 60_000).toISOString() })))
    await insert([{ order_number: 99811, mark: 'HOLD', held_at: new Date().toISOString() }])
    const held = await deps.oldHoldRows()
    expect(mine(held)).toHaveLength(1005)
    expect(mine(held)).not.toContain(99811)
    const { data } = await db.from('slip_batches').select('printed_at').eq('id', batch).single()
    expect(await deps.lastPrintAt()).toBe(data!.printed_at)
    const row = held.find(r => r.order_number === 99900)!
    await deps.saveRow(row.order_id, { held_at: row.printed_at })
    await deps.record(row, [{ do: 'held', at: row.printed_at }])
    const { data: saved } = await db.from('slip_prints').select('held_at').eq('order_id', row.order_id).single()
    expect(Date.parse(saved!.held_at as string)).toBe(Date.parse(row.printed_at))
    const { data: events } = await db.from('events').select('event,detail,actor').eq('entity_id', row.id)
    expect(events).toEqual([{ event: 'order_flow.watched', detail: { order: 99900, changed: [{ do: 'held', at: row.printed_at }] }, actor: 'order-watch' }])
    await db.from('slip_prints').delete().eq('shop_domain', shop).gte('order_number', 99900)
  })

  it('a whole tick on the real tables: a hold cancels the number through B\'s flow_request_cancel, a cancelled carrying order queues its rider\'s club page; again changes nothing', async () => {
    await db.from('order_flow_state').upsert({ shop_domain: shop, key: KEYS.holds, value: { at: new Date().toISOString() } }, { onConflict: 'shop_domain,key' })
    const fresh = new Map<string, FlowOrder>([
      [id(99801), cancel({ ...order(99801), id: id(99801) })],
      [id(99802), { ...order(99802), id: id(99802) }],
      [id(99804), hold({ ...order(99804), id: id(99804) })],
    ])
    await insert([{ order_number: 99812, strip: strip({ tracking: { number: 'X99812', addressKey: '' } }), address_key: addressHash(order(99812)), lines: slipLines(order(99812)) }])
    fresh.set(id(99812), hold({ ...order(99812), id: id(99812) }))
    const tick = { ...deps, updatedSince: async () => [...fresh.keys()], readOrders: async (ids: readonly string[]) => ids.flatMap(i => (fresh.has(i) ? [fresh.get(i)!] : [])) }
    const first = await watch(new Date(), tick)
    expect(first.failed).toEqual([])
    const { data: held } = await db.from('slip_prints').select('strip,held_at').eq('order_id', id(99812)).single()
    expect((held!.strip as SlipStrip).tracking).toMatchObject({ number: '', cancelled: ['X99812'] })
    expect(held!.held_at).toBeTruthy()
    const { data: cancels } = await db.from('number_cancels').select('number,reason,state').eq('shop_domain', shop).gte('order_number', 99800).order('number')
    expect(cancels).toEqual([{ number: 'X99801', reason: 'cancelled', state: 'due' }, { number: 'X99812', reason: 'hold', state: 'due' }])
    const { data: pages } = await db.from('slip_pages').select('order_number,kind,state').eq('shop_domain', shop).eq('kind', 'club')
    expect(pages).toEqual([{ order_number: 99802, kind: 'club', state: 'queued' }])
    expect(await deps.stamp(KEYS.cursor)).toBe(first.at)
    const { data: lease } = await db.from('order_flow_state').select('value').eq('shop_domain', shop).eq('key', 'watch:lease').single()
    expect((lease!.value as { until: string }).until).toBe('1970-01-01T00:00:00.000Z') // freed
    const again = await watch(new Date(), tick)
    expect(again.failed).toEqual([])
    expect(again.changed).toBe(0)
    const { count } = await db.from('number_cancels').select('id', { count: 'exact', head: true }).eq('shop_domain', shop).gte('order_number', 99800)
    expect(count).toBe(2)
  })
})
