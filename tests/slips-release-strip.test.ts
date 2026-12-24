import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { slipLines } from '@/lib/flow/numbers'
import { decideParcel } from '@/lib/slips/club'
import { firstPrintedOf, NewPageQueued, paperNumberOf, printSlips, reprintOne, type PrintOutcome } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import type { DocumentPage, SlipDocumentRow, SlipOrder, SlipStrip } from '@/lib/slips/types'
import { as, onHold, print as printClub, swap } from './helpers/club-world'
import { proofReader } from '@/lib/couriers'
import { latePage, type PageFact } from '@/lib/dispatch/auto'
import type { Picked } from '@/lib/couriers/proof'
import { gid, held, order, printWorld, seedRow, T0 } from './helpers/print-world'

/** D215 (R4.5 as the owner changed it on 16 Dec 2026): with RELEASE_STRIP=on a released page is "Order ID: Qimati<n>   Hold ->
 * In progress", the strip and the label (the old header for a courier without one), and no items. Invented orders only. */
afterEach(() => { vi.unstubAllEnvs() })
const stripOn = () => vi.stubEnv('RELEASE_STRIP', 'on')
const doc = (rows: readonly SlipDocumentRow[], orders: readonly SlipOrder[]) => renderSlipDocument({ rows, orders, title: 't', printedBy: 'staff', printedAt: T0.toISOString(), backHref: '/dispatch/print' })
const docOf = (outcome: PrintOutcome) => doc(outcome.rows, outcome.orders)
const print = (w: ReturnType<typeof printWorld>) => printSlips('staff', null, w.deps)
const released = (w: ReturnType<typeof printWorld>, n: number) => w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: 'released', by: 'order-watch' })
const lift = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${o.name.replace(/\D/g, '')}`, status: 'OPEN', holdReasons: [] }] })
const TOP = '<div class=topline>Order ID: Qimati1&nbsp;&nbsp;&nbsp;Hold -&gt; In progress</div>'
const PASTE = '<div class=paste>Paste this label over the old one.</div>'
const TAKE_OFF = '<div class=paste>Take the old label off.</div>'
/** The seeded first slip booked `number`: it reached paper, its label is on the parcel. */
const onPaper = (w: ReturnType<typeof printWorld>, n: number, number: string) => { w.state.pages.get(`seedpageQimati${n}`)!.booked_number = number }
const ITEMS = '<th colspan=2>Items</th>'
const eleven = (n: number): SlipOrder => order(n, { lines: Array.from({ length: 11 }, (_, i) => ({ title: `Piece ${i + 1}`, variantTitle: null, sku: `P${i + 1}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })) })

describe("D230: a special customer's packing note", () => {
  it("prints on the slip, above the order's own note, and is escaped", async () => {
    const w = printWorld({ open: [order(1, { note: 'Gift wrap please', customerNote: 'Double box <no plastic>' }), order(2)] })
    const html = docOf(await print(w))
    expect(html).toContain('<h6>Notes</h6><div>Double box &lt;no plastic&gt;</div><div>Gift wrap please</div>')
    expect(html.match(/<h6>Notes<\/h6>/g)).toHaveLength(1) // none for the other order
  })
})

