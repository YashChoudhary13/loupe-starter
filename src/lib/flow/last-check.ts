import type { CourierId } from '@/lib/couriers/types'
import { dryScan, parcelsOf, type AutoParcel, type DryAnswer } from '@/lib/dispatch/auto'
import type { ScanDeps } from '@/lib/dispatch/scan'
import { OrderUnavailableError, type DispatchOrderDetail } from '@/lib/dispatch/types'
import { addressKey } from '@/lib/slips/dtdc'
import { istMinutes } from '@/lib/slips/auto'
import { holdReason, num, PAID } from '@/lib/slips/plan'
import { istDay } from './day'
import { HoldListRefused, listDue, type CheckGap, type CheckSection, type HoldList, type HoldRow } from './hold-list'
import { pickupDay } from './react'
import type { MorningSlip } from './morning'
import { cancelledOrRefunded, numberCancelled, openOrder } from './summary'
import { TOP_LINE, type AlertInput, type PageKind } from './types'

/**
 * D215, the last check on paper (lead's rulings, 16 Dec; the owner's answers of 16 Dec, 22:10). Every packed parcel sits in
 * one stack and held parcels are kept apart, so the paper carries only the parcels a person must pull out of the stack, each
 * by its order number and the tracking number on its label, the reason in fixed words (no name, no address) and one action,
 * "Take it out of the packed stack. Put it with the hold parcels." Two sections, sorted by courier, then order number: Keep
 * back (the scan at the table would stop it: P3's `dryScan`, the scan engine on reads only; an order of it that may not
 * travel; or an order In progress whose only numbers are cancelled) and Pages not printed yet. A parcel that may go is never
 * on it. Nothing is written but one alert when the check could not be completed. AUTO_FULFIL on only: the callers decide.
 */
export type CheckScope = CourierId | 'all'
/** A slip row not settled, as the morning check reads it, with its hold mark (`held_at`). */
export interface CheckSlip extends MorningSlip { held_at: string | null }
/** `unchecked`: parcels the check did not reach in its time, or whose reads failed; `unread`: the slip rows or pages could not
 * be read at all. Either way the paper says so and one alert goes to the owner and the team: never a silent short list. */
export interface LastCheck { at: string; scope: CheckScope; rows: HoldRow[]; parcels: number; unchecked: number; unread?: true }
export interface CheckDeps {
  /** Every slip row not settled, BASELINE left out, with `held_at` (the watcher's own read: a parcel stays on the paper
   * until it is resolved, however old). */
  slips(): Promise<CheckSlip[]>
  /** The pages of these orders still to print (`WAITING_STATES`). */
  waiting(orderIds: readonly string[]): Promise<{ order_id: string; kind: PageKind; state: string }[]>
  /** Reads these orders ahead, 25 a call; the scan's `readOrder` then answers from what was read. Never throws. */
  prefetch(orderIds: readonly string[]): Promise<void>
  scan: ScanDeps
  alert(input: AlertInput): Promise<unknown>
  clock?(): number
  /** Parcels checked side by side (default 4). */
  scanAtOnce?: number
}

const WORD: Readonly<Record<CourierId, string>> = { DTDC: 'DTDC', Delhivery: 'DELHIVERY' }
/** The paper's words (lead, ruling 1). */
export const WHY = { cancelled: 'cancelled', hold: 'on hold', unpaid: 'unpaid', address: 'address changed', edited: 'edited', number: 'cancelled number',
  owner: 'ask the owner', out: 'does not go' } as const
const pageWord = (kind: PageKind) => (kind === 'slip' ? 'Packing slip' : TOP_LINE[kind])
/** The pages whose parcel waits in the packed stack. A released order's parcel is with the hold parcels until its page prints;
 * a re-send is a parcel that came back. Neither is in the stack. */
const IN_STACK: ReadonlySet<PageKind> = new Set(['slip', 'address', 'added', 'courier', 'box', 'club'])
const PRIORITY: readonly CheckSection[] = ['keep', 'pages']
const RANK = ['DTDC', 'DELHIVERY']
const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
/** A read that does not answer before the check's time is up (`ms` left, taken before the read starts) is a read that
 * failed: the check never outlives its route. */
