import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrinterLine } from '@/lib/print-relay/client'
import type { AlertInput } from '@/lib/flow/types'
import type { StoredRow } from '@/lib/slips/print'
import type { PaperBatch } from '@/lib/slips/store'
import type { Hand, Paper, SlipBatchRow } from '@/lib/slips/types'
import { gid, held, order, printWorld } from './helpers/print-world'

/** D212, the paper watch: "printed" and In progress once the printer confirmed the job. The settle runs with a pretend relay
 * and store; the routes with the sign-in, Shopify and a pretend database, the switch flipped per test. */
const db = vi.hoisted(() => ({ queue: [] as { data?: unknown; error?: unknown; count?: number }[], calls: [] as { table: string; method: string; args: unknown[] }[] }))
const env = vi.hoisted(() => ({ delhiveryPhones: '', delhiveryApiKey: '', paperWatch: false, printRelayUrl: '', printRelayToken: '' }))
const mocks = vi.hoisted(() => ({ loadBatch: vi.fn(), rowsOf: vi.fn(), record: vi.fn(async () => undefined), readOrders: vi.fn(), printSlips: vi.fn(), reportProgress: vi.fn(async () => 'IN_PROGRESS'), raiseAlert: vi.fn(async () => 'raised'), relayPrinter: vi.fn() }))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'slips-test.myshopify.com' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ rpc: (fn: string, args: unknown) => { db.calls.push({ table: 'rpc', method: fn, args: [args] }); return Promise.resolve(db.queue.shift() ?? { data: null, error: null }) }, from: (table: string) => {
  const next = () => Promise.resolve(db.queue.shift() ?? { data: null, error: null })
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is', 'not', 'or', 'gt', 'gte', 'lt', 'lte', 'order', 'limit', 'contains']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = next; builder.single = next
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
  return builder
} }) }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: async () => ({ email: 'op@example.test', role: 'operator' }), actorFor: (operator: { email: string }) => operator.email, NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: (origin: string | null) => origin === 'https://ship.qimati-eng.site' }))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
vi.mock('@/lib/flow/custody', () => ({ custodyReader: () => async (_: string, ns: string[]) => new Map(ns.map(n => [n, { state: 'unproven' }])) }))
vi.mock('@/lib/couriers', () => ({ couriers: () => ({ DTDC: { label: async () => ({ courier: 'DTDC', org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '0.35', date: '07-12-2026' }) } }), canBook: (id: string) => id === 'DTDC' }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: mocks.raiseAlert }))
vi.mock('@/lib/print-relay/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/print-relay/client')>()), relayPrinter: mocks.relayPrinter }))
vi.mock('@/lib/shopify/slip-orders', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/shopify/slip-orders')>()), readOrders: mocks.readOrders, reportProgress: mocks.reportProgress }))
vi.mock('@/lib/slips/print', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/print')>()), printSlips: mocks.printSlips }))
vi.mock('@/lib/slips/store', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/store')>()), loadBatch: mocks.loadBatch, rowsOf: mocks.rowsOf, record: mocks.record }))
import { POST as ack } from '@/app/api/slips/[batch]/ack/route'
import { GET as paperRoute, POST as paperByHand } from '@/app/api/slips/[batch]/paper/route'
import { GET as reprint } from '@/app/api/slips/[batch]/route'
import { POST as printRoute } from '@/app/api/slips/route'
import { AUTO_TRIES, CLOCK_MARGIN_S, confirmPaper, HAND_SLACK_S, PAGE_TITLE, decide, jobName, mayReprint, MISSING_BASE_S, MISSING_PER_SLIP_S, missingAfter, NOT_ON_PAPER_ALERT_S, paperAnswer, reconcilePaper, WATCH_ALIVE_S, WINDOW_S, type ConfirmDeps, type PaperDeps, type WatchRead } from '@/lib/slips/paper-watch'
import { closeUnprintable, handBatch, listBatches, paperBatches, PENDING_MARK, recordLeftOut, savePaper, supabasePrintStore, unackedBatches } from '@/lib/slips/store'
const realPrintSlips: typeof import('@/lib/slips/print').printSlips = (...args) => vi.importActual<typeof import('@/lib/slips/print')>('@/lib/slips/print').then(actual => actual.printSlips(...args))

const BATCH = '7bd652e5-ca86-42ea-85c1-24017d50dde4', OTHER = '11111111-2222-4333-8444-555555555555'
const MADE = '2026-12-14T11:00:00Z', HANDED = '2026-12-14T11:01:00Z', NOW = '2026-12-14T11:04:20Z'
const at = (iso: string, seconds = 0) => Date.parse(iso) / 1000 + seconds
/** The watcher's last post past the missing window of a 16-slip batch (90 s + 4 s a slip = 154 s, plus the 30 s clock
 * margin), NOW 10 s later. */
const PAST = 190
const did = (table: string, method: string) => db.calls.filter(call => call.table === table && call.method === method)
const params = (batch: string) => ({ params: Promise.resolve({ batch }) })
const on = () => { Object.assign(env, { paperWatch: true, printRelayUrl: 'https://print.example.test', printRelayToken: 'token' }) }
const line = (outcome: string, changes: Partial<PrinterLine> = {}): PrinterLine => ({ key: '2026-12-14 11:01:01.111000+00:00#31', job: 31, document: jobName(BATCH), pages: 16, printed: outcome === 'printed' ? 16 : 0, statuses: [], last: [], outcome, by: 'windows log', seconds: 41.5, at: '2026-12-14T16:31:41+0530', seen: at(HANDED, 5), ...changes })
/** One hand-off as `slip_hand` stores it: the office PC's own page, the watcher alive, at HANDED. */
const hand = (changes: Partial<Hand> = {}): Hand => ({ id: 'hand-0001', at: HANDED, office: true, blind: false, ...changes })
const batch = (changes: Partial<PaperBatch> = {}): PaperBatch => ({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 16, handed_at: HANDED, handed_count: 1, hands: [hand()], paper: { state: 'waiting', note: '' }, pages: [{ order_number: 6201 }], ...changes })
/** What `slip_hand` does with one more hand-off at `at`: a new word, `first` and the three-tries mark kept. */
const handAgain = (b: PaperBatch, at: string, changes: Partial<Hand> = {}) => {
  const { first, alerted } = b.paper ?? {}
  Object.assign(b, { handed_count: b.handed_count + 1, handed_at: at, hands: [...b.hands, hand({ id: `hand-000${b.handed_count + 1}`, at, ...changes })], paper: { ...(first ? { first } : {}), ...(alerted ? { alerted } : {}) } })
}
/** A pretend relay and store: `pending` drops a batch once confirmed, as `acked_at` does. */
function world(options: { batches?: PaperBatch[]; read?: WatchRead | 'down'; now?: string } = {}) {
  const batches = options.batches ?? [batch()], saved: Paper[] = [], confirmed: { id: string; by: string; event: string; detail: Record<string, unknown> }[] = [], alerts: AlertInput[] = []
  let read = options.read ?? { watch_seen: at(HANDED, PAST), jobs: [] }, clock = options.now ?? NOW
  const deps: PaperDeps = {
    pending: async id => batches.filter(b => !confirmed.some(c => c.id === b.id) && (!id || b.id === id)).map(b => structuredClone(b)),
    read: async () => { if (read === 'down') throw new Error('The office print relay did not answer.'); return structuredClone(read) },
    save: async (b, paper) => { saved.push(paper); const stored = batches.find(x => x.id === b.id && x.handed_count === b.handed_count); if (stored) stored.paper = structuredClone(paper); return !!stored },
    confirm: async (id, by, event, detail) => { if (confirmed.some(c => c.id === id)) return false; confirmed.push({ id, by, event, detail }); return true },
    alert: async input => { alerts.push(input) },
    now: () => new Date(clock),
  }
  return { deps, batches, saved, confirmed, alerts, setRead: (next: WatchRead | 'down') => { read = next }, setNow: (iso: string) => { clock = iso } }
}
const settle = (w: ReturnType<typeof world>, id?: string) => reconcilePaper(w.deps, id)
beforeEach(() => {
  db.queue.length = 0; db.calls.length = 0; vi.clearAllMocks()
  Object.assign(env, { paperWatch: false, printRelayUrl: '', printRelayToken: '' })
  mocks.readOrders.mockImplementation(async (_client: unknown, ids: string[]) => ids.map(id => order(Number(id.split('/').pop()))))
})

describe('the printer\'s word settles each batch handed and not on paper', () => {
  it('printed: acknowledged and its orders marked through the confirmation, with the job, pages and source', async () => {
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printing'), line('printed', { seen: at(HANDED, 46) })] } })
    const { papers } = await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'printed', job: 31, pages: 16, by: 'windows log', note: '16 slips came out of the printer.' })
    expect(w.confirmed).toEqual([{ id: BATCH, by: 'paper-watch', event: 'slips.paper', detail: { job: 31, pages: 16, by: 'windows log' } }])
    await settle(w) // idempotent: on paper now, nothing to settle
    expect(w.confirmed).toHaveLength(1); expect(w.saved).toHaveLength(1)
  })
  it('in the queue: printing, or stuck with the printer\'s trouble; never confirmed, never printed again by itself', async () => {
    const printing = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printing')] } })
    expect((await settle(printing)).papers.get(BATCH)).toMatchObject({ state: 'printing', note: '16 slips at the printer.' })
    const stuck = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('stuck', { last: ['paper out'] })] } })
    const { papers, alive } = await settle(stuck)
    expect(papers.get(BATCH)).toMatchObject({ state: 'stuck', note: 'Printer needs attention: paper out. 16 slips wait in its queue and print once it is fixed.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    expect([...printing.confirmed, ...stuck.confirmed]).toEqual([])
  })
  it('an older job of the batch still in the queue stops a reprint even after a new hand-off', async () => {
    const earlier = new Date(at(HANDED, -300) * 1000).toISOString()
    const w = world({ batches: [batch({ handed_count: 2, hands: [hand({ id: 'hand-0000', at: earlier }), hand()], paper: { state: 'waiting', note: '', first: { [line('printing').key]: at(HANDED, -200) } } })], read: { watch_seen: at(HANDED, PAST), jobs: [line('printing')] } })
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('printing')
  })
  it('failed or cancelled: kept, and the office PC may print it again while the watcher is alive', async () => {
    for (const outcome of ['failed', 'cancelled'] as const) {
      const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line(outcome)] } })
      const { papers, alive } = await settle(w)
      expect(papers.get(BATCH)).toMatchObject({ state: outcome, note: expect.stringContaining('Prints again by itself.') })
      expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(true); expect(w.confirmed).toEqual([])
    }
  })
  it('unknown (left the queue, Windows said nothing): not checked, a person decides, never printed again by itself', async () => {
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('unknown')] } })
    const { papers, alive } = await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: 'Windows did not say whether the 16 slips printed: press "Paper came out" once you hold the slips, or Print now.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false); expect(w.alerts).toEqual([])
  })
  it('no job: waiting inside 90 s plus 4 s a slip from the last hand-off, never reached the printer once the watcher spoke past it', async () => {
    expect([MISSING_BASE_S, MISSING_PER_SLIP_S, missingAfter(16), missingAfter(1), CLOCK_MARGIN_S]).toEqual([90, 4, 154, 94, 30])
    const MISSING_S = missingAfter(16) + CLOCK_MARGIN_S // the batch has 16 slips; the relay's and the database's clocks may differ
    const early = world({ read: { watch_seen: at(HANDED, MISSING_S - 1), jobs: [] }, now: new Date((at(HANDED) + MISSING_S + 30) * 1000).toISOString() })
    expect((await settle(early)).papers.get(BATCH)).toMatchObject({ state: 'waiting', note: '16 slips sent to the printer; Loupe waits for the printer before it prints anything else.' })
    const late = world({ read: { watch_seen: at(HANDED, MISSING_S), jobs: [] }, now: new Date((at(HANDED) + MISSING_S + 30) * 1000).toISOString() })
    const { papers, alive } = await settle(late)
    expect(papers.get(BATCH)).toMatchObject({ state: 'missing', note: '16 slips never reached the printer. Prints again by itself.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(true)
  })
  it('only a line naming this batch is its paper, whenever the relay stamped it (finding 11: no clock filter; the id is unique)', async () => {
    const other = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printed', { document: jobName(OTHER) })] } })
    expect((await settle(other)).papers.get(BATCH)?.state).toBe('missing'); expect(other.confirmed).toEqual([])
    // the relay's clock 61 s behind the database's: its own printed job, stamped "before" the batch was made, still counts
    const skewed = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printed', { seen: at(MADE, -1) })] } })
    expect((await settle(skewed)).papers.get(BATCH)?.state).toBe('printed'); expect(skewed.confirmed).toHaveLength(1)
  })
  it('the watcher off, or the relay down: not checked, never printed again by itself, and one alert however many reads', async () => {
    const off = world({ read: { watch_seen: at(NOW, -WATCH_ALIVE_S - 1), jobs: [] } })
    const first = await settle(off)
    expect(first.alive).toBe(false); expect(first.papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: 'Printer watch is off: press "Paper came out" once you hold the slips, or Print now.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: { state: 'missing', note: '' } }, first.alive)).toBe(false)
    for (let read = 0; read < 3; read++) await settle(off)
    expect(off.alerts).toEqual([expect.objectContaining({ kind: 'not_on_paper', key: `watch:w${Math.floor(at(NOW, -WATCH_ALIVE_S - 1))}:2026-12-14`, headline: 'The printer watch is off with 16 slips not confirmed on paper.' })])
    expect(off.saved).toHaveLength(1)
    const down = world({ read: 'down' })
    expect((await settle(down)).papers.get(BATCH)?.state).toBe('unchecked')
    expect(down.alerts).toEqual([expect.objectContaining({ key: 'watch:relay:2026-12-14T16', lines: expect.arrayContaining(['The office print relay could not be read.']) })]) // at most once an hour (review 3)
    // a named job that failed with no page out settles it even with the watcher off now, but nothing prints by itself meanwhile
    const failedThenOff = world({ read: { watch_seen: at(NOW, -WATCH_ALIVE_S - 1), jobs: [line('failed')] } })
    const failed = await settle(failedThenOff)
    expect(failed.papers.get(BATCH)?.state).toBe('failed'); expect(mayReprint({ handed_count: 1, hands: [hand()], paper: failed.papers.get(BATCH)! }, failed.alive)).toBe(false)
  })
  it('running it twice changes nothing the second time', async () => {
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] } })
    await settle(w)
    const stored = structuredClone(w.batches[0]!.paper)
    // jsonb keeps its own key order, at every depth
    w.batches[0]!.paper = JSON.parse(JSON.stringify(stored, (_key, value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value)))
    await settle(w)
    expect(w.saved).toHaveLength(1); expect(w.batches[0]!.paper).toEqual(stored)
  })
  it('a new hand-off never reads an earlier hand-off\'s failure as its own; its own job decides', async () => {
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] } })
    await settle(w)
    expect(w.batches[0]!.paper?.first).toEqual({ [line('failed').key]: at(NOW) }) // when Loupe first saw it
    const within = structuredClone(w.batches[0]!)
    handAgain(w.batches[0]!, new Date(at(NOW, 60) * 1000).toISOString()) // the office PC prints it again a minute later
    w.setNow(new Date(at(NOW, 70) * 1000).toISOString())
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('waiting')
    w.setRead({ watch_seen: at(NOW, 80), jobs: [line('failed'), line('printing', { key: 'new#32', job: 32, seen: at(NOW, 75) })] })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'printing', job: 32 })
    // a new hand-off within the 20 s slack of the old job's first sighting claims that job: its own earlier hand-off is left
    // with none, so the failure is a person's to judge, never a reprint by itself (the safe side of the slack)
    handAgain(within, new Date(at(NOW, 10) * 1000).toISOString())
    const near = world({ batches: [within], read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] }, now: new Date(at(NOW, 20) * 1000).toISOString() })
    expect((await settle(near)).papers.get(BATCH)?.state).toBe('unchecked')
  })
  it('three automatic tries, then a person: the note says so, the owner hears once, the office PC stops', async () => {
    const tried = batch({ handed_count: 1 + AUTO_TRIES })
    const w = world({ batches: [tried], read: { watch_seen: at(HANDED, PAST), jobs: [] } })
    const { papers, alive } = await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'missing', alerted: true, note: '16 slips never reached the printer. Sent to the printer 4 times, so Loupe stops: press Print now once the printer is ready, or "Paper came out" once you hold the slips.' })
    expect(mayReprint({ handed_count: AUTO_TRIES, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(true)
    expect(mayReprint({ handed_count: AUTO_TRIES + 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    await settle(w)
    expect(w.alerts).toEqual([expect.objectContaining({ kind: 'not_on_paper', key: `tries:${BATCH}`, orders: [6201] })])
  })
  describe('hard rule 5: still not on paper 15 minutes after its last hand-off, one alert for that hand-off', () => {
    const after = (seconds: number) => new Date((at(HANDED) + seconds) * 1000).toISOString()
    /** The watcher alive at `now`, the job (if any) seen just before. */
    const alive = (now: string, jobs: PrinterLine[] = []): WatchRead => ({ watch_seen: Date.parse(now) / 1000 - 5, jobs })
    const aged = (w: ReturnType<typeof world>) => w.alerts.filter(alert => alert.key.startsWith('age:'))
    it('raised once at 15 minutes, not before, not again on the next reads; the page\'s voice, its note and its orders', async () => {
      expect(NOT_ON_PAPER_ALERT_S).toBe(900)
      const w = world({ read: alive(after(NOT_ON_PAPER_ALERT_S - 1)), now: after(NOT_ON_PAPER_ALERT_S - 1) })
      await settle(w)
      expect(w.batches[0]!.paper?.state).toBe('missing'); expect(aged(w)).toEqual([])
      w.setNow(after(NOT_ON_PAPER_ALERT_S)); w.setRead(alive(after(NOT_ON_PAPER_ALERT_S)))
      await settle(w)
      expect(aged(w)).toEqual([{ kind: 'not_on_paper', key: `age:${BATCH}:1`, headline: '16 slips sent to the printer 15 minutes ago are still not on paper.', lines: ['16 slips never reached the printer. Prints again by itself.', 'Print slips shows them under Not on paper.'], orders: [6201] }])
      expect(w.batches[0]!.paper?.aged).toBe(true)
      for (const minutes of [16, 20, 40]) { w.setNow(after(minutes * 60)); w.setRead(alive(after(minutes * 60))); await settle(w) }
      expect(aged(w)).toHaveLength(1)
    })
    it('a new hand-off starts a new 15 minutes, with its own alert', async () => {
      const w = world({ read: alive(after(NOT_ON_PAPER_ALERT_S)), now: after(NOT_ON_PAPER_ALERT_S) })
      await settle(w)
      handAgain(w.batches[0]!, after(16 * 60)) // one more hand-off 16 minutes after the first; the paper starts again
      w.setNow(after(16 * 60 + NOT_ON_PAPER_ALERT_S - 1)); w.setRead(alive(after(16 * 60 + NOT_ON_PAPER_ALERT_S - 1))); await settle(w)
      expect(aged(w).map(alert => alert.key)).toEqual([`age:${BATCH}:1`])
      w.setNow(after(16 * 60 + NOT_ON_PAPER_ALERT_S)); w.setRead(alive(after(16 * 60 + NOT_ON_PAPER_ALERT_S))); await settle(w)
      expect(aged(w).map(alert => alert.key)).toEqual([`age:${BATCH}:1`, `age:${BATCH}:2`])
    })
    it('whatever the printer said: printing, stuck, failed, cancelled, not checked or missing', async () => {
      const now = after(NOT_ON_PAPER_ALERT_S)
      for (const [jobs, state] of [[[line('printing', { seen: at(now, -10) })], 'printing'], [[line('stuck', { last: ['paper out'], seen: at(now, -10) })], 'stuck'], [[line('failed')], 'failed'], [[line('cancelled')], 'cancelled'], [[line('unknown')], 'unchecked'], [[], 'missing']] as const) {
        const w = world({ read: alive(now, [...jobs]), now })
        expect((await settle(w)).papers.get(BATCH)?.state).toBe(state)
        expect(aged(w)).toEqual([expect.objectContaining({ key: `age:${BATCH}:1`, lines: [w.batches[0]!.paper!.note, 'Print slips shows them under Not on paper.'] })])
      }
    })
    it('none for a batch on paper, nor while the three-tries or the watcher-off alert covers it; then once it no longer is', async () => {
      const now = after(NOT_ON_PAPER_ALERT_S)
      const printed = world({ read: alive(now, [line('printed')]), now })
      await settle(printed)
      expect(printed.alerts).toEqual([])
      const tried = world({ batches: [batch({ handed_count: 1 + AUTO_TRIES })], read: alive(now), now })
      await settle(tried)
      expect(tried.alerts.map(alert => alert.key)).toEqual([`tries:${BATCH}`])
      const off = world({ read: { watch_seen: at(now, -WATCH_ALIVE_S - 1), jobs: [] }, now })
      await settle(off)
      expect(off.alerts.map(alert => alert.key)).toEqual([`watch:w${Math.floor(at(now, -WATCH_ALIVE_S - 1))}:2026-12-14`])
      off.setNow(after(20 * 60)); off.setRead(alive(after(20 * 60))); await settle(off) // the watcher back, the batch still missing
      expect(aged(off).map(alert => alert.headline)).toEqual(['16 slips sent to the printer 20 minutes ago are still not on paper.'])
    })
  })
  it('a word given for this hand-off stands while the hand-off is inside the window, even when a read lacks its line', async () => {
    const kept = batch({ paper: { state: 'printing', note: '16 slips at the printer.', key: 'k#31', job: 31, first: { 'k#31': at(HANDED, 10) } } })
    const w = world({ batches: [kept], read: { watch_seen: at(HANDED, PAST), jobs: [] } })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'printing', key: 'k#31' })
  })
  it('finding 8: too old to check comes first: "printing" whose line left the window is lost sight of, and the owner hears (R3)', async () => {
    const kept = batch({ paper: { state: 'printing', note: '16 slips at the printer.', key: 'k#31', job: 31, first: { 'k#31': at(HANDED, 10) } } })
    const sixHours = new Date((at(HANDED) + 6 * 3600 + 5) * 1000).toISOString()
    const w = world({ batches: [kept], read: { watch_seen: at(HANDED, 6 * 3600), jobs: [] }, now: sixHours })
    const { papers, alive } = await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'unchecked', key: 'k#31', note: 'Loupe lost sight of this print job (no word from the printer for 30 minutes): press "Paper came out" once you hold the slips, or Print now.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    expect(w.alerts).toEqual([expect.objectContaining({ key: `age:${BATCH}:1`, headline: '16 slips sent to the printer 360 minutes ago are still not on paper.' })])
    const old = world({ batches: [batch()], read: { watch_seen: at(HANDED, WINDOW_S + 60), jobs: [] }, now: new Date((at(HANDED) + WINDOW_S + 60) * 1000).toISOString() })
    expect((await settle(old)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('too long ago') })
  })
  it('a batch never handed may print by itself, as before D212', () => {
    expect(mayReprint({ handed_count: 0, paper: null }, false)).toBe(true)
  })
  it('the page\'s question: settled now, on paper already, never handed, or no such batch', async () => {
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printing')] } })
    expect(await paperAnswer(BATCH, w.deps, async () => null)).toEqual({ state: 'printing', note: '16 slips at the printer.' })
    const none = world({ batches: [] })
    const stored = { id: BATCH, printed_by: 'x', printed_at: MADE, order_count: 2, from_number: null, rows: [] } as SlipBatchRow
    expect(await paperAnswer(BATCH, none.deps, async () => ({ ...stored, acked_at: HANDED }))).toEqual({ state: 'printed', note: '2 slips on paper.' })
    expect(await paperAnswer(BATCH, none.deps, async () => ({ ...stored, acked_at: null }))).toEqual({ state: 'waiting', note: 'Not handed to the printer yet.' })
    expect(await paperAnswer(BATCH, none.deps, async () => null)).toBeNull()
  })
  it('decide reads the relay\'s lines one per job, the later line of a job replacing the earlier', () => {
    const read = { watch_seen: at(HANDED, PAST), jobs: [line('printing'), line('failed', { seen: at(HANDED, 30) })] }
    expect(decide(batch(), read, new Date(NOW))?.state).toBe('failed')
  })
})

