import { AGENT_ACTOR, runAgentPrint, type AgentPrintDeps, type DuePaper, type Notes } from '@/lib/slips/agent-print'
import { RelayError, type AgentStatus, type PcWord, type PrinterLine, type RelayJob } from '@/lib/print-relay/client'
import { firstSlips } from '@/lib/slips/auto'
import { AGENT_HAND, agentHand, everAgent, mayReprint, reconcilePaper, takeBack, type AgentWord, type PaperDeps } from '@/lib/slips/paper-watch'
import { slipPdfs, forPdf, type MakePdf } from '@/lib/slips/pdf'
import { NothingToPrint, printSlips, select } from '@/lib/slips/print'
import type { SlipDocument } from '@/lib/slips/render'
import type { PaperBatch } from '@/lib/slips/store'
import type { AgentJob, Hand } from '@/lib/slips/types'
import type { SlipOrder } from '@/lib/slips/types'
import { printWorld } from './print-world'

/**
 * D239: the timed job with Loupe's own printing (`printSlips`, the PDF split, the paper watch) against a pretend relay that
 * keeps the real one's contract (`relay/app.py`: one job per id, submitted only when the desktop counts the same pages) and a
 * pretend office PC. Nothing prints and nothing is booked: the couriers are the print world's fakes.
 */
