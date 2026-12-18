import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlipPrintRow } from '@/lib/slips/types'
import type { TypedDeps } from '@/lib/dispatch/typed'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { order } from './helpers/print-world'

const db = vi.hoisted(() => ({ alert: vi.fn(), rpc: vi.fn(), insert: vi.fn(), from: vi.fn(), read: vi.fn() }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: db.alert }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'test' } } }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ readDispatchOrder: db.read }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => db }))
import { ALERT_CHANNELS } from '@/lib/flow/types'
import { autoFulfil } from '@/lib/dispatch/auto'
import { setup, NOW, PICKED } from './helpers/auto-world'
import { pushParcel } from '@/lib/dispatch/push'
import { supabasePushStore } from '@/lib/dispatch/store'
import { supabasePrintStore } from '@/lib/slips/store'
import { POST } from '@/app/api/agent/bookings/cancel/route'
import { ownerNote, requestCancel } from '@/lib/flow/cancels'
import { ownerCancelNote, replacementOrders } from '@/lib/flow/owner-cancel'
import { handRows } from '@/lib/flow/summary'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { holdList, printHoldList, SECTION_ORDER, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { scanParcel } from '@/lib/dispatch/scan'
import { fulfilTyped, typedDeps } from '@/lib/dispatch/typed'

const n = 10377, number = 'X1000010377', day = '2026-12-18', secret = 'c'.repeat(64)
const body = { order: n, note: '  own pickup  ' }
const post = (input: unknown = body, auth = secret) => POST(new Request('https://test.invalid/api/agent/bookings/cancel', {
  method: 'POST', headers: { authorization: 'Bearer ' + auth }, body: JSON.stringify(input),
}))
const success = { ok: true, order: n, number, state: 'requested' }
const now = new Date('2026-12-18T09:00:00Z'), cutoff = new Date('2026-12-18T11:01:00Z')
const owner = { shop_domain: 'test', order_id: gid(n), courier: 'DTDC', number, reason: 'owner', note: 'own pickup', state: 'due' as 'due' | 'done' | 'picked_up', created_at: now.toISOString() }
let row: SlipPrintRow, cancels: typeof owner[], stored: HoldRow[] | null
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  vi.stubEnv('OWNER_CANCEL', 'on'); vi.stubEnv('AGENT_SECRET', secret); vi.stubEnv('AUTO_FULFIL', undefined)
  vi.resetAllMocks()
  row = slip(n, { number }); cancels = []; stored = null
  db.alert.mockResolvedValue('raised')
  db.read.mockResolvedValue(shopOrder(n))
  db.from.mockImplementation((table: string) => {
    let data: Record<string, unknown>[] = table === 'slip_prints' ? [{ ...row, shop_domain: 'test', window_day: day }]
      : table === 'hold_lists' ? stored ? [{ day, shop_domain: 'test', rows: stored }] : [] : cancels
    const query = {
      select: () => query, order: () => query, limit: () => query, insert: db.insert,
      eq: (key: string, value: unknown) => { data = data.filter(item => item[key] === value); return query },
      neq: (key: string, value: unknown) => { data = data.filter(item => item[key] !== value); return query },
      in: (key: string, values: unknown[]) => { data = data.filter(item => values.includes(item[key])); return query },
      gte: (key: string, value: string) => { data = data.filter(item => String(item[key]) >= value); return query },
      lt: (key: string, value: string) => { data = data.filter(item => String(item[key]) < value); return query },
      maybeSingle: async () => ({ data: data[0], error: null }),
      then: (resolve: (value: unknown) => unknown) => resolve({ data, error: null }),
    }
    return query
  })
  db.insert.mockResolvedValue({ error: null })
  db.rpc.mockImplementation(async () => {
    row = slip(n, { cancelled: [number] }); row.strip.ownerCancel = { number, note: owner.note, at: new Date().toISOString() }; cancels.unshift({ ...owner, created_at: new Date().toISOString() })
    return { data: 'requested', error: null }
  })
})
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

