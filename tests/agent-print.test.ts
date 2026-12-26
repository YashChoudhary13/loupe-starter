import { describe, expect, it, vi } from 'vitest'
import { held, order } from './helpers/print-world'

/** D239: new slips through the office PC's print agent. Each case of the owner's list, with Loupe's own printing code. */
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { paperWatch: true, printRelayUrl: 'https://r', printRelayToken: 't', autoPrintVia: 'agent', fulfilNoteWebhookUrl: '', autoFulfil: 'off' } }))
vi.spyOn(console, 'error').mockImplementation(() => undefined)
import { mayFinish, mayStart, runAgentPrint, type DuePaper } from '@/lib/slips/agent-print'
import { agentWorld } from './helpers/agent-world'

const upTo = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)
const holdList = (w: ReturnType<typeof agentWorld>, finish = true): DuePaper => ({ label: finish ? 'hold list' : 'check before the pickup', finish, make: async () => ({ key: finish ? 'hold_list:d' : 'last_check:d', html: '<html>', claim: async () => { w.s.claims.push('claimed'); w.s.due = [] } }) })

describe('a new batch', () => {
  it('goes PDF, agent, printer; marked only when the printer says the paper came out', async () => {
    const w = agentWorld([order(7001), order(7002), held(7003)])
    expect(await w.run()).toMatchObject({ via: 'agent', state: 'printing', did: ['3 slips in 1 PDF'] })
    expect(w.jobs()).toMatchObject([{ status: 'Validating', expect_pages: 3 }])
    expect(w.s.storedAtSend).toEqual([true])
    expect(w.print.state.reported).toEqual([]) // D212: nothing In progress before the paper
    w.office(); await w.run(1)
    expect(w.batch().acked).toBe(false); expect(w.last()).toMatchObject({ state: 'printing', last_batch: { slips: 3 } })
    w.paper(); await w.run(1)
    expect(w.batch().acked).toBe(true); expect(w.last()).toMatchObject({ active: true, state: 'idle', message: '', waiting: 0 })
    await w.run(3); await w.run(3)
    expect(w.s.windows).toHaveLength(1)
  })
  it.each([
    ['the PC silent', { age: 31 }], ['switched off', { on: false }], ['switched off by a person', { on: false, by: 'person' as const }], ['the printer not ready', { ready: false }], ['paused', { paused: true }],
  ])('%s: no courier is booked and nothing is sent; the orders are counted as waiting', async (_, change) => {
    const w = agentWorld([order(7001), order(7002)])
    Object.assign(w.word, change)
    await w.run(); await w.run(3)
    expect(w.s.prints).toBe(0); expect(w.print.dtdc!.calls.book).toEqual([]); expect(w.jobs()).toEqual([])
    expect(w.last()).toMatchObject({ active: true, state: 'idle', waiting: 2 })
    Object.assign(w.word, { age: 3, on: true, by: 'clock', ready: true, paused: false })
    await w.run(3)
    expect(w.jobs()).toHaveLength(1)
  })
  it('the PC never heard of, or the relay down: nothing is booked, and the run does not fail', async () => {
    const w = agentWorld([order(7001)])
    w.s.silent = true; await w.run(); expect(w.s.prints).toBe(0)
    w.s.silent = false; w.s.relayDown = true; await w.run(3); expect(w.s.prints).toBe(0)
    w.s.relayDown = false; await w.run(3); expect(w.jobs()).toHaveLength(1)
  })
  it('the word is asked again right before booking: switched off while Loupe was reading, nothing is booked', async () => {
    const w = agentWorld([order(7001)]), deps = w.deps()
    await runAgentPrint({ ...deps, waiting: async () => { w.word.on = false; return deps.waiting() } })
    expect(w.s.prints).toBe(0)
  })
  it('switched on for late orders after 4:30 pm: they print, with no wait', async () => {
    const w = agentWorld([order(7001, { createdAt: '2026-12-07T12:29:00Z' })], { bufferMin: 10 })
    w.print.state.now = new Date('2026-12-07T12:30:00Z') // 6 pm IST
    Object.assign(w.word, { on: false }); await w.run(); expect(w.s.prints).toBe(0)
    Object.assign(w.word, { on: true, by: 'person' }); await w.run(3); expect(w.jobs()).toHaveLength(1)
  })
  it('D219: an order placed a minute ago waits its ten minutes, and is counted', async () => {
    const w = agentWorld([order(7001, { createdAt: '2026-12-07T04:59:00Z' })], { bufferMin: 10 })
    await w.run(); expect(w.s.prints).toBe(0); expect(w.last().waiting).toBe(1)
    await w.run(10); expect(w.jobs()).toHaveLength(1)
  })
  it('70 pages: two PDFs in order, and on paper only when both are', async () => {
    const w = agentWorld(upTo(7001, 60).map(n => order(n)), { long: { 7010: 6, 7050: 6 } })
    // One request books for 60 s at most; what it left goes at the next minute's run, as its own batch.
    await w.run()
    expect(w.jobs().map(job => job.expect_pages)).toEqual([40, 30])
    w.office(); w.s.windows = w.s.windows.slice(0, 1); w.paper(); await w.run(1)
    expect(w.batch().acked).toBe(false)
    w.s.windows = w.jobs().map(job => job.id); w.paper(); await w.run(1)
    expect(w.batch().acked).toBe(true)
  })
})

