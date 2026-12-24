import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addressKey } from '@/lib/slips/dtdc'
import { order, printWorld, seedRow, T0 } from './helpers/print-world'
import type { SlipBatchRow } from '@/lib/slips/types'

const m = vi.hoisted(() => ({
  loadBatch: vi.fn(), loadRowsByNumbers: vi.fn(), rowsOf: vi.fn(), loadRowByNumber: vi.fn(), waitingOrders: vi.fn(), slipPaper: vi.fn(),
  readOrders: vi.fn(), reportProgress: vi.fn(), setProgress: vi.fn(), record: vi.fn(), recordLeftOut: vi.fn(),
  paperWatchOn: vi.fn(), agentPrintOn: vi.fn(), ackBatch: vi.fn(), closeUnprintable: vi.fn(),
  paperJobs: vi.fn(), confirmLive: vi.fn(),
}))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/authorize', () => ({ actorFor: () => 'desk', requireOperatorForAction: async () => ({}), NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/slip-orders', () => ({ ...m, slipShopifyError: (error: Error) => error.message }))
vi.mock('@/lib/slips/store', () => m)
vi.mock('@/lib/couriers', () => ({ couriers: () => ({ DTDC: {} }), canBook: () => true }))
vi.mock('@/lib/print-relay/client', () => m)
vi.mock('@/lib/slips/agent-store', () => ({ paperJobs: m.paperJobs, clearForPrint: async () => null, stopJobs: async () => true, withAgentJobs: async <T>(batches: T) => batches }))
vi.mock('@/lib/slips/paper-watch', async original => ({
  ...await original<typeof import('@/lib/slips/paper-watch')>(), livePaperDeps: () => ({}), reconcilePaper: async () => ({ alive: true }), confirmLive: m.confirmLive,
}))
import { GET as single } from '@/app/api/slips/order/[number]/route'
import { GET as batch } from '@/app/api/slips/[batch]/route'
import { retryProgress } from '@/lib/slips/progress'
import { confirmPaper } from '@/lib/slips/paper-watch'

const id = '12345678-1234-1234-1234-123456789abc', request = new Request('https://test.invalid/')
const one = () => single(request, { params: Promise.resolve({ number: '1' }) })
const words = 'DTDC booking cancelled (Porter). Do not book.'
const number = 'X1000000001'
const own = order(1)
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('OWNER_CANCEL', 'guard')
  m.waitingOrders.mockResolvedValue(new Set()); m.paperJobs.mockResolvedValue([])
  m.slipPaper.mockResolvedValue('on')
  m.readOrders.mockResolvedValue([own])
  m.reportProgress.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllEnvs())

it.each([[false, true], [true, true], [false, false], [true, false]])('never marks a stopped release In progress (watch %s, frozen %s)', async (watched, frozen) => {
  m.paperWatchOn.mockReturnValue(watched)
  const w = printWorld({ open: [own] })
  seedRow(w, own, { carrier: 'DTDC', ownerCancel: { number, note: 'Porter' }, tracking: { number: '', addressKey: '', cancelled: [number] } })
  const row = w.row(1)
  const stored: SlipBatchRow = { id, printed_at: T0.toISOString(), printed_by: 'pc', acked_at: null, from_number: null, order_count: 1, rows: [],
    pages: [{ id: 'p', order_id: own.id, order_number: 1, kind: 'released', detail: frozen ? { frozen: number } : {}, booked_number: frozen ? null : number, printed_at: T0.toISOString(), printed_mark: 'PACK' }] }
  m.loadBatch.mockResolvedValue(stored)
  m.rowsOf.mockResolvedValue([row])
  m.loadRowByNumber.mockResolvedValue(row)
  const res = await batch(request, { params: Promise.resolve({ batch: id }) })
  expect(res.status).toBe(200)
  expect(await res.text()).toContain(words)
  expect(m.ackBatch).not.toHaveBeenCalled()
  expect(m.closeUnprintable).not.toHaveBeenCalled()
  expect(m.recordLeftOut).not.toHaveBeenCalled()
  if (watched) {
    expect(m.reportProgress).not.toHaveBeenCalled()
    m.slipPaper.mockResolvedValueOnce('not yet')
    expect((await one()).status).toBe(409)
    await confirmPaper(id, 'pc', 'paper', {}, { ...m, load: m.loadBatch, rows: m.rowsOf, claim: async (_, due) => { expect(due).toEqual([]); return true }, clearPending: vi.fn() })
  }
  expect(m.reportProgress).not.toHaveBeenCalled()
  expect(m.setProgress).not.toHaveBeenCalled()
  await retryProgress(id, [{ ...row, progress: 'failed' }], 'desk', { ...m, store: { ...m, rows: m.rowsOf } })
  expect(m.reportProgress).not.toHaveBeenCalled()
  expect(m.setProgress).not.toHaveBeenCalled()
  const copy = await one()
  expect(copy.status).toBe(200)
  const html = await copy.text()
  expect(html).toContain(words)
  expect(html).not.toContain(number)
  m.waitingOrders.mockResolvedValue(new Set([own.id]))
  expect((await one()).status).toBe(409)
})

