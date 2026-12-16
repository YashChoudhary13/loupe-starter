import { recordHoldNotice, recordUnreadableHoldNotice } from '@/lib/dispatch/auto-store'
import { HOLD_TOPICS, parseHoldNotice, unreadableNotice } from '@/lib/dispatch/hold-notice'
import { verifyShopifyWebhookHmac } from '@/lib/shopify/webhook-verify'
import {
  handleProductsCreate,
  handleProductsDelete,
  handleProductsUpdate,
} from '@/lib/shopify/webhooks'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Shopify → Loupe (D102). HMAC first — the raw body is verified against the
 * app client secret before anything is parsed, and a bad signature is a 401
 * with no detail. Handlers are small and idempotent, so the work runs inline
 * and Shopify gets its 200 well inside the 5-second budget; any handler
 * failure still returns 200 for a VERIFIED payload, because Shopify's retry
 * storm cannot fix a Loupe-side bug and the nightly reconciliation is the
 * backstop.
 */
export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text()
  const hmac = request.headers.get('x-shopify-hmac-sha256')
  if (!verifyShopifyWebhookHmac(rawBody, hmac)) {
    return new Response('unauthorized', { status: 401 })
  }

  const topic = request.headers.get('x-shopify-topic') ?? ''
  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    if (!HOLD_TOPICS.includes(topic)) return new Response('ok', { status: 200 })
    payload = undefined // a hold delivery that is not JSON is kept as unreadable below
  }

  // D217 (partner item 2): a hold, recorded as it happens for the courier-scan job; one that could not be recorded answers 500,
  // so Shopify delivers it again with its original time. Nothing but ids, the reason and the time is kept.
  if (HOLD_TOPICS.includes(topic)) {
    const triggeredAt = request.headers.get('x-shopify-triggered-at'), notice = parseHoldNotice(topic, payload, triggeredAt, new Date())
    try {
      // One Loupe cannot read is kept as unreadable and told, never dropped in silence (partner round 6, item 5).
      if (notice) await recordHoldNotice(notice)
      else await recordUnreadableHoldNotice(unreadableNotice(topic, payload, request.headers.get('x-shopify-webhook-id'), triggeredAt, new Date()))
    } catch (cause) {
      console.error(`shopify webhook ${topic} not recorded:`, cause instanceof Error ? cause.message : String(cause))
      return new Response('not recorded', { status: 500 })
    }
    return new Response('ok', { status: 200 })
  }

  try {
    if (topic === 'products/create') await handleProductsCreate(payload as never)
    else if (topic === 'products/update') await handleProductsUpdate(payload as never)
    else if (topic === 'products/delete') await handleProductsDelete(payload as never)
  } catch (cause) {
    console.error(`shopify webhook ${topic} failed:`, cause)
  }
  return new Response('ok', { status: 200 })
}

export function GET(): Response {
  return new Response('method not allowed', { status: 405 })
}
