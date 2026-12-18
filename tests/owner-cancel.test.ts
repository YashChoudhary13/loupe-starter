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
import { POST as cron } from '@/app/api/cron/number-cancels/route'
import { POST } from '@/app/api/agent/bookings/cancel/route'
import { ownerNote, requestCancel } from '@/lib/flow/cancels'
import { ownerCancelNote } from '@/lib/flow/owner-cancel'
import { handRows } from '@/lib/flow/summary'
import { holdListDeps, holdListFor } from '@/lib/flow/hold-list-store'
import { checkNote, ensureHoldList, holdList, printHoldList, SECTION_ORDER, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { scanParcel } from '@/lib/dispatch/scan'
import { fulfilTyped, typedDeps } from '@/lib/dispatch/typed'

const n = 10377, number = 'X1000010377', day = '2026-12-18', secret = 'c'.repeat(64)
const body = { order: n, number, note: '  own pickup  ' }
const post = (input: unknown = body, auth = secret) => POST(new Request('https://test.invalid/api/agent/bookings/cancel', {
  method: 'POST', headers: { authorization: 'Bearer ' + auth }, body: JSON.stringify(input),
}))
const blocked = 'Qimati10377: DTDC booking cancelled (own pickup). Ask the owner.'
const success = { ok: true, order: n, number, state: 'requested' }
const now = new Date('2026-12-18T09:00:00Z'), cutoff = new Date('2026-12-18T11:01:00Z')
const owner = { shop_domain: 'test', order_id: gid(n), order_number: n, courier: 'DTDC', number, reason: 'owner', note: 'own pickup', state: 'due' as 'due' | 'done' | 'picked_up', created_at: now.toISOString() }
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
      expect((await post({ order: n, number, note })).status).toBe(400)
    }
    for (const order of ['10377', 0, -1, 1.5, 2147483648]) expect((await post({ order, number, note: 'Porter' })).status).toBe(400)
    expect(db.from).not.toHaveBeenCalled()
  })
  it('removes the number, records one event, and returns the real state on retry', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    expect(await (await post()).json()).toEqual(success)
    expect(await (await post()).json()).toEqual({ ...success, state: 'due' })
    cancels[0].state = 'done'
    expect(await (await post({ ...body, number })).json()).toEqual({ ...success, state: 'done' })
    expect(db.alert).not.toHaveBeenCalled()
    expect((await post({ order: n, number, note: 'Porter' })).status).toBe(409)
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_request_cancel', {
      p_shop: 'test', p_order_id: gid(n), p_order_number: n, p_number: number, p_courier: 'DTDC', p_note: 'own pickup', p_reason: 'owner', p_by: 'agent', p_resolved: false, p_read_at: now.toISOString(), p_checks: {},
    })
    expect(db.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'cancel.requested', actor: 'agent', detail: { order: n, courier: 'DTDC', number, reason: 'owner' } }))
  })
  it('replays only the exact old request even when another courier has replaced the X', async () => {
    await post()
    cancels[0].state = 'done'
    row = slip(n, { number: '12345678901234', courier: 'Delhivery' })
    expect(await (await post()).json()).toEqual({ ...success, state: 'done' })
    expect((await post({ ...body, note: 'Different' })).status).toBe(409)
    expect(db.read).toHaveBeenCalledTimes(1)
    expect(db.rpc).toHaveBeenCalledTimes(1)
  })
  it('only forwards named separate partners, with the agent audit', async () => {
    for (const separate of [true, [n], ['1'], [0], [1, 1]]) expect((await post({ ...body, separate })).status).toBe(400)
    expect((await post({ ...body, separate: [n + 1] })).status).toBe(200)
    expect(db.rpc).toHaveBeenCalledWith('flow_request_cancel', expect.objectContaining({ p_separate: [n + 1] }))
    expect(db.insert).not.toHaveBeenCalled() // SQL writes the event once, atomically.
  })
  it('reports a historical reference and accepts only an explicit boolean acknowledgement', async () => {
    db.rpc.mockResolvedValueOnce({ data: 'reference:Qimati10377-2' })
    expect((await (await post()).json()).error).toBe('An earlier booking request for this order never got its answer (Qimati10377-2). Check DTDC for it, then cancel again with `resolved: true`.')
    expect((await post({ ...body, resolved: 'true' })).status).toBe(400)
    expect((await post({ ...body, resolved: true })).status).toBe(200)
    expect(db.rpc).toHaveBeenLastCalledWith('flow_request_cancel', expect.objectContaining({ p_resolved: true, p_by: 'agent' }))
  })
  it('reconciles only the exact aged attempts after checking every actual send target', async () => {
    db.rpc.mockResolvedValueOnce({ data: 'verify:' + JSON.stringify({ a: gid(n), b: gid(n + 1), c: gid(n) }) }).mockResolvedValueOnce({ data: 'reconciled' })
    db.read.mockImplementation(async (_, id) => shopOrder(id === gid(n) ? n : n + 1))
    expect(await (await post()).json()).toMatchObject({ ...success, reconciled: true, message: expect.stringContaining('10 minutes') })
    expect(db.read.mock.calls.map(c => c[1])).toEqual([gid(n), gid(n), gid(n + 1)])
    expect(db.rpc.mock.calls[1][1].p_checks).toEqual({ a: 'unfulfilled', b: 'unfulfilled', c: 'unfulfilled' })
    expect(db.insert).toHaveBeenCalledTimes(1)
  })
  it('never reconciles on a failed read or a newly fulfilled order', async () => {
    db.rpc.mockResolvedValue({ data: 'verify:' + JSON.stringify({ a: gid(n) }) })
    db.read.mockResolvedValueOnce(shopOrder(n)).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(shopOrder(n)).mockResolvedValueOnce(shopOrder(n, 'FULFILLED'))
    expect((await post()).status).toBe(503)
    expect((await post()).status).toBe(409)
    expect(db.rpc).toHaveBeenCalledTimes(2)
  })
  it('accepts yesterday’s unsettled parcel and warns the team once per label at or after cutoff', async () => {
    expect((await post({ ...body, order: n + 1 })).status).toBe(409)
    vi.setSystemTime(new Date('2026-12-19T11:01:00Z'))
    expect((await post({ ...body, number })).status).toBe(200)
    expect(db.alert).toHaveBeenCalledExactlyOnceWith({ kind: 'owner_cancel_late', key: `owner_cancel_late:${number}`, orders: [n],
      headline: 'Qimati10377: DTDC booking X1000010377 cancelled (own pickup). Stop active. Take it out of the packed stack.' })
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
    expect((await post({ ...body, number: 'X1000010378' })).status).toBe(200)
    expect(db.alert).toHaveBeenCalledTimes(2)
  })
  it('never retargets an expected number, and refuses invalid numbers and settled slips', async () => {
    for (const bad of [undefined, null, 1, 'D1000010377', 'X']) expect((await post({ ...body, number: bad })).status).toBe(400)
    row.strip.tracking!.number = 'X1000010378'
    expect((await post({ ...body, number })).status).toBe(409)
    expect((await post({ order: n, note: owner.note })).status).toBe(400)
    row.strip.tracking!.number = number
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
  it('recovers an owed alert after midnight in guard even with no courier work, then sees none', async () => {
    vi.stubEnv('CRON_SECRET', secret)
    vi.stubEnv('OWNER_CANCEL', 'guard')
    vi.setSystemTime(new Date('2026-12-19T00:00:00Z'))
    row = slip(n, { number: 'X1000010378', cancelled: [number] })
    let missing = true
    db.rpc.mockImplementation(async fn => ({ data: fn === 'flow_missing_owner_alerts' && missing ? [{ ...owner, order_number: n, state: 'done' }] : [] }))
    const run = () => cron(new Request('https://test.invalid/', { method: 'POST', headers: { 'x-cron-secret': secret } }))
    expect((await run()).status).toBe(200)
    expect(db.rpc).toHaveBeenCalledWith('flow_missing_owner_alerts', { p_shop: 'test' })
    missing = false
    expect((await run()).status).toBe(200)
    expect(db.alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'owner_cancel_late:' + number, orders: [n], headline: expect.stringContaining(number + ' superseded') }))
    vi.stubEnv('OWNER_CANCEL', 'invalid')
    db.rpc.mockClear()
    expect((await run()).status).toBe(200)
    expect(db.rpc.mock.calls.map(([fn]) => fn)).toEqual(['flow_claim_cancels'])
  })
  it('reports a locked claim or names every rider and listed partner from SQL', async () => {
    for (const [data, words] of [['busy', 'A fulfilment with this number was attempted and its result is not known. Check the order in Shopify.'],
      ['printing', 'A page of this order is printing. Try again in a minute.'], ['club:10378,10379', 'Qimati10378, Qimati10379']]) {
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
  it('also refuses a box and a re-send barcode on the stopped slip', async () => {
    const box = 'X1000010378', again = 'X1000010379'
    Object.assign(row.strip.tracking!, { boxes: [{ number: box }], resent: [{ number: again, at: now.toISOString() }] })
    const w = world([shopOrder(n)], [row])
    for (const code of [box, again]) expect((await scanParcel(code, 'desk', { ...w.deps, ownerCancelNote })).say).toBe(blocked)
    expect(w.fulfil).not.toHaveBeenCalled()
    expect(w.updateTracking).not.toHaveBeenCalled()
  })
  it('only explicit reversal retires the order warning, while the old label still stops', async () => {
    row.strip.tracking!.number = 'X1000010378'
    expect((await scans()).every(result => result.say.includes('own pickup'))).toBe(true)
    const w = world([shopOrder(n)], [row])
    expect((await scanParcel('X1000010378', 'desk', { ...w.deps, ownerCancelNote })).say).toBe(blocked)
    expect(w.fulfil).not.toHaveBeenCalled()
    delete row.strip.ownerCancel
    expect((await scans()).map(result => result.say)).toEqual([
      'Qimati10377: DTDC booking cancelled (own pickup). Do not give it to DTDC.',
      'That is the order barcode. Scan the tracking barcode.',
    ])
  })
  it.each(['due', 'done', 'picked_up'] as const)('never offers or fulfils a stopped Hand receipt (%s)', async state => {
    cancels[0].state = state
    expect(hand()).toEqual([])
    for (const tracking of [number, 'D1000010377', 'XABCDE123', '123456789012']) {
      const receipt = typed(tracking)
      expect(await receipt.outcome).toMatchObject({ ok: false, fulfilled: 0, say: blocked })
      expect(receipt.stage).not.toHaveBeenCalled()
      expect(receipt.push).not.toHaveBeenCalled()
    }
    expect(await (await post()).json()).toMatchObject({ state })
  })
  it('prints a list with just this line, within the half-open window, ignoring other reasons', async () => {
    cancels = [{ ...owner, created_at: cutoff.toISOString() }, { ...owner, reason: 'address' }, { ...owner, reason: 'club' }, { ...owner, reason: 'hold' },
      { ...owner, created_at: '2026-12-17T11:01:00.000Z', note: 'Porter\'s pickup' }, { ...owner, created_at: '2026-12-17T11:00:59.999Z' }]
    const deps = holdListDeps()
    expect(await deps.ownerCancels!(day)).toHaveLength(1)
    const list = await printHoldList(cutoff, 'desk', { ...deps, openOrders: async () => ({ orders: [order(n)], truncated: false }),
      save: async (day, rows) => { stored = [...rows]; return { made: true, list: (await holdListFor(day))! } },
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
    expect(holdList(day, held, slips, [owner]).map(r => r.section)).toEqual(['owner', 'window', 'window'])
    expect(checkNote(holdList(day, held, slips, [owner])[0])).toMatch(/Booked again as X1000010378: take off the old label only[.]$/)
    vi.stubEnv('OWNER_CANCEL', undefined)
    expect((await holdListFor(day))?.rows).toEqual(holdList(day, held, slips))
  })
  it('guard closes intake and preserves all protections and stored keep-back rows', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    db.from.mockClear()
    expect((await post()).status).toBe(404)
    expect(db.from).not.toHaveBeenCalled()
    expect(await requestCancel({ orderId: gid(n), orderNumber: n, courier: 'DTDC', number, by: 'agent', reason: 'owner', deliberate: true, note: owner.note })).toBe('unknown')
    expect((await scans()).every(x => x.say.endsWith('Do not give it to DTDC.'))).toBe(true)
    expect((await typed('123456789012').outcome).say).toBe(blocked)
    expect(supabasePushStore().claimTracking).toBeDefined()
    const keep: HoldRow = { orderName: row.order_name, section: 'keep', reason: 'Check', courier: 'DTDC' }
    await ensureHoldList(day, 'desk', { ...holdListDeps(), openOrders: async () => ({ orders: [order(n)], truncated: false }),
      check: async () => ({ rows: [keep] }), record: vi.fn(),
      save: async (_, rows) => { stored = [...rows]; return { list: (await holdListFor(day))!, made: true } } })
    for (const state of ['on', 'guard', 'off', undefined]) {
      vi.stubEnv('OWNER_CANCEL', state)
      const rows = (await holdListFor(day))!.rows
      expect(rows).toContainEqual(keep)
      expect(rows.some(r => r.section === 'owner')).toBe(state === 'on' || state === 'guard')
    }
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
  it.each(['precheck', 'claim'])('blocks a full-list group before the first send at %s', async when => {
    const w = world([shopOrder(n + 1), shopOrder(n)], [row])
    const tracking = 'X1000099999', orderIds = [gid(n + 1), gid(n)]
    w.stage(tracking, [n + 1, n])
    w.deps.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: 'stop:10377:own pickup' })
    const marksOf = async () => new Map(when === 'precheck' ? [[gid(n), { stop: blocked, takenOut: null, lines: null, edited: false }]] : [])
    const results = await pushParcel(w.parcels[0].id, 'desk', { ...w.deps, marksOf }, { tracking, orderIds, carrier: 'DTDC' })
    expect(results.map(r => r.message)).toEqual([blocked, blocked])
    expect(w.fulfil).not.toHaveBeenCalled()
    if (when === 'precheck') expect(db.rpc).not.toHaveBeenCalled()
    else expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_claim_tracking', expect.objectContaining({ p_members: orderIds }))
  })
  it('locks a rider before its dispatch row exists on a club scan and in the auto job', async () => {
    for (const job of [false, true]) {
      const s = setup({ orders: [shopOrder(n), shopOrder(n + 1)], slips: [row, rider(n + 1, n, number)], trails: { [number]: PICKED } })
      const deps = s.deps.scan
      deps.ownerCancelNote = ownerCancelNote
      deps.store.claimTracking = supabasePushStore().claimTracking
      db.rpc.mockResolvedValueOnce({ data: 'stop:10378:own pickup' })
      if (job) {
        expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 0, skipped: 1 })
        expect(s.named('auto.skipped')[0].detail.say).toBe(blocked.replace('10377', '10378'))
      } else {
        const ask = await scanParcel(number, 'desk', deps)
        expect((await scanParcel(number, 'desk', deps, ask.confirm)).say).toBe(blocked.replace('10377', '10378'))
      }
      expect(db.rpc).toHaveBeenCalledExactlyOnceWith('flow_claim_tracking', expect.objectContaining({ p_members: [gid(n), gid(n + 1)] }))
      db.rpc.mockClear()
      expect(s.w.fulfil).not.toHaveBeenCalled()
    }
  })
  it('re-send checks only orders that actually went, including under lock', async () => {
    const next = 'X1000010378', original = 'X1000010379'
    const carrier = slip(n + 1, { number: original, resent: [{ number: next, at: now.toISOString() }] }, [[n, 'HOLD']])
    const went = (id: number) => shopOrder(id, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f' + id, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: original }] }] })
    await post()
    for (const actual of [true, false]) {
      const w = world([went(n + 1), actual ? went(n) : shopOrder(n)], [carrier, row])
      w.deps.store.claimTracking = supabasePushStore().claimTracking
      db.rpc.mockResolvedValue({ data: 'claimed' })
      const out = await scanParcel(next, 'desk', { ...w.deps, ownerCancelNote })
      if (actual) {
        expect(out.say).toBe(blocked)
        expect(w.updateTracking).not.toHaveBeenCalled()
      } else {
        expect(out.fulfilled).toBe(1)
        expect(db.rpc).toHaveBeenLastCalledWith('flow_claim_tracking', expect.objectContaining({ p_row: null, p_members: [gid(n + 1)] }))
      }
    }
  })
  it('checks a re-send again before changing even the first tracking number', async () => {
    const next = 'X1000010378'
    const carrier = slip(n, { number, resent: [{ number: next, at: now.toISOString() }] })
    const sent = shopOrder(n, 'CLOSED', { fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: 'f', status: 'SUCCESS', tracking: [{ company: 'DTDC', number }] }] })
    const w = world([sent], [carrier])
    w.deps.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: 'stop:10377:own pickup' })
    expect((await scanParcel(next, 'desk', w.deps)).say).toBe(blocked)
    expect(w.updateTracking).not.toHaveBeenCalled()
  })
  it('keeps the label warning when the stop commits during the scan', async () => {
    const w = world([shopOrder(n)], [row])
    w.deps.store.claimTracking = supabasePushStore().claimTracking
    db.rpc.mockResolvedValueOnce({ data: 'label:10377:own pickup' })
    expect((await scanParcel(number, 'desk', w.deps)).say).toBe('Qimati10377: DTDC booking cancelled (own pickup). Do not give it to DTDC.')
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
  it('stops a parcel with a stopped rider, leaving an ordinary rider barcode amber', async () => {
    await post()
    row.strip.ridesOn = { order: n + 1, number: 'X1000010378', courier: 'DTDC' }
    const carrier = slip(n + 1, { number: 'X1000010378' }, [[n, 'In progress']])
    const w = world([shopOrder(n), shopOrder(n + 1), shopOrder(n + 2)], [row, carrier, rider(n + 2, n + 1, 'X1000010378')])
    const deps = { ...w.deps, ownerCancelNote }
    expect(await scanParcel('X1000010378', 'desk', deps)).toMatchObject({ tone: 'red', say: blocked })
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