function within<T>(ms: number, start: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The check ran out of time.')), Math.max(0, ms))
    start().then(value => { clearTimeout(timer); resolve(value) }, cause => { clearTimeout(timer); reject(cause) })
  })
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
export const scopeWords = (scope: CheckScope) => (scope === 'all' ? 'on today\'s hold list' : `before the ${scope} pickup`)
export const UNREAD = 'Loupe could not read the parcels.'
/** The one alert of a check that could not be completed: to the owner, and to the team (`team`, AUTO_FULFIL on). */
export const gapAlert = (scope: CheckScope, day: string, what: string, orders: readonly number[]): AlertInput => ({ kind: 'hold_list_unchecked', key: `hold_list_unchecked:check:${scope}:${day}`,
  team: true, orders, headline: `The check ${scopeWords(scope)} could not be completed: ${what}`, lines: ['Its paper lists what was checked. Check the other parcels at the table before they go.'] })

/** Why an order stops its parcel, by the scan's own rules and in their order: cancelled (a refund too, R5.2), on hold, not
 * fully paid, the carrying order's address changed since its number was booked, edited after its slip printed. */
function stopsIt(order: DispatchOrderDetail | undefined, slip: CheckSlip | undefined, carrying: boolean): string | null {
  if (order && cancelledOrRefunded(order)) return WHY.cancelled
  if (order && holdReason(order)) return WHY.hold
  if (order && !PAID.has(order.financialStatus)) return WHY.unpaid
  const t = slip?.strip.tracking
  if (carrying && t && (t.error || (order && t.addressKey && addressKey(order) !== t.addressKey))) return WHY.address
  return slip?.strip.edited === true ? WHY.edited : null
}

interface Facts { slipOf: ReadonlyMap<string, CheckSlip>; waiting: ReadonlyMap<string, PageKind[]> }
/** One parcel's line, from the engine's answer on reads only, or none: the parcel by its carrying order and its number, every
 * reason in it ("<order> <reason>" for another order of the parcel). Keep back: the scan stops it, or an order of it may not
 * travel (cancelled, on hold or no longer paid since the slip printed: the scan's take-out line; the owner, 16 Dec: no piece is
 * taken out at the stack, the parcel comes out whole). Else Pages not printed yet: a page of an order of it still to print. An
 * R7.8 partner, a partner the scan leaves out, or one sent already: the parcel may go, so it is not on the paper. */
export function parcelLine(p: AutoParcel, dry: DryAnswer, facts: Facts): HoldRow | null {
  const o = dry.outcome
  if (o.title === 'Already fulfilled' || o.title === 'Fulfilled') return null
  const order = (id: string) => dry.orders?.get(id), slip = (id: string) => facts.slipOf.get(id)
  const named = (id: string, reason: string) => (id === p.orderId ? reason : `${num(order(id)?.name ?? `${slip(id)?.order_number ?? ''}`)} ${reason}`.trim())
  const line = (section: CheckSection, reasons: readonly string[]): HoldRow => ({ orderName: order(p.orderId)?.name ?? `Qimati${p.order}`, courier: WORD[p.read], reason: reasons.join(', '), section, number: p.number })
  const members = [p.orderId, ...(dry.members ?? []).filter(id => id !== p.orderId)]
  // Ruling 5 (owner, 16 Dec 22:30): the newest order of the parcel (its carrier and riders) decides for it all; an older one held
  // while the newest goes leaves with it, complete: no reason to pull the parcel out. Holds only (lead): one not fully paid does
  // not ship (R1.3) and still puts the parcel on the paper.
  const numberOf = (id: string) => slip(id)?.order_number ?? num(order(id)?.name ?? '')
  const newest = [p.orderId, ...members.filter(id => slip(id)?.strip.ridesOn?.order === p.order)].reduce((a, b) => (numberOf(b) > numberOf(a) ? b : a))
  const top = order(newest), leaves = !!top && !cancelledOrRefunded(top) && !holdReason(top) && PAID.has(top.financialStatus) && top.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')
  const goesAlong = (id: string) => { const o = order(id); return leaves && id !== newest && !!o && !!holdReason(o) && PAID.has(o.financialStatus) && !cancelledOrRefunded(o) }
  const reason = (id: string) => { const why = stopsIt(order(id), slip(id), id === p.orderId); return why && !(why === WHY.hold && goesAlong(id)) ? why : null }
  if (!dry.wrote && o.title === 'Stop') {
    const id = members.find(m => reason(m))
    if (id) return line('keep', [named(id, reason(id)!)])
    if (!members.some(m => stopsIt(order(m), slip(m), m === p.orderId))) return line('keep', [WHY.owner])
  }
  const out = !dry.wrote && o.confirm ? o.confirm.lines.filter(item => item.kind === 'out' && (reason(item.orderId) || !stopsIt(order(item.orderId), slip(item.orderId), false))).map(item => named(item.orderId, reason(item.orderId) ?? WHY.out)) : []
  if (out.length) return line('keep', out)
  const pages = members.flatMap(id => (facts.waiting.get(id) ?? []).filter(kind => IN_STACK.has(kind)).slice(0, 1).map(kind => named(id, pageWord(kind))))
  return pages.length ? line('pages', pages) : null
}

