import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ graphql: vi.fn(), tables: {} as Record<string, { data?: unknown; count?: number }>, calls: [] as { table: string; method: string; args: unknown[] }[], parcels: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('react', () => ({ cache: <T>(fn: T) => fn }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'views-test.myshopify.com' }; graphql = m.graphql } }))
vi.mock('@/lib/dispatch/store', () => ({ parcelRowsOf: m.parcels, listParcels: async () => ({ open: [], recent: [] }) }))
vi.mock('@/lib/flow/alerts', () => ({ openAlerts: vi.fn(async () => []) }))
vi.mock('@/lib/flow/pages', () => ({ openPages: vi.fn(async () => []), PAGE_FIELDS: 'id' }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const builder: Record<string, unknown> = {}, within: [string, unknown[]][] = []
  for (const method of ['select', 'eq', 'in', 'gte', 'lt', 'not', 'limit']) builder[method] = (...args: unknown[]) => { m.calls.push({ table, method, args }); if (method === 'in') within.push(args as [string, unknown[]]); return builder }
  // `in` filters a list as Postgres would; every other filter is the test's to arrange.
  const rows = (data: unknown) => (Array.isArray(data) ? data.filter(row => within.every(([column, values]) => values.includes((row as Record<string, unknown>)[column]))) : data)
  const answer = () => ({ data: rows(m.tables[table]?.data ?? []), count: m.tables[table]?.count ?? 0, error: null })
  builder.maybeSingle = () => Promise.resolve(answer())
  builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(answer()).then(resolve)
  return builder
} }) }))
import { windowDay } from '@/lib/flow/day'
import { openAlerts } from '@/lib/flow/alerts'
import { daySummary, dayView, handList, handView, redLists, windowBounds } from '@/lib/flow/dispatch-views'
import { decideParcel } from '@/lib/slips/club'
import { print, rows } from './helpers/club-world'
import { order, printWorld } from './helpers/print-world'

