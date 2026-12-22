import 'server-only'
import { ordersWith } from '@/lib/dispatch/store'
import { ShopifyClient } from '@/lib/shopify/client'
import { liveSlips } from '@/lib/slips/store'
import { supabaseServer } from '@/lib/supabase/server'
import { WAITING_FOR_CLAUDE } from './query'
import { orderLive, stripOrders } from './server'

/** D230 (owner, 22 Dec 2026: "loupe shows 90+ images, I am not going through all of it"): a photograph under "To check" whose
 * number is the one Shopify sent an order with leaves nothing for a person, so it is filed under that order. The order is the
 * one read off the photograph, or the one Loupe's slips and parcels hold the number for; Shopify's own fulfilment decides. A
 * cancelled order, or a number no order was sent with, stays for a person. */
const SETTLE_ACTOR = 'agent:sent-number'
const plain = (number: string) => number.toUpperCase().replace(/[^0-9A-Z]/g, '')
interface Row { id: string; sticker: string; order_numbers: number[] }

export async function fileKnown(): Promise<{ looked: number; filed: number }> {
  const db = supabaseServer(), client = new ShopifyClient()
  const { data, error } = await db.from('parcel_photos').select('id,sticker,order_numbers').eq('status', 'review').not('sticker', 'is', null).neq('problem', WAITING_FOR_CLAUDE).order('created_at', { ascending: false }).limit(200)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as Row[], live = new Map<number, ReturnType<typeof orderLive>>()
  let filed = 0
  const digits = (name: string) => Number(name.replace(/\D/g, ''))
  const one = async (row: Row) => {
    // The order the photograph shows, when it shows one: a number sent with another order is a mix-up, and a person's.
    const holders = row.order_numbers.length ? row.order_numbers : (await Promise.all([liveSlips(row.sticker), ordersWith(row.sticker)])).flat().map(item => digits(item.order_name))
    for (const order of [...new Set(holders)]) {
      if (!live.has(order)) live.set(order, orderLive(order, client))
      const sent = await live.get(order)!
      if (!sent.found || sent.cancelled || !sent.tracking.some(item => plain(item.number) === plain(row.sticker))) continue
      const orders = [order, ...await stripOrders(order)]
      const { data: done, error: fileError } = await db.from('parcel_photos').update({ status: 'matched', order_numbers: orders, problem: null, confirmed_by: SETTLE_ACTOR, confirmed_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'review').select('id')
      if (fileError) throw new Error(fileError.message)
      if (!done?.length) return
      filed++
      await db.from('events').insert({ entity_type: 'parcel_photo', entity_id: row.id, event: 'parcel.confirmed', detail: { status: 'matched', orders, sticker: row.sticker, problem: null }, actor: SETTLE_ACTOR })
      return
    }
  }
  for (let at = 0; at < rows.length; at += 5) await Promise.all(rows.slice(at, at + 5).map(row => one(row).catch(cause => console.error('find: a photo was not settled:', cause instanceof Error ? cause.message : String(cause)))))
  return { looked: rows.length, filed }
}
