/**
 * The Print slips page's printing as plain functions, so the tests run it without a browser (D192, design 2.4 points 36
 * and 37). One print at a time; every document handed to the print is acknowledged, the acknowledgement awaited with
 * bounded tries; the page posts again while the server says pages are left; the office PC's page prints a batch that never
 * reached paper before anything new.
 */
export type Stage = 'idle' | 'preparing' | 'printing'
export interface PrinterIO {
  fetch(path: string, init?: RequestInit): Promise<Response>
  /** Opens the print on a slip document; `handed` runs just before the print is called, never for a frame already gone. */
  printDocument(html: string, handed?: () => void): Promise<void>
  stage(stage: Stage): void
  note(note: string | null): void
  left(left: number): void
  refresh(): void
  sleep(ms: number): Promise<void>
}
/** Point 36: a request works at most 60 s; the page posts again while pages are left, at most this many times in a row. */
export const ROUNDS = 20
const ACK_TRIES = 3
/** Hard rule 4 for the office PC's page: reads in a row whose automatic print failed and printed nothing before it stops
 * and waits for a person; tries of one batch not on paper before it is left to a person's Print now. */
export const STOP_AFTER = 5
export const BATCH_TRIES = 3
const CUT = 'Loupe took too long to answer. Nothing is lost: the slips it made print by themselves on the office PC within 5 minutes, or press Print now under Not on paper.'
const BUSY = 'One print at a time: another print was already on its way. Try again in a moment.'

/** The words for an answer that printed nothing. Cloudflare's own page for a request it cut is HTML and never shown. */
export function noteFor(status: number, body: string): string {
  if (/^\s*</.test(body) || !body.trim()) return status === 524 || status === 504 || status === 502 ? CUT : 'Loupe could not print. Reload and try again.'
  return body
}

/** What one read of the office PC's page (?auto) prints: every batch not on paper, at any hour; then, before the cutoff,
 * new orders or pages due. null: nothing. */
export function autoWork(read: { auto: { due: boolean } | null; error?: string; truncated: boolean; rows: number; due: number; unacked: readonly { id: string }[] }): { batches: string[]; fresh: boolean } | null {
  if (!read.auto || read.error) return null
  const fresh = read.auto.due && !read.truncated && (read.rows > 0 || read.due > 0)
  return read.unacked.length || fresh ? { batches: read.unacked.map(batch => batch.id), fresh } : null
}

export function printer(io: PrinterIO) {
  let busy = false, failedReads = 0, lastWords = ''
  const batchFails = new Map<string, number>()
  /** Point 37: awaited with bounded tries, so the next read never prints a batch twice because one post was lost. */
  const ack = async (batch: string): Promise<boolean> => {
    for (let at = 1; at <= ACK_TRIES; at++) {
      try { if ((await io.fetch(`/api/slips/${batch}/ack`, { method: 'POST', credentials: 'same-origin' })).ok) return true } catch { /* tried again */ }
      if (at < ACK_TRIES) await io.sleep(1000 * at)
    }
    return false // not acknowledged: the office PC prints it once, two minutes on
  }
  /** One print at a time (the lead, after review-g): set before anything else and cleared at the end, so a click and an
   * automatic print landing in the same render never lose or double a print. A second call returns at once, before any
   * fetch: nothing is claimed, made or acknowledged for it. Answers how many pages the server did not reach. */
  /** `failed`: refused or not reached, with no pages left to post for (a 409 that leaves pages is the time bound, not a
   * failure); its words stay on screen. A call refused because another print is in flight is neither. */
  const once = async (path: string, init?: RequestInit): Promise<{ left: number; printed: boolean; failed: boolean }> => {
    if (busy) { io.note(BUSY); return { left: 0, printed: false, failed: false } }
    busy = true
    io.stage('preparing'); io.note(null)
    try {
      const response = await io.fetch(path, { credentials: 'same-origin', ...init })
      const body = await response.text(), left = Number(response.headers.get('x-loupe-left') ?? 0) || 0
      if (!response.ok) { lastWords = noteFor(response.status, body); io.note(lastWords); return { left, printed: false, failed: !left } }
      io.stage('printing')
      const batch = response.headers.get('x-loupe-batch'), pending: { ack?: Promise<boolean> } = {}
      await io.printDocument(body, batch ? () => { pending.ack = ack(batch) } : undefined)
      if (pending.ack) await pending.ack
      return { left, printed: true, failed: false }
    } catch { lastWords = 'Loupe could not be reached. Try again.'; io.note(lastWords); return { left: 0, printed: false, failed: true } }
    finally { busy = false; io.stage('idle') }
  }
  const printFrom = async (path: string, init?: RequestInit): Promise<number> => (await once(path, init)).left
  /** Point 36: the page posts again while pages are left, each answer printed as it comes, until one fails. */
  const rounds = async (from: string): Promise<{ printed: boolean; failed: boolean }> => {
    let printed = false, failed = false
    for (let round = 0; round < ROUNDS && !failed; round++) {
      const answer = await once('/api/slips', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ from }) })
      printed ||= answer.printed; failed = answer.failed
      io.left(answer.left)
      if (!answer.left) break
    }
    io.left(0)
    return { printed, failed }
  }
  /** A click: it also starts the office PC's automatic printing again after it stopped (hard rule 4). The list is read
   * again whatever came back, so its red pages and notes show. */
  const printAll = async (from: string) => {
    failedReads = 0; batchFails.clear()
    await rounds(from)
    io.refresh() // the printed orders leave the list and the batch appears below, whatever the dialog did
  }
  const printBatch = async (id: string) => { failedReads = 0; batchFails.delete(id); await printFrom(`/api/slips/${id}`); io.refresh() }
  /** The office PC's read: the batches not on paper first, then the new work. After a refusal or a failure it prints
   * nothing more until its next scheduled read, never from a read it caused itself: the list is read again only when
   * something printed (a read at once after a refusal looped: flow-g, 515 posts in 97 s on the twin). A batch that fails
   * BATCH_TRIES times is left to a person's Print now, so it never holds up the new orders for long; after STOP_AFTER
   * failing reads in a row the page stops and says so, and a click starts it again (hard rule 4). */
  const autoRun = async (work: { batches: string[]; fresh: boolean }, from: string) => {
    if (failedReads >= STOP_AFTER) return
    let printed = false, failed = false
    for (const id of work.batches) {
      if ((batchFails.get(id) ?? 0) >= BATCH_TRIES) continue
      const answer = await once(`/api/slips/${id}`)
      printed ||= answer.printed
      if (answer.failed) { batchFails.set(id, (batchFails.get(id) ?? 0) + 1); failed = true; break }
    }
    if (!failed && work.fresh) { const done = await rounds(from); printed ||= done.printed; failed = done.failed }
    failedReads = printed ? 0 : failed ? failedReads + 1 : failedReads
    if (failedReads >= STOP_AFTER) io.note(`Automatic printing has stopped: ${STOP_AFTER} reads in a row printed nothing. The last answer: ${lastWords} Press Print to start it again.`)
    if (printed) io.refresh()
  }
  return { printFrom, printAll, printBatch, autoRun }
}