describe('D222 agent cancellation', () => {
  it('uses agent auth before reading anything', async () => {
    for (const auth of ['', 'bad']) expect((await post(body, auth)).status).toBe(401)
    vi.stubEnv('AGENT_SECRET', undefined)
    expect((await post()).status).toBe(401)
    expect(db.from).not.toHaveBeenCalled()
  })
  it('accepts only 1–40 trimmed letters, spaces and the four punctuation marks', async () => {
    for (const note of ['P', 'Porter - gate', "driver's pickup, A.", 'a'.repeat(40)]) expect(ownerNote(' ' + note + ' ')).toBe(note)
    for (const note of [null, 1, undefined, ' ', 'a'.repeat(41), 'A1', 'A@B', 'A/B', 'A#', '\tA', 'A\n', 'one\ntwo', 'a\tb', '✈', 'A\x7f', 'A1234567B', '0'.repeat(5) + '-' + '0'.repeat(5)]) {
      expect(ownerNote(note)).toBeNull()
      expect((await post({ order: n, note })).status).toBe(400)
    }
    for (const order of ['10377', 0, -1, 1.5, 2147483648]) expect((await post({ order, note: 'Porter' })).status).toBe(400)
    expect(db.from).not.toHaveBeenCalled()
  })
  it('removes the number, records one event, and returns the real state on retry', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    expect(await (await post()).json()).toEqual(success)
    expect(await (await post()).json()).toEqual({ ...success, state: 'due' })
    cancels[0].state = 'done'
    expect(await (await post({ ...body, number })).json()).toEqual({ ...success, state: 'done' })
    expect(db.alert).not.toHaveBeenCalled()
    expect((await post({ order: n, note: 'Porter' })).status).toBe(409)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_request_cancel', {
      p_shop: 'test', p_order_id: gid(n), p_order_number: n, p_number: number, p_courier: 'DTDC', p_note: 'own pickup', p_reason: 'owner', p_by: 'agent',
    })
    expect(db.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'cancel.requested', actor: 'agent', detail: { order: n, courier: 'DTDC', number, reason: 'owner' } }))
  })
  it('accepts yesterday’s unsettled parcel and warns the team once per label at or after cutoff', async () => {
    expect((await post({ ...body, order: n + 1 })).status).toBe(409)
    vi.setSystemTime(new Date('2026-12-19T11:01:00Z'))
    expect((await post({ ...body, number })).status).toBe(200)
    expect(db.alert).toHaveBeenCalledExactlyOnceWith({ kind: 'owner_cancel_late', key: `owner_cancel_late:${number}`, orders: [n],
      headline: 'Qimati10377: DTDC booking cancelled (own pickup). Take it out of the packed stack.' })
    expect(ALERT_CHANNELS.owner_cancel_late).toEqual(['team'])
    await post({ ...body, number })
    expect(new Set(db.alert.mock.calls.map(([input]) => input.key))).toEqual(new Set([`owner_cancel_late:${number}`]))
  })
  it('alerts after an early snapshot and after an RPC crossing the cutoff', async () => {
    stored = []
    expect((await post()).status).toBe(200)
    expect(db.alert).toHaveBeenCalledTimes(1)
    stored = null
    row = slip(n, { number: 'X1000010378' })
    db.rpc.mockImplementationOnce(async () => { vi.setSystemTime(cutoff); return { data: 'requested' } })
    expect((await post()).status).toBe(200)
    expect(db.alert).toHaveBeenCalledTimes(2)
  })
  it('never retargets an expected number, and refuses invalid numbers and settled slips', async () => {
    for (const bad of [null, 1, 'D1000010377', 'X']) expect((await post({ ...body, number: bad })).status).toBe(400)
    row.strip.tracking!.number = 'X1000010378'
    expect((await post({ ...body, number })).status).toBe(409)
    Object.assign(row, { settled_at: now.toISOString() })
    expect((await post()).status).toBe(409)
    expect(db.rpc).not.toHaveBeenCalled()
  })
  it('recovers a failed late alert on replay without cancelling twice', async () => {
    vi.setSystemTime(cutoff)
    db.alert.mockResolvedValueOnce('failed')
    expect((await post()).status).toBe(503)
    expect(await (await post({ ...body, number })).json()).toMatchObject({ state: 'due' })
    expect(db.rpc).toHaveBeenCalledTimes(1)
    expect(db.alert).toHaveBeenCalledTimes(2)
  })
  it('reports a locked claim or names every rider and listed partner from SQL', async () => {
    for (const [data, words] of [['busy', 'a scan is fulfilling it right now'], ['club:10378,10379', 'Qimati10378, Qimati10379']]) {
      db.rpc.mockResolvedValueOnce({ data })
      const response = await post()
      expect(response.status).toBe(409)
      expect((await response.json()).error).toContain(words)
    }
    expect(db.insert).not.toHaveBeenCalled()
  })
  it('refuses D stickers, Delhivery, riders, ambiguous boxes and absent or dead numbers without writing', async () => {
    const d = slip(n, null); d.strip.dTracking = true
    for (const [candidate, words] of [
      [d, 'D sticker'], [slip(n, { number: 'D1000010377' }), 'D sticker'],
      [slip(n, { courier: 'Delhivery', number: '12345678901234' }), 'Delhivery'],
      [rider(n, 10375, number), 'Qimati10375'], [slip(n, null), 'no live'],
      [slip(n, { cancelled: [number] }), 'no live'], [slip(n, { number, boxes: [{ number: 'X1000010378' }] }), 'multiple boxes'],
    ] as const) {
      row = candidate
      const response = await post()
      expect(response.status).toBe(409); expect((await response.json()).error).toContain(words)
    }
    expect(db.rpc).not.toHaveBeenCalled(); expect(db.insert).not.toHaveBeenCalled()
  })
  it('checks Shopify and fails closed for an existing fulfilment or unread order', async () => {
    db.read.mockResolvedValueOnce(shopOrder(n, 'FULFILLED')).mockRejectedValueOnce(new Error('unavailable'))
    expect((await (await post()).json()).error).toContain('already fulfilled')
    expect((await post()).status).toBe(503)
    expect(db.rpc).not.toHaveBeenCalled()
  })
  it('does not claim a concurrent ordinary cancel or change its reason', async () => {
    db.rpc.mockResolvedValueOnce({ data: 'unknown' })
    cancels = [{ ...owner, reason: 'address' }]
    expect((await post()).status).toBe(409)
    expect(db.insert).not.toHaveBeenCalled()
  })
  it('recognises the same request winning the row lock, without a second event', async () => {
    db.rpc.mockImplementationOnce(async () => { cancels.push(owner); return { data: 'unknown' } })
    expect(await (await post()).json()).toEqual({ ...success, state: 'due' })
    expect(db.insert).not.toHaveBeenCalled()
  })
})

