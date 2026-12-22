import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTOR, PHOTO_ACTOR, type AutoDeps, type AutoMode, type AutoState } from '@/lib/dispatch/auto'
import { dayReport, sendDayReport, trialOf, type DayEvent, type ReportDeps } from '@/lib/dispatch/auto-report'
import { JOBS } from '../scripts/lib/cron-jobs'

// D217: the day report (pure text, then its sending once a day) and the two cron routes behind AUTO_FULFIL.
const SECRET = 'c'.repeat(40)
const mocks = vi.hoisted(() => ({ mode: 'off' as AutoMode, auto: vi.fn(), report: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { cronSecret: 'c'.repeat(40), get autoFulfil() { return mocks.mode } } }))
vi.mock('@/lib/dispatch/auto-store', () => ({ autoDeps: (mode: AutoMode) => mocks.auto(mode), reportDeps: (mode: AutoMode) => mocks.report(mode) }))
import { POST as AUTO } from '@/app/api/cron/auto-fulfil/route'
import { POST as REPORT } from '@/app/api/cron/day-report/route'

const NOW = new Date('2026-12-07T15:35:00Z') // 21:05 IST
const events: DayEvent[] = [
  { event: 'dispatch.pushed', actor: ACTOR, detail: { carrier: 'DTDC', orders: [{ order: 'Qimati1', kind: 'fulfil', status: 'fulfilled' }, { order: 'Qimati2', kind: 'fulfil', status: 'fulfilled' }] } },
  { event: 'dispatch.pushed', actor: ACTOR, detail: { carrier: 'DTDC', orders: [{ order: 'Qimati3', kind: 'already', status: 'fulfilled' }] } },
  { event: 'dispatch.failed', actor: ACTOR, detail: { carrier: 'Delhivery', orders: [{ order: 'Qimati4', kind: 'fulfil', status: 'fulfilled' }, { order: 'Qimati5', kind: 'fulfil', status: 'failed' }] } },
  { event: 'dispatch.pushed', actor: PHOTO_ACTOR, detail: { carrier: 'DTDC', orders: [{ order: 'Qimati6', status: 'fulfilled' }] } },
  { event: 'dispatch.pushed', actor: 'desk@example.test', detail: { carrier: 'Tirupati Courier', orders: [{ order: 'Qimati7', status: 'fulfilled' }] } },
  { event: 'dispatch.by_hand', actor: 'desk@example.test', detail: { order: 'Qimati8', orders: [{ order: 'Qimati8', outcome: 'fulfilled' }, { order: 'Qimati9', outcome: 'refused' }] } },
  { event: 'dispatch.pushed', actor: 'desk@example.test', detail: { carrier: 'DTDC', orders: [{ order: 'Qimati10', kind: 'fulfil', status: 'fulfilled' }] } },
]
const entry = (courier: 'DTDC' | 'Delhivery', decision: string, booked: string, orders = [11]) => ({ courier, decision, booked, orders })
const state = { at: NOW.toISOString(), mode: 'on', numbers: {
  X1000000001: entry('DTDC', 'wait', '2026-12-07T05:00:00Z'), X1000000002: entry('DTDC', 'wait', '2026-12-05T05:00:00Z', [9801]),
  '53190000000017': entry('Delhivery', 'wait', '2026-12-07T05:00:00Z'), X1000000003: entry('DTDC', 'skipped', '2026-12-07T05:00:00Z'), X1000000004: entry('DTDC', 'fulfilled', '2026-12-07T05:00:00Z'),
  X1000000005: entry('DTDC', 'unread', '2026-12-05T05:00:00Z'), X1000000006: { ...entry('DTDC', 'error', '2026-12-07T05:00:00Z'), errors: 3 },
  X1000000007: { ...entry('DTDC', 'wait', '2026-12-07T05:00:00Z'), proof: { at: '2026-12-07T15:30:00Z', by: 'pickup_completed' } },
  // Skipped parcels are told by their own alerts, never by a line of their own here (owner, 16 Dec: no scan at hand-over).
  X1000000008: { ...entry('DTDC', 'skipped', '2026-12-07T05:00:00Z', [20, 21]), reason: 'held' }, X1000000009: { ...entry('DTDC', 'skipped', '2026-12-07T05:00:00Z', [22]), reason: 'boxes' },
  X1000000010: { ...entry('DTDC', 'wait', '2026-12-07T05:00:00Z', [23]), boxes: ['X1000000011'] },
} } as unknown as AutoState

