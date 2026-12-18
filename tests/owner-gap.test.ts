import { afterEach, expect, it, vi } from 'vitest'
import { react } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { as, onHold, packing, print, rows, scan, swap } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

const a = 7315, b = 7316
afterEach(() => vi.unstubAllEnvs())

async function separated(moved = false) {
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel, delhivery: {} })
  await print(w)
  expect(w.row(b).strip.ridesOn?.order).toBe(a)
  swap(w, b, onHold)
  await w.store.queuePage({ orderId: gid(a), orderNumber: a, kind: 'courier', detail: { courier: 'Delhivery' }, by: 'owner' })
  w.advance(60_000)
  await print(w)
  swap(w, b, () => packing(moved ? order(b) : as(b)))
  await w.store.queuePage({ orderId: gid(b), orderNumber: b, kind: 'released', by: 'watch' })
  w.advance(60_000)
  await print(w)
  expect(w.row(a).strip.with.map(item => item.number)).toContain(b)
  expect(w.row(b).strip.ridesOn).toBeUndefined()
  expect(w.row(b).strip.tracking?.number).toMatch(/^X/)
  return w
}

it.each([undefined, 'guard', 'on'])('ordinary address cancellation gap (OWNER_CANCEL=%s)', async mode => {
  vi.stubEnv('OWNER_CANCEL', mode)
  const w = await separated(true)
  const fresh = packing(as(b))
  swap(w, b, () => fresh)
  const actions = react(w.row(b), { ...fresh, closed: false, cancelledAt: null, fulfillments: [] }, w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  for (const action of actions) {
    const input = { orderId: gid(b), orderNumber: b, by: 'watch' }
    if (action.do === 'cancel') await w.store.requestCancel({ ...input, courier: action.courier, number: action.number, reason: action.reason })
    if (action.do === 'queue') await w.store.queuePage({ ...input, kind: action.kind })
  }
  expect(w.pagesOf(b)).toContainEqual(expect.objectContaining({ kind: 'address', state: 'queued' }))
  expect(w.row(b).strip.tracking?.number).toBe('')
  expect((await scan(w, w.row(a).strip.tracking!.number, rows(w), true)).sent).toEqual(mode ? [a] : [a, b])
})

it.each(['guard', 'on'])('sends A alone when B is stopped, reversed and queued, then rebooked (%s)', async mode => {
  vi.stubEnv('OWNER_CANCEL', mode)
  const w = await separated()
  const number = w.row(b).strip.tracking!.number
  const scanA = async () => (await scan(w, w.row(a).strip.tracking!.number, rows(w), true)).sent
  await w.store.requestCancel({ orderId: gid(b), orderNumber: b, courier: 'DTDC', number, reason: 'owner', by: 'agent' })
  w.row(b).strip.ownerCancel = { number, note: 'Pickup' }
  expect(await scanA()).toEqual([a])
  delete w.row(b).strip.ownerCancel
  await w.store.queuePage({ orderId: gid(b), orderNumber: b, kind: 'courier', detail: { courier: 'DTDC' }, by: 'owner' })
  expect(await scanA()).toEqual([a])
  w.advance(60_000)
  await print(w)
  expect(w.row(b).strip.tracking?.number).toMatch(/^X/)
  expect(w.row(b).strip.tracking?.number).not.toBe(number)
  expect(await scanA()).toEqual([a])
})

it('requires a real ride for a waiting page alone or a prior booking, even if the old paper names A', async () => {
  vi.stubEnv('OWNER_CANCEL', 'guard')
  const w = printWorld({ open: [as(a), as(b)], decide: decideParcel })
  await print(w)
  const x = w.row(a).strip.tracking!.number
  const stored = rows(w), partner = stored.find(r => r.order_number === b)!
  const ride = partner.strip.ridesOn
  delete partner.strip.ridesOn
  partner.strip.parcelOf = a
  Object.assign(partner, { waitingBooking: true })
  expect((await scan(w, x, stored, true)).sent).toEqual([a])
  Object.assign(partner, { waitingBooking: false })
  partner.strip.tracking = { number: '', addressKey: '', cancelled: ['X999999'] }
  expect((await scan(w, x, stored, true)).sent).toEqual([a])
  partner.strip.ridesOn = ride
  expect((await scan(w, x, stored, true)).sent).toEqual([a, b])
})
