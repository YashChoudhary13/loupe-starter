import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/(shell)/dispatch/print/actions', () => ({ retryProgressAction: vi.fn(), retryPageAction: vi.fn(), printWithRollStickerAction: vi.fn(), answerStillHereAction: vi.fn() }))
import { PrintScreen, printDocument, type PrintScreenProps } from '@/components/slips/PrintScreen'

const row = (n: number, mark: PrintScreenProps['rows'][number]['mark'] = 'PACK', detail = '') => ({ id: `gid://shopify/Order/${n}`, number: n, name: `Qimati${n}`, mark, detail, flags: [], how: [], customer: `Buyer ${n}`, phone: '98475 44749', city: 'Jaipur', units: 3, status: 'unfulfilled' })
const props = (changes: Partial<PrintScreenProps> = {}): PrintScreenProps => ({ rows: [row(1), row(2, 'CLUB', 'same customer: 3 (older, in progress)'), row(4, 'HOLD', 'on hold in Shopify')], leftOut: ['Qimati5 (pending)'], unprinted: 3, truncated: false, oldest: 1,
  batches: [{ id: 'b1', printedBy: 'owner', printedAt: '2026-10-10T09:00:00Z', count: 12, fromNumber: null, first: 6098, last: 6110, baseline: 0, failed: [{ name: 'Qimati6100', error: 'Shopify refused.' }] }], ...changes })
const render = (p: PrintScreenProps) => renderToString(createElement(PrintScreen, p)).replace(/<!-- -->/g, '')

describe('Print slips screen', () => {
  it('offers an exact-order form alongside bulk and explains linked first slips', () => {
    const html = render(props())
    expect(html).toContain('Print one order'); expect(html).toContain('aria-label="One order number to print"')
    expect(html).toContain('name="one"'); expect(html).toContain('>Print one</button>')
    expect(html).toContain('Linked first slips need Print all.'); expect(html).toContain('Print 3 slips')
  })
  it('lists the unprinted orders with marks, a form that posts to /api/slips, and the batches with a Reprint button (no link away) and Retry', () => {
    const html = render(props())
    expect(html).toContain('action="/api/slips"'); expect(html).toContain('Print 3 slips')
    expect(html).toContain('PACK 1 · CLUB 1 · HOLD 1 · CLUB + HOLD 0 · 6 units to pack')
    expect(html).toContain('same customer: 3 (older, in progress)'); expect(html).toContain('Left out, payment not received: Qimati5 (pending)')
    expect(html).toContain('>Reprint</button>'); expect(html).not.toContain('href="/api/slips/b1"'); expect(html).toContain('Retry marking 1 order'); expect(html).toContain('Qimati6100 (Shopify refused.)')
    expect(html).toContain('12 slips'); expect(html).toContain('Qimati6098 to Qimati6110')
  })
  it('turns Print off on an incomplete list or when nothing is left', () => {
    expect(render(props({ truncated: true }))).toMatch(/<button type="submit"[^>]*disabled=""/)
    expect(render(props({ rows: [], leftOut: [], unprinted: 0, oldest: null }))).toContain('Every open paid order has a slip.')
  })
  it('lists the pages that did not print with their reason, Retry, the roll sticker for the owner only, and the R3.6 question', () => {
    const waiting: NonNullable<PrintScreenProps['waiting']> = [
      { id: 'p1', name: 'Qimati7', kind: 'slip', state: 'red', red: 'account', reason: 'DTDC has no X numbers left (NO_SERIES_AVAILABLE). Ask DTDC for a new series.', since: '2026-12-07T05:00:00Z', older: null, stopped: false },
      { id: 'p2', name: 'Qimati8', kind: 'released', state: 'red', red: 'answer_lost', reason: 'Look Qimati8 up on DTDC\'s site.', since: '2026-12-04T05:00:00Z', older: null, stopped: true },
      { id: 'p3', name: 'Qimati9', kind: 'slip', state: 'question', red: null, reason: '', since: null, older: 5, stopped: false },
    ]
    const owner = render(props({ waiting, due: 2, needAddress: ['Qimati11'], pairs: [['Qimati12', 'Qimati13']], admin: true }))
    for (const text of ['Waiting · 3 pages', 'Courier not booking', 'NO_SERIES_AVAILABLE', 'Hold -&gt; In progress', 'Answer lost', 'Red for 2 days, so Loupe stopped trying', 'Is Qimati5 still in the office?', '>Still here</button>', '>It has left</button>', '>Retry</button>', '>Print with roll sticker</button>', 'Need Address:</span> Qimati11', 'Qimati12 + Qimati13', 'Print 3 slips and 2 waiting pages']) expect(owner).toContain(text)
    const staff = render(props({ waiting, admin: false }))
    expect(staff).not.toContain('Print with roll sticker'); expect(staff).toContain('>Retry</button>')
    expect(render(props({ waiting, due: 1 }))).not.toMatch(/CHECK COURIER/i)
  })
  it('D215 re-check 3, fix 1: a release waiting for the courier\'s status is named so, with its Retry', () => {
    const waiting: NonNullable<PrintScreenProps['waiting']> = [{ id: 'p4', name: 'Qimati10', kind: 'released', state: 'red', red: 'check', code: 'PROOF_MORNING', reason: 'Waits for the courier\'s morning status (from 9:00 am).', since: '2026-12-07T12:10:00Z', older: null, stopped: false }]
    const html = render(props({ waiting }))
    expect(html).toContain('Waits for the courier</span>'); expect(html).not.toContain('No courier yet'); expect(html).toContain('Waits for the courier&#x27;s morning status (from 9:00 am).'); expect(html).toContain('>Retry</button>')
  })
  it('shows a batch not on paper with one button, and nothing of the kind when every batch was handed to the print (point 37)', () => {
    const html = render(props({ unacked: [{ id: 'b2', count: 3, printedAt: '2026-12-07T05:00:00Z', first: 6201, last: 6203 }] }))
    expect(html).toContain('Not on paper'); expect(html).toContain('3 slips · Qimati6201 to Qimati6203 · made'); expect(html).toContain('never handed to the printer')
    expect(html).toMatch(/<button type="button"[^>]*>Print now<\/button>/)
    expect(render(props())).not.toContain('Not on paper')
  })
  it('D239: with the office print agent printing, the ?auto page says so; a batch waiting for the agent keeps Print now, one at the printer does not', () => {
    const batch = (state: string) => ({ id: 'b2', count: 3, printedAt: '2026-12-07T05:00:00Z', first: 6201, last: 6203, agent: true, auto: false, paper: { state, note: 'x' } })
    const html = render(props({ auto: { due: false, readAt: '10:30', agent: true }, unacked: [batch('waiting')] }))
    expect(html).toContain('The office print agent prints new slips now'); expect(html).not.toContain('Auto print on'); expect(html).not.toMatch(/disabled=""[^>]*>Print now/)
    expect(render(props({ unacked: [batch('printing')] }))).toMatch(/disabled=""[^>]*>Print now/)
    expect(render(props({ unacked: [{ ...batch('waiting'), agent: undefined }] }))).toMatch(/disabled=""[^>]*>Print now/)
  })
  it('keeps Print on when only waiting pages are due', () => {
    expect(render(props({ rows: [], leftOut: [], unprinted: 0, oldest: null, due: 1 }))).toMatch(/<button type="submit"[^>]*>Print 0 slips and 1 waiting page<\/button>/)
  })
})

