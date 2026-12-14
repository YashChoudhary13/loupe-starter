import { describe, expect, it, vi } from 'vitest'
import { decideParcel } from '@/lib/slips/club'
import { printSlips, select } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import { parseSingleOrder, singleDeps } from '@/lib/slips/single'
import { onHold, packing, swap } from './helpers/club-world'
import { gid, order, printWorld, seedRow } from './helpers/print-world'

const printOne = (w: ReturnType<typeof printWorld>, number: number) => printSlips('operator', null, w.deps, number)

describe('Print one order', () => {
  it('books and renders only its target; other fresh orders and due pages stay untouched', async () => {
    const w = printWorld({ open: [order(10), order(20), order(30)], decide: decideParcel })
    const selected = await select(w.deps, null), oldBatch = await w.store.createBatch({ by: 'other', fromNumber: null })
    const old = selected.rows.find(r => r.order.id === gid(10))!
    await w.store.claimNew(oldBatch, [{ orderId: old.order.id, orderName: old.order.name, orderNumber: 10, mark: old.mark, strip: old.strip, windowDay: null }], 'other')
    const previous = structuredClone(w.pagesOf(10))
    const bulkClaim = vi.spyOn(w.store, 'claimDue'), waitingClaim = vi.spyOn(w.store, 'claimWaiting')
    const out = await printOne(w, 20)
    expect(out).toMatchObject({ printed: 1, baseline: 0, left: 0, booked: { Qimati20: expect.any(String) } })
    expect(out.rows.map(r => r.order_number)).toEqual([20])
    expect(w.pagesOf(10)).toEqual(previous)
    expect(w.state.rows.has(gid(30))).toBe(false)
    expect(w.state.reported).toEqual(['fo20'])
    expect(bulkClaim).not.toHaveBeenCalled(); expect(waitingClaim).not.toHaveBeenCalled()
    const batchPages = [...w.state.pages.values()].filter(p => p.batch_id === out.batchId)
    expect(batchPages.map(p => p.order_number)).toEqual([20])
    const html = renderSlipDocument({ rows: out.rows, orders: out.orders, title: 'One slip', printedBy: 'operator', printedAt: out.printedAt, backHref: '/' })
    expect(html).toContain('Qimati20'); expect(html).not.toMatch(/Qimati10|Qimati30/)
  })

  it('refuses an open customer group before rows, batches, claims or courier calls', async () => {
    const first = order(20), other = order(30, { phone: first.phone })
    const w = printWorld({ open: [first, other], decide: decideParcel })
    await expect(printOne(w, 20)).rejects.toThrow(/Print all.*club/i)
    expect(w.state.rows.size).toBe(0); expect(w.state.batches).toEqual([]); expect(w.dtdc!.calls.book).toEqual([])
  })

  it('refuses a linked first print even when its partner already has a booking', async () => {
    const first = order(20), partner = order(10, { phone: first.phone })
    const w = printWorld({ open: [partner, first], decide: decideParcel })
    seedRow(w, partner, { tracking: { number: 'X9000000010', addressKey: 'k' } })
    await expect(printOne(w, 20)).rejects.toThrow(/Print all.*club/i)
    expect(w.state.rows.size).toBe(1); expect(w.dtdc!.calls.book).toEqual([])
  })

  it('refuses a historical carrier naming the target even when absent from open orders', async () => {
    const w = printWorld({ open: [order(20)], decide: decideParcel })
    seedRow(w, order(10), { with: [{ number: 20, status: 'HOLD' }] })
    await expect(printOne(w, 20)).rejects.toThrow(/Print all.*club/i)
    expect(w.state.rows.has(gid(20))).toBe(false); expect(w.state.batches).toEqual([])
  })
  it.each(['own', 'reverse'])('refuses a persisted %s hand-parcel link before mutations', async direction => {
    const w = printWorld({ open: [order(20)] })
    seedRow(w, order(direction === 'own' ? 20 : 10), { parcelOf: direction === 'own' ? 10 : 20 })
    await expect(printOne(w, 20)).rejects.toThrow(/Print all.*club/i)
    expect(w.state.batches).toEqual([]); expect(w.dtdc!.calls.book).toEqual([])
  })
  it('bounds mutations and parcel booking even if a late relationship tries to expand the request', async () => {
    const w = printWorld({ open: [order(20), order(30)] }), scoped = singleDeps(w.deps, order(20))
    const calls = [
      () => scoped.store.patchStrip(gid(30), { ridesOn: null }),
      () => scoped.store.setTracking(gid(30), {}),
      () => scoped.store.queuePage({ orderId: gid(30), orderNumber: 30, kind: 'club', by: 'op' }),
      () => scoped.store.requestCancel({ orderId: gid(30), orderNumber: 30, courier: 'DTDC', number: 'X30', reason: 'club', by: 'op' }),
      () => scoped.store.setPrinted(gid(30), { mark: 'PACK' }),
      () => scoped.store.setHeld(gid(30), new Date().toISOString()),
      () => scoped.store.setProgress(gid(30), 'marked', null),
      () => scoped.store.markPage('other-page', 'token', {}),
      () => scoped.store.claimDue('token'),
      () => scoped.store.claimOne('token', gid(30)),
      () => scoped.store.followPage({ orderId: gid(20), orderNumber: 20, kind: 'courier', by: 'op' }, 'token'),
      () => scoped.reportProgress('fo30', 'packing'),
      () => scoped.couriers.DTDC!.book({ reference: 'Qimati20', orders: [order(20), order(30)], pieces: 4 }),
      () => scoped.couriers.DTDC!.book({ reference: 'Qimati20', orders: [order(20)], pieces: 4 }),
    ]
    for (const call of calls) await expect(call()).rejects.toThrow(/Use Print all/)
    expect(w.state.rows.size).toBe(0); expect(w.state.pages.size).toBe(0); expect(w.state.reported).toEqual([])
    expect(w.dtdc!.calls.book).toEqual([]); expect(w.state.cancels).toEqual([])
  })

  it('retries only a due target first page, leaving another queued order alone', async () => {
    const w = printWorld({ open: [order(20)], carriers: { '400001': null } })
    expect((await printOne(w, 20)).printed).toBe(0)
    w.advance(5 * 60_000)
    w.state.open.push(order(30))
    w.deps.carrierFor = async () => ({ carrier: 'DTDC', dtdc: 'served', delhivery: 'not asked' })
    expect((await printOne(w, 20)).rows.map(r => r.order_number)).toEqual([20])
    expect(w.state.rows.has(gid(30))).toBe(false)
  })

  // Owner, 14 Dec 2026 (10002): a hold he released reprinted its HOLD slip from Print one; the In progress page needed Print all.
  const released = async () => {
    const w = printWorld({ open: [onHold(order(20)), order(30)], decide: decideParcel })
    await printSlips('operator', null, w.deps) // 20 prints HOLD, 30 prints PACK
    expect(w.row(20).mark).toBe('HOLD'); expect(w.row(20).held_at).toBeTruthy()
    swap(w, 20, packing); w.advance(60_000)
    await w.store.queuePage({ orderId: gid(20), orderNumber: 20, kind: 'released', by: 'order-watch' })
    return w
  }
  it('prints a released hold\'s In progress page alone: booked, hold cleared, nothing else claimed', async () => {
    const w = await released()
    w.state.open.push(order(40)) // a fresh order that must stay waiting
    const before30 = structuredClone(w.pagesOf(30)), bulkClaim = vi.spyOn(w.store, 'claimDue')
    const out = await printOne(w, 20)
    expect(out).toMatchObject({ printed: 1, booked: { Qimati20: expect.any(String) } })
    expect(out.rows.map(r => r.order_number)).toEqual([20])
    expect(w.row(20).mark).toBe('PACK'); expect(w.row(20).held_at).toBeNull()
    expect(w.row(20).strip.tracking?.number).toBe(out.booked.Qimati20)
    expect(w.pagesOf(20).map(p => [p.kind, p.state])).toEqual([['slip', 'printed'], ['released', 'printed']])
    expect(w.pagesOf(30)).toEqual(before30); expect(w.state.rows.has(gid(40))).toBe(false)
    expect(bulkClaim).not.toHaveBeenCalled()
    await expect(printOne(w, 20)).rejects.toThrow(/not ready/) // nothing waits now: the route sends this to the stored reprint
  })
  it('takes the Order edited page with the released page in one request, and never that page alone', async () => {
    const w = await released()
    await w.store.queuePage({ orderId: gid(20), orderNumber: 20, kind: 'added', by: 'order-watch', detail: { added: [], removed: [] } } as never)
    const page = w.pagesOf(20).find(p => p.kind === 'released')!
    Object.assign(w.state.pages.get(page.id)!, { state: 'red', red_kind: 'courier', red_since: w.state.now.toISOString(), next_try_at: null }) // waits for Retry
    await expect(printOne(w, 20)).rejects.toThrow(/not ready/)
    expect(w.pagesOf(20).find(p => p.kind === 'added')!.state).toBe('queued')
    Object.assign(w.state.pages.get(page.id)!, { state: 'queued', red_kind: null, red_since: null })
    const out = await printOne(w, 20)
    // both pages were taken in the one request: the released page printed, the empty edit page closed (nothing had changed)
    expect(out.printed).toBe(1); expect(w.pagesOf(20).map(p => [p.kind, p.state])).toEqual([['slip', 'printed'], ['released', 'printed'], ['added', 'dropped']])
  })
  it('leaves a released hold to Print all when another page of the order waits, or when it clubs', async () => {
    const w = await released()
    await w.store.queuePage({ orderId: gid(20), orderNumber: 20, kind: 'address', by: 'order-watch' })
    await expect(printOne(w, 20)).rejects.toThrow(/not ready/)
    expect(w.pagesOf(20).filter(p => p.state === 'queued').map(p => p.kind).sort()).toEqual(['address', 'released'])
    const first = onHold(order(20)), club = printWorld({ open: [first, order(30, { phone: first.phone })], decide: decideParcel })
    await printSlips('operator', null, club.deps)
    swap(club, 20, packing); await club.store.queuePage({ orderId: gid(20), orderNumber: 20, kind: 'released', by: 'order-watch' })
    await expect(printOne(club, 20)).rejects.toThrow(/Print all/)
    expect(club.pagesOf(20).find(p => p.kind === 'released')!.state).toBe('queued')
  })

  it.each([0, -1, 1.5, 100_000_000, NaN])('rejects invalid core target %s before mutations', async n => {
    const w = printWorld({ open: [order(20)] })
    await expect(printOne(w, n)).rejects.toThrow(/order number/i)
    expect(w.state.batches).toEqual([])
  })

  it('refuses combining exact selection with from-baseline selection', async () => {
    const w = printWorld({ open: [order(10), order(20)] })
    await expect(printSlips('operator', 20, w.deps, 20)).rejects.toThrow(/Print from/i)
    expect(w.state.rows.size).toBe(0)
  })

  it.each(['', '0', '-1', '1.2', '20,30', '20abc', '1e3', '100000000'])('rejects malformed input %j', input => {
    expect(() => parseSingleOrder(input)).toThrow(/order number/i)
  })
  it.each(['20', 'Qimati20', ' #20 '])('accepts one complete order number %j', input => {
    expect(parseSingleOrder(input)).toBe(20)
  })
})