const raw = (n: number, createdAt: string, changes: Record<string, unknown> = {}) => ({
  id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt, cancelledAt: null, note: null, tags: [], email: null, phone: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED',
  currentTotalPriceSet: { shopMoney: { amount: '100' } }, customer: null, shippingAddress: { name: 'Test Buyer', phone: null, address1: '1 Test Lane', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' }, billingAddress: null,
  fulfillmentOrders: { nodes: [] }, lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, fulfillments: [{ status: 'SUCCESS', trackingInfo: [] }], ...changes })
const page = (nodes: unknown[], next: string | null) => ({ orders: { nodes, pageInfo: { hasNextPage: !!next, endCursor: next } } })
beforeEach(() => { vi.clearAllMocks(); m.tables = {}; m.calls = []; m.parcels.mockResolvedValue([]) })

describe('the window of a print day', () => {
  it('agrees with windowDay at both edges', () => {
    const { opens, closes } = windowBounds('2026-12-07')
    expect([opens, closes]).toEqual(['2026-12-06T11:01:00.000Z', '2026-12-07T11:01:00.000Z']) // 16:31 IST the day before, 16:31 IST on the day
    expect(windowDay(opens)).toBe('2026-12-07')
    expect(windowDay(new Date(Date.parse(opens) - 1000))).toBe('2026-12-06')
    expect(windowDay(new Date(Date.parse(closes) - 1000))).toBe('2026-12-07')
    expect(windowDay(closes)).toBe('2026-12-08')
    expect(windowBounds('2027-01-01').opens).toBe('2026-12-31T11:01:00.000Z')
  })
})

describe('daySummary', () => {
  it.each([true, false])('Day still fails a primary Shopify read (window %s)', async window => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      m.graphql.mockImplementation(async (query: string) => {
        if (query.includes('LoupeDayOrders') === window) throw new Error('primary read failed')
        return page([], null)
      })
      await expect(dayView('2026-12-07', false, new Date('2026-12-07T09:00:00Z'))).rejects.toThrow('primary read failed')
    } finally { vi.unstubAllEnvs() }
  })
  it('reads the window\'s orders in at most 3 calls of 50 and says when there were more', async () => {
    m.graphql.mockResolvedValueOnce(page([raw(1, '2026-12-07T05:00:00Z')], 'c1')).mockResolvedValueOnce(page([], 'c2')).mockResolvedValueOnce(page([], 'c3'))
    const summary = await daySummary('2026-12-07', new Date('2026-12-07T09:00:00Z'))
    expect(m.graphql).toHaveBeenCalledTimes(3)
    expect(m.graphql.mock.calls[0][1]).toEqual({ query: "created_at:>='2026-12-06T11:01:00Z' created_at:<'2026-12-07T11:01:00Z'", after: null })
    expect(m.graphql.mock.calls[0][0]).toMatch(/orders\(first: 50, [^]*fulfillments\(first: 10\) \{ status trackingInfo \{ company number \} \}/)
    expect(summary).toMatchObject({ complete: false, orders: 1 })
  })
  it('counts an order Loupe fulfilled By hand from its own record, and reads the watcher\'s stamp and the re-sends', async () => {
    m.graphql.mockResolvedValueOnce(page([raw(2, '2026-12-07T05:00:00Z')], null))
    m.parcels.mockResolvedValue([{ parcel_id: 'p1', order_id: 'gid://shopify/Order/2', status: 'fulfilled', tracking_number: null, carrier: 'By hand' }])
    m.tables.order_flow_state = { data: { value: { at: '2026-12-07T08:55:00Z' } } }
    m.tables.slip_pages = { data: [], count: 2 }
    const summary = await daySummary('2026-12-07', new Date('2026-12-07T09:00:00Z'))
    expect(summary).toMatchObject({ complete: true, orders: 1, byHand: 1, resent: 2, watchLastRun: '2026-12-07T08:55:00Z', watchStale: false })
    expect(m.calls).toContainEqual({ table: 'order_flow_state', method: 'eq', args: ['key', 'watch:cursor'] })
    expect(m.calls).toContainEqual({ table: 'slip_pages', method: 'eq', args: ['kind', 'resend'] })
  })
  it('D222 shows stops apart from receipts and counts an outside fulfilment under Shopify’s courier', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const at = '2026-12-07T05:00:00Z', day = at.slice(0, 10)
      const current = raw(1, at, { displayFulfillmentStatus: 'IN_PROGRESS', fulfillments: [] })
      const stopped = { order_id: current.id, order_name: current.name, order_number: 1, mark: 'PACK', strip: {
        with: [], heldWith: [], carrier: 'DTDC', tracking: { number: '', cancelled: ['X100001'] }, ownerCancel: { number: 'X100001', note: 'Porter' } } }
      m.tables.slip_prints = { data: [stopped] }
      m.graphql.mockResolvedValue(page([current], null))
      const line = 'Qimati1 · DTDC booking cancelled (Porter). Fulfil outside Loupe. Ask the owner.'
      expect(await handView()).toMatchObject({ rows: [], stopped: [line] })
      expect((await dayView(day, false, new Date(at))).summary).toMatchObject({ left: { type: 0, scan: 0 }, dtdc: { x: 0 }, stopped: [line] })
      Object.assign(stopped.strip.ownerCancel, { pickedUp: true })
      m.tables.number_cancels = { data: [{ order_number: 1, courier: 'DTDC', state: 'due', reason: 'owner', owner_pickup: true, created_at: at }] }
      const pickup = 'Qimati1: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.'
      expect(await dayView(day, false, new Date(at))).toMatchObject({ summary: { stopped: [pickup] }, red: [{ kind: 'cancel', reason: pickup }] })
      m.graphql.mockResolvedValue(page([raw(1, at, { fulfillments: [{ status: 'SUCCESS', trackingInfo: [{ company: 'DTDC', number: 'X100002' }] }] })], null))
      expect(await daySummary(day)).toMatchObject({ fulfilled: 1, sent: { x: 1 }, dtdc: { booked: 0, notBooked: 1, outsideX: 1 } })
      m.graphql.mockResolvedValue(page([raw(1, at, { fulfillments: [{ status: 'SUCCESS', trackingInfo: [{ company: 'Delhivery', number: '12345678901234' }] }] })], null))
      expect(await daySummary(day)).toMatchObject({ fulfilled: 1, sent: { x: 0, delhivery: 1 } })
    } finally { vi.unstubAllEnvs() }
  })
  it('shows one stop across Day and Hand even when just one rider is open', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const at = '2026-12-07T05:00:00Z', day = at.slice(0, 10)
      for (const ids of [[1, 2, 3], [3]]) {
        const orders = ids.map(n => raw(n, at, { displayFulfillmentStatus: 'IN_PROGRESS', fulfillments: [] }))
        m.tables.slip_prints = { data: [1, 2, 3].map(n => ({ order_id: raw(n, at).id, order_name: `Qimati${n}`, order_number: n, mark: 'CLUB',
          strip: { with: [], heldWith: [], ownerMembers: [1, 2, 3], ownerCancel: { number: 'X100001', note: 'Porter', parcel: n === 1 ? undefined : 1 } } })) }
        m.graphql.mockImplementation(async (query: string) => query.includes('StoppedMembers') ? { nodes: [
          { ...raw(1, at), fulfillmentStatus: 'FULFILLED' }, { ...raw(2, at), cancelledAt: at },
        ] } : page(orders, null))
        const stopped = ['Qimati1 with 2, 3 · DTDC booking cancelled (Porter). Fulfil outside Loupe. Ask the owner.']
        expect(await handView()).toMatchObject({ rows: [], stopped })
        const summary = (await dayView(day, false, new Date(at))).summary
        expect(summary).toMatchObject({ orders: ids.length, left: { type: 0, scan: 0 }, stopped: ids.length === 3 ? stopped :
          [stopped[0] + '\nQimati1: already fulfilled\nQimati2: cancelled in Shopify, take its pieces out'] })
      }
    } finally { vi.unstubAllEnvs() }
  })
  it('refuses a day that is not a date before any read', async () => {
    for (const day of ['2026-02-30', '07-12-2026', '', 'today']) await expect(daySummary(day)).rejects.toThrow('Pick a day.')
    expect(m.graphql).not.toHaveBeenCalled()
  })
})

