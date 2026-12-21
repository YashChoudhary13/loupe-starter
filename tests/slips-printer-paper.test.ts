import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/(shell)/dispatch/print/actions', () => ({ retryProgressAction: vi.fn(), retryPageAction: vi.fn(), printWithRollStickerAction: vi.fn(), answerStillHereAction: vi.fn() }))
import { ACK_LIMIT_MS, autoWork, HOLD_LIST_JOB, PAPER_EVERY_MS, PAPER_LATE, PAPER_WAIT_MS, printer, reprintJob, type PrinterIO } from '@/components/slips/printer'
import { paperCameOut, PrintScreen, printDocument, TITLE_BACK_MS, type PrintScreenProps } from '@/components/slips/PrintScreen'

/** D212: the page waits for the printer's word after each hand-off, names the print job after the batch, and the office
 * PC prints again by itself only what the server allows. A pretend server and print, as in slips-printer.test.ts. */
type Answer = { status?: number; body?: string; batch?: string; left?: number } | 'down'
/** `answers` per path, or a function of the path (a server whose answers depend on what happened); `slow` ms a call takes
 * on the page's clock, which `sleep` moves too; `office`: the office PC's own page. */
function page(answers: Record<string, Answer[]> | ((path: string, init?: RequestInit) => Answer | undefined), options: { slow?: (path: string) => number; office?: boolean } = {}) {
  const posts: string[] = [], prints: { html: string; jobName?: string }[] = [], notes: (string | null)[] = [], slept: number[] = [], headers: Record<string, string>[] = [], sent: { path: string; headers: Record<string, string> }[] = [], limits: number[] = []
  let refreshes = 0, ids = 0
  const clock = { now: 0 }
  const io: PrinterIO = {
    fetch: async (path, init) => {
      posts.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('/ack')) headers.push({ ...(init?.headers as Record<string, string>) })
      sent.push({ path, headers: { ...(init?.headers as Record<string, string>) } })
      clock.now += options.slow?.(path) ?? 0
      const answer = (typeof answers === 'function' ? answers(path, init) : answers[path]?.shift()) ?? { status: path.endsWith('/ack') ? 204 : 404 }
      if (answer === 'down') throw new TypeError('fetch failed')
      return new Response(answer.status === 204 || answer.status === 202 ? null : answer.body ?? '', { status: answer.status ?? 200, headers: { ...(answer.batch ? { 'x-loupe-batch': answer.batch } : {}), 'x-loupe-left': String(answer.left ?? 0) } })
    },
    printDocument: async (html, handed, jobName) => { handed?.(); prints.push({ html, jobName }) },
    stage: () => {}, note: note => { notes.push(note) }, left: () => {}, refresh: () => { refreshes++ }, sleep: async ms => { slept.push(ms); clock.now += ms },
    unrecorded: () => {}, timer: (_then, ms) => { limits.push(ms); return () => {} }, now: () => clock.now, office: options.office, newId: () => `hand-${++ids}`,
  }
  return { run: printer(io), posts, prints, notes, slept, headers, sent, limits, clock, refreshes: () => refreshes }
}
const doc = (batch: string, left = 0): Answer => ({ body: `<html>${batch}</html>`, batch, left })
const word = (state: string, note = `${state} note`): Answer => ({ body: JSON.stringify({ state, note }) })
const HANDED: Answer = { status: 202 }

