import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/(shell)/dispatch/actions', () => ({ stageTrackingAction: vi.fn(), groupOrderAction: vi.fn(), ungroupOrderAction: vi.fn(), discardParcelAction: vi.fn(), pushParcelAction: vi.fn() }))
import { DispatchScreen, type DispatchScreenProps } from '@/components/dispatch/DispatchScreen'

const order = (n: number) => ({ id: `gid://shopify/Order/${n}`, name: `Qimati${n}`, createdAt: `2026-09-2${n}T05:00:00Z`, customer: `Customer ${n}`, addressKey: 'aaaa' })
const item = (n: number, position: number, status = 'staged') => ({ id: `r${n}`, parcel_id: 'p1', order_id: `gid://shopify/Order/${n}`, order_name: `Qimati${n}`, position, status, fulfillment_id: status === 'fulfilled' ? 'f1' : null, error: null, push_started_at: null, finished_at: null })
const props = (changes: Partial<DispatchScreenProps> = {}): DispatchScreenProps => ({
  orders: [order(1), order(2), order(3)], qcPassed: { 'gid://shopify/Order/1': true }, truncated: false, ordersLoaded: true,
  open: [{ id: 'p1', tracking_number: 'X1234567', carrier: 'DTDC', carrier_source: 'auto', staged_by: 'op', staged_at: '2026-09-21T05:00:00Z', pushed_by: null, pushed_at: null, orders: [item(1, 0), item(2, 1)] as never }],
  recent: [{ id: 'p0', tracking_number: '884512209', carrier: 'Tirupati Courier', carrier_source: 'auto', staged_by: 'op', staged_at: '2026-09-20T05:00:00Z', pushed_by: 'owner@example.test', pushed_at: '2026-09-20T09:00:00Z', orders: [item(7, 0, 'fulfilled')] as never }],
  ...changes,
})
const render = (p: DispatchScreenProps) => renderToString(createElement(DispatchScreen, p)).replace(/<!-- -->/g, '')

