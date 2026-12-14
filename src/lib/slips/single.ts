import { personKey } from './club'
import { customers, num, paid, units } from './plan'
import type { PrintDeps, PrintStore, Selection } from './print'
import type { SlipOrder, SlipStrip } from './types'

export class SinglePrintError extends Error {}
const linkedStrip = (strip: SlipStrip | undefined, number: number) => strip?.with.length || strip?.heldWith.length || strip?.ridesOn || strip?.takenOut || (strip?.parcelOf && strip.parcelOf !== number) || strip?.tracking?.boxes?.length || strip?.tracking?.resent?.length

export function parseSingleOrder(raw: string): number {
  const match = /^(?:Qimati\s*|#)?([1-9]\d{0,7})$/i.exec(raw.trim())
  if (!match) throw new SinglePrintError('Give one order number, for example 9882.')
  return Number(match[1])
}

/** Bound the normal pipeline's writes as well as its claim. Reads keep full context; a new/recovered relationship after
 * preflight cannot turn this request into another order's booking, tracking change, queue page or progress mark. */
export function singleDeps(deps: PrintDeps, order: SlipOrder): PrintDeps {
  const store = deps.store, pages = new Set<string>()
  const refuse = () => { throw new SinglePrintError(`${order.name} needs work with another slip. Use Print all.`) }
  const only = (id: string) => { if (id !== order.id) refuse() }
  const page = (id: string) => { if (!pages.has(id)) refuse() }
  const couriers = { ...deps.couriers }
  for (const id of ['DTDC', 'Delhivery'] as const) {
    const courier = deps.couriers[id]
    if (courier) {
      const guarded = Object.create(courier) as typeof courier
      guarded.book = async parcel => { if (parcel.orders.length !== 1 || parcel.pieces !== units(order)) refuse(); parcel.orders.forEach(o => only(o.id)); return courier.book(parcel) }
      couriers[id] = guarded
    }
  }
  return { ...deps, couriers,
    reportProgress: async (id, note) => { if (!order.fulfillmentOrders.some(fo => fo.id === id)) refuse(); return deps.reportProgress(id, note) },
    store: { ...store,
      rows: async ids => { const rows = await store.rows(ids); if (rows.some(row => row.order_id === order.id && linkedStrip(row.strip, num(order.name)))) refuse(); return rows },
      claimNew: async (batch, rows, by) => { rows.forEach(row => only(row.orderId)); return store.claimNew(batch, rows, by) },
      claimDue: async () => refuse(), claimWaiting: async () => [],
      claimOne: async (token, id) => {
        only(id); const claimed = await store.claimOne(token, id)
        for (const p of claimed) { only(p.order_id); if (p.kind !== 'slip' && p.kind !== 'released' && p.kind !== 'added') refuse(); pages.add(p.id) }
        return claimed
      },
      markPage: async (id, token, fields) => { page(id); return store.markPage(id, token, fields) },
      unclaim: async (ids, token) => { ids.forEach(page); return store.unclaim(ids, token) },
      setTracking: async (id, tracking, patch) => { only(id); return store.setTracking(id, tracking, patch) },
      book: async input => { only(input.orderId); page(input.pageId); if (input.riders.length || (input.rides && input.rides.order !== num(order.name))) refuse(); return store.book(input) },
      patchStrip: async (id, patch) => { only(id); return store.patchStrip(id, patch) },
      requestCancel: async input => { only(input.orderId); return store.requestCancel(input) },
      queuePage: async input => { only(input.orderId); return store.queuePage(input) },
      followPage: async () => refuse(),
      dropFirstPages: async (id, kept, reason, by) => { only(id); page(kept); return store.dropFirstPages(id, kept, reason, by) },
      settle: async (p, token, outcome) => { only(p.order_id); page(p.id); return store.settle(p, token, outcome) },
      setPrinted: async (id, fields) => { only(id); return store.setPrinted(id, fields) },
      setHeld: async (id, at) => { only(id); return store.setHeld(id, at) },
      setProgress: async (id, progress, error) => { only(id); return store.setProgress(id, progress, error) },
    },
  }
}

/** Keep the complete read for packing rules, but insert and claim only this first slip, or this order's waiting
 * "Hold -> In progress" page (owner, 14 Dec 2026). Linked first prints need the
 * coordinated bulk path: it can move tracking numbers and print waiting riders, which a one-order request must not do. */
export async function singleSelection(selection: Selection, number: number, store: Pick<PrintStore, 'rows' | 'linkedOrders'>): Promise<{ selection: Selection; orderId: string }> {
  parseSingleOrder(String(number))
  const order = selection.orders.find(o => num(o.name) === number)
  if (!order) throw new SinglePrintError(`Qimati${number} is not an open order waiting for its first slip or its released-hold page.`)
  if (!paid(order)) throw new SinglePrintError(`Qimati${number} is not paid, so its slip cannot print yet.`)
  const grouped = (customers([...selection.orders]).group.get(order.id) ?? []).some(o => o.id !== order.id)
  const same = selection.orders.some(o => o.id !== order.id && personKey(o) === personKey(order))
  const [stored] = await store.rows([order.id])
  const strip = stored?.strip
  const linked = await store.linkedOrders(number)
  if (grouped || same || linked.some(n => n !== number) || linkedStrip(strip, number)) {
    throw new SinglePrintError(`Qimati${number} is linked to another order. Use Print all so its club slips and tracking stay together.`)
  }
  return {
    orderId: order.id,
    selection: { ...selection, rows: selection.rows.filter(row => row.order.id === order.id), baseline: [], leftOut: [], unprinted: selection.rows.some(row => row.order.id === order.id) ? 1 : 0 },
  }
}
