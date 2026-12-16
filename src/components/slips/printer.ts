/**
 * The Print slips page's printing as plain functions, so the tests run it without a browser (D192, design 2.4 points 36
 * and 37). One print at a time; every document handed to the print is acknowledged, the acknowledgement awaited with
 * bounded tries and, when it fails, tried again at each read without printing the paper again; the page posts again while
 * the server says pages are left; the office PC's page prints a batch that never reached paper before anything new.
 * D212: with the paper watch on, a hand-off waits for the printer's word before the next print is asked for.
 */
export type Stage = 'idle' | 'preparing' | 'printing'
export interface PrinterIO {
  fetch(path: string, init?: RequestInit): Promise<Response>
  /** Opens the print on a slip document; `handed` runs just before the print is called, never for a frame already gone.
   * `jobName` (D212): the page's title while it prints, which kiosk Chrome gives the Windows print job. */
  printDocument(html: string, handed?: () => void, jobName?: string): Promise<void>
  stage(stage: Stage): void
  note(note: string | null): void
  left(left: number): void
  refresh(): void
  sleep(ms: number): Promise<void>
  /** The batches whose paper came out on this page but whose acknowledgement failed (the lead's ruling, after review-b). */
  unrecorded(batchIds: string[]): void
  /** Runs `then` after `ms`; answers a function that cancels it. The browser's own timer unless given, so tests drive
   * the time limits with a fake one. */
  timer?(then: () => void, ms: number): () => void
  /** The page's clock in ms (`Date.now` unless given): D212's 10-minute wait is measured on it, so tests drive it. */
  now?(): number
  /** D212: this is the office PC's own page (?auto), the one in front of the printer the paper watch sees. */
  office?: boolean
  /** D212: a new hand-off id (`crypto.randomUUID` unless given). */
  newId?(): string
}
/** D212: one hand-off of a batch to the print: the page's id for it, sent with every acknowledgement of it, and its moment. */
interface Hand { id: string; at: number }
/** Point 36: a request works at most 60 s; the page posts again while pages are left, at most this many times in a row. */
export const ROUNDS = 20
const ACK_TRIES = 3
/** The lead's named limits: a call that never answers (a connection stalled without a reset) must not hold the page's
 * guard, and with it every read and click, until a reload. The whole call counts, its body too. 110 s: point 36's 60 s of
 * work and the In-progress marks, just past Cloudflare's 100 s. */
export const PRINT_LIMIT_MS = 110_000
export const ACK_LIMIT_MS = 15_000
const LATE = 'Loupe did not answer in time. Nothing is lost: the print is tried again by itself at the next read.'
const CUT = 'Loupe took too long to answer. Nothing is lost: the slips it made print by themselves on the office PC within 5 minutes, or press Print now under Not on paper.'
const BUSY = 'One print at a time: another print was already on its way. Try again in a moment.'
/** Any other answer that printed nothing (an HTML 503, an empty 500). Never "reload": the page keeps the batches it printed
 * and could not record, and the office PC tries again by itself (flow-c on the twin, 7 Dec). */
const FAILED = 'Loupe could not print. Try the click again, or wait: the office PC tries again by itself at its next read.'
/** D212: after a hand-off the page asks for the printer's word every 2 s, 10 minutes at most on the page's clock however
 * slow each answer is, before anything else is handed; these words are final for now (the office PC's read decides what
 * prints again). */
export const PAPER_EVERY_MS = 2_000
export const PAPER_WAIT_MS = 10 * 60_000
const PAPER_FINAL: ReadonlySet<string> = new Set(['printed', 'failed', 'cancelled', 'missing', 'unchecked', 'closed', 'off'])
/** The wait ends without a final word only while the job may still be on its way, when Print now is refused: never offer it. */
export const PAPER_LATE = 'Not confirmed by the printer after 10 minutes; nothing else waited longer for it. Press "Paper came out" under Not on paper once you hold the slips.'
/** D212 (review 3): every print this page starts has its own Windows job name, so a job under the page's own tab title can
 * only be a print whose name did not take. A batch's is `Qimati slips <id>` (the watch reads it); these name no batch. */
