import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { as, cancelled, onHold, print, rows, scan, swap, X1 } from './helpers/club-world'
import { printWorld } from './helpers/print-world'
import { confirmPaper } from '@/lib/slips/paper-watch'

/** R4.5 (owner, 8 Dec 2026): a released hold that rides on a number already booked prints no page when the carrying slip
 * already names it as coming from hold. Review, same day: any other release still prints, and a quiet one counts as printed. */
const lift = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'OPEN', holdReasons: [] }] })
type World = ReturnType<typeof printWorld>
const release = (w: World, n: number) => w.store.queuePage({ orderId: w.row(n).order_id, orderNumber: n, kind: 'released', by: 'order-watch' })
const page = (w: World, n: number, kind: string) => [...w.state.pages.values()].filter(p => p.order_number === n && p.kind === kind).map(p => [p.state, p.batch_id, p.detail.quiet ?? null])

describe('R4.5: a released hold that rides on a booked number', () => {
  it('older, brought from hold on the carrying slip: no page; it rides, is In progress, the scan sends both', async () => {
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w) // 7314: HOLD slip
    w.advance(3_600_000); w.state.open.push(as(7315)); await print(w) // 7315 books X1, brings 7314 from hold
    swap(w, 7314, lift); await release(w, 7314)
    await expect(print(w)).resolves.toMatchObject({ printed: 0, batchId: null, dropped: [{ name: 'Qimati7314', reason: `released: rides on Qimati7315 (${X1}), no new page` }] })
    expect(page(w, 7314, 'released')).toEqual([['printed', null, true]])
    expect([w.row(7314).held_at, w.row(7314).strip.ridesOn?.order, w.state.reported.includes('fo7314')]).toEqual([null, 7315, true])
    expect((await scan(w, X1, rows(w), true)).sent).toEqual([7314, 7315])
  })
  it('D212: with the paper watch on, a quiet release rides at once only on a slip on paper; else it waits, and goes once that slip is', async () => {
    const setUp = async () => {
      const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
      await print(w); w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
      swap(w, 7314, lift); await release(w, 7314)
      w.deps.paperWatch = true
      return w
    }
    const onPaperNow = await setUp() // the carrying slip (7315's) is on paper: quiet and marked at once, as today
    await expect(print(onPaperNow)).resolves.toMatchObject({ printed: 0, batchId: null })
    expect([page(onPaperNow, 7314, 'released'), onPaperNow.state.reported.includes('fo7314')]).toEqual([[['printed', null, true]], true])
    const w = await setUp()
    w.state.notOnPaper.add(w.row(7315).order_id) // 7315's slip was handed to the printer, not confirmed yet
    const asked: string[] = [], onPaper = w.store.onPaper
    w.store.onPaper = async id => { asked.push(id); return onPaper(id) }
    await expect(print(w)).resolves.toMatchObject({ printed: 0, batchId: null, red: [{ name: 'Qimati7314', reason: 'Rides on Qimati7315, whose slip is not on paper yet; it is released once that slip is.' }] })
    expect(asked).toEqual([w.row(7315).order_id])
    expect(w.pagesOf(7314).find(p => p.kind === 'released')).toMatchObject({ state: 'red', red_kind: 'wait', red_code: 'WAIT:7315' })
    expect([w.state.reported.includes('fo7314'), w.row(7314).held_at !== null]).toEqual([false, true]) // not In progress, still held in Loupe
    w.state.notOnPaper.clear(); w.advance(5 * 60_000) // the printer confirmed 7315's slip; the next print tries again
    await print(w)
    expect([page(w, 7314, 'released'), w.state.reported.includes('fo7314'), w.row(7314).held_at]).toEqual([[['printed', null, true]], true, null])
  })
  it('D212 (review 3, finding 4): its Order edited page prints, but that batch\'s confirmation never marks an order whose release still waits', async () => {
    const edited = (o: SlipOrder): SlipOrder => ({ ...lift(o), lines: [...o.lines, { title: 'Chain', variantTitle: null, sku: 'CB1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] })
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w); w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
    swap(w, 7314, edited) // released in Shopify, and an item added while it was held
    await release(w, 7314)
    await w.store.queuePage({ orderId: w.row(7314).order_id, orderNumber: 7314, kind: 'added', by: 'order-watch' })
    w.deps.paperWatch = true
    w.state.notOnPaper.add(w.row(7315).order_id) // 7315's slip handed, not confirmed on paper
    const outcome = await print(w)
    expect([...w.state.pages.values()].filter(p => p.order_number === 7314 && ['released', 'added'].includes(p.kind)).map(p => [p.kind, p.state, p.red_kind ?? null])).toEqual([['released', 'red', 'wait'], ['added', 'printed', null]])
    const batchPages = [...w.state.pages.values()].filter(p => p.batch_id === outcome.batchId).map(p => ({ ...p, booked_number: p.booked_number ?? null }))
    await confirmPaper(outcome.batchId!, 'paper-watch', 'slips.paper', {}, { claim: async () => true, load: async () => ({ id: outcome.batchId!, printed_by: 'office', printed_at: '2026-12-07T06:00:00Z', order_count: 1, from_number: null, rows: [], pages: batchPages }),
      rows: w.store.rows, readOrders: w.deps.readOrders, reportProgress: w.deps.reportProgress, setProgress: w.store.setProgress, clearPending: async () => undefined, record: w.store.record })
    expect(w.state.reported.includes('fo7314')).toBe(false) // not In progress while its release waits on 7315's paper
  })
  it('D212, switch off: the carrying slip is never asked about; quiet and marked at once, as before', async () => {
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w); w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
    swap(w, 7314, lift); await release(w, 7314)
    w.state.notOnPaper.add(w.row(7315).order_id)
    let asked = 0
    w.store.onPaper = async () => { asked++; return false }
    await print(w)
    expect([asked, page(w, 7314, 'released'), w.state.reported.includes('fo7314')]).toEqual([0, [['printed', null, true]], true])
  })
  it('a later page of a quietly released order names no slip date: nothing printed that day, so it prints the full list', async () => {
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
    swap(w, 7314, lift); await release(w, 7314); await print(w) // quiet
    const [row] = await w.store.rows([w.row(7314).order_id])
    expect([!!row!.firstPrinted, row!.firstPaper]).toEqual([true, null])
  })
  it('the carrying slip said it stays out (a newer held order): its page prints, the only paper that puts it in the parcel', async () => {
    const w = printWorld({ open: [as(7315), onHold(as(7319))], decide: decideParcel })
    await print(w) // 7315 books X1; 7319 HOLD, stays out
    w.advance(3_600_000); swap(w, 7319, lift); await release(w, 7319)
    expect((await print(w)).rows.map(row => [row.order_number, row.page?.kind])).toEqual([[7319, 'released']])
  })
  it('a quiet release counts as its order\'s page: its carrier held and released later books again, nothing waits red', async () => {
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
    swap(w, 7314, lift); await release(w, 7314); await print(w) // quiet
    w.advance(3_600_000); swap(w, 7315, onHold); cancelled(w, 7315); w.row(7315).held_at = w.state.now.toISOString()
    w.state.open.push(as(7320)); await print(w).catch(() => null)
    w.advance(3_600_000); swap(w, 7315, lift); await release(w, 7315)
    w.advance(6 * 60_000); await print(w).catch(() => null)
    expect([...w.state.pages.values()].filter(p => p.state === 'red').map(p => [p.order_number, p.red_reason])).toEqual([])
  })
})
