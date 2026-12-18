import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boxFacts } from '@/lib/flow/owner-box'
import { decideParcel } from '@/lib/slips/club'
import { as, cancelled, onHold, print, rows, scan, X1 as packedX } from './helpers/club-world'
import type { FlowOrder } from '@/lib/flow/react'
import type { StoredRow } from '@/lib/slips/print'
import type { SlipOrder, SlipStrip } from '@/lib/slips/types'
import { shopOrder } from './helpers/scan-world'
import { gid, order, printWorld, sameAs } from './helpers/print-world'

/** The owner's parcel actions as server actions (D199): owner only, fresh reads, cancel then queue. Invented orders only. */
const m = vi.hoisted(() => ({
  state: 'done', confirmed: true, env: { ownerCancel: false }, rpc: vi.fn(), record: vi.fn(), operator: vi.fn(), cancel: vi.fn(), queue: vi.fn(), calls: [] as string[],
  orders: new Map<string, unknown>(), rows: new Map<number, unknown>(), open: [] as unknown[], pages: [] as { kind: string; order_number?: number; state?: string; frozen?: string }[], riders: [] as { order_number: number }[],
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: m.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/couriers', () => ({ canBook: () => true, couriers: () => ({ DTDC: {}, Delhivery: {} }) }))
vi.mock('@/lib/env', () => ({ serverEnv: m.env }))
vi.mock('@/lib/flow/cancels', () => ({ requestCancel: m.cancel }))
vi.mock('@/lib/flow/pages', () => ({ queuePage: m.queue, recordPage: m.record }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'test.myshopify.com' } } }))
vi.mock('@/lib/shopify/flow-orders', () => ({ readFlowOrders: async (_: unknown, ids: string[]) => ids.map(id => m.orders.get(id)).filter(Boolean) }))
vi.mock('@/lib/shopify/slip-orders', () => ({ listOpenOrders: async () => ({ orders: m.open, truncated: false }), slipShopifyError: (e: unknown) => (e instanceof Error ? e.message : 'Shopify did not answer.') }))
vi.mock('@/lib/slips/store', () => {
  const all = () => [...m.rows.values()] as StoredRow[]
  return {
    loadRowByNumber: async (n: number) => m.rows.get(n) ?? null,
    loadRowsByNumbers: async (ns: number[]) => all().filter(row => ns.includes(row.order_number)),
    rowsOf: async (ids: string[]) => all().filter(row => ids.includes(row.order_id)),
  }
})
vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: () => ({
    rpc: m.rpc,
    from: (table: string) => {
      const chain: Record<string, unknown> = {}
      let condition = ''
      chain.or = (value: string) => { condition = value; return chain }
      for (const name of ['select', 'eq', 'in', 'limit']) chain[name] = () => chain
      chain.single = async () => ({ data: { state: m.state, cancel_confirmed: m.confirmed } })
      chain.then = (done: (value: unknown) => void) => done({ data: table === 'slip_pages' ? m.pages.filter(p => condition
        ? condition.includes(p.state!) || condition.includes('detail->>frozen.eq.' + p.frozen) : !p.order_number) : m.riders, error: null })
      return chain
    },
  }),
}))
import { addBoxAction, changeCourierAction, lookUpParcelAction, sendAgainAction } from '@/app/(shell)/dispatch/parcel-actions'

