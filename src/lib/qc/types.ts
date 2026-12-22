export interface QcLine {
  id: string
  variantId: string | null
  title: string
  variantTitle: string | null
  sku: string | null
  barcode: string | null
  required: number
  /** Shopify CDN thumbnail of the line's product; display only, never part of the fingerprint. */
  image?: string | null
}

/**
 * What Order QC says before a piece is packed (D201): held (R4.2, the one hold rule `holdReason`, and an order not fully
 * paid) or cancelled (R5.2: cancelled or fully refunded). `why` holds fixed words only, never the note's text.
 */
export interface QcHold { state: 'clear' | 'held' | 'cancelled'; why: string[] }

export interface QcOrder {
  id: string
  name: string
  updatedAt: string
  cancelledAt: string | null
  fulfillmentStatus: string
  lines: QcLine[]
  blockedReason: string | null
  /** Read fresh with the order; outside the fingerprint, so a hold placed or lifted never turns a passed checklist stale.
   * Optional because older stored snapshots lack it; absent reads as "not checked", never as clear. */
  hold?: QcHold
}

export interface QcSession {
  id: string
  order_id: string
  fingerprint: string
  snapshot: QcOrder
  counts: Record<string, number>
  status: 'checking' | 'passed' | 'stale'
  generation: number
  version: number
  checked_at: string
  /** When the checklist was first opened. Every read since 15 Sep 2026 carries it; the tests' invented ones may not. */
  created_at?: string
  completed_at: string | null
  completed_by: string | null
}

export interface QcEvent {
  id: string
  action: string
  outcome: string
  message: string
  code: string | null
  line_id: string | null
  variant_id: string | null
  actor_id: string
  actor_name: string
  created_at: string
  generation: number
  undo_of: string | null
}

export type QcResolution = 'refund' | 'coupon' | 'shipped' | 'other' | 'found' | 'cancelled'
export const QC_STAFF_RESOLUTIONS: readonly QcResolution[] = ['refund', 'coupon', 'shipped', 'other']

/** One line marked short in one checklist; open until resolved. */
export interface QcShortage {
  id: string
  ref: number
  session_id: string
  event_id: string
  order_id: string
  order_name: string
  generation: number
  line_id: string
  variant_id: string | null
  sku: string | null
  title: string
  variant_title: string | null
  quantity: number
  reason: string
  reported_by: string
  reported_at: string
  resolved_at: string | null
  resolved_by: string | null
  resolution: QcResolution | null
  resolution_note: string | null
}

export interface QcView {
  order: QcOrder
  session: QcSession
  events: QcEvent[]
  /** Open shortages of the current checklist. */
  shortages: QcShortage[]
  operatorId: string
  event?: QcEvent
  replayed?: boolean
  /** Server-side milliseconds for the last request; shown so slow scans can be explained, never used for logic. */
  timings?: { totalMs: number; shopifyMs: number; rpcMs: number; snapshotAgeMs: number }
  /** What the WhatsApp bot was told about this checklist's missing pieces when it passed (D168). */
  botNotice?: string
}

/** The same customer's open orders, checked together; each member keeps its own checklist (D168). Oldest order first. */
export interface ClubView {
  anchorId: string
  customer: string
  members: QcView[]
  operatorId: string
  /** Set by the screen, never by the server: orders shown earlier that the club read no longer holds (cancelled, refunded,
   * left unpaid, or no longer the same customer). Each is read alone and kept on screen, out of this parcel (D201). */
  left?: string[]
  /** D228: the held orders that leave in this parcel (their slips say so), and the orders checked before this check began whose
   * box must be brought: the packer scans the barcode on its slip. Order ids. */
  goes?: string[]
  bring?: string[]
}

/** A passed checklist, read from the append-only audit; survives later fulfillment or order edits. */
export interface QcPass {
  orderId: string
  orderName: string
  passedAt: string
  passedBy: string
  units: number
  short: number
  sessionStatus: QcSession['status']
}

export type QcAction = 'scan' | 'complete' | 'reset' | 'undo' | 'clear_extra' | 'short'
export interface QcCommand {
  action: QcAction
  requestId: string
  code?: string
  expectedGeneration?: number
  expectedVersion?: number
  undoEventId?: string
  extraEventId?: string
  lineId?: string
  reason?: string
}
