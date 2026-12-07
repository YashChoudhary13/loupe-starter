import { createHash } from 'node:crypto'
import { CourierError, type Courier, type CourierId, type CourierLabel, type Couriers } from '@/lib/couriers/types'
import type { CancelInput } from '@/lib/flow/cancels'
import { istDay, windowDay } from '@/lib/flow/day'
import { boxReference, nextReference, resendReference } from '@/lib/flow/numbers'
import type { QueuePageInput, RedKind, SlipPage, SlipPageDetail } from '@/lib/flow/pages'
import type { AlertInput, CancelReason, PageKind } from '@/lib/flow/types'
import { gujarat, indiaPostTag, international, pinOf, type CarrierCheck } from './carrier'
import { personKey, type ClubMember, type DecideParcel } from './club'
import { addressKey, near } from './dtdc'
import { contactPhones, customers, holdReason, isHeld, item, lines, notePhones, num, paid, plan, units } from './plan'
import { NEED_ADDRESS, type Mark, type Progress, type SlipCarrier, type SlipDocumentRow, type SlipOrder, type SlipPrintRow, type SlipRow, type SlipStrip } from './types'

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
export interface CourierHealth { down: boolean; code: string | null; failures: number; since: string | null }
export const HEALTHY: CourierHealth = { down: false, code: null, failures: 0, since: null }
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
export const RETRY_AFTER_MS = 10_000 // R2.2
export const RED_RETRY_MS = 5 * 60_000 // R2.3: red pages are tried again by the print requests of office time
const DOWN_AFTER = 3 // R2.3
/** Pages that carry the parcel's own number and go through the club rules. */
const PARCEL_KINDS: ReadonlySet<PageKind> = new Set(['slip', 'released', 'address', 'courier'])
/** A page that replaces the parcel's number cancels a live one first. */
const REPLACES: Partial<Record<PageKind, CancelReason>> = { released: 'hold', address: 'address', courier: 'courier', club: 'rebook' }
const why = (cause: unknown): string => (cause instanceof Error ? cause.message : 'No answer.').slice(0, 300)

export const printedLines = (order: SlipOrder): PrintedLine[] => lines(order).map(line => ({ key: `${line.sku ?? ''}|${line.title}|${line.variantTitle ?? ''}`, title: item(line), sku: line.sku, quantity: line.unfulfilledQuantity }))
export const addressHash = (order: SlipOrder): string => createHash('sha256').update(addressKey(order)).digest('hex')
const onDelhiveryList = (order: SlipOrder, phones: ReadonlySet<string> | undefined): boolean => !!phones?.size && [...contactPhones(order), ...notePhones(order)].some(phone => phones.has(phone))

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

/** The courier a parcel goes by (§2.2), first match wins. An order with no address prints Need Address and no courier
 * whatever else it is (R1.4, owner). null = nobody could say: the page waits red and is tried again (R1.9). */
type Choice = { carrier: SlipCarrier; dTracking: boolean } | { carrier: undefined } | { carrier: null; reason: string }
const bookable = (choice: Choice): choice is { carrier: CourierId; dTracking: false } => (choice.carrier === 'DTDC' && !(choice as { dTracking: boolean }).dTracking) || choice.carrier === 'Delhivery'

