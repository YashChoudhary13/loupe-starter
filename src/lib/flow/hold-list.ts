import { CUTOFF_IST, istClock, istMinutes } from '@/lib/slips/auto'
import { personKey } from '@/lib/slips/club'
import { BRINGS_HELD, holdReason, num, paid } from '@/lib/slips/plan'
import { NEED_ADDRESS, type Mark, type SlipOrder, type SlipStrip } from '@/lib/slips/types'
import { istDay, windowDay } from './day'
import type { OwnerCancel } from './owner-cancel'
import { guardStops, unitName } from './owner-stop'
import { handCourier } from './summary'
import type { AlertInput } from './types'

/** The 4:30 pm hold list (D197; R4.6 to R4.8). Every day after the dispatch cutoff Loupe makes one list of the held orders
 * of the day's window, stores it, and the office PC prints it once; staff tick each order on the paper, set its parcel
 * aside and press "Hold list checked" in Dispatch. It exists because D-series DTDC, Tirupati and India Post parcels have
 * no number Loupe could cancel. The list is pure; the flow functions below take every read and write as `deps`. */

/** D215, the last check on paper (AUTO_FULFIL on only, `last-check.ts`): its sections go on top of the list. */
export type CheckSection = 'keep' | 'pages'
export type HoldSection = CheckSection | 'owner' | 'brought' | 'window' | 'older' | 'unpaid'
/** No customer details. Only an owner cancellation carries the owner's reason in place of fixed words. `parcel`: the order
 * whose parcel holds this order's items (R7.9), so staff know which parcel to open. `number` (D215, the last check): the
 * tracking number on the parcel's label, to find it in the packed stack. */
export interface HoldRow { orderName: string; courier: string; reason: string; section: HoldSection; parcel?: number; number?: string; members?: number[]; held?: HoldRow; otherHolds?: HoldRow[]; replacement?: string | null }
/** `printedAt/By`: first sent to a printer anywhere. `autoPrintedAt`: the office PC's own copy, at most one a day. `check`
 * (D215, AUTO_FULFIL on): the last check made with the list could not be completed: `unchecked` parcels were not checked, or
 * (`unread`) none could be read. Not a column: the store reads it from `order_flow_state` with the list. */
export interface HoldList { id: string; day: string; rows: HoldRow[]; printedAt: string | null; printedBy: string | null; autoPrintedAt: string | null; checkedAt: string | null; checkedBy: string | null; check?: CheckGap; ownerUnread?: true; warningPrinted?: true }
export const OWNER_UNREAD = 'Cancelled DTDC bookings could not be read. Ask the owner before giving any parcel to DTDC.'
export interface CheckGap { unchecked: number; unread?: true }
/** Something to put on paper: a line, or the line saying the last check could not be completed (never a silent short list). */
export const printable = (list: Pick<HoldList, 'rows' | 'check' | 'ownerUnread'>): boolean => list.rows.length > 0 || !!list.check || !!list.ownerUnread
/** `dTracking` (D186), `ridesOn`, `roll` and the International carrier arrive on the strip with package B. */
type FlowStrip = SlipStrip & { dTracking?: boolean; ridesOn?: { order: number; number: string; courier: string }; roll?: true }
/** What the list reads from an order's stored slip row. `heldAt`: when Loupe saw the current hold (B at print, E after). */
export interface HoldSlip { orderId: string; orderNumber: number; mark: Mark | 'BASELINE'; strip: FlowStrip; heldAt: string | null }