it.each(['single', 'batch', 'resend'])('checks the chosen label again immediately before rendering a %s reprint', async kind => {
  const w = printWorld({ open: [own] })
  const resent = [{ number, at: T0.toISOString() }]
  seedRow(w, own, { carrier: 'DTDC', tracking: { number, addressKey: addressKey(own), ...(kind === 'resend' ? { resent } : {}) } })
  const row = w.row(1), next = 'X1000000002'
  m.loadRowByNumber.mockResolvedValue(row)
  m.loadBatch.mockResolvedValue({ id, printed_at: T0.toISOString(), printed_by: 'pc', acked_at: T0.toISOString(), rows: [],
    pages: [{ order_id: own.id, kind: kind === 'resend' ? kind : 'slip', detail: {}, booked_number: number }] })
  if (kind !== 'single') m.rowsOf.mockResolvedValueOnce([row])
  const tracking = kind === 'resend' ? { number: 'X1000000003', resent: [...resent, { number: next }] } : { number: next, cancelled: [number] }
  m.rowsOf.mockResolvedValueOnce([{ ...row, strip: { ...row.strip, tracking } }])
  const res = kind === 'single' ? await one() : await batch(request, { params: Promise.resolve({ batch: id }) })
  expect(res.status).toBe(200)
  const html = await res.text()
  expect(html).not.toContain(number)
  expect(html).not.toContain(next)
  expect(html).toContain('Do not send with this slip.')
})

it.each(['single', 'batch'])('checks the carrier before saying Travels with on a %s reprint', async kind => {
  const w = printWorld({ open: [own] })
  seedRow(w, own, { ridesOn: { order: 2, number, courier: 'DTDC' } })
  const row = w.row(1)
  m.loadRowByNumber.mockImplementation(async () => structuredClone(row))
  m.rowsOf.mockResolvedValue([row])
  m.loadBatch.mockImplementation(async () => ({ id, printed_at: T0.toISOString(), acked_at: T0.toISOString(), rows: [structuredClone(row)] }))
  for (const live of ['', 'X1000000002', number]) {
    m.loadRowsByNumbers.mockResolvedValue([{ order_number: 2, strip: { tracking: { number: live } } }])
    const res = kind === 'single' ? await one() : await batch(request, { params: Promise.resolve({ batch: id }) })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(m.loadRowsByNumbers).toHaveBeenCalledWith([2])
    expect(html.includes('Travels with')).toBe(live === number)
    expect(html.includes(number)).toBe(live === number)
    expect(html.includes('Do not send with this slip.')).toBe(live !== number)
  }
})

it.each(['confirmation', 'retry', 'recovery'])('skips a stop committed during the Shopify read for %s', async path => {
  const w = printWorld({ open: [own] })
  seedRow(w, own, {})
  const row = { ...w.row(1), progress: 'failed' as const }
  m.loadBatch.mockResolvedValue({ id, printed_at: T0.toISOString(), printed_by: 'pc', acked_at: null, rows: [],
    pages: [{ order_id: own.id, kind: 'slip', detail: {}, booked_number: null }] })
  m.rowsOf.mockResolvedValue([row])
  m.readOrders.mockImplementation(async () => {
    m.rowsOf.mockResolvedValue([{ ...row, strip: { ...row.strip, ownerCancel: { number, note: 'Porter', parcel: 2 } } }])
    return [own]
  })
  if (path === 'confirmation') {
    await confirmPaper(id, 'pc', 'paper', {}, { ...m, load: m.loadBatch, rows: m.rowsOf, claim: async () => true, clearPending: vi.fn() })
  } else if (path === 'retry') {
    expect(await retryProgress(id, [row], 'desk', { ...m, store: { ...m, rows: m.rowsOf } })).toEqual({ fixed: 0, failed: [] })
  } else {
    const res = await batch(request, { params: Promise.resolve({ batch: id }) })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain(words)
  }
  expect(m.readOrders).toHaveBeenCalledOnce()
  expect(m.rowsOf.mock.invocationCallOrder.at(-1)).toBeGreaterThan(m.readOrders.mock.invocationCallOrder[0])
  expect(m.reportProgress).not.toHaveBeenCalled()
  expect(m.setProgress).not.toHaveBeenCalled()
})

