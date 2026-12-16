import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const record = vi.fn<(notice: unknown) => Promise<void>>(async () => {}), unreadable = vi.fn<(notice: unknown) => Promise<void>>(async () => {})
vi.mock('@/lib/dispatch/auto-store', () => ({ recordHoldNotice: (notice: unknown) => record(notice), recordUnreadableHoldNotice: (notice: unknown) => unreadable(notice) }))
vi.mock('@/lib/shopify/webhooks', () => ({ handleProductsCreate: vi.fn(async () => {}), handleProductsUpdate: vi.fn(async () => {}), handleProductsDelete: vi.fn(async () => {}) }))
import { POST } from '@/app/api/webhooks/shopify/route'
import { HOLD_TOPICS, parseHoldNotice, unreadableAlert, unreadableNotice } from '@/lib/dispatch/hold-notice'

// D217, partner item 2: every Shopify hold is recorded as it happens, so a hold placed and lifted between two watcher reads
// still stops the courier-scan job. Invented ids, a test secret; no customer data.
const NOW = new Date('2026-12-07T11:05:00Z')
/** Shopify's documented shape for fulfillment_orders/placed_on_hold (the per-hold topic's sample is not in the docs). */
const placed = { fulfillment_order: { id: 'gid://shopify/FulfillmentOrder/5862841122838', status: 'on_hold', fulfillment_holds: [{ id: 'gid://shopify/FulfillmentHold/77', reason: 'other', reason_notes: 'Buyer Asha Rao asked to wait, 9 Main Road' }] } }

describe('parseHoldNotice: what a verified hold delivery leaves', () => {
  it('the fulfilment order, the hold and its reason, and the time Shopify says it happened; never the notes', () => {
    expect(parseHoldNotice('fulfillment_orders/placed_on_hold', placed, '2026-12-07T11:01:00.123456789Z', NOW)).toEqual({ fulfillmentOrder: '5862841122838', at: '2026-12-07T11:01:00.123Z', topic: 'fulfillment_orders/placed_on_hold', hold: '77', reason: 'other' })
    expect(JSON.stringify(parseHoldNotice('fulfillment_holds/added', placed, null, NOW))).not.toMatch(/Asha|Main Road|wait/)
  })
  it('the per-hold topic in the shapes it may take; an order id when the payload names one; the receipt time without a header', () => {
    expect(parseHoldNotice('fulfillment_holds/added', { fulfillment_hold: { id: 9, fulfillment_order_id: 'gid://shopify/FulfillmentOrder/12', reason: 'AWAITING_PAYMENT' } }, null, NOW))
      .toEqual({ fulfillmentOrder: '12', at: NOW.toISOString(), topic: 'fulfillment_holds/added', hold: '9', reason: 'AWAITING_PAYMENT' })
    expect(parseHoldNotice('fulfillment_holds/added', { fulfillment_order: { id: 12, order_id: 450789469 }, created_fulfillment_hold: { id: 3, reason: 'other' } }, 'not a time', NOW))
      .toEqual({ fulfillmentOrder: '12', at: NOW.toISOString(), topic: 'fulfillment_holds/added', order: '450789469', hold: '3', reason: 'other' })
  })
  it('nothing to match a parcel by (no fulfilment order), or another topic: nothing', () => {
    expect(parseHoldNotice('fulfillment_holds/added', { fulfillment_hold: { id: 9 } }, null, NOW)).toBeNull()
    expect(parseHoldNotice('products/update', placed, null, NOW)).toBeNull()
    expect(HOLD_TOPICS).toEqual(['fulfillment_holds/added', 'fulfillment_orders/placed_on_hold'])
  })
})

