import { guardStops } from '@/lib/flow/owner-stop'
import { heldNow, isHeld } from './plan'
import type { PrintDeps, PrintStore } from './print'
import type { Mark, Progress, SlipDocumentRow, SlipOrder } from './types'

/** Eight Shopify writes at a time (2026-10-16). */
export const MARK_AT_ONCE = 8

/** Tells Shopify one order is being packed. Only the fulfilment orders still OPEN are touched; a held order is never marked. */
export async function markInProgress(order: SlipOrder, mark: Mark | 'BASELINE', note: string, report: PrintDeps['reportProgress'], recoveryRows?: PrintStore['rows']): Promise<{ progress: Progress; error: string | null; stopped?: true }> {
  if (mark === 'BASELINE' || isHeld(mark)) return { progress: 'not_needed', error: null }
  const open = order.fulfillmentOrders.filter(fo => fo.status === 'OPEN')
  if (!open.length) return { progress: order.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS') ? 'already' : 'not_needed', error: null }
  for (const fo of open) {
    try {
      // Recovery has no printed-page claim. A stop can also land between two mutations.
      if (recoveryRows && guardStops()) {
        const [fresh] = await recoveryRows([order.id])
        if (!fresh) throw new Error('The slip could not be checked.')
        if (fresh.strip.ownerCancel) return { progress: 'not_needed', error: null, stopped: true }
      }
      await report(fo.id, note)
    } catch (cause) { return { progress: 'failed', error: cause instanceof Error ? cause.message : 'Shopify did not answer.' } }
  }
  return { progress: 'marked', error: null }
}

type ProgressRow = Pick<SlipDocumentRow, 'order_id' | 'order_name' | 'mark' | 'page'> & { strip?: SlipDocumentRow['strip'] }
export const stoppedForProgress = (row: Pick<ProgressRow, 'strip'>) => guardStops() && !!row.strip?.ownerCancel
export const retryableMark = (row: Pick<ProgressRow, 'strip'> & { progress: Progress }) => row.progress === 'failed' && !stoppedForProgress(row)

/** The pages whose print marks the order In progress: a first slip, a release that goes now (R4.5), an edit's added part (point 39). */
const MARKING = new Set(['slip', 'released', 'added'])
/** The lead, after the twin's restart proof: the office PC's print of a batch that was never on paper (the recovery print)
 * also marks In progress the orders its first print did not get to, by the first print's rules, since a slip on paper
 * whose order is not In progress is refused at the scan. Never a held or unpaid order (read now); a fulfilment order In
 * progress already is left as it is; a failed mark is stored for the batch's Retry, as at the first print. */
/** `every` (D212, a confirmation on paper, lead's ruling 4): a page of any other kind marks its order too, but only an order
 * not In progress at all yet (its first slip's mark never happened), so an edit's added part stays OPEN until its own page. */
export async function markRecovered(rows: readonly ProgressRow[], orders: readonly SlipOrder[], by: string,
  deps: Pick<PrintStore, 'rows' | 'setProgress'> & Pick<PrintDeps, 'reportProgress'>, every = false): Promise<{ marked: string[]; failed: { name: string; error: string }[] }> {
  const byId = new Map(orders.map(order => [order.id, order])), note = `Packing slip printed from Loupe by ${by}`
  const marked: string[] = [], failed: { name: string; error: string }[] = []
  const unmarked = (id: string) => !byId.get(id)?.fulfillmentOrders.some(fo => fo.status === 'IN_PROGRESS')
  const todo = rows.filter(row => !row.page?.detail.frozen && !stoppedForProgress(row) && (MARKING.has(row.page?.kind ?? '') || (every && unmarked(row.order_id))) && row.mark !== 'BASELINE' && byId.has(row.order_id) && !heldNow(byId.get(row.order_id)!))
  for (let start = 0; start < todo.length; start += MARK_AT_ONCE) {
    await Promise.all(todo.slice(start, start + MARK_AT_ONCE).map(async row => {
      const result = await markInProgress(byId.get(row.order_id)!, row.mark, note, deps.reportProgress, deps.rows)
      if (result.progress === 'not_needed') return
      await deps.setProgress(row.order_id, result.progress, result.error)
      if (result.error) failed.push({ name: row.order_name, error: result.error }); else if (result.progress === 'marked') marked.push(row.order_name)
    }))
  }
  return { marked, failed }
}

/** Marks again every order whose In-progress write failed. */
export async function retryProgress(batchId: string, rows: readonly (ProgressRow & { progress: Progress })[], by: string, deps: { readOrders: PrintDeps['readOrders']; reportProgress: PrintDeps['reportProgress']; store: Pick<PrintStore, 'rows' | 'setProgress' | 'record'> }): Promise<{ fixed: number; failed: { name: string; error: string }[] }> {
  const pending = rows.filter(retryableMark)
  if (!pending.length) return { fixed: 0, failed: [] }
  const orders = new Map((await deps.readOrders(pending.map(row => row.order_id))).map(order => [order.id, order]))
  const failed: { name: string; error: string }[] = []
  let fixed = 0
  for (const row of pending) {
    const order = orders.get(row.order_id)
    const result = order ? await markInProgress(order, row.mark, `Packing slip printed from Loupe by ${by}`, deps.reportProgress, deps.store.rows) : { progress: 'failed' as const, error: 'Shopify could not return this order.' }
    if (result.stopped) continue
    await deps.store.setProgress(row.order_id, result.progress, result.error)
    if (result.error) failed.push({ name: row.order_name, error: result.error }); else fixed++
  }
  await deps.store.record(batchId, 'slips.progress_retried', { fixed, failed: failed.map(item => item.name) }, by)
  return { fixed, failed }
}
