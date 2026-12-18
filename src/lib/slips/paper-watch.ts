import 'server-only'
import { raiseAlert } from '@/lib/flow/alerts'
import { istDay } from '@/lib/flow/day'
import type { AlertInput } from '@/lib/flow/types'
import { relayPrinter, type PrinterLine } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { readOrders, reportProgress } from '@/lib/shopify/slip-orders'
import { FACES } from '@/lib/faces/faces'
import { istClock } from './auto'
import { isHeld } from './plan'
import { stoppedForProgress } from './progress'
import { markRecovered, type PrintDeps, type PrintStore } from './print'
import { claimPaper, clearPending, loadBatch, paperBatches, record, rowsOf, savePaper, setProgress, type PaperBatch } from './store'
import type { Hand, Paper, PaperState, SlipBatchRow } from './types'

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
const RELAY_DOWN = 'The office print relay cannot be read'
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

/** NTP assumption: the relay's clock (`seen`, `watch_seen`) and Loupe's own (a hand-off's moment, its first sighting of a
 * job, now) agree within seconds. Each comparison across them leans this far to the safe side: "missing" later, more
 * unattributable lines counted. */
export const CLOCK_MARGIN_S = 30
/** A hand-off's moment is its acknowledgement's landing less the age the page reported, so the request's own time (up to the
 * acknowledgement's 15 s limit) makes it late: a job Loupe first saw up to this long before it still belongs to it. Wider errs
 * on the safe side: a job of an earlier hand-off read as this one's leaves that earlier hand-off with no job, and a failed or
 * cancelled job is then `unchecked` (a person decides); the other way round a jammed or unsaid job of this hand-off would
 * be overlooked and the batch called missing (review 3, finding 3). */
export const HAND_SLACK_S = 20
/** A job the watcher found only in the Windows log is keyed `log#…`; Windows writes the job's name there only when its
 * policy allows, so such a line without a batch's name may be any batch's job (review, 14 Dec). */
