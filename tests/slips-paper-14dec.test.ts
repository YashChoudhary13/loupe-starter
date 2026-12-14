import { describe, expect, it, vi } from 'vitest'
import type { PrinterLine } from '@/lib/print-relay/client'
import type { AlertInput } from '@/lib/flow/types'
import type { Hand, Paper, SlipBatchRow } from '@/lib/slips/types'
import { order, printWorld } from './helpers/print-world'
// D212: the third review's whole-flow test of the 14 Dec 2026 case, kept in the suite (lead, review 3).
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop' } } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({}) }))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async () => 'raised' }))
vi.mock('@/lib/env', () => ({ serverEnv: { paperWatch: true, printRelayUrl: 'https://r', printRelayToken: 't', delhiveryPhones: '', delhiveryApiKey: '' } }))
import { confirmPaper, jobName, mayReprint, paperAnswer, reconcilePaper, type ConfirmDeps, type PaperDeps, type WatchRead } from '@/lib/slips/paper-watch'
import { PENDING_MARK } from '@/lib/slips/store'
import { printer, type PrinterIO } from '@/components/slips/printer'

const realPrintSlips: typeof import('@/lib/slips/print').printSlips = (...args) => vi.importActual<typeof import('@/lib/slips/print')>('@/lib/slips/print').then(actual => actual.printSlips(...args))
const HANDED = '2026-12-14T11:01:00Z'
const t = (iso: string, s = 0) => Date.parse(iso) / 1000 + s
const line = (outcome: string, c: Partial<PrinterLine> = {}): PrinterLine => ({ key: 'q#31', job: 31, document: 'x', pages: 16, printed: 0, statuses: [], last: [], outcome, by: 'queue', seconds: 1, at: '', seen: t(HANDED, 30), ...c })

