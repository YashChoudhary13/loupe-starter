import { retryableMark } from '@/lib/slips/progress'
import { currentOperator, requireOperatorWith } from '@/lib/auth/authorize'
import { canChangeParcel } from '@/lib/auth/parcel-access'
import { holdListDueToday } from '@/lib/flow/hold-list-store'
import { courierCheckDueNow } from '@/lib/flow/last-check-store'
import { pickupToday } from '@/lib/flow/morning-store'
import { serverEnv } from '@/lib/env'
import { PickupMark } from './PickupMark'
import { duePageCount, givenUp, openPages } from '@/lib/flow/pages'
import { ShopifyClient } from '@/lib/shopify/client'
import { listOpenOrders, slipShopifyError } from '@/lib/shopify/slip-orders'
import { city, name, num, showPhone, units } from '@/lib/slips/plan'
import { select } from '@/lib/slips/print'
import { autoDue, firstSlips, istClock, istMinutes } from '@/lib/slips/auto'
import { listBatches, printedOrderIds, unackedBatches } from '@/lib/slips/store'
import { agentPrintOn, paperWatchOn } from '@/lib/print-relay/client'
import { agentHand, livePaperDeps, mayReprint, reconcilePaper } from '@/lib/slips/paper-watch'
import { AT_PRINTER, type SlipBatchRow } from '@/lib/slips/types'
import { PrintScreen, type PreviewRow, type PrintBatch, type UnackedBatch, type WaitingPage } from '@/components/slips/PrintScreen'
import { ParcelActions } from '@/components/dispatch/ParcelActions'

/** The order numbers a batch printed: its pages since D192, its rows before. */
const numbersOf = (batch: SlipBatchRow) => batch.pages?.length ? batch.pages.map(page => page.order_number) : batch.rows.filter(row => row.mark !== 'BASELINE').map(row => row.order_number)

export const dynamic = 'force-dynamic'