interface Ready { page: SlipPage; order: SlipOrder; mark: Mark; strip: SlipStrip; booked: string | null }
interface Ctx {
  deps: PrintDeps; by: string; token: string; now: Date
  open: Map<string, SlipOrder>; byId: Map<string, SlipOrder>; planned: Map<string, SlipRow>
  rows: Map<string, StoredRow>; strips: Map<string, SlipStrip>; printing: Set<string>
  /** R2.3: a courier down at the start is asked by one page, the probe; the others wait for its answer. */
  health: Map<CourierId, CourierHealth>; changed: Set<CourierId>; probe: Map<CourierId, Promise<boolean>>; alerted: Set<string>
  pins: Map<string, Promise<CarrierCheck>>; retried: Set<string>
  out: { booked: Record<string, string>; red: { name: string; reason: string }[]; questions: string[]; dropped: { name: string; reason: string }[]; pages: Record<string, unknown>[] }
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

/** One page, from the fresh read. Returns the page ready for paper, or null once it is settled red, as a question, or dropped. */
async function work(page: SlipPage, ctx: Ctx): Promise<Ready | null> {
  const order = page.kind === 'resend' ? ctx.byId.get(page.order_id) : ctx.open.get(page.order_id)
  const row = ctx.rows.get(page.order_id)
  if (!order || !row || (page.kind === 'resend' && order.cancelledAt)) return drop(ctx, page, gone(ctx, page))
  const held = !!holdReason(order), unpaid = !paid(order)
  // R1.3: not fully paid counts as held: never booked, no slip. The watcher (E) marks it held and queues "Hold -> In
  // progress" once it is paid.
  if (page.kind !== 'resend' && unpaid) return drop(ctx, page, `payment ${order.financialStatus.replace(/_/g, ' ').toLowerCase()}`)
  if (held && page.kind !== 'slip' && page.kind !== 'resend') return drop(ctx, page, `held: ${holdReason(order)}`)
  const planned = ctx.planned.get(order.id)
  const mark: Mark = planned?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark)
  let strip = ctx.strips.get(order.id) ?? row.strip
  if (planned) strip = await patch(ctx, order, { detail: planned.strip.detail, flags: planned.strip.flags, how: planned.strip.how, heldWith: planned.strip.heldWith, with: planned.strip.with })
  const ready = (booked: string | null = null): Ready => ({ page, order, mark, strip: ctx.strips.get(order.id) ?? strip, booked })
  if (page.kind === 'added') return ready() // added items keep the number (R5.3)

  const forced = page.kind === 'box' ? (strip.tracking?.courier ?? (strip.carrier === 'Delhivery' ? 'Delhivery' : 'DTDC')) : page.detail.courier
  const choice = await choose(order, planned?.strip.flags ?? strip.flags, forced, ctx)
  if (choice.carrier === undefined) return page.kind === 'slip' ? ready() : drop(ctx, page, 'the order still has no address')
  // R1.2: a held order's first slip prints HOLD and is never booked. It names its courier when one is known (D162; the
  // hold list lists it beside the order, R4.7); a courier check with no answer does not hold up a HOLD slip.
  if (page.kind === 'slip' && isHeld(mark)) {
    if (choice.carrier) await patch(ctx, order, { carrier: choice.carrier, dTracking: choice.dTracking || null })
    return ready()
  }
  if (choice.carrier === null) return red(ctx, page, 'check', choice.reason, 'NO_COURIER')
  strip = await patch(ctx, order, { carrier: choice.carrier, dTracking: choice.dTracking || null })
  // A roll-sticker page (R2.4) and a parcel Loupe does not book print without a number; a number it replaces goes first.
  const replace = REPLACES[page.kind]
  // R2.4: the owner chose to print it with a roll sticker; the strip keeps it (the hand list numbers it).
  if (page.detail.roll) strip = await patch(ctx, order, { roll: true })
  if (page.detail.roll || !bookable(choice)) {
    if (replace && strip.tracking?.number) await cancelOwn(ctx, order, replace)
    return ready()
  }
  const courier = ctx.deps.couriers[choice.carrier]
  if (!courier) return ready() // not set up in Loupe: the slip names the courier and the desk books it, as before D184

  // A reference sent before (the request died, or the answer was lost) is settled first: never booked blindly twice.
  if (page.booking_ref) {
    const settled = await recover(ctx, page, order, courier)
    if (settled !== 'rebook') return settled
  }
  if (page.kind === 'box') return strip.tracking?.number ? book(ctx, page, order, courier, 'box', units(order)) : drop(ctx, page, 'the parcel has no live number to add a box to')
  if (page.kind === 'resend') return book(ctx, page, order, courier, 'resend', units(order))
  if (page.kind === 'slip' && strip.tracking?.number) return ready(strip.tracking.number) // booked before the request that claimed it died