const CARRIER_WORD: Readonly<Record<string, string>> = { DTDC: 'DTDC', Delhivery: 'DELHIVERY', 'Speed Post': 'INDIA POST', Tirupati: 'TIRUPATI', International: 'INTERNATIONAL' }
/** R4.7: parcels with no number Loupe could cancel come first. A roll-sticker slip (R2.4) has none either. */
const COURIER_ORDER = ['D tracking - DTDC', 'TIRUPATI', 'INDIA POST', 'INTERNATIONAL', 'Roll sticker', 'DTDC', 'DELHIVERY']
const NO_NUMBER = new Set(COURIER_ORDER.slice(0, 5))
export const CHECK_SECTIONS: readonly CheckSection[] = ['keep', 'pages']
/** The last check's sections on top (D215), then the held orders packed into a parcel no scan stops: the sheet is their only check. */
export const SECTION_ORDER: readonly HoldSection[] = [...CHECK_SECTIONS, 'owner', 'brought', 'window', 'older', 'unpaid']
export const isCheck = (section: HoldSection): section is CheckSection => (CHECK_SECTIONS as readonly HoldSection[]).includes(section)
/** D215: the last check's section titles, on paper and on the screen alike. */
export const CHECK_TITLES: Readonly<Record<CheckSection, string>> = { keep: 'Keep back', pages: 'Pages not printed yet' }
export const SECTION: Readonly<Record<HoldSection, string>> = { ...CHECK_TITLES, owner: 'DTDC booking cancelled: do not give to DTDC', brought: 'Held orders packed in a parcel with no number', window: 'Today\'s orders on hold', older: 'Older orders put on hold today', unpaid: 'Not fully paid' }
/** The one thing a person does with every parcel on the last check (the owner, 16 Dec). */
export const PULL = 'Take it out of the packed stack. Put it with the hold parcels.'
/** A check line's small words: the tracking number on its label, then its reason in fixed words. */
export function checkNote(row: HoldRow): string {
  const note = row.number ? `${row.number} · ${row.reason}` : row.reason
  if (row.replacement === undefined) return note
  return note + (row.replacement ? ` · Booked again as ${row.replacement}: take off the old label only.` : ' · Courier changed: take off the old label.')
}

export const holdName = (row: HoldRow) => row.members?.length ? unitName(num(row.orderName), row.members) : row.orderName
function rememberHold(owner: HoldRow, row: HoldRow) {
  if (!owner.held) owner.held = row
  else (owner.otherHolds ??= []).push(row)
}
export const underlying = (row: HoldRow) => row.held ? [row.held, ...(row.otherHolds ?? [])] : []

/** A label check stays on the snapshot. Only the live stop holds the parcel. */
export function ownerLine(row: HoldRow, strip: SlipStrip): HoldRow {
  const current = { ...row }
  if (strip.ownerCancel?.number === row.number) delete current.replacement
  else current.replacement = strip.tracking?.number || strip.ownerCancel?.number || null
  return current
}
// Object keys distinguish an active stop (replacement absent) from a courier change (null).
export function holdFingerprint(rows: readonly HoldRow[]): string {
  return JSON.stringify(rows.map(({ orderName, section, number, parcel, members, courier, reason, replacement }) =>
    ({ orderName, section, number, parcel, members, courier, reason, replacement })))
}
export function holdTotals(rows: readonly HoldRow[], guarded = guardStops()) {
  const labels = rows.filter(row => row.replacement !== undefined).length
  const held = guarded
    ? new Set(rows.filter(row => row.replacement === undefined).map(row => row.parcel ?? num(row.orderName))).size : rows.length
  return { held, ...(labels ? { labels } : {}) }
}
export function holdSections(rows: readonly HoldRow[]) {
  // Retain the last check in the snapshot, but don't print a second instruction for the same stopped X.
  const stopped = new Set(rows.filter(row => row.section === 'owner' && row.replacement === undefined).map(row => row.number))
  return SECTION_ORDER.flatMap(section => {
    const group = rows.filter(row => row.section === section && !(isCheck(section) && row.number && stopped.has(row.number)))
    const sections = [{ title: SECTION[section], rows: group.filter(row => row.replacement === undefined) }]
    if (section === 'owner') sections.push({ title: 'Old labels to remove', rows: group.filter(row => row.replacement !== undefined) })
    return sections.filter(part => part.rows.length)
  })
}

