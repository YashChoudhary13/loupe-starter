import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { fulfilByHand, type ByHandDeps } from '@/lib/dispatch/by-hand'
import { addressHash, heldReason, react, slipLines, type Action, type FlowOrder, type WatchContext, type WatchRow } from '@/lib/flow/react'
import { HAND_WAITS, handCourier, WAITING_STATES } from '@/lib/flow/summary'
import { watch, type WatchDeps } from '@/lib/flow/watch'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { NothingToPrint, type PrintOutcome } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { as, onHold, print, rows, scan, swap, X1, type World } from './helpers/club-world'
import { gid, order, printWorld, seedRow, T0 } from './helpers/print-world'
import { shopOrder, world as scanWorld } from './helpers/scan-world'

/**
 * ED (the lead, 8 Dec): an order whose lines changed since the last page of it that printed carries `strip.edited`. The
 * watcher sets it ahead of the page it waits for and heals it once a tick; B removes it after the page printed and the lines
 * are stored. Invented orders only.
 */
const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' } // Tirupati: a parcel numbered by hand
const who = (base: number, place = {}) => (n: number): SlipOrder => ({ ...order(n), phone: order(base, {}, place).phone, shippingAddress: order(base, {}, place).shippingAddress })
const item = (k: number) => ({ title: 'Earrings', variantTitle: null, sku: `ER${k}`, quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null })
const added = <T extends SlipOrder>(o: T, k = 1): T => ({ ...o, lines: [...o.lines, item(k)] })
const lift = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'OPEN', holdReasons: [] }] })
const waiting = (w: World, n: number) => [...w.state.pages.values()].filter(p => p.order_number === n && WAITING_STATES.includes(p.state)).map(p => p.kind).sort()
const flag = (w: World, n: number) => w.row(n).strip.edited

// --- react ------------------------------------------------------------------------------------------------------------

const flow = (n: number, changes: Partial<FlowOrder> = {}): FlowOrder => ({ ...order(n), fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }], cancelledAt: null, closed: false, fulfillments: [], ...changes })
const row = (n: number, changes: Partial<WatchRow> = {}): WatchRow => ({ id: `row${n}`, order_id: gid(n), order_name: `Qimati${n}`, order_number: n, mark: 'PACK', strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'Tirupati' },
  printed_at: T0.toISOString(), held_at: null, address_key: addressHash(flow(n)), lines: slipLines(flow(n)), ...changes })
const flagged = (r: WatchRow): WatchRow => ({ ...r, strip: { ...r.strip, edited: true } })
/** `waits`: the orders whose `added` page is still to print; null: not read this tick. */
const ctx = (waits: number[] | null = []): WatchContext => ({ compareFrom: T0.toISOString(), officeClosed: false, ...(waits ? { added: new Set(waits.map(gid)) } : {}) })
const dos = (actions: Action[]) => actions.map(a => (a.do === 'queue' ? `queue ${a.kind}` : a.do === 'edited' ? `edited ${a.on}` : a.do))
const heldFlow = (n: number, changes: Partial<FlowOrder> = {}) => flow(n, { fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: [{ id: `fo${n}`, status: 'ON_HOLD', holdReasons: ['other'] }], ...changes })

