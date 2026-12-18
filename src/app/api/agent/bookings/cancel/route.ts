import { JOB_HEADERS as headers, authorized, bad, failure, readBody } from '@/lib/agent-jobs/http'
import { scanCarrier } from '@/lib/dispatch/scan-plan'
import { serverEnv } from '@/lib/env'
import { ownerNote, requestCancel } from '@/lib/flow/cancels'
import { ownerCancelFor, warnPacked } from '@/lib/flow/owner-cancel'
import { ShopifyClient } from '@/lib/shopify/client'
import { readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import type { SlipStrip } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  if (!serverEnv.allowOwnerCancel) return new Response(null, { status: 404, headers })
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  let body
  try { body = await readBody(request) } catch (error) { return failure(error) }
  const { order, number: expected } = body, note = ownerNote(body.note)
  if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 1 || order > 2_147_483_647) return bad('Send an order number from 1 to 2147483647.')
  if (typeof expected !== 'string' || !/^X[0-9A-Z]{5,29}$/.test(expected)) return bad('Send the DTDC X number as printed.')
  if (!note) return bad("Send a reason of 1 to 40 characters. Use A-Z, a-z, spaces and - ' , . only. No digits or @.")
  const name = `Qimati${order}`
  const success = (number: string, state = 'requested') => Response.json({ ok: true, order, number, state }, { headers })
  const missing = () => bad(`${name} has no live DTDC X booking from Loupe.`, 409)
  try {
    const client = new ShopifyClient()
    const { data: row, error } = await supabaseServer().from('slip_prints').select('order_id,strip,settled_at')
      .eq('shop_domain', client.config.storeDomain).eq('order_number', order).maybeSingle()
    if (error) return bad('The slip could not be read. Try again.', 503)
    if (!row) return missing()
    const strip = row.strip as SlipStrip, tracking = strip.tracking, number = tracking?.number
    if (strip.ridesOn) return bad(`${name} rides in Qimati${strip.ridesOn.order}'s parcel. Nothing was cancelled.`, 409)
    if (strip.dTracking || number?.startsWith('D')) return bad(`${name} has a hand-written D sticker. Loupe can only cancel DTDC X bookings.`, 409)
    if (tracking?.courier === 'Delhivery' || (!tracking?.courier && strip.carrier === 'Delhivery')) return bad(`${name} is with Delhivery. Only DTDC X bookings can be cancelled here.`, 409)
    if (number && number !== expected) return missing()
    const replay = async () => {
      if (!number && !tracking?.cancelled?.includes(expected)) return missing()
      const previous = await ownerCancelFor(row.order_id, expected)
      if (!previous || previous.note !== note) return missing()
      if (number || strip.ownerCancel?.number === expected) await warnPacked(order, expected, note, previous)
      return success(expected, previous.state)
    }
    if (!number) return tracking?.cancelled?.length ? await replay() : missing()
    if (strip.roll || scanCarrier(number, tracking.courier) !== 'DTDC' || tracking.cancelled?.includes(number)) return missing()
    if (tracking.boxes?.length) return bad(`${name} has multiple boxes. A single cancellation would leave live labels.`, 409)
    const fresh = await readDispatchOrder(client, row.order_id)
    if (['FULFILLED', 'PARTIALLY_FULFILLED'].includes(fresh.fulfillmentStatus) || fresh.fulfillments.some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status))) return bad(`${name} is already fulfilled in Shopify. Nothing was cancelled.`, 409)
    if (row.settled_at) return bad(`${name}'s slip is already settled. Nothing was cancelled.`, 409)
    const state = await requestCancel({ orderId: row.order_id, orderNumber: order, courier: 'DTDC', number, reason: 'owner', note, deliberate: true, by: 'agent' })
    if (state === 'requested') {
      await warnPacked(order, number, note)
      return success(number)
    }
    if (state === 'busy') return bad('A fulfilment with this number was attempted and its result is not known. Check the order in Shopify.', 409)
    if (state === 'printing') return bad('A page of this order is printing. Try again in a minute.', 409)
    if (state.startsWith('club:')) return bad(`${name} carries ${state.slice(5).split(',').map(n => 'Qimati' + n).join(', ')}. Nothing was cancelled.`, 409)
    if (state === 'already' || state === 'unknown') return await replay()
    return bad(`${name}'s parcel may already be with DTDC. Nothing was cancelled.`, 409)
  } catch {
    return bad(`Loupe could not confirm the cancellation for ${name}. Try again.`, 503)
  }
}