// ---------------------------------------------------------------------------------------------------------------------
// The 14 Dec 2026 case end to end, switch on. 91 slips in two requests (75, then 16); the second job never reaches the
// Windows queue; the watcher is alive throughout. Server pieces are the library functions the routes call, on a model of
// slip_batches that does what slip_hand and slip_confirm do; Shopify, couriers and slip rows are the pipeline's printWorld.
describe('the 14 Dec case end to end', () => {
  type DbBatch = { id: string; printed_by: string; printed_at: string; order_count: number; handed_at: string | null; handed_count: number; hands: Hand[]; paper: Paper | null; left_out: string[]; acked_at: string | null }
  function rig() {
    const people = Array.from({ length: 91 }, (_, i) => order(6001 + i))
    const w = printWorld({ open: people.slice(0, 75) })
    w.deps.paperWatch = true
    const clock = { now: Date.parse('2026-12-14T09:00:00Z') }, sec = () => clock.now / 1000
    const db = new Map<string, DbBatch>(), alerts: AlertInput[] = [], jobs: { batch: string; at: number; key: string }[] = []
    let reaches: (batch: string, n: number) => boolean = () => true, prints = 0
    const read = (): WatchRead => ({ watch_seen: sec() - 10, jobs: jobs.filter(j => sec() >= j.at + 20).map(j => line(sec() >= j.at + 60 ? 'printed' : 'printing', { key: j.key, document: jobName(j.batch), seen: sec() >= j.at + 60 ? j.at + 60 : j.at + 20, printed: sec() >= j.at + 60 ? 16 : 0 })) })
    const pages = (id: string) => [...w.state.pages.values()].filter(p => p.batch_id === id && p.state === 'printed').map(p => ({ ...p, booked_number: p.booked_number ?? null }))
    const asRow = (b: DbBatch) => ({ ...structuredClone(b), from_number: null, rows: [], pages: pages(b.id) }) as unknown as SlipBatchRow
    const confirmDeps: ConfirmDeps = {
      claim: async (id, orderIds) => { const b = db.get(id)!; if (b.acked_at) return false; b.acked_at = new Date(clock.now).toISOString(); for (const o of orderIds) { const r = w.state.rows.get(o)!; if (!['marked', 'already'].includes(r.progress)) Object.assign(r, { progress: 'failed', progress_error: PENDING_MARK }) } return true },
      load: async id => asRow(db.get(id)!), rows: w.store.rows, readOrders: w.deps.readOrders, reportProgress: w.deps.reportProgress, setProgress: w.store.setProgress,
      clearPending: async ids => { for (const o of ids) { const r = w.state.rows.get(o)!; if (r.progress === 'failed' && r.progress_error === PENDING_MARK) Object.assign(r, { progress: 'not_needed', progress_error: null }) } }, record: w.store.record,
    }
    const deps: PaperDeps = {
      pending: async id => [...db.values()].filter(b => !b.acked_at && b.order_count > 0 && (!id || b.id === id)).map(b => ({ ...structuredClone(b), pages: pages(b.id).map(p => ({ order_number: p.order_number })) })),
      read: async () => read(), save: async (b, p) => { const s = db.get(b.id)!; if (s.acked_at || s.handed_count !== b.handed_count) return false; s.paper = structuredClone(p); return true },
      confirm: (id, by, event, detail) => confirmPaper(id, by, event, detail, confirmDeps), alert: async a => { alerts.push(a) }, now: () => new Date(clock.now),
    }
    const doc = (id: string, left: number) => new Response(`<html>${id}</html>`, { headers: { 'x-loupe-batch': id, 'x-loupe-left': String(left) } })
    let requests = 0
    const server = async (path: string, init?: RequestInit): Promise<Response> => {
      const h = new Headers(init?.headers)
      if (path === '/api/slips' && init?.method === 'POST') {
        if (requests++ === 1) w.state.open.push(...people.slice(75))
        const outcome = await realPrintSlips('office', null, w.deps)
        const id = outcome.batchId!
        db.set(id, { id, printed_by: 'office', printed_at: new Date(clock.now - 5000).toISOString(), order_count: outcome.printed, handed_at: null, handed_count: 0, hands: [], paper: null, left_out: [], acked_at: null })
        return doc(id, requests === 1 ? 16 : 0)
      }
      const m = /^\/api\/slips\/([^/]+)(\/ack|\/paper)?$/.exec(path)!, id = m[1]!, b = db.get(id)!
      if (m[2] === '/ack') { // slip_hand, idempotent on the id, dated at the hand-off
        if (b.acked_at) return new Response(null, { status: 204 })
        const at = new Date(clock.now - Number(h.get('x-loupe-hand-age'))).toISOString(), hid = h.get('x-loupe-hand')!
        if (!b.hands.some(x => x.id === hid)) { const latest = !b.handed_at || at >= b.handed_at; b.hands.push({ id: hid, at, office: h.get('x-loupe-office') === '1', blind: false }); b.handed_count++; if (latest) { b.handed_at = at; if (b.paper) { const { first, alerted } = b.paper; b.paper = { first, ...(alerted ? { alerted } : {}) } as Paper } } }
        return new Response(null, { status: 202 })
      }
      if (m[2] === '/paper') return Response.json(await paperAnswer(id, deps, async x => asRow(db.get(x)!)))
      // GET /api/slips/<batch>: settled first; the office PC's own reprint only with the server's leave
      const alive = (await reconcilePaper(deps, id)).alive, now = db.get(id)!
      if (h.get('x-loupe-auto') === '1' && (now.acked_at || !mayReprint(now, alive))) return new Response('Not printed again', { status: 409 })
      return doc(id, 0)
    }
    const io: PrinterIO = {
      fetch: async (path, init) => { clock.now += 200; return server(path, init) },
      printDocument: async (_html, handed, name) => { handed?.(); const id = name!.replace('Qimati slips ', ''); if (reaches(id, prints++)) jobs.push({ batch: id, at: clock.now / 1000, key: `q#${prints}` }) },
      stage: () => {}, note: () => {}, left: () => {}, refresh: () => {}, sleep: async ms => { clock.now += ms }, unrecorded: () => {}, timer: () => () => {}, now: () => clock.now, office: true,
    }
    return { w, db, clock, alerts, jobs, deps, page: printer(io), setReaches: (f: (batch: string, n: number) => boolean) => { reaches = f }, marked: (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => w.state.reported.includes(`fo${from + i}`)) }
  }

  it('the page: first batch confirmed by its printed line, second missing, printed again with the server\'s leave, confirmed', async () => {
    const r = rig()
    let second = ''
    r.setReaches((id, n) => { if (n === 1) second = id; return n !== 1 }) // the second job (the 16) never reaches the queue
    const seenBeforePrinted: boolean[] = []
    const origRead = r.deps.read
    r.deps.read = async since => { const x = await origRead(since); if (x.jobs.some(j => j.outcome === 'printing') && !x.jobs.some(j => j.outcome === 'printed')) seenBeforePrinted.push(r.marked(6001, 6075).some(Boolean)); return x }
    await r.page.read({ batches: [], fresh: true }, '')
    const [b1, b2] = [...r.db.values()]
    expect([b1!.order_count, b2!.order_count]).toEqual([75, 16]); expect(b2!.id).toBe(second)
    expect(seenBeforePrinted.length).toBeGreaterThan(0); expect(seenBeforePrinted.every(x => x === false)).toBe(true) // nothing marked while only printing
    expect(b1!.acked_at).not.toBeNull(); expect(r.marked(6001, 6075).every(Boolean)).toBe(true)
    expect(b2!.acked_at).toBeNull(); expect(b2!.paper?.state).toBe('missing'); expect(r.marked(6076, 6091).some(Boolean)).toBe(false)
    expect(mayReprint(b2!, true)).toBe(true)
    // the page's own refresh, then the next scheduled read (3 minutes on) lists the second batch
    r.clock.now += 180_000
    await r.page.read(null, ''); await r.page.read({ batches: [b2!.id], fresh: false }, '')
    expect(b2!.handed_count).toBe(2); expect(b2!.acked_at).not.toBeNull(); expect(r.marked(6076, 6091).every(Boolean)).toBe(true)
    expect(r.jobs.filter(j => j.batch === b2!.id)).toHaveLength(1) // one job on paper for the second batch
  })

  it('the page froze after the second hand-off: the 3-minute timed job settles it and the owner hears at 15 minutes', async () => {
    const r = rig()
    // the first request on paper as above; then the second hand-off lands and the page never asks again
    r.setReaches((_id, n) => n !== 1)
    await r.page.printFrom('/api/slips', { method: 'POST' }) // request 1 printed and confirmed through the page's wait
    const [b1] = [...r.db.values()]
    expect(b1!.acked_at).not.toBeNull()
    // request 2, handed, then frozen: no more polls (the ack is posted by hand here)
    r.w.state.open.push(...Array.from({ length: 16 }, (_, i) => order(6076 + i)))
    const out = await realPrintSlips('office', null, r.w.deps)
    const id = out.batchId!
    r.db.set(id, { id, printed_by: 'office', printed_at: new Date(r.clock.now - 5000).toISOString(), order_count: out.printed, handed_at: new Date(r.clock.now).toISOString(), handed_count: 1, hands: [{ id: 'hx', at: new Date(r.clock.now).toISOString(), office: true, blind: false }], paper: null, left_out: [], acked_at: null })
    const states: string[] = []
    for (let tick = 1; tick <= 6; tick++) { r.clock.now += 180_000; await reconcilePaper(r.deps); states.push(r.db.get(id)!.paper?.state ?? 'none') }
    expect(states).toEqual(['waiting', 'missing', 'missing', 'missing', 'missing', 'missing'])
    expect(r.alerts.filter(a => a.key === `age:${id}:1`)).toHaveLength(1)
    expect(r.marked(6076, 6091).some(Boolean)).toBe(false)
  })
})