const scans = async () => {
  const w = world([], [row])
  const deps = { ...w.deps, ownerCancelNote }
  const outcomes = await Promise.all([number, 'Qimati10377'].map(code => scanParcel(code, 'desk', deps)))
  expect(w.fulfil).not.toHaveBeenCalled()
  return outcomes.map(({ tone, say, fulfilled }) => ({ tone, say, fulfilled }))
}
const hand = () => handRows([order(n)], [row], [], cutoff)
const typed = (tracking: string, carrier = 'Tirupati Courier') => {
  const push = vi.fn(async () => [{ orderName: row.order_name, orderId: row.order_id, status: 'fulfilled' as const, message: 'Fulfilled.' }])
  const w = world([], [row]), stage = vi.fn(async () => { w.stage(tracking, [n]) })
  const deps: TypedDeps = { ...typedDeps(push), slipsOf: async () => [row], slipsByNumbers: async () => [], liveSlips: async () => [], cancelledSlips: async () => [],
    ordersWith: async () => [], stage, parcelRowsOf: w.deps.parcelRowsOf }
  return { stage, push, outcome: fulfilTyped({ orderId: gid(n), number: tracking, carrier, travelsWith: [] }, 'desk', deps) }
}

describe('D222 after the number leaves the row', () => {
  beforeEach(async () => { expect((await post()).status).toBe(200) })
  it('stops either barcode with the exact instruction, without fulfilment', async () => {
    expect(await scans()).toEqual(Array(2).fill({ tone: 'red', say: 'Qimati10377: DTDC booking cancelled (own pickup). Do not give it to DTDC.', fulfilled: 0 }))
  })
  it('only explicit reversal retires the order warning, while the old label still stops', async () => {
    row.strip.tracking!.number = 'X1000010378'
    expect((await scans()).every(result => result.say.includes('own pickup'))).toBe(true)
    const w = world([shopOrder(n)], [row])
    expect((await scanParcel('X1000010378', 'desk', { ...w.deps, ownerCancelNote })).say).toContain('own pickup')
    expect(w.fulfil).not.toHaveBeenCalled()
    delete row.strip.ownerCancel
    expect((await scans()).map(result => result.say)).toEqual([
      'Qimati10377: DTDC booking cancelled (own pickup). Do not give it to DTDC.',
      'That is the order barcode. Scan the tracking barcode.',
    ])
    expect(await replacementOrders([row])).toEqual(new Set())
  })
  it('rejects DTDC and picked-up replacements before staging', async () => {
    const d = typed('D1000010377', 'DTDC')
    expect(await d.outcome).toMatchObject({ ok: false })
    expect(d.stage).not.toHaveBeenCalled()
    cancels[0].state = 'picked_up'
    expect(await replacementOrders([row])).toEqual(new Set())
    const other = typed('123456789012')
    expect(await other.outcome).toMatchObject({ ok: false })
    expect(other.stage).not.toHaveBeenCalled()
    expect(await (await post()).json()).toMatchObject({ state: 'picked_up' })
  })
  it('allows the new carrier and number on the Hand list and never the cancelled X', async () => {
    expect(handRows([order(n)], [row], [], cutoff, await replacementOrders([row]))).toMatchObject([{ courier: 'Replacement' }])
    const dead = typed(' x10000 10377 ')
    expect(await dead.outcome).toMatchObject({ ok: false, fulfilled: 0, say: expect.stringContaining('was cancelled') })
    expect(dead.stage).not.toHaveBeenCalled()
    const real = typed('123456789012')
    expect(await real.outcome).toMatchObject({ ok: true, fulfilled: 1 })
    expect(real.push).toHaveBeenCalledWith(expect.any(String), 'desk', { tracking: '123456789012', carrier: 'Tirupati Courier', orderIds: [gid(n)] })
    cancels.unshift({ ...owner, reason: 'hold', number: 'X1000010378' })
    expect(await replacementOrders([row])).toEqual(new Set())
  })
  it('prints a list with just this line, within the half-open window, ignoring other reasons', async () => {
    cancels = [{ ...owner, created_at: cutoff.toISOString() }, { ...owner, reason: 'address' }, { ...owner, reason: 'club' }, { ...owner, reason: 'hold' },
      { ...owner, created_at: '2026-12-17T11:01:00.000Z', note: 'Porter\'s pickup' }, { ...owner, created_at: '2026-12-17T11:00:59.999Z' }]
    const deps = holdListDeps()
    expect(await deps.ownerCancels!(day)).toHaveLength(1)
    const list = await printHoldList(cutoff, 'desk', { ...deps, load: async () => null, openOrders: async () => ({ orders: [order(n)], truncated: false }),
      save: async (day, rows) => ({ made: true, list: { id: 'l', day, rows: [...rows], printedAt: null, printedBy: null, checkedAt: null, checkedBy: null, autoPrintedAt: null } }),
      markPrinted: async () => true, record: vi.fn() })
    expect(list.rows).toEqual([{ orderName: 'Qimati10377', section: 'owner', courier: 'DTDC', number, reason: "Porter's pickup"  }])
    expect(renderHoldList(list)).toMatch(/DTDC booking cancelled: do not give to DTDC.*class=box.*10377.*X1000010377 · Porter.*pickup/)
  })
  it('lists a held order once, ahead of other holds, and restores its hold on a stored reprint when disabled', async () => {
    const held = [n, n + 1].map(id => order(id, { createdAt: now.toISOString(), fulfillmentStatus: 'ON_HOLD' }))
    const slips = [{ orderId: gid(n), orderNumber: n, mark: row.mark, strip: row.strip, heldAt: null }]
    expect(SECTION_ORDER.slice(0, 4)).toEqual(['keep', 'pages', 'owner', 'brought'])
    expect(holdList(day, held, slips, [owner, owner]).map(r => r.section)).toEqual(['owner', 'window'])
    row.strip.tracking!.number = 'X1000010378'
    stored = holdList(day, held, slips, [owner])
    expect(stored.map(r => r.section)).toEqual(['owner', 'window'])
    delete row.strip.ownerCancel
    expect(holdList(day, held, slips, [owner]).map(r => r.section)).toEqual(['window', 'window'])
    vi.stubEnv('OWNER_CANCEL', undefined)
    expect((await holdListFor(day))?.rows).toEqual(holdList(day, held, slips))
  })
  it('keeps the instruction on later lists for open orders until the admin reverses it', () => {
    const slips = [{ orderId: gid(n), orderNumber: n, mark: row.mark, strip: row.strip, heldAt: null }]
    const later = () => holdList('2026-12-21', [order(n)], slips, [])
    expect(later()).toMatchObject([{ number, section: 'owner', reason: owner.note }])
    delete row.strip.ownerCancel
    expect(later()).toEqual([])
  })
  it('unset restores the old route, scans, hand refusal, list and seven-argument RPC', async () => {
    vi.stubEnv('OWNER_CANCEL', undefined)
    db.from.mockClear(); db.rpc.mockClear()
    expect((await post()).status).toBe(404)
    expect(await scans()).toEqual([{ tone: 'red', say: 'This number was cancelled. Do not send this parcel with this slip.', fulfilled: 0 },
      { tone: 'amber', say: 'That is the order barcode. Scan the tracking barcode.', fulfilled: 0 }])
    expect(await typed('123456789012').outcome).toMatchObject({ ok: false, say: "Qimati10377's number was cancelled and its new slip has not printed. Do not send this parcel with this slip. Nothing was sent." })
    expect(hand()).toEqual([]); expect(holdListDeps().ownerCancels).toBeUndefined()
    expect(db.from).not.toHaveBeenCalled()
    stored = [{ orderName: row.order_name, courier: 'DTDC', number, section: 'owner', reason: owner.note }]
    expect((await holdListFor(day))?.rows).toEqual([])
    const input = { orderId: gid(n), orderNumber: n, courier: 'DTDC', number, by: 'desk' } as const
    expect(await requestCancel({ ...input, reason: 'owner', deliberate: true, note: owner.note })).toBe('unknown')
    expect(db.rpc).not.toHaveBeenCalled()
    await requestCancel({ ...input, reason: 'hold' })
    expect(db.rpc.mock.calls[0][1]).not.toHaveProperty('p_note')
  })
})