describe('never twice', () => {
  it('a send whose answer was lost: the relay has the id, so it is not sent again', async () => {
    const w = agentWorld([order(7001)])
    w.s.sendFaults = ['lost']; await w.run(); await w.run(1); w.office(); await w.run(1)
    expect(w.s.sentIds).toHaveLength(1); expect(w.s.windows).toHaveLength(1)
  })
  it('a send that never arrived: the same id goes a minute later', async () => {
    const w = agentWorld([order(7001)])
    w.s.sendFaults = ['gone']; await w.run()
    expect(w.jobs()).toEqual([]); expect(w.last()).toMatchObject({ state: 'problem' })
    await w.run(1)
    expect(new Set(w.s.sentIds).size).toBe(1); expect(w.jobs()).toHaveLength(1)
    w.office(); w.paper(); await w.run(1); expect(w.batch().acked).toBe(true)
  })
  it('the relay goes down in the middle of a batch: the second part follows under its own id once it is back', async () => {
    const w = agentWorld(upTo(7001, 50).map(n => order(n))), deps = w.deps()
    let sends = 0
    await runAgentPrint({ ...deps, send: async (...args) => { if (++sends === 2) w.s.relayDown = true; return deps.send(...args) } })
    expect(w.jobs()).toHaveLength(1)
    await w.run(1); expect(w.jobs()).toHaveLength(1) // still down: nothing new, nothing again
    w.s.relayDown = false; await w.run(1)
    const stored = [...w.s.stored.values()][0]!
    expect(w.jobs().map(job => job.id)).toEqual(stored.map(job => job.id)); expect(stored.flatMap(job => job.orders)).toEqual(upTo(7001, 50))
    w.office(); w.paper(); await w.run(1); expect(w.batch().acked).toBe(true); expect(w.s.windows).toHaveLength(2)
  })
  it('a power cut while printing (ambiguous 1): a person decides, whatever happens after', async () => {
    const w = agentWorld([order(7001)])
    await w.run(); w.office(); Object.assign(w.jobs()[0]!, { status: 'Failed', ambiguous: 1, message: 'The PC stopped.' })
    for (let i = 0; i < 6; i++) await w.run(3)
    expect(w.s.sentIds).toHaveLength(1); expect(w.batch().hands).toHaveLength(1)
    expect(w.last()).toMatchObject({ state: 'problem' }); expect(w.last().message.length).toBeLessThanOrEqual(160); expect(w.last().message).toContain('may have come out')
  })
  it('the desktop counts another number of pages: not printed, a person decides', async () => {
    const w = agentWorld([order(7001)])
    w.s.agentCounts = 9; await w.run(); w.office(); await w.run(1); await w.run(3)
    expect(w.s.windows).toEqual([]); expect(w.last()).toMatchObject({ state: 'problem', message: expect.stringContaining('counted 9') })
  })
  it('nothing reached Windows (ambiguous 0): tried again by itself once the printer is ready, three times, then a person', async () => {
    const w = agentWorld([order(7001)])
    const fail = () => { const [id, job] = [...w.s.jobs][0]!; w.s.jobs.set(id, { ...job, status: 'Failed', ambiguous: 0, message: 'Printer offline.' }) }
    await w.run(); w.office({ take: false }); fail()
    w.word.ready = false; await w.run(1); expect(w.batch().hands).toHaveLength(1)
    w.word.ready = true
    for (let i = 0; i < 6; i++) { await w.run(1); w.office({ take: false }); fail() }
    expect(w.batch().hands).toHaveLength(4); expect(w.s.sentIds).toHaveLength(1)
    await w.run(1); expect(w.last()).toMatchObject({ state: 'problem', message: expect.stringContaining('Loupe stops') })
  })
  it.each([['printing', 0], ['stuck', 0], ['failed', 3]])('the office PC says nothing reached Windows, the printer says %s: never tried again by itself', async (outcome, printed) => {
    const w = agentWorld([order(7001)])
    await w.run(); w.office(); w.paper(); Object.assign(w.s.lines[0]!, { outcome, printed }); Object.assign(w.jobs()[0]!, { status: 'Failed', ambiguous: 0, message: 'Spooler.' })
    await w.run(1); await w.run(1)
    expect(w.jobs()[0]!.retrying).toBe(false); expect(w.batch().hands).toHaveLength(1)
  })
  it('no PDF can be made, or the relay takes none: one batch waits, and no courier is booked for the next', async () => {
    const w = agentWorld([order(7001)]), broken = () => ({ ...w.deps(), pdfs: async () => { throw new Error('Chrome is not there') } })
    const more = (n: number) => { w.print.state.open.push(order(n)); w.print.advance(3 * 60_000) }
    await runAgentPrint(broken()); more(7002); await runAgentPrint(broken()); more(7003); await runAgentPrint(broken())
    expect(w.s.prints).toBe(1); expect(w.last()).toMatchObject({ state: 'problem' })
    w.s.sendFaults = [503]; await w.run(3); expect(w.s.prints).toBe(1) // the relay's turn to refuse
    await w.run(3); expect(w.s.prints).toBe(2); expect(w.jobs()).toHaveLength(2)
    const refused = agentWorld([order(7001)]); refused.s.sendFaults = [400]
    await refused.run(); refused.print.state.open.push(order(7002)); await refused.run(3); expect(refused.s.prints).toBe(1)
  })
  it('a part on paper is kept beside the new job when the rest goes to the office PC again', async () => {
    const w = agentWorld([order(7001)]), deps = w.deps(), old = { id: 'old', pages: 40, orders: [6999], sent: true as const }
    await runAgentPrint({ ...deps, pdfs: async () => { throw new Error('once') } }); w.print.advance(3 * 60_000)
    await runAgentPrint({ ...w.deps(), again: async id => ({ ...(await deps.again(id)) as { document: never }, kept: [old] }) })
    expect([...w.s.stored.values()][0]!.map(job => job.id)).toEqual(['old', w.jobs()[0]!.id])
  })
  it('Loupe stopped after booking, before the hand-off: the same batch goes at a later look, once', async () => {
    const w = agentWorld([order(7001)]), deps = w.deps()
    await runAgentPrint({ ...deps, pdfs: async () => { throw new Error('Chrome is not there') } })
    expect(w.last()).toMatchObject({ state: 'problem', message: expect.stringContaining('could not print') }); expect(w.jobs()).toEqual([])
    await w.run(3)
    expect(w.jobs()).toHaveLength(1); expect(w.s.prints).toBe(1); expect(w.last().state).toBe('printing')
  })
  it('two runs at once: the second only says Loupe is at work', async () => {
    const w = agentWorld([order(7001), order(7002)])
    const both = await Promise.all([w.run(), w.run()])
    expect(both.filter(result => 'skipped' in result)).toHaveLength(1); expect(w.s.prints).toBe(1); expect(w.jobs()).toHaveLength(1)
  })
  it('a person presses Print during the run: each order is on one batch only', async () => {
    const w = agentWorld([order(7001), order(7002)]), { printSlips } = await import('@/lib/slips/print')
    let theirs: number[] = []
    w.s.onPrint = async () => { theirs = await printSlips('desk', null, { ...w.print.deps, paperWatch: true }).then(made => made.rows.map(row => row.order_number), () => []) }
    await w.run()
    const ours = [...w.s.stored.values()].flat().flatMap(job => job.orders)
    expect([...theirs, ...ours].sort()).toEqual([7001, 7002])
  })
  it('a person prints a waiting batch: its job is taken back, and the timed job leaves it alone', async () => {
    const w = agentWorld([order(7001)]), deps = w.deps()
    await w.run(); w.office({ take: false })
    const { batches, papers } = await deps.settle()
    expect(await deps.takeBack(batches[0]!, papers.get(batches[0]!.id)!)).toBeNull()
    w.office(); await w.run(3); await w.run(3)
    expect(w.s.windows).toEqual([]); expect(w.s.sentIds).toHaveLength(1); expect(w.last()).toMatchObject({ state: 'problem', message: expect.stringContaining('taken back') })
  })
})

