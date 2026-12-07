/**
 * The Print slips page's printing as plain functions, so the tests run it without a browser (D192, design 2.4 points 36
 * and 37). One print at a time; every document handed to the print is acknowledged, the acknowledgement awaited with
 * bounded tries and, when it fails, tried again at each read without printing the paper again; the page posts again while
 * the server says pages are left; the office PC's page prints a batch that never reached paper before anything new.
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
  /** The batches whose paper came out on this page but whose acknowledgement failed (the lead's ruling, after review-b). */
  unrecorded(batchIds: string[]): void
}
/** Point 36: a request works at most 60 s; the page posts again while pages are left, at most this many times in a row. */
export const ROUNDS = 20
const ACK_TRIES = 3
const CUT = 'Loupe took too long to answer. Nothing is lost: the slips it made print by themselves on the office PC within 5 minutes, or press Print now under Not on paper.'
const BUSY = 'One print at a time: another print was already on its way. Try again in a moment.'
/** Shown for a batch printed on this page whose acknowledgement failed. */
export const PRINTED_NOT_RECORDED = 'Printed here, not recorded. Press Print now only if the paper did not come out.'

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
  let busy = false, ownRead = false, running = false
  // The lead's ruling after review-b: the page retries the acknowledgement, never the paper. A batch whose paper came out
  // here and whose acknowledgement failed is kept for as long as the page is open: never printed again by itself, its
  // acknowledgement tried once at each scheduled read, shown as printed here and not recorded. A reload forgets it; that
  // is the one way the same batch prints by itself again (the known ceiling).
  const unrecorded = new Set<string>()
  const keep = (batch: string, acked: boolean) => {
    if (acked ? !unrecorded.delete(batch) : unrecorded.has(batch)) return
    if (!acked) unrecorded.add(batch)
    io.unrecorded([...unrecorded])
  }
  /** Point 37: awaited with bounded tries, so the next read never prints a batch twice because one post was lost. */
  const ack = async (batch: string, tries = ACK_TRIES): Promise<boolean> => {
    for (let at = 1; at <= tries; at++) {
      try { if ((await io.fetch(`/api/slips/${batch}/ack`, { method: 'POST', credentials: 'same-origin' })).ok) return true } catch { /* tried again */ }
      if (at < tries) await io.sleep(1000 * at)
    }
    return false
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
      const batch = response.headers.get('x-loupe-batch'), pending: { handed?: true; ack?: Promise<boolean> } = {}
      await io.printDocument(body, () => { pending.handed = true; if (batch) pending.ack = ack(batch) })
      // A print that never ran (its frame gone before it loaded) is not paper: the batch is offered again at the next read.
      if (!pending.handed) return { left, printed: false }
      if (batch && pending.ack) keep(batch, await pending.ack)
      return { left, printed: true }
    } catch { io.note('Loupe could not be reached. Try again.'); return { left: 0, printed: false } }
    finally { busy = false; io.stage('idle') }
  }
  const printFrom = async (path: string, init?: RequestInit): Promise<number> => (await once(path, init)).left
  /** One run of several prints at a time, a click's or a read's (review-b): set before anything else, so a click landing
   * while a read waits between its prints (on an acknowledgement retry) never prints a batch that read prints too. A
   * click is told; a read is left out quietly. */
  const exclusive = async (work: () => Promise<void>, quiet: boolean) => {
    if (running || busy) { if (!quiet) io.note(BUSY); return }
    running = true
    try { await work() } finally { running = false }
  }
  /** Point 36: the page posts again while pages are left, each answer printed as it comes. Answers whether anything printed. */
  const postAll = async (from: string): Promise<boolean> => {
    let printed = false
    for (let round = 0; round < ROUNDS; round++) {
      const answer = await once('/api/slips', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ from }) })
      printed ||= answer.printed
      io.left(answer.left)
      if (!answer.left) break
    }
    io.left(0)
    return printed
  }
  /** A click: the list is read again whatever came back, so its red pages and notes show. */
  const printAll = (from: string) => exclusive(async () => { await postAll(from); io.refresh() }, false)
  const printBatch = (id: string) => exclusive(async () => { await once(`/api/slips/${id}`); io.refresh() }, false)
  /** The office PC's scheduled read (the lead's final rule): the batches not on paper first, then the new work, each item
   * tried once, a failure never stopping the rest, nothing tried twice. A batch whose paper came out here gets only its
   * acknowledgement tried again. Automatic printing never stops by itself: the next scheduled read tries again, the last
   * answer staying on screen. When something printed or was recorded the list is read again to show it, and that read,
   * caused by the page itself, prints nothing (a refusal answered by a read at once looped: flow-g, 515 posts in 97 s). */
  const autoRun = async (work: { batches: string[]; fresh: boolean }, from: string) => {
    let changed = false
    for (const id of work.batches) {
      if (unrecorded.has(id)) { const acked = await ack(id, 1); keep(id, acked); changed ||= acked; continue }
      changed = (await once(`/api/slips/${id}`)).printed || changed
    }
    if (work.fresh) changed = (await postAll(from)) || changed
    if (changed) { ownRead = true; io.refresh() }
  }
  /** Every read of the office PC's page comes here, once per read, with its work (or none). One read works at a time
   * (review-b): a read landing while another still works, even while it waits on an acknowledgement outside a print, is
   * left out, so two reads never print one batch; its work comes back at the next scheduled read. */
  const read = async (work: { batches: string[]; fresh: boolean } | null, from: string) => {
    if (ownRead) { ownRead = false; return } // the read this page's own refresh brought: shown, never printed from
    if (work) await exclusive(() => autoRun(work, from), true)
  }
  return { printFrom, printAll, printBatch, autoRun, read }
}