describe('D222 final writes', () => {
  it.each(['before', 'after'])('blocks full-list Push staged %s the cancellation, even on a different order', async timing => {
    const id = timing === 'before' ? n : n + 1
    const w = world([shopOrder(id)], [row])
    if (timing === 'before') w.stage(number, [id])
    await post()
    if (timing === 'after') w.stage(number, [id])
    db.rpc.mockResolvedValueOnce({ data: 'blocked' })
    const store = { ...w.deps.store, claimTracking: supabasePushStore().claimTracking }
    const results = await pushParcel(w.parcels[0].id, 'desk', { ...w.deps, store, marksOf: async () => new Map() },
      { tracking: number, carrier: 'DTDC', orderIds: [gid(id)] })
    expect(db.rpc).toHaveBeenLastCalledWith('flow_claim_tracking', expect.objectContaining({ p_row: w.rows[0].id,
      p_order_id: gid(id), p_source: null, p_number: number, p_carrier: 'DTDC', p_boxes: [] }))
    expect(results[0]).toMatchObject({ status: 'failed', message: expect.stringContaining('cancelled') })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('runs the courier job through the guarded claim and stops a reassignment even in shadow', async () => {
    const s = setup({ orders: [shopOrder(n)], slips: [row], trails: { [number]: PICKED } })
    s.deps.scan.ownerCancelNote = ownerCancelNote
    s.deps.scan.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: 'blocked' })
    expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0 })
    expect(db.rpc).toHaveBeenCalledWith('flow_claim_tracking', expect.objectContaining({ p_source: gid(n), p_number: number }))
    expect(s.w.fulfil).not.toHaveBeenCalled()
    row.strip.ownerCancel = { number: 'X1000000001', note: 'Porter' }
    const shadow = setup({ mode: 'shadow', orders: [shopOrder(n)], slips: [row], trails: { [number]: PICKED } })
    shadow.deps.scan.ownerCancelNote = ownerCancelNote
    expect(await autoFulfil(NOW, shadow.deps)).toMatchObject({ wouldFulfil: 0, fulfilled: 0 })
  })
  it.each(['claimed', 'busy', 'unrecognised'])('only a successful locked claim sends a live scan (%s)', async answer => {
    const w = world([shopOrder(n)], [row])
    w.deps.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: answer })
    const out = await scanParcel(number, 'desk', { ...w.deps, ownerCancelNote })
    expect(out.fulfilled).toBe(answer === 'claimed' ? 1 : 0)
    expect(w.fulfil).toHaveBeenCalledTimes(out.fulfilled)
  })
  it('rechecks the live carrying slip at claim even after a successful scan lookup', async () => {
    const w = world([shopOrder(n)], [row])
    w.deps.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: 'blocked' })
    const out = await scanParcel(number, 'desk', { ...w.deps, ownerCancelNote })
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_claim_tracking', expect.objectContaining({
      p_order_id: gid(n), p_source: gid(n), p_number: number, p_carrier: 'DTDC', p_boxes: [],
    }))
    expect(out.fulfilled).toBe(0)
    expect(w.fulfil).not.toHaveBeenCalled()
    vi.stubEnv('OWNER_CANCEL', undefined)
    expect(supabasePushStore().claimTracking).toBeUndefined()
  })
  it('stops a parcel with a cancelled partner, leaving an ordinary rider barcode amber', async () => {
    await post()
    const carrier = slip(n + 1, { number: 'X1000010378' }, [[n, 'In progress']])
    const w = world([shopOrder(n), shopOrder(n + 1), shopOrder(n + 2)], [row, carrier, rider(n + 2, n + 1, 'X1000010378')])
    const deps = { ...w.deps, ownerCancelNote }
    expect(await scanParcel('X1000010378', 'desk', deps)).toMatchObject({ tone: 'red', say: expect.stringContaining('own pickup') })
    expect(await scanParcel('Qimati10379', 'desk', deps)).toMatchObject({ tone: 'amber', fulfilled: 0 })
    expect(w.fulfil).not.toHaveBeenCalled()
  })
  it('guards rider writes, reference recovery and booking persistence only when enabled', async () => {
    const store = supabasePrintStore()
    db.rpc.mockResolvedValue({ data: null })
    const rides = { order: n, courier: 'DTDC' as const, number }
    const booking = { pageId: 'page', token: 'token', orderId: gid(n), orderNumber: n, courier: rides.courier,
      number, by: 'desk', tracking: { number }, patch: {}, riders: [gid(n + 1)], packed: [n + 1], rides }
    await store.patchStrip(gid(n + 1), { ridesOn: rides })
    await store.setTracking(gid(n), { ref: 'ref' })
    expect(await store.book(booking)).toBeNull()
    expect(db.rpc.mock.calls.map(([fn]) => fn)).toEqual(['flow_owner_patch', 'flow_owner_patch', 'flow_owner_book'])
    expect(db.rpc.mock.calls[2][1]).toMatchObject({ p_riders: booking.riders, p_packed: booking.packed, p_number: number })
    vi.stubEnv('OWNER_CANCEL', undefined)
    await store.patchStrip(gid(n + 1), { ridesOn: rides })
    await store.setTracking(gid(n), { ref: 'ref' })
    await store.book(booking)
    expect(db.rpc.mock.calls.slice(3).map(([fn]) => fn)).toEqual(['flow_patch_strip', 'flow_set_tracking', 'flow_book'])
    expect(db.rpc.mock.calls[5][1]).not.toHaveProperty('p_packed')
  })
})
