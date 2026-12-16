import { createHash } from 'node:crypto'
import type { ProofRead } from '@/lib/couriers'
import type { CourierId, Couriers } from '@/lib/couriers/types'
import type { CancelAnswer, CancelInput } from '@/lib/flow/cancels'
import { windowDay } from '@/lib/flow/day'
import { istDay } from '@/lib/flow/day'
import { addressHash, slipLines, type StoredLine } from '@/lib/flow/numbers'
import { cancelledUnsent, goneSlips } from '@/lib/flow/summary'
import type { QueuePageInput, RedKind, SlipPage } from '@/lib/flow/pages'
import type { AlertInput, PageDetail } from '@/lib/flow/types'
import { drop, FIRST, patch, red, stopped, why, work, type CourierHealth, type Ctx, type Ready } from './book'
import type { CarrierCheck } from './carrier'
import { personKey, type DecideParcel } from './club'
import { addressKey } from './dtdc'
import { boxWas, handPaper, restate, taken, unbookedPaper } from './paper'
import { customers, heldNow, holdReason, isHeld, num, paid, plan } from './plan'
import { parseSingleOrder, singleDeps, singleSelection, SinglePrintError } from './single'
import { type Mark, type Progress, type SlipDocumentRow, type SlipOrder, type SlipPrintRow, type SlipRow, type SlipStrip } from './types'

export { HEALTHY, RED_RETRY_MS, RETRY_AFTER_MS, type CourierHealth } from './book'
/**
 * The print queue (D192, design §2.3, §2.4). One print request (the button, or the office PC's page every 3 minutes) turns
 * new orders into slip rows with a first page, claims every page that is due, and works each person's pages under that
 * person's claim (point 7), from fresh reads: drops a page when its order is gone, plans its mark again, chooses the
 * courier (R1, §2.2), lets the club rules decide (C, `decideParcel`), and books the courier. Only a page that booked, or
 * needs no booking, prints: no label, no print (R1.6). A failed booking goes red and is tried again (R2), a lost answer
 * waits for a person, a courier that keeps failing for its account is asked once per request until it answers (R2.3).
 * Every I/O is behind `deps`, so the whole sequence runs in tests with fakes.
 */
export interface NewPrintRow { orderId: string; orderName: string; orderNumber: number; mark: Mark | 'BASELINE'; strip: SlipStrip; windowDay: string | null }
/** A stored slip row with the order-flow columns the pipeline reads. `firstPrinted` (design 2.4 point 2): when the first
 * page that could leave printed (never a HOLD slip); null while there is none; a row from before D192 counts from its own
 * printed_at unless it printed HOLD. */
/** `firstPaper` (D202): the same, on paper only (a quiet release is in no batch): the date a later page's "more lines on the
 * slip printed ..." names; null prints the full list. */
/** `paperNumber` (D215): the order's own number on its last label that reached paper (`paperNumberOf`). `booked` (D215): when the
 * page that booked each of its numbers printed (`bookedOf`). */
export interface StoredRow extends SlipPrintRow { firstPrinted: string | null; firstPaper?: string | null; held_at: string | null; lines: StoredLine[] | null; paperNumber?: string | null; booked?: Record<string, string>
  /** D215 round 4 (AUTO_FULFIL on): its live numbers kept as with the courier (a `picked_up` cancel row). */
  kept?: string[] }
/** Point 2, one definition for the store and its fake: the earliest printed page that was not a HOLD slip; a row from
 * before D192 (no pages at all) its own printed_at, unless it printed HOLD. D215: `paper` skips a page that printed without
 * items too (`detail.bare`), so "more lines on the slip printed ..." never names it; the club rules' date does not. */
export function firstPrintedOf(row: Pick<SlipPrintRow, 'mark' | 'printed_at'>, pages: readonly { state: string; printed_at: string | null; printed_mark?: string | null; batch_id?: string | null; detail?: PageDetail | null }[], paper = false): string | null {
  const leaving = pages.filter(page => page.state === 'printed' && page.printed_at && !isHeld(page.printed_mark as Mark) && !(paper && (page.batch_id === null || page.detail?.bare))).map(page => page.printed_at!).sort()
  return leaving[0] ?? (!pages.length && !isHeld(row.mark as Mark) ? row.printed_at : null)
}
export const paperDate = (row: Pick<StoredRow, 'firstPrinted' | 'firstPaper'> | undefined): string | null => (row?.firstPaper !== undefined ? row.firstPaper : row?.firstPrinted) ?? null
/** D215, one definition for the store and its fake: the number the order's latest parcel page on paper booked (a box or a
 * re-send has its own label); null when none did, as for an order printed HOLD only, or a number that never reached paper. */
const PARCEL_PAGES: ReadonlySet<string> = new Set(['slip', 'released', 'address', 'courier', 'club'])
/** D215, one definition for the store and its fake: when the page that booked each number printed (the earliest, if two did). */
export const bookedOf = (pages: readonly { printed_at: string | null; booked_number?: string | null }[]): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const page of pages) if (page.booked_number && page.printed_at && !(out[page.booked_number] && Date.parse(out[page.booked_number]!) <= Date.parse(page.printed_at))) out[page.booked_number] = page.printed_at
  return out
}
export const paperNumberOf = (pages: readonly { state: string; printed_at: string | null; batch_id?: string | null; kind?: string; booked_number?: string | null }[]): string | null =>
  pages.filter(page => page.state === 'printed' && page.printed_at && page.batch_id && page.booked_number && PARCEL_PAGES.has(page.kind ?? '')).sort((a, b) => a.printed_at!.localeCompare(b.printed_at!)).at(-1)?.booked_number ?? null
