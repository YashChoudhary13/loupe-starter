import 'server-only'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { serverEnv } from '@/lib/env'
import { renderSlipDocument, type SlipDocument } from './render'

/**
 * D239: the slip page as a PDF for the office PC's print agent, made by the same browser engine that printed it before
 * (headless Chrome), so the paper looks the same. Each slip carries its order's name in white 6 px type: Loupe reads the
 * PDF back, page by page, and sends it only when every order of the batch is in it once.
 */
/** The agent refuses a PDF of more pages or bytes; a job aims at 40 so one long slip still fits. */
export const JOB_PAGES = 40
export const MAX_PAGES = 50
export const MAX_BYTES = 25_000_000
/** Chrome prints with the photographs it has after this long: a picture that never loads costs seconds, not the batch. */
const LOAD_MS = 20_000
const RUN_MS = 60_000
export class PdfError extends Error { constructor(message: string) { super(message); this.name = 'PdfError' } }
export interface Pdf { body: Uint8Array; /** The text of each page, blanks removed. */ pages: string[] }
export type MakePdf = (html: string) => Promise<Pdf>
export interface PdfPart { body: Uint8Array; pages: number; orders: number[] }

/** The PDF's page is the part of an A4 sheet the office printer can reach (it leaves about 4.2 mm white all round), not the sheet: the PC's print
 * program makes a full A4 page smaller to fit it in there, so every slip came out with wider borders and smaller text (2 Jan 2027). Centred on the
 * sheet, this page lies 4.5 mm from each edge; that much is taken off the slip's own margins, so each word is where the browser prints it, full size.
 * PDF only as well: 5 mm of every sheet's top and bottom stay white, a long slip's later pages too. */
const PDF_STYLE = `<style>@page{size:201mm 288mm;margin:.5mm 0}@media print{.slip{padding:5mm 25.5mm 9mm;position:relative}.sheet{padding:7mm 19.5mm 9mm}.pdfmark{position:absolute;top:0;left:25.5mm;font-size:6px;line-height:1;color:#fff}}</style></head>`
export const forPdf = (html: string): string => html.replace('</head>', PDF_STYLE).replace(/<section class="slip [^"]*" data-order="([^"]*)">/g, (section, order: string) => `${section}<div class=pdfmark>[[${order}]]</div>`)

const run = promisify(execFile)
const FOLDER = 'loupe-pdf-'
/** A deploy or a crash in the middle of a PDF leaves its folder behind, addresses in it: the next PDF removes it. */
async function sweep(): Promise<void> {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    const folder = join(tmpdir(), name)
    if (name.startsWith(FOLDER) && Date.now() - (await stat(folder).then(item => item.mtimeMs, () => Date.now())) > 10 * RUN_MS) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
/** One page to a PDF: Chrome writes it, `pdftotext` (poppler) reads it back. The page holds customers' addresses, so it
 * lives in a private folder that is gone when this returns. */
export const htmlToPdf: MakePdf = async html => {
  await sweep()
  const folder = await mkdtemp(join(tmpdir(), FOLDER))
  try {
    const page = join(folder, 'page.html'), out = join(folder, 'page.pdf')
    await writeFile(page, forPdf(html), { mode: 0o600 })
    await run(serverEnv.chromeBin, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(folder, 'profile')}`, '--no-pdf-header-footer', `--timeout=${LOAD_MS}`, `--print-to-pdf=${out}`, pathToFileURL(page).href], { timeout: RUN_MS, killSignal: 'SIGKILL' })
    const { stdout } = await run('pdftotext', ['-enc', 'UTF-8', out, '-'], { timeout: RUN_MS, killSignal: 'SIGKILL', maxBuffer: MAX_BYTES })
    const pages = stdout.split('\f').slice(0, -1).map(text => text.replace(/\s+/g, '')) // a form feed ends each page
    if (!pages.length) throw new PdfError('The PDF has no pages.')
    return { body: await readFile(out), pages }
  } catch (cause) {
    if (cause instanceof PdfError) throw cause
    // Never the command's own words: they can quote the page.
    throw new PdfError(`The PDF could not be made (${(cause as NodeJS.ErrnoException).code ?? 'no code'}${(cause as { killed?: boolean }).killed ? ', out of time' : ''}).`)
  } finally { await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined) }
}

/** Each slip's order and the page it starts on, as the PDF itself says. */
const starts = (pages: readonly string[]) => pages.flatMap((text, page) => [...text.matchAll(/\[\[([^\][]+)\]\]/g)].map(found => ({ name: found[1]!, page })))

/** A batch as one PDF, or several of about 40 pages split between orders, in order. Throws when an order is not in it
 * exactly as often as the batch has pages for it, or a PDF is more than the agent takes: nothing is sent then. */
export async function slipPdfs(doc: Pick<SlipDocument, 'rows' | 'orders' | 'title' | 'printedBy' | 'printedAt'>, make: MakePdf = htmlToPdf): Promise<PdfPart[]> {
  const rows = doc.rows.filter(row => row.mark !== 'BASELINE').sort((a, b) => a.order_number - b.order_number)
  const one = async (part: typeof rows) => {
    const pdf = await make(renderSlipDocument({ ...doc, rows: part, backHref: '/dispatch/print' })), found = starts(pdf.pages)
    if (found.length !== part.length || part.some((row, index) => found[index]!.name !== row.order_name)) throw new PdfError(`The PDF does not hold every slip: ${part.length} expected, ${found.length} found.`)
    return { pdf, found }
  }
  const all = await one(rows)
  const groups: (typeof rows)[] = [[]]
  if (all.pdf.pages.length <= JOB_PAGES) groups[0] = rows
  else for (let index = 0, held = 0; index < rows.length;) {
    let next = index + 1
    while (next < rows.length && rows[next]!.order_id === rows[index]!.order_id) next++ // one order's pages stay together
    const pages = (all.found[next]?.page ?? all.pdf.pages.length) - all.found[index]!.page
    if (held && held + pages > JOB_PAGES) { groups.push([]); held = 0 }
    groups.at(-1)!.push(...rows.slice(index, next)); held += pages; index = next
  }
  const parts: PdfPart[] = []
  for (const group of groups) {
    const { pdf } = groups.length === 1 ? all : await one(group)
    if (pdf.pages.length > MAX_PAGES || pdf.body.length > MAX_BYTES) throw new PdfError(`A PDF of ${pdf.pages.length} pages is more than the office PC takes.`)
    parts.push({ body: pdf.body, pages: pdf.pages.length, orders: [...new Set(group.map(row => row.order_number))] })
  }
  return parts
}
