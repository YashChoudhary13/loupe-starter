import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrinterLine } from '@/lib/print-relay/client'
import { addressKey } from '@/lib/slips/dtdc'
import { gid, order } from './helpers/print-world'

/** D212, second review's finding 1: every read the paper watch depends on, run against a stand-in that answers like
 * PostgREST (a select returns only the columns it names, and embeds only what it names), so a read that forgets a column
 * fails here. The switch is on throughout; the relay, Shopify and the sign-in are pretended. */
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: { number_cancels: [], slip_batches: [] as Record<string, unknown>[], slip_pages: [] as Record<string, unknown>[], slip_prints: [] as Record<string, unknown>[], events: [] as Record<string, unknown>[] } as Record<string, Record<string, unknown>[]>, rpcs: [] as { fn: string; args: Record<string, unknown> }[] }))
const mocks = vi.hoisted(() => ({ relayPrinter: vi.fn(), readOrders: vi.fn(), reportProgress: vi.fn<(client: unknown, id: string, note: string) => Promise<string>>(async () => 'IN_PROGRESS') }))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop' } } }))
vi.mock('@/lib/env', () => ({ serverEnv: { paperWatch: true, printRelayUrl: 'https://print.example.test', printRelayToken: 'token', delhiveryPhones: '', delhiveryApiKey: '' } }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async () => 'raised' }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: async () => ({ email: 'op@example.test', role: 'operator' }), actorFor: (o: { email: string }) => o.email, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: () => true }))
vi.mock('@/lib/flow/custody', () => ({ custodyReader: () => async (_: string, ns: string[]) => new Map(ns.map(n => [n, { state: 'unproven' }])) }))
vi.mock('@/lib/couriers', () => ({ couriers: () => ({ DTDC: { label: async () => ({ courier: 'DTDC', org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '0.35', date: '07-12-2026' }) } }), canBook: (id: string) => id === 'DTDC' }))
vi.mock('@/lib/print-relay/client', async orig => ({ ...(await orig<typeof import('@/lib/print-relay/client')>()), relayPrinter: mocks.relayPrinter }))
vi.mock('@/lib/shopify/slip-orders', async orig => ({ ...(await orig<typeof import('@/lib/shopify/slip-orders')>()), readOrders: mocks.readOrders, reportProgress: mocks.reportProgress }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({
  // The SQL functions, as the migration writes them (slip_hand and slip_confirm are proven on Postgres itself as well).
  rpc: async (fn: string, args: Record<string, unknown>) => {
    db.rpcs.push({ fn, args })
    const batch = db.tables.slip_batches!.find(row => row.id === args.p_batch)
    if (fn === 'slip_left_out') { if (batch) batch.left_out = [...new Set([...(batch.left_out as string[]), ...(args.p_orders as string[])])].sort(); return { data: null, error: null } }
    if (fn === 'slip_confirm') {
      if (!batch || batch.acked_at) return { data: false, error: null }
      batch.acked_at = new Date().toISOString()
      for (const row of db.tables.slip_prints!) if ((args.p_orders as string[]).includes(row.order_id as string) && !['marked', 'already'].includes(row.progress as string)) Object.assign(row, { progress: 'failed', progress_error: args.p_reason })
      return { data: true, error: null }
    }
    if (fn === 'slip_hand') { // as the SQL: idempotent on the id, the moment floored at the batch, only the latest resets the word
      if (!batch || batch.acked_at) return { data: null, error: null }
      const hands = batch.hands as { id: string }[]
      if (hands.some(hand => hand.id === args.p_hand)) return { data: batch.handed_count, error: null }
      const at = new Date(Math.max(Date.parse(args.p_at as string), Date.parse(batch.printed_at as string))).toISOString()
      const latest = !batch.handed_at || Date.parse(at) >= Date.parse(batch.handed_at as string)
      const kept = Object.fromEntries(Object.entries((batch.paper ?? {}) as Row).filter(([key]) => !['state', 'note', 'job', 'pages', 'by', 'key', 'blind', 'aged'].includes(key)))
      Object.assign(batch, { hands: [...hands, { id: args.p_hand, at, office: args.p_office, blind: args.p_blind }], handed_count: (batch.handed_count as number) + 1,
        ...(latest ? { handed_at: at, paper: kept } : {}) })
      return { data: batch.handed_count, error: null }
    }
    return { data: null, error: { message: `no ${fn}` } }
  },
  from: (table: string) => {
    const q = { op: 'select', fields: '*', filters: [] as ((row: Row) => boolean)[], order: null as null | { col: string; asc: boolean }, limit: Infinity, patch: null as Row | null, after: '' }
    const parts = (fields: string) => { const out: string[] = []; let depth = 0, cur = ''; for (const ch of fields) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch } if (cur.trim()) out.push(cur.trim()); return out }
    const pick = (name: string, row: Row, fields: string): Row => Object.fromEntries(parts(fields).flatMap(field => {
      const embed = /^(?:(\w+):)?(\w+)(?:!\w+)?\((.*)\)$/.exec(field)
      if (!embed) return field in row ? [[field, structuredClone(row[field])]] : []
      const [, alias, other, inner] = embed, key = alias ?? other!
      if (name === 'slip_batches') return [[key, db.tables[other!]!.filter(child => child.batch_id === row.id).map(child => pick(other!, child, inner!))]]
      const parent = db.tables[other!]!.find(candidate => candidate.id === row.batch_id)
      return [[key, parent ? pick(other!, parent, inner!) : null]]
    }))
    const run = () => {
      let hit = db.tables[table]!.filter(row => q.filters.every(test => test(row)))
      if (q.op === 'insert') return { data: null, error: null }
      if (q.op === 'update') { for (const row of hit) Object.assign(row, q.patch); return { data: q.after ? hit.map(row => pick(table, row, q.after)) : null, error: null } }
      if (q.order) { const { col, asc } = q.order; hit = [...hit].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1)) }
      return { data: hit.slice(0, q.limit).map(row => pick(table, row, q.fields)), error: null, count: hit.length }
    }
    const b: Record<string, unknown> = {}
    b.select = (fields = '*') => { if (q.op === 'select') q.fields = fields; else q.after = fields; return b }
    b.update = (patch: Row) => { q.op = 'update'; q.patch = patch; return b }
    b.insert = (row: Row) => { q.op = 'insert'; db.tables[table]!.push(row); return b }
    b.eq = (col: string, value: unknown) => { if (col !== 'shop_domain') q.filters.push(row => row[col] === value); return b }
    b.neq = (col: string, value: unknown) => { q.filters.push(row => row[col] !== value); return b }
    b.in = (col: string, values: unknown[]) => { q.filters.push(row => values.includes(row[col])); return b }
    b.is = (col: string) => { q.filters.push(row => row[col] == null); return b }
    b.not = (col: string) => { q.filters.push(row => row[col] != null); return b }
    b.gt = (col: string, value: number) => { q.filters.push(row => (row[col] as number) > value); return b }
    b.or = () => b // the not-on-paper read's time filter: every batch here is old enough
    b.order = (col: string, options?: { ascending?: boolean }) => { q.order = { col, asc: options?.ascending !== false }; return b }
    b.limit = (n: number) => { q.limit = n; return b }
    b.maybeSingle = async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null } }
    b.single = b.maybeSingle
    b.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject)
    return b
  },
}) }))
import { POST as ack } from '@/app/api/slips/[batch]/ack/route'
import { GET as paperRoute, POST as paperByHand } from '@/app/api/slips/[batch]/paper/route'
import { GET as reprint } from '@/app/api/slips/[batch]/route'
import { GET as reprintOne } from '@/app/api/slips/order/[number]/route'
import { jobName, livePaperDeps, reconcilePaper } from '@/lib/slips/paper-watch'
import { PENDING_MARK, supabasePrintStore } from '@/lib/slips/store'

