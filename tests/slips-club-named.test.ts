import { describe, expect, it } from 'vitest'
import { decideParcel } from '@/lib/slips/club'
import { strip } from '@/lib/slips/render'
import { as, onHold, paper, print, swap, words } from './helpers/club-world'
import { gid, order, printWorld } from './helpers/print-world'

/**
 * D228: CLUB is never printed without the orders to club with (owner, 22 Dec 2026). Eleven slips of 9 to 22 Dec said CLUB and
 * no number: the customer's other order had printed first, on its own slip, in a parcel Loupe does not book (D tracking,
 * Tirupati) or both were on hold. Invented orders only.
 */
const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' }
const DL = { city: 'New Delhi', provinceCode: 'DL', zip: '110001' }
const same = (n: number, first: ReturnType<typeof order>, changes = {}) => ({ ...order(n), phone: first.phone, shippingAddress: first.shippingAddress, ...changes })

describe('a slip never says CLUB without an order number beside it', () => {
  it.each([['Tirupati', GJ], ['D tracking', DL]] as const)('%s: the older order printed alone; the newer slip names it and says what to do', async (_, place) => {
    const first = order(7316, {}, place), w = printWorld({ open: [first], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(same(7320, first))
    await print(w)
    expect(words(w, 7320)).toBe('Same customer as 7316. If that parcel is still here, send both in one parcel.')
    expect(paper(w.row(7320))).toMatch(/^CLUB → 7316 In progress /)
    // who travels with whom is unchanged: each slip still states its own parcel
    expect(w.row(7320).strip).toMatchObject({ with: [], parcelOf: 7320 })
  })
  it('the only other order is on hold and stays out: named with its state, and never told to send both', async () => {
    const first = onHold(order(7315, {}, GJ)), w = printWorld({ open: [first], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(same(7320, first))
    await print(w)
    expect(paper(w.row(7320))).toMatch(/^CLUB → 7315 HOLD .*Stays out until staff lift its hold: 7315/)
    expect(words(w, 7320)).not.toContain('one parcel')
  })
  it('two orders, both on hold: each slip names the other and its state', async () => {
    const w = printWorld({ open: [onHold(as(7328))], decide: decideParcel })
    await print(w)
    w.advance(3_600_000); w.state.open.push(onHold(as(7329)))
    await print(w)
    expect(paper(w.row(7329))).toMatch(/^CLUB \+ HOLD → 7328 HOLD/)
  })
  it('a booked parcel whose only partner stays out prints PACK, not CLUB', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel })
    await print(w)
    expect(words(w, 7319)).toBe('Carries the number. Stays out: 7328 (on hold).')
    expect(paper(w.row(7319))).toMatch(/^PACK Carries the number/)
  })
  it('the partner left: a later page of the order no longer names it', async () => {
    const first = order(7316, {}, GJ), w = printWorld({ open: [first], decide: decideParcel })
    await print(w); w.advance(3_600_000); w.state.open.push(same(7320, first)); await print(w)
    w.state.open = w.state.open.filter(o => o.name !== 'Qimati7316')
    await w.store.queuePage({ orderId: gid(7320), orderNumber: 7320, kind: 'added', by: 'watcher' })
    swap(w, 7320, o => ({ ...o, lines: [...o.lines, { ...o.lines[0], title: 'Earrings', sku: 'ER1' }] }))
    w.advance(60_000); await print(w)
    expect(paper(w.row(7320))).not.toContain('7316')
    expect(w.row(7320).strip.others ?? null).toBeNull()
  })
  it('the page the office prints carries the names, not only the stored row', async () => {
    const first = order(7316, {}, DL), w = printWorld({ open: [first], decide: decideParcel })
    await print(w); w.advance(3_600_000); w.state.open.push(same(7320, first))
    const { rows } = await print(w)
    expect(strip(rows[0].mark, rows[0].strip)).toContain('<b>7316</b><small>In progress</small>')
  })
  it('a slip stored before this change prints PACK or HOLD when it names nobody', () => {
    const bare = { detail: '', flags: [], how: [], heldWith: [], with: [] }
    expect(strip('CLUB', bare)).toContain('<b>PACK</b>')
    expect(strip('CLUB + HOLD', bare)).toContain('<b>HOLD</b>')
    expect(strip('CLUB', { ...bare, with: [{ number: 7316, status: 'HOLD' }] })).toContain('<b>CLUB</b><i>→</i>')
  })
})
