import type { CourierId } from '@/lib/couriers/types'
import { holdReason, num } from '@/lib/slips/plan'
import type { DryAnswer, Marks, Reason } from './auto'
import { cannotRelease, holdNext, KEEP_BACK, keepBack, noticedSay, oddSay } from './auto-words'
import { sameNumber, SENDS, type ScanExpectation, type ScanKind } from './scan-plan'

/**
 * The courier-scan job's decision on the engine's answer (D217), pure: what it sends, or why not. Moved out of auto.ts
 * (under 500 lines).
 */

/** `confirm`: the parcel as checked, handed to the live engine, which sends nothing if it finds another (`Changed`); `release`:
 * the older orders held at print whose hold the engine releases at that send (R7.8). `next`: what a person does, where the
 * reason alone does not say it; `team`: the team is told too (a clubbed parcel kept back). */
export type Plain = { kind: 'fulfil'; send: { id: string; name: string }[]; release: { id: string; name: string }[]; confirm: ScanExpectation } | { kind: 'done' } | { kind: 'alert'; reason: Reason; say: string; next?: string[]; team?: true }
const NO_MARKS: Marks = { held: [], kept: [] }
/** The carrying order and its number; `outside`: AutoParcel's. */
export interface Carrying { id: string; name: string; number: string; courier: CourierId; outside?: readonly number[] }
/** The parcel's newest order, which decides for the whole parcel (owner, 16 Dec): the highest order number among its orders,
 * the carrying order and every partner or rider. The order number decides, never a print time. */
export const newestOf = <T extends { name: string }>(orders: readonly T[]): T => orders.reduce((a, b) => (num(b.name) > num(a.name) ? b : a))
/** The engine's side and the guard's marks, pure: what the job sends, nothing left to send, or the one reason it sends
 * nothing (owner, 16 Dec: one order that fails stops the whole parcel, the carrying order too). The newest order decides
 * (owner, 16 Dec, from how the floor works: pieces are never taken out of a clubbed parcel): on hold, or with a hold mark or a
 * hold noticed after its slip, it stops the parcel; an older order's hold, mark or notice does not, and an older order held at
 * print (R7.8) is released by the engine at the send, as at a person's confirm. Every other order the engine puts in the
 * parcel is sent (each line of a confirm; on a direct send the carrying order and its partners, all already sent), or already
 * sent with this very number (one sent with another is a person's, partner round 4); an older order on hold whose line the
 * engine leaves stops the parcel (the engine cannot release that hold); no number is kept live. Named first: the newest
 * order's hold, then a kept number, then the other reasons. */
export function plainOf({ outcome, wrote, orders, members }: DryAnswer, carrying: Carrying, marks: Marks = NO_MARKS): Plain {
  if (wrote === 'update') return { kind: 'alert', reason: 'resent', say: 'It was sent again; Loupe does not change the tracking of a re-send by itself.' }
  // The engine releases a hold only at a confirm, which its read-only run never sends.
  if (wrote === 'release') return { kind: 'alert', reason: 'partner', say: 'The engine would release a hold without a confirm; nothing was sent.' }
  type Fail = { rank: number; reason: Reason; say: string; next?: string[]; team?: true }
  type Line = { orderId: string; kind: ScanKind; name: string; say: string }
  const lines: Line[] | null = outcome.confirm
    ? outcome.confirm.lines.map((line, i) => ({ ...line, name: outcome.lines[i]?.orderName ?? line.orderId, say: outcome.lines[i]?.say ?? '' }))
    : wrote === 'send' ? [{ orderId: carrying.id, kind: 'fulfil', name: carrying.name, say: '' }, ...(members ?? []).filter(id => id !== carrying.id).map((id): Line => {
      const name = orders?.get(id)?.name ?? id
      return { orderId: id, kind: 'already', name, say: `${name} is already fulfilled with another number.` }
    })] : null
  // Every order of the parcel as the engine put it together (on a stop, the orders it read), but one that keeps its own slip.
  const inside = (lines ?? (members?.length ? members : [carrying.id]).map(id => ({ orderId: id, name: orders?.get(id)?.name ?? (id === carrying.id ? carrying.name : id) })))
    .filter(one => !carrying.outside?.includes(num(one.name)))
  const newest = newestOf(inside), holdOf = (id: string) => { const now = orders?.get(id); return now ? holdReason(now) : '' }
  const top = ((): Fail | null => {
    if (lines?.find(line => line.orderId === newest.orderId)?.kind === 'already') return null // it left already
    const hold = holdOf(newest.orderId), noticed = marks.noticed?.find(one => one.id === newest.orderId)
    const say = hold ? `${newest.name} is on hold (${hold}).` : marks.held.includes(newest.orderId) ? `${newest.name} was put on hold and its release page has not printed yet, though Shopify no longer shows the hold.`
      : noticed ? noticedSay(newest.name, noticed.at) : ''
    if (!say) return null
    // A club: the whole parcel is kept back, the owner and the team told (owner, 16 Dec); one order alone keeps its words.
    const others = inside.filter(one => one !== newest).map(one => one.name)
    return others.length ? { rank: 0, reason: 'held', say: keepBack(newest.name, carrying.name, carrying.number, others), next: [KEEP_BACK], team: true } : { rank: 0, reason: 'held', say, next: holdNext(newest.name) }
  })()
  const kept: Fail | null = marks.kept.length ? { rank: 1, reason: 'kept', say: `Its number ${marks.kept.join(', ')} was kept live after a late hold.` } : null
  const stuck = (id: string, name: string): Fail | null => {
    const hold = id !== newest.orderId && inside.some(one => one.orderId === id) ? holdOf(id) : ''
    return hold ? { rank: 2, reason: 'partner', say: cannotRelease(name, hold) } : null
  }
  const first = (fails: readonly (Fail | null)[]): Plain | null => {
    const fail = fails.filter((one): one is Fail => !!one).sort((a, b) => a.rank - b.rank)[0]
    return fail ? { kind: 'alert', reason: fail.reason, say: fail.say, ...(fail.next ? { next: fail.next } : {}), ...(fail.team ? { team: fail.team } : {}) } : null
  }
  if (!lines) {
    if (outcome.title === 'Already fulfilled' || outcome.title === 'Fulfilled') return { kind: 'done' }
    return first([top, kept, stuck(carrying.id, carrying.name)]) ?? { kind: 'alert', reason: 'stop', say: outcome.say }
  }
  const sentHere = (id: string) => { const now = orders?.get(id); return !!now && !!sameNumber(now, carrying.number) }
  const odd = (line: Line): Fail => ({ rank: 2, reason: 'partner', say: oddSay(line.name, line.say) })
  const fail = first([top, kept, ...lines.map((line): Fail | null => (line.kind === 'already' ? (line.orderId === carrying.id || sentHere(line.orderId) ? null : odd(line))
    : SENDS.includes(line.kind) ? null : stuck(line.orderId, line.name) ?? odd(line)))])
  if (fail) return fail
  const pick = (kinds: readonly ScanKind[]) => lines.filter(line => kinds.includes(line.kind)).map(line => ({ id: line.orderId, name: line.name }))
  const send = pick(SENDS)
  return send.length ? { kind: 'fulfil', send, release: pick(['release']), confirm: outcome.confirm ?? { number: carrying.number, lines: lines.map(line => ({ orderId: line.orderId, kind: line.kind })) } } : { kind: 'done' }
}