/** The courier as the slip names it. Never "CHECK COURIER" on paper (R1.9). */
export function courierWord(slip: HoldSlip | undefined): string {
  if (!slip) return 'No slip'
  const strip = slip.strip
  if (strip.ridesOn) return CARRIER_WORD[strip.ridesOn.courier] ?? strip.ridesOn.courier
  if (strip.roll) return 'Roll sticker'
  if (strip.flags?.includes(NEED_ADDRESS)) return NEED_ADDRESS
  if (strip.dTracking) return 'D tracking - DTDC'
  return (strip.carrier && CARRIER_WORD[strip.carrier]) || 'Courier not set'
}

const WHY: readonly [RegExp, string][] = [[/(^|; )on hold in Shopify/, 'on hold in Shopify'], [/(^|; )scheduled in Shopify/, 'scheduled in Shopify'], [/(^|; )note says/, 'hold word in note'], [/(^|; )tag /, 'hold tag']]
/** Why the order is on the list, in fixed words: the hold rule's own text quotes the note, which can carry a phone number. */
export function reasonWord(o: SlipOrder): string {
  if (!paid(o)) return o.financialStatus.replace(/_/g, ' ').toLowerCase()
  const why = holdReason(o)
  return WHY.filter(([pattern]) => pattern.test(why)).map(([, word]) => word).join(', ') || 'held'
}

/** When the day's window opened: 16:31 IST the day before (R0). IST has no summer time. */
export const windowOpens = (day: string): number => Date.parse(`${day}T16:31:00+05:30`) - 86_400_000
/** E stamps `held_at` with its tick's start and writes it after the tick's reads, so a hold seen by a tick that began
 * just before 16:31 can land after that day's list read the rows. 15 minutes covers a slow tick; a hold inside the
 * margin is on both days' lists, which is harmless. */
const HELD_AT_MARGIN = 15 * 60_000

/** R4.7. `orders` is a fresh read of every open order, `slips` the stored slip rows of those orders.
 * - brought (design 2.4 point 24): a held order, of any day, that the CLUB slip of a newer order placed in today's
 *   window, open and not held, tells the desk to bring along (its `heldWith`; the paper shows "→ 100 HOLD" for the
 *   packing-list group whatever the address, so the person is not checked here), where that parcel goes
 *   by D-series, Tirupati, India Post, International or a roll sticker. No scan stops a parcel without a number, so
 *   this row is the only check; for DTDC X and Delhivery the scan stops it (R3.4, R7.8) and R4.7's exception stands;
 * - window: every order of the day's window held now (the one hold rule, `holdReason`);
 * - older: an order placed before the window, held now or not fully paid (R0), whose slip row saw the hold since the
 *   window opened, so its parcel was printed and is still in the office (open = not fulfilled);
 * - unpaid: an order of the window not fully paid (R1.3; owner's question 4, default yes).
 * Left out (R3.4): a held order that travels in a newer parcel of the same person (R0) carrying a live number, not held,
 * whose slip names it as held; the scan stops that parcel until its hold is lifted (R7.8).
 * A listed order whose items sit in another parcel names it (R7.9): the parcel it rides on, or a newer CLUB slip that
 * told the packer "bring from hold". The courier is then that parcel's. A parcel numbered by hand brings a held order only
 * while `BRINGS_HELD.hand` says so (lead, 7 Dec): until then such an order is listed plainly, under its own courier. */