describe('the hold list and the courier checks', () => {
  it('4:30 pm: the switch went off by the clock, the hold list prints all the same, once', async () => {
    const w = agentWorld([])
    Object.assign(w.word, { on: false, by: 'clock' }); w.s.due = [holdList(w)]
    await w.run()
    expect(w.jobs()).toMatchObject([{ expect_pages: 1 }]); expect(w.s.storedAtSend).toEqual([true])
    expect(w.s.claims).toEqual([]) // the relay has it, Windows not yet
    w.office(); await w.run(3); expect(w.s.sentIds).toHaveLength(1); expect(w.s.claims).toEqual(['claimed'])
  })
  it('sent, and the office PC never took it: staff read so after 15 minutes, and it does not count as printed', async () => {
    const w = agentWorld([]); w.s.due = [holdList(w)]
    await w.run(); for (let i = 0; i < 4; i++) await w.run(3)
    expect(w.last().state).not.toBe('problem'); await w.run(4)
    expect(w.last()).toMatchObject({ state: 'problem', message: expect.stringContaining('hold list may not have printed') }); expect(w.s.claims).toEqual([]); expect(w.s.sentIds).toHaveLength(1)
  })
  it.each([['a person switched it off', { on: false, by: 'person' as const }], ['the PC silent', { on: false, age: 40 }], ['the printer not ready', { on: false, ready: false }]])('%s: it waits, and its one copy is not used up', async (_, change) => {
    const w = agentWorld([])
    Object.assign(w.word, change); w.s.due = [holdList(w)]
    await w.run(); expect(w.jobs()).toEqual([]); expect(w.s.claims).toEqual([])
  })
  it('its send never arrived: the same id at the next look, claimed only then', async () => {
    const w = agentWorld([])
    w.s.due = [holdList(w)]; w.s.sendFaults = ['gone']
    await w.run(); expect(w.s.claims).toEqual([])
    await w.run(3); w.office(); await w.run(3); expect(new Set(w.s.sentIds).size).toBe(1); expect(w.s.sentIds).toHaveLength(2); expect(w.s.claims).toEqual(['claimed'])
  })
  it('sent, but the claim could not be stored: claimed at the next look, never sent again', async () => {
    const w = agentWorld([]), due = holdList(w)
    let fail = true
    w.s.due = [{ ...due, make: async () => { const made = await due.make(); return { ...made, claim: async () => { if (fail) { fail = false; throw new Error('database') } return made.claim() } } } }]
    await w.run(); w.office(); await w.run(3); expect(fail).toBe(false); await w.run(3)
    expect(w.s.sentIds).toHaveLength(1); expect(w.s.claims).toEqual(['claimed'])
  })
  it('a courier check needs the switch on, like a new batch', async () => {
    const w = agentWorld([])
    w.word.on = false; w.s.due = [holdList(w, false)]
    await w.run(); expect(w.jobs()).toEqual([])
    w.word.on = true; await w.run(3); expect(w.jobs()).toHaveLength(1)
  })
})

