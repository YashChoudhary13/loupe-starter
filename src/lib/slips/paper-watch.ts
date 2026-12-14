import 'server-only'
import { raiseAlert } from '@/lib/flow/alerts'
import { istDay } from '@/lib/flow/day'
import type { AlertInput } from '@/lib/flow/types'
import { relayPrinter, type PrinterLine } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress } from '@/lib/shopify/slip-orders'
import { istClock } from './auto'
import { isHeld } from './plan'
import { markRecovered, type PrintDeps, type PrintStore } from './print'
import { ackBatch, loadBatch, paperBatches, record, rowsOf, savePaper, setProgress, type PaperBatch } from './store'
import type { Paper, PaperState, SlipBatchRow } from './types'

/**
 * D212, the paper watch (owner, 14 Dec 2026: "printed" and In progress mean the printer confirmed the job, not Chrome's
 * hand-off). The office PC's watcher reports each Windows print job to the office print relay; the page names the job
 * `Qimati slips <batch id>` (the top document's title). Every read of Print slips, and the page's wait after a hand-off,
 * settles here each batch handed and not on paper: printed = on paper (acknowledged, its orders marked In progress); in
 * the printer's queue = never printed again meanwhile; failed, cancelled or never reached the printer = the office PC may
 * print it again by itself, at most three times; anything Loupe cannot tell (Windows said nothing, the watcher is off, a
 * hand-off too old to check) waits for a person. Every I/O is behind `PaperDeps`, so the tests run it with fakes.
 */
/** The relay lines read at each settle; a hand-off older than this is never called missing. */
export const WINDOW_S = 30 * 60
/** No job this long after the batch's last hand-off, while the watcher spoke meanwhile: the job never reached the printer
 * (the 14 Dec case). Chrome renders the whole document before the job reaches the Windows queue (`win.print()` blocks
 * meanwhile), and a wrong "missing" prints a whole batch twice, so the wait grows with the slips (lead, 14 Dec). Tune here. */
export const MISSING_BASE_S = 90
export const MISSING_PER_SLIP_S = 4
export const missingAfter = (slips: number) => MISSING_BASE_S + MISSING_PER_SLIP_S * slips
/** A hand-off is recorded when its acknowledgement lands, up to about 45 s (three tries) after its job may have appeared. */
const ACK_LATE_S = 60
/** The watcher posts at least once a minute: quiet for 3 minutes = it, or the office PC, is off. */
export const WATCH_ALIVE_S = 3 * 60
/** Hand-offs after the first that the office PC makes by itself; then a person decides and the owner hears once. */
export const AUTO_TRIES = 3
/** Hard rule 5 (alert on age, not status): still not on paper this long after its last hand-off, whatever the printer
 * said (a page frozen inside print() can never print it again), the owner hears once for that hand-off. */
export const NOT_ON_PAPER_ALERT_S = 15 * 60
const AGAIN: ReadonlySet<PaperState> = new Set(['missing', 'failed', 'cancelled'])
/** The pages whose print marks the order In progress (printSlips' rule): a first slip, a release, an edit's added part. */
const MARKING: readonly string[] = ['slip', 'released', 'added']
const PERSON = 'press "Paper came out" once you hold the slips, or Print now.'
export const jobName = (batchId: string) => `Qimati slips ${batchId}`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export interface WatchRead { watch_seen: number; jobs: PrinterLine[] }
export interface PaperDeps {
  /** Batches handed to the print and not on paper: one, or all of them. */
  pending(batchId?: string): Promise<PaperBatch[]>
  /** The relay's lines seen after `since` (unix seconds); throws when it cannot be read. */
  read(since: number): Promise<WatchRead>
  /** Kept only while the batch is at the same hand-off and not on paper (`savePaper`). */
  save(batch: PaperBatch, paper: Paper): Promise<boolean>
  /** On paper: acknowledged and its orders marked In progress (`confirmPaper`); false when it was on paper already. */
  confirm(batchId: string, by: string, event: string, detail: Record<string, unknown>): Promise<boolean>
  /** Stored and sent without holding up the read (point 20); never throws. */
  alert(input: AlertInput): Promise<unknown>
  now(): Date
}

