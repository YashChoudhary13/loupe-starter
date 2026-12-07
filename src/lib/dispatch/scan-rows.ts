import type { ScanOutcome, ScanTone } from './scan'

/**
 * The scan list's state (D191), apart from any markup: each scan is its own row at once, checked on the server side by
 * side with the others, and settles to green, amber or red. Pure, so the screen's look can change without touching it.
 */
export interface ScanRow {
  id: string; code: string
  /** checking: waiting for the server (a new scan or a confirm tap) · settled: `outcome` is the answer. */
  state: 'checking' | 'settled'
  outcome: ScanOutcome | null
  /** When the last answer came, for the same-parcel rule. */
  answeredAt: number | null
  /** How many reads of this code the same-parcel rule folded into this row (shown as "read ×2"; sent once). */
  reads?: number
}
/** The same code again within this long after its answer is the same parcel scanned twice; it is ignored. */
export const SAME_SCAN_MS = 2500
export const MAX_ROWS = 30

/** A club waiting for its tap (review, 7 Dec): its number read again folds into it, never a second waiting row. */
const waiting = (row: ScanRow) => row.state === 'settled' && !!row.outcome?.confirm
/** A code starts a new row unless the same code is still being checked, was answered a moment ago, or is a club still
 * waiting for its tap. */
export function admits(rows: readonly ScanRow[], code: string, now: number): boolean {
  return !rows.some(row => row.code === code && (row.state === 'checking' || waiting(row) || (row.answeredAt !== null && now - row.answeredAt < SAME_SCAN_MS)))
}
export const started = (rows: readonly ScanRow[], id: string, code: string): ScanRow[] => [{ id, code, state: 'checking' as const, outcome: null, answeredAt: null, reads: 1 }, ...rows].slice(0, MAX_ROWS)
/** A read the same-parcel rule did not take is counted on the row it belongs to, so the screen can say "read ×2". */
export function repeated(rows: readonly ScanRow[], code: string): ScanRow[] {
  const at = rows.findIndex(row => row.code === code)
  return at === -1 ? [...rows] : rows.map((row, i) => (i === at ? { ...row, reads: (row.reads ?? 1) + 1 } : row))
}
/** A parcel that went (or was already sent) leaves no other row of its number waiting for a tap: those read ALREADY SENT. */
const SENT: readonly string[] = ['Fulfilled', 'Already fulfilled']
export const settled = (rows: readonly ScanRow[], id: string, outcome: ScanOutcome, now: number): ScanRow[] => {
  const code = rows.find(row => row.id === id)?.code
  return rows.map(row => {
    if (row.id === id) return { ...row, state: 'settled' as const, outcome, answeredAt: now }
    if (row.code === code && waiting(row) && SENT.includes(outcome.title)) return { ...row, answeredAt: now, outcome: { ...row.outcome!, tone: 'green' as const, title: 'Already fulfilled', say: `Nothing left to fulfil for ${row.outcome!.number}.`, confirm: undefined, sends: undefined } }
    return row
  })
}
/** One deliberate tap on a row that asks for it; the row checks again with what it showed. */
export function confirming(rows: readonly ScanRow[], id: string): { rows: ScanRow[]; ask: { code: string; confirm: NonNullable<ScanOutcome['confirm']> } | null } {
  const row = rows.find(item => item.id === id)
  if (!row || row.state !== 'settled' || !row.outcome?.confirm) return { rows: [...rows], ask: null }
  return { rows: rows.map(item => (item.id === id ? { ...item, state: 'checking' as const } : item)), ask: { code: row.code, confirm: row.outcome.confirm } }
}
export function dismissed(rows: readonly ScanRow[], id: string, now: number): ScanRow[] {
  return rows.map(row => (row.id === id && row.state === 'settled' && row.outcome?.confirm ? { ...row, answeredAt: now, outcome: { ...row.outcome, tone: 'amber' as const, title: 'Not sent', say: 'Not confirmed. Nothing was fulfilled.', confirm: undefined } } : row))
}

/** How long a row may say "Checking" before it says the network is slow, and before it gives up on the answer. */
export const SLOW_MS = 2000
export const GIVE_UP_MS = 20_000
/** What the screen says when the server's answer never came: a rescan is safe, Loupe never fulfils twice. */
export const noAnswer = (number: string): ScanOutcome => ({ tone: 'amber', title: 'No answer', number, order: null, lines: [], fulfilled: 0,
  say: 'No answer from Loupe yet. Keep this parcel aside and scan it again: Loupe checks Shopify first and never fulfils an order twice.' })
/** A refusal of the request itself (signed out, wrong page): nothing was read or sent. */
export const refused = (number: string, message: string): ScanOutcome => ({ tone: 'red', title: 'Not sent', number, order: null, lines: [], fulfilled: 0, say: `${message} Nothing was sent.` })

/** Every outcome is told four ways at once: colour, a word, a sound and a vibration (the screen draft's table). A confirm
 * is amber. A club sent after its tap rings `CLUB_SENT` instead of green. */
export const SIGNAL: Record<ScanTone, { buzz: number[]; sound: 'passed' | 'reject' | 'accept' | 'look' }> = {
  green: { buzz: [60], sound: 'accept' }, amber: { buzz: [150, 100, 150], sound: 'look' }, red: { buzz: [400, 150, 400], sound: 'reject' },
}
export const CLUB_SENT = { buzz: [60, 40, 60, 40, 120], sound: 'passed' as const }
/** The 15 ms tick when a code is read, before any answer. */
export const READ_TICK = 15