export function holdList(day: string, orders: readonly SlipOrder[], slips: readonly HoldSlip[], cancels?: readonly Pick<OwnerCancel, 'order_id' | 'order_number' | 'number' | 'note' | 'members'>[]): HoldRow[] {
  const opens = windowOpens(day)
  const slipOf = new Map(slips.map(slip => [slip.orderId, slip]))
  const orderOf = new Map(orders.map(order => [order.id, order]))
  const held = (o: SlipOrder) => !!holdReason(o)
  const carries = (carrier: HoldSlip, o: SlipOrder) => carrier.orderNumber > num(o.name) && carrier.strip.heldWith?.includes(num(o.name))
  const travels = (o: SlipOrder) => slips.some(slip => {
    const carrier = orderOf.get(slip.orderId)
    return !!carrier && carrier.id !== o.id && carries(slip, o)
      && !!slip.strip.tracking?.number && paid(carrier) && !held(carrier) && personKey(carrier) === personKey(o)
  })
  const broughtInto = (o: SlipOrder) => !BRINGS_HELD.hand ? undefined : slips.find(other => {
    const newer = orderOf.get(other.orderId)
    return !!newer && newer.id !== o.id && other.mark === 'CLUB' && carries(other, o)
      && windowDay(newer.createdAt) === day && paid(newer) && !held(newer) && NO_NUMBER.has(courierWord(other))
  })
  const host = (o: SlipOrder) => slips.find(other => other.orderId !== o.id && orderOf.has(other.orderId) && other.mark === 'CLUB' && carries(other, o)
    && (BRINGS_HELD.hand || !handCourier(other.strip)))
  const rows: HoldRow[] = []
  const labels = new Set<string>(), cancelled = new Map<string, HoldRow>()
  // Open slips also supply active stops if the window read failed. Exclude later windows.
  const active = cancels ? slips.flatMap(({ orderId, orderNumber, strip }) => strip.ownerCancel?.at && Date.parse(strip.ownerCancel.at) < opens + 86_400_000 && orderOf.has(orderId)
    ? [{ order_id: orderId, order_number: strip.ownerCancel.parcel ?? orderNumber, members: strip.ownerMembers, ...strip.ownerCancel }] : []) : []
  const byNumber = new Map(slips.map(slip => [slip.orderNumber, slip]))
  for (const { order_id, order_number, number, note, members } of [...(cancels ?? []), ...active]) {
    if (labels.has(number)) continue
    const strip = byNumber.get(order_number)?.strip ?? slipOf.get(order_id)?.strip
    const unit = members ?? (strip?.ownerCancel?.number === number ? strip.ownerMembers : undefined)
    labels.add(number)
    const row: HoldRow = { orderName: `Qimati${order_number}`, courier: 'DTDC', section: 'owner', number, reason: note, ...(unit && unit.length > 1 ? { members: unit } : {}) }
    const line = strip ? ownerLine(row, strip) : row
    rows.push(line)
    if (strip?.ownerCancel?.number === number) {
      for (const n of unit ?? [order_number]) {
        const member = byNumber.get(n)
        if (member) cancelled.set(member.orderId, line)
      }
    }
  }
  for (const o of orders) {
    const placed = windowDay(o.createdAt), slip = slipOf.get(o.id)
    const brought = held(o) || !paid(o) ? broughtInto(o) : undefined
    const section: HoldSection | null = brought ? 'brought' : placed === day ? (!paid(o) ? 'unpaid' : held(o) ? 'window' : null)
      : placed < day && (held(o) || !paid(o)) && slip?.heldAt && Date.parse(slip.heldAt) >= opens - HELD_AT_MARGIN ? 'older' : null
    const owner = cancelled.get(o.id)
    if (!section || (!brought && travels(o))) {
      if (owner && (held(o) || !paid(o))) rememberHold(owner, { orderName: o.name, courier: courierWord(slip), reason: reasonWord(o), section: section ?? 'older' })
      continue
    }
    const inside = brought ?? (slip?.strip.ridesOn ? undefined : host(o))
    const parcel = slip?.strip.ridesOn?.order ?? inside?.orderNumber
    const row = { orderName: o.name, courier: courierWord(inside ?? slip), reason: reasonWord(o), section, ...(parcel ? { parcel } : {}) }
    if (owner) rememberHold(owner, row)
    else rows.push(row)
  }
  const rank = (row: HoldRow) => { const known = COURIER_ORDER.indexOf(row.courier); return known < 0 ? COURIER_ORDER.length : known }
  return rows.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) || rank(a) - rank(b) || num(a.orderName) - num(b.orderName))
}