describe('the page waits for the printer\'s word after a hand-off (paper watch on)', () => {
  it('asks every 2 s, shows each word, and counts the batch as printed only when the printer printed it', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word('waiting', '16 slips sent to the printer; Loupe waits for the printer before it prints anything else.'), word('printing'), word('printed', '16 slips came out of the printer.')] })
    await p.run.autoRun({ batches: ['b1'], fresh: false }, '')
    expect(p.posts).toEqual(['GET /api/slips/b1', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper', 'GET /api/slips/b1/paper', 'GET /api/slips/b1/paper'])
    expect(p.slept).toEqual([PAPER_EVERY_MS, PAPER_EVERY_MS]); expect(PAPER_EVERY_MS).toBe(2000)
    expect(p.notes).toEqual([null, '16 slips sent to the printer; Loupe waits for the printer before it prints anything else.', 'printing note', '16 slips came out of the printer.'])
    expect(p.refreshes()).toBe(1) // printed: the list is read again
  })
  it('the acknowledgement says the page named the job, and whether it is the office PC\'s own page (finding 3)', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')] })
    await p.run.printBatch('b1')
    expect(p.headers).toEqual([{ 'x-loupe-named': '1', 'x-loupe-hand': 'hand-1', 'x-loupe-hand-age': '0' }])
    const office = page({ '/api/slips/b1': [doc('b1')] }, { office: true })
    await office.run.printBatch('b1')
    expect(office.headers).toEqual([{ 'x-loupe-named': '1', 'x-loupe-office': '1', 'x-loupe-hand': 'hand-1', 'x-loupe-hand-age': '0' }])
  })
  it('second review, ruling 2: every acknowledgement of one hand-off carries its id and how long ago it happened, later reads too', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }], '/api/slips/b1/paper': [{ status: 404 }] }, { slow: path => (path.endsWith('/ack') ? 1_000 : 0) })
    await p.run.autoRun({ batches: ['b1'], fresh: false }, '') // three tries fail; a Loupe without the paper route: kept as printed here, not recorded
    p.clock.now += 180_000
    await p.run.autoRun({ batches: ['b1'], fresh: false }, '') // the next read tries the acknowledgement again: the same hand-off
    expect(p.headers.map(header => header['x-loupe-hand'])).toEqual(['hand-1', 'hand-1', 'hand-1', 'hand-1'])
    expect(p.headers.map(header => Number(header['x-loupe-hand-age']))).toEqual([0, 2_000, 5_000, 186_000])
  })
  it('second review, ruling 7: the 10 minutes count from the hand-off, so slow first acknowledgement tries are inside them', async () => {
    const p = page(path => (path === '/api/slips/b1' ? doc('b1') : path.endsWith('/ack') ? { status: 500 } : path.endsWith('/paper') ? word('waiting') : undefined), { slow: path => (path.endsWith('/ack') ? ACK_LIMIT_MS : 0) })
    await p.run.printBatch('b1')
    expect(p.clock.now).toBeLessThanOrEqual(PAPER_WAIT_MS + ACK_LIMIT_MS) // never 10 minutes after the first three tries' 48 s
  })
  it('finding 2 (R4): the office PC asks the server before each reprint of its read, across the waits; a refusal prints nothing and the read goes on', async () => {
    const server = { bOnPaper: false }
    let aPolls = 0
    const p = page(path => {
      if (path === '/api/slips/a') return doc('a')
      if (path === '/api/slips/b') return server.bOnPaper ? { status: 409, body: 'Not printed again: it is on paper already.' } : doc('b')
      if (path === '/api/slips/c') return doc('c')
      if (path.endsWith('/ack')) return HANDED
      if (path === '/api/slips/a/paper') { aPolls++; if (aPolls === 30) server.bOnPaper = true; return word(aPolls < 60 ? 'printing' : 'printed') }
      return word('printed')
    })
    await p.run.autoRun({ batches: ['a', 'b', 'c'], fresh: false }, '')
    expect(server.bOnPaper).toBe(true); expect(p.prints.map(print => print.html)).toEqual(['<html>a</html>', '<html>c</html>'])
    expect(p.sent.filter(call => /^\/api\/slips\/[abc]$/.test(call.path)).map(call => [call.path, call.headers['x-loupe-auto']])).toEqual([['/api/slips/a', '1'], ['/api/slips/b', '1'], ['/api/slips/c', '1']])
    expect(p.notes).toContain('Not printed again: it is on paper already.')
    const person = page({ '/api/slips/b': [doc('b')] })
    await person.run.printBatch('b') // a person's Print now carries no flag: the server applies the person's rule
    expect(person.sent[0]!.headers['x-loupe-auto']).toBeUndefined()
  })
  it('marks every automatic bulk post, and neither button on the same office PC', async () => {
    const p = page({ '/api/slips': [doc('a', 1), doc('b'), doc('c'), doc('d')] }, { office: true })
    await p.run.read({ batches: [], fresh: true }, '')
    await p.run.printAll('')
    await p.run.printOne('1')
    expect(p.sent.filter(call => call.path === '/api/slips').map(call => call.headers['x-loupe-auto'])).toEqual(['1', '1', undefined, undefined])
  })
  it('never two jobs handed back to back: the next pages of a run are asked for only after the printer spoke', async () => {
    const p = page({ '/api/slips': [doc('b1', 1), doc('b2', 0)], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word('waiting'), word('printed')], '/api/slips/b2/ack': [HANDED], '/api/slips/b2/paper': [word('printed')] })
    await p.run.printAll('')
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper', 'GET /api/slips/b1/paper', 'POST /api/slips', 'POST /api/slips/b2/ack', 'GET /api/slips/b2/paper'])
    const q = page({ '/api/slips/b0': [doc('b0')], '/api/slips/b0/ack': [HANDED], '/api/slips/b0/paper': [word('missing')], '/api/slips': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word('printed')] })
    await q.run.read({ batches: ['b0'], fresh: true }, '') // the office PC's read: a batch not on paper, then new orders
    expect(q.posts.indexOf('POST /api/slips')).toBeGreaterThan(q.posts.indexOf('GET /api/slips/b0/paper'))
  })
  it('missing, failed, cancelled and unchecked end the wait without counting as paper; the office PC\'s read decides what prints again', async () => {
    for (const state of ['missing', 'failed', 'cancelled', 'unchecked']) {
      const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word(state)] })
      await p.run.autoRun({ batches: ['b1'], fresh: false }, '')
      expect(p.prints).toHaveLength(1); expect(p.refreshes()).toBe(0); expect(p.notes.at(-1)).toBe(`${state} note`)
    }
  })
  it('finding 5 (R5): stops after 10 minutes on the page\'s clock however slow each answer is, never offering Print now', async () => {
    for (const slow of [3_000, 14_900]) {
      const p = page(path => (path === '/api/slips/b1' ? doc('b1') : path.endsWith('/ack') ? HANDED : path.endsWith('/paper') ? word('stuck') : undefined), { slow: path => (path.endsWith('/paper') ? slow : 0) })
      await p.run.printBatch('b1')
      expect(p.clock.now).toBeGreaterThanOrEqual(PAPER_WAIT_MS); expect(p.clock.now).toBeLessThanOrEqual(PAPER_WAIT_MS + ACK_LIMIT_MS)
      expect(p.limits.at(-1)).toBeLessThanOrEqual(ACK_LIMIT_MS); expect(Math.min(...p.limits)).toBeLessThan(ACK_LIMIT_MS) // the last calls are cut to what is left
      expect(p.notes.at(-1)).toBe(PAPER_LATE); expect(PAPER_LATE).not.toMatch(/Print now/)
    }
    const flaky = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': ['down', word('printed')] })
    await flaky.run.printBatch('b1')
    expect(flaky.posts.filter(post => post.endsWith('/paper'))).toHaveLength(2) // a call that fails is asked again
  })
  it('finding 6 (R6): a failed acknowledgement never lets the next job go: it is tried again inside the wait until it lands', async () => {
    const p = page({ '/api/slips': [doc('b1', 1), doc('b2')], '/api/slips/b1/ack': [{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }, HANDED], '/api/slips/b1/paper': [{ status: 503 }, word('waiting'), word('printed')], '/api/slips/b2/ack': [HANDED], '/api/slips/b2/paper': [word('printed')] })
    await p.run.printAll('')
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack', 'POST /api/slips/b1/ack', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper',
      'POST /api/slips', 'POST /api/slips/b2/ack', 'GET /api/slips/b2/paper'])
    // only `off`, or a Loupe without the paper route (404), goes on at once, as before D212
    for (const answer of [word('off', ''), { status: 404 }] as Answer[]) {
      const q = page({ '/api/slips': [doc('b1', 1), doc('b2')], '/api/slips/b1/ack': [{ status: 500 }, { status: 500 }, { status: 500 }], '/api/slips/b1/paper': [answer] })
      await q.run.printAll('')
      expect(q.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack', 'POST /api/slips/b1/ack', 'POST /api/slips/b1/ack', 'GET /api/slips/b1/paper', 'POST /api/slips', 'POST /api/slips/b2/ack'])
    }
    // never landing: the page gives up after 10 minutes, keeps the batch as printed here and not recorded, and goes on
    const lost = page(path => (path === '/api/slips/b1' ? doc('b1') : path.endsWith('/ack') ? { status: 500 } : path.endsWith('/paper') ? 'down' : undefined))
    await lost.run.printBatch('b1')
    expect(lost.clock.now).toBeGreaterThanOrEqual(PAPER_WAIT_MS); expect(lost.notes.at(-1)).toBe(PAPER_LATE)
  })
  it('off (the switch turned off meanwhile) ends the wait at once as paper; without the switch the page never asks at all', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word('off', '')] })
    await p.run.autoRun({ batches: ['b1'], fresh: false }, '')
    expect(p.slept).toEqual([]); expect(p.refreshes()).toBe(1)
    const off = page({ '/api/slips': [doc('b1', 1), doc('b2')] }) // the acknowledgement answers 204, as before D212
    await off.run.printAll('')
    expect(off.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack', 'POST /api/slips', 'POST /api/slips/b2/ack']); expect(off.slept).toEqual([])
  })
  it('review 3, finding 1: every print gets its own job name: a batch\'s, the hold list\'s, a one-order reprint\'s (Print one too)', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/hold-list': [{ body: '<html>hold</html>' }], '/api/slips/order/20': [{ body: '<html>20</html>' }], '/api/slips': [{ body: '<html>20 again</html>' }, doc('b2')] })
    await p.run.printBatch('b1'); await p.run.printFrom('/api/slips/hold-list', { method: 'POST' }, HOLD_LIST_JOB); await p.run.printFrom('/api/slips/order/20', undefined, reprintJob('20'))
    await p.run.printOne('Qimati20') // a printed order: the server answers with its stored slip, no batch
    await p.run.printOne('21') // a new first slip: its batch names it
    expect(p.prints.map(print => print.jobName)).toEqual(['Qimati slips b1', 'Qimati hold list', 'Qimati reprint 20', 'Qimati reprint 20', 'Qimati slips b2'])
  })
})

