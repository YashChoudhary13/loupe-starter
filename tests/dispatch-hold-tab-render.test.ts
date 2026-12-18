import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'test' } } }))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ rpc }) }))
import { requestCancel } from '@/lib/flow/cancels'
import { checkHoldList, holdFingerprint, holdList, printHoldList, type HoldSlip, type HoldList as List, type HoldRow } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import { held, order } from './helpers/print-world'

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
  it('D222 counts old labels separately with or without an active stop', () => {
    const old = { section: 'owner' as const, orderName: 'Qimati1', courier: 'DTDC', number: 'X100001', reason: 'Porter', replacement: 'X100002' }
    const html = render({ due: true, list: list({ rows: [old] }) })
    expect(html).toContain('0 held · 1 label check')
    expect(html).toContain('Old labels removed: 1 · Hold list checked')
    expect(html).toContain('Booked again as X100002')
    expect(html).not.toMatch(/All .* set aside|do not give to DTDC|set its parcel aside/)
    const mixed = render({ due: true, late: true, list: list({ rows: [old, { ...old, number: 'X100002', replacement: undefined }] }) })
    expect(mixed).toContain('All 1 set aside · Old labels removed: 1 · Hold list checked')
    expect(mixed).toContain('Not checked by 5:00 pm.')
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

it('keeps a confirmed separate hold out of a stopped CLUB from cancellation through paper, tab and check', async () => {
  vi.stubEnv('OWNER_CANCEL', 'on')
  try {
    const day = '2026-12-07', number = 'X123456', note = 'Pickup'
    const older = held(1), newer = order(2)
    const slip = (n: number): HoldSlip => ({ orderNumber: n, orderId: order(n).id, mark: 'CLUB', heldAt: null,
      strip: { detail: '', how: [], flags: [], heldWith: [], with: [], carrier: 'DTDC' } })
    const carrier = slip(2), partner = slip(1)
    carrier.strip.heldWith = [1]
    carrier.strip.tracking = { number, addressKey: '' }
    const cancel = { order_id: newer.id, order_number: 2, number, note, created_at: newer.createdAt, state: 'due' as const, separate: [] as number[] }
    rpc.mockImplementationOnce(async (_, args) => {
      cancel.separate = args.p_separate
      carrier.strip.ownerCancel = { number, note, at: newer.createdAt }
      carrier.strip.tracking = { number: '', addressKey: '', cancelled: [number] }
      return { data: 'requested' }
    })
    expect(await requestCancel({ orderId: newer.id, orderNumber: 2, number, note, separate: [1], courier: 'DTDC', reason: 'owner', deliberate: true, by: 'agent' })).toBe('requested')
    expect(cancel.separate).toEqual([1])
    let stored: List | null = null
    const deps = {
      load: async () => stored, ownerCancels: async () => [cancel], openOrders: async () => ({ orders: [older, newer], truncated: false }),
      slips: async () => [partner, carrier], record: vi.fn(), markAutoPrinted: async () => false, markChecked: async () => true,
      save: async (_: string, rows: readonly HoldRow[]) => ({ list: stored = list({ day, rows: [...rows], printedAt: null }), made: true }),
      markPrinted: async () => { stored!.printedAt = day + 'T11:01:00Z'; return true },
    }
    const paper = await printHoldList(new Date(day + 'T11:01:00Z'), 'desk', deps)
    expect(paper.rows.map(r => [r.orderName, r.parcel])).toEqual([['Qimati2', undefined], ['Qimati1', undefined]])
    expect(renderHoldList(paper)).toContain('2 held')
    expect(renderHoldList(paper)).not.toContain('in 2&#39;s parcel')
    const tab = render({ day, guarded: true, due: true, list: stored })
    expect(tab).toContain('All 2 set aside · Hold list checked')
    expect(tab).not.toContain('in Qimati2')
    expect(await checkHoldList(day, 'desk', deps, holdFingerprint(paper.rows))).toBe('Hold list checked: 2 orders.')
    expect(deps.record.mock.calls.map(call => call[2].held)).toEqual([2, 2, 2])
    delete carrier.strip.ownerCancel
    expect(holdList(day, [older, newer], [partner, carrier], [cancel])[1].parcel).toBeUndefined()
  } finally { vi.unstubAllEnvs() }
})
