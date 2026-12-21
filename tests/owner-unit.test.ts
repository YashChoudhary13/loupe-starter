import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/agent/bookings/cancel/route'
import { autoFulfil } from '@/lib/dispatch/auto'
import { refuseByHand } from '@/lib/dispatch/by-hand'
import { scanParcel } from '@/lib/dispatch/scan'
import { supabasePushStore } from '@/lib/dispatch/store'
import { fulfilTyped, typedDeps } from '@/lib/dispatch/typed'
import { ownerCancelNote, ownerCancelsIn, recoverPackedAlerts } from '@/lib/flow/owner-cancel'
import { raiseAlert, type AlertRow } from '@/lib/flow/alerts'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { checkHoldList, ensureHoldList, holdFingerprint, holdListDue, holdList, holdTotals, printHoldList, underlying, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { react } from '@/lib/flow/react'
import { watch, type WatchDeps } from '@/lib/flow/watch'
import { decideParcel } from '@/lib/slips/club'
import { printedNumber } from '@/lib/slips/render'
import { NOW, PICKED, setup } from './helpers/auto-world'
import { as, onHold, print, X1 } from './helpers/club-world'
import { printWorld, T0 } from './helpers/print-world'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), read: vi.fn(), graphql: vi.fn() }))
vi.mock('@/lib/flow/custody', () => ({ custodyReader: () => async (_: string, ns: string[]) => new Map(ns.map(n => [n, { state: 'unproven' }])) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: vi.fn() }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { graphql = db.graphql; config = { storeDomain: 'test' } } }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ readDispatchOrder: db.read }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => db }))

const members = [7315, 7316, 7317], [a, b, c] = members, apart = 7318
const secret = 'a'.repeat(64), note = 'Porter', day = '2026-12-07'
const stop = { number: X1, note, at: T0.toISOString() }
const post = (order: number) => POST(new Request('https://test.invalid/', { method: 'POST', headers: { authorization: 'Bearer ' + secret },
  body: JSON.stringify({ order, number: X1, note }) }))
