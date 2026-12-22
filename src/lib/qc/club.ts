import 'server-only'

import { serverEnv } from '@/lib/env'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { listClubOrders } from '@/lib/shopify/club-orders'
import { customers, holdReason, name as customerName, num, paid } from '@/lib/slips/plan'
import type { SlipOrder } from '@/lib/slips/types'
import { goesAlong, toBring, type ParcelSlip } from './club-bring'
import { loadQcView, resolveQcCode } from './server'
import { droppedRepeatVariant } from './summary'
import { orderGid } from './validation'
import type { ClubView, QcCommand, QcHold, QcLine, QcView } from './types'

/**
 * Club QC (D168). A club is the same customer's open paid orders, by the packing-list rules Print slips uses
 * (`customers` in slips/plan.ts), so the pill here and the CLUB mark on the slip can never disagree.
 * Every order keeps its own checklist (`qc_sessions`); the club is only a way to look at them and scan into them together.
 */
export interface Club { ids: string[]; numbers: number[]; customer: string }

/** Order id → its club (oldest order first), for the orders that have one. `apart`: orders whose printed slip made them their own
 * parcel (D215, the lead's ruling: the pill follows the slip): in no club, the rest of their customer clubbing as before. Pure. */
export function clubsOf(open: readonly SlipOrder[], apart: ReadonlySet<string> = new Set()): Map<string, Club> {
  const orders = open.filter(paid)
  const { group } = customers(orders)
  const clubs = new Map<string, Club>()
  for (const order of orders) {
    const same = group.get(order.id)!.filter(o => !apart.has(o.id))
    if (same.length < 2 || apart.has(order.id)) continue
    const sorted = [...same].sort((a, b) => num(a.name) - num(b.name))
    clubs.set(order.id, { ids: sorted.map(o => o.id), numbers: sorted.map(o => num(o.name)), customer: customerName(sorted[0]) })
  }
  return clubs
}

/** How old a club read may be and still be used: a scan, one minute (D201: it carries the hold state scans are routed by;
 * five minutes before); an order opened straight after the list, and the screen's refresh, 30 seconds (D171). */
export const SCAN_REUSE_MS = 60_000
const OPEN_REUSE_MS = 30_000
// `held`: the open orders held now by the one hold rule (D201), from the same read. The screen's 30-second refresh re-reads
// it (OPEN_REUSE_MS) and a scan never uses one older than SCAN_REUSE_MS, so a hold or cancel placed while scanning reaches
// the routing within about a minute even when no refresh lands.
let cache: { open: SlipOrder[]; apart: Set<string>; clubs: Map<string, Club>; held: Set<string>; goes: Set<string>; at: number } | null = null
export function clearClubCache(): void { cache = null }

