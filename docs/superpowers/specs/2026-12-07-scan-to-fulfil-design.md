# Scan to fulfil (D191)

*2026-12-07. Owner, approving the build: "I do not want any mistakes arising in our fulfilment process." The rules are
section 7 of the order-flow rules finalised with the owner the same day (`Qimati SHIPPING/order-flow-2026-12-07/RULES.md`,
outside the repo); this spec builds them.*

## Problem

At the fulfilment station a packer opens every order in the Shopify app, types or scans the tracking number and
fulfils. Since D184 Loupe books the DTDC number when the slip prints and prints it as a barcode, so the number itself can
find the order: one scan per parcel, no order picked by hand, a club's orders together, a held or cancelled parcel
stopped before Shopify tells the customer it shipped. A fulfilment emails the customer and the bot sends the WhatsApp
shipping message, so a wrong one cannot be taken back.

## Decisions

| Question | Answer |
|---|---|
| Where | "Scan a parcel" at the top of `/dispatch`, phone first; the hand list below keeps refusing anything not In progress (R7.12), and since 7 Dec anything held by the one definition (a Shopify hold on any part, a hold word in the note, a hold tag, or not fully paid) in its precheck (`handPlan` in `push.ts`) |
| Which numbers | Only a live X-series DTDC number on a slip (`strip.tracking.number`); the carrier comes from the number, never `strip.carrier`. D, Tirupati and India Post parcels stay on the hand list |
| What travels | The carrying order plus the orders its slip recorded (`strip.with`). Nothing is guessed in |
| Holds | Loupe lifts one hold only: an older partner recorded as held when the slip printed goes out with the parcel, its Shopify hold released at the confirm tap once the carrying order is fulfilled (owner, 7 Dec evening; R7.8, R4.4). "Held" is the packing list's own rule (`holdReason`: Shopify hold, a hold word in the note, a hold tag, scheduled) applied to a fresh read |
| Trust | The server reads the slip rows and every order fresh. The browser sends only the code and, after a confirm, what it showed |
| Machinery | The existing parcel tables, the row claim, the single-attempt `fulfillmentCreate`, the re-read that decides, `events`. No schema change |
| Customer notice | Unchanged: `notifyCustomer: true` on every fulfilment |
| Who | Any active operator; the actor comes from the session |

## Resolving a scan (`src/lib/dispatch/scan.ts`)

The code is normalised with `normalizeTracking`. Then, in order:

1. The slip's order barcode (`orderScan`, D180): "That is the order barcode. Scan the tracking barcode."
2. Not a tracking number (`trackingProblem`). This also keeps an empty or short scan away from rows whose number is `''`;
   `liveSlips('')` answers nothing without asking the database.
3. Slip rows whose live number is the scan (`strip->tracking->>number`). None: a row listing it in `cancelled`
   (`strip @> {"tracking":{"cancelled":[n]}}`) is a STOP naming the order and where it now travels: the order its
   `ridesOn` names (R3.3), else the live slip whose `with` lists it; otherwise "Loupe did not assign this number",
   pointing to the hand list.
4. Two rows with the number live: STOP, "Two orders carry this number".
5. Not an X number (a D-series number main still books): amber, nothing written, "Not fulfilled here. Send it as usual;
   its number goes in the hand list tomorrow." The parcel is meant to leave (R7.1).
6. `tracking.error` beside the number: STOP, the address changed after the slip printed, reprint the slip.
7. The carrying order also on another live slip's `with`: STOP until the owner says which parcel it is in, but only while
   that slip's own parcel can still leave (lead, 7 Dec): a slip whose number is cancelled, or whose order Shopify shows
   fulfilled, cancelled or archived (read fresh, only when such a slip exists), or does not return at all (deleted, or
   too old for the app to read), claims nothing. The same for a rider another slip lists. A failed read (network,
   Shopify down) fails the scan before anything is written.
