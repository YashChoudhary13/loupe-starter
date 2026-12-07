import { scanParcel, type ScanOutcome } from '@/lib/dispatch/scan'
import { num, plan } from '@/lib/slips/plan'
import { printSlips, samePerson } from '@/lib/slips/print'
import { strip as paperStrip } from '@/lib/slips/render'
import type { SlipOrder, SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { printWorld, sameAs } from './print-world'
import { shopOrder, world as scanWorld } from './scan-world'

/** The print queue and A's scan side by side, for the tests of the club words (`paper.ts`). Invented orders only. */
export type World = ReturnType<typeof printWorld>
export type Lists = Pick<SlipStrip, 'with' | 'heldWith'>
export const P = 7315 // the one customer of a case (R0)
export const as = (m: number, changes: Partial<SlipOrder> = {}) => sameAs(P, m, changes)
export const fo = (o: SlipOrder, status: string, holdReasons: string[] = [], holdCodes: string[] = []) => [{ id: `fo${num(o.name)}`, status, holdReasons, holdCodes }]
export const onHold = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'ON_HOLD', fulfillmentOrders: fo(o, 'ON_HOLD', ['other'], ['OTHER']) })
export const packing = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: fo(o, 'IN_PROGRESS') })
export const swap = (w: World, n: number, change: (o: SlipOrder) => SlipOrder) => { w.state.open = w.state.open.map(o => (num(o.name) === n ? change(o) : o)) }

/** One print request (the button), remembering the lists the code before this change stored for every page it printed
 * (the packing-list lines of that moment). Shopify reads an order In progress next only when this request reported it
 * (`state.reported`; the lead, after scan-reviewer's S6 probe): a refused report leaves it as it was. */
export async function print(w: World, old = new Map<number, Lists>()) {
  const planned = new Map(samePerson(plan(w.state.open, () => true), w.state.open).map(row => [num(row.order.name), { with: row.strip.with, heldWith: row.strip.heldWith }]))
  const seen = w.state.reported.length
  const outcome = await printSlips('staff', null, w.deps)
  for (const row of outcome.rows) if (planned.has(row.order_number)) old.set(row.order_number, planned.get(row.order_number)!)
  const reported = new Set(w.state.reported.slice(seen))
  for (const o of [...w.state.open]) if (o.fulfillmentOrders.some(fo => reported.has(fo.id))) swap(w, num(o.name), packing)
  return outcome
}
export const rows = (w: World): SlipPrintRow[] => [...w.state.rows.values()].map(row => structuredClone(row))
/** (b): the same rows as a print before this change left them. */
export const before = (w: World, old: Map<number, Lists>): SlipPrintRow[] => rows(w).map(row => {
  const strip: SlipStrip = { ...row.strip, ...(old.get(row.order_number) ?? {}) }
  delete strip.words
  return { ...row, strip }
})
/** The watcher's cancel of the carrying order's number (R4.1, R3.8, R5.3): off the row, into its cancelled list. */
export const cancelled = (w: World, n: number) => { const t = w.row(n).strip.tracking!; w.row(n).strip = { ...w.row(n).strip, tracking: { ...t, number: '', cancelled: [t.number] } } }
/** The strip as the paper reads it (`render.ts`), tags out. */
export const paper = (row: SlipPrintRow) => paperStrip(row.mark, row.strip).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/\s+/g, ' ').trim()
export const words = (w: World, n: number) => w.row(n).strip.words

/** A's scan of one number over Shopify as the store has it now; `tap` sends the confirm sheet back; `left`: orders that
 * left the office, fulfilled with a number. Each held fulfilment order carries the holds its slip read saw (`holdCodes`),
 * as `readDispatchOrder` gives them (an id and the raw reason), so the scan and the paper meet the same holds. */
export async function scan(w: World, number: string, stored: SlipPrintRow[], tap = false, left: [SlipOrder, string][] = []) {
  const detail = (o: SlipOrder) => ({ phone: o.phone, financialStatus: o.financialStatus, shippingAddress: { ...o.shippingAddress!, address2: o.shippingAddress!.address2 ?? null, provinceCode: o.shippingAddress!.provinceCode ?? null },
    ...(o.fulfillmentOrders.some(fo => fo.status === 'ON_HOLD') ? { fulfillmentOrders: o.fulfillmentOrders.map(fo => ({ id: fo.id, status: fo.status, canFulfil: fo.status === 'OPEN' || fo.status === 'IN_PROGRESS', remaining: 2, locationId: 'loc1', complete: true,
      holds: (fo.holdCodes ?? []).map((reason, i) => ({ id: `${fo.id}-h${i}`, reason })) })) } : {}) })
  const shop = scanWorld([...w.state.open.map(o => shopOrder(num(o.name), o.fulfillmentStatus === 'ON_HOLD' ? 'ON_HOLD' : o.fulfillmentStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'OPEN', detail(o))),
    ...left.map(([o, sent]) => shopOrder(num(o.name), 'CLOSED', { ...detail(o), fulfillmentStatus: 'FULFILLED', fulfillments: [{ id: `f${o.name}`, status: 'SUCCESS', tracking: [{ company: 'DTDC', number: sent }] }] }))], stored)
  let out = await scanParcel(number, 'desk', shop.deps)
  const shown = kinds(out)
  if (tap && out.confirm) out = await scanParcel(number, 'desk', shop.deps, out.confirm)
  const sent = [...shop.shop.values()].filter(o => o.fulfillments.some(f => f.tracking.some(t => t.number === number))).map(o => num(o.name)).sort()
  return { out, shown, sent }
}
export const kinds = (out: ScanOutcome) => (out.confirm ? out.confirm.lines.map(line => `${num(line.orderId)} ${line.kind}`) : out.lines.map(line => `${num(line.orderName)} ${line.tone}`))
export const X1 = 'X9000000001', X2 = 'X9000000002'
export const ON_HOLD = 'On hold in Shopify.'