describe('handing a slip document to the print (point 37)', () => {
  /** Just enough of a browser document for the hidden print frame: a removed frame has no window, as in a browser. */
  function fakeDocument() {
    type Frame = { id: string; title: string; style: Record<string, string>; srcdoc: string; isConnected: boolean; onload: (() => void) | null; contentWindow: { focus(): void; print(): void } | null; setAttribute(): void; remove(): void }
    const frames: Frame[] = [], prints: string[] = []
    const document = {
      getElementById: (id: string) => frames.find(frame => frame.id === id && frame.isConnected) ?? null,
      createElement: (): Frame => {
        const frame: Frame = { id: '', title: '', style: {}, srcdoc: '', isConnected: false, onload: null, contentWindow: null, setAttribute: () => {}, remove: () => { frame.isConnected = false; frame.contentWindow = null } }
        return frame
      },
      body: { append: (frame: Frame) => { frame.isConnected = true; frame.contentWindow = { focus: () => {}, print: () => { prints.push(frame.srcdoc) } }; frames.push(frame) } },
    }
    return { document, frames, prints }
  }
  it('acknowledges a document as it is handed to the print, and never one another print replaced before it loaded', async () => {
    vi.useFakeTimers()
    const dom = fakeDocument()
    vi.stubGlobal('document', dom.document)
    try {
      const handed: string[] = []
      const first = printDocument('first', () => handed.push('first')), second = printDocument('second', () => handed.push('second'))
      dom.frames[1]!.onload!()
      await vi.advanceTimersByTimeAsync(15_000) // the first frame's 15 s fallback fires after it was replaced
      await Promise.all([first, second])
      expect(dom.prints).toEqual(['second']); expect(handed).toEqual(['second'])
    } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })
})