/** Hard rule 6 (`flow_book`): a booking recorded only while the page's claim is this request's, with the page's number and
 * the travellers pointed at the parcel in the same statement; null when the claim was gone (the number then waits in the
 * row's cancelled list with its cancel queued, so it never stays live). */
export interface BookInput {
  pageId: string; token: string; orderId: string; orderNumber: number; courier: CourierId; number: string
  tracking: Record<string, unknown>; patch: Record<string, unknown>; riders: readonly string[]; rides: { order: number; number: string; courier: CourierId } | null; by: string
}
export type PageOutcome =
  /** `mark`: what the page printed with (R3.6 counts from the first page that is not a HOLD slip); `detail`: recomputed at print (an `added` page). */
  /** `batchId` null: a quiet release (R4.5, owner 8 Dec): it counts as printed everywhere, on no paper and in no batch; `detail.quiet` says so. */
  | { state: 'printed'; batchId: string | null; by: string; mark: Mark; detail?: PageDetail }
  | { state: 'red'; kind: RedKind; reason: string; code: string | null; nextTryAt: string | null; redSince: string; bookingRef: string | null }
  | { state: 'question'; detail: PageDetail }
  | { state: 'dropped'; reason: string }

export interface PrintStore {
  printedOrderIds(ids: readonly string[]): Promise<Set<string>>
  /** A batch counts its printed pages itself as each settles (a trigger), so a restart never leaves it reading empty. */
  createBatch(input: { by: string; fromNumber: number | null }): Promise<string>
  /** The request that made the batch has finished: from now its paper is awaited (point 37, review-b round 4). */
  closeBatch(batchId: string): Promise<void>
  /** `slip_claim`: rows and their queued first pages in one call; the order ids inserted (another request took the rest). */
  claimNew(batchId: string, rows: readonly NewPrintRow[], by: string): Promise<Set<string>>
  /** `slip_claim_due`: every page due now, claimed with this token. */
  claimDue(token: string): Promise<SlipPage[]>
  /** Exact-order first pages only; never the shop-wide due queue. */
  claimOne(token: string, orderId: string): Promise<SlipPage[]>
  linkedOrders(orderNumber: number): Promise<number[]>
  /** Point 7: one person's pages are worked by one request at a time (`flow_lock`, five minutes). */
  lockPerson(key: string, token: string): Promise<boolean>
  unlockPerson(key: string, token: string): Promise<void>
  /** Claimed pages left for a later request, as they were. */
  unclaim(pageIds: readonly string[], token: string): Promise<void>
  /** Point 8: the waiting riders (red, wait) of these orders, claimed to be decided again in this request. */
  claimWaiting(orderIds: readonly string[], token: string): Promise<SlipPage[]>
  rows(orderIds: readonly string[]): Promise<StoredRow[]>
  /** GAP3: the rows of these order numbers (orders no longer open that a person's slips name). */
  rowsByNumbers(orderNumbers: readonly number[]): Promise<StoredRow[]>
  /** Slip rows riding on this number or on this order (A's `ridersOf`), for a club page passed on (point 18). */
  ridersOf(number: string, carryingOrderNumber: number): Promise<SlipPrintRow[]>
  /** Writes on the page while its claim is still this request's; false when it is not (dropped meanwhile). */
  markPage(pageId: string, token: string, fields: { booking_ref?: string | null; booked_number?: string | null }): Promise<boolean>
  /** The strip after the change, or null when the row is gone. Never a booked number: `book` records those. */
  setTracking(orderId: string, tracking: Record<string, unknown>, patch?: Record<string, unknown>): Promise<SlipStrip | null>
  book(input: BookInput): Promise<SlipStrip | null>
  patchStrip(orderId: string, patch: Record<string, unknown>): Promise<SlipStrip | null>
  requestCancel(input: CancelInput): Promise<CancelAnswer>
  /** D215 (re-check 3, fix 3): a number proven with the courier at release, kept as the watcher's `ask` keeps it (`keepPicked`). */
  keep(input: CancelInput): Promise<void>
  queuePage(input: QueuePageInput): Promise<'queued' | 'already'>
  /** A page made already claimed by this request (`followPage`); null when the order has one of that kind waiting. */
  followPage(input: QueuePageInput, token: string): Promise<SlipPage | null>
  /** Point 16: the order's other waiting first pages, dropped once one printed. */
  dropFirstPages(orderId: string, keptPageId: string, reason: string, by: string): Promise<void>
  settle(page: SlipPage, token: string, outcome: PageOutcome): Promise<boolean>
  /** What the watcher compares (E's write rules): `lines` when a first slip or an "Order edited" page prints (ED-L), or on
   * a row without them, absent to leave; `addressKey` when a slip, released or address page prints; `heldAt` a time to set (a HOLD mark), null to clear (a released page), absent to leave. */
  setPrinted(orderId: string, fields: { mark: Mark; lines?: StoredLine[]; addressKey?: string; heldAt?: string | null }): Promise<boolean>
  /** Point 18: a club page's order found held. */
  setHeld(orderId: string, at: string): Promise<void>
  setProgress(orderId: string, progress: Progress, error: string | null): Promise<void>
  /** D212: whether this order's latest slip in a batch is on paper (its batch acknowledged and not closed); true for a slip
   * that printed in no batch, or before D192. Read only with the paper watch on, for a release that would ride quietly. */
  onPaper(orderId: string): Promise<boolean>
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
  /** Point 31: whether a new booking may be made with this courier (`canBook(id, serverEnv)`). */
  canBook(courier: CourierId): boolean
  decide: DecideParcel
  /** Called without awaiting (point 20): it stores first and never throws. */
  alert(input: AlertInput): Promise<unknown>
  now(): Date
  sleep(ms: number): Promise<void>
  newToken(): string
  /** Point 36: how long one request may work from its start (60 s; Cloudflare cuts a request at 100 s). Tests shorten it. */
  workMs?: number
  /** D212: the paper watch is on: a page that goes on paper marks its order In progress once the printer confirms it
   * (`paper-watch.ts`), never in this request. */
  paperWatch?: boolean
  /** D215 (review, defect 1c): P3's strict proof, given only with AUTO_FULFIL on: a release of a number the late-hold guard kept live
   * asks the courier first (`book.ts`). */
  pickedUp?: ProofRead
}
/** `needAddress` (R1.4): orders whose slip printed without an address and still have none. `pairs` (R0, point 27): the
 * same customer by the packing-list rules at different addresses, which Loupe never clubs; the owner sees them. */
