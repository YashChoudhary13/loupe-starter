# Pickup checks and staff alerts

## Order desk

When a courier has a parcel and Shopify still shows the order open, check the current label, pickup evidence, order contents and any other boxes. Keep the original tracking number. Do not send a second parcel, cancel the original number or pack this order into a new one.

A missing scan cannot tell you where the parcel is. Check the pickup photo or receipt and ask the courier to locate it. If another order from that customer prints separately, follow the printed parcel split in QC.

A page waiting for courier confirmation stays blocked. A picked-up box or a cancellation that still cannot be confirmed needs a person to verify the parcel. Do not force a replacement through Shopify.

## Operations

- The watcher, print queue, cancellation request and cancellation worker guard existing courier numbers even with automatic fulfilment off. The worker rechecks all pending numbers for the order before each courier call. The print queue waits for a confirmed cancellation before issuing a replacement.
- The live courier read must show a pre-pickup trail. Earlier pickup evidence in order-flow events, the latest trial state, the morning pickup list or a retained cancellation vetoes a conflicting answer. Historical evidence alone cannot authorize a Shopify write.
- The courier job in shadow mode sends staff warnings and compares Shopify against carrier scans. It never changes Shopify. Keep using the dispatch scan and recording manual stickers until automatic fulfilment is separately verified.
- WhatsApp destinations belong only to the bot’s alert route. Never put phone numbers in Loupe or use the command allowlist to address alerts.
- The bot records Meta acceptance per destination. Loupe retries incomplete pairs with the same key after 1, 2 and 5 minutes. A failed alert remains visible in Dispatch. Acceptance does not prove handset delivery. Check the bot execution and provider delivery reports if a warning is missing.
- The evening report runs at 21:05 IST and retries an unsuccessful WhatsApp send at 21:20. Existing historical alerts are not replayed on release.

## Regression checks

Run the cancellation, late-hold, slip, QC club, courier trial, dispatch custody and flow alert tests before changing these checks. Use an isolated Postgres and PostgREST instance for database tests. The opt-in movement test requires a loopback database gateway, DISPATCH_TEST_TWIN=local and the fixture-only.myshopify.com test domain. Never point it at a live shop.
