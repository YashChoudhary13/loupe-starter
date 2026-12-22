import 'server-only'
import { proofReader, type ProofRead } from '@/lib/couriers'
import type { CourierId } from '@/lib/couriers/types'
import { serverEnv } from '@/lib/env'
import { sameNumber } from '@/lib/dispatch/scan-plan'
import { ordersWith } from '@/lib/dispatch/store'
import { ShopifyClient } from '@/lib/shopify/client'
import { readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import { supabaseServer } from '@/lib/supabase/server'

type Observation = { shop_domain?: string; number?: string; courier?: string; proof?: { at?: string; by?: string } }
type Snapshot = { key: string; value: { numbers?: Record<string, Observation>; parcels?: string[] } }

/** Historical evidence only vetoes a change. It cannot authorize a shipment or a new booking.
 * Keep earlier observations even after auto:last changes or a label is removed from a slip. */
export async function protectedLabels(domain: string, courier: CourierId, numbers: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (!numbers.length) return out
  const db = supabaseServer()
  const [snapshots, events, stops] = await Promise.all([
    db.from('order_flow_state').select('key,value').eq('shop_domain', domain).in('key', ['auto:last', 'tracked:picked']),
    db.from('events').select('detail').eq('entity_type', 'order_flow').is('entity_id', null)
      .in('event', ['auto.would_fulfil', 'auto.after_staff', 'auto.skipped', 'auto.fulfilled', 'custody.observed'])
      .in('detail->>number', [...numbers]).limit(1000),
    db.from('number_cancels').select('number,state,owner_pickup').eq('shop_domain', domain).eq('courier', courier).in('number', [...numbers]),
  ])
  if (snapshots.error || stops.error || events.error || !snapshots.data || !stops.data || !events.data || events.data.length >= 1000)
    throw new Error('Cannot verify prior pickup. Keep this parcel unchanged.')
  const remember = (n: string, d?: Observation) => {
    if (d?.courier === courier && (!d.shop_domain || d.shop_domain === domain) && d.proof?.by && d.proof.at) out.add(n)
  }
  for (const { detail } of events.data as { detail: Observation }[]) if (detail.number) remember(detail.number, detail)
  for (const { value } of snapshots.data as Snapshot[]) {
    for (const n of numbers) remember(n, value.numbers?.[n])
    for (const key of value.parcels ?? []) {
      const n = key.slice(key.indexOf(':') + 1)
      if (numbers.includes(n)) out.add(n)
    }
  }
  for (const row of stops.data ?? []) if (row.state === 'picked_up' || row.owner_pickup) out.add(row.number)
  return out
}

/** Owner, 22 Dec 2026: a number Shopify shows as sent is the customer's tracking, whoever sent it and even before the courier
 * scans it, so no cancel of Loupe's takes it: read on this order and on every order Loupe sent with the number (a club's). A
 * fulfilment a person cancelled in Shopify no longer counts (Qimati10583). Throws when a read fails: the caller cancels nothing. */
export async function sentInShopify(orderId: string, numbers: readonly string[]): Promise<boolean> {
  const client = new ShopifyClient({ retryDelaysMs: [0], fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8_000) }) })
  const ids = new Set([orderId, ...(await Promise.all(numbers.map(ordersWith))).flat().map(row => row.order_id)])
  const orders = await Promise.all([...ids].map(id => readDispatchOrder(client, id)))
  return orders.some(order => numbers.some(number => !!sameNumber(order, number)))
}

/** Ask afresh on every change, including the worker's retries. An empty/failed read is never clearance. */
export function custodyReader(timeoutMs = 4000): ProofRead {
  const fresh = proofReader(serverEnv, fetch, timeoutMs)
  return async (courier, numbers, booked, until) => {
    const domain = new ShopifyClient().config.storeDomain
    const result = await fresh(courier, numbers, booked, until)
    const saved = await protectedLabels(domain, courier, numbers).catch(() => null)
    if (!saved) return new Map(numbers.map(number => [number, {state:'unknown' as const, why:'Prior pickup records unavailable'}]))
    const observations = []
    for (const number of numbers) {
      const answer = result.get(number)
      if (saved.has(number) && answer?.state !== 'proven') {
        result.set(number, { state: 'unknown', why: 'Prior pickup recorded. Do not change this label.' })
      } else if (!saved.has(number) && answer?.state === 'proven') {
        const proof = { at: new Date(answer.at).toISOString(), by: answer.by }
        observations.push({ entity_type: 'order_flow', entity_id: null, event: 'custody.observed', actor: 'loupe', detail: { shop_domain: domain, courier, number, proof } })
      }
    }
    if (observations.length) {
      const { error } = await supabaseServer().from('events').insert(observations)
      if (error) throw new Error('Could not save pickup evidence. Keep this parcel unchanged.')
    }
    return result
  }
}
