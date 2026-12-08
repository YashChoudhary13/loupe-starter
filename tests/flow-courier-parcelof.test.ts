import { describe, expect, it } from 'vitest'
import { decideParcel } from '@/lib/slips/club'
import { num } from '@/lib/slips/plan'
import { printSlips } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { gid, printWorld, sameAs } from './helpers/print-world'
import { handRows } from '@/lib/flow/summary'

// review-ed: booked seed 690 replayed by hand, the stored record of 7301 after each print.
type World = ReturnType<typeof printWorld>
const as = (m: number) => sameAs(7300, m)
const fo = (o: SlipOrder, status: string, holdReasons: string[] = []) => [{ id: `fo${num(o.name)}`, status, holdReasons }]
const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: fo(o, 'ON_HOLD', ['other']).map(f => ({ ...f, holdCodes: ['OTHER'] })) })
const packing = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: fo(o, 'IN_PROGRESS') })
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: fo(o, 'OPEN') })
const swap = (w: World, n: number, f: (o: SlipOrder) => SlipOrder) => { w.state.open = w.state.open.map(o => (num(o.name) === n ? f(o) : o)) }
async function print(w: World, label: string) {
  w.advance(10 * 60_000)
  let printed: string[] = []
  try { const out = await printSlips('staff', null, w.deps); printed = out.rows.map(r => `${r.order_number} ${r.page?.kind}`) } catch (e) { if ((e as Error).name !== 'NothingToPrint') throw e }
  const reported = new Set(w.state.reported.splice(0))
  for (const o of [...w.state.open]) if (o.fulfillmentOrders.some(f => reported.has(f.id)) && o.fulfillmentStatus !== 'IN_PROGRESS') swap(w, num(o.name), packing)
  console.log(`690 ${label}: printed [${printed.join(', ')}]\n` + [7301, 7302].filter(n => w.state.rows.has(gid(n))).map(n => { const s = w.row(n).strip as unknown as Record<string, unknown> & typeof w.row extends never ? never : ReturnType<typeof w.row>['strip'] & { parcelOf?: number }; return `  ${n} carrier=${s.carrier} t=${s.tracking?.number ?? ''} rides=${s.ridesOn?.order ?? ''} parcelOf=${s.parcelOf} with=${JSON.stringify(s.with)} heldWith=${JSON.stringify(s.heldWith)} words=${JSON.stringify(s.words ?? null)}` }).join('\n'))
}
describe('review-ed: seed 690 by hand', () => {
  it('replay', async () => {
    const w = printWorld({ open: [], decide: decideParcel })
    w.state.open.push(as(7301)); await print(w, 'new7301')
    w.state.open.push(as(7302)); await print(w, 'new7302')
    await w.store.queuePage({ orderId: gid(7301), orderNumber: 7301, kind: 'courier', by: 'owner', detail: { courier: 'Speed Post' } } as never); await print(w, 'courier7301')
    swap(w, 7302, onHold)
    swap(w, 7302, lifted); (w.row(7302) as unknown as { held_at: string | null }).held_at ??= w.state.now.toISOString()
    await w.store.queuePage({ orderId: gid(7302), orderNumber: 7302, kind: 'released', by: 'watcher' } as never); await print(w, 'hold7302 lift7302')
    const hand = () => handRows(w.state.open, [...w.state.rows.values()].filter(r => w.state.open.some(o => o.id === r.order_id)) as never, [...w.state.pages.values()] as never, w.state.now).map(h => `${h.orderName} ${h.courier} with [${h.travelsWith}] waiting [${h.waiting}]`)
    console.log('690 hand list after the release:', JSON.stringify(hand()))
    // the owner then moves 7302 (now on its own DTDC number) to India Post
    await w.store.queuePage({ orderId: gid(7302), orderNumber: 7302, kind: 'courier', by: 'owner', detail: { courier: 'Speed Post' } } as never); await print(w, 'courier7302 (Speed Post)')
    console.log('690 hand list after 7302 moved to India Post:', JSON.stringify(hand()))
    expect(hand()).toEqual(['Qimati7301 India Post with [] waiting []', 'Qimati7302 India Post with [] waiting []']) // two parcels, two numbers to type
  })
})
