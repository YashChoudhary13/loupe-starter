import 'server-only'
import { serverEnv } from '@/lib/env'

/**
 * The office print relay's system door (print.qimati-eng.site, D157): Loupe hands it a finished file with a bearer token,
 * the desktop agent on the office PC validates it and prints it — a .tspl on the TSC label printer, a .pdf on the Brother.
 * Not configured (no URL or token in the environment) means the feature is off and callers fall back to the browser.
 */
export class RelayError extends Error { constructor(message: string, readonly status: number) { super(message); this.name = 'RelayError' } }
export const relayConfigured = (): boolean => Boolean(serverEnv.printRelayUrl && serverEnv.printRelayToken)
/** D212: the paper watch counts only with the relay to read it from; either missing = off, every path as before. */
export const paperWatchOn = (): boolean => serverEnv.paperWatch === true && relayConfigured()
/** D239: new slips print through the office PC's print agent. One answer for the ?auto page, its routes and the timed job, so
 * the two never both print. Without the paper watch nothing could say what printed, so the Chrome window stays in charge. */
export const agentPrintOn = (): boolean => serverEnv.autoPrintVia === 'agent' && paperWatchOn()

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  if (!relayConfigured()) throw new RelayError('Office printing is not set up on this server.', 501)
  let response: Response
  try {
    response = await fetch(`${serverEnv.printRelayUrl}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${serverEnv.printRelayToken}`, 'user-agent': 'Loupe (office print client)' }, signal: init.signal ?? AbortSignal.timeout(20_000), cache: 'no-store' })
  } catch { throw new RelayError('The office print relay did not answer.', 502) }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let detail = text
    try { detail = (JSON.parse(text) as { detail?: string }).detail ?? text } catch { /* plain text */ }
    throw new RelayError(detail.slice(0, 200) || `The office print relay refused the job (${response.status}).`, response.status)
  }
  return response
}

/** Sends one file; the relay answers with the job id. `filename`'s extension picks the printer: .tspl = labels, .pdf = office printer. */
export async function relaySend(input: { filename: string; body: string | Uint8Array; uploader: string }): Promise<{ id: string }> {
  const query = new URLSearchParams({ filename: input.filename, uploader: input.uploader.slice(0, 60), copies: '1' })
  const response = await call(`/system/jobs?${query}`, { method: 'POST', body: typeof input.body === 'string' ? input.body : new Blob([input.body as BlobPart]), headers: { 'content-type': 'application/octet-stream' } })
  return (await response.json()) as { id: string }
}

/** A job as the relay last heard of it. `ambiguous`: Windows may have it, so it may have printed; `expect_pages`: what Loupe
 * said it has, `pages` what the desktop counted (0: it never opened it); `retrying`: a retry waits for the desktop;
 * `cancelling`: it was taken back and the desktop has not answered yet, so it may have started on it. */
export interface RelayJob { id: string; status: string; message: string; pages: number | null; expect_pages?: number; ambiguous?: number; expired?: number; retrying?: boolean; cancelling?: boolean }
export async function relayJob(id: string): Promise<RelayJob> {
  return (await (await call(`/system/jobs/${encodeURIComponent(id)}`)).json()) as RelayJob
}

/** D239: the settings the office PC accepts for a page of slips, and nothing else: one bad submission stops its whole loop. */
const PAPER_SETTINGS = { printer: 'office', copies: '1', paper: 'A4', orientation: 'auto', fit: 'false', duplex: 'simplex' }
/** D239: one PDF of slips under an id Loupe chose and stored first. The relay keeps one job per id, so the same id sent again
 * is the same job, and prints it only if the desktop counts `pages` pages. */
export async function relaySendPdf(input: { id: string; filename: string; body: Uint8Array; pages: number; uploader: string }): Promise<void> {
  const query = new URLSearchParams({ filename: input.filename, uploader: input.uploader, ...PAPER_SETTINGS, id: input.id, expect_pages: String(input.pages) })
  const response = await call(`/system/jobs?${query}`, { method: 'POST', body: new Blob([input.body as BlobPart]), headers: { 'content-type': 'application/octet-stream' }, signal: AbortSignal.timeout(60_000) })
  const answer = (await response.json().catch(() => null)) as { id?: unknown } | null
  if (answer?.id !== input.id) throw new RelayError('The office print relay answered for another job.', 409)
}
/** The desktop's own retry of a job that never reached Windows; refused (409) for any other. */
export const relayRetry = async (id: string): Promise<void> => { await call(`/system/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }) }
/** Takes back a job the desktop has not started; refused (409) once it has. */
export const relayCancel = async (id: string): Promise<void> => { await call(`/system/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }) }

/** What the office PC's switch last said (`by`: a person's click, or the clock's default), and how long ago by the relay's clock. */
export interface PcWord { on: boolean; by: 'person' | 'clock'; ready: boolean; paused: boolean; age: number }
/** What the office PC's switch shows of Loupe. `message`: at most 160 characters, no customer details. */
export interface AgentStatus { active: boolean; state: 'idle' | 'printing' | 'problem'; message: string; waiting: number; last_batch: { slips: number; at: number } | null }
/** Tells the relay how Loupe is doing and reads the PC's word in the same call; null while the PC has never spoken. Without a
 * status it only reads the word (D246). */
export async function relayAutoPrint(status: AgentStatus | null): Promise<PcWord | null> {
  const said = status ? { method: 'POST', body: JSON.stringify(status), headers: { 'content-type': 'application/json' } } : {}
  const answer = (await (await call('/system/auto-print', { ...said, signal: AbortSignal.timeout(8_000) })).json().catch(() => null)) as { word?: { on?: unknown; by?: unknown; paused?: unknown; printer?: { ready?: unknown } } | null; age_seconds?: unknown } | null
  const word = answer?.word
  if (!word || typeof answer?.age_seconds !== 'number') return null
  return { on: word.on === true, by: word.by === 'person' ? 'person' : 'clock', ready: word.printer?.ready === true, paused: word.paused !== false, age: answer.age_seconds }
}

/** D212: one line per Windows print job the office PC's watcher reported (the relay keeps the latest line of each job). */
export interface PrinterLine { key: string; job: number; document: string; pages: number; printed: number; statuses: string[]; last: string[]; outcome: string; by: string; seconds: number; at: string; seen: number }
/** The watcher's lines seen after `since` (unix seconds), oldest first, at most 500; `watch_seen` its last post, 0 if never.
 * Lines not of that shape are dropped here, at the boundary. Throws a RelayError when the relay cannot be read. */
export async function relayPrinter(since: number, timeoutMs = 5_000): Promise<{ watch_seen: number; jobs: PrinterLine[] }> {
  const answer = (await (await call(`/system/printer?since=${since}`, { signal: AbortSignal.timeout(timeoutMs) })).json().catch(() => null)) as { watch_seen?: unknown; jobs?: unknown } | null
  if (!answer || typeof answer.watch_seen !== 'number' || !Array.isArray(answer.jobs)) throw new RelayError('The office print relay answered something else.', 502)
  const jobs = (answer.jobs as Partial<PrinterLine>[]).filter((line): line is PrinterLine => !!line && typeof line.key === 'string' && typeof line.document === 'string' && typeof line.outcome === 'string' && typeof line.seen === 'number')
  return { watch_seen: answer.watch_seen, jobs: jobs.map(line => ({ ...line, last: Array.isArray(line.last) ? line.last.filter(word => typeof word === 'string') : [] })) }
}
