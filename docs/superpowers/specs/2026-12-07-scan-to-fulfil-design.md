# Scan to fulfil (D191)

*2026-12-07. Owner, approving the build: "I do not want any mistakes arising in our fulfilment process."*

## Problem

At the fulfilment station a packer opens every order in the Shopify app, types or scans the tracking number and
fulfils. Since D184 Loupe books the DTDC number when the slip prints and prints it on the slip as a barcode, so
the number itself can find the order: one scan per parcel, no order picked by hand, a club's orders together, and a
held or cancelled parcel stopped before Shopify tells the customer it shipped. A fulfilment emails the customer and
the bot sends the WhatsApp shipping message, so a wrong one cannot be taken back.

## Decisions

| Question | Answer |
|---|---|
| Where | A scan area at the top of `/dispatch`, phone first; the list below is unchanged |
| Which numbers | Only a number Loupe assigned: a slip row whose live number (`strip.tracking.number`) is the scan. D, Tirupati and India Post parcels without one stay on the type-and-push list |
| What travels | The carrying order plus the orders recorded on its slip (`strip.with`). Nothing is guessed in |
| Trust | The server reads the slip rows and every order fresh. The browser sends only the code and, after a confirm sheet, what the sheet showed |
| Machinery | The existing parcel tables, the row claim, the single-attempt `fulfillmentCreate`, the re-read that decides, `events`. No schema change |
| Customer notice | Unchanged: `notifyCustomer: true` on every fulfilment |
| Who | Any active operator; the actor comes from the session |

## Design

### Resolving a scan

The code is normalised with `normalizeTracking`. Then, in order:

1. The slip's order barcode (`orderScan`, D180): "That is the order barcode. Scan the tracking barcode."
2. Not a tracking number (`trackingProblem`): said, nothing read.
3. Slip rows whose live number is the scan (`strip->tracking->>number`). None:
   - a row lists it in `strip.tracking.cancelled` (`strip @> {"tracking":{"cancelled":[n]}}`): **STOP**, "This number
     was cancelled. Do not send this parcel with this slip.", naming the order; a slip whose `with` lists that order
     and that holds a live number is named as the parcel it now travels with;
   - otherwise: "Loupe did not assign this number. For D, Tirupati and India Post parcels, type the number against
     the order in the list below." Nothing is fulfilled.
4. Two slip rows with the same live number: **STOP**.
5. The slip's courier maps to a Dispatch carrier explicitly (`DTDC` → `DTDC`, nothing else today). Any other: **STOP**.
6. A live number kept after a failed cancel on an address change (`tracking.error` beside a number): **STOP**.
7. Partners are the orders in the carrying row's `strip.with`, looked up by order number in `slip_prints` (every order
   in `with` got a slip or a baseline row in the same click, so each has one).
8. The parcel: the carrying order's own Dispatch parcel for this number (its open row, else its fulfilled row), or none
   yet. If the carrying order is staged in another parcel (another number, or none), or this parcel holds a hand-staged
   order that is not on the slip: **STOP**, "clear it in the list below".

### Classifying (pure, `src/lib/dispatch/scan-plan.ts`)

Every order is read fresh from Shopify (`readDispatchOrder`, which now also returns payment status, note, tags and
the shipping address).

Carrying order, first match wins:

| State | Result |
|---|---|
| cancelled | STOP |
| fulfilled with this number | Already fulfilled; go on to the partners |
| archived | STOP |
| on hold in Shopify | STOP: on hold, do not send |
| held by its note or tags (the packing-list words) | STOP |
| not paid | STOP |
| fulfilled with another number, or without one | STOP, naming the number |
| delivery address changed since the number was booked (D184 `addressKey`) | STOP: reprint the slip |
| nothing In progress (`packedStatuses`, one function) | STOP |
| too large, items at two locations | STOP as today (`planPush`) |
| In progress | fulfil |

Partner, first match wins:

| State | Result |
|---|---|
| no slip row, staged by hand in another parcel | amber, not fulfilled |
| cancelled | red: cancelled, take its items out |
| fulfilled with this number, or fully fulfilled with any | already fulfilled |
| archived, partly fulfilled with another number, not paid, held by note or tags, its own live number on its slip | amber with the reason |
| on hold in Shopify | release the hold, then fulfil (owner, 7 Dec 2026) |
| hold released by an earlier scan of this parcel, now open | finish: fulfil |
| In progress | fulfil |
| anything else | amber: not In progress |