const NAMED = /Qimati slips [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
/** A Loupe print whose job name did not take shows in the queue under the Print slips page's own tab title (lead's ruling 9). */
export const PAGE_TITLE = FACES.ship.label
const istHour = (at: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(at)
/** A watcher line's time in unix seconds: a queue key's `submitted` ("2026-12-14 05:31:00.123000+00:00") or a line's `at`
 * ("2026-12-14T11:01:40+0530"). NaN when it cannot be read, which proves nothing. */
const instant = (text: string) => Date.parse(text.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) / 1000
const fromLog = (key: string) => key.startsWith('log#')
/** The Windows job number a key carries: `<submitted>#N` from the queue, `log#N@t` from the log; else the key itself. */
const jobNumber = (key: string) => (fromLog(key) ? /^log#(\d+)/ : /#(\d+)$/).exec(key)?.[1] ?? key
/** A `log#N@t` line is the job of a queue line `<submitted>#N` when the log's moment t lies between that job's submission and
 * the queue line's last word (`at`: its last look in the queue, or the moment it left), both on the office PC's clock, a
 * second or two allowed for rounding. Windows never gives one number to two jobs at once and starts the numbers again only
 * after a spooler restart, so a number alone proves nothing. */
const sameJob = (log: PrinterLine, queued: PrinterLine) => {
  const t = Number(/@(\d+)$/.exec(log.key)?.[1]), key = queued.key
  return !fromLog(key) && jobNumber(key) === jobNumber(log.key) && instant(key.slice(0, key.lastIndexOf('#'))) <= t + 1 && t <= instant(queued.at) + 2
}
export const watcherAlive = (read: WatchRead | null, now: Date): boolean => !!read && read.watch_seen > 0 && now.getTime() / 1000 - read.watch_seen <= WATCH_ALIVE_S
/** The batch's hand-offs in the order they happened; the last is the one the word is about. */
export const handsOf = (batch: { hands?: Hand[] }): Hand[] => [...(batch.hands ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

/**
 * What the printer said of a batch's last hand-off, from the relay's read (null: the relay could not be read). The rule
 * (lead, 14 Dec): Loupe prints a batch again by itself only when it positively knows no paper exists (`missing`, or a
 * named job that failed or was cancelled with no page out, on the office PC's own hand-off); every doubtful case is
 * `unchecked` and a person decides. Null: a batch never handed with no line naming it (nothing to say).
 */
export function decide(batch: PaperBatch, read: WatchRead | null, now: Date): Paper | null {
  const old = batch.paper, at = now.getTime() / 1000, alive = watcherAlive(read, now)
  const latest = new Map<string, PrinterLine>() // one line per job; the relay answers oldest first, so the later one stays
  for (const line of read?.jobs ?? []) if (line.document.includes(jobName(batch.id))) latest.set(line.key, line) // the id is unique: no clock filter
  const mine = [...latest.values()].sort((a, b) => a.seen - b.seen)
  // When Loupe first saw each job of the batch: a job belongs to the hand-off before that moment, even one saved before
  // that hand-off's acknowledgement landed (lead's ruling 2).
  const first: Record<string, number> = { ...(old?.first ?? {}) }
  for (const line of mine) if (!fromLog(line.key)) first[line.key] ??= at
  // A job the watcher tells again from the Windows log after a restart (`log#N@t`) is dated as the queue line it is proven
  // to be (`sameJob`), so it stays with that line's hand-off; any other `log#` line is dated at this read, as before.
  for (const line of mine) if (fromLog(line.key)) { const twin = mine.find(other => sameJob(line, other)); first[line.key] = twin ? first[twin.key]! : first[line.key] ?? at }
  // A `log#` line whose job number another key of the batch carries, not proven that job by a line in this read: an earlier
  // job told again cannot be told from a new one, so it never prints again by itself (lead, 15 Dec).
  const toldAgain = (line: PrinterLine) => fromLog(line.key) && Object.keys(first).some(key => key !== line.key && jobNumber(key) === jobNumber(line.key) && !mine.some(other => other.key === key && sameJob(line, other)))
  const hands = handsOf(batch), last = hands.at(-1), handed = last ? Date.parse(last.at) / 1000 : null, newest = hands.length - 1
  const owner = (key: string) => (first[key] === undefined ? -1 : hands.findLastIndex(hand => Date.parse(hand.at) / 1000 - HAND_SLACK_S <= first[key]!))
  // Sticky for the hand-off: its first landing saw the watcher not alive, or a read since did. Never a failed read (ruling 3).
  const blind = last?.blind === true || old?.blind === true || (read !== null && !alive)
  const keep: Pick<Paper, 'first' | 'blind' | 'alerted' | 'aged'> = { first, ...(handed !== null ? { blind } : {}), ...(old?.alerted ? { alerted: true } : {}), ...(old?.aged ? { aged: true } : {}) }
  const slips = plural(batch.order_count, 'slip'), stop = batch.handed_count > AUTO_TRIES
  const again = stop ? `Sent to the printer ${batch.handed_count} times, so Loupe stops: press Print now once the printer is ready, or "Paper came out" once you hold the slips.` : 'Prints again by itself.'
  const job = (line: PrinterLine, state: PaperState, note: string): Paper => ({ state, note, job: line.job, pages: line.pages, by: line.by, key: line.key, ...keep })
  const ownWord = !!old?.key && owner(old.key) === newest
  const unchecked = (note: string): Paper => ({ ...(ownWord ? { job: old!.job, pages: old!.pages, by: old!.by, key: old!.key } : {}), state: 'unchecked', note, ...keep })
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
    if (handed !== null && last?.office !== true) return job(line, 'unchecked', `The print of ${slips} ${what}. It was sent from another computer, so Loupe does not print it again by itself: press Print now once the printer is ready.`)
    if (toldAgain(line)) return job(line, 'unchecked', `The print of ${slips} ${what}, but Windows may have told an earlier print of it again: ${PERSON}`)
    return job(line, line.outcome, `The print of ${slips} ${what}. ${again}`)
  }
  // Never handed: only a named line speaks; with none, 15 minutes after the batch was made it is still not on paper, and the
  // office PC prints it at its next read as before D212 (ruling 7: a page frozen before its acknowledgement landed).
  if (handed === null) {
    const named = mine.at(-1), made = Date.parse(batch.printed_at) / 1000
    return named ? ended(named) : at - made >= NOT_ON_PAPER_ALERT_S ? { state: 'missing', note: `${slips} made ${Math.floor((at - made) / 60)} minutes ago never reached the printer as far as Loupe knows: the office PC prints them at its next read, or press Print now.`, ...keep } : null
  }
  const fresh = mine.filter(line => owner(line.key) === newest).at(-1) // this hand-off's job
  if (fresh) {
    // An earlier hand-off whose job never showed: a late job of it cannot be told from this one's.
    const unseen = hands.slice(0, -1).some((_, index) => !Object.keys(first).some(key => owner(key) === index))
    if (unseen && (fresh.outcome === 'failed' || fresh.outcome === 'cancelled')) return job(fresh, 'unchecked', `A print of ${slips} ended without paper, and Loupe cannot tell whether it was the last one sent or an earlier one: ${PERSON}`)
    return ended(fresh)
  }
  const window = missingAfter(batch.order_count) + CLOCK_MARGIN_S, waited = at - handed >= window
  const waiting: Paper = { state: 'waiting', note: `${slips} sent to the printer; Loupe waits for the printer before it prints anything else.`, ...keep }
  // An unreadable relay is not a watcher that is off (ruling 3): nothing sticks and a word already given stays; inside the
  // window the batch waits, past it a person decides for as long as the relay cannot be read.
  if (read === null) return old?.state && old.state !== 'waiting' ? { ...old, ...keep } : waited ? unchecked(`${RELAY_DOWN}, so Loupe cannot check the printer: ${PERSON}`) : waiting
  // Too old to check comes before a word already given (finding 8): a job in the queue whose line left the window was lost.
  if (handed - CLOCK_MARGIN_S < at - WINDOW_S) {
    if (old?.state === 'unchecked' && !old.note.startsWith(RELAY_DOWN)) return { ...old, ...keep } // a relay word goes once it reads
    return unchecked(old?.state === 'printing' || old?.state === 'stuck' ? `Loupe lost sight of this print job (no word from the printer for 30 minutes): ${PERSON}` : `Sent to the printer too long ago for Loupe to check: ${PERSON}`)
  }
  if (ownWord) return { ...old!, ...keep } // a word already given for this hand-off stands
  // Never missing without a watcher that saw the whole window (rulings 1a, 2, A): a hand-off while the watcher was off or from
  // another computer waits the same window on Loupe's own clock, so the page never hands two jobs back to back, then a
  // person decides; a named line meanwhile still settles it.
  if (!alive) return waited ? unchecked(`Printer watch is off: ${PERSON}`) : waiting
  if (blind) return waited ? unchecked(`The printer watch was off when these were sent or since, so Loupe cannot tell whether they printed: ${PERSON}`) : waiting
  if (last?.office !== true) return waited ? unchecked(`Sent from a computer other than the office PC, whose printer Loupe cannot see: press "Paper came out" once you hold the slips.`) : waiting
  if (read.watch_seen - handed < window) return waiting // the watcher has not yet spoken the whole window after the hand-off
  // A job no batch can be told from since the hand-off (an unnamed Windows-log job, ruling 1c; a queue job under the page's
  // own title, ruling 9) could be this one: a person decides.
  const stranger = read.jobs.find(line => line.seen >= handed - CLOCK_MARGIN_S && ((line.key.startsWith('log#') && !NAMED.test(line.document)) || line.document === PAGE_TITLE))
  if (stranger) return unchecked(`A print job Loupe cannot tell from these slips (${stranger.key.startsWith('log#') ? 'Windows logged it without its name' : 'it carried the page\'s own title'}) came out after these were sent: ${PERSON}`)
  return { state: 'missing', note: `${slips} never reached the printer. ${again}`, ...keep }
}

/** jsonb keeps its own key order, so two words are compared key by key, at every depth (`first` is an object). */
const canon = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v))
const same = (a: Paper, b: Paper | null) => !!b && canon(a) === canon(b)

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
      // hand-off, so a lost save never sends it twice. A batch whose hand-off was never recorded counts from when it was made,
      // with or without a job, once per batch (rulings 6, 7).
      const handed = handsOf(batch).at(-1)
      const since = now.getTime() / 1000 - Date.parse(handed ? handed.at : batch.printed_at) / 1000
      if (!paper.aged && since >= NOT_ON_PAPER_ALERT_S && !stop && !(!alive && paper.state === 'unchecked')) {
        paper = { ...paper, aged: true }
        void deps.alert({ kind: 'not_on_paper', key: `age:${batch.id}:${batch.handed_count}`, headline: handed ? `${plural(batch.order_count, 'slip')} sent to the printer ${Math.floor(since / 60)} minutes ago are still not on paper.` : `${plural(batch.order_count, 'slip')} made ${Math.floor(since / 60)} minutes ago are still not on paper, and Loupe never heard they were sent to the printer.`, lines: [paper.note, 'Print slips shows them under Not on paper.'], orders })
      }
      if (!same(paper, batch.paper)) {
        if (!alive && paper.state === 'unchecked') dark += batch.order_count
        await deps.save(batch, paper)
      }
    }
    papers.set(batch.id, paper)
  }
  // One alert per outage of the watcher (its last post names it), or per hour the relay cannot be read; only when slips wait.
  if (dark) void deps.alert({ kind: 'not_on_paper', key: read ? `watch:w${Math.floor(read.watch_seen)}:${istDay(now)}` : `watch:relay:${istDay(now)}T${istHour(now)}`, headline: `The printer watch is off with ${plural(dark, 'slip')} not confirmed on paper.`,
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
export function mayReprint(batch: Pick<SlipBatchRow, 'handed_count' | 'paper' | 'hands'>, alive: boolean): boolean {
  if (!batch.handed_count) return !batch.paper || AGAIN.has(batch.paper.state)
  return alive && !!batch.paper && AGAIN.has(batch.paper.state) && handsOf(batch).at(-1)?.office === true && batch.handed_count <= AUTO_TRIES
}

export interface ConfirmDeps {
  /** `claimPaper`: on paper, and these orders stored as pending marks, in one statement; false when settled already. */
  claim(batchId: string, orderIds: readonly string[], by: string): Promise<boolean>
  load(batchId: string): Promise<SlipBatchRow | null>
  rows: PrintStore['rows']
  readOrders: PrintDeps['readOrders']
  reportProgress: PrintDeps['reportProgress']
  setProgress: PrintStore['setProgress']
  /** The pending marks not needed after all, back to not needed. */
  clearPending(orderIds: readonly string[]): Promise<void>
  record: PrintStore['record']
}
/**
 * On paper (the printer's word, or a person's). Loupe's own reads first (one that fails changes nothing and is tried at the
 * next read). Then one statement puts the batch on paper and stores the orders it is about to mark as pending, so a restart
 * before the marks leaves them under Retry marking and two confirmations at once mark once (ruling 8). Then every order whose
 * page in this batch is its paper is marked with the print's note (`markRecovered`): a first slip, a release or an edit's
 * added part as at the print; any other page (address, courier, club) only for an order not In progress at all, its first
 * slip's mark never having happened (ruling 4), so an edit's added part stays OPEN until its own page (point 39). Never a held
 * order, never an order a reprint document left out (it has, or will get, its own newer page). False when on paper already.
 */
export async function confirmPaper(batchId: string, by: string, event: string, detail: Record<string, unknown>, deps: ConfirmDeps): Promise<boolean> {
  const batch = await deps.load(batchId)
  const pages = batch?.pages ?? [], out = new Set(batch?.left_out ?? [])
  // One page per order, one that marks first (a release and its Order edited page print together, ED-L).
  const byOrder = new Map<string, NonNullable<SlipBatchRow['pages']>[number]>()
  for (const page of pages) {
    const had = byOrder.get(page.order_id)
    if (!page.detail.frozen && !out.has(page.order_id) && (!had || (!MARKING.includes(had.kind) && MARKING.includes(page.kind)))) byOrder.set(page.order_id, page)
  }
  const stored = new Map((byOrder.size ? await deps.rows([...byOrder.keys()]) : []).map(row => [row.order_id, row]))
  // Held is judged by the mark the page printed with (a page that printed HOLD never marks, review 3 finding 5), and an order
  // Loupe still holds (`held_at`: its release has not printed, e.g. it waits for its carrying slip's paper) is never marked
  // through another page, such as its Order edited page (finding 4).
  const rows = [...byOrder.values()].flatMap(page => { const row = stored.get(page.order_id); return row && !row.held_at && !stoppedForProgress(row) ? [{ ...row, mark: (page.printed_mark as typeof row.mark | null | undefined) ?? row.mark, page: { kind: page.kind, detail: page.detail, firstPrinted: null, number: page.booked_number } }] : [] })
  const due = rows.filter(row => row.mark !== 'BASELINE' && !isHeld(row.mark)).map(row => row.order_id)
  if (!(await deps.claim(batchId, due, by))) return false
  let result: { marked: string[]; failed: { name: string; error: string }[] }
  try { result = await markRecovered(rows, rows.length ? await deps.readOrders(rows.map(row => row.order_id)) : [], batch?.printed_by ?? by, deps, true) }
  catch (cause) {
    const error = `Shopify could not be read when the paper came out: ${cause instanceof Error ? cause.message : 'no answer'}`
    for (const id of due) await deps.setProgress(id, 'failed', error)
    result = { marked: [], failed: rows.filter(row => due.includes(row.order_id)).map(row => ({ name: row.order_name, error })) }
  }
  await deps.clearPending(due)
  await deps.record(batchId, event, { ...detail, marked: result.marked, failed: result.failed.map(item => item.name), ...(out.size ? { leftOut: pages.filter(page => out.has(page.order_id)).map(page => page.order_number) } : {}) }, by)
  return true
}

const liveConfirm = (): ConfirmDeps => {
  const client = new ShopifyClient()
  return { claim: claimPaper, load: loadBatch, rows: rowsOf, readOrders: ids => readOrders(client, ids), reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined), setProgress, clearPending, record }
}
export const confirmLive = (batchId: string, by: string, event: string, detail: Record<string, unknown> = {}) => confirmPaper(batchId, by, event, detail, liveConfirm())
export const livePaperDeps = (): PaperDeps => ({
  pending: paperBatches, read: relayPrinter, save: savePaper, confirm: confirmLive,
  alert: async input => { void raiseAlert(input) }, now: () => new Date(),
})