const X1 = 'X1000000001', B2 = 'X1000000002', R1 = 'X1000000003'
const OWNER = { id: 'u1', email: 'owner@example.test', name: 'Owner', role: 'admin' }
const flow = (o: SlipOrder, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [], ...changes })
const inProgress = (n: number) => order(n, { fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const left = (n: number, numbers: string[]) => flow({ ...inProgress(n), fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [] }, { fulfillments: [{ id: `f${n}`, status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', tracking: numbers.map(number => ({ company: 'DTDC', number })) }] })
function put(o: FlowOrder, strip: Partial<SlipStrip>) {
  m.orders.set(o.id, o)
  const n = Number(o.name.replace('Qimati', ''))
  if (strip.ownerCancel) {
    strip.ownerMembers ??= [n]
    strip.ownerCancel.facts ??= { ...boxFacts(o), marked: false, takenOut: null }
  }
  m.rows.set(n, { id: `r${n}`, batch_id: 'b', order_id: o.id, order_name: o.name, order_number: n, mark: 'PACK', progress: 'marked', progress_error: null, printed_at: '2026-12-07T05:00:00Z', firstPrinted: '2026-12-07T05:00:00Z', held_at: null, lines: null, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...strip } } satisfies StoredRow)
}
beforeEach(() => {
  vi.clearAllMocks()
  m.state = 'done'
  m.confirmed = true
  m.env.ownerCancel = false
  m.orders.clear(); m.rows.clear(); m.open = []; m.pages = []; m.riders = []; m.calls.length = 0
  m.operator.mockResolvedValue(OWNER)
  m.cancel.mockImplementation(async (input: { number: string }) => { m.calls.push(`cancel ${input.number}`); return 'requested' })
  m.queue.mockImplementation(async (input: { kind: string }) => { m.calls.push(`queue ${input.kind}`); return 'queued' })
})

describe('owner only', () => {
  it('an operator who is not the owner is refused before anything is read or written', async () => {
    m.operator.mockResolvedValue({ ...OWNER, role: 'operator' })
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    for (const answer of [await lookUpParcelAction(9801), await changeCourierAction(9801, 'Delhivery'), await addBoxAction(9801), await sendAgainAction(9801, [])]) expect(answer).toEqual({ ok: false, message: 'Only the owner can change a parcel.' })
    expect(m.calls).toEqual([])
  })
  it('a bad order number or courier is refused', async () => {
    expect((await changeCourierAction(0, 'Delhivery')).message).toBe('Type the order number, for example 9801.')
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    expect((await changeCourierAction(9801, 'Blue Dart' as never)).message).toBe('Pick a courier.')
    expect((await lookUpParcelAction(9809)).message).toBe('Qimati9809 has no slip from Loupe.')
  })
})

describe('Change courier (R5.4)', () => {
  it('directs a stopped rider or listed member to its carrier without checking pickup on the wrong slip', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    m.env.ownerCancel = true
    try {
      for (const ridesOn of [undefined, { order: 9801, number: X1, courier: 'DTDC' as const }]) {
        put(flow(inProgress(9802)), { ownerCancel: { number: X1, note: 'Porter', parcel: 9801 }, ridesOn })
        const message = 'Change the courier on Qimati9801: it carries this order.'
        expect((await lookUpParcelAction(9802)).view?.why.courier).toBe(message)
        expect(await changeCourierAction(9802, 'DTDC')).toEqual({ ok: false, message })
      }
      expect(m.rpc).not.toHaveBeenCalled()
      expect(m.queue).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
  it('only the admin choosing a courier can clear the matching owner instruction and queue its page together', async () => {
    m.env.ownerCancel = true
    put(flow(inProgress(9801)), { ownerCancel: { number: X1, note: 'Porter' }, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    m.operator.mockResolvedValueOnce({ ...OWNER, role: 'operator' })
    expect((await changeCourierAction(9801, 'DTDC')).ok).toBe(false)
    m.rpc.mockResolvedValue({ data: false })
    await lookUpParcelAction(9801)
    expect(m.rpc).toHaveBeenCalledWith('flow_owner_pickup', expect.objectContaining({ p_number: X1 }))
    m.rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: 'page' })
    expect((await changeCourierAction(9801, 'DTDC')).ok).toBe(true)
    expect(m.rpc).toHaveBeenLastCalledWith('flow_owner_change', expect.objectContaining({ p_number: X1, p_order_number: 9801, p_courier: 'DTDC' }))
    expect(m.queue).not.toHaveBeenCalled()
    expect(m.record).not.toHaveBeenCalled() // The RPC records the actual replacement kind.
    m.rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ error: { code: '23505' } })
    expect((await changeCourierAction(9801, 'Delhivery')).ok).toBe(false)
  })
  it.each(['due', 'working', 'tracking'])('needs the exact acknowledgement while DTDC is still %s', async state => {
    m.env.ownerCancel = true
    m.state = state
    put(flow(inProgress(9801)), { ownerCancel: { number: X1, note: 'Porter' }, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    m.rpc.mockImplementation(async fn => ({ data: fn === 'flow_owner_pickup' ? false : 'page' }))
    const warning = `DTDC has not confirmed the cancel of ${X1} yet. Booking again may make a second parcel.`
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ pickup: X1, pending: true, stranded: warning })
    for (const ack of [undefined, B2]) expect(await changeCourierAction(9801, 'DTDC', ack)).toEqual({ ok: false, message: warning })
    expect(m.rpc.mock.calls.every(([fn]) => fn === 'flow_owner_pickup')).toBe(true)
    expect((await changeCourierAction(9801, 'DTDC', X1)).ok).toBe(true)
    expect(m.rpc).toHaveBeenLastCalledWith('flow_owner_change', expect.objectContaining({ p_acknowledged: X1 }))
  })
  it.each(['gave_up', 'done'])('requires the exact X after an unconfirmed terminal cancel (%s)', async state => {
    m.env.ownerCancel = true
    m.state = state
    m.confirmed = false
    put(flow(inProgress(9801)), { ownerCancel: { number: X1, note: 'Porter' }, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    m.rpc.mockImplementation(async fn => ({ data: fn === 'flow_owner_pickup' ? false : 'page' }))
    const warning = `DTDC never confirmed the cancel of ${X1}. Booking again may make a second parcel.`
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ pickup: X1, unconfirmed: true, stranded: warning })
    for (const ack of [undefined, B2]) expect(await changeCourierAction(9801, 'DTDC', ack)).toEqual({ ok: false, message: warning })
    expect(m.rpc.mock.calls.every(([fn]) => fn === 'flow_owner_pickup')).toBe(true)
    expect((await changeCourierAction(9801, 'DTDC', X1)).ok).toBe(true)
    expect(m.rpc).toHaveBeenLastCalledWith('flow_owner_change', expect.objectContaining({ p_acknowledged: X1 }))
  })
  it.each(['due', 'done'])('requires a fresh acknowledgement for a known pickup even when the cancel is %s', async state => {
    m.state = state
    m.env.ownerCancel = true
    put(flow(inProgress(9801)), { ownerCancel: { number: X1, note: 'Porter' }, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    m.rpc.mockImplementation(async fn => ({ data: fn === 'flow_owner_pickup' ? true : 'page' }))
    const warning = `DTDC already has this parcel (${X1}). Booking again makes a second parcel.`
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ pickup: X1, stranded: warning })
    for (const ack of [undefined, B2]) expect(await changeCourierAction(9801, 'DTDC', ack)).toEqual({ ok: false, message: warning })
    expect(m.rpc.mock.calls.every(([fn]) => fn === 'flow_owner_pickup')).toBe(true)
    expect((await changeCourierAction(9801, 'DTDC', X1)).ok).toBe(true)
    expect(m.rpc).toHaveBeenLastCalledWith('flow_owner_change', expect.objectContaining({ p_acknowledged: X1 }))
  })
  it('cancels every live number of the parcel at the click, then queues the courier page with the owner', async () => {
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k', boxes: [{ number: B2 }] } })
    expect(await changeCourierAction(9801, 'Speed Post')).toEqual({ ok: true, message: `${X1} and ${B2} are cancelled. Qimati9801's new slip with India Post prints with the next print.` })
    expect(m.calls).toEqual([`cancel ${X1}`, `cancel ${B2}`, 'queue courier'])
    expect(m.cancel).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, courier: 'DTDC', number: X1, reason: 'courier', by: OWNER.email, deliberate: true }) // D215 seam C: his own button
    expect(m.queue).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, kind: 'courier', detail: { courier: 'Speed Post' }, by: OWNER.email })
  })
  it('D215 re-check 3, fix 3: a number kept with the courier: nothing cancelled, nothing queued, the owner told why', async () => {
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    m.cancel.mockResolvedValueOnce('kept')
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: false, message: `Qimati9801's parcel is already with DTDC (${X1}). Loupe changed nothing. Ask the owner.` })
    expect(m.queue).not.toHaveBeenCalled()
  })
  it('a queue that fails after the cancel is never silent, and the second press queues it', async () => {
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    m.queue.mockRejectedValueOnce(new Error('The page could not be queued. Try again.'))
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: false, message: `${X1} is cancelled, but the new slip could not be queued. Press Change courier again.` })
    put(flow(inProgress(9801)), { tracking: { number: '', addressKey: 'k', cancelled: [X1] } }) // what flow_request_cancel left
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ stranded: `${X1} is cancelled and no new slip is waiting. Press Change courier to print one.`, why: { courier: null } })
    m.calls.length = 0
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: true, message: "Qimati9801's new slip with Delhivery prints with the next print." })
    expect(m.calls).toEqual(['queue courier'])
  })
  it('a second press while its page waits is "already waiting", and nothing is cancelled', async () => {
    put(flow(inProgress(9801)), { tracking: { number: '', addressKey: 'k', cancelled: [X1] } })
    m.pages = [{ kind: 'courier' }]
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: false, message: 'A new slip for Qimati9801 is already waiting to print.' })
    m.pages = []
    m.queue.mockResolvedValueOnce('already') // the page went in between the read and the insert
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: true, message: 'A new slip for Qimati9801 is already waiting to print.' })
    expect(m.cancel).not.toHaveBeenCalled()
  })
  it('review I: a parcel numbered by hand that holds another order is refused for a courier Loupe books; nothing is cancelled or queued', async () => {
    const o = flow(inProgress(9801)), rider = { ...sameAs(9801, 9802), fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: 'fo9802', status: 'IN_PROGRESS', holdReasons: [] }] }
    put(o, { carrier: 'Tirupati', parcelOf: 9801, with: [{ number: 9802, status: 'In progress' }] })
    put(flow(rider), { carrier: 'Tirupati', parcelOf: 9801 })
    m.open = [rider]
    expect(await changeCourierAction(9801, 'DTDC')).toEqual({ ok: false, message: 'Qimati9801 carries Qimati9802 in a parcel numbered by hand. Loupe cannot move that whole parcel to DTDC: send it as it is.' })
    expect(m.calls).toEqual([])
    expect(await changeCourierAction(9801, 'Speed Post')).toMatchObject({ ok: true })
    expect(m.calls).toEqual(['queue courier'])
  })
  it('a rider is told its carrier; a parcel that left is refused; nothing is cancelled', async () => {
    put(flow(inProgress(9802)), { ridesOn: { order: 9801, number: X1, courier: 'DTDC' } })
    expect((await changeCourierAction(9802, 'Delhivery')).message).toBe("Qimati9802 travels in Qimati9801's parcel. Change the courier on Qimati9801: the whole parcel changes courier.")
    put(left(9803, [X1]), { tracking: { number: X1, addressKey: 'k' } })
    expect((await changeCourierAction(9803, 'Delhivery')).message).toBe(`Qimati9803 has left the office with DTDC ${X1}. Its courier cannot change now.`)
    expect(m.calls).toEqual([])
  })
})

