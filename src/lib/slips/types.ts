/** Packing slips (D146): the open-order shape the rules read, the mark each order gets, and the printed rows. */
export interface SlipAddress { name: string | null; phone: string | null; address1: string | null; address2: string | null; city: string | null; provinceCode: string | null; zip: string | null; country: string | null }
export interface SlipLine { title: string; variantTitle: string | null; sku: string | null; quantity: number; unfulfilledQuantity: number; requiresShipping: boolean; imageUrl: string | null }
export interface SlipFulfillmentOrder { id: string; status: string; holdReasons: string[] }
/** One open Shopify order as the rules see it. Read fresh on every print; never stored. */
export interface SlipOrder {
  id: string; name: string; createdAt: string; note: string | null; tags: string[]; email: string | null; phone: string | null
  financialStatus: string; fulfillmentStatus: string; total: number
  customer: { id: string | null; displayName: string | null; email: string | null; phone: string | null } | null
  shippingAddress: SlipAddress | null; billingAddress: SlipAddress | null
  fulfillmentOrders: SlipFulfillmentOrder[]; lines: SlipLine[]
}
export const MARKS = ['PACK', 'HOLD', 'CLUB', 'CLUB + HOLD'] as const
export type Mark = (typeof MARKS)[number]
export const NEED_ADDRESS = 'Need Address'
export const SLIP_CARRIERS = ['DTDC', 'Delhivery', 'Speed Post', 'Tirupati'] as const
export type SlipCarrier = (typeof SLIP_CARRIERS)[number]
/** What the strip on the slip says, besides the mark. Stored with the printed row so a reprint shows exactly what was printed.
 * `carrier` (D162): the courier the pincode check picked (DTDC prints nothing); null = the check failed (prints CHECK COURIER);
 * absent = nothing was checked (no pincode, or the slip asks for the address). */
/** The DTDC booking made for a slip (D184). `number` is the live tracking number, '' when there is none: `error` says why a
 * booking was not made (the slip then prints without a number and the packer uses a sticker from the roll), `cancelled`
 * lists numbers this order carried that were cancelled at DTDC (a newer order of the customer took the parcel, or the
 * address changed). `addressKey` is what the live number was booked for. */
export interface SlipTracking { number: string; addressKey: string; cancelled?: string[]; error?: string; label?: SlipLabel }
/** What only DTDC's own label knows about a booked parcel (D190): the sorting codes of the origin and destination
 * branches, the mode, the service, the weights and the ship date, read from the label DTDC returns for the number.
 * With it the slip prints the label's content in place of its header and addresses. */
export interface SlipLabel { org: string; dst: string; mode: string; service: string; weight: string; date: string }
export interface SlipStrip { detail: string; flags: string[]; how: string[]; heldWith: number[]; with: { number: number; status: string }[]; carrier?: SlipCarrier | null; tracking?: SlipTracking }
export interface SlipRow { order: SlipOrder; mark: Mark; strip: SlipStrip }
export type Progress = 'marked' | 'already' | 'failed' | 'not_needed'
export interface SlipPrintRow { id: string; batch_id: string; order_id: string; order_name: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip; progress: Progress; progress_error: string | null; printed_at: string }
/** What rendering one slip needs from a printed row: the stored row has it, and so does the row still in memory on the click that printed it. */
export type SlipDocumentRow = Pick<SlipPrintRow, 'order_id' | 'order_name' | 'order_number' | 'mark' | 'strip' | 'progress'>
export interface SlipBatchRow { id: string; printed_by: string; printed_at: string; order_count: number; from_number: number | null; rows: SlipPrintRow[] }