export interface Selection { rows: SlipRow[]; baseline: SlipOrder[]; leftOut: string[]; truncated: boolean; unprinted: number; orders: SlipOrder[]; needAddress: string[]; pairs: string[][] }
export interface PrintOutcome {
  batchId: string | null; printed: number; baseline: number; marks: Record<Mark, number>
  /** order name → the number booked on this request */
  booked: Record<string, string>
  red: { name: string; reason: string }[]; questions: string[]; dropped: { name: string; reason: string }[]
  /** In-progress marks Shopify refused */
  failed: { name: string; error: string }[]
  /** Point 36: pages this request did not start (its time ran out); queued as they were, for the page's next post. */
  left: number
  leftOut: string[]; printedAt: string; rows: SlipDocumentRow[]; orders: SlipOrder[]
}
export class NothingToPrint extends Error { constructor(message = 'Nothing new to print.') { super(message); this.name = 'NothingToPrint' } }

/** Eight Shopify writes at a time (2026-10-16); three people booked at a time (point 36), each person's pages one by one
 * in order number, so the club rules see what was booked a moment before (point 1). */
const MARK_AT_ONCE = 8
const GROUPS_AT_ONCE = 3
export const WORK_MS = 60_000
/** E's write rule: `address_key` is rewritten when one of these prints (an `added`, `box` or `resend` page keeps it). */
const ADDRESS_PAGES = new Set(['slip', 'released', 'address'])
const byNumber = (a: SlipOrder, b: SlipOrder) => num(a.name) - num(b.name)
/** The person's claim key: a hash, so `order_flow_state` holds no name or address. */
const personLock = (order: SlipOrder) => `person:${createHash('sha256').update(personKey(order)).digest('hex').slice(0, 32)}`

/** Point 27 (R0): the paper names as a club only orders of the same person. The packing-list rules group by phone, email
 * or account; an order of the customer at another address is left off the slip (`with`, `heldWith`, the mark) and shown
 * to the owner as a pair instead. `orders`: every open order, to look the partners up. */
export function samePerson(rows: readonly SlipRow[], orders: readonly SlipOrder[]): SlipRow[] {
  const byNum = new Map(orders.map(o => [num(o.name), o]))
  return rows.map(row => {
    const key = personKey(row.order), mine = (n: number) => { const o = byNum.get(n); return !!o && personKey(o) === key }
    const withs = row.strip.with.filter(item => mine(item.number))
    if (withs.length === row.strip.with.length) return row
    const heldWith = row.strip.heldWith.filter(mine), held = isHeld(row.mark)
    const list = withs.map(item => `${item.number} (${item.status.toLowerCase()})`).join(', ')
    const detail = [held ? holdReason(row.order) : '', withs.length ? `same customer: ${list}` : ''].filter(Boolean).join('; ') // facts only, as plan()
    const mark: Mark = held ? (withs.length ? 'CLUB + HOLD' : 'HOLD') : withs.length ? 'CLUB' : 'PACK'
    return { ...row, mark, strip: { ...row.strip, detail, with: withs, heldWith } }
  })
}

/** The orders a click would print: open, paid, no slip yet, and at or above `fromNumber` when one is given. Orders below
 * it have no slip either (printed before Loupe); they become baseline rows so they never print later. */