describe('D215: the released page with RELEASE_STRIP=on', () => {
  it('a parcel whose X number the hold cancelled: the order and Hold -> In progress, the paste line, the strip and the new label; no items, photos or notes', async () => {
    stripOn()
    const w = printWorld({ open: [order(1, { note: 'Gift wrap please' })] })
    // Printed PACK with X1000000001, put on hold after print: the watcher cancelled the number and set held_at (R4.1).
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'], ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
    onPaper(w, 1, 'X1000000001')
    await released(w, 1)
    const outcome = await print(w), html = docOf(outcome)
    expect(outcome.booked).toEqual({ Qimati1: 'X9000000001' })
    expect(w.pagesOf(1).find(p => p.kind === 'released')!.detail).toEqual({ bare: true, dead: 'X1000000001' })
    expect(html).toContain(`<section class="slip PACK" data-order="Qimati1">${TOP}${PASTE}<div class=mark>`)
    expect(html).toContain('<b>X9000000001</b>'); expect(html).toContain('<b>Q01</b>'); expect(html).toContain('Ref. No: Qimati1') // DTDC's label, the order barcode beside it
    expect(html).toContain('<svg class=bar ')
    for (const gone of [ITEMS, 'RS1', 'class=pic', 'Gift wrap', 'class=notes']) expect(html).not.toContain(gone)
    // Everything else a printed release does still happens (R4.5): In progress, the hold mark cleared.
    expect([w.state.reported, w.row(1).held_at]).toEqual([['fo1'], null])
  })
  it('off (unset, or any value but on): today\'s page, with its items and notes', async () => {
    for (const value of ['', 'off', 'ON']) {
      vi.stubEnv('RELEASE_STRIP', value)
      const w = printWorld({ open: [order(1, { note: 'Gift wrap please' })] })
      seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'], ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
      await released(w, 1)
      const html = docOf(await print(w))
      expect(html).toContain('<section class="slip PACK" data-order="Qimati1"><div class=topline>Hold -&gt; In progress</div><div class=mark>')
      expect(html).toContain(ITEMS); expect(html).toContain('<div>RS1</div>'); expect(html).toContain('Gift wrap please')
      expect(html).not.toContain('Order ID:'); expect(html).not.toContain('class=paste')
    }
  })
  it('review, defect 3: a number booked but never on paper (a stale booking) leaves no label on the parcel: no line', async () => {
    stripOn()
    const w = printWorld({ open: [order(1)] })
    seedRow(w, held(1), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000099'] } }, T0.toISOString(), 'HOLD')
    await released(w, 1)
    const html = docOf(await print(w))
    expect(html).toContain(`${TOP}<div class=mark>`); expect(html).toContain('<b>X9000000001</b>'); expect(html).not.toContain('class=paste')
  })
  it('an order printed HOLD only had no number: no paste line', async () => {
    stripOn()
    const w = printWorld({ open: [order(1)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
    await released(w, 1)
    const html = docOf(await print(w))
    expect(html).toContain(`${TOP}<div class=mark>`); expect(html).toContain('<b>X9000000001</b>')
    expect(html).not.toContain('class=paste'); expect(html).not.toContain(ITEMS)
  })
  it('a courier without a label (India Post, D tracking): the strip names it, the old header gives order barcode, order and Ship to; no items; the dead label comes off', async () => {
    stripOn()
    const w = printWorld({ open: [order(1, { tags: ['india-post'] }), order(2, {}, { zip: '110001', city: 'Delhi', provinceCode: 'DL' })] })
    seedRow(w, held(1, { tags: ['india-post'] }), {}, T0.toISOString(), 'HOLD')
    // 2 printed with X1000000002, which the hold cancelled, and now goes by D tracking: no new label, so the old one comes off.
    seedRow(w, order(2, {}, { zip: '110001' }), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000002'] } }, T0.toISOString(), 'PACK', { held_at: T0.toISOString() })
    onPaper(w, 2, 'X1000000002')
    await released(w, 1); await released(w, 2)
    const outcome = await print(w), html = docOf(outcome)
    expect(outcome.booked).toEqual({})
    expect(html).toContain('<div class=c>INDIA POST</div>'); expect(html).toContain('<div class=c>D tracking - DTDC</div>')
    for (const n of [1, 2]) {
      const page = html.slice(html.indexOf(`data-order="Qimati${n}"`), html.indexOf('</section>', html.indexOf(`data-order="Qimati${n}"`)))
      expect(page).toContain(`<div class=topline>Order ID: Qimati${n}&nbsp;&nbsp;&nbsp;Hold -&gt; In progress</div>`)
      expect(page).toContain('<svg class=bar '); expect(page).toContain(`<div>Order Qimati${n}</div>`); expect(page).toContain('<h6>Ship to</h6>')
      expect(page).not.toContain(ITEMS); expect(page).not.toContain(PASTE)
    }
    expect(html).toContain(`<div class=topline>Order ID: Qimati2&nbsp;&nbsp;&nbsp;Hold -&gt; In progress</div>${TAKE_OFF}<div class=mark>`)
    expect(html.match(/class=paste/g)).toHaveLength(1) // 1 was printed HOLD only: no label of its own ever
  })
  it('a rider whose page prints keeps its words and "Travels with"; no items, no paste line', async () => {
    stripOn()
    const w = printWorld({ open: [as(7315), onHold(as(7319))], decide: decideParcel })
    await printClub(w) // 7315 books X9000000001; 7319 is held: HOLD slip, it stays out
    w.advance(3_600_000); swap(w, 7319, lift); await released(w, 7319)
    const outcome = await print(w), html = docOf(outcome)
    expect(outcome.rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7319, 'released']])
    expect(html).toContain('<div class=topline>Order ID: Qimati7319&nbsp;&nbsp;&nbsp;Hold -&gt; In progress</div><div class=mark>')
    expect(html).toContain('<small>Travels with</small><b>Qimati7315</b><span>DTDC X9000000001</span>')
    expect(html).toContain(`<div class=say>${w.row(7319).strip.words!.replace(/'/g, '&#39;')}</div>`)
    expect(html).not.toContain(ITEMS); expect(html).not.toContain('class=paste')
  })
  it('unchanged: a release that rides quietly (D202) prints nothing', async () => {
    stripOn()
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await printClub(w) // 7314: HOLD slip
    w.advance(3_600_000); w.state.open.push(as(7315)); await printClub(w) // 7315 books X9000000001, brings 7314 from hold
    swap(w, 7314, lift); await released(w, 7314)
    await expect(print(w)).resolves.toMatchObject({ printed: 0, batchId: null })
  })
  it('unchanged: an Order edited page queued with the release prints its items after the bare page', async () => {
    stripOn()
    const ring = order(1).lines[0]!, edited = order(1, { lines: [ring, { ...ring, title: 'Anklet', sku: 'AK9', quantity: 1, unfulfilledQuantity: 1 }] })
    const w = printWorld({ open: [edited] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD', { lines: slipLines(order(1)) }) // an item added while it was held (ED-L)
    await released(w, 1); await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', by: 'order-watch' })
    const outcome = await print(w), html = docOf(outcome)
    expect(outcome.rows.map(row => row.page?.kind)).toEqual(['released', 'added'])
    expect(html).toContain(TOP)
    const bare = html.slice(html.indexOf(TOP), html.indexOf('</section>', html.indexOf(TOP)))
    expect(bare).not.toContain(ITEMS)
    expect(html.indexOf('Order edited, added items')).toBeGreaterThan(html.indexOf(TOP))
    expect(html).toContain('<div>Anklet</div><div>AK9</div></td><td class=q>1</td>')
  })
})

describe('D215: a later page never names a page without items', () => {
  /** `on`: the switch when the released page prints; `then`: when the later page prints (turned on or off since). */
  const later = async (on: boolean, then = on) => {
    vi.stubEnv('RELEASE_STRIP', on ? 'on' : '')
    const w = printWorld({ open: [eleven(1)] })
    seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD') // its HOLD slip never counts (point 2)
    w.advance(3_600_000); await released(w, 1); await print(w) // the released page, printed 11:30 IST
    vi.stubEnv('RELEASE_STRIP', then ? 'on' : '')
    const [row] = await w.store.rows([gid(1)])
    w.advance(3_600_000)
    w.state.open = [{ ...eleven(1), shippingAddress: { ...eleven(1).shippingAddress!, address1: '9 New Road' } }]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'order-watch' })
    return { row: row!, html: docOf(await print(w)) }
  }
  it('on: the released page is not the slip the address page points at, so the address page lists every piece', async () => {
    const { row, html } = await later(true)
    expect([!!row.firstPrinted, row.firstPaper]).toEqual([true, null]) // the club rules still count the release as printed
    expect(html).toContain('<div class=topline>Address changed, new slip</div>')
    expect(html.match(/<div>Piece \d+<\/div>/g)).toHaveLength(11); expect(html).not.toContain('more line')
  })
  it('off: as today, 8 lines and the rest on the released page, which printed them', async () => {
    const { row, html } = await later(false)
    expect(row.firstPaper).toBe(row.firstPrinted)
    expect(html.match(/<div>Piece \d+<\/div>/g)).toHaveLength(8); expect(html).toContain('3 more lines on the slip printed December 7, 2026')
  })
  it('review, defect 4: what the page printed decides, not the switch now: bare and then off, it is still not named', async () => {
    const { row, html } = await later(true, false)
    expect(row.firstPaper).toBeNull()
    expect(html.match(/<div>Piece \d+<\/div>/g)).toHaveLength(11); expect(html).not.toContain('more line')
  })
  it('review, defect 4: printed with its items and then the switch on, it is still the slip a later page names', async () => {
    const { html } = await later(false, true)
    expect(html.match(/<div>Piece \d+<\/div>/g)).toHaveLength(8); expect(html).toContain('3 more lines on the slip printed December 7, 2026')
  })
  it('the released page settles saying it printed without items (`detail.bare`), only with the switch on', async () => {
    for (const on of [true, false]) {
      vi.stubEnv('RELEASE_STRIP', on ? 'on' : '')
      const w = printWorld({ open: [order(1)] })
      seedRow(w, held(1), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD')
      await released(w, 1); await print(w)
      expect(w.pagesOf(1).find(p => p.kind === 'released')!.detail.bare).toBe(on ? true : undefined)
    }
  })
  it('paperNumberOf: the number of the latest parcel page on paper; a box, a page not printed or in no batch is not it', () => {
    const page = (kind: string, booked_number: string | null, printed_at: string | null, batch_id: string | null = 'b') => ({ state: printed_at ? 'printed' : 'red', printed_at, batch_id, kind, booked_number })
    expect(paperNumberOf([page('slip', 'X1', 't1'), page('box', 'X2', 't2'), page('released', null, 't3'), page('address', 'X4', null), page('club', 'X5', 't5', null)])).toBe('X1')
    expect(paperNumberOf([page('slip', 'X1', 't1'), page('address', 'X4', 't4')])).toBe('X4')
    expect(paperNumberOf([page('slip', null, 't1')])).toBeNull()
  })
  it('firstPrintedOf: only the paper date skips a page that printed without items, whatever the switch says now', () => {
    const page = (printed_at: string, kind: string, printed_mark = 'PACK', detail = {}) => ({ state: 'printed', printed_at, printed_mark, batch_id: 'b', kind, detail })
    const bare = [page('t1', 'slip', 'HOLD'), page('t2', 'released', 'PACK', { bare: true })], full = [page('t1', 'slip', 'HOLD'), page('t2', 'released')]
    const row = { mark: 'PACK' as const, printed_at: 't0' }
    for (const value of ['on', '']) {
      vi.stubEnv('RELEASE_STRIP', value)
      expect([firstPrintedOf(row, bare, true), firstPrintedOf(row, bare), firstPrintedOf(row, full, true)]).toEqual([null, 't2', 't2'])
    }
  })
})

describe('D215: the bare page itself', () => {
  const blank: SlipStrip = { detail: '', flags: [], how: [], heldWith: [], with: [] }
  /** A released page as it settled with the switch on: `detail.bare`. The switch itself is not read when a page is drawn. */
  const row = (strip: Partial<SlipStrip>, page: Partial<DocumentPage> = {}): SlipDocumentRow => ({ order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK', progress: 'marked', strip: { ...blank, ...strip }, page: { kind: 'released', detail: { bare: true }, firstPrinted: null, number: null, ...page } })
  it('review, defect 4: a released page that printed with its items reprints with them, whatever the switch says now', () => {
    stripOn()
    const html = doc([row({ carrier: 'DTDC' }, { detail: {} })], [order(1)])
    expect(html).toContain('<div class=topline>Hold -&gt; In progress</div>'); expect(html).toContain(ITEMS); expect(html).not.toContain('Order ID:')
  })
  it('names the courier for Tirupati and International too; with a dead label on the parcel and no number on the page, it comes off', () => {
    for (const [carrier, name] of [['Tirupati', 'TIRUPATI'], ['International', 'INTERNATIONAL']] as const) {
      const html = doc([row({ carrier, tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'] } }, { detail: { bare: true, dead: 'X1000000001' } })], [order(1)])
      expect(html).toContain(`${TOP}${TAKE_OFF}<div class=mark><div class=l><b>PACK</b></div><div class=c>${name}</div>`)
      expect(html).toContain('<h6>Ship to</h6>'); expect(html).not.toContain(ITEMS)
    }
  })
  it('review, defect 3: the line follows the dead label the page recorded, and which line the page\'s own number (rides === null)', () => {
    const own = { number: 'X9000000002', addressKey: 'k', cancelled: ['X1000000001'] }, rider = { ridesOn: { order: 7, number: 'X9000000007', courier: 'DTDC' as const } }
    expect(doc([row({ carrier: 'DTDC', tracking: own }, { detail: { bare: true, dead: 'X1000000001' } })], [order(1)])).toContain(`${TOP}${PASTE}<div class=mark>`)
    const riding = doc([row({ carrier: 'DTDC', tracking: { number: '', addressKey: 'k', cancelled: ['X1000000001'] }, ...rider }, { detail: { bare: true, dead: 'X1000000001' } })], [order(1)])
    expect(riding).toContain(`${TOP}${TAKE_OFF}<div class=mark>`); expect(riding).toContain('<small>Travels with</small><b>Qimati7</b>'); expect(riding).not.toContain(PASTE)
    const roll = doc([row({ carrier: 'DTDC', tracking: own }, { detail: { bare: true, roll: true, dead: 'X1000000001' } })], [order(1)])
    expect(roll).toContain(`${TOP}${TAKE_OFF}<div class=mark>`) // R2.4: no number printed; the desk sticks one from the roll
    // A number cancelled on the row that the page did not record as on the parcel (a stale booking): no line at all.
    expect(doc([row({ carrier: 'DTDC', tracking: own })], [order(1)])).not.toContain('class=paste')
  })
  it('a Delhivery number with its label: the label block and the paste line; an Order edited page keeps its lines', () => {
    const delhivery = { number: '53190000000002', addressKey: 'k', courier: 'Delhivery' as const, label: { courier: 'Delhivery' as const, fields: { sort_code: 'JAI/ABC' } }, cancelled: ['53190000000001'] }
    const html = doc([row({ carrier: 'Delhivery', tracking: delhivery }, { detail: { bare: true, dead: '53190000000001' } })], [order(1)])
    expect(html).toContain(`${TOP}${PASTE}<div class=mark>`); expect(html).toContain('<small>SORT</small><b>JAI/ABC</b>'); expect(html).not.toContain(ITEMS)
    const added = doc([row({}, { kind: 'added', detail: { added: [{ title: 'Anklet', sku: 'AK9', quantity: 3 }] } })], [order(1)])
    expect(added).toContain('<div class=topline>Order edited, added items</div>'); expect(added).toContain('<div>Anklet</div><div>AK9</div>')
  })
  it('an order Shopify could not return still says which order and Hold -> In progress', () => {
    expect(doc([row({})], [])).toContain(`<section class="slip PACK" data-order="Qimati1">${TOP}<div class=mark>`)
  })
})

describe('D215 review, defect 1c: a release of a number the late-hold guard kept live asks the courier first', () => {
  const LATE = '2026-12-07T11:15:00Z' // the hold first seen at 16:45 IST; the slip, with X1000000001, printed at 10:30 IST (T0)
  /** Printed PACK with X1000000001 by its first page; held late, so the number stayed live; lifted, its released page queued. */
  /** `printAt`: when the released page is worked; by default the next morning, after the 09:00 that ends the hold's wait. */
  const keptLive = async (answer: Picked | null, heldAt = LATE, printAt = new Date(T0.getTime() + 24 * 3_600_000)) => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: heldAt })
    onPaper(w, 1, 'X1000000001')
    const asked: string[][] = []
    if (answer) w.deps.pickedUp = async (courier, numbers) => { asked.push([courier, ...numbers]); return new Map(numbers.map(n => [n, answer])) }
    w.state.now = new Date(printAt)
    await released(w, 1)
    return { w, asked, outcome: await print(w).catch((error: Error) => error) }
  }
  it('proven: no cancel, no new booking, no page; the order goes In progress on its live number, for P3 to fulfil', async () => {
    const { w, asked, outcome } = await keptLive({ state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' })
    expect(asked).toEqual([['DTDC', 'X1000000001']])
    expect(outcome).toMatchObject({ printed: 0, batchId: null, dropped: [{ name: 'Qimati1', reason: 'released: the courier has its parcel (X1000000001), no new page' }] })
    expect([w.state.cancels, w.dtdc!.calls.book]).toEqual([[], []])
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'printed', batch_id: null, detail: { quiet: true } })
    expect([w.row(1).strip.tracking?.number, w.row(1).held_at, w.state.reported]).toEqual(['X1000000001', null, ['fo1']])
  })
  it('unknown: nothing cancelled or booked; the page waits red and is asked again at the next print', async () => {
    const { w } = await keptLive({ state: 'unknown', why: 'not read' })
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'PROOF_UNREAD', red_reason: 'Waits for the courier\'s status. Loupe asks again by itself.', next_try_at: new Date(w.state.now.getTime() + 5 * 60_000).toISOString() })
    expect([w.state.cancels, w.dtdc!.calls.book, w.row(1).strip.tracking?.number, w.state.reported]).toEqual([[], [], 'X1000000001', []])
  })
  it('unproven: as before: the old number cancelled for the hold, a new one booked, the page printed', async () => {
    const { w, outcome } = await keptLive({ state: 'unproven' })
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati1: 'X9000000001' } })
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'hold' })])
  })
  it('even an early release with pickup evidence cannot rebook', async () => {
    const early = await keptLive({ state: 'proven', at: 0, by: 'pickup_completed' }, '2026-12-07T08:30:00Z') // 14:00 IST: its cancel had not gone through
    expect([early.asked, early.w.dtdc!.calls.book.length, early.w.state.cancels]).toEqual([[['DTDC', 'X1000000001']], 0, []])
    const off = await keptLive(null)
    expect([off.w.state.cancels.map(c => c.number), off.w.dtdc!.calls.book.length]).toEqual([['X1000000001'], 1])
  })
})

