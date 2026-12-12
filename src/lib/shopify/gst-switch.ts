import { ShopifyClient } from './client'
import { ShopifyError } from './errors'

/**
 * D211: the one switch for GST-inclusive prices, shared with the storefront theme: the shop
 * metafield `qimati.gst_inclusive` (boolean), written by `switch.py` (metafieldsSet) in the
 * gst-inclusive-2026-12-12 folder of Qimati SEO. Not set or false = Shopify prices are ex-GST and the
 * checkout adds GST, as before D211. True = Shopify prices include GST.
 *
 * Read from Shopify every time it is needed, never cached, so it needs no deploy and a
 * long-running script sees a change at its next publish. Not set reads as off: Loupe cannot
 * tell it from a metafield its token cannot see, hence the read with Loupe's token on the day.
 * Every failure to read it throws a GstSwitchError: a price never goes out under a guessed rule.
 */
export const GST_SWITCH_QUERY =
  'query LoupeGstSwitch { shop { metafield(namespace: "qimati", key: "gst_inclusive") { value } } }'

/** Keeps the Shopify error's kind and retryable, so a failed publish is recorded as any Shopify failure is. */
export class GstSwitchError extends ShopifyError {}

const unreadable = (why: string, cause?: unknown) =>
  new GstSwitchError(`Could not read the GST switch (qimati.gst_inclusive): ${why}`, {
    kind: cause instanceof ShopifyError ? cause.kind : 'graphql',
    retryable: cause instanceof ShopifyError && cause.retryable,
  })

export async function readGstInclusive(client: Pick<ShopifyClient, 'graphql'> = new ShopifyClient()): Promise<boolean> {
  const data = await client
    .graphql<{ shop?: { metafield: { value: string } | null } | null }>(GST_SWITCH_QUERY)
    .catch((cause: unknown) => { throw unreadable(cause instanceof Error ? cause.message : String(cause), cause) })
  if (!data?.shop) throw unreadable('Shopify did not return the shop.')
  const value = data.shop.metafield?.value
  if (value === undefined || value === 'false') return false
  if (value === 'true') return true
  throw unreadable(`it reads "${value}", not true or false.`)
}

/** For an intake that must not be refused (D211): logs the failure and answers null, "rule unknown". */
export function switchUnknown(cause: unknown): null {
  console.error('D211: GST switch unreadable, incoming Shopify prices stored empty:', cause instanceof Error ? cause.message : cause)
  return null
}