export async function select(deps: { listOpenOrders: PrintDeps['listOpenOrders']; store: Pick<PrintStore, 'printedOrderIds'> }, fromNumber: number | null): Promise<Selection> {
  const { orders, truncated } = await deps.listOpenOrders()
  const printed = await deps.store.printedOrderIds(orders.map(order => order.id))
  const fresh = (o: SlipOrder) => !printed.has(o.id)
  const inRange = (o: SlipOrder) => fresh(o) && (fromNumber === null || num(o.name) >= fromNumber)
  const rows = samePerson(plan(orders, inRange), orders)
  const baseline = fromNumber === null ? [] : orders.filter(o => fresh(o) && paid(o) && num(o.name) < fromNumber).sort(byNumber)
  const leftOut = orders.filter(o => inRange(o) && !paid(o)).sort(byNumber).map(o => `${o.name} (${o.financialStatus.replace(/_/g, ' ').toLowerCase()})`)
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

export async function printSlips(by: string, fromNumber: number | null, deps: PrintDeps, onlyNumber: number | null = null): Promise<PrintOutcome> {
  const started = Date.now(), now = deps.now(), token = deps.newToken()
  if (onlyNumber !== null) { parseSingleOrder(String(onlyNumber)); if (fromNumber !== null) throw new SinglePrintError('Use Print one or Print from, not both.') }
  let selection = await select(deps, fromNumber)
  if (selection.truncated) throw new Error('Shopify has more open orders than Loupe read in one go, so the list is incomplete and nothing was printed. Archive old fulfilled orders in Shopify and try again.')
  const one = onlyNumber === null ? null : await singleSelection(selection, onlyNumber, deps.store)
  if (one) { selection = one.selection; deps = singleDeps(deps, selection.orders.find(o => o.id === one.orderId)!) }
  const store = deps.store
  // 1. New orders become slip rows with a queued first page, in one call; orders below "from" become baseline rows.
  const wanted: NewPrintRow[] = [
    ...selection.rows.map(row => ({ orderId: row.order.id, orderName: row.order.name, orderNumber: num(row.order.name), mark: row.mark, strip: row.strip, windowDay: windowDay(row.order.createdAt) })),
    ...selection.baseline.map(o => ({ orderId: o.id, orderName: o.name, orderNumber: num(o.name), mark: 'BASELINE' as const, strip: { detail: 'printed before Loupe', flags: [], how: [], heldWith: [], with: [] }, windowDay: windowDay(o.createdAt) })),
  ]
  let batchId: string | null = null, inserted = new Set<string>()
  if (wanted.length) { batchId = await store.createBatch({ by, fromNumber }); inserted = await store.claimNew(batchId, wanted, by) }
  const baseline = selection.baseline.filter(o => inserted.has(o.id)).length
  // 2. Every page due now, the ones just queued among them.
  const pages = (one ? await store.claimOne(token, one.orderId) : await store.claimDue(token)).sort((a, b) => a.order_number - b.order_number || a.created_at.localeCompare(b.created_at))
  if (one && !pages.length) throw new SinglePrintError(`Qimati${onlyNumber}'s first slip is not ready. Check its waiting page; a print already in progress will appear under Not on paper.`)
  if (!pages.length && !baseline) throw new NothingToPrint(selection.leftOut.length ? `Nothing new to print. Left out, payment not received: ${selection.leftOut.join(', ')}.` : undefined)
  const read = Date.now()

  // 3. The fresh read of step 1, and by id what is not on it (a re-send's fulfilled order, or the reason a page drops).
  const open = new Map(selection.orders.map(order => [order.id, order]))
  const missing = [...new Set(pages.filter(page => !open.has(page.order_id) || page.kind === 'resend').map(page => page.order_id))]
  const byId = new Map((missing.length ? await deps.readOrders(missing) : []).map(order => [order.id, order]))
  const planned = new Map(samePerson(plan(selection.orders, () => true), selection.orders).map(row => [row.order.id, row]))
  const ctx: Ctx = {
    deps, by, token, now, deadline: started + (deps.workMs ?? WORK_MS), proofs: new Map(), open, byId, planned, rows: new Map(), strips: new Map(), printing: new Set(pages.map(page => page.order_id)), ahead: new Set(), marks: new Map(), gone: new Map(), deciding: new Set(), answers: new Map(),
    health: new Map(), changed: new Set(), probe: new Map(), alerted: new Set(), pins: new Map(), choices: new Map(),
    out: { booked: {}, red: [], questions: [], dropped: [], pages: [] },
  }

  // 4. One person's pages one by one in order number, under that person's claim (points 1 and 7), three people at a time,
  // for at most 60 s (point 36).
  const people = new Map<string, SlipPage[]>()
  for (const page of pages) { const o = open.get(page.order_id), key = o ? personKey(o) : `order:${page.order_id}`; people.set(key, [...(people.get(key) ?? []), page]) }
  const ready: Ready[] = [], unstarted: SlipPage[] = [], deadline = ctx.deadline // counted from the request's start
  const queue = [...people.entries()]
  let begun = 0
  await Promise.all(Array.from({ length: Math.min(GROUPS_AT_ONCE, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      // Point 36: once the time is up no new person is started (one always is); their pages stay as they were. A person
      // started is finished, never split: the club rules decide a customer's orders printing together (point 7).
      // ponytail: a person started just before 60 s may run on (at most one 20 s booking per page before R2.3 stops a
      // dead courier); add a per-page cut-off if Cloudflare's 100 s is ever reached.
      if (begun > 0 && Date.now() >= deadline) { unstarted.push(...next[1]); continue }
      begun++
      await person(ctx, next[0], next[1], ready)
    }
  }))
  if (unstarted.length) { await store.unclaim(unstarted.map(page => page.id), token); for (const page of unstarted) ctx.printing.delete(page.order_id) }
  for (const [id, health] of ctx.health) if (ctx.changed.has(id)) await store.saveHealth(id, health).catch(cause => console.error('courier health not saved', id, why(cause)))
  const booking = Date.now()

  // 5. Paper: every ready page, by order number, marked printed first; a page another hand dropped meanwhile stays off it.
  // ED-L (lead): an order's Order edited page prints after its other pages (its released page first).
  ready.sort((a, b) => a.page.order_number - b.page.order_number || Number(a.page.kind === 'added') - Number(b.page.kind === 'added') || a.page.created_at.localeCompare(b.page.created_at))
  if (ready.some(done => !done.quiet) && !batchId) batchId = await store.createBatch({ by, fromNumber })
  // R4.5 (owner, 8 Dec): a released hold that rides on a booked number prints nothing; its page closes as printed
  // in no batch, and its row is written and its order marked In progress as if it had printed.
  const printed: Ready[] = [], quiet: Ready[] = []
  for (const done of ready) {
    if (done.quiet) {
      const on = done.strip.ridesOn, reason = on ? `released: rides on Qimati${on.order} (${on.number}), no new page` : `released: the courier has its parcel (${done.booked}), no new page`
      // D215 partner round 5, item d: a release kept with the courier clears its hold mark only once the kept number is saved; if the
      // save fails the page waits red and the mark stays, so P3 never sends on a failed save.
      if (!on && done.booked && !(await store.keep({ orderId: done.order.id, orderNumber: num(done.order.name), courier: done.strip.tracking?.courier ?? 'DTDC', number: done.booked, reason: 'hold', by }).then(() => true, cause => { console.error('kept number not recorded', done.order.name, why(cause)); return false }))) {
        await red(ctx, done.page, 'check', `${done.order.name}'s parcel is with the courier (${done.booked}), but Loupe could not record it. It tries again in 5 minutes.`, 'KEEP_FAILED')
        const courier = done.strip.tracking?.courier ?? 'DTDC' // re-check 7, item 4: told once a day
        void ctx.deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${courier}:${num(done.order.name)}:keep_failed:${istDay(ctx.now)}`, headline: `${done.order.name}'s parcel is with ${courier} (${done.booked}), but Loupe could not record it.`, lines: ['Its release waits; Loupe tries again every 5 minutes.'], orders: [num(done.order.name)] })
          .catch(cause => console.error('keep failed alert not raised', done.order.name, why(cause)))
        continue
      }
      // Settled as printed with no batch (review): the club rules, the scan and the watcher's sweep read it as the order's page
      if (await store.settle(done.page, token, { state: 'printed', batchId: null, by, mark: done.mark, detail: { ...done.page.detail, quiet: true } })) { quiet.push(done); ctx.out.dropped.push({ name: done.order.name, reason }) }
    } else {
      // D215 (R4.5 as the owner changed it on 16 Dec): with RELEASE_STRIP=on a released page prints only the order, the strip and
      // the label, no items; the page says so when it settles, and its reprint and the paper date follow that. It also names the
      // dead label on the parcel: the number of the order's last label on paper, when that number is cancelled now.
      if (done.page.kind === 'released' && process.env.RELEASE_STRIP === 'on') {
        const dead = ctx.rows.get(done.order.id)?.paperNumber, cancelled = (ctx.strips.get(done.order.id) ?? done.strip).tracking?.cancelled ?? []
        done.page.detail = { ...done.page.detail, bare: true, ...(dead && cancelled.includes(dead) ? { dead } : {}) }
      }
      if (await store.settle(done.page, token, { state: 'printed', batchId: batchId!, by, mark: done.mark, ...(done.page.kind === 'added' || done.page.detail.bare ? { detail: done.page.detail } : {}) })) printed.push(done)
    }
  }
  const written = ready.filter(done => printed.includes(done) || quiet.includes(done)) // in the order they were worked
  const printedAt = deps.now().toISOString(), note = `Packing slip printed from Loupe by ${by}`
  const progress = new Map<string, { progress: Progress; error: string | null }>(), marking = new Set<string>()
  for (let start = 0; start < written.length; start += MARK_AT_ONCE) {
    await Promise.all(written.slice(start, start + MARK_AT_ONCE).map(async done => {
      const order = done.order, kind = done.page.kind, row = ctx.rows.get(order.id)
      // E's write rules (design 2.4): lines at every print; the address hash when a first slip, a release or an address
      // page prints (a Need Address row too); held_at set with a HOLD mark when not set yet, cleared by a printed release (point 15).
      // ED-L (lead): only a page that showed the desk the changes stores the lines: an "Order edited" page, and any page of a row
      // without lines, which a first slip always is (its request made the row). Every other page leaves the lines, and the
      // flag, as they are: also the released page of an order printed HOLD only, whose items the desk may have packed from
      // its HOLD slip (R7.8), so only its Order edited page says what changed (lead, 8 Dec).
      const shows = kind === 'added' || !row?.lines
      const fields = { mark: done.mark, ...(shows ? { lines: slipLines(order) } : {}), ...(ADDRESS_PAGES.has(kind) ? { addressKey: addressHash(order) } : {}),
        ...(isHeld(done.mark) ? (row?.held_at ? {} : { heldAt: printedAt }) : kind === 'released' ? { heldAt: null } : {}) }
      // ED-L (lead): three tries in all; a give-up keeps the flag and the page comes again, the safe side (a known limit).
      let stored = false
      for (let tries = 0; tries < 3 && !stored; tries++) stored = await store.setPrinted(order.id, fields)
      if (!stored) console.error('lines not stored after three tries', order.name)
      // ED (lead): the edited flag goes once the page is printed and the lines it showed are stored, and only a flag read under
      // the person's claim (one the watcher set meanwhile stays; the heal sets it again for an `added` page still waiting).
      if (stored && shows && row?.strip.edited === true) await store.patchStrip(order.id, { edited: null }).catch(cause => console.error('edited flag not cleared', order.name, why(cause)))
      if (FIRST.includes(kind)) await store.dropFirstPages(order.id, done.page.id, `another first page of ${order.name} printed`, by) // point 16
      // In progress: first slips and released holds that go now (R4.5), and the open part an edit added (point 39: the scan
      // and By hand fulfil only the In progress part); the other pages' orders are In progress already.
      if (kind !== 'slip' && kind !== 'released' && kind !== 'added') return
      if (deps.paperWatch && !done.quiet) return // D212: marked once the printer confirms the paper; a quiet release has none
      if (marking.has(order.id)) return // its released and Order edited pages print together (ED-L): one report
      marking.add(order.id)
      const result = await markInProgress(order, done.mark, note, deps.reportProgress)
      progress.set(order.id, result)
      await store.setProgress(order.id, result.progress, result.error)
    }))
  }
  const failed = written.flatMap(done => { const error = progress.get(done.order.id)?.error; return error ? [{ name: done.order.name, error }] : [] })
  const outcome: PrintOutcome = {
    batchId, printed: printed.length, baseline, marks: countMarks(printed.filter(done => done.page.kind === 'slip').map(done => done.mark)),
    booked: ctx.out.booked, red: ctx.out.red, questions: ctx.out.questions, dropped: ctx.out.dropped, failed, left: unstarted.length, leftOut: selection.leftOut, printedAt,
    rows: printed.map(done => ({
      order_id: done.order.id, order_name: done.order.name, order_number: num(done.order.name), mark: done.mark, strip: ctx.strips.get(done.order.id) ?? done.strip,
      progress: progress.get(done.order.id)?.progress ?? ctx.rows.get(done.order.id)?.progress ?? 'not_needed',
      page: { kind: done.page.kind, detail: done.page.detail, firstPrinted: paperDate(ctx.rows.get(done.order.id)), number: done.booked },
    })),
    orders: printed.map(done => done.order),
  }
  // review-b round 4: only now is the batch whole; "not on paper" counts from here (or from 10 minutes, after a restart).
  if (batchId) await store.closeBatch(batchId)
  const couriers: Record<string, number> = {}
  for (const done of printed) { const key = done.strip.ridesOn ? 'rides' : done.strip.roll ? 'roll sticker' : done.strip.dTracking ? 'D tracking' : done.strip.carrier ?? 'no courier'; couriers[key] = (couriers[key] ?? 0) + 1 }
  await store.record(batchId, 'slips.printed', {
    printed: outcome.printed, baseline, marks: outcome.marks, couriers, booked: ctx.out.booked, red: ctx.out.red, questions: ctx.out.questions, dropped: ctx.out.dropped,
    failed: failed.map(item => item.name), marked: written.filter(done => progress.get(done.order.id)?.progress === 'marked').map(done => `${done.order.name} (${done.page.kind})`), left: unstarted.length, pages: ctx.out.pages, health: Object.fromEntries([...ctx.changed].map(id => [id, ctx.health.get(id)])), fromNumber, skippedAsTaken: wanted.length - inserted.size,
    ms: { read: read - started, book: booking - read, mark: Date.now() - booking },
  }, by)
  return outcome
}

/** One person's pages (point 7): taken under the person's claim, or left to a later request when another has it; their
 * rows read again under the claim (another request may have booked a moment ago), their waiting riders claimed too
 * (point 8), one first page per order (point 16), then each page in order number. */
async function person(ctx: Ctx, key: string, list: SlipPage[], ready: Ready[]): Promise<void> {
  const { store } = ctx.deps, anchor = ctx.open.get(list[0]!.order_id), lock = anchor ? personLock(anchor) : null
  if (lock && !(await store.lockPerson(lock, ctx.token))) {
    await store.unclaim(list.map(page => page.id), ctx.token)
    for (const page of list) ctx.printing.delete(page.order_id)
    ctx.out.pages.push({ left: 'another request is working on this person', orders: list.map(page => page.order_number) })
    return
  }
  try {
    const same = anchor ? [...ctx.open.values()].filter(o => personKey(o) === key).map(o => o.id) : []
    for (const row of await store.rows([...new Set([...same, ...list.map(page => page.order_id)])])) { ctx.rows.set(row.order_id, row); ctx.strips.set(row.order_id, row.strip) }
    // GAP3 (lead): an order the person's slips name that is cancelled is read too, as one that may not travel (`paper.ts`);
    // ASK 2: only the orders that can be a carrier (`carrierNumbers`); none, no read. H4c: a cancelled carrier's own cancelled
    // travellers too, level by level (`goneSlips`).
    await goneSlips(same.flatMap(id => ctx.rows.get(id) ?? []), new Set([...ctx.open.values()].map(o => num(o.name))), async named => {
      const closed = await store.rowsByNumbers(named), gone = closed.length ? await ctx.deps.readOrders(closed.map(row => row.order_id)) : []
      return gone.filter(cancelledUnsent).map(o => { const row = closed.find(r => r.order_id === o.id)!; ctx.gone.set(o.id, o); ctx.rows.set(o.id, row); ctx.strips.set(o.id, row.strip); return row })
    })
    if (same.length) for (const page of await store.claimWaiting(same, ctx.token)) if (!list.some(mine => mine.id === page.id)) { list.push(page); ctx.printing.add(page.order_id) }
    // The lead, 8 Dec (twin item 7): a courier change prints every slip of its parcel again. Each order riding on the changed
    // one gets a page that follows it, worked last: its own courier page when the owner asked on it too (R5.4: the change is
    // the parcel's), else one made and claimed now. Not one whose own first page prints here: that page places it.
    const leads = list.filter(page => page.kind === 'courier' && !page.detail.follows).map(page => page.order_number)
    for (const id of same) {
      const k = ctx.strips.get(id)?.ridesOn?.order, own = list.find(page => page.order_id === id && page.kind === 'courier')
      if (k === undefined || !leads.includes(k)) continue
      if (own) { own.detail = { ...own.detail, follows: k }; continue }
      if (list.some(page => page.order_id === id && FIRST.includes(page.kind)) || heldNow(ctx.open.get(id)!)) continue // a held one gets its paper at its release
      const follower = await store.followPage({ orderId: id, orderNumber: num(ctx.open.get(id)!.name), kind: 'courier', detail: { follows: k }, by: ctx.by }, ctx.token)
      if (follower) { list.push(follower); ctx.printing.add(id) }
    }
    list.sort((a, b) => a.order_number - b.order_number || FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind) || a.created_at.localeCompare(b.created_at))
    const followers = list.filter(page => page.kind === 'courier' && page.detail.follows)
    ctx.answers.set(key, Object.assign({}, ...list.map(page => page.detail.answers ?? {})))
    const kept = new Map<string, SlipPage>()
    for (const page of list) if (FIRST.includes(page.kind)) { const best = kept.get(page.order_id); if (!best || FIRST.indexOf(page.kind) < FIRST.indexOf(best.kind)) kept.set(page.order_id, page) }
    for (const id of kept.keys()) ctx.ahead.add(id) // S3b: an order whose first page is still to be worked decides its own place
    let booked = false
    for (const [at, page] of list.entries()) {
      // review-b round 2: the claim is renewed before each page, so a customer's pages worked past 5 minutes on a slow
      // courier day stay one unit; a claim lost meanwhile leaves the rest to the request that has it.
      if (at > 0 && lock && !(await store.lockPerson(lock, ctx.token))) {
        const rest = list.slice(at)
        await store.unclaim(rest.map(left => left.id), ctx.token)
        for (const left of rest) ctx.printing.delete(left.order_id)
        ctx.out.pages.push({ left: 'the claim on this person ran out', orders: rest.map(left => left.order_number) })
        break
      }
      if (followers.includes(page)) continue
      try {
        if (FIRST.includes(page.kind) && kept.get(page.order_id) !== page) { await drop(ctx, page, `another first page of Qimati${page.order_number} prints`); continue }
        if (kept.get(page.order_id) === page) ctx.ahead.delete(page.order_id)
        const done = await work(page, ctx)
        if (done) { ready.push(done); booked ||= !!done.booked || page.kind === 'courier' } // R1.11: a courier page also settles what waited for it
      } catch (cause) { await stopped(ctx, page, cause) } // a booking sent before the stop keeps its reference: recover() settles it
    }
    if (booked) await again(ctx, same, lock, ready)
    // A page that follows prints its order's slip as this request leaves it, when the change it follows printed now, or printed
    // before and left it settled (riding on a live number or on none). Else it drops: the change's next try makes it again.
    for (const page of followers) {
      const o = ctx.open.get(page.order_id), row = ctx.rows.get(page.order_id), strip = ctx.strips.get(page.order_id), k = page.detail.follows!
      const led = ready.some(d => d.page.kind === 'courier' && !d.page.detail.follows && d.page.order_number === k)
      // review-core: never on a cancelled number (a rider the new booking did not take, S7) nor beside its own first page; the mark read now
      const on = strip?.ridesOn, live = !on || [...ctx.strips.values()].some(s => s.tracking?.number === on.number), settled = !list.some(other => other.order_number === k && other !== page && other.kind === 'courier')
      if (o && row && strip && !heldNow(o) && paid(o) && live && !kept.has(o.id) && (led || settled)) ready.push({ page, order: o, mark: ctx.planned.get(o.id)?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark), strip, booked: null })
      else await drop(ctx, page, o && heldNow(o) ? `held: ${holdReason(o)}` : o && kept.has(o.id) ? 'its own first page places it' : on && !live ? `it rides on ${on.number}, cancelled: its carrier's slip says where it goes` : `Qimati${k}'s courier change did not print`)
    }
    // H3 (review-c): a first page numbered by hand words its parcel by F's rule once every page of the person is worked;
    // NA (lead): then a page that decides nothing names its order's parcel as this request leaves it (by hand too, H3).
    const decides = (d: Ready) => DECIDES.has(d.page.kind) && !d.page.detail.follows, mine = ready.filter(d => personKey(d.order) === key)
    // HM: once a page states an order's parcel, that statement is read again (the order no longer counts as deciding)
    const write = async (patches: ReturnType<typeof restate>) => { for (const [o, fields] of patches) { if ('takenOut' in fields) await taken(ctx, o, fields.takenOut); await patch(ctx, o, fields); if ('parcelOf' in fields) ctx.deciding.delete(o.id) } }
    // HM (lead): an order whose page that decides its parcel prints now is read without its old statement: that page decides
    for (const done of mine) if (decides(done)) ctx.deciding.add(done.order.id)
    // The lead, 8 Dec: a courier change that ends numbered by hand keeps S3's words while F's rule agrees that it carries; where F
    // names another carrier (an older order's own page prints here too), F words it: every page of one request names one carrier
    const carries = (d: Ready) => { const strip = ctx.strips.get(d.order.id); return !strip || !!d.booked || !!strip.ridesOn || !!strip.tracking?.number || unbookedPaper(ctx, d.order, d.mark, strip).of === num(d.order.name) }
    for (const done of mine.filter(d => decides(d) && !(d.page.kind === 'courier' && carries(d)))) await write(handPaper(ctx, done))
    for (const done of mine.filter(d => !decides(d) && !mine.some(e => e.order.id === d.order.id && decides(e)))) await write(restate(ctx, done.order))
    // The lead: the parcels these pages changed (where an order is now, and where it was) keep their other slips' stored words
    // true for a reprint, written the same way but not printed, so they take nobody out (B3 marks only printed paper). Item D:
    // stored words never take out an order no printed paper marked; such a slip keeps its last words, and the scan shows that
    // order red while it may not travel until a printed page of the parcel names and marks it.
    const parcels = (o: SlipOrder) => [ctx.strips.get(o.id)?.ridesOn?.order ?? num(o.name), boxWas(ctx, o)], touched = new Set(mine.flatMap(d => parcels(d.order)))
    for (const o of [...ctx.open.values()].filter(o => personKey(o) === key && !heldNow(o) && !mine.some(d => d.order.id === o.id) && parcels(o).some(n => n && touched.has(n)))) {
      const patches = restate(ctx, o)
      if (patches.some(([q, fields]) => 'takenOut' in fields && !ctx.strips.get(q.id)?.takenOut)) continue
      for (const [p, fields] of patches) if (!('takenOut' in fields)) await patch(ctx, p, fields)
    }
  } finally { if (lock) await store.unlockPerson(lock, ctx.token).catch(cause => console.error('person claim not released', why(cause))) }
}