describe('D215 review, defect 1c, re-check 3: before the 09:00 that ends the hold\'s wait, only a proof is acted on', () => {
  // The courier's own lag: a parcel in the van reads unproven for up to 3.43 h, so "not scanned" means nothing the same evening.
  const HELD = '2026-12-07T11:20:00Z', EVENING = new Date('2026-12-07T12:10:00Z'), MORNING = new Date('2026-12-08T03:35:00Z') // 16:50, 17:40, 09:05 IST
  const keptLiveAt = async (answer: Picked, at: Date, paper = true) => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: HELD })
    if (paper) onPaper(w, 1, 'X1000000001')
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, answer]))
    w.state.now = new Date(at) // lifted at 17:30; the button prints at `at`
    await released(w, 1)
    return { w, outcome: await print(w).catch((error: Error) => error) }
  }
  it('17:40, unproven: nothing cancelled, nothing booked; the page waits for the courier\'s morning status', async () => {
    const { w } = await keptLiveAt({ state: 'unproven' }, EVENING)
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'PROOF_MORNING', red_reason: 'Waits for the courier\'s morning status (from 9:00 am).' })
    expect([w.state.cancels, w.dtdc!.calls.book, w.row(1).strip.tracking?.number, w.state.reported]).toEqual([[], [], 'X1000000001', []])
  })
  it('round 4: a number with no booking page on paper (a row from before the print queue) is protected the same way', async () => {
    const { w } = await keptLiveAt({ state: 'unproven' }, EVENING, false)
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_code: 'PROOF_MORNING' })
    expect([w.state.cancels, w.dtdc!.calls.book]).toEqual([[], []])
  })
  it('17:40, proven: settled quietly and In progress at once', async () => {
    const { w, outcome } = await keptLiveAt({ state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }, EVENING)
    expect(outcome).toMatchObject({ printed: 0, batchId: null })
    expect([w.state.cancels, w.dtdc!.calls.book, w.state.reported]).toEqual([[], [], ['fo1']])
  })
  it('09:05 the next day, unproven: cancelled for the hold and booked again', async () => {
    const { w, outcome } = await keptLiveAt({ state: 'unproven' }, MORNING)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati1: 'X9000000001' } })
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000000001', reason: 'hold' })])
  })
})

