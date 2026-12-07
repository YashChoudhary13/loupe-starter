import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/authorize', () => ({ requireOperatorWith: <T,>(load: () => Promise<T>) => load() }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/qc-orders', () => ({ listQcOrders: vi.fn(), qcShopifyError: () => 'QC status unavailable' }))
vi.mock('@/lib/qc/server', () => ({ qcOrderStatuses: vi.fn(), listRecentPasses: vi.fn() }))
vi.mock('@/lib/qc/club', () => ({ loadClubs: vi.fn(async () => new Map([['new', { ids: ['new', 'pass'], numbers: [7831, 7949], customer: 'Buyer' }]])) }))
import Page from '@/app/(shell)/qc/page'
import { listQcOrders } from '@/lib/shopify/qc-orders'
import { listRecentPasses, qcOrderStatuses } from '@/lib/qc/server'
import { loadClubs } from '@/lib/qc/club'

describe('QC order columns', () => {
  it('splits saved passes, shows HOLD box / Ready to ship and shorts, and labels incomplete page counts', async () => {
    const nodes = ['new', 'checking', 'stale', 'held-pass', 'pass'].map(id => ({ id, name: id, createdAt: '2026-10-02T10:00:00Z', updatedAt: '2026-10-02T10:00:00Z', displayFinancialStatus: 'PAID', displayFulfillmentStatus: id === 'held-pass' ? 'ON_HOLD' : 'UNFULFILLED', hold: { state: id === 'held-pass' ? 'held' as const : 'clear' as const, why: [] } }))
    vi.mocked(listQcOrders).mockResolvedValue({ nodes, pageInfo: { hasNextPage: true, endCursor: 'next' } })
    vi.mocked(qcOrderStatuses).mockResolvedValue(Object.fromEntries(nodes.slice(1).map(order => [order.id, { status: order.id.endsWith('pass') ? 'passed' : order.id, checked_at: order.updatedAt, snapshotUpdatedAt: order.updatedAt }])))
    vi.mocked(listRecentPasses).mockResolvedValue([{ orderId: 'held-pass', orderName: 'held-pass', passedAt: nodes[0].updatedAt, passedBy: 'Checker', units: 3, short: 1, sessionStatus: 'passed' }])
    const html = renderToString(await Page({ searchParams: Promise.resolve({}) })).replace(/<!-- -->/g, '')
    const left = html.slice(html.indexOf('aria-labelledby="qc-to-check"'), html.indexOf('aria-labelledby="qc-checked"'))
    const right = html.slice(html.indexOf('aria-labelledby="qc-checked"'), html.indexOf('<details'))
    expect(left).toContain('To check · 3')
    for (const label of ['Not checked', 'In progress', 'Recount needed']) expect(left).toContain(label)
    expect(left).not.toContain('held-pass')
    expect(right).toContain('Checked · 2')
    for (const label of ['held-pass', 'HOLD box', 'Ready to ship', '1 short']) expect(right).toContain(label)
    expect(left).toContain('Club · 7831 + 7949')
    expect(right).not.toContain('Club ·')
    expect(html).toContain('on this page')
    expect(html).toContain('More orders')
    expect(html).not.toMatch(/<details[^>]* open/)
  })
  it('R4.2 and R5.2 on the list: Hold by the one hold rule, Cancelled in red, and a checked order goes to the HOLD box or is not sent (D201)', async () => {
    const node = (id: string, state: 'clear' | 'held' | 'cancelled' | null) => ({ id, name: id, createdAt: '2026-12-07T08:00:00Z', updatedAt: '2026-12-07T08:00:00Z', displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', hold: state ? { state, why: [] } : undefined })
    const nodes = [node('note-held', 'held'), node('refunded', 'cancelled'), node('unread', null), node('passed-held', 'held'), node('passed-refunded', 'cancelled'), node('passed-clear', 'clear'), node('passed-unread', null)]
    vi.mocked(listQcOrders).mockReset().mockResolvedValue({ nodes, pageInfo: { hasNextPage: false, endCursor: null } })
    vi.mocked(qcOrderStatuses).mockResolvedValue(Object.fromEntries(nodes.filter(order => order.id.startsWith('passed')).map(order => [order.id, { status: 'passed', checked_at: order.updatedAt, snapshotUpdatedAt: order.updatedAt }])))
    vi.mocked(listRecentPasses).mockResolvedValue([])
    const html = renderToString(await Page({ searchParams: Promise.resolve({}) })).replace(/<!-- -->/g, '')
    const row = (id: string) => html.slice(html.indexOf(`>${id}<`), html.indexOf('</a>', html.indexOf(`>${id}<`)))
    expect(row('note-held')).toContain('bg-amber px-2.5 py-1 text-[15px] font-semibold text-black">Hold<')
    expect(row('refunded')).toContain('bg-[#b3261e] px-2.5 py-1 text-[15px] font-semibold text-white">Cancelled<')
    expect(row('refunded')).not.toContain('>Hold<')
    expect(row('passed-held')).toContain('HOLD box')
    expect(row('passed-refunded')).toContain('Do not send')
    expect(row('passed-refunded')).not.toContain('Ready to ship')
    expect(row('passed-clear')).toContain('Ready to ship')
    // A row whose hold could not be read says so, and never claims "Ready to ship".
    expect(row('unread')).toContain('Hold not checked')
    expect(row('passed-unread')).toContain('Hold not checked')
    expect(row('passed-unread')).toContain('QC done')
    expect(row('passed-unread')).not.toContain('Ready to ship')
    expect(row('passed-clear')).not.toMatch(/>Hold<|>Cancelled</)
  })
  it('reads the order list, the clubs and the past checks together, not one after another (D171)', async () => {
    let release!: (value: Awaited<ReturnType<typeof listQcOrders>>) => void
    vi.mocked(listQcOrders).mockReturnValue(new Promise(resolve => { release = resolve }))
    vi.mocked(qcOrderStatuses).mockResolvedValue({})
    vi.mocked(listRecentPasses).mockClear().mockResolvedValue([])
    vi.mocked(loadClubs).mockClear()
    const page = Page({ searchParams: Promise.resolve({}) })
    await new Promise(resolve => setTimeout(resolve, 0))
    // Shopify has not answered the order list yet, and the two other reads are already out.
    expect(loadClubs).toHaveBeenCalledTimes(1); expect(listRecentPasses).toHaveBeenCalledTimes(1)
    release({ nodes: [], pageInfo: { hasNextPage: false, endCursor: null } })
    expect(renderToString(await page).replace(/<!-- -->/g, '')).toContain('To check · 0')
  })
  it('opens the order itself when the search is a slip scan with exactly that one order, and lists otherwise (D180)', async () => {
    const node = (id: string, name: string) => ({ id: `gid://shopify/Order/${id}`, name, createdAt: '2026-10-02T10:00:00Z', updatedAt: '2026-10-02T10:00:00Z', displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', hold: { state: 'clear' as const, why: [] } })
    const found = (...nodes: ReturnType<typeof node>[]) => vi.mocked(listQcOrders).mockReset().mockResolvedValue({ nodes, pageInfo: { hasNextPage: false, endCursor: null } })
    vi.mocked(qcOrderStatuses).mockResolvedValue({}); vi.mocked(listRecentPasses).mockResolvedValue([])
    found(node('42', 'Qimati8796'))
    await expect(Page({ searchParams: Promise.resolve({ q: 'qimati8796' }) })).rejects.toMatchObject({ digest: expect.stringContaining('/qc/42') })
    found(node('42', 'Qimati8796'), node('43', 'Qimati87960'))
    expect(renderToString(await Page({ searchParams: Promise.resolve({ q: 'Qimati8796' }) }))).toContain('Qimati87960')
    found()
    expect(renderToString(await Page({ searchParams: Promise.resolve({ q: 'Qimati8796' }) })).replace(/<!-- -->/g, '')).toContain('To check · 0')
    found(node('42', 'Qimati8796'))
    expect(renderToString(await Page({ searchParams: Promise.resolve({ q: '8796' }) }))).toContain('Qimati8796')
  })
})
