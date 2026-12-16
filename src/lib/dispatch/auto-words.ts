import type { AlertInput } from '@/lib/flow/types'
import type { AutoParcel, Reason } from './auto'

/**
 * The courier-scan job's words (D217), pure: what an alert says and what a person does, per reason. Moved out of auto.ts
 * (under 500 lines).
 */
const at = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** An order the engine leaves, in the engine's own words. */
export const oddSay = (name: string, say: string) => `${name}: ${say}`
/** An older order of the parcel on hold whose line the engine leaves (a hold placed after print, or of a reason other than
 * Other): the engine releases only the hold the slip recorded at print (R7.8), at a confirm. */
export const cannotRelease = (name: string, hold: string) => `${name} is on hold (${hold}), and the courier's scan cannot release this hold.`
/** A hold Shopify reported (partner item 2) and what a person does about any hold on an order of a parcel that left. */
export const noticedSay = (name: string, time: number) => `${name} was put on hold at ${at(time)}, after its slip printed; Shopify shows no hold now.`
export const holdNext = (name: string) => [`Check whether ${name}'s pieces went in the parcel. Ask the owner.`]
/** The newest order of a clubbed parcel on hold, a hold mark or a hold notice (owner, 16 Dec): nothing of the parcel is
 * fulfilled and the whole parcel is kept back, since pieces are never taken out of it. To the owner and the team. */
export const keepBack = (newest: string, carrying: string, number: string, others: readonly string[]) => (newest === carrying
  ? `${newest} is on hold, and ${others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others.at(-1)} are` : `${others[0]} is`} packed in its parcel (${number}).`
  : `${newest} is on hold and is packed in ${carrying}'s parcel (${number}).`)
export const KEEP_BACK = 'Keep the whole parcel back.'
const TRAIL_REASONS: readonly Reason[] = ['cancelled', 'returned', 'early_proof']
/** What a person does, per reason. The scan's Type box runs the engine without the job's checks (hold marks, kept numbers,
 * late pages), so no alert names it (partner round 4, failure 6); a hold's line comes with the alert (`Plain.next`). A late
 * page names every late order and goes to the owner (partner round 6, item 4); a stop's own sentence says it all; else the
 * owner. */
export const nextOf = (reason: Reason, late: readonly string[] = []): string[] => (reason === 'stop' ? []
  : reason === 'late_page' ? (late.length > 1 ? [`Check whether these orders' pieces went in the parcel: ${late.join(', ')}. Ask the owner.`] : holdNext(late[0] ?? 'its orders'))
    : ['Ask the owner.'])
/** One alert per parcel, number and reason (H's key), named by its carrying order. */
export const alertOf = (p: AutoParcel, reason: Reason, say: string, next = nextOf(reason)): AlertInput => ({
  kind: 'left_without_scan', key: `left_without_scan:auto:${p.order}:${p.number}:${reason}`, orders: p.orders,
  headline: TRAIL_REASONS.includes(reason) ? `${p.read}'s tracking of ${p.number} needs a look; Qimati${p.order} was not fulfilled.` : `${p.read} has parcel ${p.number}; Qimati${p.order} was not fulfilled.`,
  lines: [`Why: ${say}`, ...next],
})

/** A parcel some of whose boxes the courier has and some not (the lead's words, re-check 3). */
export const boxesAlert = (p: AutoParcel, waiting: readonly string[], first: number): AlertInput => {
  const scanned = [p.number, ...p.boxes].filter(number => !waiting.includes(number))
  return { kind: 'left_without_scan', key: `left_without_scan:auto:${p.order}:${p.number}:box_waits`, orders: p.orders,
    headline: `${scanned.length === 1 ? 'One box' : `${scanned.length} boxes`} of Qimati${p.order} ${scanned.length === 1 ? 'is' : 'are'} with ${p.read}, ${waiting.length === 1 ? 'the other is' : `${waiting.length} others are`} not.`,
    lines: [`${waiting.join(', ')}: no scan; ${scanned.join(', ')}: scanned at ${at(first)}.`, 'Nothing is fulfilled.', 'Ask the owner.'] }
}
