import { describe, expect, it } from 'vitest'
import { personKey } from '@/lib/slips/club'
import { handCourier, handRows, type DayPage, type DaySlip } from '@/lib/flow/summary'
import type { SlipOrder, SlipStrip } from '@/lib/slips/types'

/** A random model of the hand list (D196; written by the review, review-f, round 1). Invented people and numbers only. */
const gid = (n: number) => `gid://shopify/Order/${n}`
const NOW = new Date('2026-12-07T09:00:00Z')
let seed = 7
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
const ADDR = [
  { name: 'Test Buyer', phone: null, address1: '1 Test Lane', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  // same person by R0 (personKey), another address2: the hand list's addressKey calls it a different address
  { name: 'Test Buyer', phone: null, address1: '1 Test Lane', address2: 'Near the gate', city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
  { name: 'Test Buyer', phone: null, address1: '9 Other Road', address2: null, city: 'Jaipur', provinceCode: 'RJ', zip: '302001', country: 'India' },
]
type Courier = 'D' | 'Tirupati' | 'X' | 'roll'
function strip(courier: Courier, n: number): Partial<SlipStrip> {
  if (courier === 'D') return { carrier: 'DTDC', dTracking: true }
  if (courier === 'Tirupati') return { carrier: 'Tirupati' }
  if (courier === 'roll') return { carrier: 'DTDC', roll: true }
  return { carrier: 'DTDC', tracking: { number: `X10${n}`, addressKey: 'k' } }
}
function world() {
  const count = 2 + Math.floor(rnd() * 5), base = 100
  const nums = Array.from({ length: count }, (_, i) => base + i)
  const heldAtPrint = new Set(nums.filter(() => rnd() < 0.3)), heldNow = new Set(nums.filter(() => rnd() < 0.25))
  const addr = new Map(nums.map(n => [n, rnd() < 0.7 ? ADDR[0] : pick(ADDR)]))
  const open: SlipOrder[] = nums.map(n => ({ id: gid(n), name: `Qimati${n}`, createdAt: `2026-12-0${5 + Math.floor(rnd() * 3)}T05:00:00Z`, note: heldNow.has(n) ? 'hold' : null, tags: [], email: null, phone: null,
    financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 1, customer: null, shippingAddress: addr.get(n)!, billingAddress: null, fulfillmentOrders: [{ id: `fo${n}`, status: heldNow.has(n) ? 'ON_HOLD' : 'IN_PROGRESS', holdReasons: [] }], lines: [] }))
  const slips: DaySlip[] = nums.map(n => {
    const named = nums.filter(m => m !== n && rnd() < 0.5).map(m => ({ number: m, status: heldAtPrint.has(m) ? 'HOLD' : 'Unfulfilled' }))
    const mark = heldAtPrint.has(n) ? (named.length ? 'CLUB + HOLD' : 'HOLD') : named.length ? 'CLUB' : 'PACK'
    return { order_id: gid(n), order_number: n, order_name: `Qimati${n}`, mark, progress: 'marked', strip: { detail: '', flags: [], how: [], heldWith: named.filter(x => x.status === 'HOLD').map(x => x.number), with: named, ...strip(pick(['D', 'D', 'Tirupati', 'X', 'roll'] as const), n) } }
  })
  const pages: DayPage[] = nums.flatMap(n => [{ order_id: gid(n), kind: 'slip' as const, state: 'printed' as const, claimed_at: null },
    ...(heldAtPrint.has(n) && !heldNow.has(n) && rnd() < 0.5 ? [{ order_id: gid(n), kind: 'released' as const, state: rnd() < 0.5 ? 'queued' as const : 'printed' as const, claimed_at: null }] : [])])
  return { open, slips, pages, heldNow }
}

/** Paper as plan.ts prints it under R0 (design 2.4 point 27): at each order's print, every other open same-person order
 * that exists then, HOLD when it is held then. Orders are created in number order and printed in a random order. */
function realWorld() {
  const count = 2 + Math.floor(rnd() * 4), nums = Array.from({ length: count }, (_, i) => 100 + i)
  const created = new Map(nums.map((n, i) => [n, i * 10]))
  const printedAt = new Map(nums.map(n => [n, created.get(n)! + 1 + Math.floor(rnd() * 40)]))
  // a hold from creation until `lift` (Infinity: still held now)
  const lift = new Map(nums.map(n => [n, rnd() < 0.35 ? (rnd() < 0.4 ? Infinity : created.get(n)! + Math.floor(rnd() * 60)) : -1]))
  const heldAt = (n: number, t: number) => lift.get(n)! > t
  const NOWT = 1000, heldNow = new Set(nums.filter(n => heldAt(n, NOWT)))
  const addr = new Map(nums.map(n => [n, rnd() < 0.85 ? ADDR[0] : ADDR[1]]))
  const courierOf = new Map(nums.map(n => [n, rnd() < 0.85 ? 'D' as const : 'Tirupati' as const]))
  // A HOLD slip never marks In progress; a lifted order reads OPEN until its released page prints (B's print.ts).
  const released = new Map(nums.filter(n => heldAt(n, printedAt.get(n)!) && !heldNow.has(n)).map(n => [n, rnd() < 0.5 ? 'queued' as const : 'printed' as const]))
  const status = (n: number) => heldNow.has(n) ? 'ON_HOLD' : released.get(n) === 'queued' ? 'OPEN' : 'IN_PROGRESS'
  const open: SlipOrder[] = nums.map(n => ({ id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: heldNow.has(n) ? 'hold' : null, tags: [], email: null, phone: null,
    financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 1, customer: null, shippingAddress: addr.get(n)!, billingAddress: null, fulfillmentOrders: [{ id: `fo${n}`, status: status(n), holdReasons: [] }], lines: [] }))
  const pk = new Map(open.map(o => [Number(o.name.slice(6)), personKey(o)]))
  const slips: DaySlip[] = nums.map(n => {
    const t = printedAt.get(n)!
    const named = nums.filter(m => m !== n && created.get(m)! < t && pk.get(m) === pk.get(n)).map(m => ({ number: m, status: heldAt(m, t) ? 'HOLD' : 'Unfulfilled' }))
    const mark = heldAt(n, t) ? (named.length ? 'CLUB + HOLD' : 'HOLD') : named.length ? 'CLUB' : 'PACK'
    return { order_id: gid(n), order_number: n, order_name: `Qimati${n}`, mark, progress: 'marked', strip: { detail: '', flags: [], how: [], heldWith: named.filter(x => x.status === 'HOLD').map(x => x.number), with: named, ...strip(courierOf.get(n)!, n) } }
  })
  const pages: DayPage[] = nums.flatMap(n => [{ order_id: gid(n), kind: 'slip' as const, state: 'printed' as const, claimed_at: null },
    ...(released.has(n) ? [{ order_id: gid(n), kind: 'released' as const, state: released.get(n)!, claimed_at: null }] : [])])
  // B re-plans a released order's paper when its page prints (book.ts): `with` as of now, mark without HOLD.
  for (const [n, state] of released) if (state === 'printed') {
    const s = slips.find(x => x.order_number === n)!
    const named = nums.filter(m => m !== n && pk.get(m) === pk.get(n)).map(m => ({ number: m, status: heldNow.has(m) ? 'HOLD' : 'In progress' }))
    Object.assign(s, { mark: named.length ? 'CLUB' : 'PACK', strip: { ...s.strip, with: named, heldWith: named.filter(x => x.status === 'HOLD').map(x => x.number) } })
  }
  return { open, slips, pages, heldNow }
}
/** Would the order be a row on its own: open, not held, a hand courier, paper it can be packed from, nothing waiting. */
function eligible(o: SlipOrder, s: DaySlip, pages: DayPage[], heldNow: Set<number>) {
  const mine = pages.filter(p => p.order_id === o.id && p.kind !== 'added')
  const waiting = mine.some(p => ['queued', 'working', 'red', 'question'].includes(p.state))
  const printed = mine.some(p => p.state === 'printed' && (p.kind !== 'slip' || !s.mark.includes('HOLD')))
  return !heldNow.has(s.order_number) && !!handCourier(s.strip) && !waiting && printed
}

describe('the hand list model (R6.4, design amendment 1)', () => {
  it.each([['random paper', world], ['paper as printed', realWorld]] as const)('%s: every order once, nothing held or waiting travels, travellers are the same person', (_, make) => {
    const problems = { vanished: [] as string[], twice: [] as string[], heldTravels: [] as string[], waitingTravels: [] as string[], otherPerson: [] as string[] }
    for (let run = 0; run < 3000; run++) {
      const w = make()
      const rows = handRows(w.open, w.slips, w.pages, NOW)
      const seen = new Map<string, number>()
      for (const r of rows) for (const name of [r.orderName, ...r.travelsWith, ...((r as { waiting?: string[] }).waiting ?? [])]) seen.set(name, (seen.get(name) ?? 0) + 1)
      const byName = new Map(w.open.map(o => [o.name, o]))
      const slipOf = new Map(w.slips.map(s => [s.order_name, s]))
      const dump = () => JSON.stringify({ slips: w.slips.map(s => [s.order_number, s.mark, s.strip.with, s.strip.dTracking ? 'D' : s.strip.roll ? 'roll' : s.strip.tracking?.number ?? s.strip.carrier]), held: [...w.heldNow],
        addr: w.open.map(o => [o.name, ADDR.indexOf(o.shippingAddress as never)]), pages: w.pages.filter(p => p.kind !== 'slip').map(p => [p.order_id.slice(-3), p.kind, p.state]), rows: rows.map(r => [r.orderName, r.travelsWith, r.held]) })
      for (const o of w.open) if (eligible(o, slipOf.get(o.name)!, w.pages, w.heldNow) && !seen.has(o.name)) problems.vanished.push(`${o.name} ${dump()}`)
      for (const [name, n] of seen) if (n > 1) problems.twice.push(`${name} ${dump()}`)
      for (const r of rows) for (const t of r.travelsWith) {
        const tn = Number(t.replace(/\D/g, ''))
        if (w.heldNow.has(tn)) problems.heldTravels.push(`${t} ${dump()}`)
        if (w.pages.some(p => p.order_id === gid(tn) && p.state === 'queued')) problems.waitingTravels.push(`${t} ${dump()}`)
        if (personKey(byName.get(t)!) !== personKey(byName.get(r.orderName)!)) problems.otherPerson.push(`${t} ${dump()}`)
      }
    }
    for (const [k, v] of Object.entries(problems)) expect(v.slice(0, 2), k).toEqual([])
  })
})

describe('F6: a club whose held order was released is one row, never none', () => {
  it('100 held at print (HOLD slip), 101 printed naming "100 HOLD", 100 lifted and its "Hold -> In progress" page printed', () => {
    const o = (n: number): SlipOrder => ({ id: gid(n), name: `Qimati${n}`, createdAt: '2026-12-06T05:00:00Z', note: null, tags: [], email: null, phone: null, financialStatus: 'PAID', fulfillmentStatus: 'IN_PROGRESS', total: 1,
      customer: null, shippingAddress: ADDR[0], billingAddress: null, fulfillmentOrders: [{ id: `fo${n}`, status: 'IN_PROGRESS', holdReasons: [] }], lines: [] })
    const base = { detail: '', flags: [], how: [], carrier: 'DTDC' as const, dTracking: true }
    // B's print of the released page re-plans 100's paper (book.ts `patch(... with: planned.strip.with)`, mark CLUB);
    // 101's paper is as it printed while 100 was held.
    const slips: DaySlip[] = [
      { order_id: gid(100), order_number: 100, order_name: 'Qimati100', mark: 'CLUB', progress: 'marked', strip: { ...base, heldWith: [], with: [{ number: 101, status: 'In progress' }] } },
      { order_id: gid(101), order_number: 101, order_name: 'Qimati101', mark: 'CLUB', progress: 'marked', strip: { ...base, heldWith: [100], with: [{ number: 100, status: 'HOLD' }] } },
    ]
    const pages: DayPage[] = [
      { order_id: gid(100), kind: 'slip', state: 'printed', claimed_at: null }, { order_id: gid(100), kind: 'released', state: 'printed', claimed_at: null },
      { order_id: gid(101), kind: 'slip', state: 'printed', claimed_at: null },
    ]
    // 101's slip told the desk to bring 100 along while it was held (point 24): 100 travels in 101's parcel.
    expect(handRows([o(100), o(101)], slips, pages, NOW).map(row => [row.orderName, row.travelsWith])).toEqual([['Qimati101', ['Qimati100']]])
  })
})