/** NTP assumption: the relay's clock (`seen`, `watch_seen`), the database's (`handed_at`) and Loupe's own agree within
 * seconds. Each comparison across them leans this far to the safe side: "missing" later, more unnamed lines counted. */
export const CLOCK_MARGIN_S = 30
/** A job the watcher found only in the Windows log is keyed `log#…`; Windows writes the job's name there only when its
 * policy allows, so such a line without a batch's name may be any batch's job (review, 14 Dec). */
const NAMED = /Qimati slips [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
export const watcherAlive = (read: WatchRead | null, now: Date): boolean => !!read && read.watch_seen > 0 && now.getTime() / 1000 - read.watch_seen <= WATCH_ALIVE_S

/**
 * What the printer said of a batch's last hand-off, from the relay's read (null: the relay could not be read). The rule
 * (lead, 14 Dec): Loupe prints a batch again by itself only when it positively knows no paper exists (`missing`, or a
 * named job that failed or was cancelled with no page out, on the office PC's own hand-off); every doubtful case is
 * `unchecked` and a person decides. Null: a batch never handed with no line naming it (nothing to say).
 */
export function decide(batch: PaperBatch, read: WatchRead | null, now: Date): Paper | null {
  const old = batch.paper, before = new Set(old?.before ?? []), alive = watcherAlive(read, now), at = now.getTime() / 1000
  const latest = new Map<string, PrinterLine>() // one line per job; the relay answers oldest first, so the later one stays
  for (const line of read?.jobs ?? []) if (line.document.includes(jobName(batch.id))) latest.set(line.key, line) // the id is unique: no clock filter
  const mine = [...latest.values()].sort((a, b) => a.seen - b.seen)
  const handed = batch.handed_count && batch.handed_at ? Date.parse(batch.handed_at) / 1000 : null
  const jobs = [...new Set([...(old?.jobs ?? old?.before ?? []), ...mine.map(line => line.key)])]
  // `blind` is sticky for the hand-off: a watcher off at or after it can have missed its job (lead's ruling 1b).
  const keep: Pick<Paper, 'jobs' | 'before' | 'office' | 'blind' | 'alerted' | 'aged'> = { jobs, before: [...before], ...(old?.office !== undefined ? { office: old.office } : {}),
    ...(handed !== null ? { blind: old?.blind === true || !alive } : {}), ...(old?.alerted ? { alerted: true } : {}), ...(old?.aged ? { aged: true } : {}) }
  const slips = plural(batch.order_count, 'slip'), stop = batch.handed_count > AUTO_TRIES
  const again = stop ? `Sent to the printer ${batch.handed_count} times, so Loupe stops: press Print now once the printer is ready, or "Paper came out" once you hold the slips.` : 'Prints again by itself.'
  const job = (line: PrinterLine, state: PaperState, note: string): Paper => ({ state, note, job: line.job, pages: line.pages, by: line.by, key: line.key, ...keep })
  const unchecked = (note: string): Paper => ({ ...(old?.key && !before.has(old.key) ? { job: old.job, pages: old.pages, by: old.by, key: old.key } : {}), state: 'unchecked', note, ...keep })
  // Paper exists once any job of the batch printed every page, an earlier hand-off's too.
  const printed = mine.find(line => line.outcome === 'printed')
  if (printed) return job(printed, 'printed', `${slips} came out of the printer.`)
  // Never printed again while a job of it is in the printer's queue.
  const queued = mine.filter(line => line.outcome === 'printing' || line.outcome === 'stuck').at(-1)
  if (queued?.outcome === 'stuck') return job(queued, 'stuck', `Printer needs attention: ${queued.last.join(', ') || 'it stopped'}. ${slips} wait in its queue and print once it is fixed.`)
  if (queued) return job(queued, 'printing', `${slips} at the printer.`)
  /** A named job that left the queue without printing every page. Only no page out, on a hand-off of the office PC's own
   * page (or a batch never handed, as before D212), may print again by itself. */
  const ended = (line: PrinterLine): Paper => {
    if (line.outcome !== 'failed' && line.outcome !== 'cancelled') return job(line, 'unchecked', `Windows did not say whether the ${slips} printed: ${PERSON}`)
    const what = line.outcome === 'failed' ? 'failed' : 'was cancelled at the printer', out = typeof line.printed === 'number' ? line.printed : null
    if (out !== 0) return job(line, 'unchecked', `${out === null ? 'Some' : `${out} of ${line.pages}`} pages came out before the print ${what}: press "Paper came out" if you hold every slip, or Print now.`)
    if (handed !== null && old?.office !== true) return job(line, 'unchecked', `The print of ${slips} ${what}. It was sent from another computer, so Loupe does not print it again by itself: press Print now once the printer is ready.`)
    return job(line, line.outcome, `The print of ${slips} ${what}. ${again}`)
  }
  if (handed === null) { const last = mine.at(-1); return last ? ended(last) : null } // never handed: only a named line speaks
  const fresh = mine.filter(line => !before.has(line.key)).at(-1) // this hand-off's job
  if (fresh) {
    // A hand-off whose job never showed (fewer jobs than hand-offs): a late job of it cannot be told from this one's.
    if (jobs.length < batch.handed_count && (fresh.outcome === 'failed' || fresh.outcome === 'cancelled')) return job(fresh, 'unchecked', `A print of ${slips} ended without paper, and Loupe cannot tell whether it was the last one sent or an earlier one: ${PERSON}`)
    return ended(fresh)
  }
  // Too old to check comes before a word already given (finding 8): a job in the queue whose line left the window was lost.
  if (handed - ACK_LATE_S < at - WINDOW_S) {
    if (old?.state === 'unchecked') return { ...old, ...keep }
    return unchecked(old?.state === 'printing' || old?.state === 'stuck' ? `Loupe lost sight of this print job (no word from the printer for 30 minutes): ${PERSON}` : `Sent to the printer too long ago for Loupe to check: ${PERSON}`)
  }
  if (old?.key && !before.has(old.key)) return { ...old, ...keep } // a word already given for this hand-off stands
  const window = missingAfter(batch.order_count) + CLOCK_MARGIN_S
  const waiting: Paper = { state: 'waiting', note: `${slips} sent to the printer; Loupe waits for the printer before it prints anything else.`, ...keep }
  // Never missing without a watcher that saw the whole window (lead's rulings 1a, 2, A): a hand-off while the watcher was off
  // or from another computer waits the same window on Loupe's own clock, so the page never hands two jobs back to back,
  // then a person decides; a named line meanwhile still settles it.
  const waited = at - handed >= window
  if (!alive) return waited ? unchecked(`Printer watch is off: ${PERSON}`) : waiting
  if (keep.blind) return waited ? unchecked(`The printer watch was off when these were sent or since, so Loupe cannot tell whether they printed: ${PERSON}`) : waiting
  if (old?.office !== true) return waited ? unchecked(`Sent from a computer other than the office PC, whose printer Loupe cannot see: press "Paper came out" once you hold the slips.`) : waiting
  if (read!.watch_seen - handed < window) return waiting // the watcher has not yet spoken the whole window after the hand-off
  // A job Windows logged without a name since the hand-off could be this one (ruling 1c): a person decides.
  if (read!.jobs.some(line => line.key.startsWith('log#') && !NAMED.test(line.document) && line.seen >= handed - CLOCK_MARGIN_S)) return unchecked(`A print job Windows logged without its name came out after these were sent, so Loupe cannot tell whether it was these slips: ${PERSON}`)
  return { state: 'missing', note: `${slips} never reached the printer. ${again}`, ...keep }
}

/** jsonb keeps its own key order, so two words are compared key by key. */
const same = (a: Paper, b: Paper | null) => !!b && JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort())