describe('on paper: the orders the print request did not mark are marked now (point 3)', () => {
  const stored = (n: number, mark: StoredRow['mark'] = 'PACK'): StoredRow => ({ id: `row${n}`, batch_id: BATCH, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark, strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null })
  const page = (n: number, kind: string) => ({ id: `page${n}${kind}`, order_id: gid(n), order_number: n, kind: kind as never, detail: {}, booked_number: null, printed_at: MADE })
  /** The store as `slip_confirm` and `clearPending` keep it: one claim wins; pending marks stored in the same step. */
  function confirmWorld(options: { acked?: boolean; refuse?: string[]; shopifyDown?: boolean; orders?: (n: number) => ReturnType<typeof order> } = {}) {
    const reported: { id: string; note: string }[] = [], progress: Record<string, [string, string | null]> = {}, events: { event: string; detail: Record<string, unknown>; by: string }[] = [], calls: string[] = []
    let settled = options.acked === false
    const deps: ConfirmDeps = {
      claim: async (_batch, ids) => { calls.push(`claim ${ids.length}`); if (settled) return false; settled = true; for (const id of ids) if (!['marked', 'already'].includes(progress[id]?.[0] ?? '')) progress[id] = ['failed', PENDING_MARK]; return true },
      load: async () => ({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 4, from_number: null, rows: [], pages: [page(1, 'slip'), page(2, 'released'), page(2, 'added'), page(3, 'courier'), page(4, 'slip'), page(5, 'slip')] }),
      rows: async () => [stored(1), stored(2), stored(3), stored(4, 'HOLD'), stored(5)],
      readOrders: async ids => { calls.push('read Shopify'); if (options.shopifyDown) throw new Error('Shopify did not answer.'); return ids.map(id => (options.orders ?? order)(Number(id.split('/').pop()))) },
      reportProgress: async (id, note) => { if (options.refuse?.includes(id)) throw new Error('Shopify refused.'); reported.push({ id, note }) },
      setProgress: async (orderId, value, error) => { progress[orderId] = [value, error] },
      clearPending: async ids => { for (const id of ids) if (progress[id]?.[1] === PENDING_MARK) progress[id] = ['not_needed', null] },
      record: async (_batch, event, detail, by) => { events.push({ event, detail, by }) },
    }
    return { deps, reported, progress, events, calls }
  }
  it('every order whose page is in the batch: first slips, a release with its Order edited page (one report), a courier page of an order not In progress yet; never a held one; the print\'s own note', async () => {
    const w = confirmWorld({ refuse: ['fo5'] })
    await expect(confirmPaper(BATCH, 'paper-watch', 'slips.paper', { job: 31 }, w.deps)).resolves.toBe(true)
    expect(w.reported.map(r => r.id).sort()).toEqual(['fo1', 'fo2', 'fo3'])
    expect(w.reported[0]!.note).toBe('Packing slip printed from Loupe by office@example.test')
    expect(w.progress).toEqual({ [gid(1)]: ['marked', null], [gid(2)]: ['marked', null], [gid(3)]: ['marked', null], [gid(5)]: ['failed', 'Shopify refused.'] }) // Retry marking shows Qimati5
    expect(w.events).toEqual([{ event: 'slips.paper', detail: { job: 31, marked: expect.arrayContaining(['Qimati1', 'Qimati2', 'Qimati3']), failed: ['Qimati5'] }, by: 'paper-watch' }])
  })
  it('ruling 4 / point 39: a page that does not mark (courier, address, club) leaves an order In progress already as it is, so an edit\'s added part stays OPEN', async () => {
    const edited = (n: number) => (n === 3 ? order(3, { fulfillmentOrders: [{ id: 'fo3', status: 'IN_PROGRESS', holdReasons: [] }, { id: 'fo3b', status: 'OPEN', holdReasons: [] }] }) : order(n))
    const w = confirmWorld({ orders: edited })
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps)
    expect(w.reported.map(r => r.id)).not.toContain('fo3b'); expect(w.progress[gid(3)]).toEqual(['not_needed', null]) // its pending mark cleared
  })
  it('ruling 8: the orders to mark are stored pending in the step that puts the batch on paper, before Shopify; a restart leaves them under Retry marking', async () => {
    const w = confirmWorld(), seen: Record<string, [string, string | null]>[] = []
    const read = w.deps.readOrders
    w.deps.readOrders = async ids => { seen.push(structuredClone(w.progress)); return read(ids) }
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps)
    expect(w.calls).toEqual(['claim 4', 'read Shopify'])
    expect(seen[0]).toEqual({ [gid(1)]: ['failed', PENDING_MARK], [gid(2)]: ['failed', PENDING_MARK], [gid(3)]: ['failed', PENDING_MARK], [gid(5)]: ['failed', PENDING_MARK] }) // what a restart here would leave
    expect(PENDING_MARK).toBe('Not marked yet: its paper came out and Loupe stopped before marking it In progress. Press Retry marking.')
  })
  it('two confirmations at once mark once', async () => {
    const w = confirmWorld()
    const both = await Promise.all([confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps), confirmPaper(BATCH, 'op@example.test', 'slips.paper_by_hand', {}, w.deps)])
    expect(both.filter(Boolean)).toHaveLength(1); expect(w.reported.map(r => r.id).sort()).toEqual(['fo1', 'fo2', 'fo3', 'fo5'])
  })
  it('a held order\'s pending mark is cleared when the marks are done', async () => {
    const w = confirmWorld({ orders: n => (n === 5 ? held(5) : order(n)) })
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps)
    expect(w.progress[gid(5)]).toEqual(['not_needed', null]); expect(w.reported.map(r => r.id)).not.toContain('fo5')
  })
  it('on paper already: nothing marked, nothing recorded', async () => {
    const w = confirmWorld({ acked: false })
    await expect(confirmPaper(BATCH, 'op', 'slips.paper_by_hand', {}, w.deps)).resolves.toBe(false)
    expect([w.reported, w.events, w.progress]).toEqual([[], [], {}])
  })
  it('Loupe\'s own read failing first changes nothing: not acknowledged, so the next read confirms it', async () => {
    const w = confirmWorld()
    w.deps.rows = async () => { throw new Error('Printed slips could not be read. Reload and try again.') }
    await expect(confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps)).rejects.toThrow('could not be read')
    expect([w.calls, w.reported, w.events]).toEqual([[], [], []])
  })
  it('Shopify unread when the paper came out: every order to mark is stored failed for Retry marking', async () => {
    const w = confirmWorld({ shopifyDown: true })
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, w.deps)
    expect(Object.keys(w.progress).sort()).toEqual([gid(1), gid(2), gid(3), gid(5)])
    expect(w.progress[gid(1)]).toEqual(['failed', 'Shopify could not be read when the paper came out: Shopify did not answer.'])
    expect(w.events[0]!.detail.failed).toEqual(['Qimati1', 'Qimati2', 'Qimati3', 'Qimati5'])
  })
})