describe('Add box (R5.5)', () => {
  it('queues a box page for a parcel with a live number in the office; again is "already waiting"', async () => {
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    expect(await addBoxAction(9801)).toEqual({ ok: true, message: "Qimati9801's second box is booked and printed with the next print." })
    expect(m.queue).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, kind: 'box', by: OWNER.email })
    m.pages = [{ kind: 'box' }]
    expect((await addBoxAction(9801)).message).toBe('A second box for Qimati9801 is already waiting to print.')
    expect(m.calls).toEqual(['queue box'])
  })
})

describe('Send again (R5.6)', () => {
  it('names the other orders of the parcel; a changed parcel queues nothing; the confirmed one queues the re-send', async () => {
    put(left(9801, [X1]), { tracking: { number: X1, addressKey: 'k' }, with: [{ number: 9800, status: 'PACK' }] })
    put(left(9800, [X1]), { ridesOn: { order: 9801, number: X1, courier: 'DTDC' } })
    put(left(9802, [X1]), { ridesOn: { order: 9801, number: X1, courier: 'DTDC' } })
    m.riders = [{ order_number: 9802 }]
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ why: { resend: null }, alsoGoes: ['Qimati9800', 'Qimati9802'] })
    expect(await sendAgainAction(9801, ['Qimati9800'])).toEqual({ ok: false, message: 'The parcel changed since you looked: it carried Qimati9800, Qimati9802. Look it up again.' })
    expect(m.calls).toEqual([])
    expect(await sendAgainAction(9801, ['Qimati9802', 'Qimati9800'])).toEqual({ ok: true, message: "Qimati9801's new number is booked and printed with the next print. Scan it at the table to send the parcel." })
    expect(m.queue).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, kind: 'resend', by: OWNER.email })
  })
  it('a re-send never scanned is cancelled first, at its own courier', async () => {
    put(left(9801, [X1]), { tracking: { number: X1, addressKey: 'k', resent: [{ number: R1, at: '2026-12-08T05:00:00Z', courier: 'DTDC' }] } })
    expect(await sendAgainAction(9801, [])).toEqual({ ok: true, message: `${R1} is cancelled. Qimati9801's new number is booked and printed with the next print. Scan it at the table to send the parcel.` })
    expect(m.calls).toEqual([`cancel ${R1}`, 'queue resend'])
    expect(m.cancel).toHaveBeenCalledWith(expect.objectContaining({ number: R1, courier: 'DTDC', reason: 'rebook', deliberate: true }))
  })
  it('an order still in the office is refused', async () => {
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    expect((await sendAgainAction(9801, [])).message).toBe('Qimati9801 has not left yet. Send again is for a parcel that came back.')
    expect(m.calls).toEqual([])
  })
})

