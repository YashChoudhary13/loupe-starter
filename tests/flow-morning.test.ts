import { describe, expect, it, vi } from 'vitest'
import { dtdcCourier } from '@/lib/couriers/dtdc'
import { fakeCourier } from '@/lib/couriers/fake'
import type { Courier, Tracked } from '@/lib/couriers/types'
import type { FlowOrder } from '@/lib/flow/react'
import type { AlertInput } from '@/lib/flow/types'
import { digests, judge, markPickup, morningCheck, pickupCheck, readStates, stillAlert, toldOrders, type MorningDeps, type MorningFacts, type MorningSlip } from '@/lib/flow/morning'
import type { SlipStrip } from '@/lib/slips/types'

vi.mock('server-only', () => ({}))

// D200, package J. Invented orders and numbers; no customer's data. IST = UTC + 5:30: 03:30Z is 09:00 IST.
const MORNING = new Date('2026-12-08T03:30:00Z')
const YESTERDAY = '2026-12-07T05:00:00Z' // 10:30 IST, 7 Dec
const TWO_DAYS = '2026-12-06T05:00:00Z' // 10:30 IST, 6 Dec

const gid = (n: number) => `gid://shopify/Order/${n}`
const order = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 100, customer: null, billingAddress: null, shippingAddress: null,
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'IN_PROGRESS', holdReasons: [] }], lines: [], cancelledAt: null, closed: false, fulfillments: [], ...changes,
})
const onHold = (n: number) => order(n, { fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: 'ON_HOLD', holdReasons: ['other'] }] })
const fulfilled = (n: number, number: string, at = '2026-12-07T10:00:00Z') => order(n, { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f${n}`, status: 'SUCCESS', createdAt: at, tracking: [{ company: 'DTDC', number }] }] })
const strip = (number: string, changes: Partial<SlipStrip> = {}): SlipStrip => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number, addressKey: '' }, ...changes })
const slip = (n: number, number: string, printed_at = YESTERDAY, changes: Partial<MorningSlip> = {}): MorningSlip => ({ order_id: gid(n), order_number: n, strip: strip(number), printed_at, window_day: '2026-12-07', settled_at: null, ...changes })
const rider = (n: number, on: number, number: string, courier: 'DTDC' | 'Delhivery' = 'DTDC') => slip(n, '', YESTERDAY, { strip: strip('', { ridesOn: { order: on, number, courier } }) })
const facts = (slips: MorningSlip[], orders: FlowOrder[], states: Record<string, Tracked['state']>, more: Partial<MorningFacts> = {}): MorningFacts => ({
  now: MORNING, slips, orders: new Map(orders.map(o => [o.id, o])), states: new Map(Object.entries(states).map(([n, state]) => [n, { state }])), picked: new Set(), printed: new Map(), couriers: ['DTDC', 'Delhivery'], ...more,
})

describe('judge: R6.6 and R6.7 from the slips, Shopify and the couriers (D200)', () => {
  it('R6.7: picked up while unfulfilled is "Left without the fulfilment scan"', () => {
    const found = judge(facts([slip(9801, 'X1000000001')], [order(9801)], { X1000000001: 'picked_up' }))
    expect(found.left).toEqual([{ courier: 'DTDC', number: 'X1000000001', orders: [9801] }])
    expect([found.here, found.still]).toEqual([[], []])
  })
  it('R6.7: fulfilled on an earlier day and not picked up is "Fulfilled, still here"; fulfilled this morning or picked up is not', () => {
    const slips = [slip(9801, 'X1'), slip(9802, 'X2'), slip(9803, 'X3')]
    const found = judge(facts(slips, [fulfilled(9801, 'X1'), fulfilled(9802, 'X2', '2026-12-08T02:00:00Z'), fulfilled(9803, 'X3')], { X1: 'booked', X2: 'booked', X3: 'picked_up' }))
    expect(found.here).toEqual([{ courier: 'DTDC', number: 'X1', orders: [9801] }])
    expect(found.left).toEqual([])
  })
  it('R6.6: booked 2 IST days after its slip printed, not held, not left → still in office; 1 day, held or left → not', () => {
    const slips = [slip(9801, 'X1', TWO_DAYS), slip(9802, 'X2'), slip(9803, 'X3', TWO_DAYS), slip(9804, 'X4', TWO_DAYS)]
    const found = judge(facts(slips, [order(9801), order(9802), onHold(9803), order(9804)], { X1: 'booked', X2: 'booked', X3: 'booked', X4: 'picked_up' }))
    expect(found.still).toEqual([{ courier: 'DTDC', number: 'X1', order: 9801, since: TWO_DAYS, days: 2 }])
    expect(found.left.map(p => p.orders)).toEqual([[9804]])
  })
  it('R6.6 counts IST days: 23:59 IST on 6 Dec is 2 days by the 8th, 00:01 IST on 7 Dec is 1', () => {
    const late = judge(facts([slip(1, 'X1', '2026-12-06T18:29:00Z')], [order(1)], { X1: 'booked' }))
    const early = judge(facts([slip(1, 'X1', '2026-12-06T18:31:00Z')], [order(1)], { X1: 'booked' }))
    expect([late.still.length, early.still.length]).toEqual([1, 0])
  })
  it('R6.6 counts from the page that booked the number: a number re-booked yesterday on an older slip is not 2 days old', () => {
    expect(judge(facts([slip(1, 'X9', TWO_DAYS)], [order(1)], { X9: 'booked' }, { printed: new Map([['X9', YESTERDAY]]) })).still).toEqual([])
  })
  it('a read that failed (unknown or missing) never makes a finding', () => {
    const slips = [slip(1, 'X1', TWO_DAYS), slip(2, 'X2'), slip(3, 'X3', TWO_DAYS)]
    const found = judge(facts(slips, [order(1), fulfilled(2, 'X2'), order(3)], { X1: 'unknown' }))
    expect([found.left, found.here, found.still]).toEqual([[], [], []])
  })
  it('a rider rides under its parcel: picked up unfulfilled, both orders left; a held rider stayed out of the box', () => {
    const found = judge(facts([slip(9801, 'X1'), rider(9802, 9801, 'X1'), rider(9803, 9801, 'X1')], [order(9801), order(9802), onHold(9803)], { X1: 'picked_up' }))
    expect(found.left).toEqual([{ courier: 'DTDC', number: 'X1', orders: [9801, 9802] }])
  })
  it('a cancelled order whose parcel did not leave is no finding, and its R6.6 alert is closed as gone, as is a fulfilled one', () => {
    const found = judge(facts([slip(1, 'X1', TWO_DAYS), slip(2, 'X2', TWO_DAYS), slip(3, 'X3', TWO_DAYS, { settled_at: YESTERDAY })], [order(1, { cancelledAt: YESTERDAY }), fulfilled(2, 'X2')], { X1: 'picked_up', X2: 'picked_up' }))
    expect([found.left, found.still]).toEqual([[], []])
    expect(found.gone).toEqual([1, 2, 3])
  })
  it('morning:<window day>: orders of booked parcels per courier, riders under their parcel; a failed read is in neither; a courier all failed or not set up is absent; the open window is not written', () => {
    const slips = [slip(1, 'X1'), slip(2, 'X2'), rider(3, 1, 'X1'), slip(4, '53190000000004', YESTERDAY, { strip: strip('53190000000004', { carrier: 'Delhivery', tracking: { number: '53190000000004', addressKey: '', courier: 'Delhivery' } }) }), slip(5, 'X5', YESTERDAY, { window_day: '2026-12-08' }), slip(6, 'X6')]
    const found = judge(facts(slips, [1, 2, 3, 4, 5, 6].map(n => order(n)), { X1: 'picked_up', X2: 'booked', '53190000000004': 'unknown', X5: 'booked', X6: 'unknown' }))
    expect(found.days).toEqual([{ day: '2026-12-07', value: { at: MORNING.toISOString(), couriers: { DTDC: { picked: 2, waiting: 1 } } } }])
    expect(judge(facts(slips, [1, 2, 3, 4, 5, 6].map(n => order(n)), { X1: 'picked_up' }, { couriers: ['Delhivery'] })).days[0]!.value.couriers).toEqual({})
  })
  it('a parcel seen picked up on an earlier morning counts as picked without a new read, and is kept', () => {
    const found = judge(facts([slip(1, 'X1', TWO_DAYS, { settled_at: YESTERDAY })], [], {}, { picked: new Set(['1:X1']) }))
    expect(found.picked).toEqual(['1:X1'])
  })
})

describe('the alerts: each order told once (D200)', () => {
  const parcels = Array.from({ length: 60 }, (_, i) => ({ courier: 'DTDC' as const, number: `X${i + 1}`, orders: [9000 + i] }))
  it('one message a morning per kind, past 50 orders a second; an order already told is left out', () => {
    const sent = digests('left_without_scan', '2026-12-08', parcels, new Set([9000]))
    expect(sent.map(a => [a.key, a.orders?.length])).toEqual([['left_without_scan:morning:2026-12-08:9001', 50], ['left_without_scan:morning:2026-12-08:9051', 9]])
    expect(sent[0]!.lines!.join(' ')).toContain('DTDC: Qimati9001 X2')
    expect(digests('fulfilled_still_here', '2026-12-08', parcels.slice(0, 1), new Set([9000]))).toEqual([])
  })
  it('told orders come from the morning messages and from Print slips\' "left" answer (left_without_scan:<order>)', () => {
    const told = toldOrders([{ kind: 'left_without_scan', key: 'left_without_scan:morning:2026-12-07:1', orders: [1, 2] }, { kind: 'left_without_scan', key: 'left_without_scan:7', orders: [] }, { kind: 'fulfilled_still_here', key: 'fulfilled_still_here:morning:2026-12-07:3', orders: [3] }], 'left_without_scan')
    expect([...told].sort()).toEqual([1, 2, 7])
  })
  it('R6.6 is keyed by its order, so it is raised once per order', () => {
    expect(stillAlert({ courier: 'DTDC', number: 'X1', order: 9801, since: TWO_DAYS, days: 2 })).toMatchObject({ kind: 'still_in_office', key: 'still_in_office:9801', orders: [9801] })
  })
})

/** The morning check against in-memory stores: alerts dedupe by key as `flow_alerts` does. */
function world(courier: Courier, slips: MorningSlip[], orders: FlowOrder[]) {
  const alerts = new Map<string, AlertInput>(), state = new Map<string, unknown>(), closed: string[] = [], events: string[] = []
  let open: { id: string; orders: number[] }[] = []
  const deps: MorningDeps = {
    slips: async () => slips, orders: async ids => orders.filter(o => ids.includes(o.id)), printed: async () => new Map(), couriers: { DTDC: courier },
    state: async key => state.get(key) ?? null, save: async (key, value) => { state.set(key, value) },
    told: async () => [...alerts.values()].map(a => ({ kind: a.kind, key: a.key, orders: [...(a.orders ?? [])] })),
    alert: async input => (alerts.has(input.key) ? 'already' : (alerts.set(input.key, input), 'raised')),
    stillOpen: async () => open, close: async id => { closed.push(id) }, record: async event => { events.push(event) }, sleep: async () => undefined,
  }
  return { deps, alerts, state, closed, events, setOpen: (o: typeof open) => { open = o } }
}

describe('morningCheck (D200)', () => {
  it.each([undefined, 'guard', 'on'])('preserves only matching pickup evidence for a future stop with OWNER_CANCEL=%s', async setting => {
    vi.stubEnv('OWNER_CANCEL', setting)
    try {
      const courier = dtdcCourier({ apiKey: 'test', customerCode: 'test', serviceType: 'PRIORITY', senderPhone: '' },
        async url => Response.json(String(url).endsWith('X1') ? { status: 'booked_at_hub', reference_number: 'X1' }
          : { status: 'pickup_completed', reference_number: 'X3' }))
      const w = world(courier, [slip(1, 'X1'), slip(2, 'X2')], [order(1), order(2)])
      await morningCheck(MORNING, w.deps)
      expect(w.state.get('tracked:picked')).toEqual({ parcels: ['1:X1'] })
    } finally { vi.unstubAllEnvs() }
  })
  it('D222 closes every stopped office alert, including an open unfulfilled member', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const stopped = (n: number, settled_at: string | null = null) => slip(n, '', TWO_DAYS, { settled_at, strip: strip('', { ownerCancel: { number: 'X100001', note: 'Porter' } }) })
      const w = world(fakeCourier('DTDC'), [stopped(1), stopped(2, YESTERDAY), stopped(3)], [fulfilled(1, 'OTHER'), order(3)])
      w.state.set('tracked:picked', { parcels: ['3:X100001', '3:X100002', '4:X100001'] })
      w.setOpen([1, 2, 3].map(n => ({ id: String(n), orders: [n] })))
      expect(await morningCheck(MORNING, w.deps)).toMatchObject({ closed: 3, still: 0, read: { DTDC: { asked: 0 } } })
      expect(w.closed).toEqual(['1', '2', '3'])
      expect(w.state.get('tracked:picked')).toEqual({ parcels: ['3:X100001'] })
    } finally { vi.unstubAllEnvs() }
  })
  it('raises each alert once: a second run of the same morning raises nothing new', async () => {
    const w = world(fakeCourier('DTDC', { track: { X1: 'picked_up', X2: 'booked' } }), [slip(1, 'X1'), slip(2, 'X2', TWO_DAYS)], [order(1), order(2)])
    const first = await morningCheck(MORNING, w.deps), second = await morningCheck(MORNING, w.deps)
    expect([...w.alerts.keys()]).toEqual(['left_without_scan:morning:2026-12-08:1', 'still_in_office:2'])
    expect([first.alerts, second.alerts]).toEqual([{ raised: 2, already: 0, failed: 0 }, { raised: 0, already: 1, failed: 0 }])
    expect(w.state.get('morning:2026-12-07')).toEqual({ at: MORNING.toISOString(), couriers: { DTDC: { picked: 1, waiting: 1 } } })
    expect(w.events).toEqual(['order_flow.morning_check', 'order_flow.morning_check'])
  })
  it('the next morning does not tell an order again', async () => {
    const w = world(fakeCourier('DTDC', { track: { X1: 'picked_up' } }), [slip(1, 'X1')], [order(1)])
    await morningCheck(MORNING, w.deps)
    await morningCheck(new Date('2026-12-09T03:30:00Z'), w.deps)
    expect([...w.alerts.keys()]).toEqual(['left_without_scan:morning:2026-12-08:1'])
  })
  it('a courier that fails or answers late raises nothing and writes no count; the next morning reads again and alerts', async () => {
    const down: Courier = { ...fakeCourier('DTDC'), track: async () => { throw new Error('HTTP 429') } }
    const w = world(down, [slip(1, 'X1')], [order(1)])
    const first = await morningCheck(MORNING, w.deps)
    expect([w.alerts.size, (w.state.get('morning:2026-12-07') as { couriers: object } | undefined)?.couriers]).toEqual([0, {}])
    expect(first.read.DTDC).toEqual({ asked: 1, words: {} })
    let now = 0
    const late = world(fakeCourier('DTDC', { track: { X1: 'picked_up' } }), [slip(1, 'X1')], [order(1)])
    await morningCheck(MORNING, { ...late.deps, clock: () => (now += 61_000) })
    expect(late.alerts.size).toBe(0)
    w.deps.couriers = { DTDC: fakeCourier('DTDC', { track: { X1: 'picked_up' } }) }
    await morningCheck(new Date('2026-12-09T03:30:00Z'), w.deps)
    expect([...w.alerts.keys()]).toEqual(['left_without_scan:morning:2026-12-09:1'])
  })
  it('closes an open R6.6 alert whose order has left since', async () => {
    const w = world(fakeCourier('DTDC', { track: { X1: 'picked_up' } }), [slip(1, 'X1', TWO_DAYS), slip(2, 'X2', TWO_DAYS)], [fulfilled(1, 'X1'), order(2)])
    w.setOpen([{ id: 'a1', orders: [1] }, { id: 'a2', orders: [2] }])
    await morningCheck(MORNING, w.deps)
    expect(w.closed).toEqual(['a1'])
  })
})

describe('readStates: DTDC refuses bursts (D200)', () => {
  it('two calls at a time at most; a refused number is asked again one by one, at most three times in all', async () => {
    let inFlight = 0, most = 0
    const asked: string[] = []
    const dtdc: Courier = { ...fakeCourier('DTDC'), track: async ([number]) => {
      asked.push(number!); inFlight++; most = Math.max(most, inFlight); await new Promise(resolve => setTimeout(resolve, 1)); inFlight--
      if (number === 'X3') throw new Error('refused')
      return new Map([[number!, { state: 'booked', raw: 'pickup_scheduled', at: null }]])
    } }
    const found = await readStates(dtdc, ['X1', 'X2', 'X3', 'X4', 'X5'], Infinity, { clock: () => 0, sleep: async () => undefined })
    expect(most).toBe(2)
    expect(asked.filter(n => n === 'X3')).toHaveLength(3)
    expect([...found.keys()].sort()).toEqual(['X1', 'X2', 'X4', 'X5'])
  })
  it('a courier that answers nothing is not asked again this morning', async () => {
    const asked: string[] = []
    const dtdc: Courier = { ...fakeCourier('DTDC'), track: async numbers => { asked.push(...numbers); throw new Error('down') } }
    expect((await readStates(dtdc, ['X1', 'X2'], Infinity, { clock: () => 0, sleep: async () => undefined })).size).toBe(0)
    expect(asked).toEqual(['X1', 'X2'])
  })
})

describe('R6.8 and R1.10: the Delhivery pickup (D200)', () => {
  const NOON = new Date('2026-12-08T06:30:00Z') // 12:00 IST
  const deps = (over: Partial<Parameters<typeof pickupCheck>[1]> = {}) => {
    const alerts: AlertInput[] = []
    return { alerts, deps: { booking: true, booked: async () => [{ order: 9801, number: '53190000000001' }, { order: 9802, number: '53190000000001' }], state: async () => null, alert: async (a: AlertInput) => { alerts.push(a); return 'raised' as const }, ...over } }
  }
  it('Delhivery booked today and no pickup marked by 12:00 → one no_pickup alert for the day', async () => {
    const { alerts, deps: d } = deps()
    expect(await pickupCheck(NOON, d)).toMatchObject({ day: '2026-12-08', parcels: 1, marked: false, alert: 'raised' })
    expect(alerts[0]!.lines![0]).toBe('Delhivery: 1 parcel booked today')
    expect(alerts).toEqual([expect.objectContaining({ kind: 'no_pickup', key: 'no_pickup:2026-12-08', orders: [9801, 9802] })])
  })
  it('no alert when the pickup is marked, nothing was booked, Delhivery booking is off, or before 12:00 IST', async () => {
    for (const [now, over] of [[NOON, { state: async () => ({ by: 'staff@x', at: NOON.toISOString() }) }], [NOON, { booked: async () => [] }], [NOON, { booking: false }], [new Date('2026-12-08T06:24:00Z'), {}]] as const) {
      const { alerts, deps: d } = deps(over)
      await pickupCheck(now, d)
      expect(alerts).toEqual([])
    }
  })
  it('the mark is kept once, with who and when; a second press says who was first; a bad or future day is refused', async () => {
    const store = new Map<string, unknown>(), events: string[] = []
    const d = { state: async (k: string) => store.get(k) ?? null, saveOnce: async (k: string, v: unknown) => (store.has(k) ? false : (store.set(k, v), true)), record: async (e: string) => { events.push(e) } }
    expect(await markPickup('2026-12-08', 'staff@x', NOON, d)).toBe('Marked: the Delhivery pickup is booked.')
    expect(await markPickup('2026-12-08', 'owner@x', NOON, d)).toMatch(/^Already marked by staff@x at 12:00 pm IST\.$/i)
    expect([store.get('pickup:delhivery:2026-12-08'), events]).toEqual([{ by: 'staff@x', at: NOON.toISOString() }, ['pickup.marked']])
    for (const day of ['2026-12-09', '2026-02-30', 'today']) await expect(markPickup(day, 'staff@x', NOON, d)).rejects.toThrow('Reload Print slips')
  })
})

it('retires an existing office instruction on stop, leaves Day clear, and ignores a stale retry', async () => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const { resendDue, resolve } = await import('@/lib/flow/alerts')
    const { redRows } = await import('@/lib/flow/summary')
    const row = slip(1, 'X1', TWO_DAYS), w = world(fakeCourier('DTDC', { track: { X1: 'booked' } }), [row], [order(1)])
    await morningCheck(MORNING, w.deps)
    const original = w.alerts.get('still_in_office:1')!
    expect(original.lines?.join(' ')).toContain('Confirm the parcel location')
    const due = { ...original, id: '1', tries: 1, sent: {}, orders: [1], channels: ['owner'], resolved_at: null } as import('@/lib/flow/alerts').AlertRow
    const current = structuredClone(due), post = vi.fn(), record = vi.fn()
    const deps = { now: () => MORNING, post, env: { ALERT_TELEGRAM_BOT_TOKEN: '123:test', ALERT_TELEGRAM_CHAT_ID: '1' },
      store: { due: async () => [due], claim: async () => true, get: async () => current, record, save: vi.fn(), insert: vi.fn(),
        open: async () => current.resolved_at ? [] : [current], resolve: async () => { current.resolved_at = MORNING.toISOString(); return true } } }
    row.strip = strip('', { ownerCancel: { number: 'X1', note: 'Porter' } })
    // D222-checks.sql exercises the real transactional resolution and event.
    await resolve({ id: '1', by: 'owner-cancel', admin: true, resolved: true, note: null }, deps)
    expect(redRows({ alerts: await deps.store.open(), pages: [], cancels: [], open: [], slips: [] })).toEqual([])
    expect(await morningCheck(new Date(+MORNING + 86400000), w.deps)).toMatchObject({ still: 0, left: 0, here: 0, alerts: { raised: 0, already: 0 } })
    expect(await resendDue(deps)).toMatchObject({ due: 1, tried: 0 })
    expect(post).not.toHaveBeenCalled()
    expect(record).toHaveBeenCalledWith('1', 'flow.alert_resolved', expect.anything(), 'owner-cancel')
  } finally { vi.unstubAllEnvs() }
})

it.each([false, true])('Day, delivery and retry use the stored former-rider digest (late insert %s)', async late => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const { raise, resendDue } = await import('@/lib/flow/alerts')
    const [digest] = digests('left_without_scan', '2026-12-08', [
      { courier: 'DTDC', orders: [1, 2, 3], number: 'X1' }, { courier: 'DTDC', orders: [10], number: 'X10' },
    ], new Set(late ? [] : [1]))
    expect(digest.lines?.[0]).toContain('Qimati2 + Qimati3 X1')
    const due = { ...digest, id: 'a', tries: 1, sent: {}, channels: ['owner'], resolved_at: null } as import('@/lib/flow/alerts').AlertRow
    // D222-checks.sql exercises both trigger paths. Here a stop can also land between insert/claim and delivery.
    const lines = ['Qimati2: its parcel changed. Ask the owner.', 'Qimati3: its parcel changed. Ask the owner.', 'DTDC: Qimati10 X10', 'Type each listed tracking number at the scan in Dispatch.']
    const trimmed = { ...due, orders: [2, 3, 10], headline: '3 orders left without the fulfilment scan.', lines }
    const { redRows } = await import('@/lib/flow/summary')
    expect(redRows({ alerts: [trimmed], pages: [], cancels: [], open: [], slips: [] })).toMatchObject([{ orderName: 'Qimati2, Qimati3, Qimati10', lines }])
    const post = vi.fn(async () => Response.json({ ok: true }))
    const deps = { now: () => MORNING, post, env: { ALERT_TELEGRAM_BOT_TOKEN: '123:test', ALERT_TELEGRAM_CHAT_ID: '1' },
      store: { insert: async () => late ? trimmed : due, due: async () => [due], claim: async () => true, get: async () => trimmed,
        record: vi.fn(), save: vi.fn(), open: vi.fn(), resolve: vi.fn() } }
    expect(await raise(digest, deps)).toBe('raised')
    expect(await resendDue(deps)).toMatchObject({ tried: 1, sent: 1 })
    expect(post).toHaveBeenCalledTimes(2)
    for (const call of post.mock.calls) {
      expect(JSON.stringify(call)).toContain('Qimati10 X10')
      expect(JSON.stringify(call)).toContain('Qimati2</b>: its parcel changed. Ask the owner.')
      expect(JSON.stringify(call)).toContain('Qimati3</b>: its parcel changed. Ask the owner.')
      expect(JSON.stringify(call)).not.toMatch(/\bX[12]\b/)
    }
  } finally { vi.unstubAllEnvs() }
})