describe('the office PC prints again by itself only what the server allows', () => {
  it('a batch marked not to print by itself is left out; without the paper watch (no flag) every batch prints, as before', () => {
    const read = (unacked: { id: string; auto?: boolean }[], due = true) => autoWork({ auto: { due }, truncated: false, rows: 0, due: 0, unacked })
    expect(read([{ id: 'b0' }, { id: 'b1' }])).toEqual({ batches: ['b0', 'b1'], fresh: false })
    expect(read([{ id: 'b0', auto: false }, { id: 'b1', auto: true }])).toEqual({ batches: ['b1'], fresh: false })
    expect(read([{ id: 'b0', auto: false }], false)).toBeNull() // at the printer, or waiting for a person (3 tries done): nothing to do
  })
})

describe('the job name on the page\'s title', () => {
  function fakeDocument(options: { throwOnPrint?: boolean } = {}) {
    type Frame = { id: string; title: string; style: Record<string, string>; srcdoc: string; isConnected: boolean; onload: (() => void) | null; contentWindow: { focus(): void; print(): void } | null; setAttribute(): void; remove(): void }
    const frames: Frame[] = [], printedUnder: string[] = []
    const document = {
      title: 'Fulfilment',
      getElementById: (id: string) => frames.find(frame => frame.id === id && frame.isConnected) ?? null,
      createElement: (): Frame => { const frame: Frame = { id: '', title: '', style: {}, srcdoc: '', isConnected: false, onload: null, contentWindow: null, setAttribute: () => {}, remove: () => { frame.isConnected = false; frame.contentWindow = null } }; return frame },
      body: { append: (frame: Frame) => { frame.isConnected = true; frame.contentWindow = { focus: () => {}, print: () => { printedUnder.push(document.title); if (options.throwOnPrint) throw new Error('print failed') } }; frames.push(frame) } },
    }
    return { document, frames, printedUnder }
  }
  async function withDocument(dom: ReturnType<typeof fakeDocument>, work: () => Promise<void>) {
    vi.useFakeTimers(); vi.stubGlobal('document', dom.document)
    try { await work() } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  }
  it('is the top title while print() runs, and comes back 3 s after it returns, never sooner', async () => {
    const dom = fakeDocument()
    await withDocument(dom, async () => {
      const done = printDocument('<html>', () => {}, 'Qimati slips b1'); dom.frames[0]!.onload!(); await done
      expect(dom.printedUnder).toEqual(['Qimati slips b1']); expect(dom.document.title).toBe('Qimati slips b1')
      await vi.advanceTimersByTimeAsync(TITLE_BACK_MS - 1); expect(dom.document.title).toBe('Qimati slips b1')
      await vi.advanceTimersByTimeAsync(1); expect(dom.document.title).toBe('Fulfilment')
    })
  })
  it('comes back when print() throws, and two prints inside 3 s end on the page\'s own title', async () => {
    const broken = fakeDocument({ throwOnPrint: true })
    await withDocument(broken, async () => {
      const done = printDocument('<html>', () => {}, 'Qimati slips b1'); expect(() => broken.frames[0]!.onload!()).toThrow('print failed')
      await vi.advanceTimersByTimeAsync(TITLE_BACK_MS); expect(broken.document.title).toBe('Fulfilment'); void done
    })
    const two = fakeDocument()
    await withDocument(two, async () => {
      const first = printDocument('<html>', () => {}, 'Qimati slips b1'); two.frames[0]!.onload!(); await first
      await vi.advanceTimersByTimeAsync(1000)
      const second = printDocument('<html>', () => {}, 'Qimati slips b2'); two.frames[1]!.onload!(); await second
      expect(two.printedUnder).toEqual(['Qimati slips b1', 'Qimati slips b2'])
      await vi.advanceTimersByTimeAsync(TITLE_BACK_MS); expect(two.document.title).toBe('Fulfilment')
    })
  })
  it('a print without a job name prints under the page\'s own title, even within 3 s of a batch\'s print (finding 11)', async () => {
    const dom = fakeDocument()
    await withDocument(dom, async () => {
      const batch = printDocument('<html>', () => {}, 'Qimati slips b1'); dom.frames[0]!.onload!(); await batch
      await vi.advanceTimersByTimeAsync(1000)
      const hold = printDocument('<html>hold'); dom.frames[1]!.onload!(); await hold
      expect(dom.printedUnder).toEqual(['Qimati slips b1', 'Fulfilment'])
      await vi.advanceTimersByTimeAsync(TITLE_BACK_MS); expect(dom.document.title).toBe('Fulfilment')
    })
  })
})

