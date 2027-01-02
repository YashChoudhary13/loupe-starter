import { describe, expect, it, vi } from 'vitest'
import { order } from './helpers/print-world'

/** D246: server 3 loses power in the middle of a run (a release never cuts one: Next finishes its requests and systemd waits 12
 * minutes), the office PC loses its internet or is off, the printer is offline. No order has two papers or two bookings. */
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { paperWatch: true, printRelayUrl: 'https://r', printRelayToken: 't', autoPrintVia: 'agent', fulfilNoteWebhookUrl: '', autoFulfil: 'off' } }))
vi.spyOn(console, 'error').mockImplementation(() => undefined)
import { runAgentPrint } from '@/lib/slips/agent-print'
import { agentWorld } from './helpers/agent-world'

type World = ReturnType<typeof agentWorld>
/** How many times each order came out of the printer: every job Windows had, by the orders Loupe stored for it. */
const papers = (w: World) => {
  const jobs = new Map([...w.s.stored.values()].flat().map(job => [job.id, job.orders])), count = new Map<number, number>()
  for (const id of w.s.windows) for (const n of jobs.get(id) ?? []) count.set(n, (count.get(n) ?? 0) + 1)
  return count
}
const booked = (w: World) => w.print.dtdc!.calls.book.length
type Call = (...args: unknown[]) => unknown
/** What the dead run had asked before it died still arrives: `over` waits for it, so that on a busy computer none of it lands in the time after.
 * The process dies at the `at`-th call it makes, of the timed job or, `inside`, of Loupe's own print request (its store, Shopify,
 * the courier): that call's work is done or not (`done`), and nothing after it happens. `dead`: when it has died or finished. */
function kill(w: World, at: number, done: boolean, inside = false) {
  let calls = 0, died = () => undefined as void
  const names: string[] = [], going: Promise<unknown>[] = [], dead = new Promise<void>(resolve => { died = resolve }), never = () => { died(); return new Promise<never>(() => undefined) }
  const wrap = <T extends object>(from: T, skip: readonly string[]): T => Object.fromEntries(Object.entries(from).map(([name, work]) => [name, typeof work !== 'function' || skip.includes(name) ? work : async (...args: unknown[]) => {
    const mine = ++calls; names.push(name)
    if (mine > at || (mine === at && !done)) return never()
    const doing = Promise.resolve((work as Call)(...args)); going.push(doing.catch(() => undefined))
    const answer = await doing
    return mine >= at ? never() : answer
  }])) as T
  const inner = w.print.deps
  if (inside) w.print.deps = { ...wrap(inner, ['now', 'newToken', 'canBook', 'decide', 'sleep', 'alert']), store: wrap(inner.store, []), couriers: { ...inner.couriers, DTDC: wrap(inner.couriers.DTDC!, []) } }
  const run = runAgentPrint(inside ? w.deps() : wrap(w.deps(), ['now', 'newId'])).then(died, died)
  return { names, over: async () => { await Promise.race([dead, run]); await new Promise(resolve => setTimeout(resolve, 12)); await Promise.all(going); w.print.deps = inner } }
}
/** The dead run's lock runs out after 5 minutes; the office PC and the printer went on meanwhile; then a new Loupe works on. */
async function afterwards(w: World, runs = 16) {
  w.office(); w.paper(); w.print.advance(6 * 60_000); w.s.lock = null; w.print.state.locks.clear()
  for (let i = 0; i < runs; i++) { await w.run(1); w.office(); w.paper() }
  await w.run(3)
}

describe('Loupe dies in the middle of a run', () => {
  it.each([['the timed job', false, 20], ['the print request: store, Shopify, courier', true, 25]])('%s, at every call, its work done or not: each order on paper once, booked once', async (_, inside, least) => {
    const orders = () => [order(7001), order(7002), order(7003)], whole = agentWorld(orders()), count = kill(whole, Infinity, true, inside)
    await count.over()
    expect(count.names.length).toBeGreaterThan(least)
    const wrong: string[] = []
    await Promise.all(count.names.flatMap((_, i) => [true, false].map(async done => {
      const at = i + 1
      const w = agentWorld(orders())
      const kills = kill(w, at, done, inside)
      await kills.over(); await afterwards(w)
      // An order caught while the courier was being asked is never booked again by itself: red, with what to do, and no paper.
      const count = papers(w), lost = new Set([...w.print.state.pages.values()].filter(page => page.state === 'red' && page.red_kind === 'answer_lost').map(page => page.order_number))
      const good = [7001, 7002, 7003].every(n => (count.get(n) ?? 0) === (lost.has(n) ? 0 : 1)) && (inside || !lost.size)
      const books = booked(w), all = [...w.s.batches.values()].every(batch => batch.acked)
      if (!good || books > 3 || books < 3 - lost.size || !all) wrong.push(`${at} ${kills.names[at - 1]} ${done ? 'done' : 'not done'}: papers ${JSON.stringify([...count])}, for a person ${[...lost]}, booked ${books}, confirmed ${all}`)
    })))
    expect(wrong.sort()).toEqual([])
  })
})

describe('a whole day with every trouble in it', () => {
  it('PC off in the morning, internet lost, printer offline, two releases: 12 orders, 12 papers, 12 bookings', async () => {
    const w = agentWorld([order(7001), order(7002)]), add = (...numbers: number[]) => { for (const n of numbers) w.print.state.open.push(order(n)) }
    const minutes = async (count: number) => { for (let i = 0; i < count; i++) { await w.run(1); w.office(); w.paper() } }
    w.word.age = 50_000 // the PC has been off since yesterday
    await minutes(9); expect(papers(w).size).toBe(0); expect(booked(w)).toBe(0)
    w.word.age = 3; await minutes(5); expect(papers(w).size).toBe(2)
    // The office loses its internet right after a batch left Loupe: the relay keeps it, nothing new is booked meanwhile.
    add(7003, 7004); w.print.advance(2 * 60_000); await w.run(1); w.word.age = 400
    add(7005, 7006)
    for (let i = 0; i < 9; i++) await w.run(1)
    expect(papers(w).size).toBe(2); expect(booked(w)).toBe(4)
    w.word.age = 3; await minutes(6); expect(papers(w).size).toBe(6)
    // The printer is switched off: the PC says so, orders wait, nothing is booked.
    w.word.ready = false; add(7007, 7008); await minutes(7); expect(booked(w)).toBe(6)
    w.word.ready = true; await minutes(5); expect(papers(w).size).toBe(8)
    // A release while Loupe sends, and another while it is down for two minutes.
    add(7009, 7010); w.print.advance(3 * 60_000)
    await kill(w, 14, true).over(); await afterwards(w); add(7011, 7012); w.print.advance(2 * 60_000); await minutes(8)
    expect([...papers(w).values()]).toEqual(Array(12).fill(1)); expect(papers(w).size).toBe(12); expect(booked(w)).toBe(12)
    expect([...w.s.batches.values()].every(batch => batch.acked)).toBe(true)
  })
})