/** The list can be made once the day's window has closed: from 16:31 IST, so an order placed at 16:30:59 is on it. */
export const listDue = (now: Date): boolean => istMinutes(now) > CUTOFF_IST
/** For the office PC's page: print once a day, when the list is not made yet or has orders and the PC has not printed
 * its copy. A print from Dispatch does not count: its dialog may have been cancelled on a phone. From 16:31 to midnight,
 * so a PC switched on at 16:50 (or 18:00) still prints it the same evening; the next morning it does not print
 * yesterday's list by itself (Dispatch offers it, `printHoldList` with a day). */
export const holdListDue = (now: Date, list: Pick<HoldList, 'rows' | 'autoPrintedAt' | 'check' | 'ownerUnread' | 'warningPrinted'> | null, make = true): boolean => listDue(now) && (list ? printable(list) && !list.autoPrintedAt && !(list.ownerUnread && list.warningPrinted) : make)
/** The Print slips auto page asks this on every read. Never throws: a failed read prints nothing, and the 5:00 pm alert
 * still fires for a list nobody checked. Before 16:31 it reads nothing. `make` false (D215, AUTO_FULFIL on): the PC prints
 * only a list the 16:31 cron made, so it never runs the last check a second time beside the cron's. */
export async function holdListDueNow(now: Date, load: HoldListStore['load'], make = true): Promise<boolean> {
  if (!listDue(now)) return false
  try { return holdListDue(now, await load(istDay(now)), make) } catch (cause) { console.error('hold list due not read:', cause instanceof Error ? cause.message : String(cause)); return false }
}
/** The page's hook: print at most once per server read, and not while another print is on the page. */
export const shouldPrintHoldList = (due: boolean, busy: boolean, read: string | undefined, tried: string | null): boolean => due && !busy && !!read && read !== tried
/** This paper goes out after 5:00 pm of its day (the check had passed): the sheet says so. */
export const holdListLate = (day: string, at: Date): boolean => at.getTime() >= Date.parse(`${day}T17:00:00+05:30`)
/** R4.8: "not pressed by 5:00 pm". */
export const CHECK_BY = 17 * 60
export const CRON_ACTOR = 'supabase-pg-cron'

/** A refusal staff read as it is: nothing went wrong, the list is simply not there to print or check. */
export class HoldListRefused extends Error { constructor(message: string) { super(message); this.name = 'HoldListRefused' } }