describe('the day report (D217)', () => {
  it('by courier: how each order left, what still waits for its courier\'s scan, held, and the open alerts of the day', () => {
    expect(dayReport({ day: '2026-12-07', mode: 'on', now: NOW, events, state, held: 6, alerts: [{ headline: 'a', orders: [10321] }, { headline: 'b', orders: [10330, 10321] }] })).toEqual({
      headline: 'Day report 7 Dec: 3 orders fulfilled from the courier\'s scan and 1 from the parcel photos.',
      lines: [
        'DTDC: 2 by the courier\'s scan, 1 by photo, 1 by hand or scan.',
        'Delhivery: 1 by the courier\'s scan.',
        'Tirupati: 1 by hand or scan.',
        'By hand: 1.',
        'Waiting for DTDC\'s scan: 2 (X1000000001, X1000000002).',
        'Waiting for Delhivery\'s scan: 1 (53190000000017).',
        'Waiting for a box\'s scan: 1 (X1000000010 (X1000000011 not scanned)).',
        'Picked up, to be fulfilled at the next run: 1 (X1000000007).',
        'Could not be read from DTDC: 1 (X1000000005).',
        'Could not be fulfilled (error): 1 (X1000000006).',
        'No courier scan for more than a day: 1 (X1000000002 Qimati9801).',
        'Held: 6.',
        'Alerts from today still open: 2 (Qimati10321, Qimati10330).',
      ],
    })
  })
  it('in shadow, what the courier\'s scan would have sent, beside what people sent', () => {
    const would = [{ event: 'auto.would_fulfil', actor: ACTOR, detail: { courier: 'DTDC', orders: ['Qimati1', 'Qimati2'] } }, { event: 'auto.would_fulfil', actor: ACTOR, detail: { courier: 'DTDC', orders: ['Qimati2'] } }]
    const report = dayReport({ day: '2026-12-07', mode: 'shadow', now: NOW, events: [...would, events[6]], state: null, held: null, alerts: [] })
    expect(report.headline).toBe('Day report 7 Dec (trial): the courier\'s scan would have fulfilled 2 orders.')
    expect(report.lines[0]).toBe('DTDC: 1 by hand or scan, the courier\'s scan would have sent 2.')
  })
  it('the trial (shadow, lead 16 Dec): by tracking number, what the job would have done beside what staff did', () => {
    const staff = (number: string, ...orders: string[]): DayEvent => ({ event: 'dispatch.pushed', actor: 'desk@example.test', detail: { tracking: number, carrier: 'DTDC', orders: orders.map(order => ({ order, kind: 'fulfil', status: 'fulfilled' })) } })
    const proof = { at: '2026-12-07T11:54:00.000Z', by: 'pickup_completed' }
    const day: DayEvent[] = [
      { event: 'auto.would_fulfil', actor: ACTOR, detail: { number: 'X1', courier: 'DTDC', orders: ['Qimati1'], proof } }, staff('X1', 'Qimati1'),
      { event: 'auto.would_fulfil', actor: ACTOR, detail: { number: 'X2', courier: 'DTDC', orders: ['Qimati2', 'Qimati3'], proof } }, staff('X2', 'Qimati2'),
      { event: 'auto.would_fulfil', actor: ACTOR, detail: { number: 'X3', courier: 'DTDC', orders: ['Qimati4'], proof } },
      { event: 'auto.after_staff', actor: ACTOR, detail: { number: 'X4', courier: 'DTDC', orders: [5, 6], proof, verdict: 'held' } }, staff('X4', 'Qimati5', 'Qimati6'),
      { event: 'auto.skipped', actor: ACTOR, detail: { number: 'X5', reason: 'late_page', orders: [7], proof } }, staff('X5', 'Qimati7'),
      { event: 'auto.after_staff', actor: ACTOR, detail: { number: 'X6', courier: 'DTDC', orders: [8], proof, verdict: 'send' } }, staff('X6', 'Qimati8'),
      staff('X7', 'Qimati9'),
      { event: 'auto.skipped', actor: ACTOR, detail: { number: 'X8', reason: 'kept', orders: [10], proof } },
      { event: 'auto.skipped', actor: ACTOR, detail: { number: 'X9', reason: 'late_page', orders: [11], proof } }, { event: 'auto.would_fulfil', actor: ACTOR, detail: { number: 'X9', orders: ['Qimati11'], proof } },
      { event: 'dispatch.pushed', actor: ACTOR, detail: { tracking: 'X10', carrier: 'DTDC', orders: [{ order: 'Qimati12', kind: 'fulfil', status: 'fulfilled' }] } }, // the job's own: not staff
      // Sent in Shopify admin (no Dispatch event): the job judged it after the fact, so someone sent it (re-check 4, defect 3).
      { event: 'auto.after_staff', actor: ACTOR, detail: { number: 'X12', courier: 'DTDC', orders: [14], proof, verdict: 'send' } },
      { event: 'auto.after_staff', actor: ACTOR, detail: { number: 'X13', courier: 'DTDC', orders: [15], proof, verdict: 'late_page' } },
      // Numbers the job never covers (hand list D, Tirupati, India Post): never "no courier scan read" (re-check 4, defect 2).
      staff('D1017550054', 'Qimati16'), { event: 'dispatch.pushed', actor: 'desk@example.test', detail: { tracking: 'TIR0012345', carrier: 'Tirupati Courier', orders: [{ order: 'Qimati17', status: 'fulfilled' }] } },
      staff('53190000000099', 'Qimati18'),
    ]
    const trial = trialOf(day, { numbers: { X11: { courier: 'DTDC', orders: [13], booked: '', decision: 'wait', proof } } } as unknown as AutoState)
    expect(trial).toEqual({ agree: ['X1', 'X12', 'X2', 'X6'], differ: ['X2 (job Qimati2 Qimati3; staff Qimati2)'], jobOnly: ['X3', 'X9'], refused: { held: ['X4'], late_page: ['X13', 'X5'] }, nobody: ['X11', 'X3', 'X8', 'X9'], unseen: ['53190000000099', 'X7'] })
    const lines = dayReport({ day: '2026-12-07', mode: 'shadow', now: NOW, events: day, state: null, held: null, alerts: [] }).lines
    expect(lines.slice(-6)).toEqual([
      'Trial: the courier\'s scan would have sent 6; staff sent 4 of them with the same number.',
      'With other orders than the job\'s: 1 (X2 (job Qimati2 Qimati3; staff Qimati2)).',
      'Would have sent, staff did not: 2 (X3, X9).',
      'Staff sent, the courier\'s scan would not: 3 (held 1, late_page 2).',
      'With the courier, sent by nobody: 3 (X3, X8, X9).',
      'Staff sent, no courier scan read by the job yet: 2.',
    ])
    expect(dayReport({ day: '2026-12-07', mode: 'on', now: NOW, events: day, state: null, held: null, alerts: [] }).lines.some(line => line.startsWith('Trial'))).toBe(false)
  })
  it('a quiet day says so', () => {
    expect(dayReport({ day: '2026-12-07', mode: 'on', now: NOW, events: [], state: null, held: null, alerts: [] }).lines).toEqual(['Nothing was fulfilled today and nothing waits.'])
  })
  it('is marked sent only once a channel took it: one that did not answer goes again at the next run, alone; never with AUTO_FULFIL off', async () => {
    const kept = new Map<string, unknown>(), record = vi.fn(async () => {})
    const answers: Record<string, string>[] = [{ owner: 'waiting', team: 'sent' }, { owner: 'sent' }]
    const send = vi.fn(async (_report: { headline: string; lines: string[] }, _key: string, channels: readonly string[]) => Object.fromEntries(channels.map(channel => [channel, answers[0][channel]])))
    const deps = (mode: AutoMode): ReportDeps => ({ mode, events: async () => events, state: async key => kept.get(key) ?? (key === 'auto:last' ? state : null), held: async () => 6, alerts: async () => [], send, record, save: async (key, value) => { kept.set(key, value) } })
    expect(await sendDayReport(NOW, deps('off'))).toEqual({ mode: 'off', day: '2026-12-07' })
    expect(await sendDayReport(NOW, deps('on'))).toMatchObject({ mode: 'on', day: '2026-12-07', headline: expect.stringMatching(/^Day report 7 Dec/), channels: { owner: 'waiting', team: 'sent' } })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ headline: expect.any(String), lines: expect.any(Array) }), 'day_report:2026-12-07', ['owner', 'team'])
    answers.shift()
    expect(await sendDayReport(NOW, deps('on'))).toMatchObject({ channels: { owner: 'sent', team: 'sent' } })
    expect(send).toHaveBeenLastCalledWith(expect.anything(), 'day_report:2026-12-07', ['owner'])
    expect(await sendDayReport(NOW, deps('on'))).toEqual({ mode: 'on', day: '2026-12-07', sent: 'already' })
    expect(send).toHaveBeenCalledTimes(2); expect(record).toHaveBeenCalledWith('auto.day_report', expect.objectContaining({ day: '2026-12-07' }), ACTOR)
    expect(kept.get('auto:report:2026-12-07')).toMatchObject({ channels: { owner: 'sent', team: 'sent' } })
  })
      it('both trial and live reports also reach the WhatsApp team', async () => {
    const make = (mode: AutoMode) => {
      const kept = new Map<string, unknown>(), send = vi.fn(async (_report: { headline: string; lines: string[] }, _key: string, channels: readonly string[]) => Object.fromEntries(channels.map(channel => [channel, 'sent'])))
      return { send, deps: { mode, events: async () => events, state: async (key: string) => kept.get(key) ?? null, held: async () => null, alerts: async () => [], send, record: async () => {}, save: async (key: string, value: unknown) => { kept.set(key, value) } } as ReportDeps }
    }
    const shadow = make('shadow')
    expect(await sendDayReport(NOW, shadow.deps)).toMatchObject({ mode: 'shadow', channels: { owner: 'sent' } })
    expect(shadow.send.mock.calls.map(([, , channels]) => channels)).toEqual([['owner','team']])
    expect(await sendDayReport(NOW, shadow.deps)).toMatchObject({ sent: 'already' }); expect(shadow.send).toHaveBeenCalledTimes(1) // 21:20: nothing more
    const on = make('on')
    await sendDayReport(NOW, on.deps)
    expect(on.send.mock.calls.map(([, , channels]) => channels)).toEqual([['owner', 'team']])
  })
      it('retries the WhatsApp report when it failed and skips disabled Telegram', async () => {
    const kept = new Map<string, unknown>(), send = vi.fn(async () => ({ owner: 'off', team: 'failed' }))
    const deps: ReportDeps = { mode: 'on', events: async () => [], state: async key => kept.get(key) ?? null, held: async () => null, alerts: async () => [], send, record: async () => {}, save: async (key, value) => { kept.set(key, value) } }
    await sendDayReport(NOW, deps)
    await sendDayReport(NOW, deps); expect(send).toHaveBeenCalledTimes(2); expect(send).toHaveBeenLastCalledWith(expect.anything(),expect.any(String),['team'])
  })
})

