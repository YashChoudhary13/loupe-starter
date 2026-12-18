import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addressHash, react } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { slip } from '@/lib/slips/render'
import { as, cancelled, packing, print, swap, X1, type World } from './helpers/club-world'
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
it('B1 preserves the old address hash and ride on the stopped instruction', async () => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  expect(w.row(b).strip.ridesOn?.number).toBe(X1)
  stop(w)
  const moved = packing(order(b))
  swap(w, b, () => moved)
  await instruction(w, 'address')
  expect(w.row(b).address_key).not.toBe(addressHash(moved))
  expect(w.row(b).strip.ridesOn?.number).toBe(X1)
})
it('B2 preserves both placement marks when payment arrives during the stop', async () => {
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
  expect(w.pagesOf(b).at(-1)).toMatchObject({ state: 'printed', detail: { frozen: X1 } })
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
it.each(['added', 'box', 'resend', 'club'] as const)('prints only the instruction for queued %s work on a stopped, unpaid rider', async kind => {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  stop(w)
  swap(w, b, o => ({ ...o, financialStatus: 'PARTIALLY_PAID' }))
  w.row(b).strip.edited = true
  const before = structuredClone(w.row(b)), reported = [...w.state.reported]
  await w.store.queuePage({ orderId: gid(b), orderNumber: b, kind, by: 'desk' })
  const out = await print(w)
  expect(out.rows[0]?.page?.detail.frozen).toBe(X1)
  const html = slip(out.rows[0], as(b))
  expect(html).toContain('<b>STOP</b>')
  expect(html).not.toMatch(/Order edited|Items|Ship to|Travels with/)
  expect(out.booked).toEqual({})
  expect(w.row(b)).toEqual(before)
  expect(w.state.reported).toEqual(reported)
})