const B = '7bd652e5-ca86-42ea-85c1-24017d50dde4', MADE = '2026-12-14T05:00:00Z'
const params = (batch: string) => ({ params: Promise.resolve({ batch }) })
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
const tracking = (n: number) => ({ number: `X900000000${n}`, addressKey: addressKey(order(n)), courier: 'DTDC' })
const strip = (n: number) => ({ detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: tracking(n) })
/** A batch of orders 1 and 2, handed by the office PC's page `handed` seconds ago, as the database holds it. */
function seed(batch: Row = {}, handed = 60) {
  db.tables.slip_batches!.push({ id: B, shop_domain: 'shop', printed_by: 'office@example.test', printed_at: MADE, order_count: 2, from_number: null, acked_at: null, finished_at: MADE,
    handed_at: ago(handed), handed_count: 1, hands: [{ id: 'hand-0001', at: ago(handed), office: true, blind: false }], paper: { state: 'waiting', note: '' }, left_out: [], ...batch })
  for (const n of [1, 2]) {
    db.tables.slip_prints!.push({ id: `row${n}`, shop_domain: 'shop', batch_id: B, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: strip(n), progress: 'not_needed', progress_error: null, printed_at: MADE, held_at: null, lines: null })
    db.tables.slip_pages!.push({ id: `page${n}`, shop_domain: 'shop', batch_id: B, order_id: gid(n), order_number: n, kind: 'slip', detail: {}, booked_number: `X900000000${n}`, state: 'printed', printed_at: MADE, printed_mark: 'PACK' })
  }
}
const line = (outcome: string, changes: Partial<PrinterLine> = {}): PrinterLine => ({ key: 'q#31', job: 31, document: jobName(B), pages: 2, printed: outcome === 'printed' ? 2 : 0, statuses: [], last: [], outcome, by: 'queue', seconds: 1, at: '', seen: Date.now() / 1000 - 5, ...changes })
const watching = (...jobs: PrinterLine[]) => mocks.relayPrinter.mockResolvedValue({ watch_seen: Date.now() / 1000 - 2, jobs })
const batchRow = () => db.tables.slip_batches!.find(row => row.id === B)!
beforeEach(() => {
  for (const rows of Object.values(db.tables)) rows.length = 0
  db.rpcs.length = 0; vi.clearAllMocks()
  mocks.readOrders.mockImplementation(async (_client: unknown, ids: string[]) => ids.map(id => order(Number(id.split('/').pop()))))
  watching()
})