A plain parcel (the carrying order to fulfil, every partner already fulfilled) is fulfilled on the scan. A parcel with
nothing to fulfil shows its card. Any other parcel shows a confirm sheet: each order, its state, what will happen, and
"Fulfil N orders". The confirm call sends back the number and each order's verdict; the server resolves and classifies
again and refuses if anything differs.

### Writing (`src/lib/dispatch/scan.ts`)

1. The parcel is found or created (`dispatch.staged`, origin scan); two phones creating it at once meet at the
   carrying order's unique open row and the loser adopts the winner's parcel.
2. The carrying order: claim its row, fulfil once, re-read (`pushRow`, the loop body of `pushParcel`). Partners are
   touched only when it is fulfilled now or was fulfilled with this number before.
3. Each partner in order: its row is added (`dispatch.grouped`). A held one: `dispatch.hold_releasing` is written
   first (if that write fails, the hold is not touched), `fulfillmentOrderReleaseHold` on each held fulfilment order,
   re-read; still held means "not sent". Then claim, fulfil once, re-read.
4. `markPushed` once anything was fulfilled, so the parcel shows in "Pushed in the last 30 days"; then
   `dispatch.pushed` or `dispatch.failed` with `origin: 'scan'`. A scan that writes nothing records `dispatch.scanned`
   with its outcome, so every refusal is in `events`.

**A partner whose fulfilment fails after its hold was released** is shown red: "its hold was released, but it was not
fulfilled … scan this parcel again to finish it." Shopify now shows it unfulfilled and open, which the table refuses for
an ordinary partner. The rescan finishes it because the `dispatch.hold_releasing` event for this parcel and order is a
positive record that Loupe released it for this parcel: an open partner with that record is `finish`. Writing the record
before the release (and not releasing when the record cannot be written) means a released partner always has it.

At most one fulfilment per order per number: an order has at most one open Dispatch row (the unique index), a row is
claimed by one request at a time, the mutation is sent once, and any order whose fresh read shows a fulfilment with
this number counts as done and is never sent again.

### Screen

A field that keeps focus (a handheld scanner types and presses Enter) and `CameraScan` (paused while a scan is
answered or the sheet is open). A large green, red or amber card with the order and tracking numbers in big type,
`navigator.vibrate` (done `[120]`, stop `[400,150,400]`, check `[150,100,150]`) and the QC tones; the last scans of the
session below. The same code within 2.5 s of the last is ignored; any later rescan is answered by the server, which
says "Already fulfilled".

## Deviations from the brief

- **D numbers.** The brief says Loupe books only X numbers. On `main` (`a80e393`) Delhi, NCR and Rajasthan are still
  booked as GROUND EXPRESS (D series); D186, which stops that, is on a branch. The scan treats every live number on a
  slip alike.
- **"Already fulfilled" comes before "archived"** for the carrying order: Shopify can archive an order once it is
  fulfilled, and a rescan of a parcel that went must say so, not STOP.
- **Stricter than the brief:** an unpaid carrying order, one held by note or tag words, an address changed after
  booking, two slips with one number, and a number staged by hand all STOP; a partner with its own live number, no slip
  row, a note or tag hold, or a partial fulfilment with another number is amber.
- **Released partners** are fulfilled from their open fulfilment orders as well as In-progress ones (a released hold
  leaves the order open); no separate "mark In progress" write.

## Tests

`tests/dispatch-scan-plan.test.ts` (both tables, row by row), `tests/dispatch-scan.test.ts` (an in-memory store with the
unique open-row rule and conditional claims, and a fake Shopify): plain scan; club with a held partner; held carrying
order; cancelled number with "travels with"; unknown number; order barcode; changed sheet refused; release then failed
fulfilment finished by a rescan; parallel scans and parallel confirms counting `fulfil` calls; a lost response. The
jsonb lookups are proven against the twin's PostgREST.

## Out of scope (where each plugs in)

- Fulfilments made elsewhere checked against the assigned number, with a WhatsApp alert: a reader over
  `slip_prints` live numbers and Shopify fulfilments; `scan-plan.ts`'s `otherNumber` is the comparison.
- Delhivery booking at print: `scanCarrier` in `scan-plan.ts` gains `Delhivery`.
- The new club booking rule (7 Dec: an older slip with a live number keeps it and the new order rides on it): partners
  would then also come from rows that name the carrying order, in step 7 of resolving.
- Cancelling a number when an order goes on hold: `bookTracking` / a hold webhook; the scan already STOPs a held order.
- The Dispatch day summary and date picker: `listParcels`.
- Slip printing is unchanged.
