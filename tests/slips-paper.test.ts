import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredRow } from '@/lib/slips/print'
import type { SlipBatchRow } from '@/lib/slips/types'
import { gid, order } from './helpers/print-world'
import { addressKey } from '@/lib/slips/dtdc'

/** Design 2.4 point 37: paper follows every batch. The store functions run against a pretend database that records each
 * call; the routes run with the sign-in, Shopify and the batch read pretended. */
const db = vi.hoisted(() => ({ queue: [] as { data?: unknown; error?: unknown }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
const readers = vi.hoisted(() => [] as unknown[][])
const mocks = vi.hoisted(() => ({ label: vi.fn<(number: string) => Promise<unknown>>(async () => ({ courier: 'DTDC', org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '0.35', date: '07-12-2026' })), loadBatch: vi.fn(), rowsOf: vi.fn(), record: vi.fn(async () => undefined), readOrders: vi.fn(), printSlips: vi.fn(), reportProgress: vi.fn(async () => 'IN_PROGRESS') }))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'slips-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ rpc: (fn: string, args: unknown) => { db.calls.push({ table: 'rpc', method: fn, args: [args] }); return Promise.resolve(db.queue.shift() ?? { data: null, error: null }) }, from: (table: string) => {
  const next = () => Promise.resolve(db.queue.shift() ?? { data: null, error: null })
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is', 'or', 'gt', 'gte', 'lt', 'lte', 'order', 'limit', 'contains']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = next; builder.single = next
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
  return builder
} }) }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: async () => ({ email: 'op@example.test', role: 'operator' }), actorFor: (operator: { email: string }) => operator.email, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: (origin: string | null) => origin === 'https://ship.qimati-eng.site' }))
vi.mock('@/lib/env', () => ({ serverEnv: { delhiveryPhones: '', delhiveryApiKey: '' } }))
vi.mock('@/lib/couriers', () => ({ couriers: () => ({ DTDC: { label: mocks.label } }), canBook: (id: string) => id === 'DTDC', proofReader: (...args: unknown[]) => { readers.push(args); return 'the courier proof reader' } }))
vi.mock('@/lib/shopify/slip-orders', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/shopify/slip-orders')>()), readOrders: mocks.readOrders, reportProgress: mocks.reportProgress }))
vi.mock('@/lib/slips/print', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/print')>()), printSlips: mocks.printSlips }))
vi.mock('@/lib/slips/store', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/store')>()), loadBatch: mocks.loadBatch, rowsOf: mocks.rowsOf, record: mocks.record }))
import { POST as ack } from '@/app/api/slips/[batch]/ack/route'
import { GET as reprint } from '@/app/api/slips/[batch]/route'
import { POST as printRoute } from '@/app/api/slips/route'
import { GET as reprintOneRoute } from '@/app/api/slips/order/[number]/route'
import { supabaseCancelDeps } from '@/lib/flow/cancels'
import { ackBatch, createBatch, listBatches, liveSlips, loadRowsByNumbers, supabasePrintStore, unackedBatches, waitingOrders } from '@/lib/slips/store'

const BATCH = '11111111-2222-4333-8444-555555555555'
const DTDC_LABEL = { courier: 'DTDC', org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '0.35', date: '07-12-2026' }
const did = (table: string, method: string) => db.calls.filter(call => call.table === table && call.method === method)
const params = (batch: string) => ({ params: Promise.resolve({ batch }) })
const stored = (n: number): StoredRow => ({ id: `row${n}`, batch_id: BATCH, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: `X900000000${n}`, addressKey: 'k', courier: 'DTDC' } }, progress: 'marked', progress_error: null, printed_at: '2026-12-07T05:00:00Z', firstPrinted: '2026-12-07T05:00:00Z', held_at: null, lines: null })
const batchOf = (...numbers: number[]): SlipBatchRow => ({ id: BATCH, printed_by: 'op@example.test', printed_at: '2026-12-07T05:00:00Z', order_count: numbers.length, from_number: null, acked_at: null, rows: [],
  pages: numbers.map(n => ({ id: `page${n}`, order_id: gid(n), order_number: n, kind: 'slip' as const, detail: {}, booked_number: `X900000000${n}`, printed_at: '2026-12-07T05:00:00Z' })) })
beforeEach(() => {
  db.queue.length = 0; db.calls.length = 0; vi.clearAllMocks()
  mocks.readOrders.mockImplementation(async (_client: unknown, ids: string[]) => ids.map(id => order(Number(id.split('/').pop()))))
})

describe('the store: acknowledged once, unacknowledged after two minutes, a new slip waiting', () => {
  it('acknowledges a batch only while it is not acknowledged, and records it once', async () => {
    db.queue.push({ data: [{ id: BATCH }] })
    await expect(ackBatch(BATCH, 'op')).resolves.toBe(true)
    db.queue.push({ data: [] })
    await expect(ackBatch(BATCH, 'op')).resolves.toBe(false)
    expect(did('slip_batches', 'update')).toHaveLength(2); expect(did('slip_batches', 'is')[0]!.args).toEqual(['acked_at', null])
    expect(did('events', 'insert').map(call => (call.args[0] as { event: string }).event)).toEqual(['slips.acked'])
  })
  it('a batch this build makes starts unacknowledged (the column\'s default marks an older Loupe\'s batches as on paper)', async () => {
    db.queue.push({ data: { id: BATCH } })
    await createBatch({ by: 'op', fromNumber: null })
    expect(did('slip_batches', 'insert')[0]!.args[0]).toMatchObject({ acked_at: null })
  })
  it('lists as not on paper only batches with slips, never acknowledged, two minutes after their request finished or 10 minutes after they were made (a restart)', async () => {
    db.queue.push({ data: [] })
    await unackedBatches(new Date('2026-12-07T05:00:00Z'))
    expect(did('slip_batches', 'is')[0]!.args).toEqual(['acked_at', null]); expect(did('slip_batches', 'gt')[0]!.args).toEqual(['order_count', 0])
    expect(did('slip_batches', 'or')[0]!.args).toEqual(['finished_at.lt.2026-12-07T04:58:00.000Z,printed_at.lt.2026-12-07T04:50:00.000Z']); expect(did('slip_batches', 'lt')).toEqual([])
  })
  it('a new slip waiting is a first slip, a release, an address, club or courier page not yet printed; an add-on page is not', async () => {
    db.queue.push({ data: [{ order_id: gid(2) }] })
    await expect(waitingOrders([gid(1), gid(2)])).resolves.toEqual(new Set([gid(2)]))
    const ins = did('slip_pages', 'in').map(call => call.args)
    expect(ins).toContainEqual(['state', ['queued', 'working', 'red', 'question']]); expect(ins).toContainEqual(['kind', ['slip', 'released', 'address', 'club', 'courier']])
  })
})

describe('every completion compares the claim (hard rule 6, review-b round 2 mutants 1 to 3)', () => {
  it('a page write, a page settle and a cancel settle each name their claim, and a refused one reads as refused', async () => {
    const store = supabasePrintStore()
    db.queue.push({ data: [] })
    await expect(store.markPage('p1', 'tok', { booking_ref: 'Qimati1' })).resolves.toBe(false)
    expect(did('slip_pages', 'eq').map(call => call.args)).toContainEqual(['claim_token', 'tok'])
    db.calls.length = 0; db.queue.push({ data: [] })
    await expect(store.settle({ id: 'p1', order_number: 1, kind: 'slip', red_kind: null, red_code: null } as never, 'tok', { state: 'dropped', reason: 'gone' })).resolves.toBe(false)
    expect(did('slip_pages', 'eq').map(call => call.args)).toContainEqual(['claim_token', 'tok'])
    db.calls.length = 0; db.queue.push({ data: [] })
    await expect(supabaseCancelDeps({}, async () => undefined).settle('c1', 'lease', { state: 'done' })).resolves.toBe(false)
    expect(did('number_cancels', 'eq').map(call => call.args)).toContainEqual(['lease_token', 'lease'])
  })
  it('a booking goes through the guarded SQL, flow_book, with the page, its claim and the travellers (review-b round 4)', async () => {
    db.queue.push({ data: { tracking: { number: 'X9000000001' } } })
    const strip = await supabasePrintStore().book({ pageId: 'p1', token: 'tok', orderId: 'gid://shopify/Order/1', orderNumber: 1, courier: 'DTDC', number: 'X9000000001', tracking: { number: 'X9000000001' }, patch: { ridesOn: null, roll: null }, riders: ['gid://shopify/Order/2'], rides: { order: 1, number: 'X9000000001', courier: 'DTDC' }, by: 'op' })
    expect(strip).toEqual({ tracking: { number: 'X9000000001' } })
    expect(did('rpc', 'flow_book').map(call => call.args[0])).toEqual([{ p_shop: 'slips-test.myshopify.com', p_page: 'p1', p_token: 'tok', p_order_id: 'gid://shopify/Order/1', p_order_number: 1, p_courier: 'DTDC', p_number: 'X9000000001',
      p_tracking: { number: 'X9000000001' }, p_patch: { ridesOn: null, roll: null }, p_riders: ['gid://shopify/Order/2'], p_rides: { order: 1, number: 'X9000000001', courier: 'DTDC' }, p_by: 'op' }])
    expect(db.calls.filter(call => call.method === 'flow_set_tracking')).toEqual([])
  })
  it('the printed list reads only batches with slips or a "from" number, so a day of red requests never hides it', async () => {
    db.queue.push({ data: [] })
    await listBatches(12)
    expect(did('slip_batches', 'or').map(call => call.args)).toEqual([['order_count.gt.0,from_number.not.is.null']])
  })
})

describe('the acknowledgement route', () => {
  const post = (origin: string, batch = BATCH) => ack(new Request(`https://ship.qimati-eng.site/api/slips/${batch}/ack`, { method: 'POST', headers: { origin } }), params(batch))
  it('acknowledges from Loupe\'s own page only, and only a batch id', async () => {
    expect((await post('https://evil.example')).status).toBe(403)
    expect((await post('https://ship.qimati-eng.site', 'not-a-batch')).status).toBe(404)
    expect(db.calls).toEqual([])
    db.queue.push({ data: [{ id: BATCH }] })
    expect((await post('https://ship.qimati-eng.site')).status).toBe(204)
    expect(did('slip_batches', 'update')[0]!.args[0]).toEqual({ acked_at: expect.any(String) }); expect(did('slip_batches', 'eq').map(call => call.args)).toContainEqual(['id', BATCH])
  })
})

describe('a batch reprinted (by hand, or by the office PC when it is not on paper)', () => {
  it('leaves out an order whose new slip waits, names it on the toolbar, and names the batch so the page acknowledges it', async () => {
    mocks.loadBatch.mockResolvedValue(batchOf(1, 2)); mocks.rowsOf.mockResolvedValue([stored(1), stored(2)])
    db.queue.push({ data: [{ order_id: gid(2) }] }) // Qimati2 has a new slip waiting
    const response = await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))
    expect(response.status).toBe(200); expect(response.headers.get('x-loupe-batch')).toBe(BATCH)
    const html = await response.text()
    expect(html).toContain('Not reprinted: Qimati2 (a new slip of it is waiting and prints instead).')
    expect(mocks.readOrders).toHaveBeenCalledWith(expect.anything(), [gid(1)])
    expect(did('slip_batches', 'update')).toEqual([])
  })
  it('the office PC\'s print of a batch never on paper marks its orders In progress; a reprint of one on paper marks nothing', async () => {
    mocks.loadBatch.mockResolvedValue(batchOf(1)); mocks.rowsOf.mockResolvedValue([stored(1)])
    db.queue.push({ data: [] })
    expect((await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))).status).toBe(200)
    expect(mocks.reportProgress).toHaveBeenCalledWith(expect.anything(), 'fo1', 'Packing slip printed from Loupe by op@example.test')
    expect(did('slip_prints', 'update').map(call => call.args[0])).toContainEqual({ progress: 'marked', progress_error: null })
    expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.reprinted', expect.objectContaining({ recovery: true, marked: ['Qimati1'], failed: [] }), 'op@example.test')
    vi.clearAllMocks(); db.calls.length = 0
    mocks.readOrders.mockImplementation(async (_client: unknown, ids: string[]) => ids.map(id => order(Number(id.split('/').pop()))))
    mocks.loadBatch.mockResolvedValue({ ...batchOf(1), acked_at: '2026-12-07T05:01:00Z' }); mocks.rowsOf.mockResolvedValue([stored(1)])
    db.queue.push({ data: [] })
    expect((await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))).status).toBe(200)
    expect(mocks.reportProgress).not.toHaveBeenCalled(); expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.reprinted', { pages: 1, left: [] }, 'op@example.test')
  })
  it('a label not given just now (D225): a batch never on paper waits whole and stays open; one on paper leaves that order out and names it', async () => {
    const down = (number: string) => { mocks.label.mockImplementation(async asked => { if (asked === number) throw new Error('DTDC did not answer in time.'); return DTDC_LABEL }) }
    mocks.loadBatch.mockResolvedValue(batchOf(1, 2)); mocks.rowsOf.mockResolvedValue([stored(1), stored(2)])
    down('X9000000002'); db.queue.push({ data: [] })
    const first = await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))
    expect([first.status, await first.text()]).toEqual([409, 'Nothing printed: the courier did not give the label of Qimati2 just now. Try again in a minute.'])
    expect(did('slip_batches', 'update')).toEqual([]); expect(mocks.record).not.toHaveBeenCalled()
    mocks.loadBatch.mockResolvedValue({ ...batchOf(1, 2), acked_at: '2026-12-07T05:01:00Z' }); db.queue.push({ data: [] })
    const html = await (await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))).text()
    expect(html).toContain('Not reprinted: Qimati2 (its courier did not give the label just now; try again in a minute).'); expect(html).toContain('<small>DST</small><b>C48</b>')
    mocks.label.mockImplementation(async () => DTDC_LABEL)
  })
  it('with nothing it may print, answers so and acknowledges the batch, so the office PC stops trying', async () => {
    mocks.loadBatch.mockResolvedValue(batchOf(2)); mocks.rowsOf.mockResolvedValue([{ ...stored(2), strip: { ...stored(2).strip, tracking: { number: '', addressKey: 'k', cancelled: ['X9000000002'] } } }])
    db.queue.push({ data: [] }, { data: [{ id: BATCH }] })
    const response = await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))
    expect(response.status).toBe(409); expect(await response.text()).toBe('Nothing reprinted: Qimati2 (it has no live tracking number now).')
    expect(did('slip_batches', 'update')[0]!.args[0]).toEqual({ acked_at: expect.any(String) }); expect(mocks.readOrders).not.toHaveBeenCalled()
  })
})