describe('AUTO_FULFIL (D217)', () => {
  it('limits the X pilot to one specified IST day and then resumes shadow', async () => {
    const { serverEnv } = await vi.importActual<typeof import('@/lib/env')>('@/lib/env')
    vi.useFakeTimers()
    try {
      vi.stubEnv('AUTO_FULFIL', 'dtdc-x:2026-12-07')
      vi.setSystemTime(new Date('2026-12-06T18:29:59Z'))
      expect(serverEnv.autoFulfil).toBe('shadow')
      vi.setSystemTime(new Date('2026-12-06T18:30:00Z'))
      expect(serverEnv.autoFulfil).toBe('pilot')
      vi.setSystemTime(new Date('2026-12-07T18:30:00Z'))
      expect(serverEnv.autoFulfil).toBe('shadow')
    } finally { vi.useRealTimers(); vi.unstubAllEnvs() }
  })
  it('leaves unknown words and unset values off', async () => {
    const { serverEnv } = await vi.importActual<typeof import('@/lib/env')>('@/lib/env')
    const before = process.env.AUTO_FULFIL
    try {
      for (const [value, mode] of [['on', 'on'], ['shadow', 'shadow'], [' on ', 'on'], ['ON', 'off'], ['Shadow', 'off'], ['true', 'off'], ['1', 'off'], ['', 'off'], [undefined, 'off']] as const) {
        if (value === undefined) delete process.env.AUTO_FULFIL; else process.env.AUTO_FULFIL = value
        expect([value, serverEnv.autoFulfil]).toEqual([value, mode])
      }
    } finally { if (before === undefined) delete process.env.AUTO_FULFIL; else process.env.AUTO_FULFIL = before }
  })
})