describe('the print request with the paper watch on marks nothing In progress (point 3)', () => {
  it('a first slip is printed and booked, Shopify untouched; the confirmation marks it, a refusal is kept for Retry marking', async () => {
    const w = printWorld({ open: [order(1), order(2)] })
    w.deps.paperWatch = true
    const outcome = await realPrintSlips('staff', null, w.deps)
    expect(outcome.printed).toBe(2); expect(outcome.failed).toEqual([]); expect(w.state.reported).toEqual([])
    expect([w.row(1).progress, w.row(2).progress]).toEqual(['not_needed', 'not_needed'])
    expect(w.state.events.at(-1)).toMatchObject({ event: 'slips.printed', detail: { marked: [] } })
    w.state.refuseProgress.add('fo2')
    const pages = [...w.state.pages.values()].filter(p => p.batch_id === outcome.batchId)
    await confirmPaper(outcome.batchId!, 'paper-watch', 'slips.paper', {}, {
      claim: async () => true, load: async () => ({ id: outcome.batchId!, printed_by: 'staff', printed_at: MADE, order_count: 2, from_number: null, rows: [], pages: pages.map(p => ({ ...p, booked_number: p.booked_number ?? null })) }),
      rows: w.store.rows, readOrders: w.deps.readOrders, reportProgress: w.deps.reportProgress, setProgress: w.store.setProgress, clearPending: async () => undefined, record: w.store.record,
    })
    expect(w.state.reported).toEqual(['fo1']); expect([w.row(1).progress, w.row(2).progress]).toEqual(['marked', 'failed'])
  })
  it('switch off: the request marks as before', async () => {
    const w = printWorld({ open: [order(1)] })
    await realPrintSlips('staff', null, w.deps)
    expect(w.state.reported).toEqual(['fo1']); expect(w.row(1).progress).toBe('marked')
  })
})