describe('the hand list and the red lists', () => {
  it('refuse in words when the open orders are more than Print slips\' read can hold, instead of dropping some', async () => {
    m.graphql.mockResolvedValue(page([], 'more'))
    await expect(handList()).rejects.toThrow('More than 1,000 orders are open, so Loupe cannot list them all here. Ask the owner.')
    await expect(redLists()).rejects.toThrow('More than 1,000 orders are open')
  })
  it('read every open order once per request, refused cancels still tried, waiting address pages, and every alert but the good news', async () => {
    m.graphql.mockResolvedValue(page([], null))
    m.tables.number_cancels = { data: [{ id: 'c1', order_id: 'gid://shopify/Order/3', order_number: 3, courier: 'DTDC', number: 'X1000003', reason: 'hold', state: 'due', tries: 1, next_try_at: '2026-12-07T08:00:00Z', last_error: 'refused', lease_token: null, created_at: '2026-12-07T07:00:00Z' }] }
    expect(await handList()).toEqual([])
    expect((await redLists()).map(row => [row.kind, row.orderName])).toEqual([['cancel', 'Qimati3']])
    expect(m.calls).toEqual(expect.arrayContaining([
      { table: 'number_cancels', method: 'in', args: ['state', ['due', 'working']] }, { table: 'number_cancels', method: 'not', args: ['last_error', 'is', null] },
      { table: 'slip_pages', method: 'eq', args: ['kind', 'address'] }, { table: 'slip_pages', method: 'eq', args: ['state', 'queued'] },
    ]))
    const kinds = vi.mocked(openAlerts).mock.calls[0][0]
    expect(kinds).toContain('mismatch')
    expect(kinds).toContain('still_in_office')
    expect(kinds).not.toContain('hold_list_none')
  })
  it('GAP3: read the slips of cancelled orders the open slips name, so a cancelled carrier\'s parcel is one row under the oldest that may travel; none whose parcel left (ASK 1)', async () => {
    const place = order(7400, {}, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }) // Tirupati: a parcel numbered by hand
    const w = printWorld({ open: [7401, 7402, 7403].map(n => ({ ...order(n), phone: place.phone, shippingAddress: place.shippingAddress })), decide: decideParcel })
    await print(w) // 7401 carries 7402 and 7403; then 7401 is cancelled
    m.tables.slip_prints = { data: rows(w) }
    const open = (n: number) => raw(n, `2026-12-07T0${n - 7400}:00:00Z`, { displayFulfillmentStatus: 'IN_PROGRESS', fulfillments: [], fulfillmentOrders: { nodes: [{ id: `fo${n}`, status: 'IN_PROGRESS', fulfillmentHolds: [] }] } })
    // raw() is fulfilled, its fulfilment standing; ASK 1: only a cancel whose parcel has not left is read as one
    const cancel = { cancelledAt: '2026-12-07T09:00:00Z', displayFulfillmentStatus: 'UNFULFILLED' }
    const shopify = { cancelled: { ...cancel, fulfillments: [] }, fulfilmentCancelled: { ...cancel, fulfillments: [{ status: 'CANCELLED', trackingInfo: [] }, { status: 'FAILURE', trackingInfo: [] }] }, fulfilled: {}, unknown: null,
      refunded: { displayFinancialStatus: 'REFUNDED' }, partlySent: { ...cancel, displayFulfillmentStatus: 'PARTIALLY_FULFILLED' }, standing: cancel }
    const seen: Record<string, unknown> = {}
    for (const [state, changes] of Object.entries(shopify)) {
      m.calls = []; m.graphql.mockReset()
      m.graphql.mockResolvedValueOnce(page([open(7402), open(7403)], null)).mockResolvedValueOnce({ nodes: [changes && { ...raw(7401, '2026-12-07T01:00:00Z', changes), closed: false }] })
      seen[state] = (await handList(new Date('2026-12-07T09:30:00Z'))).map(row => [row.orderName, row.travelsWith, row.waiting, row.held])
      expect(m.calls).toContainEqual({ table: 'slip_prints', method: 'in', args: ['order_number', [7401]] })
      expect(m.graphql.mock.calls[1][1]).toEqual({ ids: ['gid://shopify/Order/7401'] })
    }
    expect([seen.cancelled, seen.fulfilmentCancelled]).toEqual([[['Qimati7402', ['Qimati7403'], [], []]], [['Qimati7402', ['Qimati7403'], [], []]]])
    // a carrier whose parcel left, in whole or in part, hands nothing over (ASK 1): as if Shopify did not return it
    for (const left of ['fulfilled', 'refunded', 'partlySent', 'standing']) expect([left, seen[left]]).toEqual([left, seen.unknown])
    expect(seen.unknown).toEqual([['Qimati7402', [], [], []], ['Qimati7403', [], [], []]])
  })
  it('ASK 2: no read beyond the open orders when no slip by hand names an older order, not held at its print, that is not open', async () => {
    const who = (base: number, place = {}) => (n: number) => ({ ...order(n), phone: order(base, {}, place).phone, shippingAddress: order(base, {}, place).shippingAddress })
    const booked = who(7500), byHand = who(7600, { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' })
    const w = printWorld({ open: [booked(7501), booked(7502), { ...byHand(7601), fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: 'fo7601', status: 'ON_HOLD', holdReasons: ['other'] }] }, byHand(7602)], decide: decideParcel })
    await print(w) // 7502 rides on 7501's DTDC X number; 7602 carries by hand, its slip recording 7601 as held
    m.tables.slip_prints = { data: rows(w) }
    const open = (n: number) => raw(n, `2026-12-07T0${n % 10}:00:00Z`, { displayFulfillmentStatus: 'IN_PROGRESS', fulfillments: [], fulfillmentOrders: { nodes: [{ id: `fo${n}`, status: 'IN_PROGRESS', fulfillmentHolds: [] }] } })
    m.graphql.mockResolvedValueOnce(page([open(7502), open(7602)], null)) // 7501 left, 7601 was cancelled
    expect((await handList(new Date('2026-12-07T09:30:00Z'))).map(row => row.orderName)).toEqual(['Qimati7602'])
    expect([m.graphql.mock.calls.length, m.calls.filter(call => call.table === 'slip_prints' && call.method === 'in' && call.args[0] === 'order_number')]).toEqual([1, []])
  })
})

