import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FlowOrder } from '@/lib/flow/react'
import type { StoredRow } from '@/lib/slips/print'
import type { SlipOrder, SlipStrip } from '@/lib/slips/types'
import { order, sameAs } from './helpers/print-world'

/** Parcel actions as server actions (D199): access checks, fresh reads, cancel then queue. Invented orders only. */
const m = vi.hoisted(() => ({
  operator: vi.fn(), graphql: vi.fn(), cancel: vi.fn(), queue: vi.fn(), calls: [] as string[],
  orders: new Map<string, unknown>(), rows: new Map<number, unknown>(), open: [] as unknown[], pages: [] as { kind: string }[], riders: [] as { order_number: number }[],
}))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: m.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/couriers', () => ({ canBook: () => true, couriers: () => ({ DTDC: {}, Delhivery: {} }) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/flow/cancels', () => ({ requestCancel: m.cancel }))
vi.mock('@/lib/flow/pages', () => ({ queuePage: m.queue }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { graphql = m.graphql; config = { storeDomain: 'test.myshopify.com' } } }))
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
    from: (table: string) => {
      const chain: Record<string, unknown> = {}
      for (const name of ['select', 'eq', 'in', 'limit', 'insert']) chain[name] = () => chain
      chain.then = (done: (value: unknown) => void) => done({ data: table === 'slip_pages' ? m.pages : m.riders, error: null })
      return chain
    },
  }),
}))
import { deskBlock } from '@/lib/flow/desk-check'
import { addBoxAction, changeCourierAction, lookUpParcelAction, sendAgainAction, saveCourierChoiceAction } from '@/app/(shell)/dispatch/parcel-actions'