/** Settles every batch handed and not on paper (or one), from one read of the relay. Running it twice changes nothing the
 * second time. Answers whether the watcher is alive, and each batch's word. */
export async function reconcilePaper(deps: PaperDeps, batchId?: string): Promise<{ alive: boolean; papers: Map<string, Paper> }> {
  const papers = new Map<string, Paper>(), batches = await deps.pending(batchId)
  if (!batches.length) return { alive: false, papers }
  const now = deps.now()
  let read: WatchRead | null = null
  try { read = await deps.read(Math.floor(now.getTime() / 1000 - WINDOW_S)) } catch (cause) { console.error('paper watch: the relay could not be read', cause instanceof Error ? cause.message : String(cause)) }
  const alive = watcherAlive(read, now)
  let dark = 0
  for (const batch of batches) {
    const word = decide(batch, read, now)
    if (!word) continue
    let paper = word
    const orders = (batch.pages ?? []).map(page => page.order_number)
    if (paper.state === 'printed') {
      await deps.save(batch, paper) // kept for the page's word; the confirmation below is what counts
      await deps.confirm(batch.id, 'paper-watch', 'slips.paper', { job: paper.job, pages: paper.pages, by: paper.by })
    } else {
      const stop = AGAIN.has(paper.state) && batch.handed_count > AUTO_TRIES
      if (stop && !paper.alerted) {
        paper = { ...paper, alerted: true }
        void deps.alert({ kind: 'not_on_paper', key: `tries:${batch.id}`, headline: `${plural(batch.order_count, 'slip')} did not reach paper after ${batch.handed_count} tries.`, lines: [paper.note, 'Print slips shows them under Not on paper.'], orders })
      }
      // Hard rule 5: one alert for this hand-off 15 minutes on, whatever the state; none while the three-tries alert or the
      // watcher-off alert covers the batch (that one is raised as the batch turns unchecked below). The key holds the
      // hand-off, so a lost save never sends it twice.
      const since = batch.handed_at && batch.handed_count ? now.getTime() / 1000 - Date.parse(batch.handed_at) / 1000 : 0
      if (!paper.aged && since >= NOT_ON_PAPER_ALERT_S && !stop && !(!alive && paper.state === 'unchecked')) {
        paper = { ...paper, aged: true }
        void deps.alert({ kind: 'not_on_paper', key: `age:${batch.id}:${batch.handed_count}`, headline: `${plural(batch.order_count, 'slip')} sent to the printer ${Math.floor(since / 60)} minutes ago are still not on paper.`, lines: [paper.note, 'Print slips shows them under Not on paper.'], orders })
      }
      if (!same(paper, batch.paper)) {
        if (!alive && paper.state === 'unchecked') dark += batch.order_count
        await deps.save(batch, paper)
      }
    }
    papers.set(batch.id, paper)
  }
  // One alert per outage of the watcher (its last post names it), or per day the relay cannot be read; only when slips wait.
  if (dark) void deps.alert({ kind: 'not_on_paper', key: `watch:${read ? `w${Math.floor(read.watch_seen)}` : 'relay'}:${istDay(now)}`, headline: `The printer watch is off with ${plural(dark, 'slip')} not confirmed on paper.`,
    lines: [read ? (read.watch_seen ? `The office PC's watcher last spoke at ${istClock(new Date(read.watch_seen * 1000))} IST.` : 'The office PC\'s watcher has never spoken.') : 'The office print relay could not be read.', 'Nothing prints again by itself meanwhile; press "Paper came out" on Print slips for slips in hand.'] })
  return { alive, papers }
}