describe('the doors\' slip reads carry the stored lines (ED2): one read serves By hand and the scan', () => {
  it('the rows by order number and the rows by live number select `lines` with the row; nothing to look for reads nothing', async () => {
    db.queue.push({ data: [] }, { data: [] })
    await loadRowsByNumbers([7401]); await liveSlips('X9000000001')
    expect(did('slip_prints', 'select').map(call => call.args[0])).toEqual(Array(2).fill('id,batch_id,order_id,order_name,order_number,mark,strip,progress,progress_error,printed_at,lines'))
    db.calls.length = 0
    expect([await loadRowsByNumbers([]), await liveSlips(''), db.calls]).toEqual([[], [], []])
  })
})

describe('a print request\'s answer (points 36 and 37)', () => {
  const post = () => printRoute(new Request('https://ship.qimati-eng.site/api/slips', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'content-type': 'application/x-www-form-urlencoded' }, body: 'from=' }))
  const outcome = { printed: 0, baseline: 0, marks: {}, booked: {}, red: [], questions: [], dropped: [], failed: [], left: 0, leftOut: [], printedAt: '2026-12-07T05:00:00Z', rows: [], orders: [], batchId: null }
  it('says how many pages are left, so the page posts again, whether or not this answer printed anything', async () => {
    mocks.printSlips.mockResolvedValueOnce({ ...outcome, left: 2 })
    const none = await post()
    expect(none.status).toBe(409); expect(none.headers.get('x-loupe-left')).toBe('2'); expect(await none.text()).toBe('Nothing printed. 2 pages left for the next print.')
    mocks.printSlips.mockResolvedValueOnce({ ...outcome, printed: 1, left: 1, batchId: BATCH, rows: [{ ...stored(1), page: { kind: 'slip', detail: {}, firstPrinted: null, number: 'X9000000001' } }], orders: [order(1)] })
    const some = await post()
    expect(some.status).toBe(200); expect(some.headers.get('x-loupe-left')).toBe('1'); expect(some.headers.get('x-loupe-batch')).toBe(BATCH)
  })
})