describe('ED (lead): react sets the flag ahead of the page and removes it once nothing waits', () => {
  it('not held, In progress: the flag before the `added` page, written once', () => {
    expect(dos(react(row(7401), added(flow(7401)), T0, ctx()))).toEqual(['edited true', 'queue added'])
    expect(dos(react(flagged(row(7401)), added(flow(7401)), T0, ctx()))).toEqual(['queue added'])
  })
  it('the lines match again: removed when no `added` page waits; kept while one waits or the pages were not read', () => {
    expect(dos(react(flagged(row(7401)), flow(7401), T0, ctx()))).toEqual(['edited false'])
    expect(dos(react(flagged(row(7401)), flow(7401), T0, ctx([7401])))).toEqual([])
    expect(dos(react(flagged(row(7401)), flow(7401), T0, ctx(null)))).toEqual([])
  })
  it('held: the flag and no page; held already: the flag alone; its hold lifted: the flag before its released page', () => {
    expect(dos(react(row(7401), added(heldFlow(7401)), T0, ctx()))).toEqual(['edited true', 'held'])
    expect(dos(react(row(7401, { held_at: T0.toISOString() }), added(heldFlow(7401)), T0, ctx()))).toEqual(['edited true'])
    expect(dos(react(row(7401, { held_at: T0.toISOString() }), added(flow(7401)), T0, ctx()))).toEqual(['edited true', 'queue released', 'queue added']) // ED-L: one request
    expect(dos(react(row(7401, { held_at: T0.toISOString(), mark: 'HOLD' }), added(flow(7401)), T0, ctx()))).toEqual(['edited true', 'queue released', 'queue added']) // printed HOLD only: the same
  })
  it('not In progress: the flag and no page, so no door sends it once it is marked', () => {
    expect(dos(react(row(7401), added(flow(7401, { fulfillmentOrders: [{ id: 'fo7401', status: 'OPEN', holdReasons: [] }] })), T0, ctx()))).toEqual(['edited true'])
  })
  it('a slip printed before lines were stored is never flagged; a cancelled or sent order gets no flag action', () => {
    expect(dos(react(row(7401, { lines: null }), added(flow(7401)), T0, ctx()))).toEqual([])
    expect(dos(react(row(7401), added(flow(7401, { cancelledAt: T0.toISOString() })), T0, ctx()))).not.toContain('edited true')
    expect(dos(react(flagged(row(7401)), flow(7401, { cancelledAt: T0.toISOString() }), T0, ctx()))).not.toContain('edited false')
    expect(dos(react(row(7401), added(flow(7401, { fulfillmentStatus: 'FULFILLED' })), T0, ctx()))).toEqual(['settle'])
  })
  it('a new address and an edit on a booked number: the cancel first, then the flag, then the pages', () => {
    const booked = row(7401, { strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X9000007401', addressKey: '' } } })
    const moved = added(flow(7401, { shippingAddress: { ...flow(7401).shippingAddress!, zip: '110001' } }))
    expect(dos(react(booked, moved, T0, ctx()))).toEqual(['cancel', 'edited true', 'queue address', 'queue added'])
  })
})

// --- the watcher and the print queue together -------------------------------------------------------------------------

type Row = ReturnType<World['row']>
/** The watcher's store over the print world: Shopify's orders, the slip rows and B's queue are the print world's. */
function watcher(w: World) {
  const updated = new Map<string, string>(), stamps = new Map<string, string>(), settled = new Set<string>(), fail = { mark: 0, queue: 0 }
  const all = () => [...w.state.rows.values()], unsettled = () => all().filter(r => !settled.has(r.order_id) && r.mark !== 'BASELINE')
  const complete = (r: Row): WatchRow => {
    const rows = all(), withOf = (m: number) => (rows.find(x => x.order_number === m)?.strip.with ?? []).map(i => i.number)
    const hand = !!handCourier(r.strip) && !r.strip.ridesOn, named = [...new Set([...withOf(r.order_number), ...withOf(r.order_number).flatMap(withOf)])].filter(m => m !== r.order_number)
    return { ...structuredClone(r), riders: rows.filter(x => x.strip.ridesOn?.order === r.order_number).map(x => ({ order_id: x.order_id, order_number: x.order_number, held_at: x.held_at })),
      ...(r.strip.ridesOn ? { parcelCancelled: rows.find(x => x.order_number === r.strip.ridesOn!.order)?.strip.tracking?.cancelled ?? [] } : {}),
      ...(hand ? { travellers: named.flatMap(m => { const x = rows.find(y => y.order_number === m); return x ? [{ order_id: x.order_id, order_number: m, held_at: x.held_at, mark: x.mark, strip: structuredClone(x.strip) }] : [] }) } : {}) } as WatchRow
  }
  const pages = (states: readonly string[]) => [...w.state.pages.values()].filter(p => p.kind === 'added' && states.includes(p.state))
  const deps: WatchDeps = {
    claim: async () => true, free: async () => undefined, oldHoldRows: async () => [], lastPrintAt: async () => w.state.now.toISOString(), raiseAlert: async () => 'raised',
    updatedSince: async since => [...updated].filter(([, at]) => at >= since).map(([id]) => id),
    readOrders: async ids => [...w.state.open, ...w.state.other].filter(o => ids.includes(o.id)).map(o => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: [] })),
    rowsOf: async ids => unsettled().filter(r => ids.includes(r.order_id)).map(complete),
    sweepRows: async () => unsettled().map(complete),
    saveRow: async (id, patch) => { if (patch.held_at) w.state.rows.get(id)!.held_at = patch.held_at; if (patch.settled_at) settled.add(id) },
    record: async () => undefined, stamp: async key => stamps.get(key) ?? null, setStamp: async (key, at) => { stamps.set(key, at) },
    queuePage: async input => { if (fail.queue && fail.queue--) throw new Error('database down'); return w.store.queuePage(input) },
    dropPages: async (id, reason) => { const mine = [...w.state.pages.values()].filter(p => p.order_id === id && WAITING_STATES.includes(p.state)); for (const p of mine) Object.assign(p, { state: 'dropped', dropped_reason: reason }); return mine.length },
    requestCancel: input => w.store.requestCancel(input),
    addedPages: async since => ({ waiting: [...new Set(pages(WAITING_STATES).map(p => p.order_id))], printed: [...new Set(pages(['printed']).filter(p => (p.printed_at ?? '') >= since).map(p => p.order_id))] }),
    editedRows: async ids => unsettled().filter(r => r.strip.edited === true || ids.includes(r.order_id)).map(complete),
    markEdited: async (id, on) => { if (fail.mark && fail.mark--) throw new Error('database down'); const r = w.state.rows.get(id)!, strip = { ...r.strip }; if (on) strip.edited = true; else delete strip.edited; r.strip = strip },
  }
  /** Shopify changes an order now: its `updatedAt` moves. */
  const change = (n: number, edit: (o: SlipOrder) => SlipOrder) => { swap(w, n, edit); updated.set(gid(n), w.state.now.toISOString()) }
  const cancel = (n: number) => { const o = w.state.open.find(y => num(y.name) === n)!; w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString() }); updated.set(gid(n), w.state.now.toISOString()) }
  /** The order is outside the watcher's 10-minute re-read of changed orders: only the heal can see it now. */
  const forget = (n: number) => { updated.set(gid(n), '2026-01-01T00:00:00.000Z') }
  const tick = async () => { w.advance(3 * 60_000); const out = await watch(w.state.now, deps); expect(out.failed).toEqual([]); return out }
  return { deps, fail, change, cancel, forget, tick }
}
/** One person by hand (7401, 7402) printed together, In progress. */
async function parcel() {
  const mk = who(7400, GJ), w = printWorld({ open: [mk(7401), mk(7402)], decide: decideParcel })
  await print(w)
  return { w, watcher: watcher(w) }
}
/** B's calls for one order in a print request, in order. */
function spy(w: World, n: number) {
  const calls: string[] = [], { settle, setPrinted, patchStrip } = w.store
  w.store.settle = async (page, token, outcome) => { if (page.order_number === n) calls.push(`settle ${page.kind}`); return settle(page, token, outcome) }
  w.store.setPrinted = async (id, fields) => { if (id === gid(n)) calls.push(fields.lines ? 'lines' : 'no lines'); return setPrinted(id, fields) }
  w.store.patchStrip = async (id, patch) => { if (id === gid(n) && 'edited' in patch) calls.push(`edited ${patch.edited}`); return patchStrip(id, patch) }
  return calls
}