/** Every club among the open orders. The list reads fresh (`maxAgeMs` 0); the other callers reuse a read no older than `maxAgeMs`, which saves one Shopify request of about a second. */
export async function loadClubs(maxAgeMs = 0, now = Date.now()): Promise<Map<string, Club>> {
  if (!cache || now - cache.at >= maxAgeMs) {
    const open = await listClubOrders(new ShopifyClient()), clubs = clubsOf(open)
    const slips = await slipsOf([...clubs.keys()]), apart = apartOf(slips, open), held = new Set(open.filter(o => holdReason(o)).map(o => o.id))
    cache = { open: serverEnv.ownerCancel ? open : [], apart, clubs: apart.size ? clubsOf(open, apart) : clubs, held, goes: goesAlong(slips, held), at: now }
  }
  const base = cache
  if (!serverEnv.ownerCancel || !base.clubs.size) return base.clubs
  // Never cache stops or mutate the cached membership.
  const { data, error, count } = await supabaseServer().from('slip_prints').select('order_id', { count: 'exact' })
    .eq('shop_domain', new ShopifyClient().config.storeDomain).not('strip->ownerCancel', 'is', null)
  if (error || (count != null && count !== data?.length)) throw new Error('QC could not check cancelled bookings. Reload and try again.')
  return data?.length ? clubsOf(base.open, new Set([...base.apart, ...data.map(row => row.order_id)])) : base.clubs
}
// Follow the printed parcel split in all modes. If the read fails, do not suggest a club.
async function slipsOf(ids: readonly string[]): Promise<ParcelSlip[]> {
  const rows: ParcelSlip[] = []
  for (let at = 0; at < ids.length; at += 80) {
    const { data, error } = await supabaseServer().from('slip_prints').select('order_id,order_number,strip').eq('shop_domain', new ShopifyClient().config.storeDomain).in('order_id', ids.slice(at, at + 80))
    if (error) throw new Error('QC could not verify parcel membership. Reload and try again.')
    rows.push(...((data ?? []) as ParcelSlip[]))
  }
  return rows
}
function apartOf(rows: readonly ParcelSlip[], open: readonly SlipOrder[]): Set<string> {
  // When a new rider joins a separate parcel, QC must not pull the closed
  // parcel back in merely because its Shopify order is still open.
  const closed = new Set(rows.flatMap(row => row.strip?.apart ?? []))
  const apart = new Set(open.filter(order => closed.has(num(order.name))).map(order => order.id))
  for (const row of rows) {
    if (row.strip?.ridesOn && closed.has(row.strip.ridesOn.order)) apart.add(row.order_id)
    if (row.strip?.apart?.length && !row.strip.with?.length && !rows.some(other => other.strip?.ridesOn?.order === row.order_number)) apart.add(row.order_id)
  }
  return apart
}

/** `snapshot` is the order as the checklist started (rewritten only by a fresh checklist): a cancel there is final, a hold is not. */
export interface ClubSession { id: string; order_id: string; status: string; generation: number; counts: Record<string, number>; snapshot: { lines?: QcLine[]; cancelledAt?: string | null; hold?: QcHold } }

/**
 * Which order a scanned unit counts in: the oldest unfinished order that still needs this variant, an order not on hold
 * before a held one (D201: when pieces are short, the order that ships today fills first; a held order is still checked
 * into the HOLD box); otherwise an unfinished order (the checklist records it as an extra to remove); a finished order
 * only when nothing is unfinished. Never a cancelled order: a piece only it needs is a piece no order needs (R5.2).
 * `sessions` come oldest order first. Pure.
 */
export function pickScanTarget(sessions: readonly ClubSession[], variantId: string | null, held: ReadonlySet<string> = new Set()): ClubSession | undefined {
  const lines = (s: ClubSession) => s.snapshot.lines ?? []
  const has = (s: ClubSession) => lines(s).some(line => line.variantId === variantId)
  const needs = (s: ClubSession) => lines(s).some(line => line.variantId === variantId && (s.counts[line.id] ?? 0) < line.required)
  const live = sessions.filter(s => !s.snapshot.cancelledAt && s.snapshot.hold?.state !== 'cancelled')
  const open = live.filter(s => s.status === 'checking')
  const unfinished = [...open.filter(s => !held.has(s.order_id)), ...open.filter(s => held.has(s.order_id))]
  return (variantId ? unfinished.find(needs) ?? unfinished.find(has) : undefined) ?? unfinished[0]
    ?? (variantId ? live.find(s => s.status === 'passed' && has(s)) : undefined) ?? live[0]
}

/** The club of `orderId` with every member's checklist freshly synced, or null when the order is not clubbed. */
export async function loadClubView(orderId: string, operator: { readonly id: string }): Promise<ClubView | null> {
  const club = (await loadClubs(OPEN_REUSE_MS)).get(orderGid(orderId))
  if (!club) return null
  const members = await Promise.all(club.ids.map(id => loadQcView(id, operator)))
  const goes = club.ids.filter(id => cache?.goes.has(id))
  return { anchorId: orderGid(orderId), customer: club.customer, members, operatorId: operator.id, goes, bring: await missing(members, new Set(goes)) }
}