const X1 = 'X1000000001', B2 = 'X1000000002', R1 = 'X1000000003'
const OWNER = { id: 'u1', email: 'owner@example.test', name: 'Owner', role: 'admin' }
const DESK = { id: 'u2', email: 'desk@example.test', name: 'Dispatch', role: 'operator' }
const flow = (o: SlipOrder, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...o, cancelledAt: null, closed: false, fulfillments: [], ...changes })
const inProgress = (n: number) => order(n, { fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const left = (n: number, numbers: string[]) => flow({ ...inProgress(n), fulfillmentStatus: 'FULFILLED', fulfillmentOrders: [] }, { fulfillments: [{ id: `f${n}`, status: 'SUCCESS', createdAt: '2026-12-07T10:00:00Z', tracking: numbers.map(number => ({ company: 'DTDC', number })) }] })
function put(o: FlowOrder, strip: Partial<SlipStrip>) {
  m.orders.set(o.id, o)
  const n = Number(o.name.replace('Qimati', ''))
  m.rows.set(n, { id: `r${n}`, batch_id: 'b', order_id: o.id, order_name: o.name, order_number: n, mark: 'PACK', progress: 'marked', progress_error: null, printed_at: '2026-12-07T05:00:00Z', firstPrinted: '2026-12-07T05:00:00Z', held_at: null, lines: null, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...strip } } satisfies StoredRow)
}
beforeEach(() => {
  vi.stubEnv('PARCEL_OPERATOR_ID', DESK.id)
  vi.clearAllMocks()
  m.orders.clear(); m.rows.clear(); m.open = []; m.pages = []; m.riders = []; m.calls.length = 0
  m.operator.mockResolvedValue(OWNER)
  m.cancel.mockImplementation(async (input: { number: string }) => { m.calls.push(`cancel ${input.number}`); return 'requested' })
  m.queue.mockImplementation(async (input: { kind: string }) => { m.calls.push(`queue ${input.kind}`); return 'queued' })
})
afterEach(() => vi.unstubAllEnvs())

describe('the courier for the next order', () => {
  it.each([OWNER, DESK])('$role changes only courier tags on the reviewed Shopify profile, even for an order already sent', async actor => {
    m.operator.mockResolvedValue(actor)
    const id = 'gid://shopify/Customer/81'
    const o = left(9801, [X1])
    o.customer = { id, phone: null, email: null, displayName: null, tags: ['wholesale', 'Courier:DTDC'] }
    put(o, { tracking: { number: X1, addressKey: 'k' } })
    m.graphql.mockImplementation(async (query: string, vars: { id: string; tags: string[] }) => {
      const op = query.includes('tagsAdd(') ? 'tagsAdd' : 'tagsRemove'
      const before = o.customer!.tags ?? []
      o.customer!.tags = op === 'tagsAdd' ? [...before, ...vars.tags] : before.filter(t => !vars.tags.includes(t))
      return { [op]: { node: { id, tags: o.customer!.tags }, userErrors: [] } }
    })
    const card = (await lookUpParcelAction(9801)).view
    expect(card?.customerChoice).toEqual({ id, courier: 'DTDC' })
    const choice = { id, courier: 'DTDC' as const }
    expect((await saveCourierChoiceAction(9801, choice, 'Delhivery')).ok).toBe(true)
    expect(o.customer.tags).toEqual(['wholesale', 'Courier:Delhivery'])
    expect((await saveCourierChoiceAction(9801, choice, 'Tirupati')).ok).toBe(false)
    expect((await saveCourierChoiceAction(9801, { id, courier: 'Delhivery' }, null)).ok).toBe(true)
    expect(o.customer.tags).toEqual(['wholesale'])
    expect(m.calls).toEqual([])
    expect(m.graphql.mock.calls.every(([, vars]) => vars.id === id)).toBe(true)
  })
  it('rejects other operators, stale customer IDs and unsupported couriers without Shopify writes', async () => {
    const choice = { id: 'gid://shopify/Customer/1', courier: null }
    put(flow(inProgress(9801), { customer: { id: choice.id, phone: null, email: null, displayName: null } }), {})
    expect((await saveCourierChoiceAction(9801, { ...choice, id: 'gid://shopify/Customer/2' }, 'DTDC')).ok).toBe(false)
    expect((await saveCourierChoiceAction(9801, choice, 'other' as never)).ok).toBe(false)
    m.operator.mockResolvedValue({ ...OWNER, role: 'operator' })
    expect((await saveCourierChoiceAction(9801, choice, 'DTDC')).ok).toBe(false)
    expect(m.graphql).not.toHaveBeenCalled()
  })
})

describe('parcel permissions', () => {
  it('lets the designated operator look up an order and change courier under their own identity', async () => {
    m.operator.mockResolvedValue(DESK)
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    expect((await lookUpParcelAction(9801)).view?.order).toBe('Qimati9801')
    expect((await changeCourierAction(9801, 'Delhivery')).ok).toBe(true)
    expect(m.cancel).toHaveBeenCalledWith(expect.objectContaining({ by: DESK.email }))
    expect(m.queue).toHaveBeenCalledWith(expect.objectContaining({ by: DESK.email }))
  })
  it.each(['another-id', '', undefined])('rejects a mismatched or missing ID (%s) even with the same name and email', async id => {
    vi.stubEnv('PARCEL_OPERATOR_ID', id)
    m.operator.mockResolvedValue(DESK)
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    for (const answer of [await lookUpParcelAction(9801), await changeCourierAction(9801, 'Delhivery'), await addBoxAction(9801), await sendAgainAction(9801, [])]) expect(answer).toEqual({ ok: false, message: 'This account cannot change parcels.' })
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
  it.each(['guard', 'on'])('keeps every member stopped, even after an edit or outside fulfilment (%s)', async mode => {
    vi.stubEnv('OWNER_CANCEL', mode)
    try {
      const members = [9801, 9802, 9803], stop = { number: X1, note: 'Porter' }
      put(left(9801, ['OTHER']), { ownerMembers: members, ownerCancel: stop, tracking: { number: '', cancelled: [X1], addressKey: 'k' } })
      put(flow(inProgress(9802)), { ownerMembers: members, ownerCancel: { ...stop, parcel: 9801 }, edited: true,
        ridesOn: { order: 9801, number: 'X111111', courier: 'DTDC' } })
      put(flow(inProgress(9803)), { ownerMembers: members, ownerCancel: { ...stop, parcel: 9801 } })
      const before = structuredClone(m.rows)
      m.orders.clear() // The refusal does not depend on being able to read Shopify again.
      const message = 'Qimati9801: DTDC booking cancelled (Porter). Loupe does not send this parcel again. Its orders are fulfilled by hand: ask the owner.'
      for (const n of members) {
        for (const courier of ['DTDC', 'Delhivery', 'Speed Post', 'Tirupati', 'International'] as const)
          expect(await changeCourierAction(n, courier)).toEqual({ ok: false, message })
        for (const answer of [await lookUpParcelAction(n), await addBoxAction(n), await sendAgainAction(n, [])])
          expect(answer).toEqual({ ok: false, message })
      }
      expect(m.calls).toEqual([])
      expect(m.rows).toEqual(before)
    } finally { vi.unstubAllEnvs() }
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
    expect(await changeCourierAction(9801, 'Delhivery')).toEqual({ ok: false, message: `Qimati9801's parcel may already be with DTDC (${X1}). Loupe changed nothing. Ask the owner.` })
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
  it.each([OWNER, DESK])('blocks a known pickup before $role can queue an extra box', async actor => {
    m.operator.mockResolvedValue(actor)
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    vi.mocked(deskBlock).mockResolvedValueOnce('Pickup recorded')
    expect(await addBoxAction(9801)).toEqual({ok:false, message:'Pickup recorded'})
    expect(m.queue).not.toHaveBeenCalled()
  })
  it.each([OWNER, DESK])('$role queues a box page for a parcel with a live number in the office, only once', async actor => {
    m.operator.mockResolvedValue(actor)
    put(flow(inProgress(9801)), { tracking: { number: X1, addressKey: 'k' } })
    expect(await addBoxAction(9801)).toEqual({ ok: true, message: "Qimati9801's second box is booked and printed with the next print." })
    expect(m.queue).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, kind: 'box', by: actor.email })
    m.pages = [{ kind: 'box' }]
    expect((await addBoxAction(9801)).message).toBe('A second box for Qimati9801 is already waiting to print.')
    expect(m.calls).toEqual(['queue box'])
  })
})

describe('Send again (R5.6)', () => {
  it.each([OWNER, DESK])('$role must confirm all orders in the same parcel before queuing the re-send', async actor => {
    m.operator.mockResolvedValue(actor)
    put(left(9801, [X1]), { tracking: { number: X1, addressKey: 'k' }, with: [{ number: 9800, status: 'PACK' }] })
    put(left(9800, [X1]), { ridesOn: { order: 9801, number: X1, courier: 'DTDC' } })
    put(left(9802, [X1]), { ridesOn: { order: 9801, number: X1, courier: 'DTDC' } })
    m.riders = [{ order_number: 9802 }]
    expect((await lookUpParcelAction(9801)).view).toMatchObject({ why: { resend: null }, alsoGoes: ['Qimati9800', 'Qimati9802'] })
    expect(await sendAgainAction(9801, ['Qimati9800'])).toEqual({ ok: false, message: 'The parcel changed since you looked: it carried Qimati9800, Qimati9802. Look it up again.' })
    expect(m.calls).toEqual([])
    expect(await sendAgainAction(9801, ['Qimati9802', 'Qimati9800'])).toEqual({ ok: true, message: "Qimati9801's new number is booked and printed with the next print. Scan it at the table to send the parcel." })
    expect(m.queue).toHaveBeenCalledWith({ orderId: 'gid://shopify/Order/9801', orderNumber: 9801, kind: 'resend', by: actor.email })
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

describe('the parcel card', () => {
  it('renders the look-up with no order chosen, and reads nothing until one is typed', async () => {
    const { createElement } = await import('react'), { renderToString } = await import('react-dom/server')
    const { ParcelActions } = await import('@/components/dispatch/ParcelActions')
    const html = renderToString(createElement(ParcelActions)).replace(/<!-- -->/g, '')
    expect(html).toContain('Change a parcel'); expect(html).toContain('aria-label="Order number"'); expect(html).not.toContain('Change courier')
    expect(m.calls).toEqual([])
  })
})