describe('the routes, by the switch', () => {
  const post = (headers: Record<string, string> = {}, batch = BATCH) => ack(new Request(`https://ship.qimati-eng.site/api/slips/${batch}/ack`, { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', ...headers } }), params(batch))
  it('ack, switch off or no relay: acknowledged as on paper, 204, as before', async () => {
    db.queue.push({ data: [{ id: BATCH }] })
    expect((await post({ 'x-loupe-named': '1' })).status).toBe(204)
    expect(did('slip_batches', 'update')[0]!.args[0]).toEqual({ acked_at: expect.any(String) }); expect(did('rpc', 'slip_hand')).toEqual([])
    env.paperWatch = true // the relay is not set up: still off
    db.calls.length = 0; db.queue.push({ data: [{ id: BATCH }] })
    expect((await post({ 'x-loupe-named': '1' })).status).toBe(204); expect(did('rpc', 'slip_hand')).toEqual([])
  })
  it('ack, switch on: a hand-off (count, event slips.handed), never acked_at, 202 so the page waits; on paper already 204', async () => {
    on()
    mocks.relayPrinter.mockResolvedValue({ watch_seen: Date.now() / 1000 - 20, jobs: [] })
    db.queue.push({ data: 2 })
    const before = Date.now()
    expect((await post({ 'x-loupe-named': '1', 'x-loupe-hand': 'hand-0001-abcd', 'x-loupe-hand-age': '45000' })).status).toBe(202)
    const args = did('rpc', 'slip_hand').map(call => call.args[0] as Record<string, unknown>)
    expect(args).toEqual([{ p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_hand: 'hand-0001-abcd', p_at: expect.any(String), p_office: false, p_blind: false }])
    expect(Date.parse(args[0]!.p_at as string)).toBeGreaterThanOrEqual(before - 45_000 - 5); expect(Date.parse(args[0]!.p_at as string)).toBeLessThanOrEqual(Date.now() - 45_000) // its own moment, 45 s before it landed
    expect(did('slip_batches', 'update')).toEqual([]); expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.handed', { count: 2, hand: 'hand-0001-abcd', age: 45_000, office: false, blind: false }, 'op@example.test')
    expect(mocks.relayPrinter).toHaveBeenCalledWith(expect.any(Number), 2_000) // a short read: it never holds the hand-off long
    db.queue.push({ data: null })
    expect((await post({ 'x-loupe-named': '1' })).status).toBe(204)
    expect((await post({ 'x-loupe-named': '1' }, 'not-a-batch')).status).toBe(404); expect((await ack(new Request('https://x/', { method: 'POST', headers: { origin: 'https://evil.example' } }), params(BATCH))).status).toBe(403)
  })
  it('ack, switch on, from a page left open since before D212 (its job is not named): on paper now and marked now, as before', async () => {
    on()
    mocks.loadBatch.mockResolvedValue({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 1, from_number: null, rows: [], pages: [{ id: 'p1', order_id: gid(1), order_number: 1, kind: 'slip', detail: {}, booked_number: 'X9000000001', printed_at: MADE }] })
    mocks.rowsOf.mockResolvedValue([{ id: 'r1', batch_id: BATCH, order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null }])
    db.queue.push({ data: true })
    expect((await post()).status).toBe(204)
    expect(did('rpc', 'slip_confirm').map(call => call.args[0])).toEqual([{ p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_orders: [gid(1)], p_reason: PENDING_MARK }]); expect(did('rpc', 'slip_hand')).toEqual([])
    expect(mocks.reportProgress).toHaveBeenCalledWith(expect.anything(), 'fo1', 'Packing slip printed from Loupe by office@example.test')
    expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.paper_unwatched', { marked: ['Qimati1'], failed: [] }, 'op@example.test')
  })
  it('the printer\'s word: off without the switch; settled from the relay with it; a person\'s "Paper came out" from Loupe only', async () => {
    expect(await (await paperRoute(new Request('https://x/'), params(BATCH))).json()).toEqual({ state: 'off', note: '' })
    expect(mocks.relayPrinter).not.toHaveBeenCalled(); expect(db.calls).toEqual([])
    on()
    expect((await paperRoute(new Request('https://x/'), params('nope'))).status).toBe(404)
    db.queue.push({ data: [batch()] })
    mocks.relayPrinter.mockResolvedValue({ watch_seen: Date.now() / 1000, jobs: [line('printing')] })
    expect(await (await paperRoute(new Request('https://x/'), params(BATCH))).json()).toEqual({ state: 'printing', note: '16 slips at the printer.' })
    expect(did('slip_batches', 'is').map(call => call.args)).toContainEqual(['acked_at', null]); expect(did('slip_batches', 'gt').map(call => call.args)).toEqual([['order_count', 0]]); expect(did('slip_batches', 'not')).toEqual([])
    const byHand = (origin: string) => paperByHand(new Request('https://x/', { method: 'POST', headers: { origin } }), params(BATCH))
    expect((await byHand('https://evil.example')).status).toBe(403)
    mocks.loadBatch.mockResolvedValue({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 0, from_number: null, rows: [], pages: [] })
    db.queue.push({ data: true })
    expect((await byHand('https://ship.qimati-eng.site')).status).toBe(200)
    expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.paper_by_hand', { marked: [], failed: [] }, 'op@example.test')
    db.queue.push({ data: false })
    expect((await byHand('https://ship.qimati-eng.site')).status).toBe(409)
  })
  it('the batch reprint never marks at GET time with the switch on; marking waits for the paper', async () => {
    on()
    mocks.loadBatch.mockResolvedValue({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 1, from_number: null, acked_at: null, rows: [], pages: [{ id: 'p1', order_id: gid(1), order_number: 1, kind: 'slip', detail: {}, booked_number: 'X9000000001', printed_at: MADE }] })
    mocks.rowsOf.mockResolvedValue([{ id: 'r1', batch_id: BATCH, order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X9000000001', addressKey: 'k', courier: 'DTDC' } }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null }])
    db.queue.push({ data: [] })
    const response = await reprint(new Request('https://ship.qimati-eng.site/api/slips/x'), params(BATCH))
    expect(response.status).toBe(200); expect(response.headers.get('x-loupe-batch')).toBe(BATCH)
    expect(mocks.reportProgress).not.toHaveBeenCalled(); expect(mocks.record).toHaveBeenCalledWith(BATCH, 'slips.reprinted', { pages: 1, left: [] }, 'op@example.test')
  })
  it('the print request is told the switch', async () => {
    const empty = { printed: 0, baseline: 0, marks: {}, booked: {}, red: [], questions: [], dropped: [], failed: [], left: 0, leftOut: [], printedAt: MADE, rows: [], orders: [], batchId: null }
    const post = () => printRoute(new Request('https://ship.qimati-eng.site/api/slips', { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'content-type': 'application/x-www-form-urlencoded' }, body: 'from=' }))
    mocks.printSlips.mockResolvedValue(empty)
    await post(); on(); await post()
    expect(mocks.printSlips.mock.calls.map(call => (call[2] as { paperWatch?: boolean }).paperWatch)).toEqual([false, true])
  })
})

describe('review of 1a14c06: Loupe prints again by itself only when it knows no paper exists', () => {
  const stored = (n: number): StoredRow => ({ id: `row${n}`, batch_id: BATCH, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: `X900000000${n}`, addressKey: 'k', courier: 'DTDC' } }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null })
  const batchRow = (changes: Partial<SlipBatchRow> = {}): SlipBatchRow => ({ id: BATCH, printed_by: 'office@example.test', printed_at: MADE, order_count: 2, from_number: null, acked_at: null, rows: [], handed_at: HANDED, handed_count: 1, hands: [hand()], paper: null,
    pages: [1, 2].map(n => ({ id: `page${n}`, order_id: gid(n), order_number: n, kind: 'slip' as const, detail: {}, booked_number: `X900000000${n}`, printed_at: MADE })), ...changes })
  it('1a: a hand-off made while the watcher was not alive is never missing; a named line still settles it', async () => {
    const w = world({ batches: [batch({ hands: [hand({ blind: true })] })] })
    const { papers, alive } = await settle(w)
    expect(alive).toBe(true); expect(papers.get(BATCH)).toMatchObject({ state: 'unchecked', blind: true, note: 'The printer watch was off when these were sent or since, so Loupe cannot tell whether they printed: press "Paper came out" once you hold the slips, or Print now.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    w.setRead({ watch_seen: at(HANDED, PAST), jobs: [line('printed')] })
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('printed'); expect(w.confirmed).toHaveLength(1)
  })
  it('A: a blind hand-off, or one made while the watcher is off, waits the same window on Loupe\'s clock (no two jobs back to back), then a person decides', async () => {
    const window = missingAfter(16) + CLOCK_MARGIN_S
    const atSecond = (seconds: number) => new Date(at(HANDED, seconds) * 1000).toISOString()
    const blind = world({ batches: [batch({ hands: [hand({ blind: true })] })], read: { watch_seen: at(HANDED, 60), jobs: [] }, now: atSecond(window - 1) })
    expect((await settle(blind)).papers.get(BATCH)).toMatchObject({ state: 'waiting', blind: true })
    blind.setNow(atSecond(window)); blind.setRead({ watch_seen: at(HANDED, window), jobs: [] })
    const after = await settle(blind)
    expect(after.papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('The printer watch was off when these were sent') })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: after.papers.get(BATCH)! }, after.alive)).toBe(false)
    const off = world({ read: { watch_seen: at(HANDED, -400), jobs: [] }, now: atSecond(window - 1) })
    expect((await settle(off)).papers.get(BATCH)?.state).toBe('waiting')
    off.setNow(atSecond(window))
    expect((await settle(off)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringMatching(/^Printer watch is off/) })
    const named = world({ batches: [batch({ hands: [hand({ blind: true })] })], read: { watch_seen: at(HANDED, -400), jobs: [line('printing')] }, now: atSecond(30) })
    expect((await settle(named)).papers.get(BATCH)?.state).toBe('printing') // a named line settles it meanwhile
  })
  it('1b (R2): a hand-off seen with the watcher off stays blind when the watcher comes back (sticky): never missing', async () => {
    const w = world({ read: { watch_seen: at(HANDED, -400), jobs: [] }, now: new Date(at(HANDED, 60) * 1000).toISOString() })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'waiting', blind: true }) // A: inside the window it still waits
    w.setRead({ watch_seen: at(HANDED, 250), jobs: [] }); w.setNow(new Date(at(HANDED, 260) * 1000).toISOString()) // the watcher restarted
    const back = await settle(w)
    expect(back.alive).toBe(true); expect(back.papers.get(BATCH)?.state).toBe('unchecked'); expect(mayReprint({ handed_count: 1, hands: [hand()], paper: w.batches[0]!.paper }, back.alive)).toBe(false)
  })
  it('1c (R1): a job Windows logged without a name since the hand-off makes it unchecked, never missing; one before it, or a named one, does not', async () => {
    const unnamed = (seen: number) => line('printed', { key: `log#${seen}`, document: 'Print Document', by: 'windows log', seen })
    const w = world({ read: { watch_seen: at(HANDED, PAST), jobs: [unnamed(at(HANDED, 30))] } })
    const { papers, alive } = await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('Windows logged it without its name') }); expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    const before = world({ read: { watch_seen: at(HANDED, PAST), jobs: [unnamed(at(HANDED, -CLOCK_MARGIN_S - 1))] } })
    expect((await settle(before)).papers.get(BATCH)?.state).toBe('missing')
    const named = world({ read: { watch_seen: at(HANDED, PAST), jobs: [line('printed', { key: 'log#9', document: jobName(OTHER), seen: at(HANDED, 30) })] } })
    expect((await settle(named)).papers.get(BATCH)?.state).toBe('missing')
  })
  it('a late job of an earlier hand-off that never showed cannot be told from this one\'s: unchecked, not failed', async () => {
    const earlier = new Date(at(HANDED, -300) * 1000).toISOString(), both = [hand({ id: 'hand-0000', at: earlier }), hand()]
    const neverSeen = world({ batches: [batch({ handed_count: 2, hands: both })], read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] } })
    expect((await settle(neverSeen)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('cannot tell whether it was the last one sent or an earlier one') })
    const bothSeen = world({ batches: [batch({ handed_count: 2, hands: both, paper: { state: 'waiting', note: '', first: { 'k#30': at(HANDED, -250) } } })], read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] } })
    expect((await settle(bothSeen)).papers.get(BATCH)?.state).toBe('failed')
  })
  it('3: a hand-off from any other computer is never missing and never prints again by itself; a named line still confirms it', async () => {
    const other = [hand({ office: false })]
    const early = world({ batches: [batch({ hands: other })], read: { watch_seen: at(HANDED, 55), jobs: [] }, now: new Date(at(HANDED, 60) * 1000).toISOString() })
    expect((await settle(early)).papers.get(BATCH)?.state).toBe('waiting')
    const late = world({ batches: [batch({ hands: other })] })
    const { papers, alive } = await settle(late)
    expect(papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: 'Sent from a computer other than the office PC, whose printer Loupe cannot see: press "Paper came out" once you hold the slips.' })
    expect(mayReprint({ handed_count: 1, hands: [hand()], paper: papers.get(BATCH)! }, alive)).toBe(false)
    const failed = world({ batches: [batch({ hands: other })], read: { watch_seen: at(HANDED, PAST), jobs: [line('failed')] } })
    expect((await settle(failed)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('sent from another computer') })
    expect(mayReprint({ handed_count: 1, paper: { state: 'failed', note: '' }, hands: other }, true)).toBe(false)
    const printed = world({ batches: [batch({ hands: other })], read: { watch_seen: at(HANDED, PAST), jobs: [line('printed')] } })
    expect((await settle(printed)).papers.get(BATCH)?.state).toBe('printed')
  })
  it('6 (R8): a failed or cancelled job with any page out is never printed again by itself; only no page out is', async () => {
    for (const outcome of ['failed', 'cancelled']) {
      const partial = await settle(world({ read: { watch_seen: at(HANDED, PAST), jobs: [line(outcome, { printed: 9 })] } }))
      expect(partial.papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringMatching(/^9 of 16 pages came out before the print (failed|was cancelled at the printer): press "Paper came out" if you hold every slip, or Print now\.$/) })
      expect(mayReprint({ handed_count: 1, hands: [hand()], paper: partial.papers.get(BATCH)! }, partial.alive)).toBe(false)
      const unsaid = await settle(world({ read: { watch_seen: at(HANDED, PAST), jobs: [line(outcome, { printed: undefined as unknown as number })] } }))
      expect(unsaid.papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringMatching(/^Some pages came out/) })
      const none = await settle(world({ read: { watch_seen: at(HANDED, PAST), jobs: [line(outcome, { printed: 0 })] } }))
      expect(mayReprint({ handed_count: 1, hands: [hand()], paper: none.papers.get(BATCH)! }, none.alive)).toBe(true)
    }
  })
  it('7c: a batch whose hand-off was never recorded is settled by a named line: in the queue stops a reprint, printed confirms', async () => {
    const never = (jobs: PrinterLine[]) => world({ batches: [batch({ handed_at: null, handed_count: 0, hands: [], paper: null })], read: { watch_seen: at(HANDED, PAST), jobs } })
    const quiet = never([])
    expect((await settle(quiet)).papers.size).toBe(0); expect(quiet.saved).toEqual([]); expect(mayReprint({ handed_count: 0, paper: null }, true)).toBe(true)
    const printing = never([line('printing')])
    const queued = await settle(printing)
    expect(queued.papers.get(BATCH)?.state).toBe('printing'); expect(mayReprint({ handed_count: 0, paper: queued.papers.get(BATCH)! }, true)).toBe(false)
    const printed = never([line('printed')])
    await settle(printed); expect(printed.confirmed).toHaveLength(1)
    const partial = await settle(never([line('failed', { printed: 3 })]))
    expect(mayReprint({ handed_count: 0, paper: partial.papers.get(BATCH)! }, true)).toBe(false)
    const failed = await settle(never([line('failed')]))
    expect(mayReprint({ handed_count: 0, paper: failed.papers.get(BATCH)! }, false)).toBe(true) // as before D212, even with the watcher off
    expect(printing.alerts).toEqual([]) // no hand-off, no 15-minute clock
  })
  it('4 (R7): the confirmation never marks an order a reprint document left out; the event names it', async () => {
    const reported: string[] = [], events: Record<string, unknown>[] = []
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, {
      claim: async () => true, load: async () => batchRow({ left_out: [gid(2)] }), rows: async () => [stored(1), stored(2)], readOrders: async ids => ids.map(id => order(Number(id.split('/').pop()))),
      reportProgress: async id => { reported.push(id) }, setProgress: async () => undefined, clearPending: async () => undefined, record: async (_b, _e, detail) => { events.push(detail) },
    })
    expect(reported).toEqual(['fo1']); expect(events).toEqual([{ marked: ['Qimati1'], failed: [], leftOut: [2] }])
  })
  describe('the batch reprint route, switch on', () => {
    const get = (headers: Record<string, string> = {}) => reprint(new Request('https://ship.qimati-eng.site/api/slips/x', { headers }), params(BATCH))
    const pending = (paper: Paper | null, handed = 1) => ({ data: [batch({ order_count: 2, handed_count: handed, handed_at: handed ? HANDED : null, paper })] })
    beforeEach(() => { on(); mocks.rowsOf.mockResolvedValue([stored(1), stored(2)]); mocks.relayPrinter.mockResolvedValue({ watch_seen: Date.now() / 1000 - 10, jobs: [] }) })
    it('2: the office PC\'s own reprint goes only if it may print again by itself now: on paper, at the printer or for a person = 409', async () => {
      mocks.loadBatch.mockResolvedValue(batchRow({ acked_at: HANDED }))
      db.queue.push({ data: [] })
      const onPaper = await get({ 'x-loupe-auto': '1' })
      expect(onPaper.status).toBe(409); expect(await onPaper.text()).toBe('Not printed again: it is on paper already.')
      for (const paper of [{ state: 'stuck', note: 'Printer needs attention: paper out.' }, { state: 'unchecked', note: 'Windows did not say whether the 2 slips printed.' }] as Paper[]) {
        mocks.loadBatch.mockResolvedValue(batchRow({ paper: { ...paper } }))
        db.queue.push(pending({ ...paper }))
        const refused = await get({ 'x-loupe-auto': '1' })
        expect(refused.status).toBe(409); expect(await refused.text()).toBe(`Not printed again: ${paper.note}`)
      }
      expect(mocks.readOrders).not.toHaveBeenCalled()
      mocks.loadBatch.mockResolvedValue(batchRow({ paper: { state: 'missing', note: '2 slips never reached the printer.' } }))
      db.queue.push(pending({ state: 'missing', note: '' }), { data: null }, { data: [] })
      const missing = await get({ 'x-loupe-auto': '1' })
      expect(missing.status).toBe(200); expect(missing.headers.get('x-loupe-batch')).toBe(BATCH)
    })
    it('4: a person\'s Print now is refused while a job may be on its way (printing, stuck, waiting); a missing or unchecked one prints', async () => {
      for (const state of ['printing', 'stuck', 'waiting'] as const) {
        mocks.loadBatch.mockResolvedValue(batchRow({ paper: { state, note: `${state} note` } }))
        db.queue.push(pending({ state, note: `${state} note` }))
        const refused = await get()
        expect(refused.status).toBe(409); expect(await refused.text()).toBe(`Not printed again: ${state} note`)
      }
      mocks.loadBatch.mockResolvedValue(batchRow({ paper: { state: 'unchecked', note: '' } }))
      db.queue.push(pending({ state: 'unchecked', note: '' }), { data: null }, { data: [] })
      expect((await get()).status).toBe(200)
    })
    it('4 (second path): a reprint that leaves orders out records them; one that can print nothing closes the batch with no paper, nothing marked', async () => {
      mocks.loadBatch.mockResolvedValue(batchRow({ handed_count: 0, handed_at: null }))
      db.queue.push({ data: [] }, { data: [{ order_id: gid(2) }] }) // nothing to settle; Qimati2 has a new slip waiting
      expect((await get({ 'x-loupe-auto': '1' })).status).toBe(200)
      expect(did('rpc', 'slip_left_out').map(call => call.args[0])).toEqual([{ p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_orders: [gid(2)] }])
      db.calls.length = 0
      db.queue.push({ data: [] }, { data: [{ order_id: gid(1) }, { order_id: gid(2) }] }, { data: [{ id: BATCH }] })
      const nothing = await get({ 'x-loupe-auto': '1' })
      expect(nothing.status).toBe(409)
      expect(did('slip_batches', 'update')[0]!.args[0]).toEqual({ acked_at: expect.any(String), paper: { state: 'closed', note: 'Closed with no paper: nothing of it could print again, each order has a newer slip or no live number.' } })
      expect(did('events', 'insert').map(call => (call.args[0] as { event: string }).event)).toEqual(['slips.closed']); expect(mocks.reportProgress).not.toHaveBeenCalled()
    })
    it('switch off: no settle, no left-out record, a batch with nothing to reprint is acknowledged as before', async () => {
      Object.assign(env, { paperWatch: false })
      mocks.loadBatch.mockResolvedValue(batchRow({ acked_at: null }))
      db.queue.push({ data: [{ order_id: gid(1) }, { order_id: gid(2) }] }, { data: [{ id: BATCH }] })
      expect((await get({ 'x-loupe-auto': '1' })).status).toBe(409)
      expect(did('slip_batches', 'update')[0]!.args[0]).toEqual({ acked_at: expect.any(String) }); expect(did('rpc', 'slip_left_out')).toEqual([]); expect(mocks.relayPrinter).not.toHaveBeenCalled()
    })
  })
  it('a closed batch answers closed, never printed', async () => {
    const none = world({ batches: [] })
    const closed = { ...batchRow(), acked_at: HANDED, paper: { state: 'closed' as const, note: 'Closed with no paper.' } }
    expect(await paperAnswer(BATCH, none.deps, async () => closed)).toEqual({ state: 'closed', note: 'Closed with no paper.' })
  })
  it('1a at the hand-off: the ack records whether the office PC\'s page sent it and whether the watcher was alive then', async () => {
    on()
    const post = (headers: Record<string, string>) => ack(new Request(`https://ship.qimati-eng.site/api/slips/${BATCH}/ack`, { method: 'POST', headers: { origin: 'https://ship.qimati-eng.site', 'x-loupe-named': '1', ...headers } }), params(BATCH))
    mocks.relayPrinter.mockResolvedValueOnce({ watch_seen: Date.now() / 1000 - 30, jobs: [] })
    mocks.relayPrinter.mockResolvedValueOnce({ watch_seen: Date.now() / 1000 - WATCH_ALIVE_S - 5, jobs: [] })
    mocks.relayPrinter.mockRejectedValueOnce(new Error('The office print relay did not answer.'))
    db.queue.push({ data: 1 }, { data: 2 }, { data: 3 })
    for (const headers of [{ 'x-loupe-office': '1' }, { 'x-loupe-office': '1' }, {}] as Record<string, string>[]) expect((await post(headers)).status).toBe(202)
    // a relay that cannot be read is "not known yet", never blind (ruling 3)
    expect(did('rpc', 'slip_hand').map(call => [(call.args[0] as { p_office: boolean }).p_office, (call.args[0] as { p_blind: boolean }).p_blind])).toEqual([[true, false], [true, true], [false, false]])
  })
  it('10: every batch not on paper is settled (no cut-off); the Not on paper list counts the ones it does not show', async () => {
    on()
    db.queue.push({ data: [] }, { data: [], count: 14 })
    await paperBatches()
    expect(did('slip_batches', 'limit')).toEqual([])
    const listed = await unackedBatches()
    expect(listed.total).toBe(14); expect(did('slip_batches', 'select').at(-1)!.args[1]).toEqual({ count: 'exact' })
    Object.assign(env, { paperWatch: false }); db.calls.length = 0; db.queue.push({ data: [], count: 14 })
    expect((await unackedBatches()).total).toBeUndefined(); expect(did('slip_batches', 'select')[0]!.args).toHaveLength(1)
  })
  it('the store says a carrying slip is on paper only when its latest batch is acknowledged and not closed (quiet release, ruling B)', async () => {
    const store = supabasePrintStore()
    db.queue.push({ data: { batch: { acked_at: HANDED, paper: null } } }, { data: { batch: { acked_at: null, paper: { state: 'printing', note: '' } } } }, { data: { batch: { acked_at: HANDED, paper: { state: 'closed', note: '' } } } }, { data: null })
    expect([await store.onPaper(gid(7315)), await store.onPaper(gid(7315)), await store.onPaper(gid(7315)), await store.onPaper(gid(7315))]).toEqual([true, false, false, true])
    expect(did('slip_pages', 'eq').map(call => call.args)).toEqual(expect.arrayContaining([['order_id', gid(7315)], ['state', 'printed']])); expect(did('slip_pages', 'not').map(call => call.args)).toContainEqual(['batch_id', 'is', null])
    db.queue.push({ error: new Error('down') })
    await expect(store.onPaper(gid(7315))).rejects.toThrow('Printed slips could not be read.')
  })
  it('the store records left-out orders in one statement and closes a batch only while it is not settled', async () => {
    await recordLeftOut(BATCH, [gid(2)])
    expect(did('rpc', 'slip_left_out').map(call => call.args[0])).toEqual([{ p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_orders: [gid(2)] }])
    db.queue.push({ data: [] })
    await expect(closeUnprintable(BATCH, 'op', [])).resolves.toBe(false)
    expect(did('slip_batches', 'is').map(call => call.args)).toEqual([['acked_at', null]]); expect(did('events', 'insert')).toEqual([])
  })
})

