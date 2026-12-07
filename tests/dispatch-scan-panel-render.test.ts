import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ScanOutcome } from '@/lib/dispatch/scan'
import type { ScanRow } from '@/lib/dispatch/scan-rows'
const state = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/components/dispatch/useScanRows', () => ({ useScanRows: () => ({ rows: state.rows, scan: () => {}, confirm: () => {}, dismiss: () => {} }) }))
import { ScanPanel } from '@/components/dispatch/ScanPanel'

const row = (id: string, outcome: Partial<ScanOutcome>): ScanRow => ({ id, code: outcome.number ?? 'X1', state: 'settled', answeredAt: 1, reads: 1,
  outcome: { tone: 'green', title: 'Fulfilled', say: '', number: 'X40000731901', order: '#7319', lines: [], fulfilled: 0, ...outcome } as ScanOutcome })
const club = (id: string, number: string): ScanRow => row(id, { tone: 'amber', title: 'Confirm', number, sends: 1, confirm: { number, lines: [] }, say: 'Read each order, then fulfil 1 order with X.',
  lines: [{ orderName: '#7319', tone: 'plain', say: '#7319 will be fulfilled with this number.' }, { orderName: '#7315', tone: 'red', say: '#7315 is cancelled. Take its items out of the parcel.' }] })
const render = (rows: ScanRow[]) => { state.rows = rows; return renderToString(createElement(ScanPanel)).replace(/<!-- -->/g, '') }

describe('the scan panel (D191 look)', () => {
  it('names the order to take out before the pinned button of a club', () => {
    const html = render([club('a', 'X40000731901')])
    expect(html).toMatch(/Take out the items of #7315, then send\.[\s\S]*#7315 is cancelled[\s\S]*Items taken out · send 1 order/)
  })
  it('shows a waiting club\'s whole number on its bar, never cut', () => {
    const html = render([row('n', { tone: 'amber', title: 'Not a Loupe number', number: 'X71234598810', order: null }), club('a', 'X40000731901'), club('b', 'X40000731988')])
    expect(html.match(/Waiting for your tap/g)).toHaveLength(2)
    expect(html).toContain('X40000731901'); expect(html).toContain('X40000731988'); expect(html).not.toMatch(/class="[^"]*truncate[^"]*"[^>]*>[^<]*X400007319/)
  })
  it('shows an answer it does not know as a red STOP', () => {
    const html = render([row('u', { tone: 'amber', title: 'Hold list open', say: 'Something new.' })])
    expect(html).toContain('aria-label="Stop: #7319"'); expect(html).toContain('bg-[#b3261e]')
  })
})
