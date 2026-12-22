import { PICKUP_SCANS } from '@/lib/couriers/proof'
import type { CourierId } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { DELHIVERY_WINDOW_FROM, DTDC_WINDOW_FROM } from '@/lib/flow/react'
import { WAITING_STATES } from '@/lib/flow/summary'

/**
 * The courier-scan job's page rules (D217), pure: when a number was booked, when its parcel could first have left, and which
 * page of an order of the parcel came too late for its pieces to be in it. Moved out of auto.ts (under 500 lines), which
 * re-exports them.
 */
const at = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** An order whose page printed this soon before the proof may have joined the parcel after it left (review, 16 Dec: hand-over
 * to pickup scan took up to 1.5 h and more for 21 parcels; a hub inscan as the first proof came up to 3.44 h after it). */
export const LATE_PICKUP_MS = 2 * 3_600_000
export const LATE_HUB_MS = 4 * 3_600_000
/** The proof of a parcel's own photograph (D229), taken as it is handed over: read as a pickup scan is. */
export const PHOTO = 'photo'
/** When a parcel can first leave the office, IST minutes: DTDC's van from 15:00, Delhivery's from 10:45, P1's departure window
 * (flow/react.ts, D215), one value for the late-hold guard and this job (lead, 16 Dec, partner round 4). */
export const LEAVES_FROM: Readonly<Record<CourierId, number>> = { DTDC: DTDC_WINDOW_FROM, Delhivery: DELHIVERY_WINDOW_FROM }
/** The first moment the parcel could have left: its courier's window start on the IST day its slip printed, or the print
 * itself when it printed inside the window. ponytail: a slip printed after the day's last van counts from its print, so a page
 * of the next morning is late too (an alert, never a fulfilment); a window end per courier would spare that. */
export function leftFrom(courier: CourierId, booked: number): number {
  return Math.max(booked, Date.parse(`${istDay(new Date(booked))}T00:00:00+05:30`) + LEAVES_FROM[courier] * 60_000)
}
/** A page of an order, printed (`printed_at`; no batch: settled quietly, no paper) or waiting to print (`state` queued, working,
 * red or a question; `printed_at` null). A fact without `state` is a printed page. */
export interface PageFact { order_id: string; booked_number: string | null; batch_id: string | null; printed_at: string | null; state?: string }
/** When each number was booked: the print of its LATEST booking page (partner round 5: a number booked again today is never
 * fulfilled on yesterday's proof; a proof older than today's booking is `early_proof`). */
export function bookedTimes(pages: readonly Pick<PageFact, 'booked_number' | 'printed_at'>[]): Map<string, string> {
  const times = new Map<string, string>()
  for (const page of pages) if (page.booked_number && page.printed_at && (!times.has(page.booked_number) || Date.parse(page.printed_at) > Date.parse(times.get(page.booked_number)!))) times.set(page.booked_number, page.printed_at)
  return times
}
/** The late-page rule, pure (partner round 4, failure 2: anchored on when the parcel could leave, not only on the proof). An
 * order of the parcel with a page waiting to print, or whose latest paper page printed in another print than the latest page
 * that booked the number and later than it: at or after the first moment the parcel could have left (`leftFrom`), or less than 2
 * hours before the courier's pickup scan (4 hours when the first proof is a later event), or after the proof. Its pieces may
 * be missing from the box: a rider that joined, a hold released into the parcel, items added. A page settled quietly (no
 * batch) put no paper in the office, so it never counts (partner round 3; P1's test, re-check 4 defect 2): a proven release
 * keeps its number and is told as `kept`, a quiet ride is an R7.8 partner. A row printed before the print queue has no
 * pages: its own print stands in. `booked`: when the number was booked (default: its booking page's print). Every late order
 * is named (`names`). */
export function latePage(pages: readonly PageFact[], number: string, orders: readonly { id: string; name: string; printed: string | null }[], proof: { at: number; by: string }, courier: CourierId, booked?: number): { name: string; names: string[]; say: string } | null {
  const time = (page: PageFact) => Date.parse(page.printed_at ?? ''), paper = pages.filter(page => page.printed_at && page.batch_id !== null)
  const booking = paper.filter(page => page.booked_number === number).sort((a, b) => time(b) - time(a))[0] // the latest booking (partner round 5)
  const bookedAt = booking ? time(booking) : -Infinity, start = booked ?? (booking ? bookedAt : undefined)
  const photo = proof.by === PHOTO, pickup = photo || PICKUP_SCANS.has(proof.by), window = pickup ? LATE_PICKUP_MS : LATE_HUB_MS, from = start === undefined ? Infinity : leftFrom(courier, start)
  const scan = `${photo ? "the parcel's photo" : `${courier}'s ${pickup ? 'pickup scan' : 'first scan'}`} at ${at(proof.at)}`
  // Every late order is named (partner round 6, item 4: naming only the first let the second leave unchecked).
  const late = orders.flatMap((order): { name: string; say: string }[] => {
    const mine = pages.filter(page => page.order_id === order.id)
    if (mine.some(page => !!page.state && WAITING_STATES.includes(page.state))) return [{ name: order.name, say: `${order.name} has a page waiting to print; its pieces may not be in the parcel.` }]
    const latest = paper.filter(page => page.order_id === order.id).sort((a, b) => time(b) - time(a))[0]
    const printed = latest ? time(latest) : order.printed ? Date.parse(order.printed) : NaN
    if (Number.isNaN(printed)) return [{ name: order.name, say: `Loupe cannot tell when ${order.name}'s slip printed.` }]
    if ((!!latest && !!booking && latest.batch_id !== null && latest.batch_id === booking.batch_id) || printed <= bookedAt) return []
    const when = printed > proof.at ? `after ${scan}` : printed >= from ? `after the parcel could have left (from ${at(from)})` : printed > proof.at - window ? `less than ${window / 3_600_000} hours before ${scan}` : null
    return when ? [{ name: order.name, say: `${order.name}'s page printed at ${at(printed)}, ${when}; its pieces may not be in the parcel.` }] : []
  })
  return late.length ? { name: late[0].name, names: late.map(one => one.name), say: late.map(one => one.say).join(' ') } : null
}