  let pieces = units(order)
  if (PARCEL_KINDS.has(page.kind)) {
    const decided = await decide(ctx, page, order, strip)
    if (decided.kind === 'settled') return decided.ready
    pieces = decided.pieces
  } else if (page.kind === 'club') {
    pieces += [...ctx.open.values()].filter(o => ctx.strips.get(o.id)?.ridesOn?.order === num(order.name)).reduce((sum, o) => sum + units(o), 0)
  }
  if (replace && ctx.strips.get(order.id)?.tracking?.number) await cancelOwn(ctx, order, replace)
  return book(ctx, page, order, courier, 'parcel', pieces)
}

/** R3 through C's `decideParcel`, executed: ride, ask, wait, or book with the pieces of every order travelling in the parcel. */
async function decide(ctx: Ctx, page: SlipPage, order: SlipOrder, strip: SlipStrip): Promise<{ kind: 'settled'; ready: Ready | null } | { kind: 'book'; pieces: number }> {
  const key = personKey(order), self = member(ctx, order)
  const sameOrders = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === key && (ctx.rows.has(o.id) || ctx.printing.has(o.id)))
  const answers: Record<number, 'here' | 'left'> = page.detail.answer && page.detail.older ? { [page.detail.older]: page.detail.answer } : {}
  const decision = ctx.deps.decide(self, sameOrders.map(o => member(ctx, o)), ctx.now, answers)
  const byNumber = (n: number) => sameOrders.find(o => num(o.name) === n)
  if (decision.kind === 'ask') {
    await settleAs(ctx, page, { state: 'question', detail: { ...page.detail, older: decision.older, answer: undefined } }, `asks whether Qimati${decision.older} is still in the office`)
    ctx.out.questions.push(`Is Qimati${decision.older} still in the office? (for ${order.name})`)
    return { kind: 'settled', ready: null }
  }
  if (decision.kind === 'wait') return { kind: 'settled', ready: await red(ctx, page, 'wait', `Travels with Qimati${decision.on}, whose booking has not gone through; both print together.`, 'WAIT') }
  if (decision.kind === 'ride') {
    const carrying = byNumber(decision.on), live = carrying ? ctx.strips.get(carrying.id)?.tracking : undefined
    if (!carrying || !live?.number) return { kind: 'settled', ready: await red(ctx, page, 'wait', `Should travel with Qimati${decision.on}, which has no live number now.`, 'WAIT') }
    const on = { order: decision.on, number: live.number, courier: live.courier ?? 'DTDC' }
    for (const n of decision.cancel) { // R3.7: the oldest number is kept; the others are cancelled and their orders ride too
      const other = byNumber(n)
      if (!other) continue
      if (ctx.strips.get(other.id)?.tracking?.number) await cancelOwn(ctx, other, 'club')
      await patch(ctx, other, { ridesOn: on })
    }
    if (strip.tracking?.number) await cancelOwn(ctx, order, REPLACES[page.kind] ?? 'club')
    await patch(ctx, order, { ridesOn: on, roll: null })
    // R3.9 (lead, the owner's question 2): a Delhivery number is booked again with the joint pieces; its page prints next.
    if (decision.rebook) await ctx.deps.store.queuePage({ orderId: carrying.id, orderNumber: decision.on, kind: 'club', by: ctx.by })
    return { kind: 'settled', ready: { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'CLUB', strip: ctx.strips.get(order.id)!, booked: null } }
  }
  // book: R3.4 and R3.5, the orders without a number of their own travel in this parcel, held ones too.
  if (strip.ridesOn) await patch(ctx, order, { ridesOn: null })
  const partners = sameOrders.filter(o => { const s = ctx.strips.get(o.id); return !s?.tracking?.number && (!s?.ridesOn || s.ridesOn.order === self.number) && answers[num(o.name)] !== 'left' })
  return { kind: 'book', pieces: units(order) + partners.reduce((sum, o) => sum + units(o), 0) }
}