/** An order In progress whose only numbers are cancelled (`numberCancelled`: the scan stops its label, "This number was
 * cancelled"), with no new slip yet: Keep back every day until it is fulfilled, cancelled or has a live number again (lead,
 * item 4: Qimati10200), by the cancelled number on its label. Its new page still to print: Pages not printed yet. null: it
 * cannot still be in the office, it is not In progress (a held order is today's hold list's), or its parcel is not in the
 * stack (a release or a re-send page waits). */
async function goneLine(row: CheckSlip, scan: ScanDeps, facts: Facts): Promise<HoldRow | null> {
  let order: DispatchOrderDetail
  try { order = await scan.readOrder(row.order_id) } catch (cause) { if (cause instanceof OrderUnavailableError) return null; throw cause }
  if (!openOrder(order) || !order.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')) return null
  const kinds = facts.waiting.get(row.order_id) ?? [], t = row.strip.tracking
  if (kinds.some(kind => !IN_STACK.has(kind))) return null
  const base = { orderName: order.name, courier: WORD[t?.courier ?? 'DTDC'], number: t?.cancelled?.at(-1) ?? '' }
  if (kinds.length) return { ...base, reason: pageWord(kinds[0]), section: 'pages' }
  const reason = cancelledOrRefunded(order) ? WHY.cancelled : holdReason(order) ? WHY.hold : !PAID.has(order.financialStatus) ? WHY.unpaid : WHY.number
  return { ...base, reason, section: 'keep' }
}

/** One line per parcel, the first section that holds it (Keep back first), sorted by section, courier, order number. */
export function tidy(rows: readonly HoldRow[]): HoldRow[] {
  const at = (row: HoldRow) => PRIORITY.indexOf(row.section as CheckSection), best = new Map<string, HoldRow>()
  for (const row of rows) { const was = best.get(row.orderName); if (!was || at(row) < at(was)) best.set(row.orderName, row) }
  const rank = (row: HoldRow) => { const known = RANK.indexOf(row.courier); return known < 0 ? RANK.length : known }
  return [...best.values()].sort((a, b) => at(a) - at(b) || rank(a) - rank(b) || num(a.orderName) - num(b.orderName))
}

/** The check, read only, inside `budget` ms from its start: the parcels not reached in time, and those whose reads failed,
 * are counted. One alert (owner and team) when anything was not checked. */
export async function lastCheck(now: Date, scope: CheckScope, deps: CheckDeps, budget: number): Promise<LastCheck> {
  const clock = deps.clock ?? Date.now, end = clock() + budget, day = istDay(now), at = now.toISOString()
  const mine = (courier: CourierId) => scope === 'all' || courier === scope
  const told = (what: string, orders: number[]) => deps.alert(gapAlert(scope, day, what, orders))
  let facts: Facts
  const parcels: AutoParcel[] = [], gone: CheckSlip[] = []
  try {
    const rows = await within(end - clock(), () => deps.slips())
    parcels.push(...parcelsOf(rows).filter(p => mine(p.read)).sort((a, b) => a.order - b.order))
    gone.push(...rows.filter(row => numberCancelled(row.strip) && mine(row.strip.tracking?.courier ?? 'DTDC')))
    const idOf = new Map(rows.map(row => [row.order_number, row.order_id]))
    const ids = [...new Set([...parcels.flatMap(p => p.orders.flatMap(n => idOf.get(n) ?? [])), ...gone.map(row => row.order_id)])]
    const waiting = new Map<string, PageKind[]>()
    for (const page of ids.length ? await within(end - clock(), () => deps.waiting(ids)) : []) waiting.set(page.order_id, [...(waiting.get(page.order_id) ?? []), page.kind])
    facts = { slipOf: new Map(rows.map(row => [row.order_id, row])), waiting }
    // Read ahead while time allows; what it did not read is read one by one below, inside the same time.
    await within(end - clock(), () => deps.prefetch(ids)).catch(cause => console.error('last check: orders not read ahead', text(cause)))
  } catch (cause) {
    console.error('last check: not read', text(cause))
    await told(UNREAD, [])
    return { at, scope, rows: [], parcels: 0, unchecked: 0, unread: true }
  }
  const lines: HoldRow[] = [], missed: number[] = []
  for (const row of gone) {
    if (clock() >= end) { missed.push(row.order_number); continue }
    try { const got = await within(end - clock(), () => goneLine(row, deps.scan, facts)); if (got) lines.push(got) } catch (cause) { console.error('last check: order not read', row.order_number, text(cause)); missed.push(row.order_number) }
  }
  let next = 0
  const work = async () => {
    while (next < parcels.length) {
      const p = parcels[next++]
      if (clock() >= end) { missed.push(p.order); continue }
      try { const line = parcelLine(p, await within(end - clock(), () => dryScan(p.number, deps.scan)), facts); if (line) lines.push(line) } catch (cause) {
        // The scan stops on it too (an order of the parcel Shopify does not return): the parcel comes out for the owner.
        if (cause instanceof OrderUnavailableError) { lines.push({ orderName: `Qimati${p.order}`, courier: WORD[p.read], reason: WHY.owner, section: 'keep', number: p.number }); continue }
        console.error('last check: parcel not checked', p.number, text(cause)); missed.push(p.order)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, deps.scanAtOnce ?? 4) }, work))
  if (missed.length) await told(`${plural(missed.length, 'parcel')} not checked.`, [...new Set(missed)].sort((a, b) => a - b))
  return { at, scope, rows: tidy(lines), parcels: parcels.length + gone.length, unchecked: missed.length }
}

