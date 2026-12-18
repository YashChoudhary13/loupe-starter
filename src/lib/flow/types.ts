import type { SlipCarrier } from '@/lib/slips/types'
export type PageKind = 'slip' | 'released' | 'address' | 'added' | 'courier' | 'box' | 'resend' | 'club'
export const TOP_LINE: Readonly<Record<Exclude<PageKind, 'slip'>, string>> = {
  released: 'Hold -> In progress', address: 'Address changed, new slip', added: 'Order edited, added items',
  courier: 'Courier changed, new slip', box: 'Second box', resend: 'Sent again', club: 'Club, new number' }
export interface PageLine { title: string; sku: string | null; quantity: number }
/** `older` is the order being asked about now (R3.6); `answers` keeps every answer given, by order number, so two old orders of one customer are each asked once. */
/** `roll`: the owner sent this page to print with a roll sticker, without a booked number (R2.4). */
export interface PageDetail { added?: PageLine[]; removed?: PageLine[]; courier?: SlipCarrier; older?: number; answers?: Readonly<Record<number, 'here' | 'left'>>; roll?: true
  /** A `courier` page of an order in the parcel of this order number, whose courier changed: it decides nothing and prints that
   * order's slip again with its parcel's new paper (the lead, 8 Dec: every slip of the parcel prints again). */
  follows?: number
  /** D222. Paper only. The work in this page is due again when this X is reversed. */
  frozen?: string
  /** The carrier's one replacement can also be its outstanding first page. */
  replacement?: true
  /** A rider with work of its own must wait for this replacement before deciding. */
  rejoin?: number
  /** A release that rode on a booked number and printed no paper (R4.5, owner 8 Dec). */
  quiet?: true
  /** D215: a released page that printed with `RELEASE_STRIP=on`, without items; written when it settles, so its reprint and the
   * paper date ("more lines on the slip printed ...") follow what printed, whatever the switch says later. */
  bare?: true
  /** D215: on a bare page, the order's own number on its last label on paper, cancelled since (by the hold, or by the release
   * that replaced it): that dead label is on the parcel, so the page says to cover it or take it off. */
  dead?: string }
/** `stale`: a number a booking got after its page's claim was taken over (hard rule 6); it never reached the slip. */
export type CancelReason = 'club' | 'hold' | 'address' | 'cancelled' | 'courier' | 'rebook' | 'stale' | 'owner'
export type AlertKind = 'courier_down' | 'wallet_low' | 'cancel_failed' | 'picked_up_while_cancelling' | 'hold_after_cutoff'
  | 'hold_list_none' | 'hold_list_unchecked' | 'still_in_office' | 'mismatch' | 'left_without_scan' | 'fulfilled_still_here' | 'no_pickup'
  /** D212: the printer watch is off with slips waiting for its word, or a batch stopped printing by itself after 3 tries. */
  | 'not_on_paper' | 'owner_cancel_late'
export type AlertChannel = 'owner' | 'team' | 'wallet'
export const ALERT_CHANNELS: Readonly<Record<AlertKind, readonly AlertChannel[]>> = {
  courier_down: ['owner'], wallet_low: ['owner', 'wallet'], cancel_failed: ['owner'], picked_up_while_cancelling: ['owner'],
  /** D215: with AUTO_FULFIL on, `alerts.ts` sends this kind to the team as well (`WITH_TEAM`). */
  hold_after_cutoff: ['owner'], hold_list_none: ['owner'], hold_list_unchecked: ['owner'], still_in_office: ['owner'],
  mismatch: ['team'], left_without_scan: ['owner'], fulfilled_still_here: ['owner'], no_pickup: ['owner'], not_on_paper: ['owner'], owner_cancel_late: ['team'] }
/** One alert per key, ever: `mismatch:<fulfilment id>`, `courier_down:DTDC:NO_SERIES_AVAILABLE:2026-12-07`. Build keys from ids and
 * tracking numbers, never a bare 10-digit number from 6 to 9: the key is cleaned like the text, so it would read as a phone. */
export interface AlertInput { kind: AlertKind; key: string; headline: string; lines?: readonly string[]; orders?: readonly number[]
  /** D215 (re-check 4): also to the team with AUTO_FULFIL on, whatever the kind's channels (a cancel the courier could not be read for). */
  team?: true }
