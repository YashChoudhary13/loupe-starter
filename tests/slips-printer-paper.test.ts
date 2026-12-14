import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/(shell)/dispatch/print/actions', () => ({ retryProgressAction: vi.fn(), retryPageAction: vi.fn(), printWithRollStickerAction: vi.fn(), answerStillHereAction: vi.fn() }))
import { autoWork, PAPER_EVERY_MS, PAPER_POLLS, printer, type PrinterIO } from '@/components/slips/printer'
import { PrintScreen, printDocument, TITLE_BACK_MS, type PrintScreenProps } from '@/components/slips/PrintScreen'

/** D212: the page waits for the printer's word after each hand-off, names the print job after the batch, and the office
 * PC prints again by itself only what the server allows. A pretend server and print, as in slips-printer.test.ts. */
type Answer = { status?: number; body?: string; batch?: string; left?: number } | 'down'
function page(answers: Record<string, Answer[]>) {
  const posts: string[] = [], prints: { html: string; jobName?: string }[] = [], notes: (string | null)[] = [], slept: number[] = [], headers: Record<string, string>[] = []
  let refreshes = 0
  const io: PrinterIO = {
    fetch: async (path, init) => {
      posts.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('/ack')) headers.push({ ...(init?.headers as Record<string, string>) })
      const answer = answers[path]?.shift() ?? { status: path.endsWith('/ack') ? 204 : 404 }
      if (answer === 'down') throw new TypeError('fetch failed')
      return new Response(answer.status === 204 ? null : answer.body ?? '', { status: answer.status ?? 200, headers: { ...(answer.batch ? { 'x-loupe-batch': answer.batch } : {}), 'x-loupe-left': String(answer.left ?? 0) } })
    },
    printDocument: async (html, handed, jobName) => { handed?.(); prints.push({ html, jobName }) },
    stage: () => {}, note: note => { notes.push(note) }, left: () => {}, refresh: () => { refreshes++ }, sleep: async ms => { slept.push(ms) },
    unrecorded: () => {}, timer: () => () => {},
  }
  return { run: printer(io), posts, prints, notes, slept, headers, refreshes: () => refreshes }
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
  it('the acknowledgement says the page named the job, so a page from before D212 is told apart', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')] })
    await p.run.printBatch('b1')
    expect(p.headers).toEqual([{ 'x-loupe-named': '1' }])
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
  it('stops asking after about 10 minutes and says what to do; a call that fails is asked again', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': ['down', ...Array.from({ length: PAPER_POLLS + 5 }, () => word('printing'))] })
    await p.run.printBatch('b1')
    expect(p.posts.filter(post => post.endsWith('/paper'))).toHaveLength(PAPER_POLLS + 1)
    expect(p.slept).toEqual(Array(PAPER_POLLS).fill(PAPER_EVERY_MS)); expect(PAPER_POLLS * PAPER_EVERY_MS).toBe(600_000)
    expect(p.notes.at(-1)).toBe('The printer has not answered for 10 minutes. Press "Paper came out" under Not on paper once you hold the slips, or Print now.')
  })
  it('off (the switch turned off meanwhile) ends the wait at once as paper; without the switch the page never asks at all', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b1/ack': [HANDED], '/api/slips/b1/paper': [word('off', '')] })
    await p.run.autoRun({ batches: ['b1'], fresh: false }, '')
    expect(p.slept).toEqual([]); expect(p.refreshes()).toBe(1)
    const off = page({ '/api/slips': [doc('b1', 1), doc('b2')] }) // the acknowledgement answers 204, as before D212
    await off.run.printAll('')
    expect(off.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack', 'POST /api/slips', 'POST /api/slips/b2/ack']); expect(off.slept).toEqual([])
  })
  it('names the print job after the batch it prints; the hold list, with no batch, keeps the page\'s title', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/hold-list': [{ body: '<html>hold</html>' }] })
    await p.run.printBatch('b1'); await p.run.printFrom('/api/hold-list')
    expect(p.prints.map(print => print.jobName)).toEqual(['Qimati slips b1', undefined])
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
  it('a print without a job name leaves the title alone', async () => {
    const dom = fakeDocument()
    await withDocument(dom, async () => {
      const done = printDocument('<html>'); dom.frames[0]!.onload!(); await done
      expect(dom.printedUnder).toEqual(['Fulfilment'])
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
  it('the printed batches say whether each is on paper or only sent to the printer; without the switch, as before', () => {
    const batch = { id: 'b1', printedBy: 'office', printedAt: '2026-12-14T05:00:00Z', count: 16, fromNumber: null, first: 6201, last: 6216, baseline: 0, failed: [] }
    const html = render(props({ batches: [{ ...batch, paper: 'sent to the printer, not on paper yet' }, { ...batch, id: 'b0', paper: 'on paper' }] }))
    expect(html).toContain(' · sent to the printer, not on paper yet'); expect(html).toContain(' · on paper')
    expect(render(props({ batches: [batch] }))).not.toMatch(/on paper|sent to the printer/)
  })
})