describe('Dispatch screen', () => {
  it('shows staged parcels with their added order, QC badges and the push count', () => {
    const html = render(props())
    expect(html).toContain('Qimati1'); expect(html).toContain('value="X1234567"')
    expect(html).toMatch(/same parcel[\s\S]*Qimati2|Qimati2[\s\S]*same parcel/)
    expect(html).toContain('aria-label="QC checked"'); expect(html).toContain('aria-label="QC not checked"')
    expect(html).toContain('Push 0 parcels'); expect(html).toContain('Select all staged (1)')
    expect(html).toContain('<option value="DTDC" selected="">DTDC</option>')
  })
  it.each([1, 2])('D222 protects the whole staged parcel when order %i is stopped, including grouping shortcuts', n => {
    const stop = `Qimati${n}: DTDC booking cancelled (Porter). Ask the owner.`
    const p = props({ stops: { [order(n).id]: stop } })
    p.open.push({ ...p.open[0], id: 'other', orders: [item(3, 0)] as never })
    const html = render(p)
    expect(html).toContain(stop)
    expect(html).toContain('Clear X1234567')
    expect(html).toContain('Discard staged parcel')
    expect(html).toContain('Ungroup Qimati2')
    expect(html).toContain('Select all staged (1)')
    expect(html).not.toMatch(/(?:Tracking number for|Carrier for|Select|parcel of) Qimati[12]|Group them into one parcel/)
    expect(html).toContain('Tracking number for Qimati3')
  })
  it('D222 shows the stop without any entry control even before staging', () => {
    const html = render(props({ stops: { [order(3).id]: 'Qimati3: DTDC booking cancelled (Porter). Ask the owner.' } }))
    expect(html).toContain('Qimati3: DTDC booking cancelled (Porter). Ask the owner.')
    expect(html).not.toMatch(/(?:Tracking number for|Carrier for|Select|parcel of) Qimati3/)
  })
  it('puts the scan field above the list (D191)', () => {
    const html = render(props())
    expect(html).toMatch(/Scan a parcel[\s\S]*aria-label="Tracking number"[\s\S]*Use phone camera instead[\s\S]*In progress · /)
    expect(html).not.toMatch(/fulfilment order/i)
  })
  it('lists the last 30 days of pushes', () => { const html = render(props()); expect(html).toContain('Qimati7'); expect(html).toContain('Tirupati Courier 884512209'); expect(html).toContain('owner@example.test') })
  it('says when Shopify access is missing or the list was cut short', () => {
    expect(render(props({ orders: [], open: [], error: 'Loupe cannot read or fulfil orders yet.' }))).toContain('role="alert"')
    expect(render(props({ truncated: true }))).toContain('more than 300 open orders')
  })
  it('offers a way out for staged work whose order left the list', () => { expect(render(props({ orders: [] }))).toContain('no longer In progress') })
  it('freezes the fields of a pushed parcel but still offers its remaining order for a retry or a discard', () => {
    const html = render(props({ orders: [order(2)], open: [{ id: 'p1', tracking_number: 'X1234567', carrier: 'DTDC', carrier_source: 'auto', staged_by: 'op', staged_at: '2026-09-21T05:00:00Z', pushed_by: 'owner@example.test', pushed_at: '2026-09-21T06:00:00Z', orders: [item(1, 0, 'fulfilled'), item(2, 1, 'failed')] as never }] }))
    expect(html).toMatch(/<input[^>]*aria-label="Tracking number for Qimati2"[^>]*disabled=""/)
    expect(html).toMatch(/<select[^>]*aria-label="Carrier for Qimati2"[^>]*disabled=""/)
    expect(html).toMatch(/<button[^>]*aria-label="Add another order to the parcel of Qimati2"[^>]*disabled=""/)
    expect(html).toMatch(/<input[^>]*aria-label="Select Qimati2"(?![^>]*disabled)[^>]*>/)
    expect(html).toContain('Discard the remaining order')
  })
  describe('F3: a row without a number always shows one way out', () => {
    const open = (tracking: string | null, orders: unknown[], pushed = false): DispatchScreenProps['open'] => [{ id: 'p1', tracking_number: tracking, carrier: tracking ? 'DTDC' as const : null, carrier_source: 'manual' as const, staged_by: 'op', staged_at: '2026-09-21T05:00:00Z', pushed_by: pushed ? 'owner@example.test' : null, pushed_at: pushed ? '2026-09-21T06:00:00Z' : null, orders: orders as never }]
    it('a refused row whose number was emptied, and a courier picked with no number: "Remove this row"', () => {
      expect(render(props({ open: open(null, [{ ...item(1, 0, 'failed'), error: 'Refused.' }]) }))).toContain('No tracking number yet. <button type="button" class="underline">Remove this row</button>')
      expect(render(props({ open: open(null, [item(1, 0)]) }))).toContain('Remove this row')
    })
    it('an order no longer In progress: "Remove this row" without a number, "Discard this staged number" with one, never both', () => {
      const without = render(props({ orders: [], open: open(null, [item(1, 0)]) }))
      expect(without).toContain('no longer In progress in Shopify. <button type="button" class="underline">Remove this row</button>'); expect(without).not.toContain('Discard this staged number')
      expect(without.match(/Remove this row/g)).toHaveLength(1)
      const withNumber = render(props({ orders: [], open: open('X1234567', [item(1, 0)]) }))
      expect(withNumber).toContain('no longer In progress in Shopify. <button type="button" class="underline">Discard this staged number</button>'); expect(withNumber).not.toContain('Remove this row')
    })
    it('a grouped card without a number shows it once', () => {
      expect(render(props({ open: open(null, [item(1, 0), item(2, 1)]) })).match(/Remove this row/g)).toHaveLength(1)
    })
    it('absent on a row with a number, on a pushed parcel and while an order is pushing', () => {
      expect(render(props())).not.toContain('Remove this row')
      expect(render(props({ orders: [order(2)], open: open(null, [item(1, 0, 'fulfilled'), item(2, 1, 'failed')], true) }))).not.toContain('Remove this row')
      expect(render(props({ open: open(null, [item(1, 0, 'pushing')]) }))).not.toContain('Remove this row')
      expect(render(props({ open: open(null, [item(1, 0), item(2, 1, 'pushing')]) }))).not.toContain('Remove this row')
    })
  })
  it('does not invite a discard while the Shopify order list itself failed to load', () => {
    const html = render(props({ orders: [], ordersLoaded: false }))
    expect(html).not.toContain('no longer In progress'); expect(html).not.toContain('Discard')
  })
})
