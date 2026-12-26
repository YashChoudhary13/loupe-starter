import { describe, expect, it, vi } from 'vitest'
import type { AlertInput } from '@/lib/flow/types'
import type { PrinterLine, RelayJob } from '@/lib/print-relay/client'
import type { PaperBatch } from '@/lib/slips/store'
import type { AgentJob, Hand, Paper } from '@/lib/slips/types'

/** D239: what the printer said of a batch the office PC's print agent got as PDFs. Its Windows jobs are named by their file,
 * `…\documents\<relay job id>.pdf`; the relay says what the agent did; only the printer's word means paper. */
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { paperWatch: true, printRelayUrl: 'https://r', printRelayToken: 't' } }))
import { AGENT_HAND, AUTO_TRIES, mayReprint, missingAfter, reconcilePaper, takeBack, WINDOW_S, type AgentWord, type PaperDeps, type WatchRead } from '@/lib/slips/paper-watch'
import { RelayError } from '@/lib/print-relay/client'

const BATCH = '7bd652e5-ca86-42ea-85c1-24017d50dde4', ONE = '0a000000-0000-4000-8000-000000000001', TWO = '0a000000-0000-4000-8000-000000000002'
const T = Date.parse('2026-12-24T05:00:00Z') / 1000, iso = (at: number) => new Date(at * 1000).toISOString()
const hand = (n: number, at = T): Hand => ({ id: `${AGENT_HAND}${n}`, at: iso(at), office: true, blind: false })
const relay = (id: string, status: string, changes: Partial<RelayJob> = {}): RelayJob => ({ id, status, message: '', pages: 4, expect_pages: 4, ambiguous: 0, expired: 0, retrying: false, ...changes })
const line = (id: string, outcome: string, changes: Partial<PrinterLine> = {}): PrinterLine => ({ key: `2026-12-24 05:00:05.000000+00:00#${id.slice(-1)}`, job: Number(id.slice(-1)), document: `C:\\ProgramData\\QimatiPrint\\documents\\${id}.pdf`, pages: 4, printed: outcome === 'printed' ? 4 : 0, statuses: [], last: [], outcome, by: 'windows log', seconds: 9, at: '2026-12-24T10:30:14+0530', seen: T + 14, ...changes })

/** One batch with its relay jobs; `later(seconds)` moves the clock, the watcher speaking all along. */
function world(jobs: AgentJob[]) {
  const batch: PaperBatch = { id: BATCH, printed_by: 'Loupe auto print', printed_at: iso(T - 5), order_count: 4 * jobs.length, handed_at: iso(T), handed_count: 1, hands: [hand(1)], paper: null, pages: jobs.flatMap(job => job.orders).map(order_number => ({ order_number })) }
  const w = { batch, now: T + 20, lines: [] as PrinterLine[], relay: new Map<string, RelayJob | null | undefined>(), watcher: null as number | null, down: false, confirmed: [] as string[], stopped: [] as string[], alerts: [] as AlertInput[] }
  const deps: PaperDeps = {
    pending: async () => (w.confirmed.length ? [] : [{ ...structuredClone(batch), agent: jobs.map((job): AgentWord => ({ ...job, relay: w.down ? undefined : w.relay.get(job.id) })) }]),
    read: async (since): Promise<WatchRead> => { if (w.down) throw new Error('down'); return { watch_seen: w.watcher ?? w.now, jobs: w.lines.filter(item => item.seen > since) } },
    save: async (_, paper) => { batch.paper = structuredClone(paper); return true },
    confirm: async id => { w.confirmed.push(id); return true },
    stop: async id => { w.stopped.push(id) }, alert: async input => { w.alerts.push(input) }, now: () => new Date(w.now * 1000),
  }
  const settle = async (seconds = 0): Promise<Paper> => { w.now += seconds; return (await reconcilePaper(deps)).papers.get(BATCH)! }
  /** As `slip_hand` does it for a retry: the same jobs, a new hand-off. */
  const retry = () => { batch.handed_count++; batch.hands = [...batch.hands, hand(batch.handed_count, w.now)]; const { first, done, alerted } = batch.paper!; batch.paper = { ...(first ? { first } : {}), ...(done ? { done } : {}), ...(alerted ? { alerted } : {}) } as Paper }
  return { w, settle, retry }
}
const job = (id: string, orders: number[]): AgentJob => ({ id, pages: 4, orders, sent: true })

