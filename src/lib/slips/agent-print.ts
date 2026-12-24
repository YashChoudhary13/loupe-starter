import 'server-only'
import { RelayError, type AgentStatus, type PcWord } from '@/lib/print-relay/client'
import { AUTO_EVERY_MS } from './auto'
import type { PdfPart } from './pdf'
import { agentHand, AUTO_TRIES, NOT_ON_PAPER_ALERT_S, retryable, takenBack, type AgentWord } from './paper-watch'
import type { PrintOutcome } from './print'
import type { SlipDocument } from './render'
import type { PaperBatch } from './store'
import type { AgentJob, Paper } from './types'

/**
 * D239: the timed job that prints new slips through the office PC's print agent, in place of the ?auto page's three-minute
 * read. Every minute: tell the relay Loupe is alive and hear the PC's switch, settle what the printer said, finish what is
 * on its way; every three minutes: look for new work and print it with the page's own code. One run at a time. Every I/O
 * is behind `AgentPrintDeps`, so the tests run it with a pretend relay.
 */
export const AGENT_ACTOR = 'Loupe auto print'
/** The PC posts its word every 5 seconds: older than this, it may be off, and nothing new is begun or booked. */
export const WORD_MAX_S = 30
const READ_EVERY_MS = AUTO_EVERY_MS - 10_000 // a minute's run that starts a few seconds early still counts as the third
const PAPER_TROUBLE_MS = 30 * 60_000
const there = (word: PcWord | null): word is PcWord => !!word && word.age <= WORD_MAX_S && word.ready && !word.paused
/** A new batch, asked right before a courier is booked. The PC keeps the clock (off after 4:30 pm unless somebody clicks), so
 * Loupe's own 4:30 pm stop is not asked here. */
export const mayStart = (word: PcWord | null): boolean => there(word) && word.on
/** The hold list, and slips already made: the switch goes off by itself at 4:30 pm and must not stop them; a person's off does. */
export const mayFinish = (word: PcWord | null): boolean => there(word) && (word.on || word.by !== 'person')

/** A paper that is no batch: the hold list or a courier's check. `at`: when it was sent. */
interface LoosePaper extends AgentJob { at: number; tries: number; label: string; done?: true; trouble?: true }
/** The timed job's own notes between runs. */
export interface Notes { looked?: number; left?: number; waiting?: number; last?: AgentStatus['last_batch']; trouble?: string | null; said?: AgentStatus; papers?: Record<string, LoosePaper> }
export interface DuePaper {
  label: string
  /** True: `mayFinish` is enough (the hold list); else as a new batch. */
  finish: boolean
  /** `key`: one paper a day under each, so it is never sent twice. `claim`: the office PC has printed its one copy, said
   * once Windows has it. */
  make(): Promise<{ key: string; html: string; claim(): Promise<unknown> }>
}
export type AgentBatch = PaperBatch & { agent?: AgentWord[] }
export interface AgentPrintDeps {
  /** The server's switch: false = the Chrome window prints. */
  active: boolean
  now(): Date
  newId(): string
  load(): Promise<Notes>
  save(notes: Notes): Promise<void>
  /** One run at a time; the same token renews it. */
  lock(token: string): Promise<boolean>
  unlock(token: string): Promise<void>
  /** Loupe's status to the relay, the PC's word back; null when the PC never spoke. Throws when the relay does not answer. */
  report(status: AgentStatus): Promise<PcWord | null>
  settle(): Promise<{ alive: boolean; papers: Map<string, Paper>; batches: AgentBatch[] }>
  takeBack(batch: AgentBatch, paper: Paper): Promise<unknown>
  saveJobs(batchId: string, jobs: readonly AgentJob[]): Promise<void>
  /** One more hand-off to the agent; null when the batch is on paper already. */
  hand(batchId: string): Promise<number | null>
  send(job: AgentJob, body: Uint8Array, filename: string): Promise<void>
  ask(id: string): Promise<AgentWord['relay']>
  retry(id: string): Promise<void>
  /** Batches no printer ever got, which may print by themselves (`mayReprint`). */
  unhanded(alive: boolean): Promise<string[]>
  /** What of a stored batch is not on paper, again; `kept`: its jobs that are. `refused`: why not now. */
  again(batchId: string): Promise<{ refused: string } | { refused?: undefined; document: SlipDocument; kept?: AgentJob[] }>
  /** Orders and pages waiting, and how many of them may print now (D219 keeps new orders back a few minutes). */
  waiting(): Promise<{ waiting: number; ready: number }>
  /** The page's own print request; null when there was nothing to print. */
  print(): Promise<PrintOutcome | null>
  pdfs(document: SlipDocument): Promise<PdfPart[]>
  paperPdf(html: string): Promise<{ body: Uint8Array; pages: number }>
  duePapers(): Promise<DuePaper[]>
}