function member(ctx: Ctx, order: SlipOrder): ClubMember {
  const strip = ctx.strips.get(order.id), number = strip?.tracking?.number
  return {
    number: num(order.name), person: personKey(order), held: !!holdReason(order) || !paid(order), printedAt: ctx.rows.get(order.id)?.firstPrinted ?? null,
    printingNow: ctx.printing.has(order.id), live: number ? { courier: strip?.tracking?.courier ?? 'DTDC', number } : null, ridesOn: strip?.ridesOn?.order ?? null, roll: !!strip?.roll,
  }
}

async function choose(order: SlipOrder, flags: readonly string[], forced: SlipCarrier | undefined, ctx: Ctx): Promise<Choice> {
  if (flags.includes(NEED_ADDRESS)) return { carrier: undefined }
  if (forced) return { carrier: forced, dTracking: forced === 'DTDC' && near(order) }
  if (indiaPostTag(order)) return { carrier: 'Speed Post', dTracking: false }
  if (international(order)) return { carrier: 'International', dTracking: false }
  if (onDelhiveryList(order, ctx.deps.delhiveryPhones)) return { carrier: 'Delhivery', dTracking: false }
  if (gujarat(order)) return { carrier: 'Tirupati', dTracking: false }
  const pin = pinOf(order)
  if (!pin) return { carrier: null, reason: 'The address has no six-digit pincode. Correct it in Shopify; Loupe tries again in 5 minutes.' }
  if (!ctx.pins.has(pin)) ctx.pins.set(pin, ctx.deps.carrierFor(pin))
  const check = await ctx.pins.get(pin)!
  if (!check.carrier) return { carrier: null, reason: `No courier answered for pincode ${pin} (DTDC: ${check.dtdc}; Delhivery: ${check.delhivery}). Loupe tries again in 5 minutes.` }
  return { carrier: check.carrier, dTracking: check.carrier === 'DTDC' && near(order) }
}

/** The courier after an order refusal (R2.1): DTDC → Delhivery where it serves the pincode → India Post; Delhivery → India
 * Post. null: Delhivery could not be asked, so the page waits red. */
async function nextCourier(ctx: Ctx, order: SlipOrder, from: CourierId): Promise<SlipCarrier | null> {
  if (from === 'Delhivery') return 'Speed Post'
  const pin = pinOf(order)
  const serves = pin && ctx.deps.delhiveryServes ? await ctx.deps.delhiveryServes(pin).catch(() => null) : null
  return serves === null ? null : serves ? 'Delhivery' : 'Speed Post'
}

type Kind = 'parcel' | 'box' | 'resend'
const referenceFor = (kind: Kind, order: SlipOrder, strip: SlipStrip, lost: string | null): string => (kind === 'box' ? boxReference(order.name, strip) : kind === 'resend' ? resendReference(order.name, strip) : nextReference(order.name, strip, lost))

/** Books the parcel at one courier, then the next on an order refusal (R2.1). An account failure is tried once more after
 * 10 seconds (R2.2) and then waits red; three in a row with the same code mark the courier down and its other pages wait
 * red without a call, one page per request asking again (R2.3). */
