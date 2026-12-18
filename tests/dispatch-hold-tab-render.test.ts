import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { checkHoldList, holdFingerprint, printHoldList, type HoldList as List, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'

const view = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('@/app/(shell)/dispatch/hold-list-actions', () => ({ markHoldListCheckedAction: vi.fn() }))
vi.mock('@/components/dispatch/useView', () => ({ useView: () => ({ data: view.data, error: '', loading: false, reload: () => {} }) }))
import { holdDue, HoldList, holdState } from '@/components/dispatch/HoldList'

/** Invented order numbers only. */
const list = (changes: Partial<List> = {}): List => ({ id: 'l1', day: '2026-12-08', printedAt: '2026-12-08T11:02:00Z', printedBy: 'desk@example.test', autoPrintedAt: null, checkedAt: null, checkedBy: null,
  rows: [{ orderName: 'Qimati9501', courier: 'D', reason: 'Hold', section: 'window' }, { orderName: 'Qimati9502', courier: 'X', reason: 'Hold', section: 'older', parcel: 9503 }], ...changes })
const render = (data: unknown) => { view.data = { owner: false, day: '2026-12-08', ...(data as object) }; return renderToString(createElement(HoldList, { shown: true, onDue: () => {} })).replace(/<!-- -->/g, '') }

describe('the Hold list tab (D196, R4.7, R4.8)', () => {
  it('D222: the cancelled label and owner reason have their own section and count towards the same check', () => {
    const html = render({ due: true, list: list({ rows: [{ section: 'owner', orderName: 'Qimati10377', courier: 'DTDC', number: 'X1000010377', reason: 'Porter & pickup' }] }) })
    expect(html).toMatch(/DTDC booking cancelled: do not give to DTDC.*Qimati10377.*X1000010377 · Porter &amp; pickup/)
    expect(html).toContain('All 1 set aside · Hold list checked')
  })
  it('says where the day is, and lets the button be pressed only on a printed list not yet checked', () => {
    expect(holdState({ list: null, due: false, late: false })).toMatchObject({ tone: 'wait', press: false })
    expect(holdState({ list: list({ printedAt: null }), due: true, late: false })).toMatchObject({ tone: 'look', press: false, print: true })
    expect(holdState({ list: list(), due: true, late: false })).toMatchObject({ tone: 'look', press: true, say: expect.stringContaining('Due by 5:00 pm.') })
    expect(holdState({ list: list(), due: true, late: true })).toMatchObject({ tone: 'stop', press: true, say: expect.stringContaining('Not checked by 5:00 pm.') })
    expect(holdState({ list: list({ checkedAt: '2026-12-08T11:11:00Z', checkedBy: 'desk@example.test' }), due: true, late: true })).toMatchObject({ tone: 'ok', press: false, say: 'Checked by desk@example.test at 4:41 pm.' })
    expect(holdState({ list: list({ rows: [] }), due: true, late: false })).toMatchObject({ tone: 'ok', press: false, print: false })
  })
  it('shows the red mark from 4:30 pm until a list with orders is checked', () => {
    expect(holdDue({ list: null, due: false })).toBe(false)
    expect(holdDue({ list: null, due: true })).toBe(true)
    expect(holdDue({ list: list(), due: true })).toBe(true)
    expect(holdDue({ list: list({ checkedAt: '2026-12-08T11:11:00Z' }), due: true })).toBe(false)
    expect(holdDue({ list: list({ rows: [] }), due: true })).toBe(false)
  })
  it('lists the orders by the paper\'s sections, and the one button names the count', () => {
    const html = render({ list: list(), due: true, late: false })
    expect(html).toMatch(/Today&#x27;s orders on hold · 1[\s\S]*Qimati9501[\s\S]*Older orders put on hold today · 1[\s\S]*Qimati9502[\s\S]*in Qimati9503&#x27;s parcel/)
    expect(html).toMatch(/<button type="button"[^>]*>All 2 set aside · Hold list checked<\/button>/)
    expect(html).toContain('action="/api/slips/hold-list"')
    expect(render({ list: list({ printedAt: null }), due: true, late: false })).toMatch(/<button type="button" disabled=""[^>]*>All 2 set aside/)
  })
})

it.each(['guard', 'on', undefined])('counts ordinary shared holds on paper, tab and confirmation with OWNER_CANCEL=%s', async mode => {
  vi.stubEnv('OWNER_CANCEL', mode)
  try {
    const rows: HoldRow[] = [...list().rows, { orderName: 'Qimati9503', section: 'window', courier: 'X', reason: 'Hold' }]
    const day = list().day, held = mode ? 2 : 3
    const deps = {
      load: async () => list({ rows }), markPrinted: async () => false, markChecked: async () => true, record: vi.fn(),
      save: vi.fn(), openOrders: vi.fn(), slips: vi.fn(), markAutoPrinted: vi.fn(),
    }
    const paper = await printHoldList(new Date(day + 'T11:03:00Z'), 'desk', deps)
    expect(renderHoldList(paper)).toContain(`${held} held`)
    expect(render({ list: paper, due: true, guarded: !!mode })).toContain(`All ${held} set aside · Hold list checked`)
    expect(await checkHoldList(day, 'desk', deps, mode ? holdFingerprint(rows) : undefined))
      .toBe(mode ? 'Hold list checked: 2 parcels.' : 'Hold list checked: 3 orders.')
    expect(deps.record.mock.calls.map(call => call[2].held)).toEqual([held, held])
  } finally { vi.unstubAllEnvs() }
})

it('keeps a warning-only list printable and never offers a stale check', () => {
  const warning = 'Cancelled DTDC bookings could not be read. Ask the owner before giving any parcel to DTDC.'
  const data = { list: list({ ownerUnread: true, rows: [] }), due: true, guarded: true }
  const html = render(data)
  expect(holdDue(data)).toBe(true)
  expect(html.split(warning)).toHaveLength(2)
  expect(html).toContain('action="/api/slips/hold-list"')
  expect(html).not.toMatch(/Nothing to print|All 0 set aside/)
})

it('shows the owner instruction first, followed by each member warning on one row', () => {
  const warnings = ['Qimati1: on hold', 'Qimati2: not fully paid', 'Qimati3: cancelled in Shopify, take its pieces out', 'Qimati4: already fulfilled']
  const row: HoldRow = { section: 'owner', orderName: 'Qimati1', courier: 'DTDC', number: 'X123456', members: [1, 2, 3, 4], reason: 'Porter', warnings }
  for (const pickedUp of [false, true]) {
    const html = render({ due: true, guarded: true, list: list({ rows: [{ ...row, pickedUp }] }) })
    expect(html.match(/<li /g)).toHaveLength(1)
    const first = pickedUp ? 'Qimati1: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.' : 'X123456 · Porter'
    expect(html).toContain(first)
    for (const warning of warnings) expect(html.indexOf(warning)).toBeGreaterThan(html.indexOf(first))
    expect(html.includes('DTDC booking cancelled')).toBe(!pickedUp)
  }
})