describe('D215 review, defect 1c and d: the print queue gets the courier proof reader in every mode', () => {
  const post = () => printRoute(new Request('https://ship.qimati-eng.site/api/slips', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'content-type': 'application/x-www-form-urlencoded' }, body: 'from=' }))
  const empty = { printed: 0, baseline: 0, marks: {}, booked: {}, red: [], questions: [], dropped: [], failed: [], left: 0, leftOut: [], printedAt: '2026-12-07T05:00:00Z', rows: [], orders: [], batchId: null }
  it('on, off, shadow and unset all protect pickup', async () => {
    const { serverEnv } = await import('@/lib/env') as unknown as { serverEnv: Record<string, unknown> }
    const given: unknown[] = []
    for (const mode of ['on', 'shadow', 'off', undefined]) {
      serverEnv.autoFulfil = mode
      mocks.printSlips.mockResolvedValueOnce(empty)
      await post()
      given.push((mocks.printSlips.mock.calls.at(-1)![2] as { pickedUp?: unknown }).pickedUp)
    }
    delete serverEnv.autoFulfil
    expect(given).toEqual(Array(4).fill(expect.any(Function)))
    expect(readers.at(-1)![2]).toBeLessThanOrEqual(5_000) // re-check 3, fix 2: a short timeout on each courier call
  })
})