8. Partners: `strip.with`, each mapped by order number to its own `slip_prints` row (every order in `with` got a slip or
   a baseline row in the same print), plus the riders: every slip row whose `strip.ridesOn.number` is the scan
   (`src/lib/dispatch/scan-slips.ts`, `strip->ridesOn->>number`). A rider joined after the carrying slip printed (R3.3),
   so `with` never names it; it goes through the same partner checks and is never "held at print". Rows riding on the
   carrying order with another number (an older one after a re-booking) are read too. A partner rides on exactly this
   parcel or on none: any partner whose `ridesOn` names another order or another number, a rider whose record cannot
   be read, and a rider another live slip lists are all amber, never sent and never dropped. A carrying slip that itself
   records riding elsewhere stops. `ridesOn` (written by order-flow package B, nothing on main writes it yet) is read
   through a narrow local shape (`ridesOnOf`) and checked field by field. "Held at print" is
   `with[].status === 'HOLD'` / `heldWith`.
9. A number typed by hand in the list below against the carrying order or a partner (an open Dispatch row in another
   parcel, with another number or none) is a STOP: "Clear it there first, then scan again." The scan never pushes or
   overwrites it. The same goes for the scanned number typed against any other order, in any open parcel: once this
   parcel left, that row would push the number to another customer. The scan's parcel is the carrying order's own
   parcel for this number, or none yet. A row with no number has one way out that always works, and the stop names
   it: "<n> has a row without a number in the list below. Press "Remove this row" on it there, then scan again." The
   card shows that link (the existing discard) whenever its parcel has no number, is not pushed and has no order
   pushing; emptying a number the row had removes a lone, never-pushed row (staged or failed) whatever the courier
   source (F3, 8 Dec).

## Classifying (pure, `src/lib/dispatch/scan-plan.ts`)

Carrying order, first match wins:

