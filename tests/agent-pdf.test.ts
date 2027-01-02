import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SlipDocumentRow } from '@/lib/slips/types'
import { gid, order } from './helpers/print-world'

/** D239: a batch as PDFs for the office PC's print agent: every order in it, split between orders at about 40 pages. */
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { chromeBin: process.env.CHROME_BIN ?? '/no/chrome' } }))
import { forPdf, htmlToPdf, JOB_PAGES, slipPdfs, type MakePdf } from '@/lib/slips/pdf'

const row = (n: number, changes: Partial<SlipDocumentRow> = {}) => ({ order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [] }, progress: 'marked', ...changes }) as unknown as SlipDocumentRow
const doc = (numbers: number[]) => ({ rows: numbers.map(n => row(n)), orders: numbers.map(n => order(n)), title: 'Qimati packing slips', printedBy: 'Loupe auto print', printedAt: '2026-12-24T05:00:00Z' })
/** A pretend Chrome: each slip takes `long[n]` pages (one unless said). */
const chrome = (long: Record<number, number> = {}, drop: number[] = []) => {
  const made: number[][] = []
  const make: MakePdf = async html => {
    const numbers = [...forPdf(html).matchAll(/pdfmark>\[\[Qimati(\d+)\]\]/g)].map(found => Number(found[1]))
    made.push(numbers)
    return { body: new Uint8Array([1]), pages: numbers.filter(n => !drop.includes(n)).flatMap(n => [`[[Qimati${n}]]first`, ...Array.from({ length: (long[n] ?? 1) - 1 }, () => 'more')]) }
  }
  return { make, made }
}
const upTo = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)

describe('a batch as PDFs', () => {
  it('is one job up to 40 pages, in order of the order numbers', async () => {
    const { make, made } = chrome({ 6102: 3 })
    const parts = await slipPdfs(doc([6103, 6101, 6102]), make)
    expect(parts.map(({ pages, orders }) => ({ pages, orders }))).toEqual([{ pages: 5, orders: [6101, 6102, 6103] }])
    expect(made).toHaveLength(1)
  })
  it('70 pages (21 Dec): two jobs split between orders, none over 40 pages, every order once and in order', async () => {
    const numbers = upTo(6200, 60), { make } = chrome({ 6205: 4, 6236: 5, 6259: 4 })
    const parts = await slipPdfs(doc(numbers), make)
    expect(parts.reduce((sum, part) => sum + part.pages, 0)).toBe(70)
    expect(parts).toHaveLength(2)
    expect(parts.every(part => part.pages <= JOB_PAGES)).toBe(true)
    expect(parts.flatMap(part => part.orders)).toEqual(numbers)
  })
  it('two pages of one order (a release and its Order edited page) are never parted', async () => {
    const { make } = chrome({ 6300: 39 }), page = (kind: string) => ({ kind, detail: {}, firstPrinted: null, number: null }) as unknown as SlipDocumentRow['page']
    const batch = { ...doc([6300, 6301]), rows: [row(6300), row(6301, { page: page('released') }), row(6301, { page: page('added') })] }
    expect((await slipPdfs(batch, make)).map(part => part.orders)).toEqual([[6300], [6301]])
  })
  it('its page fits in what the office printer reaches of an A4 sheet, so the PC never makes it smaller, and the text stays where the browser prints it', () => {
    const style = forPdf('<head></head>'), mm = (pattern: RegExp) => pattern.exec(style)!.slice(1).map(Number)
    const [width, height, top] = mm(/@page\{size:([\d.]+)mm ([\d.]+)mm;margin:([\d.]+)mm 0\}/) as [number, number, number], left = (210 - width) / 2, above = (297 - height) / 2
    expect(Math.min(left, above)).toBeGreaterThanOrEqual(4.23) // the Brother leaves 4.23 mm white on every side
    const [slipTop, slipSide] = mm(/\.slip\{padding:([\d.]+)mm ([\d.]+)mm/) as [number, number], [listTop, listSide] = mm(/\.sheet\{padding:([\d.]+)mm ([\d.]+)mm/) as [number, number]
    expect([above + top + slipTop, left + slipSide]).toEqual([10, 30]); expect([above + top + listTop, left + listSide]).toEqual([12, 24])
  })
  it('an order missing from the PDF, or one Shopify did not return, stops the batch', async () => {
    await expect(slipPdfs(doc([6101, 6102]), chrome({}, [6102]).make)).rejects.toThrow('does not hold every slip: 2 expected, 1 found')
  })
  it('an order Shopify did not return has its own page saying so, as in the browser, and stops nobody else\'s slip', async () => {
    expect((await slipPdfs({ ...doc([6101, 6102]), orders: [order(6101)] }, chrome().make)).map(part => part.orders)).toEqual([[6101, 6102]])
  })
  it('one order longer than the agent takes stops the batch', async () => {
    await expect(slipPdfs(doc([6101]), chrome({ 6101: 51 }).make)).rejects.toThrow('51 pages is more than the office PC takes')
  })
})

it.skipIf(!!process.env.CHROME_BIN)('a folder a killed run left behind is removed by the next PDF; a fresh one is another run\'s', async () => {
  const old = mkdtempSync(join(tmpdir(), 'loupe-pdf-')), fresh = mkdtempSync(join(tmpdir(), 'loupe-pdf-')), then = new Date(Date.now() - 11 * 60_000)
  utimesSync(old, then, then)
  await expect(htmlToPdf('<html>')).rejects.toThrow('could not be made') // no Chrome at this path
  expect([existsSync(old), existsSync(fresh)]).toEqual([false, true]); rmSync(fresh, { recursive: true })
})

// Real Chrome and pdftotext, where this machine has them: CHROME_BIN=… npx vitest run tests/agent-pdf.test.ts
describe.skipIf(!process.env.CHROME_BIN)('with a real Chrome', () => {
  it('counts the pages and finds every order', { timeout: 120_000 }, async () => {
    const batch = doc([6101, 6102, 6103])
    batch.orders[1] = order(6102, { lines: Array.from({ length: 60 }, (_, i) => ({ title: `Rings ${i}`, variantTitle: null, sku: `RS${i}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })) })
    const parts = await slipPdfs(batch, htmlToPdf)
    expect(parts).toHaveLength(1)
    expect(parts[0]!.pages).toBeGreaterThan(4)
    expect(Buffer.from(parts[0]!.body.subarray(0, 5)).toString()).toBe('%PDF-')
  })
})