/** S6 (review-c, lead; design 2.4 point 8, "in the same request if possible"): a page that went red waiting on an order of
 * the person that booked later in this request is decided once more, so it rides on that number, prints in this batch and
 * is marked In progress with it. One more pass per person per request, never a loop; a pass that fails leaves the pages red
 * as they were, to be tried again in 5 minutes. */
async function again(ctx: Ctx, same: readonly string[], lock: string | null, ready: Ready[]): Promise<void> {
  const { store } = ctx.deps
  if (!same.length || (lock && !(await store.lockPerson(lock, ctx.token)))) return
  let pages: SlipPage[]
  try { pages = await store.claimWaiting(same, ctx.token) } catch (cause) { console.error('waiting pages not decided again', why(cause)); return }
  for (const page of pages.sort((a, b) => a.order_number - b.order_number)) {
    ctx.printing.add(page.order_id)
    try { const done = await work(page, ctx); if (done) ready.push(done) }
    catch (cause) { await stopped(ctx, page, cause) }
  }
}

/** The pages whose print marks the order In progress: a first slip, a release that goes now (R4.5), an edit's added part (point 39). */
const MARKING = new Set(['slip', 'released', 'added'])
/** The pages that decide where their order goes: a first page (R4.5, R5.1, R3.12) and the owner's courier change. */
const DECIDES: ReadonlySet<string> = new Set([...FIRST, 'courier'])
/** The lead, after the twin's restart proof: the office PC's print of a batch that was never on paper (the recovery print)
 * also marks In progress the orders its first print did not get to, by the first print's rules, since a slip on paper
 * whose order is not In progress is refused at the scan. Never a held or unpaid order (read now); a fulfilment order In
 * progress already is left as it is; a failed mark is stored for the batch's Retry, as at the first print. */
