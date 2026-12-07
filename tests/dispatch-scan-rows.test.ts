import { describe, expect, it } from 'vitest'
import { admits, confirming, dismissed, MAX_ROWS, SAME_SCAN_MS, settled, SIGNAL, started, type ScanRow } from '@/lib/dispatch/scan-rows'
import type { ScanOutcome } from '@/lib/dispatch/scan'

const outcome = (changes: Partial<ScanOutcome> = {}): ScanOutcome => ({ tone: 'green', title: 'Fulfilled', say: '', number: 'X1', order: 'Qimati1', lines: [], fulfilled: 1, ...changes })
const sheet = { number: 'X2', lines: [{ orderId: 'gid://shopify/Order/2', kind: 'fulfil' as const }] }

describe('the scan list (D191)', () => {
  it('starts a row per scan at once, newest first, and settles each row on its own answer', () => {
    let rows: ScanRow[] = []
    rows = started(rows, 'a', 'X1'); rows = started(rows, 'b', 'X2')
    expect(rows.map(row => [row.code, row.state])).toEqual([['X2', 'checking'], ['X1', 'checking']])
    rows = settled(rows, 'a', outcome(), 1000)
    expect(rows.map(row => [row.code, row.state])).toEqual([['X2', 'checking'], ['X1', 'settled']])
  })
  it('lets the next parcel in while the last is checked, but not the same parcel twice', () => {
    const rows = started([], 'a', 'X1')
    expect(admits(rows, 'X2', 0)).toBe(true)
    expect(admits(rows, 'X1', 0)).toBe(false)
    const answered = settled(rows, 'a', outcome(), 10_000)
    expect(admits(answered, 'X1', 10_000 + SAME_SCAN_MS - 1)).toBe(false)
    expect(admits(answered, 'X1', 10_000 + SAME_SCAN_MS)).toBe(true)
  })
  it('a confirm tap checks the same row again with what it showed, once', () => {
    let rows = settled(started([], 'a', 'X2'), 'a', outcome({ tone: 'amber', title: 'Confirm', confirm: sheet, sends: 1, fulfilled: 0 }), 0)
    const first = confirming(rows, 'a')
    expect(first.ask).toEqual({ code: 'X2', confirm: sheet }); rows = first.rows
    expect(rows[0].state).toBe('checking')
    expect(confirming(rows, 'a').ask).toBeNull() // a second tap while it is being checked sends nothing
    expect(confirming(settled([], 'x', outcome(), 0), 'x').ask).toBeNull()
  })
  it('"Not now" leaves the parcel unsent and says so', () => {
    const rows = dismissed(settled(started([], 'a', 'X2'), 'a', outcome({ tone: 'amber', title: 'Confirm', confirm: sheet, fulfilled: 0 }), 0), 'a', 5)
    expect(rows[0].outcome).toMatchObject({ tone: 'amber', title: 'Not sent', confirm: undefined })
    expect(confirming(rows, 'a').ask).toBeNull()
  })
  it('keeps the session list short', () => {
    let rows: ScanRow[] = []
    for (let i = 0; i < MAX_ROWS + 5; i++) rows = started(rows, `r${i}`, `X${i}`)
    expect(rows).toHaveLength(MAX_ROWS)
  })
  it('tells every outcome by a sound and a vibration as well as colour and word', () => {
    for (const tone of ['green', 'amber', 'red'] as const) { expect(SIGNAL[tone].buzz.length).toBeGreaterThan(0); expect(SIGNAL[tone].sound).toBeTruthy() }
    expect(new Set(Object.values(SIGNAL).map(s => s.buzz.join()))).toHaveProperty('size', 3)
  })
})