describe('a batch at the office print agent', () => {
  it('Sent to printer is not paper: only the printer\'s word on the job\'s own file is', async () => {
    const { w, settle } = world([job(ONE, [6101, 6102])])
    w.relay.set(ONE, relay(ONE, 'Queued'))
    expect((await settle()).state).toBe('waiting')
    w.relay.set(ONE, relay(ONE, 'Sent to printer'))
    expect(await settle(10)).toMatchObject({ state: 'printing', note: '4 slips at the printer.' })
    expect(w.confirmed).toEqual([])
    w.lines = [line(TWO, 'printed')] // another job's file
    expect((await settle(5)).state).toBe('printing')
    w.lines = [line(ONE, 'printed')]
    expect(await settle(5)).toMatchObject({ state: 'printed', note: '4 slips came out of the printer.' })
    expect(w.confirmed).toEqual([BATCH])
  })
  it('a split batch is on paper only when every part is, however far apart they print', async () => {
    const { w, settle } = world([job(ONE, [6101]), job(TWO, [6102])])
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.relay.set(TWO, relay(TWO, 'Queued'))
    w.lines = [line(ONE, 'printed')]
    expect((await settle()).state).toBe('waiting')
    expect(w.confirmed).toEqual([])
    w.lines = [] // the first part's line has left the relay's half hour
    w.relay.set(TWO, relay(TWO, 'Sent to printer'))
    expect((await settle(WINDOW_S)).state).toBe('printing')
    w.lines = [line(TWO, 'printed', { seen: w.now })]
    expect((await settle(5)).state).toBe('printed')
    expect(w.confirmed).toEqual([BATCH])
  })
  it('Failed and nothing reached Windows: may print again; a retry keeps the job id, so the first try\'s line no longer counts', async () => {
    const { w, settle, retry } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Failed', { message: 'Printer offline' }))
    w.lines = [line(ONE, 'failed')]
    // the agent says nothing reached Windows, the printer saw a job: never by itself
    expect((await settle()).state).toBe('unchecked')
    w.lines = [] // its line left the relay's half hour: Loupe still knows Windows had it
    expect(await settle(5)).toMatchObject({ state: 'unchecked' })
    const clean = world([job(ONE, [6101])])
    clean.w.relay.set(ONE, relay(ONE, 'Failed', { message: 'Printer offline' }))
    expect(await clean.settle(5)).toMatchObject({ state: 'failed', again: [ONE], note: expect.stringContaining('by itself once the printer is ready') })
    w.lines = [line(ONE, 'failed')]
    retry(); w.relay.set(ONE, relay(ONE, 'Failed', { retrying: true }))
    expect((await settle(5)).state).toBe('waiting')
    w.relay.set(ONE, relay(ONE, 'Sent to printer'))
    expect((await settle(5)).state).toBe('printing')
    w.lines = [line(ONE, 'failed'), line(ONE, 'printed', { key: '2026-12-24 05:09:00.000000+00:00#9', seen: w.now })]
    expect((await settle(5)).state).toBe('printed')
  })
  it('stops after three retries and tells the owner once', async () => {
    const { w, settle, retry } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Failed'))
    for (let i = 0; i < AUTO_TRIES; i++) { expect((await settle(5)).note).toContain('by itself'); retry() }
    expect(await settle(5)).toMatchObject({ state: 'failed', note: expect.stringContaining('so Loupe stops') })
    await settle(5)
    expect(w.alerts.map(alert => alert.key)).toEqual([`tries:${BATCH}`])
  })
  it('a power cut (ambiguous): never again by itself, a person decides', async () => {
    const { w, settle } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Failed', { ambiguous: 1, message: 'The PC stopped while printing.' }))
    const paper = await settle()
    expect(paper).toMatchObject({ state: 'unchecked', note: expect.stringContaining('may have come out') })
    expect(mayReprint({ ...w.batch, paper }, true)).toBe(false)
  })
  it('a page count the desktop does not agree with, a refused PDF, an expired one: a person decides', async () => {
    for (const failed of [relay(ONE, 'Failed', { pages: 5, message: 'Not printed: the document has 4 pages, the desktop counted 5.' }), relay(ONE, 'Failed', { pages: 0, message: 'Scripts are not allowed.' }), relay(ONE, 'Failed', { expired: 1, message: 'Document expired after 24 hours.' })]) {
      const { w, settle } = world([job(ONE, [6101])])
      w.relay.set(ONE, failed)
      expect(await settle()).toMatchObject({ state: 'unchecked', note: expect.stringContaining(failed.message.replace(/\.$/, '')) })
    }
  })
  it('sent, and no word from the printer past the window: a person decides, never missing', async () => {
    const { w, settle } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Sent to printer'))
    await settle()
    expect((await settle(missingAfter(4) + 29)).state).toBe('printing')
    expect(await settle(2)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('the printer never said') })
    const off = world([job(ONE, [6101])])
    off.w.relay.set(ONE, relay(ONE, 'Sent to printer')); off.w.watcher = T - 1000
    await off.settle()
    expect(await off.settle(missingAfter(4) + 31)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('Printer watch is off') })
  })
  it('the relay down in the middle: the last word stands and nothing prints again', async () => {
    const { w, settle } = world([job(ONE, [6101]), { id: TWO, pages: 4, orders: [6102] }])
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.relay.set(TWO, null)
    w.lines = [line(ONE, 'printed')]
    expect((await settle()).state).toBe('waiting')
    w.down = true
    const paper = await settle(60)
    expect(paper.state).toBe('waiting'); expect(mayReprint({ ...w.batch, paper }, false)).toBe(false)
  })
  it('the office PC stops while preparing a job and says no more: after 15 minutes a person decides', async () => {
    const { w, settle } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Preparing'))
    expect((await settle()).state).toBe('printing'); expect((await settle(14 * 60)).state).toBe('printing')
    expect(await settle(61)).toMatchObject({ state: 'unchecked', note: expect.stringContaining('went quiet') })
  })
  it('a browser\'s earlier print of the batch comes out late: on paper, and the agent\'s copy is stopped', async () => {
    const { w, settle } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Queued')); w.lines = [line(ONE, 'printed', { document: `Qimati slips ${BATCH}` })]
    expect((await settle()).state).toBe('printed'); expect(w.confirmed).toEqual([BATCH]); expect(w.stopped).toEqual([BATCH])
  })
  it('printed from a browser after the agent had it, and the agent\'s PDFs come out: on paper, never handed out again', async () => {
    const { w, settle } = world([job(ONE, [6101]), job(TWO, [6102])])
    w.batch.hands = [...w.batch.hands, { id: 'page', at: iso(T + 10), office: true, blind: false }]; w.batch.handed_count = 2
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.relay.set(TWO, relay(TWO, 'Sent to printer'))
    w.lines = [line(ONE, 'printed')]; expect((await settle()).state).toBe('waiting')
    w.lines = [line(ONE, 'printed'), line(TWO, 'printed')]; expect((await settle(5)).state).toBe('printed'); expect(w.confirmed).toEqual([BATCH])
  })
  it('what is on paper stays known after a browser prints the rest', async () => {
    const { w, settle } = world([job(ONE, [6101]), job(TWO, [6102])])
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.relay.set(TWO, relay(TWO, 'Failed', { ambiguous: 1 })); w.lines = [line(ONE, 'printed')]
    expect(await settle()).toMatchObject({ state: 'unchecked', done: [ONE], note: expect.stringContaining('Print now leaves them out') })
    w.batch.hands = [...w.batch.hands, { id: 'page', at: iso(w.now), office: true, blind: false }]; w.batch.handed_count = 2
    w.lines = []; expect(await settle(5)).toMatchObject({ state: 'waiting', done: [ONE] })
  })
  it('stuck: the printer\'s own trouble is named', async () => {
    const { w, settle } = world([job(ONE, [6101])])
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.lines = [line(ONE, 'stuck', { last: ['paper out'] })]
    expect(await settle()).toMatchObject({ state: 'stuck', note: expect.stringContaining('paper out') })
  })
})