describe('D215 re-check 3, fix 2: the release\'s courier read keeps inside the print request', () => {
  /** A DTDC that never answers: each call waits until its signal gives up. */
  const silent = () => {
    const calls: string[] = []
    const send = ((url: string, init?: RequestInit) => { calls.push(String(url)); return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))) }) as typeof fetch
    return { calls, send }
  }
  const world = (send: typeof fetch) => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 1, 'X1000000001')
    w.deps.pickedUp = proofReader({ dtdc: { apiKey: 'test-key' }, delhiveryApiKey: '' }, send, 50)
    w.state.now = new Date('2026-12-08T03:35:00Z')
    return w
  }
  it('a courier that never answers: each call gives up after the short timeout, the page waits, the print goes on', async () => {
    const dtdc = silent(), w = world(dtdc.send), began = Date.now()
    await released(w, 1); await print(w).catch(() => null)
    expect(Date.now() - began).toBeLessThan(2_000)
    expect(dtdc.calls.length).toBeGreaterThan(0)
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_code: 'PROOF_UNREAD' })
    expect([w.state.cancels, w.dtdc!.calls.book]).toEqual([[], []])
  })
  it('past the print request\'s own deadline, the courier is not called at all', async () => {
    const dtdc = silent(), w = world(dtdc.send)
    w.deps.workMs = 0 // the request's time is up before the page is worked
    await released(w, 1); await print(w).catch(() => null)
    expect([dtdc.calls, w.pagesOf(1).find(p => p.kind === 'released')!.red_code]).toEqual([[], 'PROOF_UNREAD'])
  })
})

describe('D215 re-check 3, fix 3: a number proven at release is kept, and no later page cancels or books over it', () => {
  const keptWorld = async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 1, 'X1000000001')
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' } as Picked]))
    w.state.now = new Date('2026-12-08T03:35:00Z')
    await released(w, 1); await print(w).catch(() => null)
    return w
  }
  it('kept as the watcher\'s ask keeps it (a picked_up cancel row), the number still live', async () => {
    const w = await keptWorld()
    expect([[...w.state.kept], w.row(1).strip.tracking?.number]).toEqual([['X1000000001'], 'X1000000001'])
  })
  it('re-check 4, defect 2: P3\'s late-page rule (d9e63a7) never counts this quiet settle, the next morning in no batch', async () => {
    const pages: PageFact[] = (await keptWorld()).pagesOf(1).filter(p => p.printed_at).map(p => ({ order_id: p.order_id, booked_number: p.booked_number, batch_id: p.batch_id, printed_at: p.printed_at!, state: p.state }))
    expect(pages).toContainEqual(expect.objectContaining({ batch_id: null, printed_at: '2026-12-08T03:35:00.000Z' }))
    expect(latePage(pages, 'X1000000001', [{ id: gid(1), name: 'Qimati1', printed: T0.toISOString() }], { at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }, 'DTDC', T0.getTime())).toBeNull()
  })
  it('an address page later: not cancelled at the courier, not moved off the slip, no second number; the page says why', async () => {
    const w = await keptWorld()
    w.advance(3_600_000)
    w.state.open = [order(1, {}, { address1: '9 New Road' })]
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'order-watch' })
    await print(w).catch(() => null)
    expect([w.state.cancels, w.dtdc!.calls.book, w.row(1).strip.tracking?.number]).toEqual([[], [], 'X1000000001'])
    expect(w.pagesOf(1).find(p => p.kind === 'address')).toMatchObject({ state: 'red', red_code: 'KEPT', red_reason: expect.stringContaining('Pickup recorded for X1000000001') })
  })
})

describe('D215 re-check 3, fix 4: a parcel of two boxes settles quietly only when the courier has both', () => {
  const boxes = async (second: Picked) => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1', boxes: [{ number: 'X1000000002' }] } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 1, 'X1000000001')
    const seed = w.state.pages.get('seedpageQimati1')!
    w.state.pages.set('boxpageQimati1', { ...seed, id: 'boxpageQimati1', kind: 'box', booked_number: 'X1000000002' }) // its second box, printed with it
    const proven: Picked = { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, n === 'X1000000001' ? proven : second]))
    w.state.now = new Date('2026-12-08T03:35:00Z')
    await released(w, 1)
    return { w, outcome: await print(w).catch((error: Error) => error) }
  }
  it('one box proven, the other not: the page waits; nothing settled, cancelled or booked', async () => {
    const { w } = await boxes({ state: 'unproven' })
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_code: 'PROOF_UNREAD' })
    expect([w.state.cancels, w.dtdc!.calls.book, w.state.reported]).toEqual([[], [], []])
  })
  it('both proven: settled quietly, In progress', async () => {
    const { w, outcome } = await boxes({ state: 'proven', at: Date.parse('2026-12-07T11:41:00Z'), by: 'pickup_completed' })
    expect(outcome).toMatchObject({ printed: 0, batchId: null })
    expect([w.state.cancels, w.state.reported]).toEqual([[], ['fo1']])
  })
})

describe('D215 re-check 3, item 5: a parcel the guard keeps counts as held for the club rules while its release waits', () => {
  // The same customer (R0): 7314's hold came at 16:45 and was lifted; its number X1000007314 is still kept and its release has not
  // settled (its row keeps held_at). Then its new order 7316 prints at 17:50 IST. `on`: the print route gives the proof reader.
  const TOTE = { title: 'Jaipur Bags 001 (Tote Bag)', variantTitle: null, sku: 'JBG1', quantity: 2, unfulfilledQuantity: 2, requiresShipping: true, imageUrl: null }
  for (const mode of ['off', 'shadow', 'on']) it.each([true,false])(`10567 → 10635 (${mode}), bulky D = %s: separate slip, no new rider or courier change`, async bags => {
    vi.stubEnv('AUTO_FULFIL',mode)
    const number = 'X1011887500'
    const w = printWorld({open:[as(10567), as(10635, bags ? {lines:[TOTE]} : {})], decide:decideParcel})
    seedRow(w,as(10567),{carrier:'DTDC',tracking:{number,addressKey:'k',ref:'Qimati10567'}},'2026-12-19T10:38:00Z','PACK')
    onPaper(w,10567,number)
    w.state.now=new Date('2026-12-21T05:09:00Z')
    w.deps.pickedUp=async (_courier, numbers) => new Map(numbers.map(n=>[n,{state:'proven',by:'pickup_completed',at:Date.parse('2026-12-19T12:09:00Z')} as Picked]))
    const result=await print(w)
    expect(result.marks.PACK).toBe(1)
    expect(w.row(10567).strip.tracking?.number).toBe(number)
    expect(w.pagesOf(10567).some(p=>p.kind==='courier')).toBe(false)
    expect(w.state.cancels).toEqual([])
    expect(w.row(10635).strip).toMatchObject({with:[],heldWith:[],apart:[10567]})
    expect(w.row(10635).strip.ridesOn).toBeFalsy()
    if (bags) expect(w.row(10635).strip.dTracking).toBe(true)
    expect(w.state.alerts).toContainEqual(expect.objectContaining({orders:[10567,10635]}))
  })
  const kept = async (on: boolean, options: { older?: boolean; bags?: boolean } = {}) => {
    const w = printWorld({ open: [...(options.older ? [as(7310)] : []), as(7314), as(7316, options.bags ? { lines: [TOTE] } : {})], decide: decideParcel })
    if (options.older) seedRow(w, as(7310), { carrier: 'DTDC', tracking: { number: 'X1000007310', addressKey: 'k', ref: 'Qimati7310' } }, T0.toISOString(), 'PACK')
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 7314, 'X1000007314')
    const asked: string[] = []
    if (on) w.deps.pickedUp = async (_courier, numbers) => { asked.push(...numbers); return new Map(numbers.map(n => [n, { state: 'unproven' } as Picked])) }
    w.state.now = new Date('2026-12-07T12:20:00Z')
    await print(w).catch(() => null)
    return { w, asked }
  }
  it('a new order of the customer books its own number; nothing rides on the kept one', async () => {
    const { w, asked } = await kept(true)
    expect([w.row(7316).strip.tracking?.number, w.row(7316).strip.ridesOn]).toEqual(['X9000000001', undefined])
    expect([w.row(7314).strip.tracking?.number, w.state.cancels, asked]).toEqual(['X1000007314', [], []])
  })
  it('with an older live order: inside the departure window (round 4, 4a) the new order rides on neither and books its own; R3.7 cancels nothing', async () => {
    const { w } = await kept(true, { older: true })
    expect([w.row(7316).strip.ridesOn, w.row(7316).strip.tracking?.number]).toEqual([undefined, 'X9000000001'])
    expect([w.row(7314).strip.tracking?.number, w.row(7310).strip.tracking?.number, w.state.cancels]).toEqual(['X1000007314', 'X1000007310', []])
  })
  it('a parcel of many bags (R1.11) goes D by itself; the kept X parcel is not sent to D', async () => {
    const { w } = await kept(true, { bags: true })
    expect([w.row(7316).strip.dTracking, w.pagesOf(7314).some(p => p.kind === 'courier'), w.row(7314).strip.tracking?.number, w.state.cancels]).toEqual([true, false, 'X1000007314', []])
  })
  it('switch not on: the club rules are main\'s (the state cannot arise then: a late hold is cancelled at once)', async () => {
    expect((await kept(false)).w.row(7316).strip.ridesOn).toEqual({ order: 7314, number: 'X1000007314', courier: 'DTDC' })
    expect((await kept(false, { older: true })).w.state.cancels).toEqual([expect.objectContaining({ number: 'X1000007314', reason: 'club' })])
    expect((await kept(false, { bags: true })).w.pagesOf(7314).some(p => p.kind === 'courier')).toBe(true)
  })
})