/** `every` (D212, a confirmation on paper, lead's ruling 4): a page of any other kind marks its order too, but only an order
 * not In progress at all yet (its first slip's mark never happened), so an edit's added part stays OPEN until its own page. */
export async function markRecovered(rows: readonly Pick<SlipDocumentRow, 'order_id' | 'order_name' | 'mark' | 'page'>[], orders: readonly SlipOrder[], by: string,
  deps: { reportProgress: PrintDeps['reportProgress']; setProgress: PrintStore['setProgress'] }, every = false): Promise<{ marked: string[]; failed: { name: string; error: string }[] }> {
  const byId = new Map(orders.map(order => [order.id, order])), note = `Packing slip printed from Loupe by ${by}`
  const marked: string[] = [], failed: { name: string; error: string }[] = []
  const unmarked = (id: string) => !byId.get(id)?.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')
  const todo = rows.filter(row => (MARKING.has(row.page?.kind ?? '') || (every && unmarked(row.order_id))) && row.mark !== 'BASELINE' && byId.has(row.order_id) && !heldNow(byId.get(row.order_id)!))
  for (let start = 0; start < todo.length; start += MARK_AT_ONCE) {
    await Promise.all(todo.slice(start, start + MARK_AT_ONCE).map(async row => {
      const result = await markInProgress(byId.get(row.order_id)!, row.mark, note, deps.reportProgress)
      if (result.progress === 'not_needed') return
      await deps.setProgress(row.order_id, result.progress, result.error)
      if (result.error) failed.push({ name: row.order_name, error: result.error }); else if (result.progress === 'marked') marked.push(row.order_name)
    }))
  }
  return { marked, failed }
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

/** Design 2.4 point 37: why a stored slip must not be printed again, or null when it may. A reprint never books, so an
 * order with a new slip waiting (`waiting`, see `waitingOrders`) prints with that slip, and a slip whose number is gone
 * (cancelled since, or its answer lost) is not reprinted without one. A slip printed before the print queue, with no
 * tracking or a failed D184 booking, reprints as it did (the roll-sticker note). `booking(courier)`: whether that
 * courier books in this server now. */
export function notReprinted(row: Pick<SlipDocumentRow, 'order_id' | 'mark' | 'strip'>, waiting: ReadonlySet<string>, booking: (courier: CourierId) => boolean): string | null {
  if (waiting.has(row.order_id)) return 'a new slip of it is waiting and prints instead'
  const strip = row.strip, tracking = strip.tracking
  if (row.mark === 'BASELINE' || isHeld(row.mark) || strip.roll || strip.ridesOn || strip.dTracking || !tracking || tracking.error) return null
  const courier = strip.carrier === 'DTDC' || strip.carrier === 'Delhivery' ? strip.carrier : null
  return courier && booking(courier) && !tracking.number ? 'it has no live tracking number now' : null
}

export { NoSuchSlip, NewPageQueued, reprintOne, type ReprintDeps } from './reprint'
