import 'server-only'
import { supabaseServer } from '@/lib/supabase/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { SHORTAGE_FIELDS } from './server'
import { QC_STAFF_RESOLUTIONS, type QcResolution, type QcShortage } from './types'

export interface ShortageLists { open: QcShortage[]; resolved: QcShortage[] }

/** Open shortages (oldest first) and those resolved in the last `days` (newest first). */
export async function listShortages(days = 30): Promise<ShortageLists> {
  const db = supabaseServer()
  const shop = new ShopifyClient().config.storeDomain
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const [open, resolved] = await Promise.all([
    db.from('qc_shortages').select(SHORTAGE_FIELDS).eq('shop_domain', shop).is('resolved_at', null).order('ref', { ascending: true }).limit(500),
    db.from('qc_shortages').select(SHORTAGE_FIELDS).eq('shop_domain', shop).gte('resolved_at', since).order('resolved_at', { ascending: false }).limit(500),
  ])
  if (open.error || resolved.error) throw new Error('Shortages could not be loaded.')
  return { open: open.data as QcShortage[], resolved: resolved.data as QcShortage[] }
}

export interface ResolveInput { ref: unknown; resolution: unknown; note?: unknown; by: string }

export function parseResolveInput(input: ResolveInput): { ref: number; resolution: QcResolution; note: string | null; by: string } {
  const ref = typeof input.ref === 'string' ? Number(input.ref.trim().replace(/^#/, '')) : input.ref
  if (!Number.isSafeInteger(ref) || Number(ref) < 1) throw new Error('Give the shortage number, for example 12.')
  const resolution = String(input.resolution ?? '').trim().toLowerCase()
  if (!(QC_STAFF_RESOLUTIONS as string[]).includes(resolution)) throw new Error(`Say how it was resolved: ${QC_STAFF_RESOLUTIONS.join(', ')}.`)
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 240) : ''
  const by = input.by.trim().slice(0, 80)
  if (!by) throw new Error('A resolver name is required.')
  return { ref: Number(ref), resolution: resolution as QcResolution, note: note || null, by }
}

/** Marks one open shortage resolved. Idempotent on an already-resolved row: returns it unchanged with `changed: false`. */
export async function resolveShortage(input: ResolveInput): Promise<{ shortage: QcShortage; changed: boolean }> {
  const { ref, resolution, note, by } = parseResolveInput(input)
  const db = supabaseServer()
  const shop = new ShopifyClient().config.storeDomain
  const existing = await db.from('qc_shortages').select(SHORTAGE_FIELDS).eq('shop_domain', shop).eq('ref', ref).maybeSingle()
  if (existing.error) throw new Error('Shortage could not be read.')
  if (!existing.data) throw new Error(`No shortage #${ref}.`)
  if (existing.data.resolved_at) return { shortage: existing.data as QcShortage, changed: false }
  // Conditional update: a second resolver racing on the same row changes nothing.
  const updated = await db.from('qc_shortages')
    .update({ resolved_at: new Date().toISOString(), resolved_by: by, resolution, resolution_note: note })
    .eq('id', existing.data.id).is('resolved_at', null).select(SHORTAGE_FIELDS).maybeSingle()
  if (updated.error) throw new Error('Shortage could not be updated.')
  if (!updated.data) return resolveShortage(input)
  return { shortage: updated.data as QcShortage, changed: true }
}

export interface SettledPiece { sku: string; name: string; qty: number }

export function parseSettleInput(body: Record<string, unknown>): { order: string; items: SettledPiece[]; coupon: string } {
  const order = String(body.order ?? '').replace(/\D/g, '')
  if (!order || order.length > 12) throw new Error('Give the order number.')
  const coupon = typeof body.coupon === 'string' ? body.coupon.trim().slice(0, 60) : ''
  if (!coupon) throw new Error('Give the coupon code.')
  const items = (Array.isArray(body.items) ? body.items : []).map((item): SettledPiece => {
    const { sku, name, qty } = (item ?? {}) as Record<string, unknown>
    if (typeof sku !== 'string' || !sku.trim() || typeof name !== 'string' || !Number.isSafeInteger(qty) || Number(qty) < 1) throw new Error('Every piece needs a sku, a name and a quantity.')
    return { sku: sku.trim().toUpperCase(), name, qty: Number(qty) }
  })
  if (!items.length || items.length > 20) throw new Error('Give 1 to 20 pieces.')
  return { order, items, coupon }
}

/** The open shortages these coupon pieces pay for. Older products share one SKU between options, so the option has to be in the order line's name too. */
export function shortagesPaidBy(open: readonly QcShortage[], order: string, items: readonly SettledPiece[]): QcShortage[] {
  return open.filter((row) => !row.resolved_at && row.order_name.replace(/\D/g, '') === order && items.some((item) =>
    item.sku === row.sku?.trim().toUpperCase() && item.qty >= row.quantity && (!row.variant_title || item.name.endsWith(row.variant_title))))
}

/** Staff pressed Create and the bot sent the customer's message link: that order's missing pieces are done (owner, 22 Dec 2026). Safe to repeat. */
export async function settleShortages(body: Record<string, unknown>, by: string): Promise<number[]> {
  const { order, items, coupon } = parseSettleInput(body)
  const settled: number[] = []
  for (const row of shortagesPaidBy((await listShortages(1)).open, order, items)) {
    if ((await resolveShortage({ ref: row.ref, resolution: 'coupon', note: `Coupon ${coupon}`, by })).changed) settled.push(row.ref)
  }
  return settled
}
