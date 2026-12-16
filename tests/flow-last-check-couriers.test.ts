import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CourierId } from '@/lib/couriers/types'
import type { HoldRow } from '@/lib/flow/hold-list'
import { courierCheckToPrint, courierChecksDue, DELHIVERY_CHECK_AT, DTDC_CHECK_AT, printCourierCheck, runCourierChecks, type CourierPaper, type LastCheck, type PrintCheckDeps } from '@/lib/flow/last-check'

// D215, each courier's last check before its pickup (lead, ruling 2): at a time of its own, printed by the office PC only
// when it has a line. The routes stay inert unless AUTO_FULFIL is exactly on. Invented orders only.
const SECRET = 'c'.repeat(40)
const mocks = vi.hoisted(() => ({ mode: 'off' as string, operator: vi.fn(), ran: vi.fn(), run: vi.fn(), papers: vi.fn(), claim: vi.fn(), record: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { cronSecret: 'c'.repeat(40), get autoFulfil() { return mocks.mode === 'on' || mocks.mode === 'shadow' ? mocks.mode : 'off' } } }))
vi.mock('@/lib/auth/authorize', () => ({
  requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email,
  NotAuthorisedError: class NotAuthorisedError extends Error { constructor() { super('Your session has ended. Sign in again to continue.') } },
}))
vi.mock('@/lib/faces/server', () => ({ isOwnOrigin: (origin: string | null) => origin === 'https://ship.qimati-eng.site' }))
vi.mock('@/lib/flow/last-check-store', () => ({ courierCheckDeps: { ran: mocks.ran, run: mocks.run }, printCheckDeps: { papers: mocks.papers, claim: mocks.claim, record: mocks.record } }))
import { POST as CRON } from '@/app/api/cron/last-check/route'
import { POST as PRINT } from '@/app/api/slips/last-check/route'