describe('D215 seam A (partner review 3, failure 2): the whole parcel of a kept-back order is frozen, its riders too', () => {
  // A (7314) carries B (7315), who joined after A's slip; A gets a late hold, so its number is kept; then C (7316) of the same
  // customer prints at 17:50 IST.
  const parcel = async (on: boolean) => {
    const w = printWorld({ open: [onHold(as(7314)), as(7315), as(7316)], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 7314, 'X1000007314')
    seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB')
    if (on) w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date('2026-12-07T12:20:00Z')
    await print(w).catch(() => null)
    return w
  }
  it('C books its own parcel and leaves B riding on A: nothing moved, nothing cancelled', async () => {
    const w = await parcel(true)
    expect([w.row(7316).strip.tracking?.number, w.row(7316).strip.ridesOn]).toEqual(['X9000000001', undefined])
    expect([w.row(7315).strip.ridesOn, w.row(7316).strip.with.map(item => item.number).includes(7315), w.state.cancels]).toEqual([{ order: 7314, number: 'X1000007314', courier: 'DTDC' }, false, []])
  })
  it('switch not on: main\'s rules (C takes B into its parcel)', async () => {
    expect((await parcel(false)).row(7315).strip.ridesOn).toEqual({ order: 7316, number: 'X9000000001', courier: 'DTDC' })
  })
})

describe('D215 seam C: a page whose cancel requestCancel holds back waits red, with no cancel and no second number', () => {
  const moved = async (late: 'morning' | 'unread') => {
    const w = printWorld({ open: [order(1, {}, { address1: '9 New Road' })] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK')
    onPaper(w, 1, 'X1000000001')
    w.state.late.set('X1000000001', late)
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'order-watch' })
    await print(w).catch(() => null)
    return w
  }
  it('the night after the pickup: an address page waits for the morning status, in those words', async () => {
    const w = await moved('morning')
    expect(w.pagesOf(1).find(p => p.kind === 'address')).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'PROOF_MORNING', red_reason: 'Changed after the pickup time. Waits for the courier\'s morning status (from 9:00 am).' })
    expect([w.state.cancels, w.dtdc!.calls.book, w.row(1).strip.tracking?.number]).toEqual([[], [], 'X1000000001'])
  })
  it('by day, the courier not read: it waits for the courier\'s status', async () => {
    expect((await moved('unread')).pagesOf(1).find(p => p.kind === 'address')).toMatchObject({ state: 'red', red_code: 'PROOF_UNREAD', red_reason: 'Waits for the courier\'s status. Loupe asks again by itself.' })
  })
  it('Reprint one order of a moved address: says it waits; no new page, nothing cancelled', async () => {
    const queuePage = vi.fn(async () => 'queued' as const)
    const stored = { id: 'r1', batch_id: 'b1', order_id: gid(1), order_name: 'Qimati1', order_number: 1, mark: 'PACK' as const, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], tracking: { number: 'X1000000001', addressKey: 'old address', courier: 'DTDC' as const } }, progress: 'marked' as const, progress_error: null, printed_at: T0.toISOString() }
    const outcome = await reprintOne(1, 'staff', { loadRow: async () => stored, readOrders: async () => [order(1)], requestCancel: async () => 'morning' as const, queuePage, label: async () => { throw new Error('no label asked for') } }).catch((error: Error) => error)
    expect(outcome).toBeInstanceOf(NewPageQueued)
    expect((outcome as Error).message).toBe('Qimati1: Changed after the pickup time. Waits for the courier\'s morning status (from 9:00 am).')
    expect(queuePage).not.toHaveBeenCalled()
  })
})