async function book(ctx: Ctx, page: SlipPage, order: SlipOrder, first: Courier, kind: Kind, pieces: number): Promise<Ready | null> {
  let courier: Courier | undefined = first
  for (let hop = 0; courier && hop < 3; hop++) {
    const id: CourierId = courier.id, health = await healthOf(ctx, id)
    let probing: ((up: boolean) => void) | null = null
    if (health.down) {
      const probe = ctx.probe.get(id)
      if (!probe) ctx.probe.set(id, new Promise<boolean>(resolve => { probing = resolve })) // this page asks (R2.3)
      else if (!(await probe)) return red(ctx, page, 'account', `${id} is not booking (${health.code}); Loupe asks again in 5 minutes.`, health.code)
    }
    try {
      const outcome = await bookAt(ctx, page, order, courier, kind, pieces)
      if (outcome !== 'next') return outcome
    } finally { (probing as ((up: boolean) => void) | null)?.(!(ctx.health.get(id)?.down ?? false)) }
    const next = await nextCourier(ctx, order, id)
    if (next === null) return red(ctx, page, 'check', `${id} refused this parcel, and Delhivery could not be asked whether it serves this pincode; Loupe tries again in 5 minutes.`, 'NO_COURIER')
    await patch(ctx, order, { carrier: next, dTracking: null })
    courier = next === 'Delhivery' ? ctx.deps.couriers.Delhivery : undefined
    if (!courier) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip: ctx.strips.get(order.id)!, booked: null }
  }
  return red(ctx, page, 'check', 'No courier would take this parcel.', 'NO_COURIER')
}

/** One courier, one booking (and its one retry after 10 s, R2.2). 'next' = an order refusal: the parcel moves on. */
async function bookAt(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, kind: Kind, pieces: number): Promise<Ready | null | 'next'> {
  const { store } = ctx.deps, id = courier.id
  const strip = ctx.strips.get(order.id)!, ref = referenceFor(kind, order, strip, null)
  if (!(await store.markPage(page.id, ctx.token, { booking_ref: ref }))) return null // dropped by another hand meanwhile
  page.booking_ref = ref
  const parcel = { reference: ref, orders: [order], pieces }
  let answer = await attempt(courier, parcel)
  if (answer instanceof CourierError && answer.kind === 'account' && !(await healthOf(ctx, id)).down) { await ctx.deps.sleep(RETRY_AFTER_MS); answer = await attempt(courier, parcel) }
  if (!(answer instanceof CourierError)) { noteHealth(ctx, id, null); return booked(ctx, page, order, courier, kind, answer, ref) }
  if (answer.kind === 'unknown') return lost(ctx, page, order, courier, ref, answer, kind, pieces)
  await store.markPage(page.id, ctx.token, { booking_ref: null })
  page.booking_ref = null
  if (answer.kind === 'account') {
    noteHealth(ctx, id, answer.code ?? 'ACCOUNT')
    await alertDown(ctx, id, answer, order)
    return red(ctx, page, 'account', answer.message, answer.code)
  }
  noteHealth(ctx, id, null) // it answered: the account works
  if (kind === 'box') return red(ctx, page, 'check', `${id} refused the second box: ${answer.message}`, answer.code)
  ctx.out.pages.push({ page: page.id, order: order.name, refused: id, code: answer.code, reason: answer.message })
  return 'next'
}

async function attempt(courier: Courier, parcel: { reference: string; orders: SlipOrder[]; pieces: number }): Promise<string | CourierError> {
  try { return await courier.book(parcel) }
  catch (cause) { return cause instanceof CourierError ? cause : new CourierError('unknown', why(cause), 'ERROR') }
}

/** A number came back: its label (a label that cannot be read never costs the number), then the row. */
async function booked(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, kind: Kind, number: string, ref: string): Promise<Ready | null> {
  const { store } = ctx.deps
  let label: CourierLabel | null = null
  try { label = await courier.label(number) } catch (cause) { console.error('label not read', courier.id, number, why(cause)) }
  const strip = ctx.strips.get(order.id)!
  const tracking = kind === 'box' ? { boxes: [...(strip.tracking?.boxes ?? []), { number, ...(label ? { label } : {}) }] }
    : kind === 'resend' ? { resent: [...(strip.tracking?.resent ?? []), { number, at: ctx.now.toISOString(), ...(label ? { label } : {}) }] }
      : { number, ref, courier: courier.id, addressKey: addressKey(order), label, error: null }
  const after = await store.setTracking(order.id, strip.tracking ? tracking : { number: '', addressKey: addressKey(order), ...tracking })
  if (after) ctx.strips.set(order.id, after)
  if (kind === 'parcel' && ctx.strips.get(order.id)?.roll) await patch(ctx, order, { roll: null })
  await store.markPage(page.id, ctx.token, { booked_number: number })
  if (kind === 'parcel' && page.kind !== 'slip') await store.moveRiders(num(order.name), number, courier.id)
  ctx.out.booked[order.name] = number
  ctx.out.pages.push({ page: page.id, order: order.name, kind: page.kind, booked: number, courier: courier.id, ref })
  return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip: ctx.strips.get(order.id)!, booked: number }
}