/** GET /api/slips/<batch>/paper: the batch settled now; on paper already; or null when there is no such batch. */
export async function paperAnswer(batchId: string, deps: PaperDeps, load: (batchId: string) => Promise<SlipBatchRow | null>): Promise<{ state: PaperState; note: string } | null> {
  const paper = (await reconcilePaper(deps, batchId)).papers.get(batchId)
  if (paper) return { state: paper.state, note: paper.note }
  const batch = await load(batchId)
  if (!batch) return null
  if (batch.acked_at) return batch.paper?.state === 'closed' ? { state: 'closed', note: batch.paper.note } : { state: 'printed', note: batch.paper?.state === 'printed' ? batch.paper.note : `${plural(batch.order_count, 'slip')} on paper.` }
  return { state: 'waiting', note: 'Not handed to the printer yet.' }
}

/** Whether the office PC's page may print this not-on-paper batch again by itself. Never handed: yes, as before D212,
 * unless a job of it named by the watcher is in the queue, printed some pages or ended unsaid. Handed: only missing,
 * failed or cancelled (no page out) of the office PC's own hand-off, while the watcher is alive, at most AUTO_TRIES times
 * after the first hand-off. */
export function mayReprint(batch: Pick<SlipBatchRow, 'handed_count' | 'paper'>, alive: boolean): boolean {
  if (!batch.handed_count) return !batch.paper || AGAIN.has(batch.paper.state)
  return alive && !!batch.paper && AGAIN.has(batch.paper.state) && batch.paper.office === true && batch.handed_count <= AUTO_TRIES
}

