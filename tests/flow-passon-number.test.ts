import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { gid, printWorld, sameAs, T0 } from './helpers/print-world'

// review-ed probe 4: passHandClub hands a dropped club page to an order whose stale `parcelOf` names the box but which
// carries its own DTDC number now; that club page cancels the live number ('rebook') and books another.
type World = ReturnType<typeof printWorld>
const as = (m: number) => sameAs(7300, m)
const fo = (o: SlipOrder, status: string, holdReasons: string[] = []) => [{ id: `fo${num(o.name)}`, status, holdReasons }]
const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: fo(o, 'ON_HOLD', ['other']).map(f => ({ ...f, holdCodes: ['OTHER'] })) })
const packing = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: fo(o, 'IN_PROGRESS') })
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: fo(o, 'OPEN') })
const swap = (w: World, n: number, f: (o: SlipOrder) => SlipOrder) => { w.state.open = w.state.open.map(o => (num(o.name) === n ? f(o) : o)) }
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: [] })
async function tick(w: World, n: number) {
  const all = [...w.state.rows.values()], withOf = (m: number) => (all.find(r => r.order_number === m)?.strip.with ?? []).map(i => i.number)
  const find = (m: number) => [...w.state.open, ...w.state.other].find(y => num(y.name) === m)
  const travellers = [...new Set([...withOf(n), ...withOf(n).flatMap(withOf)])].filter(m => m !== n).flatMap((m): Traveller[] => {
    const r = all.find(x => x.order_number === m), y = find(m)
    return r ? [{ order_id: r.order_id, order_number: m, held_at: r.held_at ?? null, mark: r.mark, strip: r.strip, order: y ? flow(y) : null }] : []
  })
  const actions = react({ ...(w.row(n) as unknown as WatchRow), riders: [], travellers }, flow(find(n)!), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })
  for (const a of actions) {
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, by: 'order-watch' })
    if (a.do === 'held') Object.assign(w.row(n), { held_at: a.at })
  }
  return actions.map(a => (a.do === 'queue' ? `${a.kind} ${a.order?.number ?? n}` : a.do))
}
async function print(w: World, label: string) {
  w.advance(10 * 60_000)
  let printed: string[] = []
  try { const out = await printSlips('staff', null, w.deps); printed = out.rows.map(r => `${r.order_number} ${r.page?.kind}`) } catch (e) { if ((e as Error).name !== 'NothingToPrint') throw e }
  const reported = new Set(w.state.reported.splice(0))
  for (const o of [...w.state.open]) if (o.fulfillmentOrders.some(f => reported.has(f.id)) && o.fulfillmentStatus !== 'IN_PROGRESS') swap(w, num(o.name), packing)
  console.log(`P4 ${label}: printed [${printed.join(', ')}]\n` + [7301, 7302, 7303].filter(n => w.state.rows.has(gid(n))).map(n => { const s = w.row(n).strip as ReturnType<typeof w.row>['strip'] & { parcelOf?: number }; return `  ${n} carrier=${s.carrier} t=${s.tracking?.number ?? ''} cancelled=${(s.tracking?.cancelled ?? []).join('/')} rides=${s.ridesOn?.order ?? ''} parcelOf=${s.parcelOf} with=${s.with.map(i => i.number + ':' + i.status).join('/')} words=${JSON.stringify(s.words ?? null)}` }).join('\n'))
}
describe('review-ed probe 4', () => {
  it('a member that left the India Post box on its own DTDC number is handed a club page and loses its number', async () => {
    const w = printWorld({ open: [], decide: decideParcel })
    w.state.open.push(as(7301)); await print(w, 'new7301')
    w.state.open.push(as(7302), as(7303)); await print(w, 'new7302 new7303')
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'courier', by: 'owner', detail: { courier: 'Speed Post' } } as never); await print(w, 'courier7301 India Post')
    swap(w, 7302, onHold); swap(w, 7302, lifted); (w.row(7302) as unknown as { held_at: string | null }).held_at ??= w.state.now.toISOString()
    await w.store.queuePage({ orderId: gid(7302), orderNumber: 7302, kind: 'released', by: 'watcher' } as never); await print(w, 'hold7302 lift7302')
    const x2 = w.row(7302).strip.tracking?.number
    const o = w.state.open.find(y => num(y.name) === 7301)!; w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString() })
    console.log('P4 watcher on 7301 cancelled:', await tick(w, 7301))
    swap(w, 7303, onHold); console.log('P4 watcher on 7303 held:', await tick(w, 7303))
    await print(w, 'print (7303 club page)')
    console.log('P4 pages:', JSON.stringify([...w.state.pages.values()].map(p => `${p.kind} ${p.order_number} ${p.state}${p.dropped_reason ? ' (' + p.dropped_reason + ')' : ''}`)))
    await print(w, 'print again')
    console.log('P4 cancels at the courier:', JSON.stringify(w.state.cancels.map(c => `${c.orderNumber} ${c.number} ${c.reason}`)))
    expect(w.state.cancels.filter(c => c.number === x2)).toEqual([]) // 7302's own live number is never cancelled by another order's dropped page
  })
})