describe('D215 re-check 4, defect 1: an address page whose cancel goes at print hands its rider on', () => {
  const moved = async (on: boolean) => {
    const w = printWorld({ open: [order(1, {}, { address1: '9 New Road' }), order(2)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK')
    seedRow(w, order(2), { carrier: 'DTDC', ridesOn: { order: 1, number: 'X1000000001', courier: 'DTDC' } }, T0.toISOString(), 'CLUB')
    onPaper(w, 1, 'X1000000001')
    if (on) w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'order-watch' }) // the watcher's, at night
    await print(w).catch(() => null)
    return w
  }
  it('on (09:05, unproven): the old number cancelled with its rider named, and the rider\'s club page queued', async () => {
    const w = await moved(true)
    expect([w.state.cancels.map(c => c.number), w.state.asked[0]?.riders]).toEqual([['X1000000001'], [2]])
    expect(w.pagesOf(2).filter(p => p.kind === 'club').map(p => p.state)).toEqual(['queued'])
  })
  it('re-check 4, item 4: the cancel carries the print request\'s deadline, for the courier read it may make', async () => {
    const w = printWorld({ open: [order(1, {}, { address1: '9 New Road' })] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK')
    w.deps.workMs = 123_456
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'address', by: 'order-watch' })
    await print(w).catch(() => null)
    const until = w.state.asked[0]?.until ?? 0
    expect(until > Date.now() + 100_000 && until <= Date.now() + 123_456).toBe(true)
  })
  it('switch not on: no page from print (the watcher queues it with its own cancel, as main)', async () => {
    expect((await moved(false)).pagesOf(2).filter(p => p.kind === 'club')).toEqual([])
  })
})

describe('D215 round 4, item 4 (a, b, d): inside the departure window a parcel printed before now is frozen for the club rules', () => {
  // A (7314) printed PACK at 10:30 IST with X1000007314; C (7316), the same customer, prints its first slip later.
  const world = (open: SlipOrder[], on: boolean, at: string) => {
    const w = printWorld({ open, decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    if (on) w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date(at)
    return w
  }
  const AFTERNOON = '2026-12-07T10:00:00Z', EARLY = '2026-12-07T09:00:00Z', EVENING = '2026-12-07T11:30:00Z' // 15:30, 14:30 and 17:00 IST
  it('(a) inside the window from 4:30 pm a new order of the same customer books its own number; before 4:30 pm the read decides (here unproven: it rides); before 15:00, or the switch not on, it rides as R3.3', async () => {
    const ride = { order: 7314, number: 'X1000007314', courier: 'DTDC' }
    const at = async (on: boolean, when: string) => { const w = world([as(7314), as(7316)], on, when); await print(w).catch(() => null); return [w.row(7316).strip.ridesOn, w.row(7316).strip.tracking?.number] }
    expect(await at(true, EVENING)).toEqual([undefined, 'X9000000001'])
    expect([await at(true, AFTERNOON), await at(true, EARLY), await at(false, AFTERNOON)]).toEqual([[ride, undefined], [ride, undefined], [ride, undefined]])
  })
  it('(b) inside the window from 4:30 pm a rider is never taken out of a printed parcel, also before the carrier\'s hold mark has landed', async () => {
    const run = async (when: string) => {
      const w = world([onHold(as(7314)), as(7315), as(7316)], true, when) // A held in Shopify; the watcher has not marked it yet
      seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB')
      await print(w).catch(() => null)
      return [w.row(7315).strip.ridesOn, w.row(7316).strip.tracking?.number, w.state.cancels]
    }
    expect(await run(EVENING)).toEqual([{ order: 7314, number: 'X1000007314', courier: 'DTDC' }, 'X9000000001', []])
    // Before 4:30 pm with the read unproven (the parcel still on the table) the club rules are the day's: R3.4 moves the rider into
    // the new order's parcel, as at 14:30 (the owner's ruling 5 on held orders in a club may change this).
    expect(await run(AFTERNOON)).toEqual(await run(EARLY))
  })
  it('a parcel this request booked is not on paper yet: a release printing with it still joins it (R4.5)', async () => {
    const w = printWorld({ open: [as(7314), as(7316)], decide: decideParcel })
    seedRow(w, as(7316), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD') // 7316 printed HOLD at 10:30 and was lifted: its release waits
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date(AFTERNOON)
    await released(w, 7316); await print(w).catch(() => null)
    expect([w.row(7314).strip.tracking?.number, w.row(7316).strip.ridesOn?.number, w.row(7316).strip.tracking?.number]).toEqual(['X9000000001', 'X9000000001', undefined])
  })
  it('(d) a kept number is never joinable, also the next morning after a proven quiet release cleared its mark', async () => {
    const w = world([as(7314), as(7316)], true, '2026-12-08T04:30:00Z') // 10:00 IST the next day: outside the window
    w.state.kept.add('X1000007314')
    await print(w).catch(() => null)
    expect([w.row(7316).strip.ridesOn, w.row(7316).strip.tracking?.number]).toEqual([undefined, 'X9000000001'])
  })
})

describe('the owner (16 Dec): inside the window and before 4:30 pm, one courier read at print decides whether a new order may still ride', () => {
  // A (7314) printed PACK at 10:30 IST with X1000007314; C (7316), the same customer, prints its first slip later the same day.
  const LINE = 'Same customer as Qimati7314. Pack this one separately; do not put it in Qimati7314\'s parcel.'
  const ride = { order: 7314, number: 'X1000007314', courier: 'DTDC' }
  const at = async (ist: string, answer: Picked | 'none') => {
    const w = printWorld({ open: [as(7314), as(7316)], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    const asked: string[][] = []
    w.deps.pickedUp = async (_courier, numbers) => { asked.push([...numbers]); return new Map(answer === 'none' ? [] : numbers.map(n => [n, answer])) }
    w.state.now = new Date(`2026-12-07T${ist}:00+05:30`)
    await print(w).catch(() => null)
    return { mark: w.row(7316).mark, rides: w.row(7316).strip.ridesOn ?? null, number: w.row(7316).strip.tracking?.number ?? null, words: w.row(7316).strip.words ?? null, asked }
  }
  it('15:30, the read says unproven: the parcel is still on the table, so C rides on it as R3.3 (one read, of every number)', async () => {
    expect(await at('15:30', { state: 'unproven' })).toEqual({ mark: 'CLUB', rides: ride, number: null, words: expect.any(String), asked: [['X1000007314']] })
  })
  it('15:30, the read says proven or cannot tell: C books its own number and prints PACK with the line', async () => {
    for (const answer of [{ state: 'proven', at: Date.parse('2026-12-07T09:45:00Z'), by: 'pickup_completed' } as Picked, { state: 'unknown', why: 'not read' } as Picked, 'none' as const]) {
      expect(await at('15:30', answer)).toMatchObject({ mark: 'PACK', rides: null, number: 'X9000000001', words: LINE })
    }
  })
  it('from 4:30 pm the window keeps it shut as built: no read, C books its own number', async () => {
    expect(await at('16:30', { state: 'unproven' })).toMatchObject({ mark: 'PACK', rides: null, number: 'X9000000001', words: LINE, asked: [] })
  })
  it('early pickup before the window also protects the parcel', async () => {
    expect(await at('14:30', { state: 'proven', at: 0, by: 'pickup_completed' } as Picked)).toMatchObject({ mark: 'PACK', rides: null, asked: [['X1000007314']] })
  })
})

describe('D215 round 4, item 4 (c): a frozen rider\'s own pages (address, release, club) wait as its parcel\'s change would', () => {
  // A (7314) printed PACK at 10:30 IST with X1000007314; B (7315), the same customer, rides on it (joined at 11:30).
  const EVENING = '2026-12-07T12:00:00Z', MORNING = '2026-12-08T03:35:00Z' // 17:30 IST; 09:05 IST the next day
  const MOVED = (o: SlipOrder): SlipOrder => ({ ...o, shippingAddress: { ...o.shippingAddress!, address1: '9 New Road' } })
  const rider = async (kind: 'address' | 'released' | 'club', options: { on?: boolean; at?: string; answer?: Picked; dead?: boolean } = {}) => {
    const b = kind === 'address' ? MOVED(as(7315)) : as(7315)
    const w = printWorld({ open: [as(7314), b], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: options.dead ? 'X1000007399' : 'X1000007314', addressKey: 'k', ref: 'Qimati7314', ...(options.dead ? { cancelled: ['X1000007314'] } : {}) } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB', kind === 'released' ? { held_at: '2026-12-07T11:20:00Z' } : {})
    if (options.on !== false) w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, options.answer ?? { state: 'unproven' } as Picked]))
    w.state.now = new Date(options.at ?? EVENING)
    await w.store.queuePage({ orderId: gid(7315), orderNumber: 7315, kind, by: 'order-watch' })
    await print(w).catch(() => null)
    return { w, page: w.pagesOf(7315).find(p => p.kind === kind)! }
  }
  it('in the window, each waits for the morning status: nothing booked for the rider, which still rides; a release keeps its hold mark', async () => {
    for (const kind of ['address', 'released', 'club'] as const) {
      const { w, page } = await rider(kind)
      expect(page).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'PROOF_MORNING', red_reason: 'Changed after the pickup time. Waits for the courier\'s morning status (from 9:00 am).' })
      expect([w.dtdc!.calls.book, w.row(7315).strip.ridesOn?.number]).toEqual([[], 'X1000007314'])
      if (kind === 'released') expect(w.row(7315).held_at).toBe('2026-12-07T11:20:00Z')
      // the model: every change alerts and waits; once a night per page kind
      expect(w.state.alerts.filter(alert => alert.key === `hold_after_cutoff:7315:2026-12-08:${kind}`)).toEqual([{ kind: 'hold_after_cutoff', key: `hold_after_cutoff:7315:2026-12-08:${kind}`,
        headline: `Qimati7315 changed after the pickup time: ${{ address: 'its address changed', released: 'its hold was lifted', club: 'its parcel changed' }[kind]}.`, lines: ['It rides in Qimati7314\'s parcel (X1000007314), which may have left.', 'Its new page waits for the courier\'s morning status (from 9:00 am).'], orders: [7315, 7314] }])
    }
  })
  it('by day after the window the courier is asked about the parcel first: unproven goes on; proven stops for a person; not read waits', async () => {
    expect((await rider('address', { at: MORNING })).w.row(7315).strip.tracking?.number).toBe('X9000000001')
    const kept = await rider('address', { at: MORNING, answer: { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' } })
    expect(kept.page).toMatchObject({ state: 'red', red_code: 'KEPT', next_try_at: null, red_reason: 'Qimati7314\'s parcel is already with DTDC (X1000007314), with Qimati7315\'s pieces in it. Loupe changed nothing. Ask the owner.' })
    expect((await rider('address', { at: MORNING, answer: { state: 'unknown', why: 'not read' } })).page).toMatchObject({ state: 'red', red_code: 'PROOF_UNREAD' })
  })
  it('round 4, item 5: a rider held and lifted the same evening keeps its hold mark until the morning read; then, unproven, its release settles', async () => {
    expect((await rider('released')).w.row(7315).held_at).toBe('2026-12-07T11:20:00Z')
    const morning = await rider('released', { at: MORNING })
    expect([morning.page.state, morning.w.row(7315).held_at, morning.w.row(7315).strip.ridesOn?.number]).toEqual(['printed', null, 'X1000007314'])
  })
  it('a parcel this request booked is not on paper yet: a rider\'s page riding on it is never held back, also in the window', async () => {
    // 7316 printed at 10:30, held at 14:00 (its number cancelled then) and lifted; at 17:40 its release prints with 7318's first
    // slip: 7318 is booked and 7316 travels in that brand-new parcel.
    const w = printWorld({ open: [as(7316), as(7318)], decide: decideParcel })
    seedRow(w, as(7316), { carrier: 'DTDC', tracking: { number: '', addressKey: 'k', ref: 'Qimati7316', cancelled: ['X1000007316'] } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T08:30:00Z' })
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date(EVENING)
    await w.store.queuePage({ orderId: gid(7316), orderNumber: 7316, kind: 'released', by: 'order-watch' })
    await print(w).catch(() => null)
    expect([w.row(7318).strip.tracking?.number, w.row(7316).strip.ridesOn?.number, w.row(7316).held_at, w.pagesOf(7316).find(p => p.kind === 'released')?.state]).toEqual(['X9000000001', 'X9000000001', null, 'printed'])
  })
  it('a club page whose number is dead here goes on (it follows a cancel that went); the switch not on: as main', async () => {
    expect((await rider('club', { dead: true })).page.state).not.toBe('red')
    expect((await rider('address', { on: false })).w.row(7315).strip.tracking?.number).toBe('X9000000001')
  })
})

describe('D215 re-check 5: a parcel exposed to last night\'s window stays frozen until a morning read says unproven', () => {
  // A (7314) printed PACK at 10:30 IST on 7 Dec with X1000007314: not kept, not fulfilled. C (7316) and D (7318), the same
  // customer, print their first slips at 09:30 on 8 Dec.
  const MORNING = '2026-12-08T04:00:00Z', PROVEN: Picked = { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }
  const morning = async (answer: Picked | 'none', options: { on?: boolean; printed?: string } = {}) => {
    const w = printWorld({ open: [as(7314), as(7316), as(7318)], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, options.printed ?? T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    const asked: { numbers: string[]; until: number | undefined }[] = []
    if (options.on !== false) w.deps.pickedUp = async (_courier, numbers, _booked, until) => { asked.push({ numbers: [...numbers], until }); return new Map(answer === 'none' ? [] : numbers.map(n => [n, answer])) }
    w.state.now = new Date(MORNING)
    await print(w).catch(() => null)
    return { w, asked }
  }
  const ride = { order: 7314, number: 'X1000007314', courier: 'DTDC' }
  it('unproven (it missed the van): C and D ride on it as R3.3; the request\'s own read answers, at its deadline, once for both', async () => {
    const { w, asked } = await morning({ state: 'unproven' })
    expect([w.row(7316).strip.ridesOn, w.row(7318).strip.ridesOn]).toEqual([ride, ride])
    expect(asked).toEqual([{ numbers: ['X1000007314'], until: expect.any(Number) }])
  })
  it('proven (the job or a person fulfils it), or not read: frozen; the new orders book their own number, as inside the window', async () => {
    for (const answer of [PROVEN, { state: 'unknown', why: 'not read' } as Picked, 'none' as const]) {
      const { w } = await morning(answer)
      expect([w.row(7316).strip.ridesOn, w.row(7316).strip.tracking?.number]).toEqual([undefined, 'X9000000001'])
    }
  })
  it('even a booking this morning must be checked', async () => {
    const fresh = await morning(PROVEN, { printed: '2026-12-08T03:40:00Z' }) // 09:10 IST
    expect([fresh.w.row(7316).strip.ridesOn, fresh.asked]).toEqual([undefined, [{numbers: [ride.number], until:expect.any(Number)}]])
    const off = await morning(PROVEN, { on: false })
    expect([off.w.row(7316).strip.ridesOn, off.asked]).toEqual([ride, []])
  })
})

describe('D215, the lead\'s ruling after re-check 5: an order alone only because the customer\'s other parcel is frozen prints PACK', () => {
  // A (7314) printed PACK at 10:30 IST with X1000007314; its customer's new order C (7316) prints at 17:00 (inside the window,
  // after 4:30 pm: frozen as built; before 4:30 pm a read decides, the owner, 16 Dec). Re-check 6: "may have left" reads wrong
  // while A is still on the table.
  const LINE = 'Same customer as Qimati7314. Pack this one separately; do not put it in Qimati7314\'s parcel.'
  const run = async (open: SlipOrder[], on = true, rider = false) => {
    const w = printWorld({ open, decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    if (rider) seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB')
    if (on) w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date('2026-12-07T11:30:00Z')
    const outcome = await print(w)
    return { w, outcome }
  }
  it('PACK, never CLUB with no partner; the line under the mark says why; the print counts it as PACK', async () => {
    const { w, outcome } = await run([as(7314), as(7316)])
    expect([w.row(7316).mark, w.row(7316).strip.words, w.row(7316).strip.with, w.row(7316).strip.tracking?.number]).toEqual(['PACK', LINE, [], 'X9000000001'])
    expect([outcome.marks.PACK, outcome.marks.CLUB, w.row(7316).strip.apart]).toEqual([1, 0, [7314]]) // `apart`: QC's club pill follows it
    expect(docOf(outcome)).toContain(`<div class=l><b>PACK</b></div>`)
    expect(docOf(outcome)).toContain(`<div class=say>${LINE.replace(/'/g, '&#39;')}</div>`)
  })
  it('the ruling after it: a later page that clubs it (its release rides on the parcel the next morning) clears `apart`', async () => {
    const { w } = await run([as(7314), as(7316)])
    w.row(7316).held_at = '2026-12-08T03:50:00Z' // held at 09:20 IST the next day and lifted: its release rides on 7314, which missed the van
    w.state.now = new Date('2026-12-08T04:00:00Z')
    await released(w, 7316); await print(w).catch(() => null)
    expect([w.row(7316).strip.ridesOn?.order, w.row(7316).strip.apart ?? null]).toEqual([7314, null])
  })
  it('a frozen parcel with a rider is named once, by its carrier', async () => {
    const { w } = await run([as(7314), as(7315), as(7316)], true, true)
    expect([w.row(7316).mark, w.row(7316).strip.words]).toEqual(['PACK', LINE])
  })
  it('not alone (a new order of the customer prints with it, R3.5): CLUB with its partner and the club\'s own words; the switch not on: main\'s ride', async () => {
    const together = await run([as(7314), as(7316), as(7318)])
    expect([together.w.row(7316).mark, together.w.row(7316).strip.words, together.w.row(7318).strip.ridesOn?.order, together.w.row(7316).strip.apart]).toEqual(['CLUB', 'Carries the number. Also in this parcel: 7318.', 7316, [7314]])
    const off = await run([as(7314), as(7316)], false)
    expect([off.w.row(7316).mark, off.w.row(7316).strip.ridesOn?.order, off.w.row(7316).strip.words]).toEqual(['CLUB', 7314, 'Goes in 7314\'s parcel, under 7314\'s number.'])
  })
})

describe('D215 re-check 6, defect 1: a number this request booked is never kept back', () => {
  // 7316 printed HOLD and was lifted; its release prints in the same request as 7317's first slip, the same customer, at 10:00 IST.
  it('the release books and names 7317 in its parcel; 7317 rides on that number, not a second parcel with the opposite words', async () => {
    const w = printWorld({ open: [as(7316), as(7317)], decide: decideParcel })
    seedRow(w, as(7316), { carrier: 'DTDC' }, T0.toISOString(), 'HOLD') // held_at = its print, cleared only once its release prints
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date('2026-12-07T04:30:00Z')
    await released(w, 7316); await print(w).catch(() => null)
    expect([w.row(7316).strip.tracking?.number, w.row(7317).strip.ridesOn?.number, w.row(7317).strip.tracking?.number || null, w.row(7317).mark, w.row(7317).strip.apart ?? null]).toEqual(['X9000000001', 'X9000000001', null, 'CLUB', null])
  })
})

describe('D215 partner round 5, item a: a proof read that decides a parcel asks about the whole order, main and boxes', () => {
  // A (7314) printed PACK at 10:30 IST on 7 Dec with X1000007314 and a second box X1000007399 (printed with it); the same
  // customer's C (7316) prints at 09:30 on 8 Dec. The partner's replay: main unproven, extra proven, and C joined A.
  const PROVEN: Picked = { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' }
  const boxed = async (answers: Record<string, Picked>) => {
    const w = printWorld({ open: [as(7314), as(7316)], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314', boxes: [{ number: 'X1000007399' }] } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    const seed = w.state.pages.get('seedpageQimati7314')!
    w.state.pages.set('boxpageQimati7314', { ...seed, id: 'boxpageQimati7314', kind: 'box', booked_number: 'X1000007399' })
    const asked: string[] = []
    w.deps.pickedUp = async (_courier, numbers) => { asked.push(...numbers); return new Map(numbers.map(n => [n, answers[n] ?? { state: 'unknown', why: 'not read' } as Picked])) }
    w.state.now = new Date('2026-12-08T04:00:00Z')
    await print(w).catch(() => null)
    return { w, asked }
  }
  it('main unproven, box proven (his replay): C does not join A; it books its own number; both numbers were asked', async () => {
    const { w, asked } = await boxed({ X1000007314: { state: 'unproven' }, X1000007399: PROVEN })
    expect([w.row(7316).strip.ridesOn, w.row(7316).strip.tracking?.number, asked.sort()]).toEqual([undefined, 'X9000000001', ['X1000007314', 'X1000007399']])
  })
  it('a box not read keeps it closed too; both unproven: C joins A as R3.3', async () => {
    expect((await boxed({ X1000007314: { state: 'unproven' } })).w.row(7316).strip.tracking?.number).toBe('X9000000001')
    expect((await boxed({ X1000007314: { state: 'unproven' }, X1000007399: { state: 'unproven' } })).w.row(7316).strip.ridesOn?.order).toBe(7314)
  })
  it('a rider of a kept parcel never books by its own page, whatever a read says (his replay: an unproven address-page read)', async () => {
    // A new address and phone (B4): another customer now, so its carrier's row is read for the page (not in the print's own rows).
    const MOVED: SlipOrder = { ...as(7315), phone: '9111111111', shippingAddress: { ...as(7315).shippingAddress!, address1: '9 New Road', phone: '9111111111' } }
    const w = printWorld({ open: [as(7314), MOVED], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB')
    w.state.kept.add('X1000007314')
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unproven' } as Picked]))
    w.state.now = new Date('2026-12-08T04:00:00Z')
    await w.store.queuePage({ orderId: gid(7315), orderNumber: 7315, kind: 'address', by: 'order-watch' })
    await print(w).catch(() => null)
    expect(w.pagesOf(7315).find(p => p.kind === 'address')).toMatchObject({ state: 'red', red_code: 'KEPT', next_try_at: null })
    expect([w.dtdc!.calls.book, w.row(7315).strip.ridesOn?.number]).toEqual([[], 'X1000007314'])
    // re-check 7, item 4: told once
    expect(w.state.alerts.filter(alert => alert.key === 'picked_up_while_cancelling:DTDC:7315:rider')).toEqual([{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:7315:rider',
      headline: 'Qimati7314\'s parcel is already with DTDC (X1000007314), with Qimati7315\'s pieces in it.', lines: ['Qimati7315: its address changed. Its new page waits for a person.', 'Ask the owner.'], orders: [7315, 7314] }])
  })
})

describe('D215 partner round 5, item d: a quiet release clears its hold mark only once the kept number is saved', () => {
  // His sequence: held at 16:45, released after the proof, the kept-number save fails. The quiet release still cleared held_at,
  // and P3 sent the parcel with no alert.
  const release = async (saves: boolean) => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X1000000001', addressKey: 'k', ref: 'Qimati1' } }, T0.toISOString(), 'PACK', { held_at: '2026-12-07T11:15:00Z' })
    onPaper(w, 1, 'X1000000001')
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' } as Picked]))
    if (!saves) w.store.keep = async () => { throw new Error('The number could not be kept as picked up.') }
    w.state.now = new Date('2026-12-07T12:10:00Z') // 17:40 IST
    await released(w, 1); await print(w).catch(() => null)
    return w
  }
  it('the save fails: the page stays red and the hold mark stays, so P3 never sends; nothing reported In progress', async () => {
    const w = await release(false)
    expect(w.pagesOf(1).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_code: 'KEEP_FAILED', red_reason: 'Qimati1\'s parcel is with the courier (X1000000001), but Loupe could not record it. It tries again in 5 minutes.' })
    expect([w.row(1).held_at, [...w.state.kept], w.state.reported]).toEqual(['2026-12-07T11:15:00Z', [], []])
    // re-check 7, item 4: told once a day
    expect(w.state.alerts.filter(alert => alert.key === 'picked_up_while_cancelling:DTDC:1:keep_failed:2026-12-07')).toEqual([{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:1:keep_failed:2026-12-07',
      headline: 'Qimati1\'s parcel is with DTDC (X1000000001), but Loupe could not record it.', lines: ['Its release waits; Loupe tries again every 5 minutes.'], orders: [1] }])
  })
  it('the save goes through: settled quietly as before, the mark cleared, In progress', async () => {
    const w = await release(true)
    expect([w.row(1).held_at, [...w.state.kept], w.state.reported]).toEqual([null, ['X1000000001'], ['fo1']])
  })
})

describe('D215 partner round 5, item e: a rider\'s page that waits with the courier unread raises its alert', () => {
  // His replay: B (7315), riding on A (7314), moved at 16:29; the watcher queued its address page at 16:32; the first print was the
  // next morning with the courier unread: a red page and zero alerts.
  it('09:05, unread: the page waits PROOF_UNREAD and the owner and the team are told once', async () => {
    const MOVED: SlipOrder = { ...as(7315), shippingAddress: { ...as(7315).shippingAddress!, address1: '9 New Road' } }
    const w = printWorld({ open: [as(7314), MOVED], decide: decideParcel })
    seedRow(w, as(7314), { carrier: 'DTDC', tracking: { number: 'X1000007314', addressKey: 'k', ref: 'Qimati7314' } }, T0.toISOString(), 'PACK')
    onPaper(w, 7314, 'X1000007314')
    seedRow(w, as(7315), { carrier: 'DTDC', ridesOn: { order: 7314, number: 'X1000007314', courier: 'DTDC' } }, new Date(T0.getTime() + 3_600_000).toISOString(), 'CLUB')
    w.deps.pickedUp = async (_courier, numbers) => new Map(numbers.map(n => [n, { state: 'unknown', why: 'not read' } as Picked]))
    w.state.now = new Date('2026-12-08T03:35:00Z')
    await w.store.queuePage({ orderId: gid(7315), orderNumber: 7315, kind: 'address', by: 'order-watch' })
    await print(w).catch(() => null)
    expect(w.pagesOf(7315).find(p => p.kind === 'address')).toMatchObject({ state: 'red', red_code: 'PROOF_UNREAD' })
    expect(w.state.alerts.filter(alert => alert.key === 'hold_after_cutoff:7315:2026-12-08:address')).toEqual([{ kind: 'hold_after_cutoff', key: 'hold_after_cutoff:7315:2026-12-08:address',
      headline: 'Qimati7315 changed after the pickup time: its address changed.', lines: ['It rides in Qimati7314\'s parcel (X1000007314); DTDC could not be read.', 'Its new page waits; Loupe asks again by itself.'], orders: [7315, 7314] }])
  })
})

it('does not print a replacement before the courier confirms cancellation', async () => {
  const w = printWorld({open:[as(10567)],decide:decideParcel})
  const number = 'X1011887500'
  seedRow(w,as(10567),{carrier:'DTDC',tracking:{number:'',addressKey:'k',cancelled:[number]}},T0.toISOString(),'PACK')
  w.state.now = new Date('2026-12-21T05:11:41Z')
  await w.store.queuePage({orderId:gid(10567),orderNumber:10567,kind:'courier',detail:{courier:'Delhivery'},by:'staff'})
  w.deps.store.cancellationPending = vi.fn(async () => true)
  await print(w).catch(() => null)
  expect(w.deps.store.cancellationPending).toHaveBeenCalledWith([number])
  expect(w.pagesOf(10567).find(p=>p.kind==='courier')).toMatchObject({state:'red',red_code:'PROOF_UNREAD'})
  expect(w.dtdc!.calls.book).toEqual([])
  expect(w.row(10567).strip.tracking?.number).toBe('')
})
