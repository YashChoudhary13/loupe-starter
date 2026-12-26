import type { CourierId, CourierLabel } from '@/lib/couriers/types'
import type { PageDetail, PageKind } from '@/lib/flow/types'

/** Packing slips (D146): the open-order shape the rules read, the mark each order gets, and the printed rows.
 * `countryCode` (D192): ISO code of the country, read since the print queue; absent on older fixtures, then `country` decides. */
export interface SlipAddress { name: string | null; phone: string | null; address1: string | null; address2: string | null; city: string | null; provinceCode: string | null; zip: string | null; country: string | null; countryCode?: string | null }
export interface SlipLine { title: string; variantTitle: string | null; sku: string | null; quantity: number; unfulfilledQuantity: number; requiresShipping: boolean; imageUrl: string | null }
/** `holdReasons`: each Shopify hold as the page shows it (its note, else its reason in words). `holdCodes`: the same holds'
 * reasons as Shopify names them (`OTHER`, `INCORRECT_ADDRESS`, …), compared as the scan compares them; absent on a
 * fixture that never read them, which counts as not read. */
export interface SlipFulfillmentOrder { id: string; status: string; holdReasons: string[]; holdCodes?: string[] }
/** One open Shopify order as the rules see it. Read fresh on every print; never stored. */
export interface SlipOrder {
  id: string; name: string; createdAt: string; note: string | null; tags: string[]; email: string | null; phone: string | null
  /** D192: read so a page whose order left the open list can say why it dropped; absent on older fixtures. */
  cancelledAt?: string | null
  financialStatus: string; fulfillmentStatus: string; total: number
  customer: { id: string | null; tags?: readonly string[]; displayName: string | null; email: string | null; phone: string | null } | null
  /** D230: the note saved for this customer on Special customers; printed on every slip of theirs. */
  customerNote?: string
  shippingAddress: SlipAddress | null; billingAddress: SlipAddress | null
  fulfillmentOrders: SlipFulfillmentOrder[]; lines: SlipLine[]
  /** S7: false when Shopify has more fulfilment orders than the read takes (10), so a hold may be unseen; absent on fixtures. */
  fulfillmentOrdersComplete?: boolean
}
export const MARKS = ['PACK', 'HOLD', 'CLUB', 'CLUB + HOLD'] as const
export type Mark = (typeof MARKS)[number]
export const NEED_ADDRESS = 'Need Address'
export const SLIP_CARRIERS = ['DTDC', 'Delhivery', 'Speed Post', 'Tirupati', 'International'] as const
export type SlipCarrier = (typeof SLIP_CARRIERS)[number]
/** What the strip on the slip says, besides the mark. Stored with the printed row so a reprint shows exactly what was printed.
 * `carrier` (D162): the courier chosen for the parcel (DTDC prints nothing); null = the check got no answer, which since
 * D192 never prints: the page waits red and is tried again (R1.9); absent = nothing was checked (the slip asks for its address).
 * `dTracking` (D186): a Delhi, NCR or Rajasthan parcel, or an order of many bags (`bulky`), going by DTDC; never booked, the strip says D tracking - DTDC and the
 * desk gives it a D-series number by hand. `ridesOn` (D192, R3.3): this order travels in an older order's parcel and has no
 * number of its own; its slip names that order and number in type only. `roll` (R2.4): printed with a roll sticker, no number. */
/** The booking made for a slip (D184; Delhivery and the courier field since D192). `number` is the live tracking number, ''
 * when there is none. `cancelled` lists numbers this order carried that were cancelled at the courier: from D192 on, a number
 * moves there (in the same SQL statement that queues its cancel) the moment it must no longer travel. `addressKey` is what
 * the live number was booked for; `ref` the reference it was booked with (Qimati9801, then -2, -3 …). `error` is D184's
 * printed warning, kept for rows printed before D192 (A stops a scan on it). */
export interface SlipTracking {
  number: string; addressKey: string; cancelled?: string[]; error?: string; label?: SlipLabel | CourierLabel
  /** absent = DTDC (every row before D192) */
  courier?: CourierId
  ref?: string
  /** R5.5, package I: further boxes of the same parcel. */
  boxes?: { number: string; label?: CourierLabel }[]
  /** R5.6, package I: numbers booked to send a returned parcel again. */
  resent?: { number: string; at: string; label?: CourierLabel; /** its own courier (a refused re-send moves on) and the address it was booked for */ courier?: CourierId; addressKey?: string }[]
}
/** What only DTDC's own label knows about a booked parcel (D190): the sorting codes of the origin and destination
 * branches, the mode, the service, the weights and the ship date, read from the label DTDC returns for the number.
 * With it the slip prints the label's content in place of its header and addresses. */
export interface SlipLabel { org: string; dst: string; mode: string; service: string; weight: string; date: string }
/** `with` / `heldWith`: who this page says is in its parcel. On a slip of a parcel Loupe booked (`paper.ts`), the parcel's
 * other orders and the held ones that go. On a page by hand (HM, lead): that parcel as its words name it, the carrier on a
 * rider's page, the members, the parcel's own held members (`heldWith` too) and the orders leaving it; the person's held
 * orders of other boxes stay in the words only. On a slip printed before either, the packing-list grouping: every open
 * order of the same person, the held ones in `heldWith`. The slip's header prints `with`. `detail`: the packing list's
 * facts. `words`: the club words printed under the strip, written at print (none on a slip printed before them). */
