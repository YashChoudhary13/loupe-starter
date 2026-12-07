import type { ScanOutcome, ScanOutcomeLine, ScanTone } from './scan'
import type { ScanRow } from './scan-rows'

/**
 * How a scan's answer reads on the fulfilment screen (the approved screen draft, `fulfilment-ux/notes.md` section 2).
 * Presentation only: the server's verdict, sentences and tone are shown as they come; this file picks the one big word,
 * the shape beside it, the heading and the button text. Pure, so the look can change without touching a decision.
 */
export type Shape = 'ok' | 'look' | 'stop' | 'wait' | 'dash'

/** The draft's words, one per answer the server can give. */
const WORDS: Record<string, string> = {
  Fulfilled: 'Sent', 'Already fulfilled': 'Already sent', Confirm: 'Confirm', Stop: 'Stop', Changed: 'Stop', 'Not finished': 'Not sure',
  // A D parcel is meant to leave: its big word must not say NOT SENT while its sentence says to send it (lead, 7 Dec).
  'Not a Loupe number': 'Not sent', 'Send as usual': 'Send as usual', 'Order barcode': 'Try again', 'Not a tracking number': 'Try again',
  'No answer': 'Try again', Busy: 'Try again',
}
const TONES: readonly string[] = ['green', 'amber', 'red']
/** The word and the colour a plate shows. An answer this screen does not know (a new title, or a tone outside green,
 * amber and red) shows as STOP in red, never as a calm plate: the packer stops and reads the sentence. */
export function lookOf(outcome: Pick<ScanOutcome, 'title' | 'tone'>): { word: string; tone: ScanTone } {
  if (!TONES.includes(outcome.tone)) return { word: 'Stop', tone: 'red' }
  if (outcome.title === 'Not sent') return { word: outcome.tone === 'red' ? 'Stop' : 'Set aside', tone: outcome.tone } // a refused request, or a club left untapped
  const word = WORDS[outcome.title]
  return word ? { word, tone: outcome.tone } : { word: 'Stop', tone: 'red' }
}
export const wordOf = (outcome: Pick<ScanOutcome, 'title' | 'tone'>): string => lookOf(outcome).word
/** The shape carries the outcome too, so nothing is told by colour alone. */
export const SHAPE: Record<ScanTone, Shape> = { green: 'ok', amber: 'look', red: 'stop' }
/** The plates where a green line can only be an order sent before: nothing is sent on them. */
const SENT_BEFORE: readonly string[] = ['Confirm', 'Stop', 'Changed', 'Already fulfilled']
/** A line's shape: to be sent (a tick), held back with a stopped parcel (a dash), needs a look, out. A green line is an
 * order that leaves with this number: a dash where it can only have been sent before (a club waiting for its tap, a
 * stopped or changed parcel, an already-sent parcel), as in the draft; a tick everywhere else, so a part-sent club shows
 * which order went (review). */
export function lineShape(line: ScanOutcomeLine, outcome: Pick<ScanOutcome, 'title' | 'tone'>): Shape {
  if (line.tone === 'plain') return lookOf(outcome).tone === 'red' ? 'dash' : 'ok'
  if (line.tone === 'green') return SENT_BEFORE.includes(outcome.title) ? 'dash' : 'ok'
  return line.tone === 'amber' ? 'look' : 'stop'
}
/** A club with an order to take out names it in big type before the list, so the order to take out is read before the
 * pinned Send button can be tapped. */
export function takeOutOf(outcome: ScanOutcome): string | null {
  const out = outcome.confirm ? outcome.lines.filter(line => line.tone === 'red').map(line => line.orderName) : []
  return out.length ? `Take out the items of ${out.join(' and ')}, then send.` : null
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
/** 'Not finished': Loupe cannot say for certain what went (a fulfilment may have landed although its answer was lost and
 * the re-read failed). The plate says so and what to do, in the stop colour; a rescan is safe, the server never sends
 * twice. Its own sentence stays below. */
export function unsureOf(outcome: Pick<ScanOutcome, 'title' | 'fulfilled'>): string | null {
  if (outcome.title !== 'Not finished') return null
  return outcome.fulfilled ? 'Not sure every order was sent. Scan it again.' : 'Not sure this was sent. Scan it again.'
}
/** The second, smaller sentence: a stopped parcel says nothing went, only where that is certain: the server stopped before
 * sending anything. Never on 'Not finished'. */
export function moreOf(outcome: ScanOutcome): string | null {
  return lookOf(outcome).tone === 'red' && outcome.fulfilled === 0 && !unsureOf(outcome) ? 'Nothing was sent.' : null
}
/** The one button names exactly what the tap does; with an order to take out, it says so first. */
export function confirmLabel(outcome: ScanOutcome): string {
  const n = outcome.sends ?? 0, orders = `${n} order${n === 1 ? '' : 's'}`
  return outcome.lines.some(line => line.tone === 'red') ? `Items taken out · send ${orders}` : `Send ${orders}`
}

/** This phone's session so far, from its own rows: no request. A parcel whose outcome is not known counts as neither sent
 * nor stopped. */
export function tally(rows: readonly ScanRow[]): { sent: number; look: number; stopped: number } {
  const settled = rows.filter(row => row.state === 'settled' && row.outcome && !unsureOf(row.outcome))
  const tone = (row: ScanRow) => lookOf(row.outcome!).tone
  return {
    sent: settled.filter(row => tone(row) === 'green').length,
    look: settled.filter(row => tone(row) === 'amber').length,
    stopped: settled.filter(row => tone(row) === 'red').length,
  }
}
/** A club still waiting for its tap, or sent by its tap and still being checked. */
export const awaitingTap = (row: ScanRow): boolean => !!row.outcome?.confirm

export const clock = (at: number): string => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toLowerCase()
/** The server's time for this answer, small and muted beside the clock (lead, 7 Dec): "2.1 s". Nothing when the answer
 * carries none (an answer from before this field, or no answer). */
export const serverTime = (outcome: Pick<ScanOutcome, 'ms'>): string | null => (outcome.ms ? `${(outcome.ms.total / 1000).toFixed(1)} s` : null)