describe('second review of D212 (1a14c06..bc7ffe9)', () => {
  const T = at(HANDED), atSec = (seconds: number) => new Date(seconds * 1000).toISOString()
  it('ruling 2 (finding 2): a job Loupe first saw after the hand-off is that hand-off\'s own, even saved before its acknowledgement landed', async () => {
    for (const end of [line('failed', { printed: 9 }), line('unknown')]) {
      // the page handed at T; three acknowledgement tries failed (Loupe restarting); its poll after Loupe is back settles the batch
      const w = world({ batches: [batch({ handed_at: null, handed_count: 0, hands: [], paper: null })], read: { watch_seen: T + 20, jobs: [line('printing', { seen: T + 15 })] }, now: atSec(T + 25) })
      await settle(w)
      expect(w.batches[0]!.paper).toMatchObject({ state: 'printing', first: { [line('printing').key]: T + 25 } })
      handAgain(w.batches[0]!, HANDED) // the retried acknowledgement lands 2 s later, dated at the hand-off itself (T)
      w.setRead({ watch_seen: T + 260, jobs: [{ ...end, seen: T + 60 }] }); w.setNow(atSec(T + 265))
      const { papers, alive } = await settle(w)
      expect(papers.get(BATCH)?.state).toBe('unchecked'); expect(mayReprint({ handed_count: 1, hands: w.batches[0]!.hands, paper: papers.get(BATCH)! }, alive)).toBe(false)
    }
  })
  it('ruling 2: a hand-off dated at its own moment keeps the unnamed-line cut-off there, however late its acknowledgement landed', async () => {
    const w = world({ read: { watch_seen: T + 300, jobs: [line('printed', { key: 'log#1', document: 'Print Document', seen: T + 20 })] }, now: atSec(T + 305) })
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('unchecked') // hands[0].at is T although its acknowledgement landed at T + 120
  })
  it('ruling 3 (finding 5): an unreadable relay is not a watcher that is off: nothing sticks, a word stays, the window still waits', async () => {
    const w = world({ read: 'down', now: atSec(T + 10) })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'waiting', blind: false }) // the page keeps waiting
    w.setRead({ watch_seen: T + 400, jobs: [] }); w.setNow(atSec(T + 405)) // the watcher was alive all along
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('missing')
    const kept = world({ batches: [batch({ paper: { state: 'printing', note: '16 slips at the printer.', key: 'q#31', job: 31, first: { 'q#31': T + 20 } } })], read: 'down', now: atSec(T + 400) })
    expect((await settle(kept)).papers.get(BATCH)).toMatchObject({ state: 'printing', blind: false }) // a word already given is not changed
    const past = world({ read: 'down', now: atSec(T + 400) })
    expect((await settle(past)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', blind: false, note: expect.stringMatching(/^The office print relay cannot be read/) })
    past.setRead({ watch_seen: T + 500, jobs: [] }); past.setNow(atSec(T + 505)) // the relay answers again: the normal rules
    expect((await settle(past)).papers.get(BATCH)?.state).toBe('missing')
  })
  it('ruling 3: only a read that shows the watcher not alive makes the hand-off blind', async () => {
    const w = world({ read: { watch_seen: T - 400, jobs: [] }, now: atSec(T + 10) })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'waiting', blind: true })
  })
  it('ruling 6 (finding 7): a batch whose hand-off was never recorded, its named job stuck for 15 minutes, gets the alert too', async () => {
    const w = world({ batches: [batch({ handed_at: null, handed_count: 0, hands: [], paper: null })], read: { watch_seen: T + 30, jobs: [line('stuck', { last: ['paper out'], seen: T + 25 })] }, now: atSec(T + 30) })
    await settle(w)
    expect(w.alerts).toEqual([])
    w.setRead({ watch_seen: T + 30 + NOT_ON_PAPER_ALERT_S, jobs: [line('stuck', { last: ['paper out'], seen: T + 25 + NOT_ON_PAPER_ALERT_S })] }); w.setNow(atSec(T + 30 + NOT_ON_PAPER_ALERT_S))
    await settle(w); await settle(w)
    expect(w.alerts).toEqual([expect.objectContaining({ kind: 'not_on_paper', key: `age:${BATCH}:0`, headline: '16 slips made 16 minutes ago are still not on paper, and Loupe never heard they were sent to the printer.' })])
  })
  it('ruling 9: a queue job under the page\'s own tab title since the hand-off cannot be told from these slips; another program\'s document is not', async () => {
    const title = world({ read: { watch_seen: T + PAST, jobs: [line('printed', { key: 'q#40', document: 'Fulfilment', seen: T + 30 })] } })
    expect((await settle(title)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('it carried the page\'s own title') })
    const other = world({ read: { watch_seen: T + PAST, jobs: [line('printed', { key: 'q#41', document: 'invoice.pdf - Adobe Acrobat', seen: T + 30 })] } })
    expect((await settle(other)).papers.get(BATCH)?.state).toBe('missing')
  })
  it('ruling 4 (finding 3): an order not In progress at all is marked by its address, courier or club page when that is on paper', async () => {
    for (const kind of ['address', 'courier', 'club']) {
      const reported: string[] = []
      await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, { claim: async () => true, clearPending: async () => undefined,
        load: async () => ({ id: BATCH, printed_by: 'office', printed_at: MADE, order_count: 1, from_number: null, rows: [], pages: [{ id: 'p2', order_id: gid(2), order_number: 2, kind: kind as never, detail: {}, booked_number: null, printed_at: MADE }] }),
        rows: async () => [{ id: 'r2', batch_id: BATCH, order_id: gid(2), order_name: 'Qimati2', order_number: 2, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null }],
        readOrders: async ids => ids.map(id => order(Number(id.split('/').pop()))), reportProgress: async id => { reported.push(id) }, setProgress: async () => undefined, record: async () => undefined })
      expect([kind, reported]).toEqual([kind, ['fo2']])
    }
  })
})