export interface SlipStrip {
  /** D222. Permanent stop, including after outside fulfilment. */
  ownerCancel?: { number: string; note: string; at?: string; parcel?: number; pickedUp?: boolean }
  ownerMembers?: number[]
  detail: string; flags: string[]; how: string[]; heldWith: number[]; with: { number: number; status: string }[]; carrier?: SlipCarrier | null; tracking?: SlipTracking
  dTracking?: boolean; ridesOn?: { order: number; number: string; courier: CourierId }; roll?: true; words?: string
  takenOut?: { order: number; number: string | null } | null
  /** F1 (lead): its words say it waits in a held or unpaid carrier's parcel (`restate`), so its header names no number. */
  waits?: true | null
  /** ED (lead): the order's lines differ from the lines last shown to the desk (`lines`: its first slip or its last "Order
   * edited" page, ED-L). Only `true` counts: no door sends the order, nor a parcel holding it, until such a page prints. Set
   * by the watcher, removed by B when such a page prints and by the watcher's heal; never on a slip without `lines`. */
  edited?: true | null
  /** HM (lead): by hand, which parcel this order is in by its latest page: the carrier's number, its own when it carries;
   * on a HOLD slip the parcel it stays out of, absent when it names none. F reads this and never the shape of `with`;
   * only a slip printed before the key is read by its list. */
  parcelOf?: number | null
  /** D215 (the lead's rulings after re-check 5): printed PACK as its own parcel because its customer's parcel of these carrying
   * orders was frozen (`alone`); QC's club pill follows it (`clubsOf`). Removed by a later page that clubs it. */
  apart?: number[] | null
  /** D228: the same customer's orders the slip names beside CLUB when its parcel holds nobody else (`with` empty): the reader of
   * the paper looks for them. For the printed strip only: nothing travels, books or is fulfilled by it. */
  others?: { number: number; status: string }[] | null
}
export interface SlipRow { order: SlipOrder; mark: Mark; strip: SlipStrip }
export type Progress = 'marked' | 'already' | 'failed' | 'not_needed'
export interface SlipPrintRow { id: string; batch_id: string; order_id: string; order_name: string; order_number: number; mark: Mark | 'BASELINE'; strip: SlipStrip; progress: Progress; progress_error: string | null; printed_at: string }
/** What a page adds to a printed row (D192): its kind (the top line), the first slip's print time (for "N more lines on
 * the slip printed …"; null when no full slip printed before), and the number the page booked (a box, a re-send). */
export interface DocumentPage { kind: PageKind; detail: PageDetail; firstPrinted: string | null; number: string | null }
/** What rendering one slip needs from a printed row: the stored row has it, and so does the row still in memory on the click that printed it. */
export type SlipDocumentRow = Pick<SlipPrintRow, 'order_id' | 'order_name' | 'order_number' | 'mark' | 'strip' | 'progress'> & { page?: DocumentPage }
/** A print request that printed something, or recorded baseline rows. `rows`: the slip rows it created; `pages` (D192): the
 * pages it printed, which may belong to rows of earlier batches. A batch before D192 has no pages: its rows are its paper. */
/** `printed_mark`: the mark the page printed with (read since D212; absent on older reads). */
export interface BatchPage { id: string; order_id: string; order_number: number; kind: PageKind; detail: PageDetail; booked_number: string | null; printed_at: string | null; printed_mark?: string | null }
/** D212: what the printer said of a batch's last hand-off (`slip_batches.paper`). `unchecked` covers every case Loupe
 * cannot tell (Windows said nothing, the watcher off, the relay unreadable past the window, a job it cannot attribute, a
 * hand-off too old to check): a person decides. */
export type PaperState = 'waiting' | 'printing' | 'stuck' | 'printed' | 'failed' | 'cancelled' | 'missing' | 'unchecked' | 'closed'
/** A job of the batch is, or may still be, on its way: nothing prints it again, a person neither (lead's ruling 4). */
export const AT_PRINTER: ReadonlySet<string> = new Set<PaperState>(['printing', 'stuck', 'waiting'])
/** What the printer said of the latest hand-off. `first`: when Loupe first saw each Windows job of the batch (unix seconds,
 * Loupe's clock), so a job belongs to the hand-off before it; `blind`: a relay read since the hand-off showed the watcher not
 * alive (sticky for that hand-off); `alerted`: the three-tries alert went; `aged`: the 15-minute alert of this hand-off went.
 * `closed` (with acked_at): nothing of the batch could print again, so it was closed with no paper. `done` (D239): the relay
 * jobs of the batch the printer said it printed, kept because the relay tells only the last half hour; `again` (D239): those
 * that certainly never reached Windows, by the agent's word and with no word of them from the printer. */
export interface Paper { state: PaperState; note: string; job?: number; pages?: number; by?: string; key?: string; first?: Record<string, number>; blind?: boolean; alerted?: true; aged?: true; done?: string[]; again?: string[] }
/** D239: one PDF of a batch for the office PC's print agent, stored before it is sent (`order_flow_state`). `id`: the relay
 * job, chosen by Loupe; `sent`: the relay said it holds it; `refused`: it will never take it; `back`: a person took it back
 * to print it another way, so Loupe never sends it again by itself. */
export interface AgentJob { id: string; pages: number; orders: number[]; sent?: true; refused?: string; back?: true }
/** One hand-off, set once by its first landed acknowledgement: the page's id for it, its own moment (Loupe's clock), whether
 * the office PC's own page sent it, and whether a relay read then showed the watcher not alive. */
export interface Hand { id: string; at: string; office: boolean; blind: boolean }
/** `acked_at`: on paper (D212: by the printer's word or a person's, with the paper watch on; at the hand-off without it). */
export interface SlipBatchRow { id: string; printed_by: string; printed_at: string; order_count: number; from_number: number | null; acked_at?: string | null; rows: SlipPrintRow[]; pages?: BatchPage[]
  /** D212, read only with the paper watch on. */
  handed_at?: string | null; handed_count?: number; hands?: Hand[]; paper?: Paper | null; left_out?: string[] }