describe('taking a batch back from the office print agent', () => {
  const words = (statuses: (RelayJob | null)[]): AgentWord[] => statuses.map((item, index) => ({ ...job(index ? TWO : ONE, [6101 + index]), ...(item ? {} : { sent: undefined }), relay: item }))
  it('nothing started: every job is stopped, and one the relay never got is noted as stopped', async () => {
    const saved: AgentJob[][] = [], stopped: string[] = [], jobs = words([relay(ONE, 'Queued'), null])
    const cancel = async (id: string) => { if (id === TWO) throw new RelayError('Job not found.', 404); stopped.push(id) }
    expect(await takeBack(jobs, [], true, cancel, async next => { saved.push(next) })).toBeNull()
    expect(stopped).toEqual([ONE]); expect(saved.at(-1)!.map(item => item.back)).toEqual([true, true])
    const { w, settle } = world([{ ...jobs[1]!, back: true }])
    w.relay.set(TWO, null)
    const paper = await settle()
    expect(paper.state).toBe('cancelled'); expect(mayReprint({ ...w.batch, paper }, true)).toBe(true)
  })
  it('one the desktop has started is refused; when a person already had to decide, it is not', async () => {
    const cancel = async () => { throw new RelayError('This job is at the printer already.', 409) }
    expect(await takeBack(words([relay(ONE, 'Preparing')]), [], true, cancel, async () => undefined)).toContain('at the printer')
    expect(await takeBack(words([relay(ONE, 'Failed', { ambiguous: 1 })]), [], false, cancel, async () => undefined)).toBeNull()
  })
  it('one part started, the other still waiting: refused before anything is stopped, so no part is left behind', async () => {
    const stopped: string[] = []
    expect(await takeBack(words([relay(ONE, 'Sent to printer'), relay(TWO, 'Queued')]), [], true, async id => { stopped.push(id) }, async () => undefined)).toContain('at the printer')
    expect(stopped).toEqual([])
  })
  it('taken back, but the office PC had started: the printer is waited for, never "press Print now"', async () => {
    const { w, settle } = world([{ ...job(ONE, [6101]), back: true }])
    w.relay.set(ONE, relay(ONE, 'Sent to printer')); expect((await settle()).state).toBe('printing')
    w.relay.set(ONE, relay(ONE, 'Failed')); expect(await settle(5)).toMatchObject({ state: 'cancelled' }) // nor tried again behind the person's back
  })
  it('the relay not answering refuses, or the copy waiting there would print too', async () => {
    await expect(takeBack(words([relay(ONE, 'Queued')]), [], true, async () => { throw new RelayError('The office print relay did not answer.', 502) }, async () => undefined)).rejects.toThrow('did not answer')
  })
  it('a part that printed before the rest was taken back: never the whole batch again by itself', async () => {
    const { w, settle } = world([job(ONE, [6101]), job(TWO, [6102])])
    w.lines = [line(ONE, 'printed')]; w.relay.set(ONE, relay(ONE, 'Sent to printer')); w.relay.set(TWO, relay(TWO, 'Cancelled'))
    expect(await settle()).toMatchObject({ state: 'unchecked', note: expect.stringContaining('Part 2 of 2') })
  })
})
