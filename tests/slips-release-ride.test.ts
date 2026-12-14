import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { as, cancelled, onHold, print, rows, scan, swap, X1 } from './helpers/club-world'
import { printWorld } from './helpers/print-world'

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
  it('D212: with the paper watch on, a quiet release has no paper to wait for, so it is still marked In progress at once', async () => {
    const w = printWorld({ open: [onHold(as(7314))], decide: decideParcel })
    await print(w); w.advance(3_600_000); w.state.open.push(as(7315)); await print(w)
    swap(w, 7314, lift); await release(w, 7314)
    w.deps.paperWatch = true
    await expect(print(w)).resolves.toMatchObject({ printed: 0, batchId: null })
    expect(w.state.reported.includes('fo7314')).toBe(true); expect(w.row(7314).progress).toBe('marked')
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
