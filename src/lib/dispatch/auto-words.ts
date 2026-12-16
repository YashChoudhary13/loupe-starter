import type { CourierId } from '@/lib/couriers/types'
import type { AlertInput } from '@/lib/flow/types'
import type { AutoParcel, Reason } from './auto'
import type { ScanKind } from './scan-plan'

/**
 * The courier-scan job's words (D217), pure: what an alert says and what a person does, per reason. Moved out of auto.ts
 * (under 500 lines).
 */
const at = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const oddSay = (name: string, kind: ScanKind, say: string) =>
  kind === 'release' ? `${name} was on hold when the slip printed and would be released now; Loupe never lifts a hold by itself.`
    : kind === 'lifted' ? `${name} was on hold when the slip printed; only a person sends it with this parcel.` : `${name}: ${say}`
/** R7.8 (lead, 16 Dec): an older order held at print travels in the parcel; a person sends it, at the scan's confirm. Every
 * such partner is named (partner round 5). */
export const r78 = (carrying: { name: string; number: string; courier: CourierId }, names: readonly string[]) =>
  `${carrying.name}'s parcel is with ${carrying.courier}. ${names.length === 1 ? `${names[0]} was on hold and goes with it` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} were on hold and go with it`}. Type ${carrying.number} at the scan in Dispatch (Type box) and confirm.`
/** A hold Shopify reported (partner item 2) and what a person does about any hold on an order of a parcel that left. */
export const noticedSay = (name: string, time: number) => `${name} was put on hold at ${at(time)}, after its slip printed; Shopify shows no hold now.`
export const holdNext = (name: string) => [`Check whether ${name}'s pieces went in the parcel. Ask the owner.`]
const TRAIL_REASONS: readonly Reason[] = ['cancelled', 'returned', 'early_proof']
/** What a person does, per reason. The scan's Type box runs the engine without the job's checks (hold marks, kept numbers,
 * late pages), so it is named only where the one failing thing is an R7.8 partner (partner round 4, failure 6: typed and
 * confirmed, failure 1 sent both orders); that line and a hold's come with the alert (`Plain.next`). A late page names every
 * late order and goes to the owner, never the Type box (partner round 6, item 4); a stop's own sentence says it all; else the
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