const BOX = { entity_type: 'qc_session', event: 'qc.box_brought' } as const
/** The boxes still to bring (D228), less those whose slip was scanned here since this check began. */
async function missing(members: readonly QcView[], goes: ReadonlySet<string>): Promise<string[]> {
  const asked = toBring(members, goes, new Map())
  if (!asked.length) return asked
  const { data, error } = await supabaseServer().from('events').select('entity_id,created_at').eq('entity_type', BOX.entity_type).eq('event', BOX.event)
    .in('entity_id', members.filter(view => asked.includes(view.order.id)).map(view => view.session.id)).order('created_at', { ascending: true })
  if (error) throw new Error('QC could not check which boxes were brought. Refresh and try again.')
  return toBring(members, goes, new Map((data as { entity_id: string; created_at: string }[]).map(row => [row.entity_id, row.created_at])))
}
/** The barcode on a member's slip was scanned on the club screen: its box is at the table (D228). */
export async function clubBrought(orderId: string, memberId: string, operator: { readonly id: string }, actor: string): Promise<void> {
  const club = (await loadClubs(SCAN_REUSE_MS)).get(orderGid(orderId))
  if (!club?.ids.includes(memberId)) throw new Error('This order is no longer in this club. Go back to the order list and open it again.')
  const { order, session } = await loadQcView(memberId, operator)
  const { error } = await supabaseServer().from('events').insert({ ...BOX, entity_id: session.id, actor, detail: { order: order.name, club: club.numbers } })
  if (error) throw new Error('QC could not save this scan. Scan the slip again.')
}

/** One scan into the club: the server picks the order, so two members carrying the same variant fill oldest first. */
export async function clubScan(orderId: string, operator: { readonly id: string }, command: QcCommand) {
  const client = new ShopifyClient()
  const db = supabaseServer()
  // A retry of a request whose answer was lost answers what the first try counted, wherever it was counted, and counts
  // nothing again (dedupe is per checklist). It is looked up across the shop, before the club: the order it counted in, or
  // the order the screen opened from, may have left the club since (D168; review-k on D201). A doubled piece in an order
  // that left for an address change would hide a missing one.
  const prior = await db.from('qc_events').select('generation,session:qc_sessions!inner(order_id,shop_domain)')
    .eq('request_id', command.requestId).eq('session.shop_domain', client.config.storeDomain).limit(1)
  if (prior.error) throw new Error('QC could not read the club. Retry the same request.')
  const first = (prior.data as unknown as { generation: number; session: { order_id: string } }[] | null)?.[0]
  if (first) return loadQcView(first.session.order_id, operator, { ...command, expectedGeneration: first.generation })
  const club = (await loadClubs(SCAN_REUSE_MS)).get(orderGid(orderId))
  if (!club) throw new Error('This order is no longer clubbed. Go back to the order list and open it again.')
  const read = async (): Promise<ClubSession[]> => {
    const { data, error } = await db.from('qc_sessions').select('id,order_id,status,generation,counts,snapshot').eq('shop_domain', client.config.storeDomain).in('order_id', club.ids)
    if (error) throw new Error('QC could not read the club. Retry the same request.')
    const rows = (data ?? []) as ClubSession[]
    return club.ids.flatMap(id => rows.filter(row => row.order_id === id))
  }
  let sessions = await read()
  // A member nobody has opened yet has no checklist: create it before choosing.
  const unseen = club.ids.filter(id => !sessions.some(s => s.order_id === id))
  if (unseen.length) { await Promise.all(unseen.map(id => loadQcView(id, operator))); sessions = await read() }
  const target = pickScanTarget(sessions, (await resolveQcCode(client, command.code!)).variantId ?? droppedRepeatVariant(sessions.flatMap(s => s.snapshot.lines ?? []), command.code!), cache?.held)
  if (!target) throw new Error('This club has no checklist to scan into. Reload the page.')
  return loadQcView(target.order_id, operator, { ...command, expectedGeneration: target.generation })
}