export interface HoldListStore {
  load(day: string): Promise<HoldList | null>
  /** Inserts the day's list unless one exists (unique per shop and day); answers the stored list and whether this call made it. */
  save(day: string, rows: readonly HoldRow[], by: string, ownerUnread?: boolean): Promise<{ list: HoldList; made: boolean }>
  /** Sets printed_at/by only while empty; true for the first print. */
  markPrinted(day: string, by: string): Promise<boolean>
  /** Sets auto_printed_at only while empty; true for the office PC's one copy of the day. */
  markAutoPrinted(day: string): Promise<boolean>
  markWarningPrinted?(day: string): Promise<boolean>
  /** Sets checked_at/by only while empty; true for the first press. */
  markChecked(day: string, by: string): Promise<boolean>
  record(listId: string, event: string, detail: Record<string, unknown>, by: string): Promise<void>
}
export interface HoldListDeps extends HoldListStore {
  /** Owner requests in this window, newest first, even if the courier call is still due. */
  ownerCancels?(day: string): Promise<OwnerCancel[]>
  openOrders(): Promise<{ orders: SlipOrder[]; truncated: boolean }>
  slips(orderIds: readonly string[]): Promise<HoldSlip[]>
  /** D215, given only with AUTO_FULFIL on: the last check over every courier (`last-check.ts`), its facts recorded before the
   * list is stored, so the list read back carries its gap. Never throws. */
  check?(day: string): Promise<{ rows: readonly HoldRow[] }>
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** Today's four sections always, the last check's only when it has lines, so the switch off records what it always did. */
const count = (rows: readonly HoldRow[]) => Object.fromEntries(SECTION_ORDER.filter(section => (!isCheck(section) && section !== 'owner') || rows.some(row => row.section === section)).map(section => [section, rows.filter(row => row.section === section).length]))

/** The day's list: the stored one, or made now from fresh reads and stored. Made once; every later call reads it back. */
export async function ensureHoldList(day: string, by: string, deps: HoldListDeps): Promise<HoldList> {
  const stored = await deps.load(day)
  if (stored) return stored
  const { orders, truncated } = await deps.openOrders()
  if (truncated) throw new Error('Shopify has more open orders than Loupe reads in one go, so the hold list would be incomplete. Archive old fulfilled orders in Shopify.')
  const ids = orders.map(order => order.id)
  const slips = await deps.slips(ids)
  let cancels: OwnerCancel[] | undefined, ownerUnread = false
  if (deps.ownerCancels) {
    try {
      cancels = await deps.ownerCancels(day)
      const open = new Set(ids)
      const extra = [...new Set(cancels.map(c => c.order_id).filter(id => !open.has(id)))]
      if (extra.length) slips.push(...await deps.slips(extra))
    } catch {
      ownerUnread = true
      cancels ??= []
    }
  }
  const held = holdList(day, orders, slips, cancels)
  // Ordinary holds already cover their check. An owner instruction can be hidden, so keep its check independently.
  const check = deps.check ? await deps.check(day) : null
  const rows = check ? [...check.rows.filter(row => !held.some(other => other.section !== 'owner' && other.orderName === row.orderName)), ...held] : held
  const { list, made } = await deps.save(day, rows, by, ownerUnread)
  if (made) await deps.record(list.id, 'hold_list.made', { day, ...holdTotals(rows), ...count(rows) }, by)
  return made && ownerUnread ? { ...list, ownerUnread: true } : list
}

/** One print request, from the office PC or Dispatch. The first print of the day is recorded; a second one reprints
 * the stored list and never makes a new one. No held orders: nothing to print. `day` (Dispatch): an earlier day's list,
 * printed only if it was made then; a list is never made for a past day from today's orders. `auto` (the office PC's
 * page): served only to the request that claims the day's one PC copy, so two tabs or two PCs never print two. */
export async function printHoldList(now: Date, by: string, deps: HoldListDeps, { day = istDay(now), auto = false }: { day?: string; auto?: boolean } = {}): Promise<HoldList> {
  const today = istDay(now)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || (auto && day !== today)) throw new HoldListRefused('Reload Dispatch and try again.')
  if (day === today && !listDue(now)) throw new HoldListRefused('The hold list is made after 4:30 pm, when the day\'s orders close.')
  let list = day === today ? await ensureHoldList(day, by, deps) : await deps.load(day)
  if (!list) throw new HoldListRefused('No hold list was made that day.')
  if (!printable(list)) throw new HoldListRefused(day === today ? 'No held orders today. Nothing to print.' : 'No held orders that day. Nothing to print.')
  const refresh = list.rows.some(row => row.section === 'owner') && !list.ownerUnread
  const claim = async () => {
    if (!(await deps.markAutoPrinted(day))) throw new HoldListRefused('The office PC already printed today\'s hold list.')
  }
  if (auto && !refresh && !list.ownerUnread) await claim()
  const first = await deps.markPrinted(day, by)
  // Cover a reversal during the first stamp. Only a complete copy consumes the PC's claim.
  if (first && refresh) {
    try { list = await deps.load(day) ?? { ...list, ownerUnread: true } }
    catch { list = { ...list, ownerUnread: true } }
  }
  if (auto && refresh && !list.ownerUnread) await claim()
  if (auto && list.ownerUnread && !await deps.markWarningPrinted?.(day)) throw new HoldListRefused('The office PC already printed today’s warning.')
  await deps.record(list.id, first ? 'hold_list.printed' : 'hold_list.reprinted', { day, ...holdTotals(list.rows), ...(auto ? { auto } : {}) }, by)
  return first ? { ...list, printedAt: now.toISOString(), printedBy: by } : list
}