/** The booking was sent and no answer came back (§5, risk 3). Delhivery can be asked by reference; DTDC cannot, so the page
 * waits for a person, and the reference is remembered so no later booking reuses it. */
async function lost(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier, ref: string, error: CourierError, kind: Kind, pieces: number): Promise<Ready | null> {
  const found = await courier.findByReference(ref).catch(() => null)
  if (found) return booked(ctx, page, order, courier, kind, found, ref)
  if (kind === 'parcel') await rememberRef(ctx, order, ref)
  if (courier.id !== 'DTDC' && !ctx.retried.has(page.id)) { // Delhivery says it has no such booking: one more try, with a new reference
    ctx.retried.add(page.id)
    return book(ctx, page, order, courier, kind, pieces)
  }
  return red(ctx, page, 'answer_lost', `${courier.id} may hold a booking with reference ${ref}; its answer was lost (${error.message}) Look ${ref} up on ${courier.id}'s site and cancel it if it is there, then press Retry.`, error.code)
}
const rememberRef = async (ctx: Ctx, order: SlipOrder, ref: string) => {
  const strip = ctx.strips.get(order.id)
  const after = await ctx.deps.store.setTracking(order.id, strip?.tracking ? { ref } : { number: '', addressKey: addressKey(order), ref })
  if (after) ctx.strips.set(order.id, after)
}

/** A page claimed with a booking reference already sent: the request that sent it died, or the answer was lost. */
async function recover(ctx: Ctx, page: SlipPage, order: SlipOrder, courier: Courier): Promise<Ready | null | 'rebook'> {
  const ref = page.booking_ref!, strip = ctx.strips.get(order.id)!
  const kind: Kind = page.kind === 'box' ? 'box' : page.kind === 'resend' ? 'resend' : 'parcel'
  if (kind === 'parcel' && strip.tracking?.ref === ref && strip.tracking.number) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip, booked: strip.tracking.number }
  if (page.booked_number) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? 'PACK', strip, booked: page.booked_number }
  const found = await courier.findByReference(ref).catch(() => null)
  if (found) return booked(ctx, page, order, courier, kind, found, ref)
  if (courier.id !== 'DTDC') { if (kind === 'parcel') await rememberRef(ctx, order, ref); return 'rebook' }
  if (kind === 'parcel') await rememberRef(ctx, order, ref)
  return red(ctx, page, 'answer_lost', `DTDC may hold a booking with reference ${ref}: this page stopped while it was being booked. Look ${ref} up on DTDC's site and cancel it if it is there, then press Retry.`, 'ANSWER_LOST')
}