describe('an unreadable notice (partner round 6, item 5)', () => {
  it('keeps only the topic, the time, the payload\'s key names, and ids it can see; one owner alert a day says so', () => {
    expect(unreadableNotice('fulfillment_holds/added', { fulfillment_hold: { id: 'gid://shopify/FulfillmentHold/91', reason_notes: 'Asha' }, 'odd key!': 1, note: 'Asha Rao' }, 'abc-123', null, NOW))
      .toEqual({ topic: 'fulfillment_holds/added', at: NOW.toISOString(), keys: ['fulfillment_hold', 'note'], hold: '91', webhook: 'abc-123' })
    expect(unreadableNotice('fulfillment_holds/added', 'not json', null, null, NOW)).toEqual({ topic: 'fulfillment_holds/added', at: NOW.toISOString(), keys: [] })
    expect(unreadableAlert('2026-12-07')).toEqual({ kind: 'left_without_scan', key: 'left_without_scan:auto:hold_notice:2026-12-07', orders: [], headline: 'A Shopify hold notice could not be read.',
      lines: ['Loupe kept its ids, not its contents. Until its format is known, a hold placed and lifted between two watcher reads may be missed.', 'Ask the owner.'] })
  })
})

describe('the webhook route: Shopify\'s HMAC first, as for products; then the notice is recorded', () => {
  const SECRET = 'test-secret-not-real'
  beforeEach(() => { vi.stubEnv('SHOPIFY_STORE_DOMAIN', 'example-store.myshopify.com'); vi.stubEnv('SHOPIFY_CLIENT_ID', 'test-id'); vi.stubEnv('SHOPIFY_CLIENT_SECRET', SECRET); record.mockClear() })
  afterEach(() => { vi.unstubAllEnvs() })
  const post = (topic: string, body: unknown, secret = SECRET, at = '2026-12-07T11:01:00Z') => {
    const raw = JSON.stringify(body)
    return POST(new Request('https://loupe.example/api/webhooks/shopify', { method: 'POST', body: raw, headers: { 'x-shopify-topic': topic, 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(raw, 'utf8').digest('base64'), 'x-shopify-triggered-at': at } }))
  }
  it('a wrong signature is refused before anything is read or written', async () => {
    expect((await post('fulfillment_holds/added', placed, 'another-secret')).status).toBe(401)
    expect(record).not.toHaveBeenCalled()
  })
  it('a verified hold delivery is recorded, both topics; a product delivery records no hold', async () => {
    for (const topic of HOLD_TOPICS) expect((await post(topic, placed)).status).toBe(200)
    expect(record.mock.calls.map(([notice]) => notice)).toEqual(HOLD_TOPICS.map(topic => ({ fulfillmentOrder: '5862841122838', at: '2026-12-07T11:01:00.000Z', topic, hold: '77', reason: 'other' })))
    expect((await post('products/update', { id: 1 })).status).toBe(200); expect(record).toHaveBeenCalledTimes(2)
  })
  it('a hold that could not be recorded answers 500, so Shopify delivers it again (its time comes with it)', async () => {
    record.mockRejectedValueOnce(new Error('database down'))
    expect((await post('fulfillment_holds/added', placed)).status).toBe(500)
    expect(record).toHaveBeenCalledTimes(1)
  })
  it('the partner\'s round 6, item 5: a payload Loupe cannot read is kept as unreadable (its ids and key names only) and told, never dropped in silence', async () => {
    unreadable.mockClear()
    const odd = { hold: { id: 'gid://shopify/FulfillmentHold/91', notes: 'Buyer Asha Rao, 9 Main Road' }, customer: { name: 'Asha Rao' } }
    expect((await post('fulfillment_holds/added', odd)).status).toBe(200)
    expect(record).not.toHaveBeenCalled()
    expect(unreadable.mock.calls.map(([notice]) => notice)).toEqual([{ topic: 'fulfillment_holds/added', at: '2026-12-07T11:01:00.000Z', keys: ['customer', 'hold'] }])
    expect(JSON.stringify(unreadable.mock.calls)).not.toMatch(/Asha|Main Road/)
    unreadable.mockRejectedValueOnce(new Error('database down'))
    expect((await post('fulfillment_holds/added', odd)).status).toBe(500) // not kept either: Shopify delivers it again
    // Not even JSON: kept as unreadable too.
    const raw = 'not json'
    const response = await POST(new Request('https://loupe.example/api/webhooks/shopify', { method: 'POST', body: raw, headers: { 'x-shopify-topic': 'fulfillment_holds/added', 'x-shopify-hmac-sha256': createHmac('sha256', SECRET).update(raw, 'utf8').digest('base64') } }))
    expect(response.status).toBe(200); expect(unreadable.mock.calls.at(-1)?.[0]).toMatchObject({ topic: 'fulfillment_holds/added', keys: [] })
  })
})
