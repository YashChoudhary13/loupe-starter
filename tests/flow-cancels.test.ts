import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ rpc: [] as { fn: string; args: Record<string, unknown> }[], answer: { data: 'requested' as unknown, error: null as unknown }, inserts: [] as unknown[] }))
vi.mock('@/lib/flow/custody', () => ({ sentInShopify: async () => false, custodyReader: () => async (_: string, ns: string[]) => new Map(ns.map(n => [n, { state: 'unproven' }])) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'flow-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({
  rpc: async (fn: string, args: Record<string, unknown>) => { db.rpc.push({ fn, args }); return db.answer },
  from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ limit: () => ({data:[]}) }) }), limit: () => ({data:[]}) }), in: () => ({not:()=>({data:[]})}) }) }), insert: async (row: unknown) => { db.inserts.push(row); return { error: null } } }),
}) }))
import { dtdcCourier } from '@/lib/couriers/dtdc'
import { fakeCourier } from '@/lib/couriers/fake'
import { CourierError } from '@/lib/couriers/types'
import { DTDC_PROOF, type Picked } from '@/lib/couriers/proof'
import { GIVE_UP_MS, RETRY_MS, requestCancel, runDueCancels, supabaseCancelDeps, type CancelDeps, type NumberCancel } from '@/lib/flow/cancels'

const NOW = new Date('2026-12-07T09:00:00Z')
const BEFORE_DELHIVERY = new Date('2026-12-07T05:00:00Z')
const cancel = (number: string, changes: Partial<NumberCancel> = {}): NumberCancel => ({ id: `c-${number}`, order_id: 'gid://shopify/Order/1', order_number: 1, courier: 'DTDC', number, reason: 'hold', state: 'working', tries: 1, track_tries: 0, next_try_at: NOW.toISOString(), last_error: null, lease_token: 't1', created_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(), done_at: null, ...changes })
function deps(due: NumberCancel[], courier = fakeCourier('DTDC'), leaseLost = false) {
  const settled: { id: string; fields: Record<string, unknown> }[] = [], events: { id: string; event: string }[] = [], alerts: { kind: string; key: string }[] = []
  const d: CancelDeps = {
    proof: async (_id, ns) => new Map(ns.map(n => [n, { state: 'unproven' }])),
    claim: async (_token, limit) => due.splice(0, limit), newToken: () => 't1', couriers: { [courier.id]: courier },
    settle: async (id, token, fields) => { if (leaseLost || token !== 't1') return false; settled.push({ id, fields }); return true },
    alert: async input => { alerts.push({ kind: input.kind, key: input.key }) }, record: async (id, event) => { events.push({ id, event }) },
  }
  return { d, settled, events, alerts, courier }
}
beforeEach(() => { db.rpc.length = 0; db.inserts.length = 0; db.answer = { data: 'requested', error: null } })

afterEach(() => vi.useRealTimers())
describe('requestCancel: the number leaves the slip in the same SQL call that queues its cancel (D192)', () => {
  it('calls flow_request_cancel with the order, courier, number and reason, and writes the event once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    expect(await requestCancel({ orderId: 'gid://shopify/Order/9', orderNumber: 9, courier: 'DTDC', number: 'X1000000009', reason: 'hold', by: 'watcher' })).toBe('requested')
    expect(db.rpc).toEqual([{ fn: 'flow_request_cancel', args: { p_shop: 'flow-test.myshopify.com', p_order_id: 'gid://shopify/Order/9', p_order_number: 9, p_courier: 'DTDC', p_number: 'X1000000009', p_reason: 'hold', p_by: 'watcher' } }])
    expect(db.inserts).toEqual([expect.objectContaining({ entity_type: 'number_cancel', event: 'cancel.requested', actor: 'watcher' })])
    db.answer = { data: 'already', error: null }
    expect(await requestCancel({ orderId: 'gid://shopify/Order/9', orderNumber: 9, courier: 'DTDC', number: 'X1000000009', reason: 'hold', by: 'watcher' })).toBe('already'); expect(db.inserts).toHaveLength(1)
    db.answer = { data: null, error: { message: 'down' } }
    await expect(requestCancel({ orderId: 'gid://shopify/Order/9', orderNumber: 9, courier: 'DTDC', number: 'X1000000009', reason: 'hold', by: 'w' })).rejects.toThrow('could not be queued')
  })
})