it('Day keeps a partial outside shipment stopped with one box row and counts only completed orders', async () => {
  vi.stubEnv('OWNER_CANCEL', 'on')
  try {
    const at = '2026-12-07T05:00:00Z', members = [1, 2, 3, 4, 5]
    const sent = [{ status: 'SUCCESS', trackingInfo: [{ company: 'Delhivery', number: '12345678901234' }] }]
    const orders = [raw(1, at, { fulfillments: sent }), raw(2, at, { displayFulfillmentStatus: 'PARTIALLY_FULFILLED', fulfillments: sent }),
      raw(3, at, { cancelledAt: at }), raw(4, at, { displayFulfillmentStatus: 'ON_HOLD', fulfillments: [] }),
      raw(5, at, { displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING', fulfillments: [] })]
    m.tables.slip_prints = { data: orders.map((o, i) => ({ order_id: o.id, order_name: o.name, order_number: members[i], mark: 'CLUB',
      strip: { with: [], heldWith: [], ownerMembers: members, ownerCancel: { number: 'X100001', note: 'Porter', parcel: 1 } } })) }
    m.graphql.mockResolvedValue(page(orders, null))
    const { summary } = await dayView(at.slice(0, 10), false, new Date(at))
    expect(summary).toMatchObject({ orders: 5, cancelled: 1, fulfilled: 1, sent: { delhivery: 1 }, delhivery: { fulfilled: 1, notFulfilled: 0 },
      stopped: ['Qimati1 with 2, 3, 4, 5 · DTDC booking cancelled (Porter). Fulfil outside Loupe. Ask the owner.\nQimati1: already fulfilled\nQimati2: partly fulfilled\nQimati3: cancelled in Shopify, take its pieces out\nQimati4: on hold\nQimati5: not fully paid'] })
    vi.stubEnv('OWNER_CANCEL', undefined)
    expect((await daySummary(at.slice(0, 10))).fulfilled).toBe(2)
  } finally { vi.unstubAllEnvs() }
})

it.each(['missing', 'inaccessible', 'cap', 'field error'])('Day keeps the other stop and red work for a %s member', async mode => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const at = '2026-12-07T05:00:00Z'
    const orders = [1, 3].map(n => raw(n, at, { displayFulfillmentStatus: 'UNFULFILLED', fulfillments: [] }))
    m.tables.slip_prints = { data: [1, 2, 3, 5].map(n => ({ order_id: raw(n, at).id, order_number: n, mark: 'PACK',
      strip: { with: [], heldWith: [], ownerMembers: n === 3 ? (mode === 'field error' ? [3, 5] : [3]) : [1, 2], ownerCancel: { number: n === 3 ? 'X3' : 'X1', note: 'Porter' } } })) }
    m.tables.number_cancels = { data: [{ order_number: 4, courier: 'DTDC', number: 'X4', state: 'due', created_at: at }] }
    m.graphql.mockImplementation(async (q: string, { ids }: { ids: string[] }) => {
      if (!q.includes('StoppedMembers')) return page(orders, null)
      if (mode === 'field error') {
        if (ids.includes(raw(2, at).id)) throw { detail: [{ path: ['nodes', 0] }] }
        return { nodes: [{ id: raw(5, at).id, fulfillmentOrders: { nodes: [] }, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED' }] }
      }
      if (mode === 'inaccessible') throw new Error('unavailable')
      return { nodes: [mode === 'missing' ? null : raw(2, at, { fulfillmentOrders: { nodes: Array(10).fill({ status: 'OPEN' }) } })] }
    })
    const view = await dayView(at.slice(0, 10), false, new Date(at))
    expect(view.summary.stopped).toEqual([expect.stringContaining('Qimati2: could not be read. Ask the owner.'), mode === 'field error' ? expect.stringContaining('Qimati5: already fulfilled') : expect.stringMatching(/^Qimati3 · .*Ask the owner\.$/)])
    expect(view.red).toMatchObject([{ kind: 'cancel', orderName: 'Qimati4' }])
  } finally { vi.unstubAllEnvs() }
})