const unit = members.map(n => ({ order_id: gid(n), order_number: n, carrying: n === a, settled: false }))
const everyone = () => [slip(a, { number: X1 }, [[c, 'HOLD'], [apart, 'In progress']]), rider(b, a, X1), slip(c, null), slip(apart, { number: 'X999999' })]
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0)
  vi.stubEnv('OWNER_CANCEL', 'on'); vi.stubEnv('AGENT_SECRET', secret); vi.stubEnv('AUTO_FULFIL', undefined)
  db.read.mockImplementation(async (_, id) => shopOrder(Number(id.split('/').at(-1))))
  db.from.mockImplementation(table => {
    let n = 0
    const q = { limit: () => ({ data: [] }), in: () => q, not: () => ({data:[]}), select: () => q, order: () => q, insert: async () => ({}),
      eq: (key: string, value: number) => { if (key === 'order_number') n = value; return q },
      maybeSingle: async () => ({ data: table === 'slip_prints' ? everyone().find(r => r.order_number === n) : null }) }
    return q
  })
  db.rpc.mockImplementation(async fn => ({ data: fn === 'flow_owner_unit' ? unit : 'requested' }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it.each(members)('accepts Qimati%i and checks every member before the single carrier request', async n => {
  expect(await (await post(n)).json()).toEqual({ ok: true, order: a, number: X1, members, state: 'requested' })
  expect(db.read.mock.calls.map(call => call[1])).toEqual(members.map(gid))
  expect(db.rpc).toHaveBeenCalledTimes(2)
  expect(db.rpc).toHaveBeenLastCalledWith('flow_request_cancel', expect.objectContaining({ p_order_id: gid(a), p_order_number: a,
    p_number: X1, p_members: Object.fromEntries(members.map(n => [gid(n), n])) }))
})
it.each(['', 'UNKNOWN', 'PARTIALLY_FULFILLED', 'active fulfilment'])('requires positive evidence from the last rider (%s)', async status => {
  const last = status === 'active fulfilment' ? shopOrder(c, 'OPEN', { fulfillments: [{ id: 'f', status: 'SUCCESS', tracking: [] }] }) : shopOrder(c, status)
  db.read.mockImplementation(async (_, id) => id === gid(c) ? last : shopOrder(a))
  const response = await post(b)
  expect(response.status).toBe(409)
  expect((await response.json()).error).toContain('Qimati7317')
  expect(db.rpc.mock.calls.map(([fn]) => fn)).toEqual(['flow_owner_unit'])
})
it('rejects an unknown status on the reconciliation read as well', async () => {
  db.rpc.mockResolvedValueOnce({ data: unit }).mockResolvedValueOnce({ data: 'verify:' + JSON.stringify({ first: gid(c) }) })
  for (const n of [...members, a, b]) db.read.mockResolvedValueOnce(shopOrder(n))
  db.read.mockResolvedValueOnce(shopOrder(c, 'UNKNOWN'))
  expect((await (await post(a)).json()).error).toContain('could not confirm Qimati7317 is unfulfilled')
  expect(db.rpc).toHaveBeenCalledTimes(2)
})
it('rejects the listed separate X and names a fulfilled member before a write', async () => {
  expect((await post(apart)).status).toBe(409)
  db.read.mockImplementation(async (_, id) => id === gid(c) ? shopOrder(c, 'FULFILLED') : shopOrder(a))
  expect((await (await post(b)).json()).error).toContain('Qimati7317 is already fulfilled')
  expect(db.rpc.mock.calls.map(([fn]) => fn)).toEqual(['flow_owner_unit'])
})
it.each(['busy:7316', 'sent:7316', 'printing:7316', 'reference:7316:Qimati7316-2', 'changed:7316'])('identifies the member for %s', async refusal => {
  db.rpc.mockResolvedValueOnce({ data: unit }).mockResolvedValueOnce({ data: refusal })
  const answer = await post(a)
  expect(answer.status).toBe(409)
  expect((await answer.json()).error).toContain('Qimati7316')
})
it('names the second rider if another send needs verification after reconciliation', async () => {
  db.rpc.mockResolvedValueOnce({ data: unit })
    .mockResolvedValueOnce({ data: 'verify:' + JSON.stringify({ first: gid(b) }) })
    .mockResolvedValueOnce({ data: 'verify:' + JSON.stringify({ second: gid(c) }) })
  const response = await post(a)
  expect(response.status).toBe(409)
  expect((await response.json()).error).toContain('Qimati7317')
  expect(db.rpc.mock.calls[2][1].p_checks).toEqual({ first: 'unfulfilled' })
})
it('re-reads every member for an aged attempt and refuses a rider fulfilled in the meantime', async () => {
  db.rpc.mockResolvedValueOnce({ data: unit }).mockResolvedValueOnce({ data: 'verify:' + JSON.stringify({ attempt: gid(c) }) })
  db.read.mockImplementation(async (_, id) => id === gid(b) && db.read.mock.calls.length > 3 ? shopOrder(b, 'FULFILLED') : shopOrder(a))
  expect((await (await post(a)).json()).error).toContain('Qimati7316 is already fulfilled')
  expect(db.rpc).toHaveBeenCalledTimes(2)
})

function stopped() {
  const slips = everyone().slice(0, 3)
  slips[0].strip.tracking = { number: '', addressKey: '', cancelled: [X1] }
  for (const row of slips) {
    row.strip.ownerMembers = members
    row.strip.ownerCancel = row.order_number === a ? stop : { ...stop, parcel: a }
  }
  return slips
}
it('stops the X, every order barcode, typed and By hand sends, and suppresses every reprint label', async () => {
  const slips = stopped(), w = world(members.map(n => shopOrder(n)), slips)
  const words = 'Qimati7315 + 2 more: DTDC booking cancelled (Porter). '
  for (const code of [X1, ...slips.map(s => s.order_name)]) {
    expect(await scanParcel(code, 'desk', { ...w.deps, ownerCancelNote })).toMatchObject({ fulfilled: 0, bookingStopped: true, say: words + 'Do not give it to DTDC.' })
  }
  const push = vi.fn()
  for (const row of slips) {
    expect(printedNumber(row.strip)).toBeNull()
    expect(refuseByHand(shopOrder(row.order_number), row)).toBe(words + 'Ask the owner.')
    for (const number of [X1, 'D123456', 'X999999']) {
      expect(await fulfilTyped({ orderId: row.order_id, number, travelsWith: [] }, 'desk', { ...typedDeps(push), slipsOf: async () => [row] }))
        .toMatchObject({ ok: false, fulfilled: 0, say: words + 'Ask the owner.' })
    }
  }
  expect(push).not.toHaveBeenCalled()
  expect(w.fulfil).not.toHaveBeenCalled()
})
it('names the unit when a stop wins the lock after a live label read', async () => {
  const w = world([shopOrder(a)], [slip(a, { number: X1 })])
  w.deps.store.claimTracking = supabasePushStore().claimTracking
  db.rpc.mockResolvedValueOnce({ data: 'label:7315:2:Porter' })
  expect((await scanParcel(X1, 'desk', w.deps)).say).toBe('Qimati7315 + 2 more: DTDC booking cancelled (Porter). Do not give it to DTDC.')
  expect(w.fulfil).not.toHaveBeenCalled()
})
it.each(['shadow', 'on'] as const)('records the exact booking before a later stop (%s)', async mode => {
  const s = setup({ mode, orders: [shopOrder(a)], slips: [slip(a, { number: X1 })], trails: { [X1]: PICKED } })
  await autoFulfil(NOW, s.deps)
  const proof = { order: a, booked: '2026-12-07T05:00:00.000Z', by: 'pickup_completed', at: '2026-12-07T11:54:00.000Z' }
  expect(s.last()[X1]).toMatchObject({ proof, decision: mode === 'shadow' ? 'would_fulfil' : 'fulfilled' })
  expect(s.named(mode === 'shadow' ? 'auto.would_fulfil' : 'auto.fulfilled')[0].detail).toMatchObject({ number: X1, proof })
})
it.each(['shadow', 'on'] as const)('keeps the proof when a stop wins after the %s job selected X', async mode => {
  const s = setup({ mode, orders: members.map(n => shopOrder(n)), slips: stopped(), trails: { [X1]: PICKED } })
  s.deps.scan.ownerCancelNote = ownerCancelNote
  s.deps.slips = async () => everyone().slice(0, 3).map(r => ({ ...r, window_day: day, settled_at: null }))
  expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
  expect(s.last()[X1]).toMatchObject({ decision: 'skipped', reason: 'stop', courier: 'DTDC', orders: expect.arrayContaining([a]),
    proof: { by: 'pickup_completed', at: '2026-12-07T11:54:00.000Z' } })
  expect(s.named('auto.skipped')[0].detail.say).toContain('Qimati7315 + 2 more')
  expect(s.w.fulfil).not.toHaveBeenCalled()
})
it('prints one unit, retains underlying holds, and carries the stop until the last outside fulfilment', () => {
  const slips = stopped().map(r => ({ orderId: r.order_id, orderNumber: r.order_number, mark: r.mark, strip: r.strip, heldAt: null }))
  const orders = members.map(n => onHold(as(n)))
  const list = holdList(day, orders, slips, [{ order_id: gid(a), order_number: a, members, ...stop }])
  expect(list).toHaveLength(1)
  expect(holdTotals(list)).toEqual({ held: 1 })
  expect(underlying(list[0])).toHaveLength(3)
  const html = renderHoldList({ id: 'list', day, rows: [{ ...list[0], section: 'keep', reason: 'Old check' }, ...list], printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null })
  expect(html).not.toContain('Old check')
  expect(html).toContain('Qimati7315 with 7316, 7317')
  expect(html).toContain(X1 + ' · Porter')
  expect(holdList('2026-12-08', orders.slice(1), slips.slice(1), [])).toMatchObject([{ orderName: 'Qimati7315', members }])
  expect(holdList('2026-12-08', [], [], [])).toEqual([])
  const settled = new Date(T0.getTime() + 60_000)
  for (const row of stopped()) {
    if (row.order_number === c) row.mark = 'BASELINE'
    const fresh = { ...as(row.order_number), closed: true, cancelledAt: null, fulfillmentStatus: 'FULFILLED',
      fulfillments: [{ id: 'f', status: 'SUCCESS', createdAt: settled.toISOString(), tracking: [{ company: 'Other', number: 'OTHER' }] }] }
    expect(react({ ...row, held_at: null, lines: null, address_key: null }, fresh, settled, { compareFrom: T0.toISOString(), officeClosed: false }))
      .toEqual([{ do: 'drop', reason: 'fulfilled' }, { do: 'settle', at: settled.toISOString() }])
  }
})
it.each(['fulfilled', 'cancelled'])('drops waiting work before each %s settlement and leaves no retry on the next tick', async outcome => {
  const slips = stopped().map(row => ({ ...row, address_key: null, held_at: null, lines: null }))
  const due = new Set(members.map(gid)), settled = new Set<string>()
  const deps: WatchDeps = {
    claim: async () => true, free: vi.fn(async () => {}), stamp: async () => T0.toISOString(), setStamp: vi.fn(async () => {}),
    lastPrintAt: async () => null, addedPages: async () => ({ waiting: [], printed: [] }), editedRows: async () => [],
    updatedSince: async () => members.map(gid), rowsOf: async () => slips.filter(r => !settled.has(r.order_id)),
    readOrders: async () => members.map(n => ({ ...as(n), closed: true, cancelledAt: outcome === 'cancelled' ? T0.toISOString() : null,
      fulfillmentStatus: outcome === 'cancelled' ? 'UNFULFILLED' : 'FULFILLED', fulfillments: [] })),
    dropPages: async (id, reason) => { expect(reason).toBe(outcome); return Number(due.delete(id)) },
    saveRow: async (id, patch) => { expect(due.has(id)).toBe(false); if (patch.settled_at) settled.add(id) },
    queuePage: vi.fn(), requestCancel: vi.fn(), raiseAlert: vi.fn(), record: async () => {},
    oldHoldRows: vi.fn(), sweepRows: vi.fn(), markEdited: vi.fn(),
  }
  expect(await watch(T0, deps)).toMatchObject({ failed: [], changed: 6 })
  expect([...settled]).toEqual(members.map(gid))
  expect(due.size).toBe(0)
  expect(await watch(new Date(T0.getTime() + 180000), deps)).toMatchObject({ failed: [], changed: 0 })
  for (const call of [deps.queuePage, deps.requestCancel, deps.raiseAlert]) expect(call).not.toHaveBeenCalled()
})
it('plans a later order outside the stop without changing the stopped unit', async () => {
  const w = printWorld({ open: members.map(n => as(n)), decide: decideParcel, delhivery: {} })
  await print(w)
  expect(w.row(a).strip.tracking?.number).toBe(X1)
  await w.store.requestCancel({ orderId: gid(a), orderNumber: a, number: X1, courier: 'DTDC', by: 'owner', reason: 'owner' })
  for (const row of stopped()) Object.assign(w.row(row.order_number).strip, { ownerMembers: members, ownerCancel: row.strip.ownerCancel })
  w.state.open.push(as(apart))
  w.advance(60_000)
  expect((await print(w)).rows).toMatchObject([{ order_number: apart, strip: { with: [], heldWith: [] } }])
  expect(w.dtdc!.calls.book.at(-1)?.packed?.map(o => o.id)).toEqual([gid(apart)])
  for (const n of members) {
    const strip = w.row(n).strip
    if (n !== a) expect(strip.ridesOn?.order).toBe(a)
    expect(strip.ownerMembers).toEqual(members)
    expect(strip.ownerCancel?.number).toBe(X1)
  }
})

it.each(['elsewhere', 'here', 'staged'])('B3 checks actual claim members for a partner fulfilled %s', async state => {
  const other = 'X9999999999', number = state === 'here' ? X1 : other
  const done = shopOrder(b, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f', status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
  const w = world([shopOrder(a), done], [slip(a, { number: X1 }, [[b, 'In progress']]), state === 'here' ? rider(b, a, X1) : slip(b, { number: other })])
  if (state === 'staged') w.stage(X1, [a, b])
  w.deps.store.claimTracking = supabasePushStore().claimTracking
  db.rpc.mockImplementation(async (_, args) => ({ data: args.p_members.includes(gid(b)) && number !== X1 ? 'blocked' : 'claimed' }))
  const out = await scanParcel(X1, 'desk', w.deps)
  if (state === 'staged') {
    expect(out.say).toContain('Ungroup')
    expect(db.rpc).not.toHaveBeenCalled()
    expect(w.calls).toEqual([])
  } else {
    expect(out).toMatchObject({ tone: 'green', fulfilled: 1 })
    expect(w.calls).toEqual([`fulfil fo${a}`])
    expect(db.rpc).toHaveBeenCalledWith('flow_claim_tracking', expect.objectContaining({ p_members: (state === 'here' ? [a, b] : [a]).map(gid) }))
  }
})

const number = 'X123456', now = new Date(day + 'T11:03:00Z')
const owner: HoldRow = { orderName: 'Qimati1', number, reason: 'Porter', courier: 'DTDC', section: 'owner' }
const warning = 'Cancelled DTDC bookings could not be read. Ask the owner before giving any parcel to DTDC.'
it('persists a failed window read through cron, view and automatic print, then fills only the missing labels', async () => {
  db.graphql.mockResolvedValue({ nodes: [{ id: 'one', tags: [], financialStatus: 'PAID', fulfillmentStatus: 'OPEN', fulfillmentOrders: { nodes: [] } }] })
  let stored: Record<string, unknown> | null = null, failing = true, warned = false
  db.from.mockImplementation(table => {
    if (table === 'slip_prints') {
      const query = { select: () => query, eq: () => query, in: () => ({ data: [{ order_number: 1, order_id: 'one', strip: {} }] }) }
      return query
    }
    if (table === 'hold_lists') {
      const query = {
        select: () => query, eq: () => query, maybeSingle: async () => ({ data: stored }),
        upsert: (row: object) => { stored = { ...row, id: 'list', printed_at: null }; return { select: () => ({ data: [stored] }) } },
        update: (patch: object) => { Object.assign(stored!, patch); return query },
      }
      return query
    }
    if (table === 'number_cancels') {
      const query = { select: () => query, eq: () => query, order: () => query, gte: () => query,
        lt: () => failing ? { error: {} } : { count: 1, data: [{ order_id: 'one', order_number: 1, note: owner.reason, number }] } }
      return query
    }
    throw new Error(table)
  })
  const deps = { ...holdListDeps(), record: vi.fn(), openOrders: vi.fn(async () => ({ orders: [], truncated: false })),
    markWarningPrinted: async () => { if (warned) return false; warned = true; return true },
    markAutoPrinted: vi.fn(async () => true), markPrinted: vi.fn(async () => { Object.assign(stored!, { printed_at: now.toISOString() }); return true }),
    markChecked: vi.fn(async () => true) }
  expect(await ensureHoldList(day, 'cron', deps)).toMatchObject({ rows: [], ownerUnread: true })
  expect(stored).toMatchObject({ owner_unread: true })
  expect((await holdListFor(day))?.ownerUnread).toBe(true)
  const print = () => printHoldList(now, 'pc', deps, { auto: true })
  expect(renderHoldList(await print())).toContain(warning)
  expect(renderHoldList(await printHoldList(now, 'desk', deps))).toContain(warning)
  expect(deps.markPrinted).not.toHaveBeenCalled()
  expect(deps.markAutoPrinted).not.toHaveBeenCalled()
  await expect(print()).rejects.toThrow('already printed')
  expect(holdListDue(now, { rows: [], autoPrintedAt: null, ownerUnread: true, warningPrinted: true })).toBe(false)
  failing = false
  expect((await holdListFor(day))?.rows).toEqual([owner])
  expect(stored).toMatchObject({ rows: [], owner_unread: true })
  const confirm = () => checkHoldList(day, 'desk', { ...deps, load: holdListFor }, holdFingerprint([owner]))
  await expect(confirm()).rejects.toThrow('Print the hold list first')
  expect(deps.markChecked).not.toHaveBeenCalled()
  const retry = await print()
  expect(renderHoldList(retry)).not.toContain(warning)
  expect(stored).toMatchObject({ owner_unread: false, rows: [owner] })
  expect(retry.rows).toEqual([owner])
  await expect(checkHoldList(day, 'desk', deps, holdFingerprint([]))).rejects.toThrow('The list changed')
  expect(await confirm()).toBe('Hold list checked: 1 parcel.')
  expect(deps.markPrinted).toHaveBeenCalledOnce()
  expect(deps.openOrders).toHaveBeenCalledOnce()
  expect(deps.markAutoPrinted).toHaveBeenCalledOnce()
})

it.each([2, null, undefined])('rejects an incomplete window or missing count (%s)', async count => {
  const q = { select: vi.fn(() => q), eq: () => q, order: () => q, gte: () => q, lt: () => ({ count, data: [owner] }) }
  db.from.mockReturnValue(q)
  await expect(ownerCancelsIn(day)).rejects.toThrow('could not be read')
  expect(q.select).toHaveBeenCalledWith(expect.any(String), { count: 'exact' })
})

it('alerts for the carrier, then both ride shapes and both listing-only members after it settles', async () => {
  const roster = [a, b, c, apart, apart + 1]
  const carrier = slip(a, { cancelled: [X1] }, [[apart, 'In progress']])
  carrier.strip.heldWith = [apart + 1]
  const rows = [carrier, rider(b, a, 'X999999'), rider(c, 9, X1), slip(apart, null), slip(apart + 1, null)]
  for (const row of rows) {
    row.strip.ownerCancel = row === carrier ? stop : { ...stop, parcel: a }
    row.strip.ownerMembers = roster
  }
  const at = T0.toISOString(), settled = new Set<string>()
  const read = vi.fn(async (ids: readonly string[]) => roster.filter(n => ids.includes(gid(n))).map(n => ({
    ...as(n), closed: true, cancelledAt: null, fulfillmentStatus: 'FULFILLED',
    fulfillments: [{ id: 'f' + n, status: 'SUCCESS', createdAt: at, tracking: [{ company: 'DTDC', number: ' ' + X1.toLowerCase() }] }],
  })))
  const deps: WatchDeps = {
    claim: async () => true, free: vi.fn(async () => {}), stamp: async () => at, setStamp: vi.fn(async () => {}), lastPrintAt: async () => null,
    addedPages: async () => ({ waiting: [], printed: [] }), editedRows: async () => [], oldHoldRows: vi.fn(), sweepRows: vi.fn(),
    updatedSince: async () => (settled.size ? roster : [a]).map(gid), readOrders: read,
    rowsOf: async ids => rows.filter(r => ids.includes(r.order_id) && !settled.has(r.order_id))
      .map(row => ({ ...row, held_at: null, lines: null, address_key: null })),
    dropPages: async () => 0, saveRow: async (id, patch) => { if (patch.settled_at) settled.add(id) },
    queuePage: vi.fn(), requestCancel: vi.fn(), raiseAlert: vi.fn(async () => 'raised' as const), record: vi.fn(async () => {}), markEdited: vi.fn(),
  }
  expect((await watch(T0, deps)).failed).toEqual([])
  expect([...settled]).toEqual([gid(a)])
  expect((await watch(new Date(T0.getTime() + 180000), deps)).failed).toEqual([])
  expect(read).toHaveBeenLastCalledWith(roster.slice(1).map(gid))
  expect([...settled]).toEqual(roster.map(gid))
  expect(deps.raiseAlert).toHaveBeenCalledTimes(roster.length)
  for (const n of roster) expect(deps.raiseAlert).toHaveBeenCalledWith({ kind: 'mismatch', orders: [n],
    key: 'mismatch:f' + n, headline: `Qimati${n} was fulfilled with ${X1}, a cancelled number.` })
})

it('refreshes a confirmed owner row, rejects its stale fingerprint and records one new check', async () => {
  const row = { ...owner, orderName: 'Qimati' + a, number: X1, members }
  const stored = { id: 'list', day, rows: [row], checked_at: T0.toISOString(), checked_by: 'desk', printed_at: T0.toISOString(), auto_printed_at: T0.toISOString() }
  const updated = vi.fn(), roster = stopped()
  db.from.mockImplementation(table => {
    const q = { select: () => q, eq: vi.fn(() => q), maybeSingle: async () => ({ data: structuredClone(stored) }),
      in: () => ({ data: roster }), insert: async () => ({}), update: (patch: object) => {
        updated(patch); Object.assign(stored, patch)
        const write = { eq: (key: string, value: unknown) => { if (key === 'checked_at') expect(value).toBe(T0.toISOString()); return write }, select: () => ({ data: [{ id: 'list' }] }) }
        return write
      } }
    return q
  })
  const nodes = members.map(n => ({ id: gid(n), fulfillmentOrders: { nodes: [] }, fulfillmentStatus: 'OPEN', financialStatus: 'PAID', tags: [] }))
  db.graphql.mockResolvedValue({ nodes })
  expect((await holdListFor(day))?.checkedAt).toBe(stored.checked_at)
  Object.assign(nodes[0], { fulfillmentStatus: 'FULFILLED' })
  Object.assign(nodes[1], { cancelledAt: T0.toISOString() })
  Object.assign(nodes[2], { fulfillmentStatus: 'ON_HOLD', financialStatus: 'PENDING' })
  const list = (await holdListFor(day))!
  const warnings = [`Qimati${a}: already fulfilled`, `Qimati${b}: cancelled in Shopify, take its pieces out`, `Qimati${c}: on hold`, `Qimati${c}: not fully paid`]
  expect(list).toMatchObject({ checkedAt: null, checkedBy: null, autoPrintedAt: T0.toISOString(), rows: [{ warnings }] })
  const paper = renderHoldList(list)
  for (const warning of warnings) expect(paper.indexOf(warning)).toBeGreaterThan(paper.indexOf('Porter'))
  expect(updated).not.toHaveBeenCalled()
  await expect(checkHoldList(day, 'desk', holdListDeps(), holdFingerprint([row]))).rejects.toThrow('list changed')
  expect(await checkHoldList(day, 'desk', holdListDeps(), holdFingerprint(list.rows))).toBe('Hold list checked: 1 parcel.')
  expect((await holdListFor(day))?.checkedAt).toBeTruthy()
  expect(updated).toHaveBeenCalledOnce()
  db.graphql.mockResolvedValue({ nodes: nodes.slice(1) })
  roster[0].strip.ownerCancel = { ...stop, pickedUp: true }
  const unread = (await holdListFor(day))!
  expect(unread).toMatchObject({ ownerUnread: true, checkedAt: null, rows: [{ pickedUp: true }] })
  expect(renderHoldList(unread)).toContain('Do not hand it over again: ask the owner.')
})

it('pickup overrides the generic instruction on paper, barcodes, locked claim and recovered team alert', async () => {
  const words = `Qimati${a}: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.`
  const slips = stopped()
  for (const row of slips) row.strip.ownerCancel = { ...row.strip.ownerCancel!, pickedUp: true }
  const w = world([], slips)
  for (const code of [X1, ...slips.map(s => s.order_name)]) {
    expect(await scanParcel(code, 'desk', { ...w.deps, ownerCancelNote })).toMatchObject({ say: words, fulfilled: 0 })
  }
  const live = world([shopOrder(a)], [slip(a, { number: X1 })])
  live.deps.store.claimTracking = supabasePushStore().claimTracking
  db.rpc.mockResolvedValueOnce({ data: 'pickup:7315:2:Porter' })
  expect((await scanParcel(X1, 'desk', live.deps)).say).toBe(words)
  const rows = holdList(day, [onHold(as(c))], [{ orderId: gid(c), orderNumber: c, mark: 'PACK', strip: slips[2].strip, heldAt: null }], [])
  const html = renderHoldList({ day, id: 'list', rows, checkedAt: null, checkedBy: null, printedAt: null, printedBy: null, autoPrintedAt: null })
  expect(html).toContain(words)
  expect(html).not.toContain('DTDC booking cancelled')
  expect(holdFingerprint(rows)).not.toBe(holdFingerprint([{ ...rows[0], pickedUp: undefined }]))
  db.rpc.mockResolvedValueOnce({ data: [{ order_number: a, ...stop, picked_up: true }] })
  await recoverPackedAlerts()
  expect(raiseAlert).toHaveBeenCalledWith(expect.objectContaining({ headline: words, key: 'owner_cancel_late:' + X1 }))
})

it('rechecks pickup wording after claiming a queued late alert', async () => {
  const { resendDue } = await vi.importActual<typeof import('@/lib/flow/alerts')>('@/lib/flow/alerts')
  const due: AlertRow = { id: 'late', key: 'owner_cancel_late:' + X1, kind: 'owner_cancel_late', orders: [a], channels: ['team'],
    headline: 'Stop active. Take it out of the packed stack.', lines: [], tries: 1, sent: {}, created_at: T0.toISOString(),
    next_try_at: T0.toISOString(), sent_at: null, resolved_at: null, resolved_by: null, resolution: null, note: null }
  const headline = `Qimati${a}: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.`
  const sent: string[] = []
  const result = await resendDue({
    now: () => T0, env: { BOT_ALERT_WEBHOOK_URL: 'https://test.invalid/', BOT_WEBHOOK_SECRET: 'test' },
    post: async (_, init) => { sent.push(JSON.parse(String(init.body)).text); return Response.json({ ok: true, sent: 2 }) },
    store: { due: async () => [due], claim: async () => true, get: async () => ({ ...due, tries: 2, headline }),
      save: vi.fn(), record: vi.fn(), insert: vi.fn(), open: vi.fn(), resolve: vi.fn() },
  })
  expect(result.sent).toBe(1)
  expect(sent).toEqual([headline])
})

it.each(['fulfillmentOrders', 'fulfillments', 'incomplete'])('rejects a capped or incomplete %s on a listing-only member', async field => {
  const order = shopOrder(c)
  if (field === 'incomplete') order.fulfillmentOrdersComplete = false
  else Object.assign(order, { [field]: Array(field === 'fulfillments' ? 50 : 10).fill({ status: 'CANCELLED' }) })
  db.read.mockImplementation(async (_, id) => id === gid(c) ? order : shopOrder(a))
  expect((await (await post(a)).json()).error).toContain('could not confirm Qimati7317')
  expect(db.rpc).toHaveBeenCalledTimes(1)
})

it.each(['before', 'during', 'after'])('shadow delivers pickup once when evidence lands %s the first team send', async when => {
  const prior = when === 'before'
  vi.stubEnv('AUTO_FULFIL', 'shadow')
  const { raise, resendDue } = await vi.importActual<typeof import('@/lib/flow/alerts')>('@/lib/flow/alerts')
  const headline = 'Stop active. Take it out of the packed stack.'
  const pickup = `Qimati${a}: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.`
  const input = { kind: 'owner_cancel_late' as const, key: 'owner_cancel_late:' + X1, orders: [a], headline }
  const sent = new Map<string, string>()
  let row: AlertRow
  const deps: import('@/lib/flow/alerts').AlertDeps = {
    now: () => T0, env: { BOT_ALERT_WEBHOOK_URL: 'https://test.invalid/', BOT_WEBHOOK_SECRET: 'test' },
    post: async (_, init) => {
      const { list, text, key } = JSON.parse(String(init.body))
      expect(list).toBe('team')
      if (when === 'during') row.headline = pickup
      if (!sent.has(key)) sent.set(key, text) // the door deduplicates by key
      return Response.json({ ok: true, sent: 2 })
    },
    store: {
      insert: async alert => {
        row = { ...alert, id: 'late', sent: {}, created_at: T0.toISOString(), sent_at: null,
          resolved_at: null, resolved_by: null, resolution: null, note: null }
        const inserted = { ...row }
        if (prior) row.headline = pickup
        return inserted
      },
      get: async () => ({ ...row }),
      due: async () => row.next_try_at ? [{ ...row }] : [], claim: async () => { row.tries++; return true },
      save: async (_, tries, settled, words) => {
        if (row.tries === tries && (!words || words === row.headline)) Object.assign(row, settled)
      },
      record: vi.fn(), open: vi.fn(), resolve: vi.fn(),
    },
  }
  await raise(input, deps)
  expect([...sent.values()]).toEqual([prior ? pickup : headline])
  if (when === 'after') {
    // D222-checks.sql verifies that only the first proof rearms the delivered row.
    Object.assign(row!, { headline: pickup, tries: 0, sent: {}, next_try_at: T0.toISOString(), sent_at: null })
  }
  await resendDue(deps)
  expect((await resendDue(deps)).due).toBe(0)
  expect([...sent.values()]).toEqual(prior ? [pickup] : [headline, pickup])
})

it.each([undefined, 'guard', 'on'])('scopes all courier scan proof events (%s)', async setting => {
  vi.stubEnv('OWNER_CANCEL', setting)
  const { autoDeps } = await import('@/lib/dispatch/auto-store')
  const insert = vi.fn(async () => ({ error: null }))
  db.from.mockReturnValue({ insert })
  const detail = { number: X1, courier: 'DTDC', orders: [a], proof: { at: NOW.toISOString(), by: 'pickup_completed' } }
  await autoDeps('shadow').record('auto.skipped', detail, 'courier scan')
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({ entity_type: 'order_flow',
    detail: { ...detail, shop_domain: 'test' } }))
})
