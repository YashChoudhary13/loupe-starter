import { randomUUID } from 'node:crypto'
import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { custodyReader } from '@/lib/flow/custody'
import { canBook, couriers } from '@/lib/couriers'
import { serverEnv } from '@/lib/env'
import { isOwnOrigin } from '@/lib/faces/server'
import { raiseAlert } from '@/lib/flow/alerts'
import { paperWatchOn } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { listForPrint } from '@/lib/shopify/saved-address'
import { readOrders, reportProgress, slipShopifyError } from '@/lib/shopify/slip-orders'
import { carrierLookup, delhiveryCheck } from '@/lib/slips/carrier'
import { decideParcel } from '@/lib/slips/club'
import { phoneDigits } from '@/lib/slips/plan'
import { NothingToPrint, printSlips, type PrintOutcome } from '@/lib/slips/print'
import { renderSlipDocument, SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'
import { parseSingleOrder, SinglePrintError } from '@/lib/slips/single'
import { firstSlipState, loadRowByNumber, supabasePrintStore } from '@/lib/slips/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

/** A plain-text answer the page shows in place: 409 when nothing was printed, 400 for a problem. `X-Loupe-Left`: pages this
 * request did not reach (point 36); the page posts again while there are any. */
const text = (message: string, status: number, left = 0) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Loupe-Left': String(left) } })
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** What a request that printed nothing did instead, in a sentence or two for the page. */
function nothingPrinted(outcome: PrintOutcome): string {
  const said = [
    ...(outcome.baseline ? [`${plural(outcome.baseline, 'order')} recorded as printed before Loupe.`] : []),
    ...(outcome.red.length ? [`Waiting red, tried again in 5 minutes: ${outcome.red.map(item => `${item.name} (${item.reason})`).join('; ')}`] : []),
    ...(outcome.questions.length ? [`A question for you below: ${outcome.questions.join('; ')}`] : []),
    ...(outcome.dropped.length ? [`Not printed: ${outcome.dropped.map(item => `${item.name} (${item.reason})`).join('; ')}`] : []),
  ]
  return ['Nothing printed.', ...said, ...(outcome.left ? [`${plural(outcome.left, 'page')} left for the next print.`] : [])].join(' ')
}

/** One print request, the button or the office PC's page (D192): new orders and every due page, booked, then the slip
 * document of what is ready, which the page prints from a hidden frame (D152). A fetch of a route, not a server action, so
 * a page left open across a deploy still prints. */
export async function POST(request: Request) {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return new Response('Open Print slips in Loupe before printing.', { status: 403 })
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return new Response('Use the Print slips page.', { status: 415 })
    const form = new URLSearchParams(await request.text())
    let onlyNumber: number | null = null
    if (form.has('one')) {
      if (form.getAll('one').length !== 1 || form.get('from')?.trim()) return text('Use Print one or Print from, not both.', 400)
      try { onlyNumber = parseSingleOrder(form.get('one')!) } catch (error) { return text((error as Error).message, 400) }
      const existing = await loadRowByNumber(onlyNumber)
      if (existing) {
        const state = await firstSlipState(existing.order_id)
        if (state === 'printed') return new Response(null, { status: 303, headers: { Location: `/api/slips/order/${onlyNumber}`, 'Cache-Control': 'no-store' } })
        if (state === 'blocked') return text(`Qimati${onlyNumber} has no printable first slip. Check its order status and waiting pages.`, 409)
      }
    }
    const raw = (form.get('from') ?? '').replace(/\D/g, '')
    if ((form.get('from') ?? '').trim() && !raw) return text('Give the first order number to print, for example 6098, or leave the box empty.', 400)
    const fromNumber = raw ? Number(raw) : null
    if (fromNumber !== null && (fromNumber < 1 || fromNumber > 99_999_999)) return text('That order number does not look right.', 400)
    const client = new ShopifyClient()
    const outcome = await printSlips(by, fromNumber, {
      ...(onlyNumber === null && request.headers.get('x-loupe-auto') === '1' ? { autoBufferMin: serverEnv.printBufferMin } : {}),
      store: supabasePrintStore(), listOpenOrders: () => listForPrint(client), readOrders: ids => readOrders(client, ids),
      reportProgress: (id, note) => reportProgress(client, id, note).then(() => undefined),
      carrierFor: carrierLookup(serverEnv.delhiveryApiKey), delhiveryServes: pin => delhiveryCheck(pin, serverEnv.delhiveryApiKey),
      delhiveryPhones: new Set(serverEnv.delhiveryPhones.split(',').map(phone => phoneDigits(phone)).filter((phone): phone is string => !!phone)),
      couriers: couriers(serverEnv), canBook: id => canBook(id, serverEnv), decide: decideParcel,
      alert: async input => { void raiseAlert(input) }, // point 20: stored first, sent without holding up the print
      now: () => new Date(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), newToken: randomUUID,
      paperWatch: paperWatchOn(), // D212: In progress once the printer confirms the paper
      // D215, defect 1c: never read with the switch off; each courier call gives up after 4 s, none starts past the request's time.
      pickedUp: custodyReader(),
    }, onlyNumber)
    if (!outcome.printed) return text(nothingPrinted(outcome), 409, outcome.left)
    const html = renderSlipDocument({ rows: outcome.rows, orders: outcome.orders, title: `Qimati packing slips ${outcome.printedAt.slice(0, 10)}`, printedBy: by, printedAt: outcome.printedAt, backHref: '/dispatch/print' })
    // Point 37: the page acknowledges the batch once it has handed this document to the browser's print.
    return new Response(html, { headers: { ...SLIP_DOCUMENT_HEADERS, 'X-Loupe-Batch': outcome.batchId ?? '', 'X-Loupe-Left': String(outcome.left) } })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    if (error instanceof NothingToPrint) return text(error.message, 409)
    if (error instanceof SinglePrintError) return text(error.message, 409)
    return text(slipShopifyError(error), 400)
  }
}