describe('third review of D212 (bc7ffe9..2e72fec)', () => {
  const T = at(HANDED), atSec = (seconds: number) => new Date(seconds * 1000).toISOString()
  it('finding 3: a slow acknowledgement dates its hand-off late, and the 20 s slack still gives it the job seen just before', async () => {
    expect(HAND_SLACK_S).toBe(20)
    const w = world({ batches: [batch({ handed_at: null, handed_count: 0, hands: [], paper: null })], read: { watch_seen: T + 1, jobs: [line('printing', { seen: T + 1.5 })] }, now: atSec(T + 2) })
    await settle(w) // the 3-minute timed job happens to settle 2 s after the hand-off and sees the job
    handAgain(w.batches[0]!, atSec(T + 15)) // the acknowledgement took 15 s end to end: its moment is recorded 15 s late
    w.setRead({ watch_seen: T + 400, jobs: [line('unknown', { seen: T + 30 })] }); w.setNow(atSec(T + 405))
    const { papers, alive } = await settle(w)
    expect(papers.get(BATCH)?.state).toBe('unchecked'); expect(mayReprint({ handed_count: 1, hands: w.batches[0]!.hands, paper: papers.get(BATCH)! }, alive)).toBe(false)
  })
  it('ruling 6: a word about an unreadable relay goes once the relay reads again, also past the window', async () => {
    const relay = { state: 'unchecked' as const, note: 'The office print relay cannot be read, so Loupe cannot check the printer: press "Paper came out" once you hold the slips, or Print now.' }
    const w = world({ batches: [batch({ paper: relay })], read: { watch_seen: T + WINDOW_S + 100, jobs: [] }, now: atSec(T + WINDOW_S + 105) })
    expect((await settle(w)).papers.get(BATCH)).toMatchObject({ state: 'unchecked', note: expect.stringMatching(/^Sent to the printer too long ago/) })
    const person = { state: 'unchecked' as const, note: 'Windows did not say whether the 16 slips printed.' }
    const kept = world({ batches: [batch({ paper: person })], read: { watch_seen: T + WINDOW_S + 100, jobs: [] }, now: atSec(T + WINDOW_S + 105) })
    expect((await settle(kept)).papers.get(BATCH)?.note).toBe(person.note) // any other word for a person stands
  })
  it('ruling 7: a batch never handed, with no job, is still not on paper 15 minutes after it was made: the owner hears once; the office PC still prints it', async () => {
    const made = Date.parse(MADE) / 1000
    const w = world({ batches: [batch({ handed_at: null, handed_count: 0, hands: [], paper: null })], read: { watch_seen: made + NOT_ON_PAPER_ALERT_S - 5, jobs: [] }, now: atSec(made + NOT_ON_PAPER_ALERT_S - 1) })
    expect((await settle(w)).papers.size).toBe(0); expect(w.alerts).toEqual([])
    w.setNow(atSec(made + NOT_ON_PAPER_ALERT_S)); w.setRead({ watch_seen: made + NOT_ON_PAPER_ALERT_S - 2, jobs: [] })
    const { papers, alive } = await settle(w); await settle(w); await settle(w)
    expect(papers.get(BATCH)).toMatchObject({ state: 'missing', aged: true, note: expect.stringContaining('the office PC prints them at its next read') })
    expect(w.alerts).toEqual([expect.objectContaining({ kind: 'not_on_paper', key: `age:${BATCH}:0`, headline: '16 slips made 15 minutes ago are still not on paper, and Loupe never heard they were sent to the printer.' })])
    expect(mayReprint({ handed_count: 0, paper: papers.get(BATCH)! }, alive)).toBe(true)
  })
  it('finding 1 / Part 4 item 11: the rule for a job under the page\'s own title compares with the ship face\'s title', () => {
    expect(PAGE_TITLE).toBe('Fulfilment') // and slips-paper-title pins the Print slips page's tab title to the same
  })
  const stored = (n: number, changes: Partial<StoredRow> = {}): StoredRow => ({ id: `row${n}`, batch_id: BATCH, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, progress: 'not_needed', progress_error: null, printed_at: MADE, firstPrinted: MADE, held_at: null, lines: null, ...changes })
  const confirmOf = async (pages: { n: number; kind: string; printed_mark?: string }[], rows: StoredRow[]) => {
    const reported: string[] = [], claimed: string[][] = []
    await confirmPaper(BATCH, 'paper-watch', 'slips.paper', {}, { claim: async (_b, ids) => { claimed.push([...ids]); return true }, clearPending: async () => undefined,
      load: async () => ({ id: BATCH, printed_by: 'office', printed_at: MADE, order_count: pages.length, from_number: null, rows: [], pages: pages.map(p => ({ id: `p${p.n}${p.kind}`, order_id: gid(p.n), order_number: p.n, kind: p.kind as never, detail: {}, booked_number: null, printed_at: MADE, printed_mark: p.printed_mark ?? 'PACK' })) }),
      rows: async () => rows, readOrders: async ids => ids.map(id => order(Number(id.split('/').pop()))), reportProgress: async id => { reported.push(id) }, setProgress: async () => undefined, record: async () => undefined })
    return { reported, claimed }
  }
  it('finding 5: a page that printed HOLD never marks, whatever the order\'s mark is now', async () => {
    const { reported, claimed } = await confirmOf([{ n: 1, kind: 'slip', printed_mark: 'HOLD' }, { n: 2, kind: 'slip', printed_mark: 'CLUB + HOLD' }, { n: 3, kind: 'slip' }], [stored(1), stored(2), stored(3)])
    expect(reported).toEqual(['fo3']); expect(claimed).toEqual([[gid(3)]])
  })
  it('finding 4: an order Loupe still holds (its release not printed, e.g. waiting for its carrying slip\'s paper) is never marked through another page', async () => {
    const { reported, claimed } = await confirmOf([{ n: 1, kind: 'added' }, { n: 2, kind: 'slip' }], [stored(1, { held_at: MADE }), stored(2)])
    expect(reported).toEqual(['fo2']); expect(claimed).toEqual([[gid(2)]])
  })
})

