import type { ScanOutcome, ScanOutcomeLine, ScanTone } from './scan'
import type { ScanRow } from './scan-rows'

/**
 * How a scan's answer reads on the fulfilment screen (the approved screen draft, `fulfilment-ux/notes.md` section 2).
 * Presentation only: the server's verdict, sentences and tone are shown as they come; this file picks the one big word,
 * the shape beside it, the heading and the button text. Pure, so the look can change without touching a decision.
 */
export type Shape = 'ok' | 'look' | 'stop' | 'wait' | 'dash'

/** The draft's words, one per answer the server can give. Anything new falls back to the server's own title. */
const WORDS: Record<string, string> = {
  Fulfilled: 'Sent', 'Already fulfilled': 'Already sent', Confirm: 'Confirm', Stop: 'Stop', Changed: 'Stop', 'Not finished': 'Stop',
  'Not a Loupe number': 'Not sent', 'Send as usual': 'Not sent', 'Order barcode': 'Try again', 'Not a tracking number': 'Try again',
  'No answer': 'Try again', Busy: 'Try again',
}
export function wordOf(outcome: Pick<ScanOutcome, 'title' | 'tone'>): string {
  if (outcome.title === 'Not sent') return outcome.tone === 'red' ? 'Stop' : 'Set aside' // a refused request, or a club left untapped
  return WORDS[outcome.title] ?? outcome.title
}
/** The shape carries the outcome too, so nothing is told by colour alone. */
export const SHAPE: Record<ScanTone, Shape> = { green: 'ok', amber: 'look', red: 'stop' }
/** A line's shape: to be sent (a tick), held back with a stopped parcel or already sent before (a dash), sent by this
 * scan (a tick on a green plate), needs a look, out. */
export function lineShape(line: ScanOutcomeLine, parcel: ScanTone): Shape {
  if (line.tone === 'plain') return parcel === 'red' ? 'dash' : 'ok'
  if (line.tone === 'green') return parcel === 'green' ? 'ok' : 'dash'
  return line.tone === 'amber' ? 'look' : 'stop'
}

/** A club's plate is headed by its size; any other plate by its order. */
export function headingOf(outcome: ScanOutcome): string {
  if (outcome.confirm && outcome.lines.length > 1) return `${outcome.lines.length} orders in this parcel`
  return outcome.order ?? outcome.number
}
/** "DTDC · X…" under the heading: a scan fulfils only X numbers, which are DTDC's. Empty when the heading is already the
 * number (no order known). */
export function numberLine(outcome: Pick<ScanOutcome, 'number' | 'order'>): string {
  if (!outcome.order) return ''
  return /^X[0-9A-Z]+$/.test(outcome.number) ? `DTDC · ${outcome.number}` : outcome.number
}
/** A plate lists its orders unless the one line only repeats the plate (a plain parcel: "#7317 · Fulfilled with …"). */
export function showsLines(outcome: ScanOutcome): boolean {
  const [only, ...more] = outcome.lines
  return !!only && (more.length > 0 || only.orderName !== outcome.order || only.tone !== 'green')
}
/** The second, smaller sentence: a stopped parcel says nothing went. */
export function moreOf(outcome: ScanOutcome): string | null {
  return outcome.tone === 'red' && outcome.fulfilled === 0 ? 'Nothing was sent.' : null
}
/** The one button names exactly what the tap does; with an order to take out, it says so first. */
export function confirmLabel(outcome: ScanOutcome): string {
  const n = outcome.sends ?? 0, orders = `${n} order${n === 1 ? '' : 's'}`
  return outcome.lines.some(line => line.tone === 'red') ? `Items taken out · send ${orders}` : `Send ${orders}`
}

/** This phone's session so far, from its own rows: no request. */
export function tally(rows: readonly ScanRow[]): { sent: number; look: number; stopped: number } {
  const settled = rows.filter(row => row.state === 'settled' && row.outcome)
  return {
    sent: settled.filter(row => row.outcome!.tone === 'green').length,
    look: settled.filter(row => row.outcome!.tone === 'amber').length,
    stopped: settled.filter(row => row.outcome!.tone === 'red').length,
  }
}
/** A club still waiting for its tap, or sent by its tap and still being checked. */
export const awaitingTap = (row: ScanRow): boolean => !!row.outcome?.confirm

export const clock = (at: number): string => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toLowerCase()