// --- each courier's check before its pickup (lead, ruling 2) ----------------------------------------------------------

/** When each courier's check runs, IST minutes: a named constant each, to move with the courier's van (the owner, 16 Dec:
 * Delhivery comes 11:00 to 14:00, the DTDC partner once at 15:30). The owner's timed jobs call the route at these minutes. */
export const DTDC_CHECK_AT = 15 * 60 + 15
export const DELHIVERY_CHECK_AT = 10 * 60 + 30
export const CHECK_AT: Readonly<Record<CourierId, number>> = { DTDC: DTDC_CHECK_AT, Delhivery: DELHIVERY_CHECK_AT }
/** A check missed at its minute (the server down) still runs within the hour; after that its van has come. */
const RUNS_FOR = 60
/** Its time inside the route's 300 s (its timed job waits 295 s). */
export const COURIER_CHECK_MS = 240_000
const COURIERS: readonly CourierId[] = ['Delhivery', 'DTDC']
/** None on a Sunday: no courier comes (`pickupDay`). */
export const courierChecksDue = (now: Date): CourierId[] => (pickupDay(istDay(now)) ? COURIERS.filter(courier => istMinutes(now) >= CHECK_AT[courier] && istMinutes(now) < CHECK_AT[courier] + RUNS_FOR) : [])
export interface CourierCheckDeps {
  /** A check of this courier was made this IST day (its facts are kept). */
  ran(courier: CourierId, day: string): Promise<boolean>
  /** The check, run and kept (`runCheck`). */
  run(courier: CourierId, day: string): Promise<LastCheck>
}
/** The timed job: each courier whose check is due and not made today, checked once. An empty check is kept and prints
 * nothing; one that could not be completed has told the owner and the team. */
