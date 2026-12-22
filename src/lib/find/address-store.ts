import 'server-only'
import { ShopifyClient } from '@/lib/shopify/client'
import type { SlipStrip } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'
import { ordersAddressed, type Addressed } from './address'
import type { SlipRead } from './query'

/** D230: the orders a parcel photographed today can be: slips of the last 30 days that are open, or were settled in the last two
 * days (about 170 on 22 Dec 2026). Their names, phone numbers and PIN codes are read from Shopify once and kept in memory for the
 * minutes a window takes to read; nothing of them is written anywhere. */
const DAY_MS = 86_400_000, KEEP_MS = 5 * 60_000
let kept: { at: number; orders: Promise<Addressed[]> } | null = null

interface RawAddressed { id: string; phone: string | null; shippingAddress: { name: string | null; phone: string | null; zip: string | null } | null }
async function load(now: number): Promise<Addressed[]> {
  const client = new ShopifyClient(), since = (days: number) => new Date(now - days * DAY_MS).toISOString()
  const { data, error } = await supabaseServer().from('slip_prints').select('order_id,order_number,strip').eq('shop_domain', client.config.storeDomain).neq('mark', 'BASELINE')
    .gte('printed_at', since(30)).or(`settled_at.is.null,settled_at.gte.${since(2)}`).order('printed_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  const slips = new Map(((data ?? []) as { order_id: string; order_number: number; strip: SlipStrip }[]).map(row => [row.order_id, row])), ids = [...slips.keys()], out: Addressed[] = []
  for (let at = 0; at < ids.length; at += 100) {
    const { nodes } = await client.graphql<{ nodes: (RawAddressed | null)[] }>('query LoupeAddressed($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { id phone shippingAddress { name phone zip } } } }', { ids: ids.slice(at, at + 100) })
    for (const node of nodes) {
      const slip = node?.id ? slips.get(node.id) : undefined
      if (node && slip) out.push({ number: slip.order_number, strip: slip.strip, name: node.shippingAddress?.name ?? null, pincode: node.shippingAddress?.zip ?? null, phones: [node.shippingAddress?.phone ?? null, node.phone] })
    }
  }
  return out
}

/** The recent orders a reading's name, phone number and PIN code fit. None when it carries neither a name nor a phone number. */
export async function findByAddress(read: SlipRead, now = Date.now()): Promise<number[]> {
  if (!read.to) return []
  if (!kept || now - kept.at > KEEP_MS) {
    const orders = load(now)
    kept = { at: now, orders }
    orders.catch(() => { kept = null })
  }
  return ordersAddressed(read.to, read.pincode, read.sticker, await kept.orders)
}