describe('runDueCancels: R4.3, bounded (hard rule 4)', () => {
  it('cancels at the courier, reads its tracking once, and settles the row done (point 23)', async () => {
    const w = deps([cancel('X1')], fakeCourier('DTDC', { track: { X1: 'cancelled' } }))
    expect(await runDueCancels(NOW, w.d)).toEqual({ due: 1, done: 1, retried: 0, pickedUp: 0, gaveUp: 0 })
    expect(w.courier.calls.cancel).toEqual(['X1']); expect(w.courier.calls.track).toEqual([['X1']])
    expect(w.settled).toEqual([{ id: 'c-X1', fields: { state: 'done', done_at: NOW.toISOString(), track_tries: 1, last_error: null } }])
    expect(w.events).toEqual([{ id: 'c-X1', event: 'cancel.done' }]); expect(w.alerts).toEqual([])
  })
  it('sent in Shopify after its cancel was queued: never sent to the courier; Shopify down: asked again later', async () => {
    const w = deps([cancel('X1')]); w.d.sent = async () => true
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ pickedUp: 1, done: 0 })
    expect(w.courier.calls.cancel).toEqual([]); expect(w.settled[0].fields).toMatchObject({ state: 'picked_up' })
    expect(w.alerts).toEqual([{ kind: 'cancel_failed', key: 'cancel_failed:DTDC:X1:sent' }])
    const down = deps([cancel('X1')]); down.d.sent = async () => { throw new Error('down') }
    expect(await runDueCancels(NOW, down.d)).toMatchObject({ retried: 1, done: 0 })
    expect(down.courier.calls.cancel).toEqual([]); expect(down.settled[0].fields).toMatchObject({ state: 'due' })
    expect(supabaseCancelDeps({}, async () => {}).sent).toBeTypeOf('function')
  })
  it('point 23: a cancel the courier accepted for a parcel that has left (picked up or later) alerts the owner once', async () => {
    for (const state of ['picked_up', 'returned'] as const) {
      const w = deps([cancel('53190000000001', { courier: 'Delhivery' })], fakeCourier('Delhivery', { track: { '53190000000001': state } }))
      expect(await runDueCancels(BEFORE_DELHIVERY, w.d)).toMatchObject({ done: 1, pickedUp: 1 })
      expect(w.alerts).toEqual([{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:Delhivery:53190000000001' }])
    }
    const booked = deps([cancel('X1')]) // a cancel before pickup keeps reading booked
    expect(await runDueCancels(NOW, booked.d)).toMatchObject({ retried: 1, pickedUp: 0 }); expect(booked.alerts).toEqual([])
  })
  it('point 23 (flow-j, 8 Dec): a read that says nothing (unknown: a refused call, a number the courier does not list) is not read: tried again, never "picked up"', async () => {
    const w = deps([cancel('X1')], fakeCourier('DTDC', { track: { X1: 'unknown' } }))
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ done: 0, retried: 1, pickedUp: 0 })
    expect([w.settled[0]!.fields.state, w.alerts]).toEqual(['tracking', []])
    const last = deps([cancel('X1', { track_tries: 2, done_at: NOW.toISOString() })], fakeCourier('DTDC', { track: { X1: 'unknown' } }))
    expect(await runDueCancels(NOW, last.d)).toMatchObject({ gaveUp: 1, pickedUp: 0 }); expect(last.alerts).toEqual([{kind:'cancel_failed',key:'unconfirmed:DTDC:X1'}])
  })
  it('point 23: a tracking read that fails is tried on the next runs, three reads in all, never cancelling twice', async () => {
    const courier = fakeCourier('DTDC')
    courier.track = async () => { throw new Error('track down') }
    const first = deps([cancel('X1')], courier)
    await runDueCancels(NOW, first.d)
    expect(first.settled[0]!.fields).toMatchObject({ state: 'tracking', track_tries: 1, done_at: NOW.toISOString(), next_try_at: new Date(NOW.getTime() + RETRY_MS).toISOString() })
    const second = deps([cancel('X1', { track_tries: 1, done_at: NOW.toISOString() })], courier)
    await runDueCancels(NOW, second.d)
    expect(second.settled[0]!.fields).toMatchObject({ state: 'tracking', track_tries: 2 })
    const third = deps([cancel('X1', { track_tries: 2, done_at: NOW.toISOString() })], courier)
    await runDueCancels(NOW, third.d)
    expect(third.settled[0]!.fields).toMatchObject({ state: 'gave_up', track_tries: 3, last_error: 'tracking not read: track down' })
    expect(courier.calls.cancel).toEqual(['X1'])
  })
  it('point 31: with Delhivery booking switched off, a queued cancel of a Delhivery number still runs', async () => {
    const w = deps([cancel('53190000000001', { courier: 'Delhivery' })], fakeCourier('Delhivery', { track: {'53190000000001':'cancelled'} }))
    expect(await runDueCancels(BEFORE_DELHIVERY, w.d)).toMatchObject({ done: 1 }); expect(w.courier.calls.cancel).toEqual(['53190000000001'])
  })
  it('a refusal while the courier does not have the parcel is tried again in 5 minutes', async () => {
    const w = deps([cancel('X1')], fakeCourier('DTDC', { cancel: [new CourierError('order', 'DTDC did not cancel X1: BOOKING_NOT_SYNCED', 'BOOKING_NOT_SYNCED')] }))
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ retried: 1 })
    expect(w.settled[0]!.fields).toEqual({ state: 'due', next_try_at: new Date(NOW.getTime() + RETRY_MS).toISOString(), last_error: 'DTDC did not cancel X1: BOOKING_NOT_SYNCED' })
    expect(w.courier.calls.track).toEqual([['X1']]); expect(w.alerts).toEqual([])
  })
  it('the courier already has the parcel: one owner alert and Loupe does nothing more', async () => {
    const w = deps([cancel('X1')], fakeCourier('DTDC', { cancel: [new CourierError('order', 'already picked up', 'REFUSED')], track: { X1: 'picked_up' } }))
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ pickedUp: 1 })
    expect(w.settled[0]!.fields).toMatchObject({ state: 'picked_up' }); expect(w.alerts).toEqual([{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:X1' }])
  })
  it('2 hours of refusals: the cancel gives up with one alert', async () => {
    const w = deps([cancel('X1', { created_at: new Date(NOW.getTime() - GIVE_UP_MS).toISOString() })], fakeCourier('DTDC', { cancel: [new CourierError('account', 'DTDC answered 503 to the cancel.', 'HTTP_503')] }))
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ gaveUp: 1 })
    expect(w.settled[0]!.fields).toMatchObject({ state: 'gave_up', last_error: 'DTDC answered 503 to the cancel.' }); expect(w.alerts).toEqual([{ kind: 'cancel_failed', key: 'cancel_failed:DTDC:X1' }])
  })
  it('a track read that fails counts as not picked up; a courier not set up in Loupe is retried and named', async () => {
    const courier = fakeCourier('DTDC', { cancel: [new CourierError('account', 'down', 'NETWORK')] })
    courier.track = async () => { throw new Error('track down') }
    const w = deps([cancel('X1')], courier)
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ retried: 1 })
    const none = deps([cancel('X2', { courier: 'Delhivery' })])
    expect(await runDueCancels(BEFORE_DELHIVERY, none.d)).toMatchObject({ retried: 1 }); expect(none.settled[0]!.fields.last_error).toContain('Delhivery is not set up in Loupe')
  })
  it.each(['hold', 'owner'] as const)('review-b N5: a refused %s cancel that tracks cancelled is done, never two hours of retries', async reason => {
    const w = deps([cancel('X1', { reason })], fakeCourier('DTDC', { cancel: [new CourierError('order', 'Consignment not found', 'REFUSED')], track: { X1: 'cancelled' } }))
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ done: 1, retried: 0 })
    expect(w.settled[0]!.fields).toMatchObject({ state: 'done', last_error: 'Consignment not found' }); expect(w.alerts).toEqual([])
  })
  it('D222: an external DTDC cancel is done even at the overnight and morning pickup checks', async () => {
    vi.stubEnv('OWNER_CANCEL', 'on')
    try {
      for (const at of [new Date('2026-12-07T16:00:00Z'), NOW]) {
        const w = deps([cancel('X1', { reason: 'owner' })], fakeCourier('DTDC', { track: { X1: 'cancelled' } }))
        w.d.proof = async () => new Map([['X1', { state: 'unknown', why: 'cancelled at the courier' }]])
        expect(await runDueCancels(at, w.d)).toMatchObject({ done: 1, retried: 0 })
        expect(w.settled[0].fields).toMatchObject({ state: 'done' })
        expect(w.courier.calls.cancel).toEqual([]); expect(w.alerts).toEqual([])
      }
    } finally { vi.unstubAllEnvs() }
  })
  it('review-b N5: one row at a time, each leased as it is reached, and no new row once the run\'s time is up', async () => {
    const limits: number[] = [], rows = [cancel('X1'), cancel('X2'), cancel('X3')]
    const w = deps([], fakeCourier('DTDC', { track: {X1:'cancelled',X2:'cancelled',X3:'cancelled'} }))
    w.d.claim = async (_token, limit) => { limits.push(limit); return rows.splice(0, limit) }
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ due: 3, done: 3 }); expect(limits).toEqual([1, 1, 1, 1])
    const late = deps([cancel('X4')])
    late.d.budgetMs = 0
    expect(await runDueCancels(NOW, late.d)).toMatchObject({ due: 0 }); expect(late.courier.calls.cancel).toEqual([])
  })
  it('a row whose lease another run took is left to that run: nothing counted, no alert', async () => {
    const w = deps([cancel('X1', { created_at: new Date(NOW.getTime() - GIVE_UP_MS).toISOString() })], fakeCourier('DTDC', { cancel: [new CourierError('order', 'no', 'REFUSED')] }), true)
    expect(await runDueCancels(NOW, w.d)).toEqual({ due: 1, done: 0, retried: 0, pickedUp: 0, gaveUp: 0 }); expect(w.alerts).toEqual([]); expect(w.events).toEqual([])
  })
})