describe('the reprint guard reads the batch\'s paper columns (second review, finding 1)', () => {
  const get = (auto: boolean) => reprint(new Request('https://ship.qimati-eng.site/api/slips/x', { headers: auto ? { 'x-loupe-auto': '1' } : {} }), params(B))
  it('the office PC\'s own reprint is refused while its job is printing', async () => {
    seed(); watching(line('printing'))
    const answer = await get(true)
    expect(answer.status).toBe(409); expect(await answer.text()).toBe('Not printed again: 2 slips at the printer.')
  })
  it('a person\'s reprint is refused while a job may be on its way (stuck, or waiting inside the window)', async () => {
    seed(); watching(line('stuck', { last: ['paper out'] }))
    expect(await (await get(false)).text()).toBe('Not printed again: Printer needs attention: paper out. 2 slips wait in its queue and print once it is fixed.')
    for (const rows of Object.values(db.tables)) rows.length = 0
    seed({}, 10); watching()
    expect(await (await get(false)).text()).toBe('Not printed again: 2 slips sent to the printer; Loupe waits for the printer before it prints anything else.')
  })
  it('a batch that never reached the printer prints again for the office PC; its own word read back says missing', async () => {
    seed({}, 400); watching()
    const answer = await get(true)
    expect(answer.status).toBe(200); expect(answer.headers.get('x-loupe-batch')).toBe(B)
    expect(batchRow().paper).toMatchObject({ state: 'missing' })
  })
})