describe('the cron routes (D217)', () => {
  const call = (route: typeof AUTO, path: string, secret = SECRET) => route(new Request(`https://loupe.example.test/api/cron/${path}`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    mocks.auto.mockImplementation((mode: AutoMode): Partial<AutoDeps> & { mode: AutoMode } => ({ mode, slips: async () => [], booked: async () => new Map(), pages: async () => [], trails: {}, state: async () => null, save: async () => {}, alert: async () => 'raised', record: async () => {}, clock: () => 0, sleep: async () => {} }))
    mocks.report.mockImplementation((mode: AutoMode): ReportDeps => ({ mode, events: async () => [], state: async () => null, held: async () => null, alerts: async () => [], save: async () => {}, send: async () => ({ owner: 'off', team: 'off' }), record: async () => {} }))
  })
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })
  it('refuse a call without the cron secret', async () => {
    mocks.mode = 'on'
    expect((await call(AUTO, 'auto-fulfil', 'x'.repeat(40))).status).toBe(401)
    expect((await call(REPORT, 'day-report', 'x'.repeat(40))).status).toBe(401)
    expect(mocks.auto).not.toHaveBeenCalled(); expect(mocks.report).not.toHaveBeenCalled()
  })
  it('AUTO_FULFIL off (the default): both answer and touch nothing', async () => {
    mocks.mode = 'off'
    expect(await (await call(AUTO, 'auto-fulfil')).json()).toEqual({ ok: true, mode: 'off', skipped: 'AUTO_FULFIL is off' })
    expect(await (await call(REPORT, 'day-report')).json()).toEqual({ ok: true, mode: 'off', skipped: 'AUTO_FULFIL is off' })
    expect(mocks.auto).not.toHaveBeenCalled(); expect(mocks.report).not.toHaveBeenCalled()
  })
  it('shadow and on run the job and the report on their stores', async () => {
    for (const mode of ['shadow', 'on'] as const) {
      mocks.mode = mode
      expect(await (await call(AUTO, 'auto-fulfil')).json()).toMatchObject({ ok: true, mode, day: '2026-12-07', parcels: 0 })
      expect(await (await call(REPORT, 'day-report')).json()).toMatchObject({ ok: true, mode, day: '2026-12-07', channels: { owner: 'off', team: 'off' } })
    }
    expect(mocks.auto.mock.calls.map(([mode]) => mode)).toEqual(['shadow', 'on'])
  })
})

describe('the timed jobs (D217)', () => {
  it('every 10 minutes 09:30 to 23:50 IST (D230), and at 08:50, before the 09:00 morning check; the midnight report at 23:55', () => {
    const schedules = (path: string) => JOBS.filter(job => job.path === path).map(job => job.schedule)
    expect(schedules('/api/cron/auto-fulfil')).toEqual(['*/10 4-17 * * *', '0-20/10 18 * * *', '20 3 * * *'])
    expect(schedules('/api/cron/night-check')).toEqual(['25 18 * * *'])
    expect(schedules('/api/cron/morning-check')).toEqual(['30 3 * * *'])
  })
  it('the day report at 21:05 IST, and at 21:20 for a channel that did not take it', () => {
    expect(JOBS.filter(job => job.path === '/api/cron/day-report').map(job => job.schedule)).toEqual(['35 15 * * *', '50 15 * * *'])
  })
})