const DAY = '2026-12-16', IST = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`)
const keep = (n: number): HoldRow => ({ orderName: `Qimati${n}`, courier: 'DTDC', reason: 'on hold', section: 'keep', number: `X10000${n}` })
const checkOf = (scope: CourierId, rows: HoldRow[], extra: Partial<LastCheck> = {}): LastCheck => ({ at: IST('15:40').toISOString(), scope, rows, parcels: 3, unchecked: 0, ...extra })

describe('when each courier\'s check runs', () => {
  it('two named times, the owner\'s (16 Dec): Delhivery 10:30, DTDC 15:15; a check missed at its minute still runs within the hour', () => {
    expect([DTDC_CHECK_AT, DELHIVERY_CHECK_AT]).toEqual([15 * 60 + 15, 10 * 60 + 30])
    expect(['10:29', '10:30', '11:29', '11:30', '15:14', '15:15', '16:14', '16:15'].map(t => courierChecksDue(IST(t)))).toEqual([[], ['Delhivery'], ['Delhivery'], [], [], ['DTDC'], ['DTDC'], []])
  })
  it('never on a Sunday: no courier comes', () => {
    expect(['10:30', '15:15'].map(t => courierChecksDue(new Date(`2026-12-13T${t}:00+05:30`)))).toEqual([[], []])
  })
  it('the timed job checks the courier due, once a day; a second call the same day makes nothing again', async () => {
    const ran = new Set<string>(), run = vi.fn(async (courier: CourierId, day: string) => { ran.add(`${courier}:${day}`); return checkOf(courier, [keep(1)]) })
    const deps = { ran: async (courier: CourierId, day: string) => ran.has(`${courier}:${day}`), run }
    expect(await runCourierChecks(IST('15:15'), deps)).toEqual({ day: DAY, DTDC: { parcels: 3, lines: 1, unchecked: 0 } })
    expect(await runCourierChecks(IST('15:16'), deps)).toEqual({ day: DAY, DTDC: 'already made today' })
    expect(await runCourierChecks(IST('14:00'), deps)).toEqual({ day: DAY, skipped: 'no courier\'s check is due now' })
    expect(run.mock.calls).toEqual([['DTDC', DAY]])
  })
})

describe('the office PC prints a courier\'s check only when it has a line', () => {
  const paper = (courier: CourierId, check: LastCheck | null, printed = false): CourierPaper => ({ courier, check, printed })
  it('an empty check prints nothing; one with a line, or one that could not be completed, prints once, before 4:30 pm', () => {
    expect(courierCheckToPrint(IST('15:41'), [paper('Delhivery', checkOf('Delhivery', [])), paper('DTDC', checkOf('DTDC', []))])).toBeNull()
    expect(courierCheckToPrint(IST('15:41'), [paper('Delhivery', checkOf('Delhivery', [])), paper('DTDC', checkOf('DTDC', [keep(1)]))])).toBe('DTDC')
    expect(courierCheckToPrint(IST('15:41'), [paper('DTDC', checkOf('DTDC', [], { unchecked: 4 }))])).toBe('DTDC')
    expect(courierCheckToPrint(IST('15:41'), [paper('DTDC', checkOf('DTDC', [], { unread: true }))])).toBe('DTDC')
    expect(courierCheckToPrint(IST('15:41'), [paper('DTDC', checkOf('DTDC', [keep(1)]), true)])).toBeNull()
    expect(courierCheckToPrint(IST('16:31'), [paper('DTDC', checkOf('DTDC', [keep(1)]))])).toBeNull() // the hold list carries it now
    expect(courierCheckToPrint(IST('10:29'), [paper('Delhivery', checkOf('Delhivery', [keep(1)]))])).toBeNull()
  })
  it('the PC\'s copy is claimed once and recorded; a second PC or tab is refused; nothing due is refused', async () => {
    const claimed = new Set<string>(), record = vi.fn(async () => {})
    const deps: PrintCheckDeps = { papers: async () => [paper('Delhivery', null), paper('DTDC', checkOf('DTDC', [keep(10305)], { unchecked: 2 }))], claim: async (courier, day) => (claimed.has(`${courier}:${day}`) ? false : (claimed.add(`${courier}:${day}`), true)), record }
    const first = await printCourierCheck(IST('15:41'), 'pc@example.test', deps, { auto: true })
    expect(first).toMatchObject({ courier: 'DTDC', list: { day: DAY, rows: [keep(10305)], check: { unchecked: 2 }, printedBy: 'pc@example.test' } })
    await expect(printCourierCheck(IST('15:42'), 'pc@example.test', deps, { auto: true })).rejects.toThrow('The office PC already printed this check.')
    expect(record.mock.calls).toEqual([['last_check.printed', { courier: 'DTDC', day: DAY, lines: 1, unchecked: 2 }, 'pc@example.test']])
    await expect(printCourierCheck(IST('15:43'), 'desk@example.test', deps, { courier: 'Delhivery' })).rejects.toThrow('No check before the pickup to print now.')
    expect((await printCourierCheck(IST('15:43'), 'desk@example.test', deps, { courier: 'DTDC' })).courier).toBe('DTDC') // again, by hand
  })
})

describe('the two routes, inert unless AUTO_FULFIL is exactly on', () => {
  const cron = (secret = SECRET) => CRON(new Request('https://loupe.example.test/api/cron/last-check', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
  const print = (body = 'auto=1', origin = 'https://ship.qimati-eng.site') => PRINT(new Request('https://ship.qimati-eng.site/api/slips/last-check', { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body }))
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(IST('15:15'))
    mocks.operator.mockResolvedValue({ email: 'pc@example.test' }); mocks.ran.mockResolvedValue(false); mocks.run.mockResolvedValue(checkOf('DTDC', [keep(10305)]))
    mocks.papers.mockResolvedValue([{ courier: 'Delhivery', check: null, printed: false }, { courier: 'DTDC', check: checkOf('DTDC', [keep(10305)]), printed: false }]); mocks.claim.mockResolvedValue(true); mocks.record.mockResolvedValue(undefined)
  })
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })
  it('off or shadow: the timed job and the print answer and read nothing', async () => {
    for (const mode of ['off', 'shadow']) {
      mocks.mode = mode
      expect(await (await cron()).json()).toEqual({ ok: true, skipped: 'AUTO_FULFIL is not on' })
      expect((await print()).status).toBe(409)
    }
    expect([mocks.ran.mock.calls, mocks.run.mock.calls, mocks.papers.mock.calls]).toEqual([[], [], []])
  })
  it('on: the timed job checks the courier due; the PC prints its check as a document; a wrong secret or another origin is refused', async () => {
    mocks.mode = 'on'
    expect((await cron('x'.repeat(40))).status).toBe(401)
    expect(await (await cron()).json()).toEqual({ ok: true, day: DAY, DTDC: { parcels: 3, lines: 1, unchecked: 0 } })
    const response = await print()
    expect(response.status).toBe(200); expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<b>DTDC · BEFORE THE PICKUP</b>'); expect(html).toContain('<td class=no>10305</td><td class=co>DTDC<small>X1000010305 · on hold</small><small>Take it out of the packed stack. Put it with the hold parcels.</small></td>')
    expect((await print('auto=1', 'https://evil.example')).status).toBe(403)
    mocks.claim.mockResolvedValue(false)
    expect(await (await print()).text()).toBe('The office PC already printed this check.')
  })
})