export const HOLD_LIST_JOB = 'Qimati hold list'
/** D215: a courier's last check before its pickup, from the same hook as the hold list. */
export const CHECK_PATH = '/api/slips/last-check', CHECK_JOB = 'Qimati check before the pickup'
export const reprintJob = (order: string) => `Qimati reprint ${order}`
/** Shown for a batch printed on this page whose acknowledgement failed. */
export const PRINTED_NOT_RECORDED = 'Printed here, not recorded. Press Print now only if the paper did not come out.'

/** The words for an answer that printed nothing. Cloudflare's own page for a request it cut is HTML and never shown. */
export function noteFor(status: number, body: string): string {
  if (/^\s*</.test(body) || !body.trim()) return status === 524 || status === 504 || status === 502 ? CUT : FAILED
  return body
}

/** What one read of the office PC's page (?auto) prints: every batch not on paper, at any hour; then, before the cutoff,
 * new orders or pages due. null: nothing. */
export function autoWork(read: { auto: { due: boolean } | null; error?: string; truncated: boolean; rows: number; due: number; unacked: readonly { id: string; auto?: boolean }[] }): { batches: string[]; fresh: boolean } | null {
  if (!read.auto || read.error) return null
  const fresh = read.auto.due && !read.truncated && (read.rows > 0 || read.due > 0)
  // D212: a batch the printer has, or that waits for a person, is never printed again by itself (`auto` false).
  const batches = read.unacked.filter(batch => batch.auto !== false).map(batch => batch.id)
  return batches.length || fresh ? { batches, fresh } : null
}

const browserTimer = (then: () => void, ms: number) => { const id = setTimeout(then, ms); return () => clearTimeout(id) }