export interface ConfirmDeps {
  ack(batchId: string, by: string): Promise<boolean>
  load(batchId: string): Promise<SlipBatchRow | null>
  rows: PrintStore['rows']
  readOrders: PrintDeps['readOrders']
  reportProgress: PrintDeps['reportProgress']
  setProgress: PrintStore['setProgress']
  record: PrintStore['record']
}
/** On paper (the printer's word, or a person's): Loupe's own reads first (one that fails changes nothing and is tried at the
 * next read), then acknowledged, so two reads never mark twice, then the orders the print request did not mark are marked
 * with its note (`markRecovered`, point 3); a failed mark, or Shopify unread, is stored for the batch's Retry marking.
 * False when the batch was on paper already. */
export async function confirmPaper(batchId: string, by: string, event: string, detail: Record<string, unknown>, deps: ConfirmDeps): Promise<boolean> {
  const batch = await deps.load(batchId)
  const pages = batch?.pages ?? [], stored = new Map((pages.length ? await deps.rows([...new Set(pages.map(page => page.order_id))]) : []).map(row => [row.order_id, row]))
  // The pages whose print marks an order (as printSlips), one per order: a release and its Order edited page print together
  // (ED-L). Never an order some reprint document left out (finding 4): which document came out cannot be told once there
  // were two, and such an order has, or will get, its own newer page, which marks it when that is on paper.
  const out = new Set(batch?.left_out ?? [])
  const marking = [...new Map(pages.filter(page => MARKING.includes(page.kind) && !out.has(page.order_id)).map(page => [page.order_id, page])).values()]
  const rows = marking.flatMap(page => { const row = stored.get(page.order_id); return row ? [{ ...row, page: { kind: page.kind, detail: page.detail, firstPrinted: null, number: page.booked_number } }] : [] })
  if (!(await deps.ack(batchId, by))) return false
  let result: { marked: string[]; failed: { name: string; error: string }[] }
  try { result = await markRecovered(rows, rows.length ? await deps.readOrders([...new Set(rows.map(row => row.order_id))]) : [], batch?.printed_by ?? by, deps) }
  catch (cause) {
    const error = `Shopify could not be read when the paper came out: ${cause instanceof Error ? cause.message : 'no answer'}`
    const todo = rows.filter(row => row.mark !== 'BASELINE' && !isHeld(row.mark))
    for (const row of todo) await deps.setProgress(row.order_id, 'failed', error)
    result = { marked: [], failed: todo.map(row => ({ name: row.order_name, error })) }
  }
  await deps.record(batchId, event, { ...detail, marked: result.marked, failed: result.failed.map(item => item.name), ...(out.size ? { leftOut: pages.filter(page => out.has(page.order_id)).map(page => page.order_number) } : {}) }, by)
  return true
}

const liveConfirm = (): ConfirmDeps => {
  const client = new ShopifyClient()
  return { ack: ackBatch, load: loadBatch, rows: rowsOf, readOrders: ids => readOrders(client, ids), reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined), setProgress, record }
}
export const confirmLive = (batchId: string, by: string, event: string, detail: Record<string, unknown> = {}) => confirmPaper(batchId, by, event, detail, liveConfirm())
export const livePaperDeps = (): PaperDeps => ({
  pending: paperBatches, read: relayPrinter, save: savePaper, confirm: confirmLive,
  alert: async input => { void raiseAlert(input) }, now: () => new Date(),
})