export function agentWorld(orders: SlipOrder[], options: { long?: Record<number, number>; active?: boolean; bufferMin?: number } = {}) {
  const print = printWorld({ open: orders })
  const word: PcWord = { on: true, by: 'clock', ready: true, paused: false, age: 3 }
  type Job = RelayJob & { uploader?: string }
  const s = {
    active: options.active ?? true, silent: false, relayDown: false, notes: {} as Notes, statuses: [] as AgentStatus[], jobs: new Map<string, Job>(), sentIds: [] as string[],
    /** What the next sends do: 'lost' = the relay took it but its answer never came; 'gone' = it never arrived; a number = refused so. */
    sendFaults: [] as ('lost' | 'gone' | number | null)[], agentCounts: null as number | null, windows: [] as string[], lines: [] as PrinterLine[],
    batches: new Map<string, { hands: Hand[]; paper: PaperBatch['paper']; acked: boolean; document?: SlipDocument }>(), stored: new Map<string, AgentJob[]>(), storedAtSend: [] as boolean[],
    lock: null as string | null, due: [] as DuePaper[], claims: [] as string[], alerts: [] as string[], prints: 0, onPrint: null as (() => Promise<void> | void) | null,
  }
  let ids = 0
  const now = () => new Date(print.state.now)
  const down = () => { if (s.relayDown) throw new RelayError('The office print relay did not answer.', 502) }
  const make: MakePdf = async html => ({ body: new Uint8Array([1]), pages: [...forPdf(html).matchAll(/pdfmark>\[\[Qimati(\d+)\]\]/g)].flatMap(found => [`[[Qimati${found[1]}]]`, ...Array.from({ length: (options.long?.[Number(found[1])] ?? 1) - 1 }, () => 'more')]) })
  const jobWord = (id: string): RelayJob | null | undefined => (s.relayDown ? undefined : s.jobs.has(id) ? { ...s.jobs.get(id)! } : null)
  const paperBatch = (id: string): PaperBatch => { const b = s.batches.get(id)!, made = print.state.batches.find(item => item.id === id)!; return { id, printed_by: made.by, printed_at: now().toISOString(), order_count: made.count, handed_at: b.hands.at(-1)?.at ?? null, handed_count: b.hands.length, hands: b.hands, paper: b.paper, pages: [] } }
  const words = (id: string): AgentWord[] => (s.stored.get(id) ?? []).map(job => ({ ...job, relay: jobWord(job.id) }))
  const paperDeps: PaperDeps = {
    pending: async () => [...s.batches].filter(([, b]) => !b.acked && b.hands.length).map(([id]) => { const batch = paperBatch(id); return everAgent(batch) ? { ...batch, agent: words(id) } : batch }),
    read: async since => { down(); return { watch_seen: now().getTime() / 1000, jobs: s.lines.filter(line => line.seen > since) } },
    save: async (batch, paper) => { s.batches.get(batch.id)!.paper = structuredClone(paper); return true },
    confirm: async id => { s.batches.get(id)!.acked = true; return true },
    alert: async input => { s.alerts.push(input.key) }, now,
  }
  const cancel = async (id: string) => {
    down(); const job = s.jobs.get(id)
    if (!job) throw new RelayError('Job not found.', 404)
    if (job.ambiguous || job.status === 'Preparing' || job.status === 'Sent to printer') throw new RelayError('This job is at the printer already.', 409)
    job.status = 'Cancelled'
  }
  const saveJobs = async (id: string, jobs: readonly AgentJob[]) => { s.stored.set(id, structuredClone([...jobs])) }
  const deps = (): AgentPrintDeps => ({
    active: s.active, now, newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    load: async () => structuredClone(s.notes), save: async notes => { s.notes = structuredClone(notes) },
    lock: async token => { if (s.lock && s.lock !== token) return false; s.lock = token; return true }, unlock: async token => { if (s.lock === token) s.lock = null },
    report: async status => { down(); s.statuses.push(structuredClone(status)); return s.silent ? null : { ...word } },
    settle: () => reconcilePaper(paperDeps),
    takeBack: (batch, paper) => takeBack(batch.agent ?? [], paper.done ?? [], true, cancel, jobs => saveJobs(batch.id, jobs)),
    saveJobs,
    hand: async id => { const b = s.batches.get(id)!; if (b.acked) return null; b.hands = [...b.hands, { id: `${AGENT_HAND}${++ids}`, at: now().toISOString(), office: true, blind: false }]; const { first, done, alerted } = b.paper ?? {}; b.paper = b.paper ? ({ ...(first ? { first } : {}), ...(done ? { done } : {}), ...(alerted ? { alerted } : {}) } as PaperBatch['paper']) : null; return b.hands.length },
    send: async (job, _body, filename) => {
      // The id must be stored before anything leaves Loupe.
      s.storedAtSend.push([...s.stored.values()].some(jobs => jobs.some(item => item.id === job.id)) || Object.values(s.notes.papers ?? {}).some(paper => paper.id === job.id))
      down(); s.sentIds.push(job.id)
      const fault = s.sendFaults.shift() ?? null
      if (typeof fault === 'number') throw new RelayError('Refused.', fault)
      if (fault === 'gone') throw new RelayError('The office print relay did not answer.', 502)
      if (!s.jobs.has(job.id)) s.jobs.set(job.id, { id: job.id, status: 'Validating', message: filename, pages: null, expect_pages: job.pages, ambiguous: 0, expired: 0, retrying: false })
      if (fault === 'lost') throw new RelayError('The office print relay did not answer.', 502)
    },
    ask: async id => jobWord(id),
    retry: async id => { down(); s.jobs.get(id)!.retrying = true },
    unhanded: async alive => { adopt(); return [...s.batches].filter(([id, b]) => !b.acked && settled(id) && !agentHand(paperBatch(id)) && mayReprint(paperBatch(id), alive)).map(([id]) => id) },
    again: async id => { const b = s.batches.get(id)!; return b.acked || !b.document ? { refused: '' } : { document: structuredClone(b.document) } },
    waiting: async () => {
      const selection = await select(print.deps, null), at = now().getTime(), due = [...print.state.pages.values()].filter(page => page.state === 'queued' || (page.state === 'red' && !!page.next_try_at && Date.parse(page.next_try_at) <= at) || (page.state === 'working' && Date.parse(page.claimed_at ?? '') < at - 5 * 60_000)).length // `duePageCount`
      return { waiting: selection.rows.length + due, ready: firstSlips(selection.rows, options.bufferMin ?? 0, now()).ready.length + due }
    },
    print: async () => {
      s.prints++
      await s.onPrint?.()
      const made = await printSlips(AGENT_ACTOR, null, { ...print.deps, paperWatch: true, ...(options.bufferMin ? { autoBufferMin: options.bufferMin } : {}) }).catch(cause => { if (cause instanceof NothingToPrint) return null; throw cause })
      if (made?.batchId && made.printed) keep(made.batchId, { rows: made.rows, orders: made.orders, title: 't', printedBy: AGENT_ACTOR, printedAt: made.printedAt, backHref: '' })
      return made
    },
    pdfs: document => slipPdfs(document, make),
    paperPdf: async () => ({ body: new Uint8Array([1]), pages: 1 }),
    duePapers: async () => s.due,
  })
  /** `unackedBatches`: two minutes after its request finished (here: finished), or 10 minutes after it was made when a restart stopped the request. */
  const settled = (id: string) => { const made = print.state.batches.find(item => item.id === id)!; return made.finished || (made.at ?? 0) <= now().getTime() - 10 * 60_000 }
  /** A batch whose request a restart stopped: what it printed is in the store, so `reprintBatch` makes its document from there. */
  const adopt = () => {
    for (const { id } of print.state.batches) {
      const pages = [...print.state.pages.values()].filter(page => page.batch_id === id && page.state === 'printed')
      if (s.batches.has(id) || !pages.length || !settled(id)) continue
      const rows = pages.map(page => ({ ...print.state.rows.get(page.order_id)!, page: { kind: page.kind, detail: page.detail, firstPrinted: null, number: page.booked_number } }))
      keep(id, { rows, orders: print.state.open.filter(order => rows.some(row => row.order_id === order.id)), title: 't', printedBy: AGENT_ACTOR, printedAt: now().toISOString(), backHref: '' } as SlipDocument)
    }
  }
  function keep(id: string, document: SlipDocument) { s.batches.set(id, { hands: [], paper: null, acked: false, document }) }

  /** The office PC: opens each new PDF, counts its pages, and (contract) the relay submits only an equal count. `take`: it
   * also gives the queued jobs to Windows. */
  const office = ({ take = true } = {}) => {
    for (const job of s.jobs.values()) {
      if (job.retrying) { job.retrying = false; job.status = 'Queued' }
      if (job.status === 'Validating') {
        job.pages = s.agentCounts ?? job.expect_pages!
        if (job.pages === job.expect_pages) job.status = 'Queued'
        else { job.status = 'Failed'; job.message = `Not printed: ${job.expect_pages} pages expected, the desktop counted ${job.pages}.` }
      }
      if (take && job.status === 'Queued') { job.status = 'Sent to printer'; s.windows.push(job.id) }
    }
  }
  /** The Brother: every job Windows has comes out, and the watcher says so. */
  const paper = () => { for (const id of s.windows) if (!s.lines.some(line => line.document.includes(id))) s.lines.push({ key: `k#${id}`, job: s.lines.length + 1, document: `C:\\ProgramData\\QimatiPrint\\documents\\${id}.pdf`, pages: 1, printed: 1, statuses: [], last: [], outcome: 'printed', by: 'windows log', seconds: 9, at: '', seen: now().getTime() / 1000 }) }
  const run = (minutes = 0) => { print.advance(minutes * 60_000); return runAgentPrint(deps()) }
  return { print, s, word, run, paperDeps, office, paper, deps, keep, last: () => s.statuses.at(-1)!, jobs: () => [...s.jobs.values()], batch: () => [...s.batches.values()][0]! }
}
