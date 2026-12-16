/**
 * Shopify's hold notices (D217, partner item 2). A hold placed and lifted between two watcher reads leaves no mark and no
 * page, so every hold Shopify reports is recorded as it happens, and the courier-scan job refuses a parcel any of whose
 * orders had a hold after its slip printed. Topics: `fulfillment_holds/added` (one per hold, API 2025-01 and later) and
 * `fulfillment_orders/placed_on_hold` (once, when a fulfilment order goes on hold), both accepted. Pure: the parse of a
 * delivery the route has verified; the route records it (`auto-store.ts`), the job reads it back.
 *
 * Kept: the fulfilment order, the order when the payload names it, the hold's id and reason, and the time Shopify says the
 * delivery was triggered (`X-Shopify-Triggered-At`, else the time it arrived). Never the notes: they are free text.
 */
export const HOLD_TOPICS: readonly string[] = ['fulfillment_holds/added', 'fulfillment_orders/placed_on_hold']
export const HOLD_EVENT = 'shopify.hold_added'
export interface HoldNotice { fulfillmentOrder: string; at: string; topic: string; order?: string; hold?: string; reason?: string }
/** The last part of a Shopify id, a GID or a bare number alike: `gid://shopify/FulfillmentOrder/12` and `12` are one order. */
export const idTail = (id: unknown): string => (typeof id === 'string' || typeof id === 'number' ? String(id).split('/').pop() ?? '' : '')
type Raw = Record<string, unknown>
const obj = (value: unknown): Raw | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined)
const word = (value: unknown): string | undefined => (typeof value === 'string' && /^[A-Za-z_ ]{1,40}$/.test(value.trim()) ? value.trim() : undefined)
/** RFC 3339 with up to nanoseconds, as epoch ms; null when absent or unreadable. */
function triggered(value: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value.trim().replace(/(\.\d{3})\d+/, '$1'))
  return Number.isNaN(ms) ? null : ms
}

/** The notice a verified delivery of a hold topic carries, or null (another topic, or no fulfilment order to match by). The
 * per-hold topic's sample payload is not in Shopify's docs, so the documented shape of `placed_on_hold` (`fulfillment_order`
 * with its `fulfillment_holds`) and the obvious others (`fulfillment_hold`, `created_fulfillment_hold`) are all read. */
export function parseHoldNotice(topic: string, payload: unknown, triggeredAt: string | null, now: Date): HoldNotice | null {
  if (!HOLD_TOPICS.includes(topic)) return null
  const body = obj(payload) ?? {}, order = obj(body.fulfillment_order) ?? obj(body.fulfillmentOrder)
  const holds = Array.isArray(order?.fulfillment_holds) ? order.fulfillment_holds : []
  const hold = obj(body.fulfillment_hold) ?? obj(body.created_fulfillment_hold) ?? obj(holds.at(-1))
  const fulfillmentOrder = idTail(order?.id ?? hold?.fulfillment_order_id ?? body.fulfillment_order_id)
  if (!fulfillmentOrder) return null
  const ofOrder = idTail(order?.order_id ?? body.order_id), holdId = idTail(hold?.id), reason = word(hold?.reason)
  return { fulfillmentOrder, at: new Date(triggered(triggeredAt) ?? now.getTime()).toISOString(), topic, ...(ofOrder ? { order: ofOrder } : {}), ...(holdId ? { hold: holdId } : {}), ...(reason ? { reason } : {}) }
}

/** A delivery of a hold topic Loupe could not read (partner round 6, item 5): never acknowledged and dropped in silence. Kept:
 * the topic, the time, the payload's top-level key names (to see the format), and the hold's and the delivery's ids when
 * present; never a value. */
export const HOLD_UNREADABLE_EVENT = 'shopify.hold_unreadable'
export interface UnreadableNotice { topic: string; at: string; keys: string[]; hold?: string; webhook?: string }
export function unreadableNotice(topic: string, payload: unknown, webhookId: string | null, triggeredAt: string | null, now: Date): UnreadableNotice {
  const body = obj(payload), keys = Object.keys(body ?? {}).filter(key => /^[A-Za-z_]{1,40}$/.test(key)).sort().slice(0, 20)
  const hold = idTail(obj(body?.fulfillment_hold)?.id ?? obj(body?.created_fulfillment_hold)?.id), webhook = webhookId && /^[\w-]{1,80}$/.test(webhookId.trim()) ? webhookId.trim() : ''
  return { topic, at: new Date(triggered(triggeredAt) ?? now.getTime()).toISOString(), keys, ...(hold ? { hold } : {}), ...(webhook ? { webhook } : {}) }
}
/** One owner alert a day for unreadable hold notices (an `:auto:` key: the morning check reads it as told). */
export const unreadableAlert = (day: string) => ({ kind: 'left_without_scan' as const, key: `left_without_scan:auto:hold_notice:${day}`, orders: [] as number[], headline: 'A Shopify hold notice could not be read.',
  lines: ['Loupe kept its ids, not its contents. Until its format is known, a hold placed and lifted between two watcher reads may be missed.', 'Ask the owner.'] })