| State | Result |
|---|---|
| cancelled | STOP |
| fulfilled with this number | already; go on to the partners |
| archived | STOP |
| held by the hold rule (any part on hold, note word, tag, scheduled) | STOP |
| not paid | STOP |
| fulfilled with another number, or without one | STOP, naming it |
| address today ≠ the address the number was booked for (`addressKey`) | STOP: reprint the slip |
| nothing In progress (`packedStatuses`, one function: the owner's pending rule for manual orders changes only it) | STOP |
| too large, items at two locations | STOP as today (`planPush`) |
| In progress | fulfil |

Partner, first match wins:

| State | Result |
|---|---|
| no slip row | amber, not fulfilled |
| a number typed in the list below | STOP the parcel (step 9) |
| cancelled | red: take its items out |
| fulfilled with this number, or fully with another | already, skipped |
| its own row carries `takenOut` (a slip took it out of a parcel; its own next page has not printed) | never sent as a partner (B3): red take-out line while held or not fully paid, else amber "was taken out of this parcel by a slip"; the hand list's paper travellers leave it out too |
| listed, not riding on this parcel, its own slip naming a courier of another family (DTDC X, D tracking and a roll sticker are one) | amber, never sent (lead, 8 Dec); only stops a line that would send |
| held at print and newer than the carrying order | amber, not fulfilled; does not stop the parcel |
| held at print and newer, its own row now riding on exactly this number (its hold lifted while the carrier was still in the office, R4.5) | a rider: fulfilled when In progress, red when held now, every rider check (review M1) |
| held now, not held at print | red: put on hold after the slip printed, take its items out |
| held at print, older, a Shopify hold whose reason is not OTHER (or not read) | red: "on hold in Shopify for <reason>. Take its items out of the parcel; ask the owner." Never released (R7.8) |
| no longer fully paid | red: take its items out (R7.7, R7.9) |
| held at print, older, still held, edited (its row carries `edited: true`, or its lines differ from the stored lines, ED2) | red: "was edited while on hold. Loupe leaves it; take its items out of this parcel. It goes when staff lift its hold." Never released: it gets no page until its release (ED case B, lead 8 Dec) |
| archived, partly fulfilled with another number, another address, its own live number (held at print or not) | amber, not fulfilled, nothing released |
| held at print, older, still held, every Shopify hold OTHER (or only a note word or tag), Shopify would fulfil it once released | release: "Was on hold. Goes with this parcel." (plain, counted on the Send button); at the tap its Shopify hold is released, then it is fulfilled although not In progress (R7.8) |
| held at print, older, hold lifted by staff (or released by an earlier scan), Shopify offers to fulfil it | lifted: fulfilled although not In progress (R7.8, the only exception) |
| In progress | fulfil |
| anything else | amber: not In progress |

Same person means same name, address, pincode and phone: a partner's `addressKey` must equal the carrying order's.

ED (lead, 8 Dec): an order edited after its slip printed carries `strip.edited: true` on its own slip row until a page
writing its lines prints (flow-b sets it no later than the page is queued). ED2 (lead, 8 Dec, on costs measured live):
every door also compares the lines itself, with the watcher's own rule (`editedNow`): edited when the flag is set OR
`lineChanges(row.lines, slipLines(fresh))` is not empty, `row.lines` being the lines the slip row stored and `fresh` the
order as just read (the order read gains `lineItems(first: 100)` with the slip reader's scalars, +11 requested and +3
actual points; the scan's slip reads gain `lines`). Never compared: a row without stored lines (old code), lines that did
not fit one page (the flag alone decides). This closes the gap before the watcher's pass and holds when it is down.
After the tables, and only when the parcel
would otherwise send (no other stop or block), the first flagged order (the carrier, then each partner, riders too)
that is not cancelled, not held or not fully paid now (R1.3), not already fulfilled with this number, and either In
progress or held at print (a page comes for it) turns the whole parcel into a STOP: its line `stop` (carrier) or
`block` (partner), "<n> was edited after its slip printed. Its new slip has not printed yet. Open Print slips and press
Print, then scan again. If nothing prints, wait 3 minutes and press Print again."; every other line "Not sent: this parcel waits."; recorded as `edited`. Also for a partner the
scan would not send (taken out, its own courier): Print clears it at any hour. A flagged order held now is left by its
own line (case B above, or its existing red line); one not In progress and not held at print gets no page, so its own
amber line leaves it rather than a stop Print could never clear. A flagged carrier whose number is not an X number
turns "Send as usual" into the same stop at once, without reading Shopify (the flag only: nothing is read to compare). The confirm tap resolves again, so a flag
set after the sheet stops the tap. The hand list's typed push reads the flag in the same slip read as `takenOut` and
refuses the order ("… then push again"), after cancelled, held and not fully paid, before taken out.

A plain parcel (the carrying order to fulfil, every partner already fulfilled) is fulfilled on the scan. A parcel with
nothing left to send shows its card. Anything else needs one tap on the row ("Fulfil N orders"); the tap sends back the
number and every order's verdict, and the server resolves and classifies again and refuses any difference.

## Writing

1. The parcel is found or created (`dispatch.staged`, origin scan). Two phones creating it at once meet at the carrying
   order's unique open row; the loser adopts the winner's parcel.
2. The carrying order first: its row, a fresh read, then `pushRow` (the loop body of `pushParcel`): claim, send once,
   a re-read decides. An already-fulfilled carrying order goes through too (`sendPlan`: done), so its row is settled.
   A row Loupe marked fulfilled is re-checked in Shopify: if Shopify no longer shows the fulfilment (cancelled in
   Admin), the order fails loudly ("ask the owner"). Partners are sent only once the carrying order is fulfilled.
3. Each partner to send: its row (`dispatch.grouped`), a fresh read, `pushRow`. A lifted partner is fulfilled from its
   open items, only when Shopify lists the create-fulfilment action for them (`canFulfil`). A release partner first has
   its OTHER holds released by id (`fulfillmentOrderReleaseHold` with `holdIds`, 2026-07; single attempt; a hold of
   another reason placed since stays and nothing is sent for it; a hold that is only a note word or a tag has nothing
   to release), then a re-read decides: still held, or not readable, and nothing is sent for it
   (`dispatch.hold_release_failed`); free, `dispatch.hold_released`, then its fulfilment as a lifted partner. Released
   but not fulfilled, its line says so ("its hold was released, but it was not fulfilled ... Scan this parcel again to
   finish it"); the rescan reads it as lifted.
4. `markPushed` once anything was fulfilled, so the parcel shows in "Pushed in the last 30 days"; `dispatch.pushed` or
   `dispatch.failed` with `origin: 'scan'` and each order's verdict and result. A scan that sends nothing records
   `dispatch.scanned` with its outcome, so every refusal is in `events`.

At most one fulfilment per order per number (R7.11): one open Dispatch row per order (the unique index), one claim per
row, one mutation per claim, and `sendPlan` treats any fulfilment with this number as done.

Speed (owner, 7 Dec evening: "Checking" took several seconds; D133 measured 250 ms a database round trip and 470 ms a
Shopify read). No decision or order of safety changes:
- The signed cookie is checked first (no network); the operator's row is checked beside the first reads (D174's order),
  and its answer comes before anything is written or answered.
- The reads go out in waves, each side by side: what needs only the number (live and cancelled slips, open rows with the
  number), then what needs the slip (the listing, the listed slips, the riders, the carrying order's rows and its Shopify
  read), then the partners' rows and reads as soon as their slip rows are in. The checks run in the same order with the
  same answers; a read started early is awaited only where the old order needed it.
- The order read for the classification is the one the send uses: no second Shopify read before the fulfilment. The row
  claim, the fulfilment's own refusal (a hold or a cancel placed in between) and the re-read after it guard that moment.
  A row Loupe says is fulfilled is still checked against Shopify, and a released partner is still re-read.
- A known parcel's rows come from the lookup; a new parcel's row comes back with its insert (no read of it again). A
  partner's row: the parcel's own rows are read (its row there, whatever its status, is used: another scan may have just
  sent it), else it is inserted after the parcel's last row (`unique (parcel_id, position)`), reading again once on a
  unique violation. The history rows (staged, grouped, hold released), the parcel's pushed mark and the
  scan's own row go out beside the results they depend on and are awaited before the answer. Partners go side by side,
  each under its own claim, started as soon as the carrying order is known fulfilled. Live test: a club of four or more, whose
  fulfilments reach Shopify at once through the single-attempt writer; a throttled one is safe (the re-read decides, the
  line says it was not sent, a rescan finishes it), but worth seeing once.
- The answer carries the server's milliseconds per stage (`scan-timing.ts`: lookup, read, fulfil, save, total), also as
  a `Server-Timing` header and in the scan's events row (the time up to that write); the row shows the total, "3.2 s".

Measured under a controlled clock with those latencies and 1 s a Shopify write (`tests/dispatch-scan-timing.test.ts`):
a plain parcel 6.2 s before, 3.2 s now; a club of three 2.5 s to the sheet and 13.3 s from the tap before, 1.2 s and
5.9 s now; a club with a held older order 11.6 s from the tap before, 7.4 s now. What is left of a plain parcel's 3.2 s:
sign-in and slips 0.25, the order read 0.47, the parcel and its row 0.5, the claim 0.25, the fulfilment 1.0, the re-read
0.47, the results 0.25. Not changed: the re-read after the fulfilment (it is what decides a lost answer), the claim as its
own write, and no database function (one would save about 0.25 s on a club, nothing on a plain parcel, where the
Shopify read is the slower half of the second wave).

## Screen (R10)

`POST /api/dispatch/scan` is a route, not a server action: Next runs one page's server actions one after another, and
the next parcel must not wait. The route takes the page's own origin (Loupe's faces, or the host the request came to,
the check Next makes for server actions) and JSON only. Each scan is its own row at once ("Checking"), settles to green,
amber or red, and is told by colour, a word, a sound (Web Audio, the QC tones) and a vibration together. The newest
answer and any row awaiting its tap are shown in full; older rows shrink. The same code while it is being checked, or
within 2.5 s of its answer, is ignored. A row says "Still checking. The network is slow. Keep scanning." after 2 s and
gives up after 20 s with an amber "No answer … scan it again" (safe: idempotent). The list below refreshes once the
table has been quiet for 4 s, not once per parcel. The field keeps focus for a handheld scanner, except while the camera
runs. Messages at the table say "scan again", never the list's "push again" (`pushRow` takes the wording).

Keys (`src/components/dispatch/scannerKeys.ts`): a desk scanner's characters typed while a button has focus go to the
scan field, and its Enter or Tab submits them, so a focused button is never pressed by a scan. A club's "Send N orders"
answers only a tap or a mouse click: a click raised by Enter or Space has `detail` 0 and is ignored, and nothing gives the
button focus. A screen reader's activation (VoiceOver, TalkBack) also arrives with `detail` 0, so it cannot send a club;
that is the rule's cost, not a bug. Live test: scan with the real desk scanner while Stop and while Send has focus (it
may end a scan with Enter or Tab, both submit), and send one club by tap on the phone and by click at the desk.