const QUIET: AgentStatus = { active: true, state: 'idle', message: '', waiting: 0, last_batch: null }
const words = {
  relay: 'Loupe could not hand slips to the office printer. It tries again by itself.',
  print: 'Loupe could not print the new slips. It tries again by itself; Print slips in Loupe says more.',
  paper: (label: string) => `The ${label} may not have printed. Look at the printer, or print it from Dispatch.`,
}
class TakenOver extends Error {}
const why = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
/** What sending the same PDF again will not change; any other refusal (a sign-in, a pause, a server error) may pass. */
const FINAL = new Set([400, 409, 413, 415, 422])

export async function runAgentPrint(deps: AgentPrintDeps): Promise<Record<string, unknown>> {
  /** The relay not answering stops nothing by itself: no word from the PC, so nothing new begins, and the paper is still settled. */
  const tell = (status: AgentStatus) => deps.report(status).catch(cause => { console.error('agent print: the relay did not take the status:', why(cause)); return null })
  if (!deps.active) {
    // The Chrome window prints: what the desktop has not started is taken back, so the window may print it and it never prints twice.
    await tell({ ...QUIET, active: false })
    const { batches, papers } = await deps.settle()
    for (const batch of batches) {
      const paper = papers.get(batch.id)
      if (paper && agentHand(batch) && (paper.state === 'waiting' || paper.state === 'failed') && batch.agent?.some(job => !takenBack(job))) await deps.takeBack(batch, paper).catch(cause => console.error('agent print: not taken back', batch.id, why(cause)))
    }
    return { via: 'chrome' }
  }
  const notes = await deps.load(), token = deps.newId(), said = (): AgentStatus => ({ ...(notes.said ?? QUIET), waiting: notes.waiting ?? 0, last_batch: notes.last ?? null })
  if (!(await deps.lock(token))) {
    const now = said()
    await tell({ ...now, state: now.state === 'problem' ? 'problem' : 'printing' })
    return { via: 'agent', skipped: 'another run is at work' }
  }
  const did: string[] = []
  /** `undelivered`: slips already made cannot reach the office PC, so no courier is booked for more of them. */
  let trouble: string | null = null, sending = false, undelivered = false
  const renew = async () => { if (!(await deps.lock(token))) throw new TakenOver() }
  const attempt = async (message: string, work: () => Promise<void>) => {
    try { await work() } catch (cause) {
      if (cause instanceof TakenOver) throw cause
      console.error('agent print:', why(cause)); trouble ||= message
    }
  }

  const pdfs = (document: SlipDocument) => deps.pdfs(document).catch(cause => { undelivered = true; throw cause })
  /** One PDF to the relay. An answer that never came is not a refusal: the relay is asked for this very id, and a job it
   * does not have stays unsent for the next minute, under the same id. False: stop here, the parts go in order. */
  const send = async (job: AgentJob, body: Uint8Array, filename: string): Promise<boolean> => {
    try { await deps.send(job, body, filename) } catch (cause) {
      const status = cause instanceof RelayError ? cause.status : 0
      if (FINAL.has(status)) { job.refused = why(cause).slice(0, 120); undelivered = true; return true }
      if (!(await deps.ask(job.id))) { console.error('agent print: not sent yet', job.id, why(cause)); trouble ||= words.relay; undelivered = true; return false }
    }
    job.sent = true
    return true
  }
  const deliver = async (batchId: string, jobs: AgentJob[], bodies: Map<string, Uint8Array>) => {
    for (const [index, job] of jobs.entries()) {
      const body = bodies.get(job.id)
      if (!body) continue
      await renew()
      const on = await send(job, body, `Qimati slips ${batchId}${jobs.length > 1 ? ` part ${index + 1} of ${jobs.length}` : ''}.pdf`)
      await deps.saveJobs(batchId, jobs)
      if (!on) return
      sending = true
    }
  }
  /** A batch's first hand-off to the agent, or what is left of one (`kept`: its jobs on paper). The job ids are stored
   * before anything is sent. */
  const handOver = async (batchId: string, document: SlipDocument, kept: AgentJob[] = []) => {
    const parts = await pdfs(document)
    await renew()
    const made = parts.map((part): AgentJob => ({ id: deps.newId(), pages: part.pages, orders: part.orders })), jobs = [...kept, ...made]
    await deps.saveJobs(batchId, jobs)
    if ((await deps.hand(batchId)) === null) return // somebody holds its paper already
    notes.last = { slips: document.rows.length, at: Math.floor(deps.now().getTime() / 1000) }
    did.push(`${document.rows.length} slips in ${made.length} PDF${made.length === 1 ? '' : 's'}`)
    await deliver(batchId, jobs, new Map(made.map((job, index) => [job.id, parts[index]!.body])))
  }
  /** A batch the agent has: a part the relay never got goes again under its own id; one that certainly never reached
   * Windows is tried again, as a new hand-off, three times at most. */
  const mend = async (batch: AgentBatch, paper: Paper) => {
    const jobs = batch.agent!.map(({ relay, ...job }): AgentJob => ({ ...job, ...(relay ? { sent: true } : {}) }))
    if (batch.agent!.some(takenBack)) return // a person prints it from their own computer
    const missing = new Set(batch.agent!.filter(job => !job.sent && !job.refused && job.relay === null).map(job => job.id))
    if (missing.size) {
      const again = await deps.again(batch.id)
      if (again.refused !== undefined) { trouble ||= again.refused; return }
      const bodies = new Map<string, Uint8Array>(), next: AgentJob[] = []
      for (const job of jobs) {
        if (!missing.has(job.id)) { next.push(job); continue }
        const rows = again.document.rows.filter(row => job.orders.includes(row.order_number))
        if (!rows.length) continue // each of its orders has a newer slip by now
        for (const [index, part] of (await pdfs({ ...again.document, rows })).entries()) {
          const made: AgentJob = { id: index ? deps.newId() : job.id, pages: part.pages, orders: part.orders }
          next.push(made); bodies.set(made.id, part.body)
        }
      }
      await deps.saveJobs(batch.id, next)
      await deliver(batch.id, next, bodies)
      return
    }
    const failed = batch.agent!.filter(job => paper.again?.includes(job.id) && retryable(job))
    if (!failed.length || batch.handed_count > AUTO_TRIES || (await deps.hand(batch.id)) === null) return
    for (const job of failed) await deps.retry(job.id)
    sending = true; did.push(`retried ${failed.length}`)
  }

  try {
    let word = await tell(said())
    const { alive, papers, batches } = await deps.settle()
    const now = deps.now().getTime(), loose = (notes.papers ??= {})
    // One the relay refused for good waits for a person: the next would be refused too.
    undelivered = batches.some(batch => agentHand(batch) && batch.agent?.some(job => job.refused && !job.back && !papers.get(batch.id)?.done?.includes(job.id)))
    if (mayFinish(word)) for (const batch of batches) {
      const paper = papers.get(batch.id)
      if (agentHand(batch) && batch.agent && paper && paper.state !== 'printed') await attempt(words.relay, () => mend(batch, paper))
    }
    for (const paper of Object.values(loose)) {
      if (!paper.sent || paper.done) continue
      const relay = await deps.ask(paper.id), job: AgentWord = { ...paper, relay }
      if (relay?.status !== 'Sent to printer' && now - paper.at >= NOT_ON_PAPER_ALERT_S * 1000) paper.trouble = true
      if (!relay || relay.retrying) continue
      if (retryable(job) && paper.tries < AUTO_TRIES) { if (mayFinish(word)) await attempt(words.relay, async () => { paper.tries++; await deps.save(notes); await deps.retry(paper.id) }) }
      else if (relay.status === 'Sent to printer') { paper.done = true; delete paper.trouble }
      else if (relay.status === 'Failed' || relay.status === 'Cancelled') { paper.done = true; paper.trouble = true }
    }

    if (!notes.looked || now - notes.looked >= READ_EVERY_MS || notes.left) {
      Object.assign(notes, { looked: now, left: 0 })
      if (mayFinish(word)) await attempt(words.print, async () => {
        for (const id of await deps.unhanded(alive)) await attempt(words.print, async () => {
          const again = await deps.again(id)
          if (again.refused !== undefined) { trouble ||= again.refused; return }
          await handOver(id, again.document, again.kept)
        })
      })
      await attempt(words.print, async () => {
        const open = await deps.waiting()
        notes.waiting = open.waiting
        if (!open.ready || undelivered || !mayStart(word)) return
        await renew()
        word = await tell(said()) // the PC's word as it is now: a courier is booked next
        if (!mayStart(word)) return
        const made = await deps.print()
        if (!made) return
        notes.left = made.left; notes.waiting = Math.max(0, open.waiting - open.ready) + made.left
        if (!made.printed || !made.batchId) return
        await renew()
        await tell({ ...said(), state: 'printing' })
        await handOver(made.batchId, { rows: made.rows, orders: made.orders, title: `Qimati packing slips ${made.printedAt.slice(0, 10)}`, printedBy: AGENT_ACTOR, printedAt: made.printedAt, backHref: '/dispatch/print' })
      })
      await attempt(words.print, async () => {
        for (const due of await deps.duePapers()) {
          if (!(due.finish ? mayFinish(word) : mayStart(word))) continue
          await attempt(words.paper(due.label), async () => {
            const made = await due.make(), old = loose[made.key]
            if (old?.refused) return
            if (!old?.sent) {
              const pdf = await deps.paperPdf(made.html)
              const paper: LoosePaper = { id: old?.id ?? deps.newId(), pages: pdf.pages, orders: [], tries: 0, at: now, label: due.label }
              loose[made.key] = paper
              await renew(); await deps.save(notes) // its id is stored before it is sent
              if (!(await send(paper, pdf.body, `Qimati ${due.label}.pdf`))) return
              if (paper.refused) { paper.trouble = true; return }
              sending = true; did.push(due.label); await deps.save(notes)
            } else if (old.done && !old.trouble) await made.claim()
          })
        }
      })
      notes.trouble = trouble
    }
    for (const [key, paper] of Object.entries(loose)) if (now - paper.at > 24 * 3600_000) delete loose[key]

    // What the widget on the office PC shows: a batch that needs a person first, then Loupe's own trouble.
    const mine = batches.filter(agentHand).map(batch => ({ batch, paper: papers.get(batch.id)! })).filter(item => item.paper)
    const stopped = mine.find(({ batch, paper }) => paper.state === 'unchecked' || paper.state === 'stuck' || paper.state === 'cancelled' || (paper.state === 'failed' && batch.handed_count > AUTO_TRIES))
    const lost = Object.values(loose).find(paper => paper.trouble && now - paper.at < PAPER_TROUBLE_MS)
    const message = stopped?.paper.note ?? (lost ? words.paper(lost.label) : trouble ?? notes.trouble ?? '')
    const busy = sending || mine.some(({ paper }) => ['waiting', 'printing', 'failed'].includes(paper.state))
    notes.said = { ...said(), state: message ? 'problem' : busy ? 'printing' : 'idle', message: message.slice(0, 160) }
    await deps.save(notes)
    await tell(notes.said)
    return { via: 'agent', state: notes.said.state, waiting: notes.said.waiting, ...(did.length ? { did } : {}) }
  } catch (cause) {
    if (cause instanceof TakenOver) return { via: 'agent', skipped: 'another run took over' }
    throw cause
  } finally { await deps.unlock(token) }
}