it.each(['batch', 'single'])('refreshes an unnumbered %s row and drops the old mark warning', async kind => {
  const w = printWorld({ open: [own] })
  seedRow(w, own, {})
  const row = { ...w.row(1), progress: 'failed' }
  m.loadBatch.mockResolvedValue({ id, printed_at: T0.toISOString(), acked_at: T0.toISOString(), rows: [row] })
  m.loadRowByNumber.mockResolvedValue(row)
  m.rowsOf.mockResolvedValue([{ ...row, strip: { ...row.strip, ownerCancel: { number, note: 'Porter', parcel: 2 } } }])
  const res = kind === 'single' ? await one() : await batch(request, { params: Promise.resolve({ batch: id }) })
  expect(res.status).toBe(200)
  const html = await res.text()
  expect(html).toContain(words)
  expect(html).not.toContain('mark by hand or use Retry')
})

it('checks again between Shopify fulfilment orders on the same retry', async () => {
  const w = printWorld({ open: [own] })
  seedRow(w, own, {})
  const row = w.row(1)
  m.readOrders.mockResolvedValue([{ ...own, fulfillmentOrders: [...own.fulfillmentOrders, { ...own.fulfillmentOrders[0], id: 'fo2' }] }])
  m.rowsOf.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, strip: { ...row.strip, ownerCancel: { number, note: 'Porter' } } }])
  const result = await retryProgress(id, [{ ...row, progress: 'failed' }], 'desk', { ...m, store: { ...m, rows: m.rowsOf } })
  expect(m.reportProgress).toHaveBeenCalledOnce()
  expect(result).toEqual({ fixed: 0, failed: [] })
  expect(m.setProgress).not.toHaveBeenCalled()
})

it('D239, a batch the office PC printed in part: Print now prints only the slips that did not come out', async () => {
  m.paperWatchOn.mockReturnValue(true)
  const two = order(2), w = printWorld({ open: [own, two] })
  seedRow(w, own, {}); seedRow(w, two, {})
  const rows = [w.row(1), w.row(2)], page = (n: number) => ({ id: `p${n}`, order_id: rows[n - 1]!.order_id, order_number: n, kind: 'slip', detail: {}, booked_number: null, printed_at: T0.toISOString(), printed_mark: 'PACK' })
  m.loadBatch.mockResolvedValue({ id, printed_at: T0.toISOString(), printed_by: 'Loupe auto print', acked_at: null, from_number: null, order_count: 2, rows: [], pages: [page(1), page(2)], paper: { state: 'unchecked', note: '', done: ['j1'] } } as unknown as SlipBatchRow)
  m.rowsOf.mockResolvedValue(rows); m.readOrders.mockResolvedValue([own, two]); m.paperJobs.mockResolvedValue([{ id: 'j1', pages: 1, orders: [1] }])
  const html = await (await batch(request, { params: Promise.resolve({ batch: id }) })).text()
  expect(html).toContain('data-order="Qimati2"'); expect(html).not.toContain('data-order="Qimati1"')
  expect(m.recordLeftOut).not.toHaveBeenCalled() // its paper exists: the confirmation marks it
  // The other slip has a newer page waiting: nothing is left to print, and what came out is on paper.
  m.waitingOrders.mockResolvedValue(new Set([two.id]))
  expect((await batch(request, { params: Promise.resolve({ batch: id }) })).status).toBe(409)
  expect(m.recordLeftOut).toHaveBeenCalledWith(id, [two.id]); expect(m.confirmLive).toHaveBeenCalledWith(id, 'desk', 'slips.paper', expect.anything()); expect(m.closeUnprintable).not.toHaveBeenCalled()
})
