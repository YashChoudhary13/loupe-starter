import { istDay } from '@/lib/flow/day'
import type { SlipStrip } from '@/lib/slips/types'
import type { QcView } from './types'

/**
 * The boxes a club's packer must fetch (D228). Two facts the checklists alone cannot tell: which held orders leave in this
 * parcel (their slips say so), and which orders were checked and boxed before this check began, so that their pieces are on
 * a shelf and not on the table. Until 22 Dec 2026 the screen told the packer to keep every held order out, while the slip
 * said to bring it, and passed the club on scans a week old; the hand-over scan then fulfilled orders still on the shelf.
 */
export interface ParcelSlip { order_id: string; order_number: number; strip: SlipStrip | null }

/** The held orders that leave in a parcel Loupe booked: the newest order of the parcel decides for it all (the owner's
 * ruling of 16 Dec, as in `flow/last-check.ts`); held itself, nothing leaves. An order rides when its slip names the
 * carrier's live number and no slip took it out since. A parcel numbered by hand never brings one (`BRINGS_HELD`). */
export function goesAlong(slips: readonly ParcelSlip[], held: ReadonlySet<string>): Set<string> {
  const goes = new Set<string>()
  for (const carrier of slips) {
    const number = carrier.strip?.tracking?.number
    if (!number) continue
    const parcel = [carrier, ...slips.filter(slip => slip.strip?.ridesOn?.order === carrier.order_number && slip.strip.ridesOn.number === number && !slip.strip.takenOut)]
    const newest = parcel.reduce((a, b) => (b.order_number > a.order_number ? b : a))
    if (!held.has(newest.order_id)) for (const slip of parcel) if (held.has(slip.order_id)) goes.add(slip.order_id)
  }
  return goes
}

/** Pieces counted into this checklist (a checklist that went stale keeps its counts). */
export const inBox = (view: QcView) => Object.values(view.session.counts ?? {}).reduce((sum, count) => sum + count, 0)

/**
 * The orders whose box must be brought before the club may be packed: checked before this check began and going in the
 * parcel. This check began when the newest checklist of the club was opened, or on the day of its last piece scan when that
 * is later, so a club checked in one go asks for nothing, also when it is opened again days later. `brought`: when the
 * barcode on the order's slip was last scanned on the club screen, by checklist id.
 */
export function toBring(members: readonly QcView[], goes: ReadonlySet<string>, brought: ReadonlyMap<string, string>): string[] {
  const at = (value?: string | null) => (value ? Date.parse(value) : 0)
  const last = (view: QcView) => Math.max(0, ...view.events.filter(event => event.outcome === 'accepted').map(event => at(event.created_at)))
  const opened = Math.max(0, ...members.map(view => at(view.session.created_at))), scanned = Math.max(0, ...members.map(last))
  const began = Math.max(opened, scanned ? Date.parse(`${istDay(new Date(scanned))}T00:00:00+05:30`) : 0)
  return members.filter(view => {
    const hold = view.order.hold?.state
    if (hold === 'cancelled' || (hold === 'held' && !goes.has(view.order.id)) || !inBox(view)) return false
    return last(view) < began && at(brought.get(view.session.id)) < began
  }).map(view => view.order.id)
}