describe('the server switch', () => {
  it('chrome: the relay hears it is not active, and nothing is planned, booked or sent', async () => {
    const w = agentWorld([order(7001)], { active: false })
    expect(await w.run()).toEqual({ via: 'chrome' }); await w.run(3)
    expect(w.last()).toEqual({ active: false, state: 'idle', message: '', waiting: 0, last_batch: null }); expect(w.s.prints).toBe(0); expect(w.s.notes).toEqual({})
  })
  it('back to chrome with a batch still waiting for the PC: it is taken back, so the window may print it and it never prints twice', async () => {
    const w = agentWorld([order(7001)])
    await w.run(); w.office({ take: false }); w.s.active = false
    await w.run(1); w.office(); await w.run(1)
    expect(w.jobs()[0]!.status).toBe('Cancelled'); expect(w.s.windows).toEqual([]); expect(w.batch().paper?.state).toBe('cancelled')
  })
  it('back to chrome with a batch at the printer: left alone', async () => {
    const w = agentWorld([order(7001)])
    await w.run(); w.office(); w.s.active = false; await w.run(1)
    expect(w.batch().paper?.state).toBe('printing'); w.paper(); await w.run(1); expect(w.batch().acked).toBe(true)
  })
})

it('the two gates', () => {
  const word = { on: true, by: 'clock' as const, ready: true, paused: false, age: 30 }
  expect([mayStart(word), mayStart(null), mayStart({ ...word, age: 30.1 }), mayStart({ ...word, on: false })]).toEqual([true, false, false, false])
  expect([mayFinish({ ...word, on: false }), mayFinish({ ...word, on: false, by: 'person' }), mayFinish({ ...word, by: 'person' }), mayFinish({ ...word, paused: true })]).toEqual([true, false, true, false])
})
