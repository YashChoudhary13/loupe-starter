import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { addressHash, react } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { slip } from '@/lib/slips/render'
import { as, cancelled, packing, print, rows, scan, swap, X1, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

const a = 7321, b = 7322, c = 7323
beforeEach(() => vi.stubEnv('OWNER_CANCEL', 'on'))
afterEach(() => vi.unstubAllEnvs())
function stop(w: World) {
  cancelled(w, a)
  for (const row of w.state.rows.values()) {
    row.strip.ownerCancel = { number: X1, note: 'Pickup', ...(row.order_number !== a ? { parcel: a } : {}) }
    row.strip.ownerMembers = [...w.state.rows.values()].map(r => r.order_number)
  }
}
// Model only the SQL handoff. D222-checks.sql exercises the actual locked page inserts.
async function reverse(w: World, courier: 'DTDC' | 'Delhivery' = 'DTDC') {
  for (const row of w.state.rows.values()) {
    delete row.strip.ownerCancel
    delete row.strip.ownerMembers
    const n = row.order_number
    const receipt = w.pagesOf(n).find(p => p.detail.frozen === X1)
    if (n === a) await w.store.queuePage({ orderId: gid(a), orderNumber: a, kind: row.held_at ? 'released' : 'courier', detail: { courier, replacement: true }, by: 'owner' })
    else if (receipt && receipt.kind !== 'slip') await w.store.queuePage({ orderId: gid(n), orderNumber: n, kind: receipt.kind, detail: receipt.kind === 'released' ? { rejoin: a } : {}, by: 'owner' })
  }
  w.advance(60_000)
  return print(w)
}
async function instruction(w: World, kind: 'address' | 'released') {
  const fresh = w.state.open.find(o => o.id === gid(b))!
  expect(react(w.row(b), { ...fresh, closed: false, cancelledAt: null, fulfillments: [] }, w.state.now,
    { compareFrom: T0.toISOString(), officeClosed: false })).toContainEqual({ do: 'queue', kind })
  await w.store.queuePage({ orderId: gid(b), orderNumber: b, kind, by: 'watch' })
  const before = structuredClone(w.row(b))
  const out = await print(w)
  expect(w.row(b)).toEqual(before)
  expect(out.rows).toHaveLength(1)
  expect(out.rows[0].page?.detail.frozen).toBe(X1)
  expect(out.booked).toEqual({})
  const html = slip(out.rows[0], fresh)
  expect(html).toContain('DTDC booking cancelled (Pickup). Do not book.')
  expect(html).toContain('<b>STOP</b>')
  expect(html).not.toMatch(/>PACK<|Travels with|Address changed|In progress|Ship to|Items/)
}
it('B1 keeps the old hash, then places the moved rider on its own address page and label', async () => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  expect(w.row(b).strip.ridesOn?.number).toBe(X1)
  stop(w)
  const moved = packing(order(b))
  swap(w, b, () => moved)
  await instruction(w, 'address')
  expect(w.row(b).address_key).not.toBe(addressHash(moved))
  const out = await reverse(w)
  const x = w.row(a).strip.tracking!.number, y = w.row(b).strip.tracking!.number
  expect(new Set([x, y, X1]).size).toBe(3)
  expect(out.rows.map(r => [r.order_number, r.page?.kind, r.page?.number])).toEqual([[a, 'courier', x], [b, 'address', y]])
  expect(w.row(b).address_key).toBe(addressHash(moved))
  expect(w.row(b).strip.ridesOn).toBeUndefined()
  expect((await scan(w, x, rows(w), true)).sent).toEqual([a])
  expect((await scan(w, y, rows(w), true)).sent).toEqual([b])
})
it.each(['DTDC', 'Delhivery', 'retry'] as const)('B2 keeps both marks until real placement (%s)', async courier => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel, delhivery: {} })
  await print(w)
  swap(w, b, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
  w.state.open.push(as(c))
  w.advance(3_600_000)
  await print(w)
  stop(w)
  swap(w, b, o => ({ ...o, financialStatus: 'PAID' }))
  await instruction(w, 'released')
  expect(w.row(b).strip.takenOut).toEqual({ order: a, number: X1 })
  expect(w.row(b).held_at).toBeTruthy()
  if (courier === 'retry') {
    const failure = new CourierError('account', 'No numbers left.', 'NO_SERIES_AVAILABLE')
    w.dtdc!.answers.book.push(failure, failure)
    expect((await reverse(w)).rows).toEqual([])
    expect(w.pagesOf(b).at(-1)).toMatchObject({ kind: 'released', state: 'red', red_kind: 'wait' })
    expect(w.row(b).strip.takenOut).toEqual({ order: a, number: X1 })
    expect(w.row(b).held_at).toBeTruthy()
    w.advance(6 * 60_000)
  }
  const out = courier === 'retry' ? await print(w) : await reverse(w, courier)
  const replacement = w.row(a).strip.tracking!.number
  expect(replacement).not.toBe(X1)
  expect(out.rows.filter(r => r.order_number === b).map(r => r.page?.kind)).toEqual(['released'])
  expect(w.row(b).strip.ridesOn?.number).toBe(replacement)
  expect(w.row(b).strip.words).toContain('Put its pieces back')
  expect(w.row(b).strip.takenOut).toBeFalsy()
  expect(w.row(b).held_at).toBeNull()
  expect((await scan(w, replacement, rows(w), true)).sent).toEqual([a, b, c])
})
it('freezes club and courier work together, preserving the original detail', async () => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  stop(w)
  for (const kind of ['club', 'courier'] as const) await w.store.queuePage({ orderId: gid(b), orderNumber: b, kind, by: 'watch', detail: { courier: 'DTDC' } })
  const out = await print(w)
  expect(out.rows.map(r => r.page?.kind).sort()).toEqual(['club', 'courier'])
  expect(w.pagesOf(b).filter(p => p.detail.frozen === X1).map(p => p.detail.courier)).toEqual(['DTDC', 'DTDC'])
})
it('merges a carrier release with Change courier, booking only once and reprinting its rider', async () => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  stop(w)
  w.row(a).held_at = T0.toISOString()
  await w.store.queuePage({ orderId: gid(a), orderNumber: a, kind: 'released', by: 'watch' })
  await print(w)
  expect(w.row(a).held_at).toBeTruthy()
  const out = await reverse(w)
  expect(out.rows.map(r => r.page?.kind)).toEqual(['released', 'courier'])
  expect(w.row(a).held_at).toBeNull()
  expect(w.dtdc!.calls.book).toHaveLength(2)
  expect(w.row(b).strip.ridesOn?.number).toBe(w.row(a).strip.tracking?.number)
})
