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
  let busy = false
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
  const once = async (path: string, init?: RequestInit): Promise<{ left: number; printed: boolean }> => {
    if (busy) { io.note(BUSY); return { left: 0, printed: false } }
    busy = true
    io.stage('preparing'); io.note(null)
    try {
      const response = await io.fetch(path, { credentials: 'same-origin', ...init })
      const body = await response.text(), left = Number(response.headers.get('x-loupe-left') ?? 0) || 0
      if (!response.ok) { io.note(noteFor(response.status, body)); return { left, printed: false } }
      io.stage('printing')
      const batch = response.headers.get('x-loupe-batch'), pending: { ack?: Promise<boolean> } = {}
      await io.printDocument(body, batch ? () => { pending.ack = ack(batch) } : undefined)
      if (pending.ack) await pending.ack
      return { left, printed: true }
    } catch { io.note('Loupe could not be reached. Try again.'); return { left: 0, printed: false } }
    finally { busy = false; io.stage('idle') }
  }
  const printFrom = async (path: string, init?: RequestInit): Promise<number> => (await once(path, init)).left
  /** Point 36: the page posts again while pages are left, each answer printed as it comes. After a click the list is read
   * again whatever came back, so its red pages and notes show; the office PC's read decides for itself (`autoRun`).
   * Answers whether anything printed. */
  const printAll = async (from: string, after: 'read' | 'none' = 'read'): Promise<boolean> => {
    let printed = false
    for (let round = 0; round < ROUNDS; round++) {
      const answer = await once('/api/slips', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ from }) })
      printed ||= answer.printed
      io.left(answer.left)
      if (!answer.left) break
    }
    io.left(0)
    if (after === 'read') io.refresh() // the printed orders leave the list and the batch appears below, whatever the dialog did
    return printed
  }
  const printBatch = async (id: string) => { await printFrom(`/api/slips/${id}`); io.refresh() }
  /** The office PC's read: the batches not on paper first, then the new work. A batch still not acknowledged is tried at
   * the next read, never in a loop, and never holds up the new orders. The list is read again only when something
   * printed: a refusal answered by a read at once would loop (flow-g, 515 posts in 97 s on the twin). */
  const autoRun = async (work: { batches: string[]; fresh: boolean }, from: string) => {
    let printed = false
    for (const id of work.batches) printed = (await once(`/api/slips/${id}`)).printed || printed
    if (work.fresh) printed = (await printAll(from, 'none')) || printed
    if (printed) io.refresh()
  }
  return { printFrom, printAll, printBatch, autoRun }
}