Camera (`src/lib/dispatch/finder-scan.ts`, `src/components/dispatch/finderDecoder.ts`; Order QC's camera is untouched):
- Reader: the browser's own `BarcodeDetector` where it lists Code 128 (Android Chrome), which sees every barcode in the
  frame with its box; only what the finder shows counts, even as "in view". Elsewhere (iPhone Safari) zxing, Code 128
  only, on the visible width and the aiming frame's height again above and below it: every few rows, both ways round,
  every barcode along each row; one value read on rows one under the other is one barcode, its top and bottom rows give
  its height, and one that runs off the band has no known centre. A detector that throws hands over to zxing; while the
  detector runs, zxing looks about once a second, and when twice it reads a tracking number in the aim that the detector
  did not, the detector is dropped for the session (one that lists Code 128 yet reads nothing). No look stops the camera.
- Which barcode: only one whose own centre, on both axes, is inside the corners. A tracking number by the scan's own rules
  first, the one nearest the centre (the order barcode beside it is ignored); the order barcode alone is sent as before.
- When it counts: read twice at least 150 ms apart. The same number is not read again while it is in view or for 3 s
  after; a different number counts only once the last one has been out of view 400 ms (lead, 7 Dec: the reader never
  hops to a second slip while the first is in view, and a parcel under the one just moved counts after the gap). QC's
  "clear the view" rule does not apply: a second read of a parcel is answered ALREADY SENT.
- The list: the number of a club waiting for its tap, read again, folds into that row ("read ×2"); once a parcel goes,
  no other row of its number is left waiting (it reads ALREADY SENT).
- The finder says "Read. Next parcel." after a read.

Not built from the screen draft's "feels instant" list (`fulfilment-ux/notes.md` section 7): today's slip index on the
phone (naming the order at 0 ms), answering the order barcode and D pattern on the phone without the server (the server
answers them in one database read and records them in `events`), a request id kept in IndexedDB across reloads and
offline, a cap on parallel requests. Each plugs into `useScanRows`.

Split for the fulfilment screen design to restyle: row states `src/lib/dispatch/scan-rows.ts` (pure), behaviour
`src/components/dispatch/useScanRows.ts`, markup `src/components/dispatch/ScanPanel.tsx`.

## Deviations, and facts the code gave

- On `main` (`a80e393`) Delhi, NCR and Rajasthan are still booked as GROUND EXPRESS and their D numbers stored on the
  slip; the scan does not fulfil them (step 5), and since 3 Dec those bookings may be cancelled outside Loupe
  (`dtdc_cancel.py`), which never updates `slip_prints`. D186, which stops booking them, is on a branch.
- "Already fulfilled with this number" comes before "archived" for the carrying order: Shopify can archive an order once
  it is fulfilled, and a rescan of a parcel that went must say so.
- Stricter than the rules as written: two slips with one number, the carrying order on another live slip, a partner
  with its own live number, a partner without a slip row all stop or stay unfulfilled.

## Tests

`tests/dispatch-scan-plan.test.ts` (both tables row by row), `tests/dispatch-scan.test.ts` (an in-memory world,
`tests/helpers/scan-world.ts`, with the unique open row and the conditional claim; parallel scans and confirms count
`fulfil` calls), `tests/dispatch-scan-rows.test.ts` (row states), `tests/dispatch-scan-route.test.ts` (origin, JSON,
actor, confirm shape). The jsonb lookups are proven against the twin's PostgREST.

## Out of scope (where each plugs in)

- The fulfilment-mismatch check and its WhatsApp alert (R6.3): a reader over `slip_prints` live numbers and Shopify
  fulfilments; `scan-plan.ts` `sameNumber` / `otherNumber` are the comparison.
- Delhivery booking at print (R1.5): `scanCarrier` gains the Delhivery number shape.
- Writing `ridesOn` (R3.3): order-flow package B; the scan already reads it.
- Cancelling a number when an order goes on hold (R4.1): `bookTracking` / a hold webhook; the scan already stops a held
  order.
- The Dispatch day summary and date picker (R8): `listParcels`.
- Slip printing is unchanged.