describe('one exact order through the HTTP route', () => {
  const post = (body: string) => printRoute(new Request('https://ship.qimati-eng.site/api/slips', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'content-type': 'application/x-www-form-urlencoded' }, body }))
  const empty = { printed: 0, baseline: 0, marks: {}, booked: {}, red: [], questions: [], dropped: [], failed: [], left: 0, leftOut: [], printedAt: '2026-12-07T05:00:00Z', rows: [], orders: [], batchId: null }
  it.each(['one=', 'one=20abc', 'one=20&one=30', 'one=20&from=10'])('rejects invalid or ambiguous input %s before any store or print call', async body => {
    expect((await post(body)).status).toBe(400)
    expect(db.calls).toEqual([]); expect(mocks.printSlips).not.toHaveBeenCalled()
  })
  it('passes one exact order and no baseline boundary for a new first slip', async () => {
    db.queue.push({ data: null }); mocks.printSlips.mockResolvedValueOnce(empty)
    expect((await post('one=Qimati20')).status).toBe(409)
    expect(mocks.printSlips).toHaveBeenCalledWith('op@example.test', null, expect.any(Object), 20)
  })
  it('retries a pending first slip through the same exact-order path', async () => {
    db.queue.push({ data: stored(20) }, { data: [{ kind: 'slip', state: 'red' }] }); mocks.printSlips.mockResolvedValueOnce(empty)
    expect((await post('one=20')).status).toBe(409)
    expect(mocks.printSlips).toHaveBeenCalledWith('op@example.test', null, expect.any(Object), 20)
  })
  it('refuses a dropped-only first slip instead of reprinting an unbooked stored row', async () => {
    db.queue.push({ data: stored(20) }, { data: [{ kind: 'slip', state: 'dropped' }] })
    const response = await post('one=20')
    expect(response.status).toBe(409); expect(await response.text()).toMatch(/no printable first slip/)
    expect(response.headers.get('location')).toBeNull(); expect(mocks.printSlips).not.toHaveBeenCalled()
  })
  it('redirects a printed target to the existing one-order reprint, never a new booking or whole-batch reprint', async () => {
    db.queue.push({ data: stored(20) }, { data: [{ kind: 'slip', state: 'printed' }] })
    const response = await post('one=20')
    expect(response.status).toBe(303); expect(response.headers.get('location')).toBe('/api/slips/order/20')
    expect(mocks.printSlips).not.toHaveBeenCalled()
    // The target's original batch contains other orders; the existing route still reads/renders this order only.
    mocks.loadBatch.mockResolvedValueOnce(batchOf(10, 20, 30))
    const row = stored(20); row.strip.tracking!.addressKey = addressKey(order(20))
    db.queue.push({ data: row }, { data: [] })
    const single = await reprintOneRoute(new Request('https://ship.qimati-eng.site/api/slips/order/20'), { params: Promise.resolve({ number: '20' }) })
    expect(single.status).toBe(200)
    const html = await single.text()
    expect(html).toContain('Qimati20'); expect(html).not.toMatch(/Qimati10|Qimati30/)
    expect(mocks.readOrders).toHaveBeenCalledWith(expect.any(Object), [gid(20)])
    expect(mocks.loadBatch).not.toHaveBeenCalled(); expect(mocks.printSlips).not.toHaveBeenCalled()
    expect(single.headers.get('x-loupe-batch')).toBeNull() // never acknowledges the target's shared old batch
  })
  it('uses only the exact-order SQL RPC and propagates a failed claim', async () => {
    const store = supabasePrintStore()
    db.queue.push({ data: [] })
    await expect(store.claimOne('token', gid(20))).resolves.toEqual([])
    expect(did('rpc', 'slip_claim_one')).toEqual([{ table: 'rpc', method: 'slip_claim_one', args: [{ p_shop: 'slips-test.myshopify.com', p_token: 'token', p_order_id: gid(20) }] }])
    expect(did('rpc', 'slip_claim_due')).toEqual([])
    db.queue.push({ error: new Error('unavailable') })
    await expect(store.claimOne('token', gid(20))).rejects.toThrow(/could not be claimed/)
  })
  it('finds historical reverse links and refuses a failed relationship read', async () => {
    const store = supabasePrintStore()
    db.queue.push({ data: [{ order_number: 10 }] }, { data: [] }, { data: [] }, { data: [] }, { data: [] })
    await expect(store.linkedOrders(20)).resolves.toEqual([10])
    expect(did('slip_prints', 'neq').map(call => call.args)).toEqual(Array.from({ length: 5 }, () => ['order_number', 20]))
    db.queue.push({ error: new Error('unavailable') }, { data: [] }, { data: [] }, { data: [] }, { data: [] })
    await expect(store.linkedOrders(20)).rejects.toThrow()
  })
})