/** "Hold list checked" (R4.8): who and when, once. Only a printed list with orders on it can be checked. */
export async function checkHoldList(day: string, by: string, deps: HoldListStore, fingerprint?: string): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HoldListRefused('Reload Dispatch and try again.')
  const list = await deps.load(day)
  if (!list) throw new HoldListRefused('There is no hold list for that day yet.')
  if (list.ownerUnread) throw new HoldListRefused(OWNER_UNREAD)
  if (guardStops() && fingerprint !== holdFingerprint(list.rows)) throw new HoldListRefused('The list changed. Read it again, then confirm.')
  if (!printable(list)) throw new HoldListRefused('No held orders that day. Nothing to check.')
  if (!list.printedAt) throw new HoldListRefused('Print the hold list first, tick each order on the paper, then press Hold list checked.')
  const already = (who: string | null, at: string | null) => `Already checked${who ? ` by ${who}` : ''}${at ? ` at ${istClock(new Date(at))} IST` : ''}.`
  if (list.checkedAt) return already(list.checkedBy, list.checkedAt)
  if (!(await deps.markChecked(day, by))) { const again = await deps.load(day); return already(again?.checkedBy ?? null, again?.checkedAt ?? null) }
  const totals = holdTotals(list.rows)
  await deps.record(list.id, 'hold_list.checked', { day, ...totals }, by)
  return totals.labels ? `Hold list checked. ${totals.held} set aside. Old labels removed: ${totals.labels}.` : `Hold list checked: ${plural(totals.held, guardStops() ? 'parcel' : 'order')}.`
}

/** The cron at 16:31 and 17:00 IST (one route, both times; alert keys make a repeat a no-op). It makes the list if
 * nobody printed it yet, so the day's list is fixed at the cutoff whoever comes first. None held: "Hold list: none
 * today". From 17:00, a list with orders not checked (or not made at all): an alert. */
export async function runHoldListCron(now: Date, deps: HoldListDeps & { alert(input: AlertInput): Promise<unknown> }): Promise<Record<string, unknown>> {
  const day = istDay(now)
  if (!listDue(now)) return { day, skipped: 'before 4:31 pm IST' }
  let list: HoldList | null = null, failed: string | null = null
  try { list = await ensureHoldList(day, CRON_ACTOR, deps) } catch (cause) { failed = cause instanceof Error ? cause.message : String(cause) }
  if (list && !printable(list)) {
    await deps.alert({ kind: 'hold_list_none', key: `hold_list_none:${day}`, headline: 'Hold list: none today' })
    return { day, held: 0, alert: 'hold_list_none' }
  }
  const totals: { held: number | null; labels?: number } = list ? holdTotals(list.rows) : { held: null }
  if (istMinutes(now) >= CHECK_BY && !list?.checkedAt) {
    await deps.alert({
      kind: 'hold_list_unchecked', key: `hold_list_unchecked:${day}`, headline: 'Hold list not checked by 5:00 pm',
      lines: list
        ? [`${plural(totals.held ?? 0, guardStops() ? 'held parcel' : 'held order')}${totals.labels ? ` and ${plural(totals.labels, 'label check')}` : ''} on today's list; nobody pressed Hold list checked in Dispatch.`, list.printedAt ? `Sent to the printer at ${istClock(new Date(list.printedAt))} IST.` : 'It was not printed. Use Print hold list in Dispatch.']
        : [`Loupe could not make today's hold list: ${failed}`, 'Use Print hold list in Dispatch.'],
      orders: list?.rows.map(row => num(row.orderName)),
    })
    return { day, ...totals, alert: 'hold_list_unchecked', ...(failed ? { failed } : {}) }
  }
  if (!list) throw new Error(failed ?? 'The hold list could not be made.')
  return { day, ...totals, printed: !!list.printedAt, checked: !!list.checkedAt }
}
