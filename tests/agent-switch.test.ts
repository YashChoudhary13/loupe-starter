import { beforeEach, describe, expect, it, vi } from 'vitest'

/** D239: AUTO_PRINT_VIA. `agent`: the timed job prints, and no door of the ?auto page does, an old open window's either;
 * anything else, or a missing piece, and the Chrome window prints as before. And what Loupe sends the relay, exactly. */
const env = vi.hoisted(() => ({ autoPrintVia: 'chrome', paperWatch: true, printRelayUrl: 'https://print.example.test', printRelayToken: 'token', autoFulfil: 'on', printBufferMin: 0, cronSecret: 'ab'.repeat(32), delhiveryBooking: false }))
const mocks = vi.hoisted(() => ({ printLive: vi.fn(), loadBatch: vi.fn(), reprintBatch: vi.fn(), clearForPrint: vi.fn(), printHoldList: vi.fn(), printCourierCheck: vi.fn(), holdDue: vi.fn(async () => true), checkDue: vi.fn(async () => true), unacked: vi.fn(), screen: { props: null as unknown }, run: vi.fn(async () => ({ via: 'agent' })) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: env }))
vi.mock('@/lib/auth/authorize', () => ({ actorFor: () => 'office', requireOperatorForAction: async () => ({}), currentOperator: async () => ({ role: 'staff', email: 'x' }), requireOperatorWith: async <T>(load: () => Promise<T>) => load(), NotAuthorisedError: class extends Error {} }))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: () => true }))
vi.mock('@/lib/slips/live-print', () => ({ printLive: mocks.printLive }))
vi.mock('@/lib/slips/reprint-batch', () => ({ reprintBatch: mocks.reprintBatch }))
vi.mock('@/lib/slips/agent-store', () => ({ clearForPrint: mocks.clearForPrint, stopJobs: async () => true, withAgentJobs: async <T>(batches: T) => batches }))
vi.mock('@/lib/slips/agent-live', () => ({ liveAgentDeps: () => ({}) }))
vi.mock('@/lib/slips/agent-print', () => ({ runAgentPrint: mocks.run }))
vi.mock('@/lib/slips/store', () => ({ loadBatch: mocks.loadBatch, loadRowByNumber: vi.fn(), firstSlipState: vi.fn(), listBatches: async () => [], printedOrderIds: async () => new Set(), unackedBatches: mocks.unacked, paperBatches: async () => [], savePaper: vi.fn() }))
vi.mock('@/lib/flow/hold-list', async orig => ({ ...(await orig<typeof import('@/lib/flow/hold-list')>()), printHoldList: mocks.printHoldList }))
vi.mock('@/lib/flow/hold-list-store', () => ({ holdListDeps: () => ({}), holdListDueToday: mocks.holdDue }))
vi.mock('@/lib/flow/hold-list-render', () => ({ renderHoldList: () => '<html>', renderCourierCheck: () => '<html>' }))
vi.mock('@/lib/flow/last-check', async orig => ({ ...(await orig<typeof import('@/lib/flow/last-check')>()), printCourierCheck: mocks.printCourierCheck }))
vi.mock('@/lib/flow/last-check-store', () => ({ printCheckDeps: {}, courierCheckDueNow: mocks.checkDue }))
vi.mock('@/lib/flow/morning-store', () => ({ pickupToday: async () => null }))
vi.mock('@/lib/flow/pages', () => ({ duePageCount: async () => 2, givenUp: () => false, openPages: async () => [] }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/shopify/slip-orders', () => ({ listOpenOrders: async () => ({ orders: [], truncated: false }), slipShopifyError: (cause: Error) => cause.message }))
vi.mock('@/app/(shell)/dispatch/print/PickupMark', () => ({ PickupMark: () => null }))
vi.mock('@/components/slips/PrintScreen', () => ({ PrintScreen: (props: unknown) => { mocks.screen.props = props; return null } }))
vi.mock('@/components/dispatch/ParcelActions', () => ({ ParcelActions: () => null }))
import { renderToString } from 'react-dom/server'
import { POST as print } from '@/app/api/slips/route'
import { GET as reprint } from '@/app/api/slips/[batch]/route'
import { POST as holdList } from '@/app/api/slips/hold-list/route'
import { POST as lastCheck } from '@/app/api/slips/last-check/route'
import { POST as cron } from '@/app/api/cron/agent-print/route'
import PrintSlipsPage from '@/app/(shell)/dispatch/print/page'
import { autoWork } from '@/components/slips/printer'
import type { PrintScreenProps } from '@/components/slips/PrintScreen'
import { agentPrintOn, relayAutoPrint, relayCancel, relayRetry, relaySendPdf } from '@/lib/print-relay/client'

const BATCH = '7bd652e5-ca86-42ea-85c1-24017d50dde4'
const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) => new Request(`https://loupe.example.test${path}`, { method: 'POST', body: new URLSearchParams(fields), headers })
const document = { rows: [], orders: [], title: 't', printedBy: 'office', printedAt: '2026-12-24T05:00:00Z', backHref: '' }
const outcome = { printed: 1, batchId: BATCH, left: 0, rows: [], orders: [], printedAt: '2026-12-24T05:00:00Z' }
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(env, { autoPrintVia: 'chrome', paperWatch: true, printRelayUrl: 'https://print.example.test' })
  mocks.printLive.mockResolvedValue(outcome); mocks.reprintBatch.mockResolvedValue({ document }); mocks.clearForPrint.mockResolvedValue(null)
  mocks.printHoldList.mockResolvedValue({ day: '2026-12-24' }); mocks.printCourierCheck.mockResolvedValue({ list: {}, courier: 'DTDC' })
  mocks.loadBatch.mockResolvedValue({ id: BATCH, acked_at: null, handed_count: 0, hands: [], paper: null, rows: [], pages: [] })
  mocks.unacked.mockResolvedValue([{ id: BATCH, order_count: 1, printed_at: '2026-12-24T05:00:00Z', handed_count: 0, hands: [], paper: null, rows: [], pages: [] }])
})
/** The four doors the office PC's page prints through by itself. */
const auto = async () => [await print(form('/api/slips', { from: '' }, { 'x-loupe-auto': '1' })), await reprint(new Request('https://l.test/', { headers: { 'x-loupe-auto': '1' } }), { params: Promise.resolve({ batch: BATCH }) }), await holdList(form('/api/slips/hold-list', { auto: '1' })), await lastCheck(form('/api/slips/last-check', { auto: '1' }))]
const byHand = async () => [await print(form('/api/slips', { from: '' })), await reprint(new Request('https://l.test/'), { params: Promise.resolve({ batch: BATCH }) }), await holdList(form('/api/slips/hold-list', {})), await lastCheck(form('/api/slips/last-check', { courier: 'DTDC' }))]
const page = async () => { renderToString(await PrintSlipsPage({ searchParams: Promise.resolve({ auto: '' }) })); return mocks.screen.props as PrintScreenProps }