describe('the owner\'s card', () => {
  it('renders the look-up with no order chosen, and reads nothing until one is typed', async () => {
    const { createElement } = await import('react'), { renderToString } = await import('react-dom/server')
    const { ParcelActions } = await import('@/components/dispatch/ParcelActions')
    const html = renderToString(createElement(ParcelActions)).replace(/<!-- -->/g, '')
    expect(html).toContain('Change a parcel'); expect(html).toContain('aria-label="Order number"'); expect(html).not.toContain('Change courier')
    expect(m.calls).toEqual([])
  })
})

describe('D222 stopped boxes', () => {
  beforeEach(() => {
    vi.stubEnv('OWNER_CANCEL', 'on')
    m.env.ownerCancel = true
    m.rpc.mockImplementation(async fn => ({ data: fn === 'flow_owner_pickup' ? false : 'page' }))
    return () => vi.unstubAllEnvs()
  })
  const a = 9801, b = 9802
  function stopped() {
    const carrier = flow(inProgress(a)), rider = flow(sameAs(a, b))
    const stop = { number: X1, note: 'Pickup' }, ownerMembers = [a, b]
    put(carrier, { ownerCancel: stop, ownerMembers, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    put(rider, { ownerCancel: { number: X1, note: 'Pickup', parcel: a }, ownerMembers, ridesOn: { order: a, number: X1, courier: 'DTDC' } })
    return { carrier, rider, row: m.rows.get(b) as StoredRow }
  }
  const refusal = (n: number, why: string) => ({ ok: false, message: `This box changed while it was stopped: Qimati${n}: ${why}. Loupe cannot send it again by itself. Ask the owner: its orders are fulfilled by hand.` })
  it.each([
    ['B4', 'address changed'], ['city', 'address changed'], ['B5', 'address changed'], ['B6', 'cancelled in Shopify'],
    ['closed', 'closed in Shopify'], ['fulfilled', 'fulfilled in Shopify'], ['partial', 'fulfilled in Shopify'],
    ['missing', 'the order could not be read'], ['hold', 'on hold now'], ['release', 'hold lifted'],
    ['paid', 'paid now'], ['unpaid', 'not fully paid'], ['taken', 'pieces taken out'], ['marked', 'hold changed'],
    ['unread', 'fulfilment cannot be checked'], ['ride', 'the parcel changed'], ['owed', 'a page is waiting'],
    ['missing facts', 'the original order could not be verified'], ['frozen', 'a page is waiting'], ['queued', 'a page is waiting'], ['working', 'a page is waiting'],
    ['red', 'a page is waiting'], ['question', 'a page is waiting'],
  ])('refuses %s without changing the box', async (state, why) => {
    const { carrier, rider, row } = stopped()
    const was = row.strip.ownerCancel!.facts!
    switch (state) {
      case 'B4': rider.shippingAddress!.address2 = 'Unit 2'; break
      case 'city': rider.shippingAddress!.city = 'Elsewhere'; break
      case 'B5': carrier.shippingAddress!.address1 = 'New street'; break
      case 'B6': rider.cancelledAt = '2026-12-18'; rider.closed = true; break
      case 'closed': rider.closed = true; break
      case 'fulfilled': rider.fulfillmentStatus = 'FULFILLED'; break
      case 'partial': rider.fulfillmentStatus = 'PARTIALLY_FULFILLED'; break
      case 'missing': m.orders.delete(rider.id); break
      case 'hold': rider.tags = ['hold']; break
      case 'release': was.held = true; break
      case 'paid': was.paid = false; was.takenOut = row.strip.takenOut = { order: a, number: X1 }; break
      case 'unpaid': rider.financialStatus = 'PARTIALLY_PAID'; break
      case 'taken': row.strip.takenOut = { order: a, number: X1 }; break
      case 'marked': row.held_at = '2026-12-18'; break
      case 'unread': rider.fulfillmentOrdersComplete = false; break
      case 'ride': row.strip.ridesOn!.order = 9803; break
      case 'owed': was.marked = true; row.held_at = '2026-12-18'; break
      case 'missing facts': delete row.strip.ownerCancel!.facts; break
      case 'frozen': m.pages.push({ kind: 'address', order_number: b, state: 'printed', frozen: X1 }); break
      default: m.pages.push({ kind: 'address', order_number: b, state })
    }
    const before = structuredClone([m.rows, m.pages])
    expect(await changeCourierAction(a, 'Delhivery', X1)).toEqual(refusal(state === 'B5' ? a : b, why))
    expect([m.rows, m.pages]).toEqual(before)
    expect(m.rpc).not.toHaveBeenCalled()
    expect(m.calls).toEqual([])
  })
  it.each(['Speed Post', 'Tirupati', 'International'] as const)('B7 refuses %s even on an unchanged box', async courier => {
    stopped()
    expect(await changeCourierAction(a, courier)).toEqual(refusal(a, 'Loupe cannot book a number for this box with ' + (courier === 'Speed Post' ? 'India Post' : courier)))
    expect(m.rpc).not.toHaveBeenCalled()
    expect(m.calls).toEqual([])
  })
  it('keeps a listed older hold only while the scanner can release the same hold', async () => {
    const carrier = flow(inProgress(b)), rider = flow(onHold(sameAs(b, a)))
    const ownerMembers = [b, a], stop = { number: X1, note: 'Pickup' }
    put(carrier, { ownerCancel: stop, ownerMembers, with: [{ number: a, status: 'HOLD' }], heldWith: [a],
      tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
    const atStop = shopOrder(a, 'ON_HOLD', { shippingAddress: rider.shippingAddress, phone: rider.phone })
    put(rider, { ownerCancel: { ...stop, parcel: b, facts: { ...boxFacts(atStop), marked: true, takenOut: null } }, ownerMembers })
    const row = m.rows.get(a) as StoredRow
    row.held_at = '2026-12-18'
    rider.fulfillmentOrders[0].holdCodes = ['INCORRECT_ADDRESS']
    expect(await changeCourierAction(b, 'Delhivery')).toEqual(refusal(a, 'hold changed'))
    expect(m.rpc).not.toHaveBeenCalled()
    rider.fulfillmentOrders[0].holdCodes = ['OTHER']
    expect((await changeCourierAction(b, 'Delhivery')).ok).toBe(true)
  })
  it('refuses a DTDC D sticker for a box too bulky for a booked X', async () => {
    const { carrier } = stopped()
    carrier.lines[0].title = 'Bag (Tote Bag)'
    expect(await changeCourierAction(a, 'DTDC')).toEqual(refusal(a, 'Loupe cannot book a number for this box with DTDC'))
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it('names the rider when a page wins the lock after the fresh read', async () => {
    stopped()
    m.rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ error: { code: 'P0001', message: 'Qimati9802: a page is waiting' } })
    expect(await changeCourierAction(a, 'DTDC')).toEqual(refusal(b, 'a page is waiting'))
    expect(m.calls).toEqual([])
  })
  it.each([1, 3])('hands one courier page to print and sends all %i unchanged orders', async count => {
    const members = [a, b, b + 1].slice(0, count)
    const w = printWorld({ open: members.map(n => as(n)), decide: decideParcel, delhivery: {} })
    await print(w)
    cancelled(w, a)
    for (const n of members) {
      const o = flow(w.state.open.find(o => o.id === gid(n))!), row = w.row(n)
      row.strip.ownerMembers = members
      row.strip.ownerCancel = { number: packedX, note: 'Pickup', parcel: n === a ? undefined : a, facts: { ...boxFacts(o), marked: false, takenOut: null } }
      m.rows.set(n, row)
      m.orders.set(o.id, o)
    }
    const courier = count === 1 ? 'DTDC' : 'Delhivery'
    expect((await changeCourierAction(a, courier)).ok).toBe(true)
    expect(m.rpc).toHaveBeenLastCalledWith('flow_owner_change', expect.objectContaining({ p_courier: courier, p_number: packedX,
      p_facts: Object.fromEntries(members.map(n => [gid(n), boxFacts(m.orders.get(gid(n)) as FlowOrder)])) }))
    // Model the one SQL handoff asserted in D222-checks.sql.
    for (const n of members) {
      delete w.row(n).strip.ownerCancel
      delete w.row(n).strip.ownerMembers
    }
    await w.store.queuePage({ orderId: gid(a), orderNumber: a, kind: 'courier', detail: { courier }, by: 'owner' })
    w.advance(60_000)
    const out = await print(w)
    const next = w.row(a).strip.tracking!.number
    expect(next).toBeTruthy()
    expect(next).not.toBe(packedX)
    expect(out.rows.map(r => r.order_number)).toEqual(members)
    for (const n of members.slice(1)) expect(w.row(n).strip.ridesOn).toEqual({ order: a, number: next, courier })
    expect((await scan(w, packedX, rows(w), true)).sent).toEqual([])
    expect((await scan(w, next, rows(w), true)).sent).toEqual(members)
  })
})
