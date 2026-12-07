import { createHash } from 'node:crypto'
import type { CourierId, Couriers } from '@/lib/couriers/types'
import type { CancelInput } from '@/lib/flow/cancels'
import { windowDay } from '@/lib/flow/day'
import type { QueuePageInput, RedKind, SlipPage, SlipPageDetail } from '@/lib/flow/pages'
import type { AlertInput } from '@/lib/flow/types'
import { red, why, work, type CourierHealth, type Ctx, type Ready } from './book'
import type { CarrierCheck } from './carrier'
import { personKey, type DecideParcel } from './club'
import { addressKey } from './dtdc'
import { customers, isHeld, item, lines, num, paid, plan } from './plan'
import { NEED_ADDRESS, type Mark, type Progress, type SlipDocumentRow, type SlipOrder, type SlipPrintRow, type SlipRow, type SlipStrip } from './types'

export { HEALTHY, RED_RETRY_MS, RETRY_AFTER_MS, type CourierHealth } from './book'
/**
 * The print queue (D192, design §2.3). One print request (the button, or the office PC's page every 3 minutes) turns new
 * orders into slip rows with a first page, claims every page that is due, and per page, from fresh reads: drops it when the
 * order is gone, plans its mark again, chooses the courier (R1, §2.2), lets the club rules decide (C, `decideParcel`), and
 * books the courier. Only a page that booked, or needs no booking, prints: no label, no print (R1.6). A failed booking goes
 * red and is tried again (R2), a lost answer waits for a person, a courier that keeps failing for its account is asked once
 * per request until it answers (R2.3). Every I/O is behind `deps`, so the whole sequence runs in tests with fakes.
 */
export interface NewPrintRow { orderId: string; orderName: string; orderNumber: number; mark: Mark | 'BASELINE'; strip: SlipStrip; windowDay: string | null }
/** A stored slip row with when its first slip printed: null while it has not (red, waiting); a row from before D192 has no pages and counts from its own printed_at. */
export interface StoredRow extends SlipPrintRow { firstPrinted: string | null }
/** What the watcher (E) compares for R5.3: the slip's items, keyed by SKU, title and variant. No prices, no customer. */
export interface PrintedLine { key: string; title: string; sku: string | null; quantity: number }
export type PageOutcome =
  | { state: 'printed'; batchId: string; by: string }
  | { state: 'red'; kind: RedKind; reason: string; code: string | null; nextTryAt: string | null; redSince: string; bookingRef: string | null }
  | { state: 'question'; detail: SlipPageDetail }
  | { state: 'dropped'; reason: string }

