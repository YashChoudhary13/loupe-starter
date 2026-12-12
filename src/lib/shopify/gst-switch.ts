import { ShopifyClient } from './client'
import { ShopifyError } from './errors'

/**
 * D211: the one switch for GST-inclusive prices, shared with the storefront theme: the shop
 * metafield `qimati.gst_inclusive` (boolean). Not set or false = Shopify prices are ex-GST and the
 * checkout adds GST, as before D211. True = Shopify prices include GST.
 *
 * Read from Shopify every time it is needed, never cached, so the owner turns it on in Shopify
 * admin with no deploy and a long-running script sees the change at its next publish. A read
 * that fails throws: a price never goes out, or comes in, under a guessed rule.
 */
export const GST_SWITCH_QUERY =
  'query LoupeGstSwitch { shop { metafield(namespace: "qimati", key: "gst_inclusive") { value } } }'

export async function readGstInclusive(client: Pick<ShopifyClient, 'graphql'> = new ShopifyClient()): Promise<boolean> {
  const data = await client.graphql<{ shop?: { metafield: { value: string } | null } | null }>(GST_SWITCH_QUERY)
  if (!data?.shop) {
    throw new ShopifyError('Shopify did not return the shop, so the GST price rule (qimati.gst_inclusive) is unknown.', { kind: 'graphql', retryable: false })
  }
  const value = data.shop.metafield?.value
  if (value === undefined || value === 'false') return false
  if (value === 'true') return true
  throw new ShopifyError(`The shop metafield qimati.gst_inclusive reads "${value}", not true or false.`, { kind: 'graphql', retryable: false })
}
