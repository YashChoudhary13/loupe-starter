import { JOB_HEADERS as headers, authorized, bad, failure, readBody } from '@/lib/agent-jobs/http'
import { scanCarrier } from '@/lib/dispatch/scan-plan'
import { serverEnv } from '@/lib/env'
import { ownerNote, requestCancel } from '@/lib/flow/cancels'
import { windowDay } from '@/lib/flow/day'
import { latestOwnerCancels } from '@/lib/flow/owner-cancel'
import { ShopifyClient } from '@/lib/shopify/client'
import { readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import type { SlipStrip } from '@/lib/slips/types'
import { supabaseServer } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  if (!serverEnv.ownerCancel) return new Response(null, { status: 404, headers })
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  let body
  try { body = await readBody(request) } catch (error) { return failure(error) }
  const { order } = body, note = ownerNote(body.note)
  if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 1) return bad('Send a positive order number.')
  if (!note) return bad('Send a reason of 1 to 60 printable ASCII characters, without phone numbers or 7 consecutive digits.')
  const name = `Qimati${order}`
  const success = (number: string) => Response.json({ ok: true, order, number, state: 'requested' }, { headers })
  const missing = () => bad(`${name} has no live DTDC X booking from Loupe in the current window.`, 409)
  try {
    const client = new ShopifyClient()
    const { data: row, error } = await supabaseServer().from('slip_prints').select('order_id,strip,settled_at')
      .eq('shop_domain', client.config.storeDomain).eq('order_number', order).eq('window_day', windowDay(new Date())).maybeSingle()
    if (error) return bad('The slip could not be read. Try again.', 503)
    if (!row) return missing()
    const strip = row.strip as SlipStrip, tracking = strip.tracking, number = tracking?.number
    if (strip.ridesOn) return bad(`${name} rides in Qimati${strip.ridesOn.order}'s parcel. Nothing was cancelled.`, 409)
    if (strip.dTracking || number?.startsWith('D')) return bad(`${name} has a hand-written D sticker. Loupe can only cancel DTDC X bookings.`, 409)
    if (tracking?.courier === 'Delhivery' || (!tracking?.courier && strip.carrier === 'Delhivery')) return bad(`${name} is with Delhivery. Only DTDC X bookings can be cancelled here.`, 409)
    const replay = async () => {
      const previous = (await latestOwnerCancels([row.order_id])).get(row.order_id)
      if (!previous || previous.note !== note) return missing()
      return (number ? previous.number === number : tracking?.cancelled?.includes(previous.number)) ? success(previous.number) : missing()
    }
    if (!number) return tracking?.cancelled?.length ? await replay() : missing()
    if (strip.roll || scanCarrier(number, tracking.courier) !== 'DTDC' || tracking.cancelled?.includes(number)) return missing()
    if (tracking.boxes?.length) return bad(`${name} has multiple boxes. A single cancellation would leave live labels.`, 409)
    const fresh = await readDispatchOrder(client, row.order_id)
    if (['FULFILLED', 'PARTIALLY_FULFILLED'].includes(fresh.fulfillmentStatus) || fresh.fulfillments.some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status))) return bad(`${name} is already fulfilled in Shopify. Nothing was cancelled.`, 409)
    if (row.settled_at) return bad(`${name}'s slip is already settled. Nothing was cancelled.`, 409)
    const state = await requestCancel({ orderId: row.order_id, orderNumber: order, courier: 'DTDC', number, reason: 'owner', note, deliberate: true, by: 'agent' })
    if (state === 'requested') return success(number)
    if (state === 'already' || state === 'unknown') return await replay()
    return bad(`${name}'s parcel may already be with DTDC. Nothing was cancelled.`, 409)
  } catch {
    return bad(`Loupe could not confirm the cancellation for ${name}. Try again.`, 503)
  }
}
