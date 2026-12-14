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

export async function relayJob(id: string): Promise<{ id: string; status: string; message: string; pages: number | null }> {
  return (await (await call(`/system/jobs/${encodeURIComponent(id)}`)).json()) as { id: string; status: string; message: string; pages: number | null }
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