async function healthOf(ctx: Ctx, id: CourierId): Promise<CourierHealth> {
  if (!ctx.health.has(id)) ctx.health.set(id, await ctx.deps.store.health(id).catch(() => HEALTHY))
  return ctx.health.get(id)!
}
/** null = the courier answered (booked or refused the parcel): the run of account failures ends. */
function noteHealth(ctx: Ctx, id: CourierId, code: string | null): void {
  const was = ctx.health.get(id) ?? HEALTHY
  const next: CourierHealth = code === null ? HEALTHY : (() => {
    const failures = was.code === code ? was.failures + 1 : 1, down = was.down || failures >= DOWN_AFTER
    return { down, code, failures, since: down ? was.since ?? ctx.now.toISOString() : null }
  })()
  if (code === null && was.down) ctx.out.pages.push({ courier: id, up: true, was: was.code })
  if (next.down && !ctx.probe.has(id)) ctx.probe.set(id, Promise.resolve(false)) // down in this request: the rest wait without a call
  if (JSON.stringify(next) !== JSON.stringify(was)) { ctx.health.set(id, next); ctx.changed.add(id) }
}
/** R2.1: an account failure tells the owner, once per courier, code and day (H keeps the key). */
async function alertDown(ctx: Ctx, id: CourierId, error: CourierError, order: SlipOrder): Promise<void> {
  const key = `courier_down:${id}:${error.code ?? 'ACCOUNT'}:${istDay(ctx.now)}`
  if (ctx.alerted.has(key)) return
  ctx.alerted.add(key)
  await ctx.deps.alert({ kind: 'courier_down', key, headline: `${id} is not booking: ${error.code ?? 'account problem'}.`, lines: [error.message, 'Those orders wait red in Print slips and are tried again every 5 minutes. Loupe does not move them to another courier.'], orders: [num(order.name)] })
    .catch(cause => console.error('courier alert not raised', key, why(cause)))
}

async function patch(ctx: Ctx, order: SlipOrder, fields: Record<string, unknown>): Promise<SlipStrip> {
  const after = await ctx.deps.store.patchStrip(order.id, fields)
  if (after) ctx.strips.set(order.id, after)
  return ctx.strips.get(order.id) ?? after!
}
/** The order's own live number must not travel any more: it moves to cancelled in the same call that queues its cancel. */
async function cancelOwn(ctx: Ctx, order: SlipOrder, reason: CancelReason): Promise<void> {
  const tracking = ctx.strips.get(order.id)?.tracking
  if (!tracking?.number) return
  const number = tracking.number, courier = tracking.courier ?? 'DTDC'
  await ctx.deps.store.requestCancel({ orderId: order.id, orderNumber: num(order.name), courier, number, reason, by: ctx.by })
  ctx.strips.set(order.id, { ...ctx.strips.get(order.id)!, tracking: { ...tracking, number: '', cancelled: [...new Set([...(tracking.cancelled ?? []), number])] } })
  ctx.out.pages.push({ order: order.name, cancelled: number, courier, reason })
}

function gone(ctx: Ctx, page: SlipPage): string {
  const order = ctx.byId.get(page.order_id)
  if (!order) return 'Shopify no longer returns the order'
  if (order.cancelledAt) return 'the order was cancelled'
  if (order.fulfillmentStatus === 'FULFILLED') return 'the order is fulfilled'
  return 'the order is no longer open'
}
async function settleAs(ctx: Ctx, page: SlipPage, outcome: PageOutcome, said: string): Promise<boolean> {
  const done = await ctx.deps.store.settle(page, ctx.token, outcome)
  ctx.out.pages.push({ page: page.id, order: page.order_number, kind: page.kind, outcome: outcome.state, said, settled: done })
  return done
}
async function drop(ctx: Ctx, page: SlipPage, reason: string): Promise<null> {
  if (await settleAs(ctx, page, { state: 'dropped', reason }, reason)) ctx.out.dropped.push({ name: `Qimati${page.order_number}`, reason })
  return null
}
/** A booking reference still on the page stays (`page.booking_ref`): the next claim settles it before anything is booked. */
async function red(ctx: Ctx, page: SlipPage, kind: RedKind, reason: string, code: string | null): Promise<null> {
  const outcome: PageOutcome = { state: 'red', kind, reason: reason.slice(0, 500), code, nextTryAt: kind === 'answer_lost' ? null : new Date(ctx.now.getTime() + RED_RETRY_MS).toISOString(), redSince: page.red_since ?? ctx.now.toISOString(), bookingRef: page.booking_ref }
  if (await settleAs(ctx, page, outcome, reason)) ctx.out.red.push({ name: `Qimati${page.order_number}`, reason })
  return null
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