export default async function PrintSlipsPage({ searchParams }: { searchParams: Promise<{ auto?: string | string[] }> }) {
  const now = new Date(), minutes = serverEnv.printBufferMin, agent = agentPrintOn() // D239: the timed job prints, this page nothing by itself
  const auto = (await searchParams).auto !== undefined ? { due: !agent && autoDue(istMinutes(now)), readAt: istClock(now), ...(agent ? { agent } : {}) } : null // ?auto: print new orders as they come, the server's clock decides (lib/slips/auto.ts)
  const problems: string[] = []
  let rows: PreviewRow[] = [], leftOut: string[] = [], unprinted = 0, truncated = false, oldest: number | null = null, batches: PrintBatch[] = [], waiting: WaitingPage[] = [], due = 0
  let needAddress: string[] = [], pairs: string[][] = [], unacked: UnackedBatch[] = [], unackedMore = 0
  // D212: with the paper watch on, what the printer said is settled first, so both batch lists show it; off, nothing waits.
  // The settle writes (on paper, In progress in Shopify), so it waits for the app_users check: `currentOperator` is the
  // check requireOperatorWith awaits, memoised per request, so this adds no round trip; a non-operator settles nothing.
  const watched = paperWatchOn()
  let alive = false
  // The orders to print, the batches already printed and the waiting pages do not depend on each other: read together, with the sign-in check (D174).
  const [picked, printed, open, dueCount, notOnPaper] = await requireOperatorWith(() => {
    const reconciled = watched ? currentOperator().then(operator => (operator ? reconcilePaper(livePaperDeps()) : null)).then(result => { alive = result?.alive ?? false }, cause => console.error('paper watch: not settled', cause instanceof Error ? cause.message : String(cause))) : null
    const after = <T,>(read: () => Promise<T>) => (reconciled ? reconciled.then(read) : read())
    return Promise.allSettled([select({ listOpenOrders: () => listOpenOrders(new ShopifyClient()), store: { printedOrderIds } }, null), after(() => listBatches(12)), openPages(), duePageCount(), after(() => unackedBatches())])
  }, auto ? '/dispatch/print?auto' : undefined) // the office PC signs in each morning and must land back here
  const operator = await currentOperator()
  const admin = operator?.role === 'admin'
  // The office PC's page prints the day's hold list by itself after 4:30 pm (D197, R4.6): the server says when its copy is due.
  const holdDue = auto && !agent ? await holdListDueToday() : false
  // D215, AUTO_FULFIL on: a courier's last check before its pickup, printed by the same page when it has a line.
  const checkDue = auto && !agent && !holdDue ? await courierCheckDueNow() : false
  // R6.8 (D200): a failed read only hides the button. D216: with DELHIVERY_PICKUP on Loupe books the pickup, so no button.
  const pickup = auto || serverEnv.delhiveryPickup ? null : await pickupToday(serverEnv.delhiveryBooking).catch(() => null)
  if (picked.status === 'fulfilled') {
    const selection = picked.value
    rows = selection.rows.map(row => ({ id: row.order.id, number: num(row.order.name), name: row.order.name, mark: row.mark, detail: row.strip.detail, flags: row.strip.flags, how: row.strip.how, customer: name(row.order), phone: showPhone(row.order), city: city(row.order), units: units(row.order), status: row.order.fulfillmentStatus.replace(/_/g, ' ').toLowerCase() }))
    leftOut = selection.leftOut; unprinted = selection.unprinted; truncated = selection.truncated; oldest = rows[0]?.number ?? null; needAddress = selection.needAddress; pairs = selection.pairs
  } else problems.push(slipShopifyError(picked.reason))
  if (printed.status === 'fulfilled') {
    batches = printed.value.map(batch => {
      const numbers = numbersOf(batch)
      const printedIds = new Set(batch.pages?.length ? batch.pages.map(page => page.order_id) : batch.rows.map(row => row.order_id))
      return { id: batch.id, printedBy: batch.printed_by, printedAt: batch.printed_at, count: batch.order_count, fromNumber: batch.from_number, first: numbers[0] ?? null, last: numbers.at(-1) ?? null,
        baseline: batch.rows.filter(row => row.mark === 'BASELINE').length, failed: batch.rows.filter(row => retryableMark(row) && printedIds.has(row.order_id)).map(row => ({ name: row.order_name, error: row.progress_error ?? '' })),
        ...(watched ? { paper: batch.acked_at ? (batch.paper?.state === 'closed' ? 'closed with no paper: each order has a newer slip' : 'on paper') : batch.handed_count ? 'sent to the printer, not on paper yet' : 'not on paper yet',
          atPrinter: !batch.acked_at && AT_PRINTER.has(batch.paper?.state ?? '') } : {}) }
    })
  } else problems.push(printed.reason instanceof Error ? printed.reason.message : 'Printed batches could not be loaded.')
  if (open.status === 'fulfilled') {
    waiting = open.value.map(page => ({ id: page.id, name: `Qimati${page.order_number}`, kind: page.kind, state: page.state as WaitingPage['state'], red: page.red_kind, code: page.red_code, reason: page.state === 'working' ? 'The print stopped while this page was being made.' : page.red_reason ?? '', since: page.red_since ?? page.claimed_at, older: page.detail.older ?? null, stopped: givenUp(page) }))
  } else problems.push(open.reason instanceof Error ? open.reason.message : 'The waiting pages could not be loaded.')
  if (dueCount.status === 'fulfilled') due = dueCount.value
  if (notOnPaper.status === 'fulfilled') {
    unacked = notOnPaper.value.map(batch => { const numbers = numbersOf(batch); return { id: batch.id, count: batch.order_count, printedAt: batch.printed_at, first: numbers[0] ?? null, last: numbers.at(-1) ?? null,
    // D212: a batch handed to the print carries what the printer said, and whether the office PC may print it again by itself.
    ...(watched ? { auto: !agent && mayReprint(batch, alive), ...(agentHand(batch) ? { agent: true } : {}), paper: batch.handed_count || batch.paper ? { state: batch.paper?.state ?? 'waiting', note: batch.paper?.note ?? 'Sent to the printer; Loupe has not heard from the printer yet.' } : null } : {}) } })
    unackedMore = Math.max(0, (notOnPaper.value.total ?? 0) - unacked.length)
  } else problems.push('The batches not yet on paper could not be read.')
  const numbers = picked.status === 'fulfilled' ? firstSlips(picked.value.rows, minutes, now).waiting : []
  const screen = <PrintScreen rows={rows} leftOut={leftOut} unprinted={unprinted} truncated={truncated} oldest={oldest} batches={batches} error={problems.join(' ') || undefined} auto={auto} waiting={waiting} due={due} needAddress={needAddress} pairs={pairs} admin={admin} unacked={unacked} unackedMore={unackedMore} holdDue={holdDue} checkDue={checkDue} {...(numbers.length ? { buffer: { minutes, numbers } } : {})} />
  // D199: pin the parcel panel below the scrolling list, never on the office PC's auto page.
  const mark = pickup && <PickupMark today={pickup} markedAt={pickup.mark ? istClock(new Date(pickup.mark.at)) : null} /> // D200
  return !auto && canChangeParcel(operator) ? <div className="flex h-full flex-col">{mark}<div className="min-h-0 flex-1">{screen}</div><div className="max-h-[45%] shrink-0 overflow-auto border-t border-chip px-3 pb-4 md:px-8"><ParcelActions /></div></div> : <>{mark}{screen}</>
}