export interface PrintStore {
  printedOrderIds(ids: readonly string[]): Promise<Set<string>>
  createBatch(input: { by: string; fromNumber: number | null }): Promise<string>
  finishBatch(batchId: string, count: number): Promise<void>
  /** `slip_claim`: rows and their queued first pages in one call; the order ids inserted (another request took the rest). */
  claimNew(batchId: string, rows: readonly NewPrintRow[], by: string): Promise<Set<string>>
  /** `slip_claim_due`: every page due now, claimed with this token. */
  claimDue(token: string): Promise<SlipPage[]>
  rows(orderIds: readonly string[]): Promise<StoredRow[]>
  /** Writes on the page while its claim is still this request's; false when it is not (dropped meanwhile). */
  markPage(pageId: string, token: string, fields: { booking_ref?: string | null; booked_number?: string | null }): Promise<boolean>
  /** The strip after the change, or null when the row is gone. */
  setTracking(orderId: string, tracking: Record<string, unknown>): Promise<SlipStrip | null>
  patchStrip(orderId: string, patch: Record<string, unknown>): Promise<SlipStrip | null>
  moveRiders(on: number, number: string, courier: CourierId): Promise<void>
  requestCancel(input: CancelInput): Promise<'requested' | 'already'>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
  settle(page: SlipPage, token: string, outcome: PageOutcome): Promise<boolean>
  setPrinted(orderId: string, fields: { mark: Mark; lines: PrintedLine[]; addressKey: string; heldAt: string | null }): Promise<void>
  setProgress(orderId: string, progress: Progress, error: string | null): Promise<void>
  health(id: CourierId): Promise<CourierHealth>
  saveHealth(id: CourierId, health: CourierHealth): Promise<void>
  record(batchId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
export interface PrintDeps {
  store: PrintStore
  listOpenOrders(): Promise<{ orders: SlipOrder[]; truncated: boolean }>
  readOrders(ids: readonly string[]): Promise<SlipOrder[]>
  reportProgress(fulfillmentOrderId: string, note: string): Promise<void>
  /** The courier for a six-digit pincode with what each checker said (D162); carrier null when nobody answered. Never throws. */
  carrierFor(pin: string): Promise<CarrierCheck>
  /** Whether Delhivery serves a pincode, for a parcel DTDC refused; null when it could not be asked. */
  delhiveryServes?(pin: string): Promise<boolean | null>
  /** Customers whose every parcel goes by Delhivery, as phone digits with country code (owner, 2026-11-25). */
  delhiveryPhones?: ReadonlySet<string>
  couriers: Couriers
  decide: DecideParcel
  alert(input: AlertInput): Promise<unknown>
  now(): Date
  sleep(ms: number): Promise<void>
  newToken(): string
}
/** `needAddress` (R1.4): orders whose slip printed without an address and still have none. `pairs` (R0): the same customer
 * by the packing-list rules at different addresses, which Loupe never clubs; the owner sees them. */
export interface Selection { rows: SlipRow[]; baseline: SlipOrder[]; leftOut: string[]; truncated: boolean; unprinted: number; orders: SlipOrder[]; needAddress: string[]; pairs: string[][] }
export interface PrintOutcome {
  batchId: string | null; printed: number; baseline: number; marks: Record<Mark, number>
  /** order name → the number booked on this request */
  booked: Record<string, string>
  red: { name: string; reason: string }[]; questions: string[]; dropped: { name: string; reason: string }[]
  /** In-progress marks Shopify refused */
  failed: { name: string; error: string }[]
  leftOut: string[]; printedAt: string; rows: SlipDocumentRow[]; orders: SlipOrder[]
}
export class NothingToPrint extends Error { constructor(message = 'Nothing new to print.') { super(message); this.name = 'NothingToPrint' } }

/** Eight Shopify writes at a time (2026-10-16); four customers booked at a time, each customer's pages one by one in order
 * number, so the club rules see what was booked a moment before (C). */
const MARK_AT_ONCE = 8
const GROUPS_AT_ONCE = 4

export const printedLines = (order: SlipOrder): PrintedLine[] => lines(order).map(line => ({ key: `${line.sku ?? ''}|${line.title}|${line.variantTitle ?? ''}`, title: item(line), sku: line.sku, quantity: line.unfulfilledQuantity }))
export const addressHash = (order: SlipOrder): string => createHash('sha256').update(addressKey(order)).digest('hex')

/** The orders a click would print: open, paid, no slip yet, and at or above `fromNumber` when one is given. Orders below
 * it have no slip either (printed before Loupe); they become baseline rows so they never print later. */
export async function select(deps: { listOpenOrders: PrintDeps['listOpenOrders']; store: Pick<PrintStore, 'printedOrderIds'> }, fromNumber: number | null): Promise<Selection> {
  const { orders, truncated } = await deps.listOpenOrders()
  const printed = await deps.store.printedOrderIds(orders.map(order => order.id))
  const fresh = (o: SlipOrder) => !printed.has(o.id)
  const inRange = (o: SlipOrder) => fresh(o) && (fromNumber === null || num(o.name) >= fromNumber)
  const rows = plan(orders, inRange)
  const baseline = fromNumber === null ? [] : orders.filter(o => fresh(o) && paid(o) && num(o.name) < fromNumber).sort((a, b) => num(a.name) - num(b.name))
  const leftOut = orders.filter(o => inRange(o) && !paid(o)).sort((a, b) => num(a.name) - num(b.name)).map(o => `${o.name} (${o.financialStatus.replace(/_/g, ' ').toLowerCase()})`)
  const byNumber = (a: SlipOrder, b: SlipOrder) => num(a.name) - num(b.name)
  const needAddress = orders.filter(o => printed.has(o.id) && paid(o) && !o.shippingAddress?.address1).sort(byNumber).map(o => o.name)
  const pairs = [...new Set(customers(orders.filter(paid)).group.values())].filter(group => new Set(group.map(personKey)).size > 1).map(group => [...group].sort(byNumber).map(o => o.name))
  return { rows, baseline, leftOut, truncated, unprinted: orders.filter(o => fresh(o) && paid(o)).length, orders, needAddress, pairs }
}

const countMarks = (marks: readonly Mark[]): Record<Mark, number> => {
  const out: Record<Mark, number> = { PACK: 0, HOLD: 0, CLUB: 0, 'CLUB + HOLD': 0 }
  for (const mark of marks) out[mark]++
  return out
}

/** Tells Shopify one order is being packed. Only the fulfilment orders still OPEN are touched; a held order is never marked. */
export async function markInProgress(order: SlipOrder, mark: Mark | 'BASELINE', note: string, report: PrintDeps['reportProgress']): Promise<{ progress: Progress; error: string | null }> {
  if (mark === 'BASELINE' || isHeld(mark)) return { progress: 'not_needed', error: null }
  const open = order.fulfillmentOrders.filter(fo => fo.status === 'OPEN')
  if (!open.length) return { progress: order.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS') ? 'already' : 'not_needed', error: null }
  for (const fo of open) {
    try { await report(fo.id, note) }
    catch (cause) { return { progress: 'failed', error: cause instanceof Error ? cause.message : 'Shopify did not answer.' } }
  }
  return { progress: 'marked', error: null }
}

export async function printSlips(by: string, fromNumber: number | null, deps: PrintDeps): Promise<PrintOutcome> {
  const started = Date.now(), now = deps.now(), token = deps.newToken(), store = deps.store
  const selection = await select(deps, fromNumber)
  if (selection.truncated) throw new Error('Shopify has more open orders than Loupe read in one go, so the list is incomplete and nothing was printed. Archive old fulfilled orders in Shopify and try again.')
  // 1. New orders become slip rows with a queued first page, in one call; orders below "from" become baseline rows.
  const wanted: NewPrintRow[] = [
    ...selection.rows.map(row => ({ orderId: row.order.id, orderName: row.order.name, orderNumber: num(row.order.name), mark: row.mark, strip: row.strip, windowDay: windowDay(row.order.createdAt) })),
    ...selection.baseline.map(o => ({ orderId: o.id, orderName: o.name, orderNumber: num(o.name), mark: 'BASELINE' as const, strip: { detail: 'printed before Loupe', flags: [], how: [], heldWith: [], with: [] }, windowDay: windowDay(o.createdAt) })),
  ]
  let batchId: string | null = null, inserted = new Set<string>()
  if (wanted.length) { batchId = await store.createBatch({ by, fromNumber }); inserted = await store.claimNew(batchId, wanted, by) }
  const baseline = selection.baseline.filter(o => inserted.has(o.id)).length
  // 2. Every page due now, the ones just queued among them.
  const pages = (await store.claimDue(token)).sort((a, b) => a.order_number - b.order_number || a.created_at.localeCompare(b.created_at))
  if (!pages.length && !baseline) throw new NothingToPrint(selection.leftOut.length ? `Nothing new to print. Left out, payment not received: ${selection.leftOut.join(', ')}.` : undefined)
  const read = Date.now()

  // 3. The fresh read of step 1, and by id what is not on it (a re-send's fulfilled order, or the reason a page drops).
  const open = new Map(selection.orders.map(order => [order.id, order]))
  const missing = [...new Set(pages.filter(page => !open.has(page.order_id) || page.kind === 'resend').map(page => page.order_id))]
  const byId = new Map((missing.length ? await deps.readOrders(missing) : []).map(order => [order.id, order]))
  const pageIds = new Set(pages.map(page => page.order_id))
  const planned = new Map(plan([...open.values()], o => pageIds.has(o.id)).map(row => [row.order.id, row]))
  const keys = new Set(pages.map(page => open.get(page.order_id)).filter((o): o is SlipOrder => !!o).map(personKey))
  const related = [...open.values()].filter(o => pageIds.has(o.id) || keys.has(personKey(o))).map(o => o.id)
  const rows = new Map((await store.rows([...new Set([...related, ...pageIds])])).map(row => [row.order_id, row]))
  const ctx: Ctx = {
    deps, by, token, now, open, byId, planned, rows, strips: new Map([...rows.values()].map(row => [row.order_id, row.strip])), printing: pageIds,
    health: new Map(), changed: new Set(), probe: new Map(), alerted: new Set(), pins: new Map(), retried: new Set(),
    out: { booked: {}, red: [], questions: [], dropped: [], pages: [] },
  }

  // 4. Each customer's pages in order number, four customers at a time.
  const groups = new Map<string, SlipPage[]>()
  for (const page of pages) { const o = open.get(page.order_id), key = o ? personKey(o) : page.order_id; groups.set(key, [...(groups.get(key) ?? []), page]) }
  const ready: Ready[] = []
  const queue = [...groups.values()]
  await Promise.all(Array.from({ length: Math.min(GROUPS_AT_ONCE, queue.length) }, async () => {
    for (let group = queue.shift(); group; group = queue.shift()) {
      for (const page of group) {
        try { const done = await work(page, ctx); if (done) ready.push(done) }
        catch (cause) { await red(ctx, page, 'check', `Loupe stopped on this page: ${why(cause)}. It is tried again in 5 minutes.`, 'ERROR') } // a booking sent before the stop keeps its reference: recover() settles it
      }
    }
  }))
  for (const [id, health] of ctx.health) if (ctx.changed.has(id)) await store.saveHealth(id, health).catch(cause => console.error('courier health not saved', id, why(cause)))
  const booking = Date.now()

  // 5. Paper: every ready page, by order number, marked printed first; a page another hand dropped meanwhile stays off it.
  ready.sort((a, b) => a.page.order_number - b.page.order_number || a.page.created_at.localeCompare(b.page.created_at))
  if (ready.length && !batchId) batchId = await store.createBatch({ by, fromNumber })
  const printed: Ready[] = []
  for (const done of ready) if (await store.settle(done.page, token, { state: 'printed', batchId: batchId!, by })) printed.push(done)
  const printedAt = deps.now().toISOString(), note = `Packing slip printed from Loupe by ${by}`
  const progress = new Map<string, { progress: Progress; error: string | null }>()
  for (let start = 0; start < printed.length; start += MARK_AT_ONCE) {
    await Promise.all(printed.slice(start, start + MARK_AT_ONCE).map(async done => {
      const order = done.order
      await store.setPrinted(order.id, { mark: done.mark, lines: printedLines(order), addressKey: addressHash(order), heldAt: isHeld(done.mark) ? printedAt : null })
      // In progress: first slips and released holds that go now (R4.5); the other pages' orders are In progress already.
      if (done.page.kind !== 'slip' && done.page.kind !== 'released') return
      const result = await markInProgress(order, done.mark, note, deps.reportProgress)
      progress.set(order.id, result)
      await store.setProgress(order.id, result.progress, result.error)
    }))
  }
  if (batchId) await store.finishBatch(batchId, printed.length)
  const failed = printed.flatMap(done => { const error = progress.get(done.order.id)?.error; return error ? [{ name: done.order.name, error }] : [] })
  const outcome: PrintOutcome = {
    batchId, printed: printed.length, baseline, marks: countMarks(printed.filter(done => done.page.kind === 'slip').map(done => done.mark)),
    booked: ctx.out.booked, red: ctx.out.red, questions: ctx.out.questions, dropped: ctx.out.dropped, failed, leftOut: selection.leftOut, printedAt,
    rows: printed.map(done => ({
      order_id: done.order.id, order_name: done.order.name, order_number: num(done.order.name), mark: done.mark, strip: ctx.strips.get(done.order.id) ?? done.strip,
      progress: progress.get(done.order.id)?.progress ?? ctx.rows.get(done.order.id)?.progress ?? 'not_needed',
      page: { kind: done.page.kind, detail: done.page.detail, firstPrinted: ctx.rows.get(done.order.id)?.firstPrinted ?? null, number: done.booked },
    })),
    orders: printed.map(done => done.order),
  }
  const couriers: Record<string, number> = {}
  for (const done of printed) { const key = done.strip.ridesOn ? 'rides' : done.strip.roll ? 'roll sticker' : done.strip.dTracking ? 'D tracking' : done.strip.carrier ?? 'no courier'; couriers[key] = (couriers[key] ?? 0) + 1 }
  await store.record(batchId, 'slips.printed', {
    printed: outcome.printed, baseline, marks: outcome.marks, couriers, booked: ctx.out.booked, red: ctx.out.red, questions: ctx.out.questions, dropped: ctx.out.dropped,
    failed: failed.map(item => item.name), pages: ctx.out.pages, health: Object.fromEntries([...ctx.changed].map(id => [id, ctx.health.get(id)])), fromNumber, skippedAsTaken: wanted.length - inserted.size,
    ms: { read: read - started, book: booking - read, mark: Date.now() - booking },
  }, by)
  return outcome
}

/** Marks again every order whose In-progress write failed. */
export async function retryProgress(batchId: string, rows: readonly { order_id: string; order_name: string; mark: Mark | 'BASELINE'; progress: Progress }[], by: string, deps: { readOrders: PrintDeps['readOrders']; reportProgress: PrintDeps['reportProgress']; store: Pick<PrintStore, 'setProgress' | 'record'> }): Promise<{ fixed: number; failed: { name: string; error: string }[] }> {
  const pending = rows.filter(row => row.progress === 'failed')
  if (!pending.length) return { fixed: 0, failed: [] }
  const orders = new Map((await deps.readOrders(pending.map(row => row.order_id))).map(order => [order.id, order]))
  const failed: { name: string; error: string }[] = []
  let fixed = 0
  for (const row of pending) {
    const order = orders.get(row.order_id)
    const result = order ? await markInProgress(order, row.mark, `Packing slip printed from Loupe by ${by}`, deps.reportProgress) : { progress: 'failed' as const, error: 'Shopify could not return this order.' }
    await deps.store.setProgress(row.order_id, result.progress, result.error)
    if (result.error) failed.push({ name: row.order_name, error: result.error }); else fixed++
  }
  await deps.store.record(batchId, 'slips.progress_retried', { fixed, failed: failed.map(item => item.name) }, by)
  return { fixed, failed }
}

export class NoSuchSlip extends Error { constructor(message: string) { super(message); this.name = 'NoSuchSlip' } }
/** The slip of one order needs a new page instead of a reprint; the message says what happens next. */
export class NewPageQueued extends Error { constructor(message: string) { super(message); this.name = 'NewPageQueued' } }
export interface ReprintDeps {
  readOrders: PrintDeps['readOrders']
  loadRow(orderNumber: number): Promise<SlipPrintRow | null>
  requestCancel(input: CancelInput): Promise<'requested' | 'already'>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
}
/** One order's slip again (D181), as stored: Reprint never books (D192). A slip whose order got its address since it printed
 * as Need Address, or whose live number was booked for another address, is not reprinted: an `address` page is queued (the
 * old number cancelled first) and prints with the next print, with "Address changed, new slip" on top (R5.1). */
export async function reprintOne(orderNumber: number, by: string, deps: ReprintDeps): Promise<{ row: SlipPrintRow; order: SlipOrder }> {
  const stored = await deps.loadRow(orderNumber)
  if (!stored || stored.mark === 'BASELINE') throw new NoSuchSlip(`Qimati${orderNumber} has no slip printed from Loupe.`)
  const [order] = await deps.readOrders([stored.order_id])
  if (!order) throw new NoSuchSlip(`Qimati${orderNumber} could not be read from Shopify.`)
  const open = order.fulfillmentStatus !== 'FULFILLED'
  const gotAddress = stored.strip.flags.includes(NEED_ADDRESS) && !!order.shippingAddress?.address1
  const live = stored.strip.tracking?.number, moved = !!live && stored.strip.tracking!.addressKey !== addressKey(order)
  if (open && (gotAddress || moved)) {
    if (moved) await deps.requestCancel({ orderId: order.id, orderNumber, courier: stored.strip.tracking!.courier ?? 'DTDC', number: live!, reason: 'address', by })
    const queued = await deps.queuePage({ orderId: order.id, orderNumber, kind: 'address', by })
    throw new NewPageQueued(`${order.name}'s address ${gotAddress ? 'arrived' : 'changed'} after its slip printed${moved ? `, so its number ${live} is cancelled` : ''}. ${queued === 'already' ? 'Its new slip is already waiting' : 'A new slip is queued'}: it prints with the next print (press Print, or the office PC within 3 minutes).`)
  }
  return { row: stored, order }
}