describe('a job the watcher tells again from the Windows log after a restart (15 Dec)', () => {
  // Hand-off 1 at T; its job 31 was submitted at T+1 and left the queue at T+41 (`at`), told at T+45. After a restart the
  // watcher tells it once more from the Windows log: key `log#31@<its event moment>`, no `submitted`, seen at that moment.
  const T = at(HANDED), atSec = (seconds: number) => new Date(seconds * 1000).toISOString()
  const queued = (outcome: string, changes: Partial<PrinterLine> = {}) => line(outcome, { printed: 0, seen: T + 45, ...changes })
  const told = (outcome: string, moment: number, seen: number, changes: Partial<PrinterLine> = {}) => line(outcome, { key: `log#31@${moment}`, by: 'windows log', pages: outcome === 'printed' ? 16 : 0, printed: outcome === 'printed' ? 16 : 0, at: atSec(moment).replace('.000Z', '+0000'), seen, ...changes })
  /** Hand-off 1's job seen at the printer (T+5), then cancelled with no page out: Loupe says so and the office PC prints again
   * (hand-off 2 at T+60). */
  const afterCancel = async (key = line('x').key) => {
    const w = world({ read: { watch_seen: T + 4, jobs: [queued('printing', { key, at: '2026-12-14T16:31:03+0530', seen: T + 3 })] }, now: atSec(T + 5) })
    expect((await settle(w)).papers.get(BATCH)?.state).toBe('printing')
    w.setRead({ watch_seen: T + 46, jobs: [queued('cancelled', { key })] }); w.setNow(atSec(T + 46))
    const first = await settle(w)
    expect(first.papers.get(BATCH)?.state).toBe('cancelled'); expect(mayReprint({ handed_count: 1, hands: w.batches[0]!.hands, paper: first.papers.get(BATCH)! }, first.alive)).toBe(true)
    handAgain(w.batches[0]!, atSec(T + 60))
    return w
  }
  const word = async (w: ReturnType<typeof world>) => { const { papers, alive } = await settle(w); const paper = papers.get(BATCH) ?? w.batches[0]!.paper!; return { paper, again: mayReprint({ handed_count: w.batches[0]!.handed_count, hands: w.batches[0]!.hands, paper }, alive) } }

  it('the cancelled job told again before hand-off 2\'s own job shows stays hand-off 1\'s: hand-off 2 waits, no third print', async () => {
    const w = await afterCancel()
    w.setRead({ watch_seen: T + 71, jobs: [queued('cancelled'), told('cancelled', T + 40, T + 70)] }); w.setNow(atSec(T + 75))
    const { paper, again } = await word(w)
    expect(paper).toMatchObject({ state: 'waiting' }); expect(again).toBe(false)
    expect(paper.first).toEqual({ [line('x').key]: T + 5, [`log#31@${T + 40}`]: T + 5 }) // dated as the job it is
    // Hand-off 2's own job then shows and speaks for it, as before.
    w.setRead({ watch_seen: T + 91, jobs: [queued('cancelled'), told('cancelled', T + 40, T + 70), line('printing', { key: '2026-12-14 11:02:05.000000+00:00#32', job: 32, printed: 0, seen: T + 90 })] }); w.setNow(atSec(T + 92))
    expect((await word(w)).paper.state).toBe('printing')
  })
  it('a job told again that had printed changes nothing', async () => {
    const b = batch(), now = new Date(atSec(T + 75)), alone = decide(b, { watch_seen: T + 71, jobs: [queued('printed', { printed: 16 })] }, now)!
    const both = decide(b, { watch_seen: T + 71, jobs: [queued('printed', { printed: 16 }), told('printed', T + 40, T + 70)] }, now)!
    expect(alone.state).toBe('printed'); expect({ ...both, first: undefined }).toEqual({ ...alone, first: undefined })
    expect(both.first).toEqual({ ...alone.first, [`log#31@${T + 40}`]: alone.first![line('x').key] })
  })
  it('a batch whose only word is a `log#` line (the job passed too fast for the queue) settles as before: printed, failed or cancelled', async () => {
    for (const outcome of ['printed', 'failed', 'cancelled']) {
      const w = world({ read: { watch_seen: T + 41, jobs: [told(outcome, T + 30, T + 35)] }, now: atSec(T + 40) })
      const { paper, again } = await word(w)
      expect(paper.state).toBe(outcome); expect(again).toBe(outcome !== 'printed'); expect(w.confirmed).toHaveLength(outcome === 'printed' ? 1 : 0)
    }
    // Also after an earlier hand-off: hand-off 2's own job, fast, has a number of its own.
    const w = await afterCancel()
    w.setRead({ watch_seen: T + 91, jobs: [queued('cancelled'), told('cancelled', T + 85, T + 90, { key: `log#32@${T + 85}`, job: 32 })] }); w.setNow(atSec(T + 92))
    const { paper, again } = await word(w)
    expect(paper).toMatchObject({ state: 'cancelled', key: `log#32@${T + 85}` }); expect(again).toBe(true)
  })
  it('when Loupe cannot tell the job told again from hand-off 2\'s own, a person decides', async () => {
    // (a) hand-off 1's queue line is no longer in the read: only its key is remembered, so the times cannot be compared.
    const gone = await afterCancel()
    gone.setRead({ watch_seen: T + 71, jobs: [told('cancelled', T + 40, T + 70)] }); gone.setNow(atSec(T + 75))
    const a = await word(gone)
    expect(a.paper).toMatchObject({ state: 'unchecked', note: 'The print of 16 slips was cancelled at the printer, but Windows may have told an earlier print of it again: press "Paper came out" once you hold the slips, or Print now.' }); expect(a.again).toBe(false)
    // (b) the number came round again after a spooler restart: a job 31 that ended after hand-off 1's left the queue.
    const reused = await afterCancel()
    reused.setRead({ watch_seen: T + 91, jobs: [queued('cancelled'), told('failed', T + 80, T + 90)] }); reused.setNow(atSec(T + 92))
    const b = await word(reused)
    expect(b.paper).toMatchObject({ state: 'unchecked', note: expect.stringContaining('may have told an earlier print of it again') }); expect(b.again).toBe(false)
    // (c) the queue line's submission cannot be read: nothing proves the two lines one job.
    // (d) a job 31 Windows logged before hand-off 1's job 31 was even submitted is not that job.
    const before = await afterCancel()
    before.setRead({ watch_seen: T + 71, jobs: [queued('cancelled'), told('cancelled', T - 30, T + 70)] }); before.setNow(atSec(T + 75))
    expect((await word(before)).paper.state).toBe('unchecked')
    const unread = await afterCancel('sometime#31')
    unread.setRead({ watch_seen: T + 71, jobs: [queued('cancelled', { key: 'sometime#31' }), told('cancelled', T + 40, T + 70)] }); unread.setNow(atSec(T + 75))
    expect((await word(unread)).paper.state).toBe('unchecked')
  })
})