export function printer(io: PrinterIO) {
  let busy = false, ownRead = false, running = false
  // The lead's ruling after review-b: the page retries the acknowledgement, never the paper. A batch whose paper came out
  // here and whose acknowledgement failed is kept for as long as the page is open: never printed again by itself, its
  // acknowledgement tried once at each scheduled read, shown as printed here and not recorded. A reload forgets it; that
  // is the one way the same batch prints by itself again (the known ceiling).
  const unrecorded = new Map<string, Hand>() // D212: with its hand-off, so a later acknowledgement is the same hand-off
  const keep = (batch: string, acked: boolean, hand?: Hand) => {
    if (acked ? !unrecorded.delete(batch) : unrecorded.has(batch)) return
    if (!acked) unrecorded.set(batch, hand ?? { id: newId(), at: clock() })
    io.unrecorded([...unrecorded.keys()])
  }
  /** One call under a time limit kept by the page's timer: the signal goes to fetch, and the work (the body read too) is
   * raced against it, so a body that stalls after its headers runs out as well. Throws LATE when the limit came first. */
  const limited = async <T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController()
    let late!: () => void
    const ranOut = new Promise<never>((_, reject) => { late = () => { controller.abort(); reject(new Error(LATE)) } })
    ranOut.catch(() => undefined) // only ever read through the race below
    const cancel = (io.timer ?? browserTimer)(late, ms)
    try { return await Promise.race([work(controller.signal), ranOut]) } finally { cancel() }
  }
  /** Point 37: awaited with bounded tries, so the next read never prints a batch twice because one post was lost. D212:
   * `X-Loupe-Named` says this page named the print job after the batch; 'handed' (202) = the paper watch is on and the
   * printer's word is still to come. */
  const clock = () => (io.now ? io.now() : Date.now())
  const newId = () => (io.newId ? io.newId() : crypto.randomUUID())
  /** A call's limit inside the 10-minute wait: never past its end. */
  const within = (until?: number) => (until === undefined ? ACK_LIMIT_MS : Math.max(1, Math.min(ACK_LIMIT_MS, until - clock())))
  const ack = async (batch: string, hand: Hand, tries = ACK_TRIES, until?: number): Promise<boolean | 'handed'> => {
    for (let at = 1; at <= tries; at++) {
      try {
        // D212: every try of one hand-off carries its id and how long ago it happened, so it is one hand-off at its own moment.
        const headers = { 'x-loupe-named': '1', ...(io.office ? { 'x-loupe-office': '1' } : {}), 'x-loupe-hand': hand.id, 'x-loupe-hand-age': String(Math.max(0, Math.round(clock() - hand.at))) }
        const response = await limited(within(until), signal => io.fetch(`/api/slips/${batch}/ack`, { method: 'POST', credentials: 'same-origin', headers, signal }))
        if (response.ok) return response.status === 202 ? 'handed' : true
      } catch { /* tried again */ }
      if (at < tries) await io.sleep(1000 * at)
    }
    return false
  }
  /** D212: the printer's word on a batch: its state, 'none' from a Loupe without the paper route (404, or no word at all),
   * or null when the call failed. Each word is shown as it comes, so the page says it waits for the printer. */
  const ask = async (batch: string, until: number): Promise<string | 'none' | null> => {
    try {
      const answer = await limited(within(until), async signal => {
        const response = await io.fetch(`/api/slips/${batch}/paper`, { credentials: 'same-origin', signal })
        if (response.status === 404) return 'none' as const
        if (!response.ok) return null
        const body = (await response.json().catch(() => null)) as { state?: unknown; note?: unknown } | null
        return body && typeof body.state === 'string' ? body : ('none' as const)
      })
      if (answer === null || answer === 'none') return answer
      if (typeof answer.note === 'string' && answer.note) io.note(answer.note)
      return answer.state as string
    } catch { return null }
  }
  /** D212, after a hand-off that was not simply acknowledged as before (204): nothing else is handed until the printer has
   * spoken or 10 minutes passed on the page's clock (finding 5). A failed acknowledgement does not let the next job go
   * (finding 6): it is tried again inside the wait, and only `off`, or a Loupe without the paper route, goes on at once,
   * as before D212. Answers whether the batch is on paper (or the watch is off). */
  const waitPaper = async (batch: string, acked: false | 'handed', hand: Hand): Promise<boolean> => {
    const until = hand.at + PAPER_WAIT_MS // from the hand-off, so its first acknowledgement tries are inside the 10 minutes
    for (;;) {
      const word = await ask(batch, until)
      if (acked === false) {
        if (word === 'off' || word === 'none') { keep(batch, false, hand); return true } // as before D212: printed here, not recorded
        if (word === 'printed') { keep(batch, true); return true } // on paper whatever happened to the acknowledgement
      } else if (word !== null && word !== 'none' && PAPER_FINAL.has(word)) return word === 'printed' || word === 'off'
      if (clock() >= until) { io.note(PAPER_LATE); if (acked === false) keep(batch, false, hand); return false }
      await io.sleep(PAPER_EVERY_MS)
      if (acked === false) {
        const again = await ack(batch, hand, 1, until)
        if (again === true) { keep(batch, true); return true }
        if (again === 'handed') { keep(batch, true); acked = 'handed' }
      }
    }
  }
  /** One print at a time (the lead, after review-g): set before anything else and cleared at the end, so a click and an
   * automatic print landing in the same render never lose or double a print. A second call returns at once, before any
   * fetch: nothing is claimed, made or acknowledged for it. Answers how many pages the server did not reach. */
  const once = async (path: string, init?: RequestInit, name?: string): Promise<{ left: number; printed: boolean }> => {
    if (busy) { io.note(BUSY); return { left: 0, printed: false } }
    busy = true
    io.stage('preparing'); io.note(null)
    try {
      const { response, body } = await limited(PRINT_LIMIT_MS, async signal => {
        const response = await io.fetch(path, { credentials: 'same-origin', ...init, signal })
        return { response, body: await response.text() }
      })
      const left = Number(response.headers.get('x-loupe-left') ?? 0) || 0
      if (!response.ok) { io.note(noteFor(response.status, body)); return { left, printed: false } }
      io.stage('printing')
      const batch = response.headers.get('x-loupe-batch'), pending: { handed?: true; ack?: Promise<boolean | 'handed'>; hand?: Hand } = {}
      await io.printDocument(body, () => { pending.handed = true; if (batch) { pending.hand = { id: newId(), at: clock() }; pending.ack = ack(batch, pending.hand, ACK_TRIES, pending.hand.at + PAPER_WAIT_MS) } }, batch ? `Qimati slips ${batch}` : name)
      // A print that never ran (its frame gone before it loaded) is not paper: the batch is offered again at the next read.
      if (!pending.handed) return { left, printed: false }
      const acked = batch && pending.ack ? await pending.ack : true
      if (!batch || acked === true) { if (batch) keep(batch, true); return { left, printed: true } }
      // D212: the next print of this run (or of this read) starts only once the printer has spoken; paper only when it printed.
      if (acked === 'handed') keep(batch, true)
      return { left, printed: await waitPaper(batch, acked, pending.hand!) }
    } catch (cause) { io.note(cause instanceof Error && cause.message === LATE ? LATE : 'Loupe could not be reached. Try again.'); return { left: 0, printed: false } }
    finally { busy = false; io.stage('idle') }
  }
  /** `name`: the Windows job name of a print that names no batch (the hold list, a one-order reprint). */
  const printFrom = async (path: string, init?: RequestInit, name?: string): Promise<number> => (await once(path, init, name)).left
  /** One run of several prints at a time, a click's or a read's (review-b): set before anything else, so a click landing
   * while a read waits between its prints (on an acknowledgement retry) never prints a batch that read prints too. A
   * click is told; a read is left out quietly. */
  const exclusive = async (work: () => Promise<void>, quiet: boolean) => {
    if (running || busy) { if (!quiet) io.note(BUSY); return }
    running = true
    try { await work() } finally { running = false }
  }
  /** Point 36: the page posts again while pages are left, each answer printed as it comes. Answers whether anything printed. */
  const postAll = async (from: string, auto = false): Promise<boolean> => {
    let printed = false
    for (let round = 0; round < ROUNDS; round++) {
      const answer = await once('/api/slips', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(auto ? { 'x-loupe-auto': '1' } : {}) }, body: new URLSearchParams({ from }) })
      printed ||= answer.printed
      io.left(answer.left)
      if (!answer.left) break
    }
    io.left(0)
    return printed
  }
  /** A click: the list is read again whatever came back, so its red pages and notes show. */
  const printAll = (from: string) => exclusive(async () => { await postAll(from); io.refresh() }, false)
  /** One exact order, including a redirect to its stored reprint. Never follow the bulk left-page loop or start bulk
   * work from the refresh this click causes on an auto-print page. Its next scheduled read still runs normally. */
  const printOne = (one: string) => exclusive(async () => {
    // a printed order answers with its stored slip (a redirect to the one-order reprint): named for that order, no batch
    await once('/api/slips', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ one }) }, reprintJob(one.replace(/\D/g, '')))
    ownRead = true; io.refresh()
  }, false)
  const printBatch = (id: string) => exclusive(async () => { await once(`/api/slips/${id}`); io.refresh() }, false)
  /** The office PC's scheduled read (the lead's final rule): the batches not on paper first, then the new work, each item
   * tried once, a failure never stopping the rest, nothing tried twice. A batch whose paper came out here gets only its
   * acknowledgement tried again. Automatic printing never stops by itself: the next scheduled read tries again, the last
   * answer staying on screen. When something printed or was recorded the list is read again to show it, and that read,
   * caused by the page itself, prints nothing (a refusal answered by a read at once looped: flow-g, 515 posts in 97 s). */
  const autoRun = async (work: { batches: string[]; fresh: boolean }, from: string) => {
    let changed = false
    for (const id of work.batches) {
      const hand = unrecorded.get(id)
      if (hand) { const acked = (await ack(id, hand, 1)) !== false; keep(id, acked); changed ||= acked; continue }
      // D212: the server decides at this moment whether this batch may print again by itself (`X-Loupe-Auto`), never this
      // read's list, which may be minutes old after the waits before it (finding 2); a refusal is "nothing printed".
      changed = (await once(`/api/slips/${id}`, { headers: { 'x-loupe-auto': '1' } })).printed || changed
    }
    if (work.fresh) changed = (await postAll(from, true)) || changed
    if (changed) { ownRead = true; io.refresh() }
  }
  /** Every read of the office PC's page comes here, once per read, with its work (or none). One read works at a time
   * (review-b): a read landing while another still works, even while it waits on an acknowledgement outside a print, is
   * left out, so two reads never print one batch; its work comes back at the next scheduled read. */
  const read = async (work: { batches: string[]; fresh: boolean } | null, from: string) => {
    if (ownRead) { ownRead = false; return } // the read this page's own refresh brought: shown, never printed from
    if (work) await exclusive(() => autoRun(work, from), true)
  }
  return { printFrom, printAll, printOne, printBatch, autoRun, read }
}
