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

interface Member { order_id: string; order_number: number; carrying: boolean; settled: boolean }
function fulfilment(order: Awaited<ReturnType<typeof readDispatchOrder>>) {
  // readDispatchOrder asks for ten fulfilment orders and fifty fulfilments.
  if (!order.fulfillmentOrdersComplete || order.fulfillmentOrders.length >= 10 || order.fulfillments.length >= 50) return 'unknown'
  if (order.fulfillmentStatus === 'FULFILLED') return 'fulfilled'
  if (order.fulfillmentStatus === 'PARTIALLY_FULFILLED' || order.fulfillments.some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status))) return 'partial'
  return ['UNFULFILLED', 'IN_PROGRESS', 'ON_HOLD', 'SCHEDULED', 'OPEN'].includes(order.fulfillmentStatus) ? 'unfulfilled' : 'unknown'
}

export async function POST(request: Request) {
  if (!serverEnv.allowOwnerCancel) return new Response(null, { status: 404, headers })
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  let body
  try { body = await readBody(request) } catch (error) { return failure(error) }
  const { order, number: expected } = body, note = ownerNote(body.note)
  if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 1 || order > 2_147_483_647) return bad('Send an order number from 1 to 2147483647.')
  if (typeof expected !== 'string' || !/^X[0-9A-Z]{5,29}$/.test(expected)) return bad('Send the DTDC X number as printed.')
  if (!note) return bad("Send a reason of 1 to 40 characters. Use A-Z, a-z, spaces and - ' , . only. No digits or @.")
  if (body.resolved !== undefined && typeof body.resolved !== 'boolean') return bad('Send resolved as true only after checking DTDC.')
  const name = `Qimati${order}`
  const success = (members: number[], state = 'requested', reconciled = false) => Response.json({ ok: true, order: members[0], number: expected, members, state,
    ...(reconciled ? { reconciled: true, message: 'Loupe checked earlier sends in Shopify after at least 10 minutes and confirmed this order is unfulfilled.' } : {}) }, { headers })
  const missing = () => bad(`${name} has no live DTDC X booking from Loupe.`, 409)
  try {
    const client = new ShopifyClient()
    const { data: row, error } = await supabaseServer().from('slip_prints').select('order_id,strip,settled_at')
      .eq('shop_domain', client.config.storeDomain).eq('order_number', order).maybeSingle()
    if (error) return bad('The slip could not be read. Try again.', 503)
    if (!row) return missing()
    const strip = row.strip as SlipStrip, tracking = strip.tracking, number = tracking?.number
    const replay = async () => {
      const previous = await ownerCancelFor(row.order_id, expected, order)
      if (!previous || previous.note !== note) return null
      if (number === expected || strip.ownerCancel?.number === expected) await warnPacked(previous.order_number, expected, note, previous)
      return success(previous.members ?? [previous.order_number], previous.state)
    }
    if (number !== expected) {
      const saved = await replay()
      if (saved) return saved
    }
    if (strip.dTracking || number?.startsWith('D')) return bad(`${name} has a hand-written D sticker. Loupe can only cancel DTDC X bookings.`, 409)
    if (number && (tracking?.courier === 'Delhivery' || (!tracking?.courier && strip.carrier === 'Delhivery'))) return bad(`${name} is with Delhivery. Only DTDC X bookings can be cancelled here.`, 409)
    if (number && (number !== expected || strip.roll || scanCarrier(number, tracking?.courier) !== 'DTDC' || tracking?.cancelled?.includes(number))) return missing()
    if (tracking?.boxes?.length) return bad(`${name} has multiple boxes. A single cancellation would leave live labels.`, 409)
    const unit = await supabaseServer().rpc('flow_owner_unit', { p_shop: client.config.storeDomain, p_number: expected })
    if (unit.error) throw unit.error
    const rows: Member[] = unit.data
    const carriers = rows.filter(m => m.carrying)
    if (carriers.length !== 1 || !rows.some(m => m.order_id === row.order_id)) return await replay() ?? missing()
    const carrier = carriers[0]
    const members = [carrier.order_number, ...rows.filter(m => !m.carrying).map(m => m.order_number).sort((a, b) => a - b)]
    const ids = Object.fromEntries(rows.map(m => [m.order_id, m.order_number]))
    const readAt = new Date().toISOString()
    const fulfilled = (n: number) => bad(`Qimati${n} is already fulfilled in Shopify. Nothing was cancelled.`, 409)
    const unknown = (name: string) => bad(`Shopify could not confirm ${name} is unfulfilled. Nothing was cancelled.`, 409)
    for (const member of rows) {
      if (!member.order_id) return bad(`Qimati${member.order_number} has no slip. Nothing was cancelled.`, 409)
      const status = fulfilment(await readDispatchOrder(client, member.order_id))
      if (status === 'unknown') return unknown(`Qimati${member.order_number}`)
      if (status !== 'unfulfilled') return fulfilled(member.order_number)
      if (member.settled) return bad(`Qimati${member.order_number}'s slip is already settled. Nothing was cancelled.`, 409)
    }
    const checks: Record<string, 'fulfilled' | 'unfulfilled'> = {}
    const cancel = () => requestCancel({ orderId: carrier.order_id, orderNumber: carrier.order_number, courier: 'DTDC', number: expected, members: ids, reason: 'owner',
      note, deliberate: true, by: 'agent', resolved: body.resolved === true, readAt, checks: { ...checks } })
    let state = await cancel()
    if (state.startsWith('verify:')) {
      // SQL names only attempts already ten minutes old. Re-read after that boundary, including
      // the actual send target when this order was only a prospective partner.
      const attempts: Record<string, string> = JSON.parse(state.slice(7))
      for (const id of new Set([...Object.keys(ids), ...Object.values(attempts)])) {
        const current = await readDispatchOrder(client, id)
        const status = fulfilment(current)
        if (status === 'unknown') return unknown(current.name)
        if (ids[id] && status !== 'unfulfilled') return fulfilled(ids[id])
        if (status === 'partial') return bad('An earlier send is not fully accounted for in Shopify. Nothing was cancelled.', 409)
        for (const [request, target] of Object.entries(attempts)) if (id === target) checks[request] = status
      }
      state = await cancel()
    }
    if (state === 'requested' || state === 'reconciled') {
      await warnPacked(carrier.order_number, expected, note)
      return success(members, 'requested', state === 'reconciled')
    }
    const [reason, member] = state.split(':')
    const pending = reason === 'verify' ? Object.values<string>(JSON.parse(state.slice(7))).find(id => ids[id]) : undefined
    const who = pending ? `Qimati${ids[pending]}` : /^\d+$/.test(member) ? `Qimati${member}` : name
    if (reason === 'sent') return bad(`${who}: a fulfilment was confirmed for this order or number. Check Shopify. Nothing was cancelled.`, 409)
    if (reason === 'busy' || reason === 'verify') return bad(`${who}: A fulfilment with this number was attempted and its result is not known. Check the order in Shopify. Retry after 10 minutes so Loupe can check again.`, 409)
    if (reason === 'reference') return bad(`${who}: An earlier booking request for this order never got its answer (${state.replace(/^reference:(?:\d+:)?/, '')}). Check DTDC for it, then cancel again with \`resolved: true\`.`, 409)
    if (reason === 'printing') return bad(`${who}: A page of this order is printing. Try again in a minute.`, 409)
    if (reason === 'changed') return bad(`${who}'s slip changed. Check the parcel. Nothing was cancelled.`, 409)
    if (state === 'already' || state === 'unknown') return await replay() ?? missing()
    return bad(`${name}'s parcel may already be with DTDC. Nothing was cancelled.`, 409)
  } catch {
    return bad(`Loupe could not confirm the cancellation for ${name}. Try again.`, 503)
  }
}
