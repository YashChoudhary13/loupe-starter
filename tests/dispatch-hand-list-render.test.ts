import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { HandRow } from '@/lib/flow/summary'
const view = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('@/app/(shell)/dispatch/by-hand-actions', () => ({ fulfilByHandAction: vi.fn() }))
vi.mock('@/app/(shell)/dispatch/typed-actions', () => ({ fulfilTypedAction: vi.fn() }))
vi.mock('@/components/dispatch/useView', () => ({ useView: () => ({ data: view.data, error: '', loading: false, reload: () => {} }) }))
import { HandList, Row } from '@/components/dispatch/HandList'

/** Invented order numbers only. */
const hand = (n: number, courier: HandRow['courier'], ageDays: number, changes: Partial<HandRow> = {}): HandRow =>
  ({ orderId: `gid://shopify/Order/${n}`, orderName: `Qimati${n}`, courier, windowDay: '2026-12-07', ageDays, travelsWith: [], waiting: [], held: [], cancelled: [], inProgress: true, byHand: courier === 'D tracking', ...changes })
const clean = (html: string) => html.replace(/<!-- -->/g, '')
const list = (rows: HandRow[]) => { view.data = { owner: false, rows, used: {} }; return clean(renderToString(createElement(HandList, { shown: true, list: createElement('p', null, 'FOOT'), onCount: () => {} }))) }
const row = (r: HandRow, used: Record<string, string[]> = {}) => clean(renderToString(createElement(Row, { row: r, used, onDone: () => {} })))

describe('the Hand list tab (D196, R6.4)', () => {
  it('omits DTDC only from the replacement courier picker', () => {
    expect(row(hand(9601, 'Replacement', 1))).not.toContain('>DTDC</option>')
    expect(row(hand(9601, 'Replacement', 1))).toContain('>Delhivery</option>')
    expect(row(hand(9601, 'International', 1))).toContain('>DTDC</option>')
  })
  it('lists yesterday\'s parcels and older by courier, with their age; today\'s join tomorrow', () => {
    const html = list([hand(9601, 'Tirupati', 3), hand(9602, 'D tracking', 1), hand(9603, 'D tracking', 2), hand(9604, 'D tracking', 0)])
    expect(html).toMatch(/D tracking · DTDC[\s\S]*Qimati9602[\s\S]*Qimati9603[\s\S]*Tirupati[\s\S]*Qimati9601/)
    expect(html).not.toContain('Qimati9604')
    expect(html).toContain('1 parcel of today join this list tomorrow.')
    expect(html).toMatch(/Yesterday[\s\S]*2 days[\s\S]*3 days/)
    expect(html).toMatch(/<details[^>]*><summary[^>]*>All In progress orders<\/summary><p>FOOT<\/p><\/details>/)
  })
  it('says when nothing waits', () => { expect(list([])).toContain('All done. Nothing waits for a number.') })
  it('opens a row to its number field, Fulfil disabled until the number can be sent, and By hand only on a D row', () => {
    const d = row(hand(9611, 'D tracking', 1, { travelsWith: ['Qimati9612'], cancelled: ['Qimati9613'] }))
    expect(d).toContain('Number for Qimati9611')
    expect(d).toContain('D and 10 digits, for example D1234567890.')
    expect(d).toMatch(/<button type="button" disabled=""[^>]*>Fulfil Qimati9611 and 1 more<\/button>/)
    expect(d).toContain('Given by hand, no number')
    expect(d).toContain('Qimati9612 goes with it, on the same number.')
    expect(d).toContain('Qimati9613 is cancelled. Take its items out of this parcel.')
    expect(row(hand(9614, 'Tirupati', 1))).not.toContain('Given by hand')
  })
  it('lets International choose its courier, preset India Post (lead, ruling 3)', () => {
    const html = row(hand(9621, 'International', 1))
    expect(html).toMatch(/<select[^>]*>[\s\S]*<option selected="">India Post<\/option>/)
    expect(row(hand(9622, 'Tirupati', 1))).not.toContain('<select')
    expect(row(hand(9623, 'Replacement', 1))).toMatch(/<select.*Delhivery.*Tirupati Courier/)
  })
  it('refuses a row that is not In progress, with what to do', () => {
    expect(row(hand(9631, 'D tracking', 1, { inProgress: false }))).toContain('Qimati9631 is not In progress in Shopify. Retry its In progress mark on Print slips, or ask the owner; then fulfil it here.')
  })
})
