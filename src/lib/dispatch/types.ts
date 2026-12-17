import type { SlipAddress, SlipLine } from '@/lib/slips/types'

export const CARRIERS =['DTDC', 'Delhivery', 'India Post', 'Tirupati Courier'] as const
export type Carrier = (typeof CARRIERS)[number]
export type ParcelOrderStatus = 'staged' | 'pushing' | 'fulfilled' | 'failed'

/** One listed Shopify order. `addressKey` is a hash that only answers "same destination?"; it is never shown. */
export interface DispatchOrderSummary { id: string; name: string; createdAt: string; customer: string; addressKey: string }

export interface DispatchFulfillmentOrder {
  id: string; status: string; canFulfil: boolean; remaining: number; locationId: string | null
  /** Its Shopify holds: each one's id and reason as Shopify names it (`OTHER`, `HIGH_RISK_OF_FRAUD`, ...); absent when not read. */
  holds?: { id: string; reason: string }[]
  /** False at the line page cap, when `remaining` cannot be trusted. */
  complete: boolean
}
export interface DispatchOrderSnapshot {
  id: string; name: string; closed: boolean; cancelledAt: string | null
  fulfillmentOrders: DispatchFulfillmentOrder[]
  fulfillmentOrdersComplete: boolean
  /** False at the order line page cap. Older snapshots may omit lines altogether. */
  linesComplete?: boolean
  fulfillments: { id: string; status: string; tracking: { company: string | null; number: string | null }[] }[]
}
/** A fresh read with what a scan (D191) also checks: payment, what the packing list's hold rule reads (`holdReason`:
 * Shopify's fulfilment status, note, tags), and the delivery address the slip's DTDC number was booked for. Never stored. */
export interface DispatchOrderDetail extends DispatchOrderSnapshot {
  financialStatus: string; fulfillmentStatus: string; note: string | null; tags: string[]; phone: string | null; shippingAddress: SlipAddress | null
  /** ED2: its line items as the slips read them (same fields, no image), to compare with the lines its slip printed;
   * absent when not read. Incomplete lines are never compared. */
  lines?: SlipLine[]
}
/** Shopify returned no order for the id: deleted, or older than the app may read (60 days without `read_all_orders`).
 * Distinct from a failed read (network, 5xx), which says nothing about the order. */
export class OrderUnavailableError extends Error {
  constructor() { super('This order is unavailable. It may have been deleted, or the app cannot read orders this old.'); this.name = 'OrderUnavailableError' }
}
export type PushPlan =
  | { kind: 'fulfil'; fulfillmentOrderIds: string[] }
  | { kind: 'done'; fulfillmentId: string }
  | { kind: 'refuse'; reason: string }

export interface ParcelOrderRow { id: string; parcel_id: string; order_id: string; order_name: string; position: number; status: ParcelOrderStatus; fulfillment_id: string | null; error: string | null; push_started_at: string | null; finished_at: string | null }
export interface ParcelRow { id: string; tracking_number: string | null; carrier: Carrier | null; carrier_source: 'auto' | 'manual'; staged_by: string; staged_at: string; pushed_by: string | null; pushed_at: string | null; orders: ParcelOrderRow[] }