describe('ED (lead): the watcher and B keep the flag with the lines', () => {
  it('the flag goes ahead of the page; B removes it once the page is printed and the lines are stored', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o))
    await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
    const calls = spy(w, 7401)
    await print(w)
    expect([calls, flag(w, 7401), waiting(w, 7401)]).toEqual([['settle added', 'lines', 'edited null'], undefined, []])
    await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([undefined, []])
  })
  it('a flag write that fails queues no page; the next tick writes both', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); e.fail.mark = 1
    await watch(new Date(w.state.now.getTime() + 180_000), e.deps).then(out => expect(out.failed.map(f => f.order)).toEqual(['Qimati7401']))
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([undefined, []])
    w.advance(180_000); await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
  })
  it('a queue that fails keeps the flag; the heal queues the page though Shopify does not change the order again', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); e.fail.queue = 1
    await watch(new Date(w.state.now.getTime() + 180_000), e.deps)
    w.advance(180_000); e.forget(7401)
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, []])
    await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
  })
  it('an edit undone: B drops the page as nothing changed, and the heal removes the flag on the next tick', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); await e.tick()
    e.change(7401, o => ({ ...o, lines: o.lines.slice(0, -1) })); await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']]) // kept while its page waits
    const out = await print(w)
    expect([out.dropped.map(d => d.name), flag(w, 7401)]).toEqual([['Qimati7401'], true])
    e.forget(7401); await e.tick()
    expect(flag(w, 7401)).toBeUndefined()
  })
  it('B removes only a flag it read under the claim: one set while the slips print stays', async () => {
    const { w, watcher: e } = await parcel()
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'added', by: 'order-watch' })
    e.change(7401, o => added(o))
    const { setPrinted } = w.store
    w.store.setPrinted = async (id, fields) => { if (id === gid(7401)) await e.deps.markEdited(id, true); return setPrinted(id, fields) } // the watcher, mid-print
    await print(w)
    expect(flag(w, 7401)).toBe(true)
  })
  it('the lines not stored: the flag stays, and the next tick queues the page again', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); await e.tick()
    w.store.setPrinted = async () => false
    await print(w)
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, []])
    await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
  })
  it('the lead\'s race: a tick between B\'s settle and its lines queues a second page; the next tick flags it, outside the re-read', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); await e.tick()
    const { setPrinted } = w.store
    let once = true
    w.store.setPrinted = async (id, fields) => { if (id === gid(7401) && once) { once = false; e.change(7401, o => added(o, 2)); await e.tick() } return setPrinted(id, fields) }
    await print(w)
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([undefined, ['added']]) // B erased the flag the tick found set
    e.forget(7401); await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
  })
  it('a tick while B works the page: its queue answers already; the next tick reads the order whose page printed since', async () => {
    const { w, watcher: e } = await parcel()
    e.change(7401, o => added(o)); await e.tick()
    const { settle } = w.store
    let once = true
    w.store.settle = async (page, token, outcome) => { if (page.order_number === 7401 && once) { once = false; e.change(7401, o => added(o, 2)); await e.tick() } return settle(page, token, outcome) }
    await print(w)
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([undefined, []]) // the edit made while it printed is not on the paper
    e.forget(7401); await e.tick()
    expect([flag(w, 7401), waiting(w, 7401)]).toEqual([true, ['added']])
  })
})