describe('the confirmation, the closed answer and the settle list read their columns', () => {
  it('"Paper came out" never marks an order a reprint document left out (left_out read through loadBatch)', async () => {
    seed({ left_out: [gid(2)] })
    const answer = await paperByHand(new Request('https://x/', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site' } }), params(B))
    expect(answer.status).toBe(200)
    expect(mocks.reportProgress.mock.calls.map(call => call[1])).toEqual(['fo1'])
    expect(db.rpcs.find(call => call.fn === 'slip_confirm')?.args).toMatchObject({ p_orders: [gid(1)], p_reason: PENDING_MARK })
    expect(db.tables.slip_prints!.map(row => [row.order_id, row.progress])).toEqual([[gid(1), 'marked'], [gid(2), 'not_needed']])
  })
  it('a page that printed HOLD never marks, read through loadBatch (printed_mark in its select), whatever the row says now', async () => {
    seed()
    db.tables.slip_pages!.find(page => page.order_id === gid(2))!.printed_mark = 'HOLD' // its slip printed HOLD; the row now says PACK
    const answer = await paperByHand(new Request('https://x/', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site' } }), params(B))
    expect(answer.status).toBe(200)
    expect(mocks.reportProgress.mock.calls.map(call => call[1])).toEqual(['fo1'])
  })
  it('a closed batch answers closed to a waiting page, never "on paper"', async () => {
    seed({ acked_at: ago(5), paper: { state: 'closed', note: 'Closed with no paper.' } })
    expect(await (await paperRoute(new Request('https://x/'), params(B))).json()).toEqual({ state: 'closed', note: 'Closed with no paper.' })
  })
  it('the settle list carries the hand-offs, the word and the left-out orders, so a batch is decided from them', async () => {
    seed({ hands: [{ id: 'hand-0001', at: ago(400), office: false, blind: false }], handed_at: ago(400) }, 400)
    const { papers } = await reconcilePaper(livePaperDeps())
    expect(papers.get(B)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('Sent from a computer other than the office PC') }) // `office` read from hands
    expect(batchRow().paper).toMatchObject({ state: 'unchecked' })
  })
})

describe('onPaper and the one-order reprint read the carrying batch (rulings 5, 10)', () => {
  const one = (n: number) => reprintOne(new Request(`https://x/api/slips/order/${n}`), { params: Promise.resolve({ number: String(n) }) })
  it('onPaper reads the latest printed page\'s batch: acknowledged and not closed', async () => {
    seed()
    const store = supabasePrintStore()
    expect(await store.onPaper(gid(1))).toBe(false)
    batchRow().acked_at = ago(5)
    expect(await store.onPaper(gid(1))).toBe(true)
    batchRow().paper = { state: 'closed', note: '' }
    expect(await store.onPaper(gid(1))).toBe(false)
    expect(await store.onPaper(gid(9))).toBe(true) // no page in a batch: printed before D192, or quietly
  })
  it('review 3: the order\'s own slip decides, never an add-on page; a closed batch says so', async () => {
    seed({ acked_at: ago(5) })
    db.tables.slip_batches!.push({ id: 'b-later', shop_domain: 'shop', printed_by: 'office', printed_at: ago(30), order_count: 1, acked_at: null, hands: [], paper: null, left_out: [] })
    db.tables.slip_pages!.push({ id: 'box1', shop_domain: 'shop', batch_id: 'b-later', order_id: gid(1), order_number: 1, kind: 'box', detail: {}, booked_number: 'X9000000009', state: 'printed', printed_at: ago(30), printed_mark: 'PACK' })
    expect((await one(1)).status).toBe(200) // its first slip is on paper; a second box's page waiting for the printer does not stop it
    for (const rows of Object.values(db.tables)) rows.length = 0
    seed({ acked_at: ago(5), paper: { state: 'closed', note: '' } })
    const closed = await one(1)
    expect(closed.status).toBe(409); expect(await closed.text()).toBe('Qimati1 is not reprinted: its slip\'s batch was closed with no paper, so its newer slip prints instead. Print it from Not printed yet or Waiting.')
  })
  it('a one-order reprint of a slip not confirmed on paper is refused and points to its batch; on paper it prints', async () => {
    seed()
    const refused = await one(1)
    expect(refused.status).toBe(409); expect(await refused.text()).toBe('Qimati1 is not reprinted: its slip is not confirmed on paper yet. Under Not on paper, press "Paper came out" once you hold it, or Print now to print its batch again.')
    batchRow().acked_at = ago(5)
    expect((await one(1)).status).toBe(200)
  })
})

describe('a hand-off is one thing however often its acknowledgement lands (ruling 2)', () => {
  const post = (hand: string, age: number) => ack(new Request(`https://x/api/slips/${B}/ack`, { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'x-loupe-named': '1', 'x-loupe-office': '1', 'x-loupe-hand': hand, 'x-loupe-hand-age': String(age) } }), params(B))
  it('an older hand-off landing late counts, but keeps the latest moment and its word; a moment before the batch is floored at it', async () => {
    seed({ handed_at: null, handed_count: 0, hands: [], paper: null, printed_at: ago(600) })
    await post('hand-latest-0001', 10_000)
    batchRow().paper = { state: 'printing', note: 'at the printer', key: 'q#31', first: { 'q#31': 1 } }
    const latest = batchRow().handed_at
    await post('hand-older-00002', 60_000) // an earlier hand-off whose acknowledgement only now got through
    expect([batchRow().handed_count, batchRow().handed_at, (batchRow().paper as Row).state]).toEqual([2, latest, 'printing'])
    await post('hand-ancient-003', 3_600_000) // an hour ago, before the batch was made ten minutes ago
    expect(Date.parse(((batchRow().hands as Row[]).at(-1)!.at) as string)).toBeGreaterThanOrEqual(Date.parse(batchRow().printed_at as string))
  })
  it('review 3, finding 3: the hand-off\'s moment is taken when the acknowledgement arrives, before the relay read', async () => {
    seed({ handed_at: null, handed_count: 0, hands: [], paper: null })
    mocks.relayPrinter.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ watch_seen: Date.now() / 1000, jobs: [] }), 400)))
    const sent = Date.now()
    await post('hand-slow-000001', 1_000)
    const at = Date.parse(db.rpcs.find(call => call.fn === 'slip_hand')!.args.p_at as string)
    expect(at - (sent - 1_000)).toBeLessThan(200) // not the 400 ms of the relay read later
  })
  it('the acknowledgement sends the page\'s id and age; slip_hand gets them with the hand-off\'s own moment', async () => {
    seed({ handed_at: null, handed_count: 0, hands: [], paper: null })
    const post = (age: number) => ack(new Request(`https://x/api/slips/${B}/ack`, { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'x-loupe-named': '1', 'x-loupe-office': '1', 'x-loupe-hand': 'hand-0001-abcd', 'x-loupe-hand-age': String(age) } }), params(B))
    const sent = Date.now()
    expect([(await post(30_000)).status, (await post(47_000)).status]).toEqual([202, 202])
    const calls = db.rpcs.filter(call => call.fn === 'slip_hand').map(call => call.args)
    expect(calls.map(call => call.p_hand)).toEqual(['hand-0001-abcd', 'hand-0001-abcd']) // the same id each landing: counted once
    expect(Date.parse(calls[0]!.p_at as string)).toBeGreaterThanOrEqual(sent - 30_000 - 5); expect(Date.parse(calls[0]!.p_at as string)).toBeLessThanOrEqual(Date.now() - 30_000) // its own moment, not the landing
    expect([batchRow().handed_count, (batchRow().hands as unknown[]).length]).toEqual([1, 1])
  })
})

describe('D215: the slip rows read each page\'s detail', () => {
  it('a released page that printed without items (`detail.bare`) is not the slip a later page names, switch or no switch; the club rules\' date keeps it', async () => {
    db.tables.slip_prints!.push({ id: 'row1', shop_domain: 'shop', batch_id: B, order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', strip: strip(1), progress: 'marked', progress_error: null, printed_at: MADE, held_at: null, lines: null })
    const page = (id: string, kind: string, mark: string, at: string, detail = {}) => ({ id, shop_domain: 'shop', batch_id: B, order_id: gid(1), order_number: 1, kind, detail, booked_number: null, state: 'printed', printed_at: at, printed_mark: mark })
    db.tables.slip_pages!.push(page('p1', 'slip', 'HOLD', MADE), page('p2', 'released', 'PACK', '2026-12-14T07:00:00Z', { bare: true }))
    const [row] = await supabasePrintStore().rows([gid(1)]) // RELEASE_STRIP unset now
    expect([row!.firstPrinted, row!.firstPaper]).toEqual(['2026-12-14T07:00:00Z', null])
  })
})
