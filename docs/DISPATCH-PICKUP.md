# Pickup checks and staff alerts

## Order desk

When a courier has a parcel and Shopify still shows the order open, check the current label, pickup evidence, order contents and any other boxes. Keep the original tracking number. Do not send a second parcel, cancel the original number or pack this order into a new one.

A missing scan cannot tell you where the parcel is. Check the pickup photo or receipt and ask the courier to locate it. If another order from that customer prints separately, follow the printed parcel split in QC.

A page waiting for courier confirmation stays blocked. A picked-up box or a cancellation that still cannot be confirmed needs a person to verify the parcel. Do not force a replacement through Shopify.

## DTDC X pilot

Set `AUTO_FULFIL=dtdc-x:YYYY-MM-DD` for one India calendar day. Before and after that day the job runs in shadow. To finish early, return the setting to `shadow` and restart Loupe. The existing `on` setting covers more parcels and is outside this pilot.

The job runs every ten minutes in the collection window. Eligible X bookings need a matching DTDC pickup_completed event that day, one paid order in progress, a single original printed PACK slip, one box, one fulfilment order, completed QC before pickup and no previous dispatch attempt. A missing piece still open does not stop the parcel (owner, 22 Dec 2026): the customer gets a refund or a coupon. The usual address, edit, hold, booking and duplicate checks still apply. A staff fulfilment already recorded in Shopify is left alone. Check `auto.run` for mode and totals, `auto.fulfilled` for the courier proof, and Shopify for the actual tracking. Keep using QC. Retain collection photos for a separate comparison after handover.

## Change a parcel

Admins and the designated dispatch operator can use **Change a parcel** at the bottom of [Print slips](/dispatch/print). The automatic printing page omits the panel. Look up a slip to change the courier, save a customer preference, add a box or resend a returned parcel. The usual pickup and order checks apply.

Set the server variable `PARCEL_OPERATOR_ID` to one active operator's `app_users.id`. Clear it and restart Loupe to return to admin-only access. The page and all five actions check the signed-in account. Deactivating the account blocks access. Other admin actions, including printing with a roll sticker, retain their existing restrictions.

Choose **Future orders for this customer** to save a courier or return to usual routing. The preference belongs to the Shopify customer account. The supported customer tags are `Courier:Delhivery`, `Courier:DTDC`, `Courier:Tirupati` and `Courier:India Post`. Use one tag. A profile change leaves existing labels untouched. A guest order without a linked customer has no profile to remember.

The customer tag `Address:Saved` (owner, 22 Dec 2026) covers a customer whose orders arrive without an address: before the slip prints, Loupe copies the customer's saved Shopify address onto the order. An address typed at checkout is never replaced. An incomplete saved address leaves the slip on Need Address.

A direct courier change for one parcel, an explicit India Post order tag and the international rule keep their existing priority. For domestic bookings the customer choice comes before regional defaults. Check waiting pages if coverage fails, a courier refuses a parcel or customer tags conflict. Do not hand over a parcel with two labels.

## Operations

- The watcher, print queue, cancellation request and cancellation worker guard existing courier numbers even with automatic fulfilment off. The worker rechecks all pending numbers for the order before each courier call. The print queue waits for a confirmed cancellation before issuing a replacement.
- The live courier read must show a pre-pickup trail. Earlier pickup evidence in order-flow events, the latest trial state, the morning pickup list or a retained cancellation vetoes a conflicting answer. Historical evidence alone cannot authorize a Shopify write.
- In a clubbed parcel the payment is read again just before an older order's hold is lifted. A refund, cancellation, new address or edit since the check keeps the hold. If the newest order was refunded after it was fulfilled, the older ones wait for a person.
- Each courier's last check runs at 10:30 (Delhivery) and 15:15 (DTDC) IST, only with `AUTO_FULFIL=on`. Shopify's `fulfillment_holds/added` notice is registered by the nightly reconcile.
- The courier job in shadow mode sends staff warnings and compares Shopify against carrier scans. It never changes Shopify. Keep using the dispatch scan and recording manual stickers until automatic fulfilment is separately verified.
- WhatsApp destinations belong only to the bot’s alert route. Never put phone numbers in Loupe or use the command allowlist to address alerts.
- The bot records Meta acceptance per destination. Loupe retries incomplete pairs with the same key after 1, 2 and 5 minutes. A failed alert remains visible in Dispatch. Acceptance does not prove handset delivery. Check the bot execution and provider delivery reports if a warning is missing.
- The evening report runs at 21:05 IST and retries an unsuccessful WhatsApp send at 21:20. Existing historical alerts are not replayed on release.

## Regression checks

Run the cancellation, late-hold, slip, QC club, courier trial, dispatch custody and flow alert tests before changing these checks. Use an isolated Postgres and PostgREST instance for database tests. The opt-in movement test requires a loopback database gateway, DISPATCH_TEST_TWIN=local and the fixture-only.myshopify.com test domain. Never point it at a live shop.
