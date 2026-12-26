/**
 * One made-up batch of slips through the whole way D239 prints: PDF on this server, print relay, the office PC's print
 * agent, the Brother, the paper watch. For the ruler and the scanner gun. No real order, nothing booked, nothing written
 * to the database or Shopify. Works with AUTO_PRINT_VIA on either value.
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/print-sample-slips.ts <folder>           writes the PDF there
 *   npx tsx --conditions=react-server --env-file=.env scripts/print-sample-slips.ts <folder> --send    and prints it
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { relayJob, relayPrinter, relaySendPdf } from '../src/lib/print-relay/client'
import { slipPdfs } from '../src/lib/slips/pdf'
import type { SlipDocument } from '../src/lib/slips/render'

const [folder, flag] = process.argv.slice(2)
if (!folder || (flag && flag !== '--send')) throw new Error('Usage: <folder> [--send]')
const now = new Date()
/** Numbers no order or courier has: the gun must read them, and Loupe must not know them. */
const made = (n: number, pieces: number, courier: boolean): { order: SlipDocument['orders'][number]; row: SlipDocument['rows'][number] } => ({
  order: {
    id: `sample-${n}`, name: `Qimati${n}`, createdAt: now.toISOString(), cancelledAt: null, note: 'SAMPLE. Not an order: throw this paper away.', tags: [], email: null, phone: '+91 00000 00000',
    financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', total: 1000, customer: null, billingAddress: null, fulfillmentOrders: [],
    shippingAddress: { name: 'SAMPLE, not an order', phone: null, address1: '1 Sample Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302004', country: 'India', countryCode: 'IN' },
    lines: Array.from({ length: pieces }, (_, i) => ({ title: `Sample piece ${i + 1}`, variantTitle: i % 2 ? 'Gold' : null, sku: `SAMPLE${i + 1}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })),
  },
  row: {
    order_id: `sample-${n}`, order_name: `Qimati${n}`, order_number: n, mark: 'PACK', progress: 'not_needed',
    strip: { detail: '', flags: [], how: [], heldWith: [], with: [], ...(courier ? { carrier: 'DTDC', tracking: { number: `X000000${String(n).slice(-4)}`, label: { org: 'Q00', dst: 'S00', service: 'SAMPLE', mode: 'AR', weight: '0.35', date: now.toISOString().slice(0, 10) } } } : {}) } as SlipDocument['rows'][number]['strip'],
  },
})
// A DTDC label, a slip without one, and a slip of 30 pieces that runs over the page.
const slips = [made(990001, 3, true), made(990002, 2, false), made(990003, 30, true)]

async function main() {
  const [pdf, more] = await slipPdfs({ orders: slips.map(slip => slip.order), rows: slips.map(slip => slip.row), title: 'Qimati packing slips (SAMPLE)', printedBy: 'Loupe sample', printedAt: now.toISOString() })
  if (!pdf || more) throw new Error('One PDF expected.')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, 'loupe-sample-slips.pdf')
  writeFileSync(file, pdf.body)
  console.log(`${file}: ${pdf.pages} pages, orders ${pdf.orders.join(', ')}`)

  if (flag === '--send') {
    const id = randomUUID(), started = Math.floor(Date.now() / 1000)
    await relaySendPdf({ id, filename: 'loupe-sample-slips.pdf', body: pdf.body, pages: pdf.pages, uploader: 'Loupe sample' })
    console.log(`sent as job ${id}`)
    let last = ''
    for (let i = 0; i < 60; i++) {
      const job = await relayJob(id), paper = (await relayPrinter(started - 60)).jobs.filter(line => line.document.includes(id)).at(-1)
      const say = `print agent: ${job.status}${job.message ? ` (${job.message})` : ''} · printer: ${paper ? `${paper.outcome || 'printing'} ${paper.printed}/${paper.pages}` : 'nothing yet'}`
      if (say !== last) console.log(last = say)
      if (paper?.outcome || job.status === 'Failed' || job.status === 'Cancelled') break
      await new Promise(resolve => setTimeout(resolve, 3_000))
    }
  }
}
main().catch(cause => { console.error(cause instanceof Error ? cause.message : cause); process.exit(1) })