export async function runCourierChecks(now: Date, deps: CourierCheckDeps): Promise<Record<string, unknown>> {
  const day = istDay(now), due = courierChecksDue(now), out: Record<string, unknown> = { day }
  if (!due.length) return { ...out, skipped: 'no courier\'s check is due now' }
  for (const courier of due) {
    if (await deps.ran(courier, day)) { out[courier] = 'already made today'; continue }
    const check = await deps.run(courier, day)
    out[courier] = { parcels: check.parcels, lines: check.rows.length, unchecked: check.unchecked, ...(check.unread ? { unread: true } : {}) }
  }
  return out
}

/** What the office PC needs to know of today's checks. */
export interface CourierPaper { courier: CourierId; check: LastCheck | null; printed: boolean }
/** Between the first check's minute and the 4:30 pm list (which carries every courier's lines from then on). */
export const checksPrintable = (now: Date): boolean => istMinutes(now) >= Math.min(...Object.values(CHECK_AT)) && !listDue(now)
const hasPaper = (check: LastCheck | null): check is LastCheck => !!check && (check.rows.length > 0 || check.unchecked > 0 || !!check.unread)
/** What a check could not do, for its paper's one line; null when it was completed. */
export const gapOf = (check: Pick<LastCheck, 'unchecked' | 'unread'> | null): CheckGap | null => (check && (check.unchecked > 0 || check.unread) ? { unchecked: check.unchecked, ...(check.unread ? { unread: true as const } : {}) } : null)
/** The courier whose check the office PC prints now: made today, with a line or a gap (an empty check prints nothing,
 * lead), its one copy not out yet. */
export const courierCheckToPrint = (now: Date, papers: readonly CourierPaper[]): CourierId | null =>
  (checksPrintable(now) ? papers.find(paper => !paper.printed && hasPaper(paper.check))?.courier ?? null : null)
export interface PrintCheckDeps {
  papers(day: string): Promise<CourierPaper[]>
  /** The office PC's one copy of that courier's check today: true for the request that claims it. */
  claim(courier: CourierId, day: string, by: string): Promise<boolean>
  record(event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
/** A courier's check as a paper: `auto` (the office PC) the one due now, claimed once; else `courier`'s check of today, again. */
export async function printCourierCheck(now: Date, by: string, deps: PrintCheckDeps, { auto = false, courier }: { auto?: boolean; courier?: CourierId } = {}): Promise<{ courier: CourierId; list: HoldList }> {
  const day = istDay(now), papers = await deps.papers(day)
  const which = auto ? courierCheckToPrint(now, papers) : courier
  const check = papers.find(paper => paper.courier === which)?.check ?? null
  if (!which || !hasPaper(check)) throw new HoldListRefused('No check before the pickup to print now.')
  if (auto && !(await deps.claim(which, day, by))) throw new HoldListRefused('The office PC already printed this check.')
  await deps.record(auto ? 'last_check.printed' : 'last_check.reprinted', { courier: which, day, lines: check.rows.length, unchecked: check.unchecked }, by)
  const gap = gapOf(check)
  return { courier: which, list: { id: `last_check:${which}:${day}`, day, rows: check.rows, printedAt: now.toISOString(), printedBy: by, autoPrintedAt: null, checkedAt: null, checkedBy: null, ...(gap ? { check: gap } : {}) } }
}