describe('AUTO_PRINT_VIA', () => {
  it('is `agent` only with the relay and the paper watch', () => {
    expect(agentPrintOn()).toBe(false)
    env.autoPrintVia = 'agent'; expect(agentPrintOn()).toBe(true)
    env.paperWatch = false; expect(agentPrintOn()).toBe(false)
    env.paperWatch = true; env.printRelayUrl = ''; expect(agentPrintOn()).toBe(false)
  })
  it('agent: an office window left open gets no paper from any door; every button still prints', async () => {
    env.autoPrintVia = 'agent'
    for (const response of await auto()) { expect(response.status).toBe(409); expect(await response.text()).toContain('The office print agent prints new slips now') }
    for (const mock of [mocks.printLive, mocks.reprintBatch, mocks.printHoldList, mocks.printCourierCheck]) expect(mock).not.toHaveBeenCalled()
    expect((await byHand()).map(response => response.status)).toEqual([200, 200, 200, 200])
    expect(mocks.clearForPrint).toHaveBeenCalledWith(expect.objectContaining({ id: BATCH }), true, false)
  })
  it('chrome: every door prints as before', async () => {
    expect((await auto()).map(response => response.status)).toEqual([200, 200, 200, 200])
    expect(mocks.printLive).toHaveBeenCalledWith('office', null, { auto: true, onlyNumber: null })
    expect((await byHand()).map(response => response.status)).toEqual([200, 200, 200, 200])
  })
  it('a batch the agent still has is not printed by hand when it could not be taken back', async () => {
    env.autoPrintVia = 'agent'; mocks.clearForPrint.mockResolvedValue('Not printed again: the slips are at the printer already.')
    const response = await reprint(new Request('https://l.test/'), { params: Promise.resolve({ batch: BATCH }) })
    expect(response.status).toBe(409); expect(mocks.reprintBatch).not.toHaveBeenCalled()
  })
  it('the ?auto page: on agent it has no work of its own and says who prints; on chrome its work is as before', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T05:00:00Z'), toFake: ['Date'] })
    try {
      const work = (props: PrintScreenProps) => autoWork({ auto: props.auto!, error: props.error, truncated: props.truncated, rows: 1, due: props.due!, unacked: props.unacked! })
      const chrome = await page()
      expect(work(chrome)).toEqual({ batches: [BATCH], fresh: true }); expect(chrome.holdDue).toBe(true); expect(chrome.auto!.agent).toBeUndefined()
      env.autoPrintVia = 'agent'
      const agent = await page()
      expect(work(agent)).toBeNull(); expect(agent.auto).toMatchObject({ agent: true, due: false }); expect([agent.holdDue, agent.checkDue]).toEqual([false, false])
    } finally { vi.useRealTimers() }
  })
  it('the minute job: only with the cron secret, and nothing without a relay', async () => {
    const call = (secret: string) => cron(new Request('https://l.test/', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
    expect((await call('wrong')).status).toBe(401); expect(mocks.run).not.toHaveBeenCalled()
    expect(await (await call(env.cronSecret)).json()).toEqual({ ok: true, via: 'agent' })
    env.printRelayUrl = ''; expect(await (await call(env.cronSecret)).json()).toEqual({ ok: true, skipped: 'no print relay set' })
  })
})

describe('what Loupe sends the relay', () => {
  const calls: { url: URL; init: RequestInit }[] = []
  const answer = (body: unknown, status = 200) => { calls.length = 0; vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { calls.push({ url: new URL(url), init }); return Response.json(body, { status }) }) }
  it('a PDF with the exact settings, its own id and its page count', async () => {
    answer({ id: BATCH, pending: true })
    await relaySendPdf({ id: BATCH, filename: 'Qimati slips x.pdf', body: new Uint8Array([1, 2]), pages: 4, uploader: 'Loupe auto print' })
    expect(calls[0]!.url.pathname).toBe('/system/jobs')
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ filename: 'Qimati slips x.pdf', uploader: 'Loupe auto print', printer: 'office', copies: '1', paper: 'A4', orientation: 'auto', fit: 'false', duplex: 'simplex', id: BATCH, expect_pages: '4' })
    answer({ id: 'another' }); await expect(relaySendPdf({ id: BATCH, filename: 'x', body: new Uint8Array(), pages: 1, uploader: 'u' })).rejects.toThrow('another job')
  })
  it('retry and cancel by id; the PC\'s word read, and anything unclear read as not ready', async () => {
    answer({}); await relayRetry(BATCH); await relayCancel(BATCH); expect(calls.map(call => `${call.init.method} ${call.url.pathname}`)).toEqual([`POST /system/jobs/${BATCH}/retry`, `POST /system/jobs/${BATCH}/cancel`])
    const status = { active: true, state: 'idle' as const, message: '', waiting: 0, last_batch: null }
    answer({ word: { on: true, by: 'person', printer: { name: 'Brother', ready: true, message: '' }, paused: false, at: 1 }, age_seconds: 4 })
    expect(await relayAutoPrint(status)).toEqual({ on: true, by: 'person', ready: true, paused: false, age: 4 }); expect(JSON.parse(calls[0]!.init.body as string)).toEqual(status)
    answer({ word: null, age_seconds: null }); expect(await relayAutoPrint(status)).toBeNull()
    answer({ word: { on: 1 }, age_seconds: 4 }); expect(await relayAutoPrint(status)).toEqual({ on: false, by: 'clock', ready: false, paused: true, age: 4 })
  })
})