describe('the screen with the paper watch on', () => {
  const props = (changes: Partial<PrintScreenProps> = {}): PrintScreenProps => ({ rows: [], leftOut: [], unprinted: 0, truncated: false, oldest: null, batches: [], ...changes })
  const render = (p: PrintScreenProps) => renderToString(createElement(PrintScreen, p)).replace(/<!-- -->/g, '')
  it('a batch not on paper says what the printer said, with "Paper came out" beside Print now', () => {
    const html = render(props({ unacked: [{ id: 'b2', count: 16, printedAt: '2026-12-14T05:00:00Z', first: 6201, last: 6216, paper: { state: 'stuck', note: 'Printer needs attention: paper out. 16 slips wait in its queue and print once it is fixed.' }, auto: false }] }))
    expect(html).toContain('Printer needs attention: paper out.'); expect(html).not.toContain('never handed to the printer')
    expect(html).toMatch(/>Paper came out<\/button>/); expect(html).toMatch(/>Print now<\/button>/)
    const never = render(props({ unacked: [{ id: 'b3', count: 2, printedAt: '2026-12-14T05:00:00Z', first: 1, last: 2, paper: null, auto: true }] }))
    expect(never).toContain('never handed to the printer'); expect(never).not.toContain('Paper came out')
  })
  it('finding 9: Print now and Reprint are off while a job of the batch may be on its way; on for missing or not checked', () => {
    const one = (state: string) => render(props({ unacked: [{ id: 'b2', count: 2, printedAt: '2026-12-14T05:00:00Z', first: 1, last: 2, paper: { state, note: `${state} note` }, auto: false }] }))
    for (const state of ['printing', 'stuck', 'waiting']) expect(one(state)).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Print now<\/button>/)
    for (const state of ['missing', 'unchecked', 'failed']) expect(one(state)).not.toMatch(/disabled=""[^>]*>Print now/)
    const batch = { id: 'b1', printedBy: 'office', printedAt: '2026-12-14T05:00:00Z', count: 16, fromNumber: null, first: 6201, last: 6216, baseline: 0, failed: [] }
    expect(render(props({ batches: [{ ...batch, paper: 'sent to the printer, not on paper yet', atPrinter: true }] }))).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Reprint<\/button>/)
    expect(render(props({ batches: [{ ...batch, paper: 'on paper', atPrinter: false }] }))).not.toMatch(/<button type="button"[^>]*disabled=""[^>]*>Reprint<\/button>/)
  })
  it('finding 10: the Not on paper list says how many more batches it does not show', () => {
    const listed = { id: 'b2', count: 2, printedAt: '2026-12-14T05:00:00Z', first: 1, last: 2, paper: { state: 'unchecked', note: 'n' }, auto: false }
    expect(render(props({ unacked: [listed], unackedMore: 4 }))).toContain('And 4 more batches not on paper, shown once these are settled.')
    expect(render(props({ unacked: [listed] }))).not.toContain('more batch')
  })
  it('"Paper came out" posts to the batch\'s paper route from this page and shows the answer', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('Recorded as on paper.', { status: 200 }) })
    try {
      expect(await paperCameOut('b2')).toEqual({ ok: true, message: 'Recorded as on paper.' })
      expect(calls).toEqual([{ url: '/api/slips/b2/paper', init: { method: 'POST', credentials: 'same-origin' } }])
    } finally { vi.unstubAllGlobals() }
  })
  it('a closed batch says so among the printed batches, never "on paper"', () => {
    const batch = { id: 'b1', printedBy: 'office', printedAt: '2026-12-14T05:00:00Z', count: 16, fromNumber: null, first: 6201, last: 6216, baseline: 0, failed: [], paper: 'closed with no paper: each order has a newer slip' }
    const html = render(props({ batches: [batch] }))
    expect(html).toContain(' · closed with no paper: each order has a newer slip'); expect(html).not.toContain(' · on paper')
  })
  it('the printed batches say whether each is on paper or only sent to the printer; without the switch, as before', () => {
    const batch = { id: 'b1', printedBy: 'office', printedAt: '2026-12-14T05:00:00Z', count: 16, fromNumber: null, first: 6201, last: 6216, baseline: 0, failed: [] }
    const html = render(props({ batches: [{ ...batch, paper: 'sent to the printer, not on paper yet' }, { ...batch, id: 'b0', paper: 'on paper' }] }))
    expect(html).toContain(' · sent to the printer, not on paper yet'); expect(html).toContain(' · on paper')
    expect(render(props({ batches: [batch] }))).not.toMatch(/on paper|sent to the printer/)
  })
})
