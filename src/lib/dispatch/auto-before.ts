import { delhiveryProof, dtdcProof, type Proof, type Trail } from '@/lib/couriers/proof'
import type { AutoParcel, Reason } from './auto'
import { PHOTO } from './auto-pages'

/** The courier's side of the job (D217), pure: whether each number of a parcel is proven with its courier. Moved out of
 * auto.ts (under 500 lines). */
const at = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** `boxes`: some boxes are proven and these are not yet (the parcel waits for them); `first`: the first box's scan then. */
export type Before = { kind: 'scan'; at: number; by: string } | { kind: 'wait'; unknown?: string[]; boxes?: string[]; first?: number } | { kind: 'alert'; reason: Reason; say: string; at?: number; by?: string }
/** The courier's side, pure: every number of the parcel (its boxes too) read and proven, or why not. `booked`: when each
 * number's booking page printed (epoch ms); the slip row's print stands in for a number booked before the print queue.
 * `photos` (D229; the owner, 22 Dec: a photographed parcel has been taken): when a parcel photograph showed each number. One
 * since the booking proves it where the courier shows no scan yet or was not read; a cancel, a return or a scan older than the
 * booking is still a person's. */
export function beforeScan(p: AutoParcel, trails: ReadonlyMap<string, Trail>, booked: ReadonlyMap<string, number>, photos: ReadonlyMap<string, number> = new Map()): Before {
  const prove = p.read === 'DTDC' ? dtdcProof : delhiveryProof
  const found: { number: string; proof: Proof }[] = [], unread: string[] = []
  for (const number of [p.number, ...p.boxes]) {
    const trail = trails.get(number), since = booked.get(number) ?? Date.parse(p.printed), shown = photos.get(number)
    const proof = trail && prove(trail, since)
    if (shown !== undefined && shown >= since && (!proof || (!proof.proven && (proof.why === 'waiting' || proof.why === 'unknown')))) found.push({ number, proof: { proven: true, at: shown, by: PHOTO } })
    else if (proof) found.push({ number, proof })
    else unread.push(number) // not read this run
  }
  const alert = (reason: Reason, say: string, proof?: { at?: number; by?: string }): Before => ({ kind: 'alert', reason, say, ...(proof?.at !== undefined && proof.by ? { at: proof.at, by: proof.by } : {}) })
  for (const { number, proof } of found) {
    if (proof.proven || proof.why === 'waiting') continue
    if (proof.why === 'blocked') return /^(cancelled|CN)/.test(proof.by) ? alert('cancelled', `${p.read} shows ${number} as cancelled, but its slip still carries it.`) : alert('returned', `${p.read} shows a return on ${number} (${proof.by}).`)
    if (proof.why === 'early') return alert('early_proof', `${p.read}'s pickup scan of ${number} (${at(proof.at)}) is older than Loupe's booking of it.`, proof)
  }
  // An event Loupe does not know, beside a proof or not: the parcel waits, and one alert a day per type tells it (review 4).
  const unknown = found.flatMap(({ proof }) => (!proof.proven && proof.why === 'unknown' ? proof.unknown : []))
  const proven = found.flatMap(({ proof }) => (proof.proven ? [proof] : [])).sort((a, b) => a.at - b.at)
  const wait: Before = { kind: 'wait', ...(unknown.length ? { unknown } : {}) }
  if (!proven.length) return wait
  const first = proven[0]
  // Every box proven, or it waits: a box unproven, or never read at all (partner round 5), beside a proven one.
  if (proven.length < found.length || unread.length) return { ...wait, boxes: [...found.filter(({ proof }) => !proof.proven).map(({ number }) => number), ...unread], first: first.at }
  if (p.mismatch) return alert('courier_mismatch', `Its slip records ${p.courier}, but ${p.number} is a ${p.read} number.`, first)
  return { kind: 'scan', at: first.at, by: first.by }
}