// --- the three invariants over random steps ---------------------------------------------------------------------------

const rng = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648 }
const writes: readonly string[] = ['slip', 'added'] // ED-L: the pages that show the desk the lines
const pageWaits = (w: World, id: string, kinds: readonly string[]) => [...w.state.pages.values()].some(p => p.order_id === id && kinds.includes(p.kind) && WAITING_STATES.includes(p.state))
/** 1: no `added` page still to print for an open order without the flag. */
const one = (w: World) => w.state.open.filter(o => pageWaits(w, o.id, ['added']) && w.state.rows.get(o.id)?.strip.edited !== true).map(o => `1 ${o.name}`)
/** 2: a flag on an order neither held nor cancelled, In progress, with no first slip or Order edited page waiting, does not survive a tick. */
const two = (w: World) => w.state.open.filter(o => w.state.rows.get(o.id)?.strip.edited === true && !heldReason(o) && o.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS') && !pageWaits(w, o.id, writes)).map(o => `2 ${o.name}`)
/** 3: a first slip or an Order edited page printed with the current lines leaves no flag. */
const three = (w: World, out: PrintOutcome) => out.rows.filter(r => { if (!writes.includes(r.page?.kind ?? 'slip')) return false; const o = w.state.open.find(y => y.id === r.order_id); return !!o && JSON.stringify(w.row(r.order_number).lines) === JSON.stringify(slipLines(o)) && w.row(r.order_number).strip.edited === true }).map(r => `3 ${r.order_name}`)

describe('ED (lead): the three invariants over random edits, holds, releases, cancels, prints and ticks', () => {
  it('hold after every whole step and after a tick following it (one person by hand, one booked)', async () => {
    const fails: string[] = []
    for (let seed = 1; seed <= Number(process.env.ED_SEEDS ?? 60); seed++) {
      const r = rng(seed), hand = who(7400, GJ), booked = who(7500)
      const w = printWorld({ open: [hand(7401), hand(7402), booked(7501), booked(7502)], decide: decideParcel })
      await print(w)
      const e = watcher(w), log: string[] = []
      let k = 1
      for (let step = 0; step < 16; step++) {
        const open = w.state.open, x = r(), o = open[Math.floor(r() * open.length)], n = o ? num(o.name) : 0
        let printed: PrintOutcome | null = null
        if (o && x < 0.3) { const undo = r() < 0.3 && o.lines.length > 1; e.change(n, y => (undo ? { ...y, lines: y.lines.slice(0, -1) } : added(y, ++k))); log.push(`${undo ? 'undo' : 'edit'}${n}`) }
        else if (o && x < 0.4 && !heldReason(o)) { e.change(n, onHold); log.push(`hold${n}`) }
        else if (o && x < 0.5 && heldReason(o)) { e.change(n, lift); log.push(`lift${n}`) }
        else if (o && x < 0.54) { e.cancel(n); log.push(`cancel${n}`) }
        else if (x < 0.78) { w.advance(60_000); printed = await print(w).catch(cause => { if (cause instanceof NothingToPrint) return null; throw cause }); log.push('print') }
        else { await e.tick(); log.push('tick') }
        const after = [...one(w), ...(printed ? three(w, printed) : [])]
        await e.tick()
        const ticked = [...one(w), ...two(w)]
        if (after.length || ticked.length) fails.push(`seed ${seed}: after ${log.join(' ')}: ${after.join(', ')} | after a tick: ${ticked.join(', ')}`)
      }
    }
    expect(fails).toEqual([])
  }, 120_000)
})

// --- By hand ----------------------------------------------------------------------------------------------------------

const DL = { city: 'New Delhi', provinceCode: 'DL', zip: '110001' } // DTDC D: By hand applies
/** 7401 carries 7402 and 7403 by hand, In progress. */
async function hand() {
  const mk = who(7400, DL), w = printWorld({ open: [mk(7401), mk(7402), mk(7403)], decide: decideParcel })
  await print(w)
  return { w, e: watcher(w) }
}
/** By hand over the slips as they stand, the orders as Shopify has them (their lines as `readDispatchOrder` reads them, all on
 * one page unless `complete` is false) and the pages waiting in Print slips. */
function byHand(w: World, n: number, travelsWith: number[], held: number[] = [], cancelled: number[] = [], complete = true) {
  const lines = (m: number) => [...w.state.open, ...w.state.other].find(o => num(o.name) === m)!.lines
  const s = scanWorld([7401, 7402, 7403].map(m => shopOrder(m, held.includes(m) ? 'ON_HOLD' : 'IN_PROGRESS', { ...(cancelled.includes(m) ? { cancelledAt: T0.toISOString() } : {}), lines: lines(m), linesComplete: complete })), rows(w))
  const waits = [...w.state.pages.values()].filter(p => HAND_WAITS.includes(p.kind) && WAITING_STATES.includes(p.state)).map(p => p.order_id)
  const deps: ByHandDeps = { ...s.deps, waitingPages: async ids => new Set(ids.filter(id => waits.includes(id))), fulfil: input => s.deps.fulfil(input as never), store: { ...s.deps.store, markHanded: async () => undefined },
      openParcel: async (o, by) => (await s.deps.openParcel({ number: null as never, carrier: 'By hand' as never, order: o, by })).parcelId,
    addRow: async (parcelId, o, by, parcelOf) => (await s.deps.addRow(parcelId, o, by, { parcelOf, tracking: 'By hand' }))?.row ?? null }
  return fulfilByHand(gid(n), 'desk', deps, travelsWith.map(m => `Qimati${m}`)).then(out => ({ say: out.say, lines: out.lines.map(line => `${line.orderName} ${line.outcome}`), sent: s.calls.filter(c => c.startsWith('fulfil')) }))
}
const say = (n: number) => `Qimati${n} was edited after its slip printed. Its new slip has not printed yet. Open Print slips and press Print, then try again. If nothing prints, wait 3 minutes and press Print again.`

describe('ED (lead): By hand refuses a parcel holding an order edited since its page printed', () => {
  it('the order itself edited: refused, nothing sent', async () => {
    const { w, e } = await hand()
    e.change(7401, o => added(o)); await e.tick()
    expect(await byHand(w, 7401, [7402, 7403])).toEqual({ say: say(7401), lines: [], sent: [] })
  })
  it('an order it would send edited: the whole parcel refused, naming it; once its page prints, all of it goes', async () => {
    const { w, e } = await hand()
    e.change(7403, o => added(o)); await e.tick()
    expect(await byHand(w, 7401, [7402, 7403])).toEqual({ say: say(7403), lines: [], sent: [] })
    await print(w)
    expect((await byHand(w, 7401, [7402, 7403])).sent).toEqual(['fulfil fo7401', 'fulfil fo7402', 'fulfil fo7403'])
  })
  it('an edited order that is held or cancelled is left with its own line; the rest goes', async () => {
    const { w, e } = await hand()
    e.change(7402, o => added(onHold(o))); e.change(7403, o => added(o)); await e.tick()
    e.cancel(7403); await e.tick()
    expect([flag(w, 7402), flag(w, 7403)]).toEqual([true, true])
    expect((await byHand(w, 7401, [], [7402], [7403])).lines).toEqual(['Qimati7401 fulfilled', 'Qimati7402 left', 'Qimati7403 left'])
  })
})

describe('ED2 (lead): By hand also compares the lines itself, as the watcher does (before its pass, or while it is down)', () => {
  it('the order itself edited, no flag yet: refused, nothing sent', async () => {
    const { w, e } = await hand()
    e.change(7401, o => added(o))
    expect([flag(w, 7401), await byHand(w, 7401, [7402, 7403])]).toEqual([undefined, { say: say(7401), lines: [], sent: [] }])
  })
  it('an order it would send edited (a piece taken off), no flag yet: the whole parcel refused, naming it', async () => {
    const { w, e } = await hand()
    e.change(7403, o => ({ ...o, lines: o.lines.map(line => ({ ...line, quantity: 1, unfulfilledQuantity: 1 })) }))
    expect([flag(w, 7403), await byHand(w, 7401, [7402, 7403])]).toEqual([undefined, { say: say(7403), lines: [], sent: [] }])
  })
  it('held or cancelled, edited, no flag: each keeps its own line, as the order asked for and as one in its parcel', async () => {
    const { w, e } = await hand()
    e.change(7402, o => added(onHold(o))); e.change(7403, o => added(o)); e.cancel(7403)
    expect((await byHand(w, 7401, [], [7402], [7403])).lines).toEqual(['Qimati7401 fulfilled', 'Qimati7402 left', 'Qimati7403 left'])
    const own = await hand()
    own.e.change(7401, o => added(onHold(o)))
    expect((await byHand(own.w, 7401, [7402, 7403], [7401])).say).toMatch(/^Qimati7401 is on hold \(/)
    own.e.change(7401, o => added(o)); own.e.cancel(7401)
    expect((await byHand(own.w, 7401, [7402, 7403], [], [7401])).say).toBe('Qimati7401 is cancelled. Do not send it.')
  })
  it('a row printed by the old code (no lines), or lines that did not all arrive: the flag alone decides', async () => {
    for (const old of [true, false]) { // the old code's rows; or Shopify's lines on more than one page (`linesComplete` false)
      const { w, e } = await hand()
      e.change(7401, o => added(o)); e.change(7403, o => added(o, 2))
      if (old) for (const m of [7401, 7403]) w.state.rows.get(gid(m))!.lines = null
      expect((await byHand(w, 7401, [7402, 7403], [], [], old)).sent).toEqual(['fulfil fo7401', 'fulfil fo7402', 'fulfil fo7403'])
    }
    const { w, e } = await hand(), r = w.state.rows.get(gid(7401))!
    e.change(7401, o => added(o)); r.lines = null; r.strip = { ...r.strip, edited: true } // a flag on a row without lines
    expect(await byHand(w, 7401, [7402, 7403])).toEqual({ say: say(7401), lines: [], sent: [] })
  })
})

describe('ED-L (lead): only a first slip or an Order edited page stores the lines and removes the flag', () => {
  it('an edit lands, a club page of the order prints before the tick: the lines stay, the Order edited page follows, no door sends before it', async () => {
    const { w, e } = await hand()
    e.change(7401, onHold); await e.tick() // the watcher hands the parcel to 7402: its club page waits
    e.change(7402, o => added(o, 5)) // 09:59, and Print is pressed before the next tick
    const before = w.row(7402).lines
    const club = await print(w)
    expect([club.rows.map(r => `${r.order_number} ${r.page?.kind}`), w.row(7402).lines, flag(w, 7402)]).toEqual([['7402 club'], before, undefined])
    await e.tick()
    expect([flag(w, 7402), waiting(w, 7402)]).toEqual([true, ['added']])
    expect(await byHand(w, 7402, [7403], [7401])).toEqual({ say: say(7402), lines: [], sent: [] })
    const edit = await print(w)
    expect([edit.rows.map(r => [r.order_number, r.page?.kind, r.page?.detail.added]), flag(w, 7402)]).toEqual([[[7402, 'added', [{ title: 'Earrings', sku: 'ER5', quantity: 1 }]]], undefined])
    expect((await byHand(w, 7402, [7403], [7401])).sent).toEqual(['fulfil fo7402', 'fulfil fo7403'])
  })
  it('an order packed, held, edited, released: one request prints its released page, then its Order edited page; nothing after', async () => {
    const { w, e } = await hand()
    e.change(7402, onHold); await e.tick()
    e.change(7402, o => added(o, 6)); await e.tick()
    e.change(7402, lift); await e.tick()
    expect([flag(w, 7402), waiting(w, 7402)]).toEqual([true, ['added', 'released']])
    expect(await byHand(w, 7401, [7403])).toMatchObject({ sent: ['fulfil fo7401', 'fulfil fo7403'] }) // its released page waits: left
    const out = await print(w), fresh = w.state.open.find(o => num(o.name) === 7402)!
    expect(out.rows.filter(r => r.order_number === 7402).map(r => [r.page?.kind, r.page?.detail.added ?? null])).toEqual([['released', null], ['added', [{ title: 'Earrings', sku: 'ER6', quantity: 1 }]]])
    expect([flag(w, 7402), w.row(7402).lines, w.state.reported.filter(id => id === 'fo7402').length]).toEqual([undefined, slipLines(fresh), 2]) // its first slip and this release
    await e.tick()
    expect(waiting(w, 7402)).toEqual([])
  })
  it('R7.8: printed HOLD only, packed from that slip into the new order\'s parcel, edited while held, lifted: its release rides and prints no page, its Order edited page prints; only that one stores the lines and removes the flag; the scan stops until both have printed', async () => {
    const w = printWorld({ open: [onHold(as(7315))], decide: decideParcel }), e = watcher(w)
    await print(w) // 7315: HOLD slip, the only paper with its items
    w.advance(3_600_000); w.state.open.push(as(7319))
    await print(w) // 7319 books X1; 7315 goes in its parcel from hold
    e.change(7315, o => added(o, 7)); await e.tick() // held: the flag, no page
    e.change(7315, lift); await e.tick()
    expect([flag(w, 7315), waiting(w, 7315)]).toEqual([true, ['added', 'released']])
    const stop = 'Qimati7315 was edited after its slip printed. Its new slip has not printed yet. Open Print slips and press Print, then scan again. If nothing prints, wait 3 minutes and press Print again.'
    expect(await scan(w, X1, rows(w), true)).toMatchObject({ out: { tone: 'red', say: stop }, shown: ['7319 plain'], sent: [] })
    const calls = spy(w, 7315), out = await print(w), fresh = w.state.open.find(o => num(o.name) === 7315)!
    // R4.5 (owner, 8 Dec): it rides on 7319's booked number, so its release prints no page; it is still written and marked In progress
    expect(out.rows.filter(r => r.order_number === 7315).map(r => [r.page?.kind, r.page?.detail.added ?? null])).toEqual([['added', [{ title: 'Earrings', sku: 'ER7', quantity: 1 }]]])
    expect(out.dropped).toEqual([{ name: 'Qimati7315', reason: `released: rides on Qimati7319 (${X1}), no new page` }])
    expect([w.row(7315).held_at, w.row(7315).strip.ridesOn?.order, w.state.reported.includes('fo7315')]).toEqual([null, 7319, true])
    expect([calls, flag(w, 7315), w.row(7315).lines]).toEqual([['settle released', 'settle added', 'no lines', 'lines', 'edited null'], undefined, slipLines(fresh)])
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7315, 7319])
    await e.tick()
    expect(waiting(w, 7315)).toEqual([])
  })
  it('the lines write fails twice, then goes through: stored, flag removed, nothing queued; three failures leave the flag and the page comes again', async () => {
    for (const fails of [2, 3]) {
      const { w, watcher: e } = await parcel()
      e.change(7401, o => added(o)); await e.tick()
      const { setPrinted } = w.store
      let left = fails
      w.store.setPrinted = async (id, fields) => (id === gid(7401) && left-- > 0 ? false : setPrinted(id, fields))
      await print(w)
      await e.tick()
      expect([fails, flag(w, 7401), waiting(w, 7401)]).toEqual(fails === 2 ? [2, undefined, []] : [3, true, ['added']])
    }
  })
  it('a row without lines (printed by the old code) gets them from any page', async () => {
    const mk = who(7400, GJ), w = printWorld({ open: [mk(7401)], decide: decideParcel })
    seedRow(w, w.state.open[0], { carrier: 'Tirupati' }, T0.toISOString(), 'PACK')
    await w.store.queuePage({ orderId: gid(7401), orderNumber: 7401, kind: 'club', by: 'order-watch' })
    expect(w.row(7401).lines).toBeNull()
    await print(w)
    expect(w.row(7401).lines).toEqual(slipLines(w.state.open[0]))
  })
})