describe('D215 round 4, item 2: with AUTO_FULFIL on, the courier is asked once before any cancel is sent to it', () => {
  const PROVEN: Picked = { state: 'proven', at: Date.parse('2026-12-07T10:40:00Z'), by: 'pickup_completed' }
  const asked = (answer: Picked, row = cancel('X1', { reason: 'courier', order_number: 9801 })) => {
    const w = deps([row]), numbers: string[] = [], told: { headline: string; lines?: readonly string[] }[] = []
    w.d.proof = async (_courier, asked) => { numbers.push(...asked); return new Map(asked.map(n => [n, answer])) }
    w.d.booked = async asked => new Map(asked.map(n => [n, '2026-12-07T05:00:00Z'])) // printed 10:30 IST: 14:30 is before the window
    const raise = w.d.alert; w.d.alert = async input => { told.push({ headline: input.headline, lines: input.lines }); return raise(input) }
    return { ...w, numbers, told }
  }
  it('proven: never cancelled, the row kept as picked up; the owner and the team told, also for the owner\'s own button', async () => {
    const w = asked(PROVEN)
    expect(await runDueCancels(NOW, w.d)).toEqual({ due: 1, done: 0, retried: 0, pickedUp: 1, gaveUp: 0 })
    expect([w.courier.calls.cancel, w.numbers]).toEqual([[], ['X1']])
    expect(w.settled).toEqual([{ id: 'c-X1', fields: { state: 'picked_up', done_at: NOW.toISOString(), last_error: 'the courier has the parcel: not cancelled' } }])
    expect([w.events, w.alerts]).toEqual([[{ id: 'c-X1', event: 'cancel.kept' }], [{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:9801:not_sent' }]])
    // Re-check 7, item 2: the request already took X1 off its slip, so Loupe's hand list refuses it: the owner is told what to do.
    expect(w.told).toEqual([{ headline: 'Qimati9801\'s parcel is already with DTDC on X1 (the label that left).', lines: ['Its cancel was not sent.', 'Why it was to be cancelled: its courier changed.', 'Verify the original label and contents against Shopify. Do not cancel or resend.'] }])
  })
  it('re-check 7, item 2: the slip now carries another live number (its replacement page booked it): the alert names it to cancel', async () => {
    const w = asked(PROVEN)
    w.d.liveOf = async () => ['X9']
    await runDueCancels(NOW, w.d)
    expect(w.told).toEqual([{ headline: 'Qimati9801\'s parcel is already with DTDC on X1 (the label that left).', lines: ['Its cancel was not sent.', 'Why it was to be cancelled: its courier changed.', 'Verify the original label and contents against Shopify. Keep X9 back for review. Do not cancel or resend.'] }])
  })
  it('final look: an order cancelled in Shopify, or put on hold, gets no fulfil instruction: the owner is asked', async () => {
    for (const [reason, why] of [['cancelled', 'it was cancelled in Shopify'], ['hold', 'it was put on hold']] as const) {
      const w = asked(PROVEN, cancel('X1', { reason, order_number: 9801 }))
      w.d.liveOf = async () => ['X9']
      await runDueCancels(NOW, w.d)
      expect(w.told).toEqual([{ headline: 'Qimati9801\'s parcel is already with DTDC on X1 (the label that left).', lines: ['Its cancel was not sent.', `Why it was to be cancelled: ${why}.`, 'Ask the owner.'] }])
    }
  })
  it('only an explicit pre-pickup trail permits cancellation, even before the pickup window', async () => {
    for (const answer of [{ state: 'unproven' }, { state: 'unknown', why: 'not read' }] as Picked[]) {
      const w = asked(answer)
      await runDueCancels(NOW, w.d)
      expect(w.courier.calls.cancel).toEqual(answer.state === 'unproven' ? ['X1'] : [])
    }
    const broken = asked(PROVEN); broken.d.proof = async () => { throw new Error('DTDC did not answer.') }
    await runDueCancels(NOW, broken.d)
    expect(broken.courier.calls.cancel).toEqual([])
    expect(broken.settled[0].fields.state).toBe('due')
  })
  it('a cancel already sent (its tracking read still owed) is not asked again', async () => {
    const w = asked(PROVEN, cancel('X1', { done_at: NOW.toISOString() }))
    await runDueCancels(NOW, w.d)
    expect(w.numbers).toEqual([])
  })
  it('the cron\'s deps always carry the courier read', () => {
    expect(supabaseCancelDeps({}, async () => undefined).proof).toBeTypeOf('function')
    vi.stubEnv('AUTO_FULFIL', 'shadow'); expect(supabaseCancelDeps({}, async () => undefined).proof).toBeTypeOf('function')
    vi.stubEnv('AUTO_FULFIL', 'on'); expect(supabaseCancelDeps({}, async () => undefined).proof).toBeTypeOf('function')
    expect(supabaseCancelDeps({}, async () => undefined).orderCancels).toBeTypeOf('function') // round 5, item b
    expect(supabaseCancelDeps({}, async () => undefined).booked).toBeTypeOf('function') // round 5, item c
    expect(supabaseCancelDeps({}, async () => undefined).liveOf).toBeTypeOf('function') // re-check 7, item 2
    vi.unstubAllEnvs()
  })
})

describe('D215 partner round 5, item b: the executor decides per order, as the requests do', () => {
  // His replay: both of Qimati9801's boxes queued while unproven; at execution the main reads proven and the extra unknown.
  const PROVEN: Picked = { state: 'proven', at: Date.parse('2026-12-07T10:40:00Z'), by: 'pickup_completed' }
  const order = (answers: Record<string, Picked>, reason: NumberCancel['reason'] = 'hold') => {
    const rows = [cancel('X1', { order_number: 9801, state: 'due', reason }), cancel('X2', { order_number: 9801, state: 'due', reason })]
    const w = deps([...rows]), state = new Map(rows.map(r => [r.number, { number: r.number, state: r.state, done_at: r.done_at }]))
    const settle = w.d.settle
    w.d.settle = async (id, token, fields) => { const ok = await settle(id, token, fields), r = rows.find(row => row.id === id)!; if (ok) state.set(r.number, { number: r.number, state: fields.state, done_at: fields.done_at ?? null }); return ok }
    w.d.orderCancels = async () => [...state.values()]
    w.d.proof = async (_courier, numbers) => new Map(numbers.map(n => [n, answers[n] ?? { state: 'unknown', why: 'not read' } as Picked]))
    w.d.booked = async numbers => new Map(numbers.map(n => [n, '2026-12-07T05:00:00Z']))
    return w
  }
  it('main proven, extra unknown or unproven (his replay): neither is sent, both kept, one alert', async () => {
    for (const extra of [{ state: 'unknown', why: 'not read' }, { state: 'unproven' }] as Picked[]) {
      const w = order({ X1: PROVEN, X2: extra })
      expect(await runDueCancels(NOW, w.d)).toMatchObject({ due: 2, done: 0, pickedUp: 2 })
      expect([w.courier.calls.cancel, w.settled.map(s => s.fields.state), [...new Set(w.alerts.map(a => a.key))]]).toEqual([[], ['picked_up', 'picked_up'], ['picked_up_while_cancelling:DTDC:9801:not_sent']])
    }
  })
  it('partner round 6: a mixed parcel never gets a fulfil instruction, whatever the reason; one box and the other are named', async () => {
    for (const [reason, why] of [['hold', 'it was put on hold'], ['cancelled', 'it was cancelled in Shopify'], ['address', 'its address changed']] as const) {
      const w = order({ X1: PROVEN, X2: { state: 'unproven' } }, reason), told: { headline: string; lines?: readonly string[] }[] = []
      const raise = w.d.alert; w.d.alert = async input => { told.push({ headline: input.headline, lines: input.lines }); return raise(input) }
      await runDueCancels(NOW, w.d)
      expect(told[0]).toEqual({ headline: 'One box of Qimati9801 is with DTDC (X1), the other is not (X2).', lines: ['Nothing was cancelled.', `Why it was to be cancelled: ${why}.`, 'Ask the owner.'] })
    }
  })
  it('the extra proven and the main not (the reverse): the same; both unproven: both sent as today', async () => {
    expect((await (async () => { const w = order({ X1: { state: 'unproven' }, X2: PROVEN }); await runDueCancels(NOW, w.d); return w.courier.calls.cancel })())).toEqual([])
    const both = order({ X1: { state: 'unproven' }, X2: { state: 'unproven' } })
    await runDueCancels(NOW, both.d)
    expect(both.courier.calls.cancel).toEqual(['X1', 'X2'])
  })
})

describe('D215 partner round 5, item c: the executor obeys the departure window, as a new request does', () => {
  // His sequence: queued at 14:59 IST, the parcel may leave at 15:05, the executor runs at 15:05 with a timeout or a pre-pickup trail.
  const QUEUED = '2026-12-07T09:29:00Z', AT_1505 = new Date('2026-12-07T09:35:00Z'), AT_0905 = new Date('2026-12-08T03:35:00Z')
  const run = async (now: Date, answer: Picked | null) => {
    const w = deps([cancel('X1', { order_number: 9801, reason: 'address', created_at: QUEUED })]), told: string[] = []
    w.d.proof = async (_courier, numbers) => (answer ? new Map(numbers.map(n => [n, answer])) : Promise.reject(new Error('timeout')))
    w.d.booked = async numbers => new Map(numbers.map(n => [n, '2026-12-07T05:00:00Z'])) // printed 10:30 IST, before the window
    const raise = w.d.alert; w.d.alert = async input => { told.push(input.key); return raise(input) }
    return { w, told, outcome: await runDueCancels(now, w.d) }
  }
  it('15:05, a timeout or a pre-pickup trail: not sent; it waits for 09:00, and the owner and the team are told once', async () => {
    for (const answer of [null, { state: 'unproven' } as Picked]) {
      const { w, told } = await run(AT_1505, answer)
      expect([w.courier.calls.cancel, w.settled.map(s => [s.fields.state, s.fields.next_try_at])]).toEqual([[], [['due', '2026-12-08T03:30:00.000Z']]])
      expect(told).toEqual(['hold_after_cutoff:9801:2026-12-08:X1:address'])
    }
  })
  it('from 09:00 only an unproven read sends it; not read waits (asked again in 5 minutes, told once a day); proven keeps it', async () => {
    expect((await run(AT_0905, { state: 'unproven' })).w.courier.calls.cancel).toEqual(['X1'])
    const unread = await run(AT_0905, { state: 'unknown', why: 'not read' })
    expect([unread.w.courier.calls.cancel, unread.w.settled.map(s => [s.fields.state, s.fields.next_try_at]), unread.told]).toEqual([[], [['due', '2026-12-08T03:40:00.000Z']], ['cancel_failed:DTDC:X1:unread:2026-12-08']])
    expect((await run(AT_0905, { state: 'proven', at: Date.parse('2026-12-07T09:40:00Z'), by: 'pickup_completed' })).w.settled.map(s => s.fields.state)).toEqual(['picked_up'])
  })
})

describe('D215 re-check 7, item 1: a cancel the window held starts its 2 hours of refusals when the window releases it', () => {
  // The probe: queued at 14:59 IST, held through the window, sent at 09:05 the next day and refused once (a transient 503):
  // it was "gave up" at once, the 2 hours counted from the request.
  const held = () => {
    const w = deps([cancel('X1', { order_number: 9801, created_at: '2026-12-07T09:29:00Z', tries: 1 })], fakeCourier('DTDC', { cancel: [new CourierError('account', 'DTDC answered 503 to the cancel.', 'HTTP_503')] }))
    w.d.proof = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.d.booked = async numbers => new Map(numbers.map(n => [n, '2026-12-07T05:00:00Z']))
    return w
  }
  it('09:05: the first refusal is tried again in 5 minutes, not given up', async () => {
    const w = held()
    expect(await runDueCancels(new Date('2026-12-08T03:35:00Z'), w.d)).toMatchObject({ gaveUp: 0, retried: 1 })
  })
  it('two hours after the 09:00 release it gives up as before; all modes respect the window', async () => {
    const late = held()
    expect(await runDueCancels(new Date('2026-12-08T05:31:00Z'), late.d)).toMatchObject({ gaveUp: 1 }) // 11:01 IST
    const off = deps([cancel('X1', { created_at: '2026-12-07T09:29:00Z' })], fakeCourier('DTDC', { cancel: [new CourierError('account', 'DTDC answered 503 to the cancel.', 'HTTP_503')] }))
    expect(await runDueCancels(new Date('2026-12-08T03:35:00Z'), off.d)).toMatchObject({ gaveUp: 0, retried: 1 })
  })
})

it.each(['refused', 'picked_up', 'delivered', 'returned', 'kept', 'unavailable'] as const)('D222 owner evidence and wording when DTDC reports %s', async mode => {
  vi.stubEnv('OWNER_CANCEL', 'on')
  try {
    const early = mode === 'kept', unavailable = mode === 'unavailable'
    const courier = fakeCourier('DTDC', {
      track: { X1: early ? 'delivered' : unavailable || mode === 'refused' ? 'booked' : mode },
      cancel: unavailable ? [new CourierError('account', 'offline')] : mode === 'refused' || mode === 'picked_up' ? [new CourierError('order', 'refused', 'REFUSED')] : [],
    })
    const w = deps([cancel('X1', { reason: 'owner' })], courier)
    if (early) w.d.proof = vi.fn()
    w.d.alert = vi.fn()
    await runDueCancels(early ? new Date('2026-12-07T16:00:00Z') : NOW, w.d)
    if (early) expect(courier.calls.cancel).toEqual([])
    const fields = w.settled[0].fields
    expect(fields.state === 'picked_up' || !!fields.owner_pickup).toBe(!unavailable)
    if (mode !== 'refused' && !unavailable) expect(w.d.alert).toHaveBeenCalledWith(expect.objectContaining({
      headline: 'Qimati1: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.',
    }))
  } finally { vi.unstubAllEnvs() }
})

it.each([
  [429, '<html>slow down</html>', false], [429, '{"failures":[{"reference_number":"X1"}]}', false],
  [200, '<html>unavailable</html>', false], [200, '{}', false], [200, '{"failures":"bad"}', false],
  [200, '{"failures":[{"reference_number":"X2","message":"refused"}]}', false],
  [200, '{"failures":[{"reference_number":"X1"}]}', false], [200, '{"status":"OK"}', false],
  [200, '{"failures":[{"reference_number":"X1","reason":"refused"}],"successConsignments":[{"reference_number":"X1"}]}', false],
  [200, '{"failures":[{"reference_number":"X1","message":"Rate limit exceeded"}]}', false],
  [200, '{"failures":[{"reference_number":"X1","message":"Failed","reason":"RATE_LIMITED"}]}', false],
  [200, '{"failures":[{"reference_number":"X1","message":"Failed","reason":"HTTP_429"}]}', false],
  [200, '{"failures":[{"reference_number":"X1","message":"refused"}]}', true],
] as const)('DTDC cancel HTTP %i %s only counts an explicit refusal for this X', async (status, body, evidence) => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const w = deps([cancel('X1', { reason: 'owner' })])
    w.d.couriers = { DTDC: dtdcCourier({ apiKey: 'test', customerCode: 'test', serviceType: 'PRIORITY', senderPhone: '' },
      async url => String(url).endsWith('/cancel') ? new Response(body, { status }) : Response.json({ status: 'booked' })) }
    expect((await runDueCancels(NOW, w.d)).retried).toBe(1)
    expect(w.settled[0].fields.owner_pickup).toBe(evidence || undefined)
    expect(w.alerts).toEqual([])
  } finally { vi.unstubAllEnvs() }
})

const accepted = { successConsignments: [{ reference_number: 'X1' }] }
const dtdc = (answer: unknown, tracking: unknown) => dtdcCourier(
  { apiKey: 'test', customerCode: 'test', serviceType: 'PRIORITY', senderPhone: '' },
  async url => Response.json(String(url).endsWith('/cancel') ? answer : tracking))

it.each([...DTDC_PROOF])('an owner request with %s on this X blocks cancellation and warns against handover', async status => {
  vi.stubEnv('OWNER_CANCEL', 'on')
  try {
    const w = deps([cancel('X1', { reason: 'owner' })])
    w.d.couriers = { DTDC: dtdc(accepted, { reference_number: 'X1', status }) }
    w.d.alert = vi.fn()
    const send = vi.spyOn(w.d.couriers.DTDC!, 'cancel')
    expect(await runDueCancels(NOW, w.d)).toMatchObject({ done: 0, pickedUp: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(w.settled[0].fields).toMatchObject({ state: 'picked_up', owner_pickup: true })
    expect(w.d.alert).toHaveBeenCalledWith(expect.objectContaining({
      headline: 'Qimati1: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.',
    }))
  } finally { vi.unstubAllEnvs() }
})

it.each([undefined, 'X2', 'X1'])('checks the tracking reference %s even when a hub scan precedes cancellation', async reference_number => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  try {
    const w = deps([cancel('X1', { reason: 'owner' })])
    w.d.couriers = { DTDC: dtdc(accepted, { reference_number, status: 'cancelled', events: [{ type: 'booked_at_hub', event_time: +NOW }] }) }
    await runDueCancels(NOW, w.d)
    expect(w.settled[0].fields.state).toBe(reference_number === 'X1' ? 'picked_up' : 'tracking')
    expect(w.settled[0].fields.owner_pickup).toBe(reference_number === 'X1' ? true : undefined)
  } finally { vi.unstubAllEnvs() }
})

it.each([undefined, 'guard', 'on'])('keeps ordinary DTDC hold answers and the two-hour ending with OWNER_CANCEL=%s', async setting => {
  vi.stubEnv('OWNER_CANCEL', setting)
  try {
    const run = async (answer: unknown, age = RETRY_MS) => {
      const w = deps([cancel('X1', { created_at: new Date(+NOW - age).toISOString() })])
      w.d.couriers = { DTDC: dtdc(answer, { status: 'softdata_upload', reference_number: 'X1' }) }
      await runDueCancels(NOW, w.d)
      expect(w.settled[0].fields).not.toHaveProperty('owner_pickup')
      return w
    }
    expect((await run({ status: 'OK' })).settled[0].fields).toMatchObject({ state: 'tracking', track_tries: 1, last_error: 'tracking not read: still booked' })
    for (const message of ['BOOKING_NOT_SYNCED', 'Rate limit exceeded']) {
      const failure = { failures: [{ reference_number: 'X1', message }] }
      const retry = await run(failure, GIVE_UP_MS - 1)
      expect(retry.settled[0].fields).toMatchObject({ state: 'due', last_error: expect.stringContaining(message), next_try_at: new Date(+NOW + RETRY_MS).toISOString() })
      expect(retry.alerts).toEqual([])
      const last = await run(failure, GIVE_UP_MS)
      expect(last.settled[0].fields.state).toBe('gave_up')
      expect(last.alerts).toEqual([{ kind: 'cancel_failed', key: 'cancel_failed:DTDC:X1' }])
    }
  } finally { vi.unstubAllEnvs() }
})

it.each(['guard', 'on'])('ends a rate-limited owner cancel without inferring pickup from another X (%s)', async setting => {
  vi.stubEnv('OWNER_CANCEL', setting)
  try {
    const w = deps([cancel('X1', { reason: 'owner', created_at: new Date(+NOW - GIVE_UP_MS).toISOString() })])
    w.d.couriers = { DTDC: dtdc({ failures: [{ reference_number: 'X1', message: 'Rate limit exceeded' }] },
      { reference_number: 'X2', status: 'delivered' }) }
    await runDueCancels(NOW, w.d)
    expect(w.settled[0].fields.state).toBe('gave_up')
    expect(w.settled[0].fields).not.toHaveProperty('owner_pickup')
    expect(w.alerts).toEqual([{ kind: 'cancel_failed', key: 'cancel_failed:DTDC:X1' }])
  } finally { vi.unstubAllEnvs() }
})

it.each(['off', 'shadow', 'on'])('10567 in %s: a queued retry stops when pickup occurs in the meantime', async mode => {
  vi.stubEnv('AUTO_FULFIL', mode)
  try {
    const number = 'X1011887500'
    const w = deps([cancel(number, { reason:'courier', order_number:10567, tries:2 })])
    w.d.proof = async () => new Map([[number, {state:'proven', at:Date.parse('2026-12-19T12:09:11Z'), by:'pickup_completed'}]])
    const result = await runDueCancels(new Date('2026-12-21T05:11:36Z'), w.d)
    expect(result.pickedUp).toBe(1)
    expect(w.courier.calls.cancel).toEqual([])
    expect(w.settled[0].fields.state).toBe('picked_up')
    expect(w.alerts).toMatchObject([{kind:'picked_up_while_cancelling'}])
  } finally { vi.unstubAllEnvs() }
})