describe('the relay read (the trust boundary)', () => {
  it('asks for the lines since a time with the system token, keeps only lines of the contract\'s shape, and refuses any other answer', async () => {
    on()
    const { relayPrinter } = await vi.importActual<typeof import('@/lib/print-relay/client')>('@/lib/print-relay/client')
    const asked: { url: string; auth: string | null }[] = []
    let body: unknown = { watch_seen: 1797246960.1, jobs: [line('printed'), { key: 1, document: 'x' }, { ...line('stuck'), last: ['paper out', 7] }] }
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { asked.push({ url, auth: new Headers(init.headers).get('authorization') }); return new Response(JSON.stringify(body), { status: 200 }) })
    try {
      const read = await relayPrinter(1797245000)
      expect(asked).toEqual([{ url: 'https://print.example.test/system/printer?since=1797245000', auth: 'Bearer token' }])
      expect(read.watch_seen).toBe(1797246960.1); expect(read.jobs.map(job => [job.outcome, job.last])).toEqual([['printed', []], ['stuck', ['paper out']]])
      body = { jobs: [] }
      await expect(relayPrinter(0)).rejects.toThrow('The office print relay answered something else.')
    } finally { vi.unstubAllGlobals() }
  })
})

describe('the store', () => {
  it('a hand-off goes through slip_hand and answers its count, or null when on paper already', async () => {
    db.queue.push({ data: 3 }, { data: null })
    const at = new Date(HANDED)
    await expect(handBatch(BATCH, { id: 'hand-0001', at, office: true, blind: false })).resolves.toBe(3); await expect(handBatch(BATCH, { id: 'hand-0002', at, office: false, blind: true })).resolves.toBeNull()
    expect(did('rpc', 'slip_hand').map(call => call.args[0])).toEqual([{ p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_hand: 'hand-0001', p_at: HANDED.replace('Z', '.000Z'), p_office: true, p_blind: false }, { p_shop: 'slips-test.myshopify.com', p_batch: BATCH, p_hand: 'hand-0002', p_at: HANDED.replace('Z', '.000Z'), p_office: false, p_blind: true }])
    db.queue.push({ error: new Error('down') })
    await expect(handBatch(BATCH, { id: 'hand-0001', at, office: true, blind: false })).rejects.toThrow('The hand-off to the printer could not be recorded.')
  })
  it('the printer\'s word is kept only at the hand-off it was read for, and only while not on paper', async () => {
    db.queue.push({ data: [] })
    await expect(savePaper({ id: BATCH, handed_count: 2 }, { state: 'missing', note: '' })).resolves.toBe(false)
    expect(did('slip_batches', 'eq').map(call => call.args)).toEqual(expect.arrayContaining([['id', BATCH], ['handed_count', 2]])); expect(did('slip_batches', 'is').map(call => call.args)).toEqual([['acked_at', null]])
  })
  it('only batches handed and not on paper are settled', async () => {
    db.queue.push({ data: [] })
    await paperBatches(BATCH)
    expect(did('slip_batches', 'select')[0]!.args[0]).toContain('handed_at,handed_count,hands,paper,left_out')
    expect(did('slip_batches', 'eq').map(call => call.args)).toContainEqual(['id', BATCH])
  })
  it('the batch lists read the paper columns only with the switch on (a server before the migration reads as before)', async () => {
    db.queue.push({ data: [] }, { data: [] })
    await listBatches(12); await unackedBatches()
    expect(did('slip_batches', 'select').map(call => String(call.args[0]).includes('handed_count'))).toEqual([false, false])
    on(); db.calls.length = 0; db.queue.push({ data: [] }, { data: [] })
    await listBatches(12); await unackedBatches()
    expect(did('slip_batches', 'select').map(call => String(call.args[0]).endsWith(',handed_at,handed_count,hands,paper,left_out'))).toEqual([true, true])
  })
})
