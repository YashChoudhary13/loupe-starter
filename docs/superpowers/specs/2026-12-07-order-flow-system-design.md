# Order flow: system design and work packages

*2026-12-07. Design for the rules in `Qimati SHIPPING/order-flow-2026-12-07/RULES.md` (final 7 Dec; R-numbers below are
that file's). Base: origin/main `dcbd643` (D190). Package A (scan to fulfil, D191) is being built on `claude/scan-fulfil`;
this is the rest, made to merge with it.*

Read for it: the rules; `CLAUDE.md`, `docs/CONTEXT.md`, `docs/DESIGN.md`; D135, D138, D146, D152, D156, D157, D162,
D180 to D184 and the D190 commit; `src/lib/slips/*`, `src/lib/shopify/{slip-orders,dispatch-orders,qc-orders,webhooks}.ts`,
`src/lib/dispatch/*`, `src/lib/qc/bot.ts`, the Print slips and Dispatch screens and routes, the slip and dispatch
migrations, `scripts/configure-cron.ts`; `claude/slips-d-no-booking` (`c20c3dc`, D186); A's spec and working diff (read
only); the Mac scripts in `Qimati SHIPPING/` and the answers they saved; `office-print-relay`; `ceo-bot`. No live call was made.

## 1. Today

**done** · **part** (the rest is said) · **missing** · **wrong** (main does the opposite) · **A** (package A, in build).
Files are `src/lib/...` unless a path is given.

| Rule | State | Where, and what is missing |
|---|---|---|
| R1.1 | part | HOLD and Need Address slips print by design (R1.2, R1.4); an unsettled courier still prints, as CHECK COURIER (`slips/render.ts:34`) |
| R1.2 | done | marks `slips/plan.ts:110-112`; a held slip is never booked (`slips/print.ts:91`) |
| R1.3 | part | unpaid orders never print (`slips/plan.ts:98`, "left out" `slips/print.ts:49`); nothing yet treats them as held (hold list) |
| R1.4 | part | Need Address slip without courier (`slips/plan.ts:119`, `slips/print.ts:72-75`); the address is picked up only by a manual Reprint one order (D181, `slips/print.ts:157`); no Need Address list |
| R1.5 | part | DTDC X booked at print, D190 label on the slip (`slips/print.ts:115-148`, `slips/dtdc.ts`, `slips/render.ts:58-75`); Delhivery not booked |
| R1.6 | wrong | a failed booking prints without a number, with a warning line (`slips/print.ts:141`, `slips/render.ts:100-107`) |
| R1.7 | part | TIRUPATI and INDIA POST named (`slips/render.ts:14`); main still books D-series as GROUND EXPRESS (`slips/dtdc.ts:20-27,112-118`); D186 only on its branch |
| R1.8 | missing | a foreign address has no six-digit pin and prints CHECK COURIER (`slips/print.ts:78-80`) |
| R1.9 | wrong | CHECK COURIER prints (`slips/render.ts:15,34,106`) |
| R1.10 | done | Loupe has no pickup call (only `delhivery_book.py` on the Mac makes pickups) |
| R2.1 | wrong | every "DTDC did not book" moves the parcel to Delhivery or India Post (`slips/print.ts:93-101`), account answers too: on 7 Dec DTDC answered `NO_SERIES_AVAILABLE` (X numbers finished) and slips printed DELHIVERY. No alert |
| R2.2 | part | one failure does not stop the rest (`slips/print.ts:146`); no retry after 10 s; the failed slip prints anyway |
| R2.3, R2.4, R2.5 | missing | the wallet is read only on the Mac (`delhivery_mcp.py get-wallet-details`) |
| R3.1, R3.2 | done | held is never booked; a fulfilled order is not in the open list (`shopify/slip-orders.ts:7,52`), so it never clubs |
| R3.3, R3.7 | wrong | D184 cancels the older live numbers and books the newest order (`slips/print.ts:110-147`) |
| R3.4 | part | the newest order is booked and older held orders are named on its strip (`slips/plan.ts:108-117`) |
| R3.5 | wrong | the newest of a club printing together is booked (`slips/print.ts:120-121`); the rule wants the oldest not held |
| R3.6, R3.8, R3.9 | missing | |
| R4.1, R4.3 | missing | no hold is noticed after print; a refused cancel is only reported (`slips/print.ts:137,175`) |
| R4.2 | part | QC shows Hold for Shopify's own hold only (`components/qc/QcScreen.tsx:230`, `ClubQcScreen.tsx:201`), not note or tag words or unpaid; the station is A |
| R4.4 | done | main never releases a hold. A's working diff adds `releaseHolds` and its spec says "release the hold, then fulfil": that must not merge (R4.4, R7.8) |
| R4.5 | missing | D184.7: a released HOLD slip is not booked |
| R4.6 to R4.8 | missing | |
| R5.1 | part | only on a manual Reprint one order (`slips/print.ts:166-183`); a refused cancel keeps the old number and books nothing; no top line |
| R5.2 | part | QC blocks a cancelled order (`shopify/qc-orders.ts:95`), Dispatch refuses it (`dispatch/plan.ts:7`); the number is not cancelled |
| R5.3 to R5.6 | missing | done by hand on the Mac (`dtdc_cancel.py`, `fulfil_one.py`, the `shopify-tracking-update` answers) |
| R5.7 | part | failed marks stored (`slip_prints.progress`) and retried per batch on Print slips; no day summary |
| R6.1, R6.2 | A | Order QC and Dispatch type-and-push exist (D135) |
| R6.3 | missing | |
| R6.4 | part | Dispatch lists every In-progress order for type-and-push; no courier highlight, age or previous-day view |
| R6.5 to R6.8 | missing | |
| R7.1 to R7.11 | A | |
| R7.12 | done | `dispatch/plan.ts:10-18` |
| R8.1 to R8.3 | missing | |

Also found: "D189" names three commits: `035f80e` (Dark Pink), `8216bff` (Demand card) and the india-post tag rule, which
exists only on the second Mac (`claude/india-post-tag`, not on origin). D190 has no DECISIONS entry. DTDC's X series ran
out on 7 Dec (vault log 8359, 8384): no X booking works, from Loupe or the Mac, until DTDC issues a new series.

## 2. Architecture

### 2.1 Shape

```
office PC, /dispatch/print?auto, every 3 min, kiosk print (D156)
  └ POST /api/slips: print pipeline (B). New orders become slip rows + pages; due pages are claimed;
    courier choice → club decision (C) → booking (couriers) → one document of every ready page → In progress
pg_cron (Supabase) → POST /api/cron/* with CRON_SECRET
  ├ order-watch (E), every 3 min: Shopify changes → cancel numbers, queue pages, alerts
  ├ number-cancels (B), every 3 min: courier cancels with retries (R4.3)
  ├ alerts (H), every 5 min: resend what did not go
  └ daily: hold-list 16:31 + 17:00 (G) · morning-check 09:00, pickup-check 12:00 (J) · delhivery-wallet (D)
Dispatch screens (A, F, G, I) → the server functions of §2.10
alerts (H) → Telegram (the owner's bot) · WhatsApp through the bot's loupe-alert door (L)
```

Three rules hold it together:
1. **Couriers are booked only inside a print request**, from fresh reads: first slips, released holds, changed
   addresses, courier changes, boxes, re-sends alike. Everything else only queues a page or a cancel.
2. **Paper only from the office PC's page.** Loupe keeps rendering HTML; no PDF on the server (rejected in D146; the
   relay's system door takes PDF or TSPL only, and a second renderer would drift from the first).
3. **The scan and the hand list stay the only ways to fulfil.** The watcher reads and alerts; it never fulfils.

### 2.2 Couriers

Interface: `src/lib/couriers/types.ts` (P0, §3). Adapters:
- `couriers/dtdc.ts` (B) wraps the proven calls of `slips/dtdc.ts` and adds `track`: Shipsy `GET …/consignment/track?reference_number=`
  with the same api-key (it reads API-booked numbers only, vault 8164). `findByReference` answers null (no proven lookup).
- `couriers/delhivery.ts` (D): book `POST /api/cmu/create.json` (form `format=json&data=`, fields as `delhivery_book.py:78-87`,
  Express, `pickup_location: Qimati`); label `GET /api/p/packing_slip?wbns=` as JSON (not the PDF); cancel `POST /api/p/edit`
  `{waybill, cancellation: "true"}`; track `GET /api/v1/packages/json/?waybill=` (up to 50) and `?ref_ids=` for
  `findByReference`; balance through the Delhivery One MCP gateway (`tools/call get-wallet-details`; token by
  client_credentials at `<D1_AUTH_URL>/realms/<D1_REALM>/protocol/openid-connect/token`; headers as `d1_mcp_mint/server.py`).
  Never a pickup request (R1.10).
- `couriers/fake.ts` (B): scripted answers, used by every package's tests.

Classification (R2.1), from the answers saved in `Qimati SHIPPING/*-bookings`:

| Call | account: red, alert, same courier | order: next courier | unknown |
|---|---|---|---|
| DTDC book | message `NO_SERIES_AVAILABLE` (arrives with reason `WRONG_INPUT`), HTTP 401/403, 5xx, network error before sending | any other `success: false` (`SERVICE TYPE … NOT APPLICABLE…`, `TAT data not found…`, `Special destination not enabled…`) | timeout after sending |
| Delhivery book | remarks with `manifest charge`, `balance` or `wallet` (the `Prepaid client manifest charge` crash), 401/403, 5xx | `serviceable: false`, a refused pin or address | timeout after sending; "order id already exists" → `findByReference` |
| cancel | 401/403, 5xx, timeout: retry | DTDC `BOOKING_NOT_SYNCED`: retry later; any refusal: retry, then the picked-up check (R4.3) | |

Courier choice (B, `setCouriers`), first match wins: tag `india-post` (also `India Post`, `indiapost`) → India Post ·
shipping country not IN → International · a phone on `DELHIVERY_PHONES` → Delhivery · Gujarat → Tirupati · no address →
none · pincode: DTDC serves → DTDC (D186's `near()` zone → "D tracking - DTDC", never booked) · else Delhivery serves →
Delhivery · else India Post · no answer → red, retried (R1.9). An order refusal moves DTDC X → Delhivery (if it serves) →
India Post, and Delhivery → India Post.

References: an order's first booking uses its name (`Qimati9801`); later bookings of the same order add `-2`, `-3`
(re-book), `-B2` (box), `-R1` (re-send). Delhivery keeps a cancelled booking's order id taken (vault 8405), and a fresh
reference keeps DTDC's duplicate behaviour out of play. The reference goes in `strip.tracking.ref`.

### 2.3 The print queue

Everything that must reach paper is a row of `slip_pages`. An order's first slip is a page too, so one mechanism books,
retries, goes red and prints.

| Kind | Top line | Queued by | At print | Barcode of a number |
|---|---|---|---|---|
| slip | none | print request (B) | DTDC X or Delhivery and PACK/CLUB: club decision (C), then book | its own new number |
| released | Hold -> In progress | watcher (E), R4.5 | club decision: ride, or book | new number; a rider's page names order and number in type only |
| address | Address changed, new slip | watcher (E), R5.1; Need Address that got an address | courier chosen again, book | new number |
| added | Order edited, added items | watcher (E), R5.3 | nothing booked, the number stays | none; number in type |
| courier | Courier changed, new slip* | owner (I), R5.4 | the chosen courier, book | new number |
| box | Second box* | action (I), R5.5 | book box 2 | box 2's number |
| resend | Sent again* | action (I), R5.6 | book (the order is read by id: it is fulfilled) | new number |
| club | Club, new number* | pipeline, R3.9 Delhivery | book again with the joint pieces | new number |

\* default wording, not in the rules; the owner may reword.

States: `queued` → `working` (claim token and time; a claim older than 5 minutes is taken back) → `printed` (in this
request's document, with `batch_id`), or `red` (booking or courier check failed; `next_try_at`), `question` (R3.6),
`dropped` (cancelled, fulfilled or held again before it went out; with the reason). One waiting page per order and kind.

One print request, the button or the PC's tick:
1. Read the open orders (as today). New orders get a slip row and a `slip` page in one SQL call (`slip_claim`), so a
   crash never leaves a row without its page; two requests still split the orders (`unique (shop_domain, order_id)`).
2. Claim the due pages: queued, or red with `next_try_at` passed. While a courier is down, only its oldest page (the probe).
3. Per page, from the fresh read (a `resend` page reads its fulfilled order by id): gone from the open list or
   cancelled → drop; plan its mark again (held now → a `slip`
   prints as HOLD and is not booked, a `released` page drops); courier choice; `decideParcel` (C); then book:
   - an order refusal moves to the next courier and books at once;
   - an account failure waits 10 s and tries once more (R2.2); failing again the page goes red, `next_try_at` + 5 min.
     Three account failures in a row with the same code for one courier mark it down (`order_flow_state`
     `courier:<id>`): its other pages go red without a call, other couriers go on (R2.3), one alert per outage;
   - unknown: Delhivery asks `findByReference` before booking again; DTDC goes red as "answer lost" and waits for a
     person (§5, risk 3);
   - a page red for 2 days stops being tried and waits for Retry (hard rule 4).
4. Render one document of every ready page, by order number; mark them printed; mark In progress in Shopify (first
   PACK/CLUB slips, released pages, red slips that booked; eight at a time as today); store `lines` and `address_key`.
5. One `slips.printed` event: counts, numbers booked, pages red, timings.

What prints (B, `render.ts`): a `slip` page is today's slip. Its label block is DTDC's (D190) or Delhivery's (D,
`slips/label-delhivery.ts`); without a readable label, the header shows the number, its barcode and the courier's name.
A rider's slip says "Travels with Qimati9801" and never prints another order's barcode. Every other kind prints its top
line in a black box above the strip, then the label or header, then at most 8 item lines and "N more lines on the slip
printed <date>"; `added` prints only the added items, and removed ones as "Removed, do not pack". The middle cell keeps
D186's "D tracking - DTDC", TIRUPATI, INDIA POST, DELHIVERY, adds INTERNATIONAL, and never says CHECK COURIER.
"Print with roll sticker" (R2.4, `admin` only) prints a red page with ROLL STICKER in that cell and no number.

The office PC's page posts when its read lists new orders **or** due pages (a `due.pages` prop), so a released hold or a
changed address is on paper about 6 minutes after the change (one watcher tick, one page tick). After 16:30 (`autoDue`
false) nothing prints by itself except the hold list (G); a page queued in the evening prints at the PC's first read next
morning, top line and all (R4.5, R5.1). The button prints at any time. Reprint one order (D181) no longer books: it renders
what is stored, and queues an `address` page when the slip needs one.

Print slips (B) lists above its batches: red pages with their reason and Retry (and Print with roll sticker for the
owner), the questions of R3.6, the Need Address orders until their address arrives (R1.4), and same-customer pairs with
different addresses.

### 2.4 Club decisions (R3), package C

`decideParcel` (pure, `slips/club.ts`) decides for one DTDC X or Delhivery order that can go, from its same-person
group: the customer's open orders with a slip row or printing now. Same person (R0) = `personKey` equal: name, address,
pincode and phone after `norm`. The packing-list group (phone, email, account…) still decides the mark on paper (`plan.ts`
untouched); a group member who is not the same person is never ridden or carried, and Print slips lists the pair as
"same customer, different address" for the owner.

| Outcome | When |
|---|---|
| `book` | R3.2; R3.4: the older orders are held, printed without a number, or roll sticker: this one is booked and they travel in it; R3.5: the oldest not held of those printing now; R4.5: no booked partner |
| `ride {on, cancel, rebook}` | R3.3: an older printed slip carries a live number and is not held. R3.7: several do: the oldest number is kept, `cancel` lists the other older orders (their numbers go to the cancel queue, they ride too). R3.9: the kept number is Delhivery: `rebook`, the carrying order is booked again with the joint pieces and a `club` page prints for it |
| `ask {older}` | R3.6: the older order printed more than 3 days ago, neither held nor fulfilled. The page waits as `question`; Print slips asks "Is Qimati9801 still in the office?". Any operator answers. Still here → decided again with that answer; It has left → booked alone, and the older order is raised as `left_without_scan` (owner alert, red list) |
| `wait {on}` | the carrying order of this request is red: its riders wait with it, one parcel, one fate |

A rider's strip holds `ridesOn: {order, number, courier}`. When a carrying order is booked again (address, release,
R3.9, courier change), one SQL statement rewrites `ridesOn.number` on every row riding on it. **For A:** a scanned
number's partners are the carrying row's `with` plus every row whose `strip.ridesOn.number` is that number; a number in
`strip.tracking.cancelled` names that row's `ridesOn.order` as the parcel it travels with (A's spec plans for this).

Weight: DTDC keeps the number and the desk weighs (R3.9). The joint pieces are booked when the partners are known
(R3.4, R3.5). Delhivery keeps its number too (lead, 7 Dec, until the owner answers): the R3.9 re-booking is built and
switched off by `REBOOK_DELHIVERY`, so `rebook` is always false and no `club` re-book page is made (point 30).

**Amended 7 Dec, after package C's reading of `decideParcel`** (what B must do for C's answers to be right):
1. *Order of work.* One customer's pages are processed one at a time, in ascending order number; different customers may
   still book in parallel. Each page's `ClubMember` list is built just before its decision, so a carrying order booked
   earlier in the same request already shows `live`.
2. *`printedAt`* is when the first slip that could leave (any page but a HOLD slip) printed, in an earlier request (for
   rows printed before this build, `slip_prints.printed_at`). It is null for an order whose only paper is a HOLD slip,
   for a red or waiting row, and for a page printing in this request; never the time a red row was claimed. R3.6's
   three days count from it. A held order is never packed, so it is never asked about, and once released it books
   instead of waiting on its own HOLD slip (the review of C).
3. *Booking weight.* A carrying order is booked with the pieces of itself, of every traveller (point 4) except held
   travellers newer than it (R7.9), and of the newer, not-held same-person orders printing in the same request (R3.5).
4. *Travellers.* After every `book` and every `ride`, B calls `travellers(self, group, answers, decision)` (package C,
   `slips/club.ts`) and, in the same step as the booking or the ride, sets `ridesOn = {order, number, courier}` on every
   order it names; on a `ride` also on the order itself. It names everyone who joins the parcel the decision settles:
   held orders, orders without a number, roll-sticker orders answered "here", and the riders of a number the decision
   cancels. Without it a rider stays on a cancelled number, R6.3 alerts for it and the scan's rider lookup misses it.
   `travellers` filters by `personKey`, so an order at another address is never moved.
5. *Contract.* `PageDetail.answer` became `answers` (by order number): with one stored answer, two old orders of one
   customer would be asked forever.
6. *Riders follow their carrying order.* Whenever a carrying order gets a new number outside a club decision (the
   owner's `courier` action), every row riding on it has `ridesOn.number` rewritten in the same step; inside a decision
   point 4 names them. A row never has `ridesOn` and a live number of its own, and an order never
   rides on one number while another live slip's `with` lists it (the scan's review, 31b5ddf).
7. *One person, one claim.* A person's waiting pages (same `personKey`) are claimed and decided as one unit by one
   request; a second request leaves that person alone until the first is done or its claim expires. Otherwise two
   requests are each told "book" and one parcel gets two numbers (package C's risk 1).
8. *Which pages decide.* `slip`, `released`, `address` and `club` pages go through `decideParcel`: each can book a number
   for an order's own parcel, and a same-person partner may already carry one. `courier`, `box` and `resend` pages are the
   owner's explicit actions and book without it. A page answered `wait` is decided again once its carrying order is
   booked, in the same request if possible, otherwise at the next one; it is never left without a next step.
9. *A cancelled carrying order.* When a carrying order is cancelled or refunded (R5.2) and other orders ride on its
   number, the watcher queues a `club` page for the oldest rider that is not held. B decides it like any page (it books,
   no live number being left) and points the other riders' `ridesOn` at the new carrying order (point 4). Held riders
   wait for their release. A carrying order put on hold stays R3.8: the number is cancelled and the parcel waits.
10. *Delhivery.* `SlipTracking.label` holds either courier's label (rows printed before this build read as DTDC); the
    slip draws `delhiveryLabelBlock` for a Delhivery number and never prints one under the word DTDC. A booking answered
    `REFERENCE_TAKEN` whose `findByReference` finds nothing (a half-saved shipment after a wallet failure) is booked
    under the next reference (`-2`, `-3`), never the same one, and never treated as booked. A refusal that does not name
    the destination is an `account` failure: red and an alert, never a silent move to another courier.
11. *An edit that only removes pieces* also queues an `added` page (so a refunded piece is not packed); its top line
    reads "Order edited, removed items" when nothing was added.

**Amended 7 Dec, after the reviews of C and E** (lead's decisions; the owner is told):
12. *Riders follow only the same person.* Point 6 holds while the riders are still the same person as their carrying order
    (same `personKey`). When a carrying order's address changes, its riders split off (R0): the carrying order is booked
    alone at the new address, the watcher queues a `club` page for the oldest rider that is not held, B books that rider
    as its own parcel and moves the remaining riders onto it. The group for every decision is built by `personKey` at
    that moment; a rider that is booked on its own has its `ridesOn` cleared in the same write.
13. *Who is in a club group.* The customer's open same-person orders that have a slip row or are printing now, on the
    same bookable courier as the order being decided (DTDC X with DTDC X, Delhivery with Delhivery), plus orders printed
    without any courier yet. A held order is in the group only when its own courier, worked out as for a slip (tags,
    country, the Delhivery phone list, state, pincode), is that same courier: otherwise a held India Post order would
    travel in an X parcel, stop it at the scan (R7.8) and, once released, be fulfilled with a DTDC number while its own
    slip says INDIA POST (the review of C, round 2). An order on Tirupati, India Post, D-series, International or the
    other bookable courier is left out (section 3 of the rules) and the pair is shown to the owner.
14. *Roll stickers (R3.10).* Another same-person order, older or newer, printed with a roll sticker, not held and not
    fulfilled, always gets R3.6's question whatever its age: `here` makes it an order printed without a number (R3.4), `left` takes it out.
15. *`held_at`* is set by B for a HOLD or CLUB + HOLD mark in the same statement that records the printed row (never in a
    later write: the watcher reads a null `held_at` as a hold it has not seen, and would alert the owner for a HOLD slip
    printed after 4:30 pm), and by the watcher when it notices a hold. It is cleared by B, in the
    write that records a printed `released` page and stores `address_key` and `lines`; the watcher never clears it and
    queues no `address` or `added` page while it is set. A `released` page whose order is held again at print is dropped.
    For rows printed as HOLD before this build, the watcher sets `held_at` to the HOLD slip's print time when the order
    is still held; one that is no longer held is left alone.
16. *One first page.* An order with several first-page kinds waiting (`slip`, `released`, `address`, `club`) prints one
    first page and the others are dropped.
17. *The `added` page* gets its added and removed lines at print, from the stored `lines` against the fresh order; when
    both are empty the page is dropped and nothing prints. The detail carried at queue time is not relied on.
18. *A `club` page passes on.* When the order of a `club` page is found held or cancelled at print, or its page is
    dropped for any reason before it books, B (marking a held one held) drops the page and queues the `club` page for the
    next oldest rider of the same cancelled number that is not held; with none left every rider waits for its release
    (R4.5). Otherwise the other riders stay on a cancelled number with no page (the review of C: the carrying order moved
    address, the page went to the next order, that order was held before it booked, and two more stayed stranded).
19. *A courier with no adapter.* While a bookable courier has no adapter in `couriers(env)` (Delhivery before package D is
    live), its orders print as they do today: the slip names the courier, nothing is booked, and the number is typed in
    the hand list. Delhivery's key is already on the server for the pin check, so a deploy must not start paid bookings
    by itself: `couriers(env)` holds Delhivery only when `DELHIVERY_BOOKING=on`, which the owner sets for the first
    watched booking. The wallet check does not depend on it.
20. *Alerts on a screen's path.* `raiseAlert` stores the alert first and then waits for its channels, up to 20 seconds.
    A caller inside a print or scan request calls it without awaiting; it never throws, and the alerts cron sends
    whatever is still waiting.
21. *A hold after 4:30 pm (R4.8)* alerts for a new hold first seen from 4:30 pm until the office prints again, keyed by
    order and window day.
22. *Delhivery references (the review of D).* Delhivery cannot tell a cancelled booking from a live one by reference (a
    cancelled forward booking reads "Not Picked" for weeks), and the Mac scripts have already used the bare order name
    and `-B`, `-C`, `-E`. So Loupe's Delhivery references are a space of their own: `Qimati9801-L`, then `-L2`, `-L3`;
    boxes `-LB2`; resend `-LR1`. B records the reference on the page before the call. A found waybill is adopted only
    when Loupe's own attempt with that reference ended without an answer (`unknown`, the attempt recorded), the adapter
    reports it as booked and not picked up ("Manifested", or "Not Picked" when a pickup failed meanwhile), and it is not in
    the row's own cancelled list. A retry after an account or
    unknown failure reuses the same reference, because Delhivery's duplicate refusal is what prevents a double booking.
    If that retry is refused as a duplicate after a definite failure (the wallet failure's "might have been partially
    saved"), nothing is adopted and the next reference is booked. If it is refused as a duplicate after Loupe's own
    unanswered attempt and `findByReference` finds nothing yet (Delhivery's tracking lags a fresh booking), the page
    stays red and the same reference is tried again on the bounded schedule, then a person decides; the next reference
    is never booked in that case, or one parcel would have two live paid bookings (the review of D). A booking after a deliberate cancel takes the next
    reference.
23. *A cancel after pickup (R4.3).* Delhivery accepts a cancel for a parcel already in transit and answers "cancelled".
    So after every successful cancel, B's cancel run reads the number's tracking; any state other than booked or
    cancelled (picked up, delivered, returned, or one the adapter does not know) raises the owner's alert that the
    parcel has left with a cancelled number. A real case read "return started" from the moment of the cancel, while a
    cancel before pickup keeps reading "Not Picked", which the adapter maps to booked. A read that fails is tried again
    on the next runs, three times in all.
24. *The hold sheet and parcels without a number.* A held older order that the slip of a newer, not-held D-series,
    Tirupati, India Post, International or roll-sticker order tells the desk to bring along is listed on the hold sheet
    in its own section, marked with the newer order ("in 102's parcel: lift the hold or take it out"): no scan stops that
    parcel, so the sheet is the only check. For DTDC X and Delhivery R4.7 stands: the scan stops the parcel until staff
    lift the hold.
25. *The carrier check.* Package D's migration rewrites `dispatch_parcels_carrier_check` with Delhivery; any later
    migration that rewrites it (By hand, International) keeps every earlier value.
26. *The scan reads the courier from the slip.* The scan fulfils a number under the courier recorded with it on the
    slip (`tracking.courier`; a row printed before this build has none and is DTDC), not under what the number's shape
    suggests, and stops when the two disagree. The shape (14 digits = Delhivery) only preselects the courier for a number
    typed by hand.
27. *The paper follows R0.* Today `plan.ts` groups a customer's open orders by phone, email or account, names every one
    of them on the slip ("CLUB", "bring from hold: 100") even when the address differs, and the flag "addresses differ"
    never reaches the paper. Under R0 an order at another address is not clubbed: the slip's club lines, `with` and
    `heldWith` name only same-person orders (`personKey`), on every courier; a same-customer order at another address is
    left off the paper and the pair is shown to the owner on the page. The hold sheet's "brought" section keys on what
    the paper says and needs no change.
28. *A second `released` page.* A `released` page whose row has `held_at` null at print is dropped: the release already
    printed, and this page was queued in the seconds between the watcher's read and its write.
29. *What `decideParcel` is given.* B never decides a held order (the call throws); "held" is `holdReason` or not fully
    paid, on a fresh read. `live` is the order's own live number and is null from the moment `flow_request_cancel` moves
    it; the order being decided never has a live number of its own, so its number is cancelled (one statement) before
    its `address` or `released` page is decided. On `ride {on, cancel}` each `cancel` order's number goes to the cancel
    queue in the step that sets `ridesOn`. Answers are kept per page by order number; "left" raises `left_without_scan`.
30. *Delhivery re-booking is off.* With `REBOOK_DELHIVERY` false a Delhivery club keeps its number like DTDC. Switching
    it on later needs a list of the orders each booking counted (`counted` on `live`) first: without it the re-book can
    be needless, or missing when an order joins late, and a ride decided twice after a crash re-books twice.
31. *Booking is switched, the courier is not.* `couriers(env)` holds a courier whenever its key is set, so cancel,
    track and label keep working for numbers already booked; only booking is behind the switch: B books with a courier
    only when `canBook(courier, env)` says so (Delhivery: `DELHIVERY_BOOKING=on`), and otherwise prints as in point 19.
    This replaces the wording of point 19 that left Delhivery out of `couriers(env)`.
32. *An order refusal is a known message; anything else waits* (after review-b, 7 Dec; this narrows the table in 2.2).
    A courier's refusal moves the parcel to the next courier only when its message is on a short list kept in that
    courier's adapter, of messages that speak of the destination or of the service to it. DTDC: `SERVICE TYPE … NOT
    APPLICABLE…`, `TAT data not found…`, `Special destination not enabled…`, and a refusal that names the pincode.
    "Special destination not enabled" stays on the list: on 2 Dec 2026 the owner set "a refused booking falls to
    Delhivery, then India Post" after exactly this answer (some special-destination pins book and some are refused, so
    it is about the destination). Delhivery: `serviceable: false` and a refused pin or address. Any other refusal is an
    unknown refusal: red (kind `check`, the courier's own message shown), same courier, one `courier_down` alert per
    courier, message and IST day, never an automatic move; it counts towards R2.3 like an account failure. This is what
    stops the next unknown account-side message from repeating 7 December.
    A refusal that names the destination and something else as well (a pin and a phone, an address and a name) is not
    on the list either: the next courier would get the same phone or name, so it waits red (review-d, 7 Dec).
33. *Gateway errors.* HTTP 502 and 504 from a courier's booking call are `unknown`: the booking may have been saved, so
    the page is answer-lost (Delhivery: `findByReference`; DTDC: a person checks) and is never sent again with the same
    reference by itself. 500, 503, 401, 403 and a network error before sending stay account failures.
34. *Our own data.* An order Loupe cannot send to a courier because its own data is missing (no ten-digit phone, no
    name, no pincode) is red `check`, with words that say what to correct in Shopify, and is retried on the red
    schedule. It never moves courier, because no courier refused it.
    It does not count towards R2.3 either (code `OUR_DATA`): three orders in a row with a missing phone say nothing
    about the courier (review-d, 7 Dec).
35. *Unknowns count.* Three unknown answers in a row from one courier (timeout, 502, 504) mark it down for the rest of
    the request like three account failures (R2.3); each of the three is answer-lost, the rest wait without a call. One
    booking call waits at most 20 s.
36. *A print request is bounded in time.* A request works for at most 60 s (Cloudflare cuts a request at 100 s). Pages
    not started by then stay `queued`, untouched, and the Print slips page posts again by itself while pages are queued,
    printing each answer as it arrives and saying how many are left. Bookings of different persons may run in parallel,
    at most three at a time; one person's pages stay in one unit, in order (point 7).
37. *Paper follows every batch.* A slip is marked printed in the request, before its document leaves the server, so the
    document's arrival is acknowledged: the page posts an acknowledgement once it has handed the document to the
    browser's print (`slip_batches.acked_at`). A batch not acknowledged two minutes after it was made is "not on paper":
    the office PC's auto page prints it by itself at its next read, and Print slips shows it in red with one button. An
    acknowledged batch is never printed again by itself. A reprint (of a batch or of one order) never books and never
    prints an order whose page is red, waiting or without its number: it says so instead.
38. *A taken reference is looked up, whatever came before* (review-d, 7 Dec; this replaces the two "refused as a
    duplicate" sentences of point 22). A 500 can arrive after Delhivery has saved the booking, so "a definite failure"
    proves nothing about the reference. When Delhivery refuses a create as a duplicate (`REFERENCE_TAKEN`), B looks the
    reference up (`findByReference`) before anything else. A booking found there that the adapter reports as booked and
    not picked up, and that is not in the row's own cancelled list, is this page's own booking (the `-L` space is
    Loupe's alone) and is adopted, whatever the earlier failure was. Nothing found: the page stays red and the same
    reference is tried again on the bounded schedule, then a person decides. The next reference is never booked by
    itself while the current one is taken; it is taken only after a deliberate cancel (point 22's last sentence, the
    owner's parcel actions).
39. *R7.8 corrected by the owner* (7 Dec evening, after his first live scans: "we decided old orders would've fulfilled
    on their own right, if the new order is not on hold"). An older partner recorded as held when the slip printed is
    sent with the parcel: the confirm sheet shows it as an order that will be sent, and at the confirm tap, once the
    carrying order is fulfilled, the scan releases its Shopify hold where it has one and fulfils it with the carrying
    number. This reverses rows R4.4 and R7.8 of the table in section 1 and open point 9 ("A drops the hold release"):
    the release belongs in A, for this case alone. Unchanged: a carrying order held or partly held stops the parcel; a
    partner no longer fully paid, at another address or cancelled is never fulfilled; a partner put on hold after the
    slip printed is red; a held partner newer than the carrying order is not fulfilled; By hand and the hand list stay
    strict (R7.12). For B: `heldWith` is recorded as now; the "Hold -> In progress" page still prints when staff lift a
    traveller's hold by hand before the scan, never for an order the scan has already fulfilled; no slip tells staff
    to lift the hold of a held older order that travels with a new one. B also marks an order's open part In progress
    when its "Order edited, added items" page prints (review-f: the scan and By hand fulfil only the In progress
    part).
    Lead, 7 Dec evening, after the review of the release (0bf9248): the scan releases only a hold whose Shopify
    reason is Other, the one staff use (all 23 holds on open orders that day were Other); a hold with any other
    reason (fraud risk, incorrect address, awaiting payment, out of stock) is never released and its order is red,
    take its items out. A partner no longer fully paid is red too, take its items out: by R1.3 it counts as held, and
    it became so after its slip printed (R7.9); R7.7 is amended. A hold that is only a note word or a tag needs no
    release; a Shopify hold added later to such an order cannot be told apart from the hold at print and is released.

**Ownership, amended 7 Dec:** in `slips/store.ts` (B's file) the lookups `liveSlips`, `cancelledSlips` and `slipsListing`
belong to A and stay as they are; A's rider lookup is `src/lib/dispatch/scan-slips.ts`. `addressHash`, `slipLines` and
`lineChanges` live in B's `flow/numbers.ts`, written by E and used by both (B takes them word for word from
`claude/flow-e` `src/lib/flow/react.ts`; at E's merge the lead points `react.ts` at B's copy and deletes E's); a null `address_key` or `lines` (rows printed
before this build) is never compared.

### 2.5 Noticing changes after print, package E

**Choice: polling, no webhooks.** Every rule here can wait minutes: the parcel leaves at the afternoon pickup and the
scan re-reads Shopify at the table anyway. Polling needs nothing from the owner in Shopify, survives the restart each push
to main causes, and is one code path. Webhooks (order and fulfilment-order topics through the existing
`ensureShopifyWebhooks` and HMAC route, feeding the same `react`) are the upgrade if a rule ever needs seconds; they would
need the topics registered (Loupe does that) and the app's protected-customer-data access confirmed in the Dev Dashboard.

Two reads (`shopify/flow-orders.ts`):
- every 3 minutes, `orders(query: "updated_at:>='<cursor − 10 min>'", sortKey: UPDATED_AT)` with the slip fragment (B
  exports `ORDER` and `toOrder`) plus `cancelledAt closed fulfillments { id status createdAt trackingInfo { company number } }`;
  only orders with a slip row count; the cursor (`order_flow_state` `watch:cursor`) moves to the tick's start on success;
- every 30 minutes, the backstop: each row with a live number of its own and `settled_at` null, by id, without lines,
  in case a hold on a fulfilment order does not move the order's `updatedAt` (not proven, §5).

`react(row, fresh, now)` (pure, `flow/react.ts`) is state-based, so a missed or doubled tick heals:

| Fresh order | Actions | Rule |
|---|---|---|
| cancelled, refunded or voided | cancel every live number of its own; drop its waiting pages; `settled_at` when nothing is pending | R5.2 |
| held (`holdReason`, or not fully paid), not fulfilled | `held_at` if empty; cancel every live number of its own (a carrying order too; its riders wait); a hold first noticed at or after 16:30 IST → alert "Hold placed after 4:30 pm" | R4.1, R3.8, R4.8 |
| not held, `held_at` set, not fulfilled | clear `held_at`; queue `released` | R4.5 |
| open, not held, address hash ≠ `address_key` (or Need Address and now an address) | cancel the live number (if any); queue `address`; red on Dispatch until printed | R5.1 |
| In progress, lines added since `lines` | queue `added` with the added and removed lines | R5.3 |
| a fulfilment not compared yet | `assignedNumber(row)` (own live number, box, or `ridesOn`) differs, is cancelled, or is missing while one was assigned → alert the team, once per fulfilment; fully fulfilled → `settled_at` | R6.3 |

Strip changes after the first insert are single SQL statements (§2.9), so the watcher, the pipeline and an owner action
never overwrite each other. Only the pipeline (under its page claim) books and only the cancel worker (under its row
lease) cancels; the checks of J and D only read.

### 2.6 Timed work

The scheduler stays Supabase `pg_cron` + `pg_net` calling `/api/cron/*` with `CRON_SECRET` (D30,
`scripts/configure-cron.ts`; each package appends its job). Each route is idempotent (alert keys, unique cancels, claimed
pages), so a late or doubled call does no harm. Red bookings are retried by print requests, in office time, not by cron:
nothing could print at night anyway. The watch route records its last run in `order_flow_state`; Dispatch shows it red
when older than 15 minutes (hard rule 5: a stopped cron must be seen).

| Job | UTC | IST | Route (package) | Does |
|---|---|---|---|---|
| loupe-order-watch | `*/3 * * * *` | always | `/api/cron/order-watch` (E) | §2.5 |
| loupe-number-cancels | `*/3 * * * *` | always | `/api/cron/number-cancels` (B) | due cancels; a refusal is retried every 5 min for 2 h, with the picked-up check; then an alert |
| loupe-alerts | `*/5 * * * *` | always | `/api/cron/alerts` (H) | resends after 1, 2, 5 min, then failed and shown |
| loupe-hold-list | `1 11 * * *`, `30 11 * * *` | 16:31, 17:00 | `/api/cron/hold-list` (G) | none held → "Hold list: none today"; printed and not checked by 17:00 → alert |
| loupe-morning-check | `30 3 * * *` | 09:00 | `/api/cron/morning-check` (J) | R6.7; R6.6 after 2 days |
| loupe-pickup-check | `30 6 * * *` | 12:00 | `/api/cron/pickup-check` (J) | R6.8 |
| loupe-delhivery-wallet | `*/30 3-11 * * *` | 08:30 to 17:00 | `/api/cron/delhivery-wallet` (D) | R2.5, below Rs 1,000, once a day |

### 2.7 Paper outside office time

Only the office PC's auto page prints (2.3). In office time a queued page is on paper within one read of that page;
outside it, the page waits for the next morning's first read (R4.5: office time is while the PC prints by itself, until
4:30 pm). The hold list is the one page printed after 16:30: G adds `holdListDue` to the auto page's read and prints
`/api/slips/hold-list` once a day. If the PC is off at 16:30, the 17:00 alert says the list was not checked; Dispatch has
Print hold list.

### 2.8 Alerts, package H

`flow/alerts.ts`: `raiseAlert(input)` inserts into `flow_alerts` under a unique key (a repeat is a no-op) and sends at
once; `/api/cron/alerts` resends; `resolveAlert` serves R6.6. Every alert is also a row the Dispatch red lists read, so an
alert whose channel is off is still seen. Alert text carries order numbers, tracking numbers and couriers, never a
customer's name, phone or address.

| Channel | How | Before it may send |
|---|---|---|
| owner | Telegram Bot API `sendMessage` with the "Adam Smith" bot's token to the owner's chat, Telegram HTML in the bots' note style (headline sentence, bold labels, short bullets, as `ceo-bot/fmt.mjs`). Loupe only sends; the bot process is untouched | `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID` in the server env; one test on the owner's word |
| team (number ending 3748), wallet (3748 and 4998) | `POST` to the bot's `loupe-alert` door (L), bearer `BOT_WEBHOOK_SECRET`, body `{ list: 'team' \| 'wallet', text }`. The bot keeps the numbers and sends the approved template; `text` is one line (template variables take no line breaks), never a customer's phone or name | template approved, door deployed, `BOT_ALERT_WEBHOOK_URL` (or derived beside `BOT_MISSING_WEBHOOK_URL`, as `tracking-report` is). Until then the channel is off and says so; never free text outside a 24-hour window (R9) |

Kinds and channels: `courier_down` owner (R2.1, R2.3) · `wallet_low` owner + wallet (R2.5) · `cancel_failed`,
`picked_up_while_cancelling` owner (R4.3) · `hold_after_cutoff`, `hold_list_none`, `hold_list_unchecked` owner (R4.8) ·
`still_in_office` owner (R6.6) · `mismatch` team (R6.3) · `left_without_scan`, `fulfilled_still_here` owner (R6.7) ·
`no_pickup` owner (R6.8).

### 2.9 Data model

New migration files, one per package, applied by the owner (`npm run db:push`). RLS on with no policies, service role only.

**B** `…_order_flow_queue.sql`
- `slip_prints` gains `window_day date` (R8.3, from the order's `createdAt`), `held_at timestamptz` (set at print for
  HOLD marks, by E after), `address_key text` (sha256 of `addressKey(order)` as printed), `lines jsonb`
  (`[{key, title, sku, quantity}]`, key = sku, title and variant), `settled_at timestamptz`. Older rows keep nulls.
- `slip_pages`: id, shop_domain, order_id, order_number, kind, detail jsonb, state, red_kind (`account`, `check`,
  `answer_lost`), red_reason, tries, next_try_at, red_since, claim_token, claimed_at, batch_id → `slip_batches`,
  created_by/at, printed_by/at, dropped_reason; unique (shop_domain, order_id, kind) where state is queued, red, question or working.
- `number_cancels`: id, shop_domain, order_id, order_number, courier, number, reason, state (`due`, `working`, `done`,
  `picked_up`, `gave_up`), tries, next_try_at, last_error, lease_token, lease_until, created_at, done_at; unique (shop_domain, courier, number).
- `order_flow_state` (shop_domain, key, value jsonb, updated_at): watcher cursor and last run, courier health, `pickup:<day>`.
- SQL functions, service role only: `slip_claim` (rows and `slip` pages in one transaction); `flow_set_tracking` (sets
  `strip.tracking`, keeps `cancelled`); `flow_request_cancel` (inserts the cancel and moves the number from
  `tracking.number` or `boxes` to `tracking.cancelled` in one statement: from then on no scan can send on it);
  `flow_set_rides_on` (one row, or every rider of an order).

**H** `…_flow_alerts.sql`: `flow_alerts` (id, shop_domain, kind, key unique per shop, headline, lines jsonb, orders int[],
channels text[], sent jsonb per channel, tries, next_try_at, created_at, sent_at, resolved_at, resolved_by, resolution
`resolved` or `not_resolved`, note).
**G** `…_hold_lists.sql`: `hold_lists` (shop_domain, day, rows jsonb as printed, printed_at/by, checked_at/by; unique shop and day).
**D** `…_dispatch_delhivery.sql` and **F** `…_dispatch_by_hand.sql`: `dispatch_parcels.carrier` accepts `Delhivery`, then
also `By hand` (F's migration writes the check with both).

`slip_prints.strip` keeps carrying what was printed and the numbers (A reads it). It grows (B, `slips/types.ts`):

```ts
SlipCarrier = 'DTDC' | 'Delhivery' | 'Speed Post' | 'Tirupati' | 'International'
SlipTracking += { courier?: CourierId /* absent = DTDC */; ref?: string; boxes?: { number: string; label?: CourierLabel }[] /* I */; resent?: { number: string; at: string }[] /* I */ }
SlipStrip    += { dTracking?: boolean /* D186 */; ridesOn?: { order: number; number: string; courier: CourierId }; roll?: true }
```

### 2.10 Dispatch: what the screens can ask

The screen agent designs the screens; these are the server's answers. Reads are server-only functions; actions are server
actions taking the actor from the session.

```ts
daySummary(day: string): Promise<DaySummary>        // F · R8; day = window day YYYY-MM-DD; the date picker passes any day
handList(now?: Date): Promise<HandRow[]>            // F · R6.4
redLists(): Promise<RedRow[]>                       // F · every red source in one list
holdListFor(day: string): Promise<HoldList>         // G · R4.6, R4.7
// scan: A's resolve and confirm, its own spec
fulfilByHandAction(orderId)                         // F · R6.5, In progress only (R7.12)
markHoldListCheckedAction(day)                      // G · R4.8
retryPageAction(pageId) · printWithRollStickerAction(pageId)   // B · R2.3 · R2.4 (admin)
answerStillHereAction(pageId, 'here' | 'left')      // B · R3.6, any operator
changeCourierAction(orderNumber, courier)           // I · R5.4 (admin)
addBoxAction(orderNumber) · sendAgainAction(orderNumber)       // I · R5.5, R5.6
resolveAlertAction(alertId, resolved: boolean, note?)          // H · R6.6
markPickupBookedAction(day)                         // J · R6.8 fallback (§5, risk 4)

interface DaySummary { day: string; watchLastRun: string | null
  dtdc: { booked: number; notBooked: number; x: number; d: number; roll: number; fulfilled: number; notFulfilled: number }
  delhivery: { booked: number; pickedUp: number | null; fulfilled: number; notFulfilled: number; pickupToday: boolean | null }
  indiaPost: number; tirupati: number; international: number; byHand: number
  held: number; needAddress: number; red: { booking: number; mark: number }; resent: number }
interface HandRow { orderId: string; orderName: string; courier: 'D tracking' | 'Tirupati' | 'India Post' | 'International' | 'Roll sticker'; windowDay: string; ageDays: number; travelsWith: string[] }
interface RedRow { kind: 'booking' | 'check' | 'answer_lost' | 'question' | 'mark' | 'cancel' | 'address' | 'still_in_office'
    | 'left_without_scan' | 'fulfilled_still_here' | 'mismatch' | 'different_address'
  orderName: string; since: string; reason: string; pageId?: string; alertId?: string; actions: ('retry' | 'roll' | 'answer' | 'resolve')[] }
interface HoldList { day: string; printedAt: string | null; checkedBy: string | null; checkedAt: string | null
  rows: { orderName: string; courier: string; reason: string; section: 'window' | 'older' | 'unpaid' }[] }
```

Counts come from slip rows, pages, cancels and alerts, plus one fresh Shopify read of the day's orders (at most 3 calls of
50); Delhivery picked up through `track` on the day's numbers. A past day is read the same way (R8.2).

**Amended 7 Dec, for package F** (the architect's readings where the design was silent; the lead agrees):
By hand is offered and accepted only on D-series rows (R6.5, the owner: hand-over happens only for nearby orders, which are D-series); every other row answers "By hand is only for nearby D parcels. Type its number instead." (lead, 7 Dec, after review-f).
1. *The hand list's travellers (R6.4).* Same person is `personKey` (R0). The hand list follows R7.12 strictly: only an
   In progress order is fulfilled there; R7.8's exception belongs to the scan alone. A traveller that was held at print
   and whose hold staff have lifted becomes In progress when its "Hold -> In progress" page prints (R4.5) and is shown as
   waiting for that page until then; the carrying row can be pushed without it, and it is fulfilled later with the same
   number. Every order is a row of its own unless it travels in another row, so no order can vanish: an order printed
   later that says "put in 100 parcel" but is not on 100's slip stays its own row. A Delhivery order printed with no
   booking (2.4 points 19 and 31) is a hand-list row too.
2. *The day summary (R8.1).* Each order of the window is counted in exactly one place, in this order of precedence:
   cancelled, By hand, fulfilled (under its courier: the parcel has left, lead 7 Dec after review-f), held (not fully paid included), Need Address, red booking, red address, waiting, then the slip's
   courier, then no courier known. "Fulfilled" is a split inside each courier's place, not a place of its own; a
   fulfilled order whose slip names no courier goes under its fulfilment's tracking company. Riders are counted under
   their parcel's courier, as booked. A failed In progress mark is a highlight inside its courier. Counts are of orders,
   never of parcels or boxes.
3. *The red lists* also carry, for each alert, the state of each of its channels and the channel's note (off, failed),
   and the same-customer pairs that were not clubbed because the address or the courier differs (2.4 points 13 and 27).

## 3. Work packages

Integration branch: `claude/order-flow` (this one). A package branches from it when its dependencies are merged there; one
writer per worktree; the lead merges. Decision numbers: A is D191; then B D192 to L D202 in letter order (the lead may
renumber). Every package: tests with fakes (couriers, Shopify, bot, Telegram, clock) in `tests/`; `tsc` and eslint clean;
the twin when it touches a screen or the database (`./up.sh <folder> --dev`, `check.sh.before-cleanup-2026-11-02`); an
`events` row for every state change; nothing live (R9). `src/lib/env.ts`, `.env.local.example`,
`scripts/configure-cron.ts`, DECISIONS and PROGRESS are append-only for everyone; the lead resolves their merges.

**The twin is outside git and shared.** One builder edits it at a time (the lead hands it over); each pretend service is a
new file in `fakeworld/` plus its host line in `server.mjs`; a dated backup of anything edited, as
`shopify.mjs.before-scan-fulfil-2026-12-07`.

### P0 Contracts · small · first, today

By the lead, or as B's first commit merged before anything else. Exactly these five files and one test:

```ts
// src/lib/couriers/types.ts
import type { SlipOrder } from '@/lib/slips/types'
/** The couriers Loupe books at print (R1.5). D-series DTDC, Tirupati, India Post and International are never booked. */
export type CourierId = 'DTDC' | 'Delhivery'
/** R2.1: order = next courier; account = red, alert, same courier; unknown = sent without an answer, may be booked. */
export type FailureKind = 'order' | 'account' | 'unknown'
export class CourierError extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly code: string | null = null) { super(message); this.name = 'CourierError' }
}
/** orders[0] carries the parcel; reference is unique per booking: Qimati9801, then -2, -B2, -R1. Weight and box come from pieces (parcelGuess). */
export interface ParcelSpec { reference: string; orders: readonly SlipOrder[]; pieces: number }
export type CourierLabel =
  | { courier: 'DTDC'; org: string; dst: string; mode: string; service: string; weight: string; date: string }
  | { courier: 'Delhivery'; fields: Readonly<Record<string, string>> }
export interface Tracked { state: 'booked' | 'picked_up' | 'delivered' | 'returned' | 'cancelled' | 'unknown'; raw: string; at: string | null }
export interface Courier {
  readonly id: CourierId
  book(parcel: ParcelSpec): Promise<string>                   // the number, or CourierError; never retries inside (the caller owns R2.2)
  findByReference(reference: string): Promise<string | null>  // after an 'unknown'; null when not found or not supported
  label(number: string): Promise<CourierLabel>                // a label that cannot be read never costs the number
  cancel(number: string): Promise<void>                       // resolves only when the courier says cancelled
  track(numbers: readonly string[]): Promise<Map<string, Tracked>>   // shown and alerted on only (R6.7)
  balance?(): Promise<number>                                 // rupees in the prepaid wallet (Delhivery, R2.5)
}
export type Couriers = Partial<Readonly<Record<CourierId, Courier>>>

// src/lib/flow/types.ts
import type { SlipCarrier } from '@/lib/slips/types'
export type PageKind = 'slip' | 'released' | 'address' | 'added' | 'courier' | 'box' | 'resend' | 'club'
export const TOP_LINE: Readonly<Record<Exclude<PageKind, 'slip'>, string>> = {
  released: 'Hold -> In progress', address: 'Address changed, new slip', added: 'Order edited, added items',
  courier: 'Courier changed, new slip', box: 'Second box', resend: 'Sent again', club: 'Club, new number' }
export interface PageLine { title: string; sku: string | null; quantity: number }
export interface PageDetail { added?: PageLine[]; removed?: PageLine[]; courier?: SlipCarrier; older?: number; answers?: Readonly<Record<number, 'here' | 'left'>> }
export type CancelReason = 'club' | 'hold' | 'address' | 'cancelled' | 'courier' | 'rebook'
export type AlertKind = 'courier_down' | 'wallet_low' | 'cancel_failed' | 'picked_up_while_cancelling' | 'hold_after_cutoff'
  | 'hold_list_none' | 'hold_list_unchecked' | 'still_in_office' | 'mismatch' | 'left_without_scan' | 'fulfilled_still_here' | 'no_pickup'
export type AlertChannel = 'owner' | 'team' | 'wallet'
export const ALERT_CHANNELS: Readonly<Record<AlertKind, readonly AlertChannel[]>> = {
  courier_down: ['owner'], wallet_low: ['owner', 'wallet'], cancel_failed: ['owner'], picked_up_while_cancelling: ['owner'],
  hold_after_cutoff: ['owner'], hold_list_none: ['owner'], hold_list_unchecked: ['owner'], still_in_office: ['owner'],
  mismatch: ['team'], left_without_scan: ['owner'], fulfilled_still_here: ['owner'], no_pickup: ['owner'] }
/** One alert per key, ever: `mismatch:<fulfilment id>`, `courier_down:DTDC:NO_SERIES_AVAILABLE:2026-12-07`. */
export interface AlertInput { kind: AlertKind; key: string; headline: string; lines?: readonly string[]; orders?: readonly number[] }

// src/lib/flow/day.ts (+ tests/flow-day.test.ts: 16:30:59 → same day, 16:31 → next day, month end)
import { CUTOFF_IST, istMinutes } from '@/lib/slips/auto'
export const istDay = (at: Date = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at)
/** R0, R8.3: placed 16:31 IST one day to 16:30 the next → the second day. */
export function windowDay(createdAt: string | Date): string {
  const at = new Date(createdAt)
  return istMinutes(at) > CUTOFF_IST ? istDay(new Date(at.getTime() + 86_400_000)) : istDay(at)
}

// src/lib/slips/club.ts (stub; package C owns it after)
import type { CourierId } from '@/lib/couriers/types'
import { norm } from './plan'
import type { SlipOrder } from './types'
/** R0: same name, address, pincode and phone. */
export const personKey = (o: SlipOrder): string => [o.shippingAddress?.name, o.shippingAddress?.address1, o.shippingAddress?.zip, (o.shippingAddress?.phone ?? o.phone ?? '').replace(/\D/g, '').slice(-10)].map(norm).join('|')
export interface ClubMember { number: number; person: string; held: boolean; printedAt: string | null; printingNow: boolean; live: { courier: CourierId; number: string } | null; ridesOn: number | null; roll: boolean }
export type ParcelDecision =
  | { kind: 'book' }
  | { kind: 'ride'; on: number; cancel: readonly number[]; rebook: boolean }
  | { kind: 'ask'; older: number }
  | { kind: 'wait'; on: number }
export type DecideParcel = (self: ClubMember, group: readonly ClubMember[], now: Date, answers: Readonly<Record<number, 'here' | 'left'>>) => ParcelDecision
/** Stub: every order books its own number. Package C writes R3. */
export const decideParcel: DecideParcel = () => ({ kind: 'book' })

// src/lib/slips/label-delhivery.ts (stub; package D owns it after)
import type { CourierLabel } from '@/lib/couriers/types'
import type { SlipOrder } from './types'
export type DelhiveryLabelBlock = (label: Extract<CourierLabel, { courier: 'Delhivery' }>, number: string, order: SlipOrder) => string
/** Delhivery's label on the slip (R1.5). '' = the slip prints its header with the number and barcode. Package D draws it. */
export const delhiveryLabelBlock: DelhiveryLabelBlock = () => ''
```

### A Scan to fulfil · large · in build
Rules: R6.1, R6.2, R7.1 to R7.11, R4.2 at the station. Owns its spec's files (`dispatch/{scan,scan-plan,push,plan,types}.ts`,
`shopify/dispatch-orders.ts`, `wordHold` in `slips/plan.ts`, the `addressKey` type in `slips/dtdc.ts`, the scan screen).
Before it merges: no hold release (R4.4, R7.8); partners include rows whose `strip.ridesOn.number` is the scan (2.4).
Later packages change its files only as listed under them.

### B Print queue and booking · large · after P0
Rules: R1.1 to R1.10 (Delhivery's R1.5 in D), R2.1 to R2.4, executing every R3 decision; D186 and the india-post tag
carried over (taken from the branches, or rebuilt from D186's text and the tag rule above).
Owns: `slips/{print,render,store,types,carrier,auto}.ts`, `shopify/slip-orders.ts`, `src/app/api/slips/**`,
`src/app/(shell)/dispatch/print/**`, `components/slips/PrintScreen.tsx`, `couriers/{dtdc,fake,index}.ts`,
`flow/{pages,cancels,numbers}.ts`, `src/app/api/cron/number-cancels/route.ts`, migration `…_order_flow_queue.sql`,
`tests/slips-*.test.ts` (it rewrites `slips-dtdc` for the new club rules), `tests/flow-{pages,cancels}.test.ts`, twin
`fakeworld/dtdc-api.mjs`. After A merges, in `slips/dtdc.ts` only: a pieces argument to `consignment()` and exports the
classification needs. Nothing in `slips/plan.ts`.
Offers: `queuePage(input): Promise<'queued' | 'already'>`, `dropPages(orderId, reason, by)`, `requestCancel(input):
Promise<'requested' | 'already'>`, `runDueCancels(now, deps)`, `assignedNumber(strip)`, `liveNumbers(strip)`,
`couriers(env): Couriers`, the exported `ORDER` fragment and `toOrder`, the `due.pages` prop, `slip_prints` columns filled at print.
Needs: P0; `decideParcel` (stub until C); `raiseAlert` through `deps.alert` (a no-op until H).
Tests: the pipeline with the fake courier and a fake clock: R1.6 (failed → red, not in the document), R1.9 (no answer →
red; the words CHECK COURIER nowhere), R2.1 (`NO_SERIES_AVAILABLE` stays DTDC, red, one alert; a TAT refusal goes
Delhivery, then India Post), R2.2 (one retry after 10 s), R2.3 (third failure marks DTDC down, the rest red without a
call, Delhivery still prints, the probe brings DTDC back), R2.4 (admin only), unknown answers, two requests at once (each
page printed once), a crash between claim and print, every `ParcelDecision` through an injected decide, D186, tag and
International slips, pages dropped when the order is gone. Twin: the auto page prints a queued page; `probes.json` makes
dtdc.com answer 503 → red, then printed when it is back.
Real world: the first office day (red list and `slips.printed`); DTDC's answer to a second booking with the same
reference (two dummies, then cancelled, on the owner's word) before a lost DTDC answer may be retried by itself; the
owner's first roll-sticker print.

### C Club rules · medium · after P0
Rules: R3.1 to R3.9 (the decision), the ride check of R4.5. Owns `slips/club.ts` (from P0's stub) and `tests/slips-club.test.ts`.
Offers `decideParcel`, `personKey`. Needs P0 only: pure.
Tests: one case per rule and per mix: held older and live older; two live older; older printed 4 days ago with each
answer; Delhivery carrying number → rebook; carrying order red → wait; same customer, other address → book alone; newer held partner.
Real world: the first club days, read from `slips.printed` and Print slips. **Goes live with B, never after it:** B with
the stub would book every club order its own number.

### D Delhivery · medium · adapter now, wiring after B, A, H
Rules: R1.5 (Delhivery), R2.5. Owns `couriers/delhivery.ts`, `slips/label-delhivery.ts` (from P0's stub),
`src/app/api/cron/delhivery-wallet/route.ts`, migration `…_dispatch_delhivery.sql`, `tests/couriers-delhivery.test.ts`,
twin `fakeworld/delhivery-api.mjs`. After B: one line in `couriers/index.ts`. After A: `Delhivery` in
`dispatch/types.ts` `CARRIERS`, Delhivery's 14-digit waybills in `detectCarrier` (`dispatch/carrier.ts`), one line in A's carrier mapping of the scan.
Offers the Delhivery `Courier` and `pickupToday(): Promise<boolean | null>` (null until a read exists). Needs P0, H.
Tests: fixtures in the saved answers' shapes with no customer data (created, wallet crash, unserviceable, order id
taken), packing-slip JSON, cancel, track, the D1 token and `tools/call` answer (SSE), classification, the label block.
Real world, one at a time on the owner's word: one Delhivery booking from Loupe on an order due for Delhivery, compared
with Delhivery's own label; one cancel of a dummy; one wallet read from the server; one read-only `tools/list` of the D1
gateway to find a read of pickups.

### E Watcher · large · `react` now, wiring after B and H
Rules: R4.1, R4.3 (via B's queue), R4.5 (queues the page), R4.8 (hold after 4:30 pm), R5.1, R5.2, R5.3, R6.3.
Owns `flow/react.ts`, `flow/watch.ts`, `shopify/flow-orders.ts`, `src/app/api/cron/order-watch/route.ts`,
`tests/flow-{react,watch}.test.ts`, twin `fakeworld/shopify-edits.mjs` (fulfilment-order hold, address and note update,
cancel, order edit) hooked into `shopify.mjs`.
Tests: `react` row by row; a missed tick and a doubled tick; cursor and the 30-minute sweep; on the twin a hold and its
release printing "Hold -> In progress" from the auto page.
Real world, on a dummy order made for the test, owner's word: hold → number cancelled; whether the 3-minute read or only
the sweep caught it answers the `updatedAt` question; release → page prints; new address → new page; an item added while
In progress → added-items slip.

### F Dispatch read side, By hand, screens · large · after A and B (screens after the screen design)
Rules: R5.7, R6.4, R6.5, R6.6 (the list), R8.1 to R8.3, the red lists. Owns `flow/dispatch-views.ts`, `flow/summary.ts`
(pure), `dispatch/by-hand.ts`, migration `…_dispatch_by_hand.sql`, the new Dispatch components and their tests. After A:
`src/app/(shell)/dispatch/page.tsx` and `actions.ts`; in `shopify/dispatch-orders.ts`, `createFulfillment`'s `number` may be
null (company "By hand"). After D: `By hand` added to the `CARRIERS` line D wrote.
Needs A, B; D and J for the Delhivery figures (null until then); the screen design.
Tests: every R8.1 count from fixture rows (an order placed 16:31 belongs to the next day); hand list order and age; By
hand refused when not In progress (R7.12); red lists from every source; a stale watch shows red.
Real world: one day's summary against a hand count; one By hand on a nearby D order.

### G Hold list · medium · pure list now, wiring after B and H
Rules: R4.6 to R4.8. Owns `flow/hold-list.ts` (pure), `flow/hold-list-render.ts`, `src/app/api/slips/hold-list/route.ts`,
`src/app/api/cron/hold-list/route.ts`, `src/app/(shell)/dispatch/hold-list-actions.ts`, migration `…_hold_lists.sql`,
tests. After B: one read (`holdListDue`) in `dispatch/print/page.tsx`, one prop and one effect in `PrintScreen.tsx`.
Tests: the window section with D, Tirupati, India Post and International first; older orders held today in their own
section; R3.4 partners left out; the unpaid section (question 4); none today; the 17:00 alert only when not pressed; one print a day.
Real world: the first 4:30 pm; one day without pressing, on the owner's word, to see the 17:00 alert.

### H Alerts · small · after P0
Channels for R2.1, R2.5, R4.3, R4.8, R6.3, R6.6 to R6.8. Owns `flow/alerts.ts`, `flow/telegram.ts`,
`src/app/api/cron/alerts/route.ts`, `resolveAlertAction` (in `src/app/(shell)/dispatch/alert-actions.ts`), migration
`…_flow_alerts.sql`, tests, twin `fakeworld/alerts.mjs` (Telegram and the bot door).
Offers `raiseAlert`, `resolveAlert`, `openAlerts(kinds)`. Needs P0.
Tests: a key twice; a channel off; resends after 1, 2, 5 min then failed; Telegram HTML escaped; WhatsApp text one line, no phone.
Real world: one Telegram message to the owner; after approval, one template to the 3748 number (owner's word each).

### I Owner parcel actions · medium · after A, B and F
Rules: R5.4, R5.5, R5.6. Owns `flow/parcel-actions.ts`, `src/app/(shell)/dispatch/parcel-actions.ts`, tests. After A, B and
F: in `shopify/dispatch-orders.ts`, a new `fulfillmentTrackingInfoUpdate` call and an optional `numbers` beside
`createFulfillment`'s `number` (`trackingInfo.numbers`); in A's `scan.ts`, a box number finds its order and the fulfilment
carries both numbers.
Tests: Change courier (admin) cancels and queues a `courier` page; Add box queues a `box` page, then either number fulfils
once with both; Send again books, replaces the fulfilment's tracking, counts as re-sent.
Real world: the first two-box order and the first returned parcel, on the owner's word.

### J Courier status checks · medium · after B, D and H
Rules: R6.6 (the alert), R6.7, R6.8. Owns `flow/morning.ts` (pure), `src/app/api/cron/{morning-check,pickup-check}/route.ts`,
`markPickupBookedAction` (in `src/app/(shell)/dispatch/pickup-actions.ts`), tests.
Tests: picked up and not fulfilled; fulfilled and not picked up by morning; booked 2 days ago, not held → one alert;
Delhivery parcels booked and no pickup at 12:00.
Real world: a week of morning reports checked by the owner against what left, before anyone relies on them.

### K Order QC shows holds and cancels · small · after A
Rules: R4.2 (QC), R5.2 (QC). Owns `shopify/qc-orders.ts`, `components/qc/{QcScreen,ClubQcScreen}.tsx`, the QC list's hold
badge, tests. After A: `holdReason` in `slips/plan.ts` takes only the fields it reads (signature only), so QC uses the one definition.
Tests: a note-word hold and an unpaid order show Hold with "Do not pack"; a cancelled order shows "Cancelled, do not send".
Real world: one held order on the QC iPad.

### L WhatsApp alert door, in the bot · small · now, outside this repository
In `~/Desktop/WhatsApp Bot`: template `loupe_order_alert` (UTILITY; body "Qimati order desk: {{1}} Open Loupe Dispatch for
details."), an n8n `loupe-alert` webhook (bearer secret) that maps `team` and `wallet` to numbers kept in the bot's
config and sends the template, a deploy script with a dry run, tests. Needs the owner's template approval and deploy.

### Order

| Package | Rules | Size | Depends on | Start now |
|---|---|---|---|---|
| P0 Contracts | (types) | small | none | yes |
| A Scan to fulfil | R6.1, R6.2, R7 | large | none | in build |
| B Print queue and booking | R1, R2.1 to R2.4 | large | P0 | yes, after P0 |
| C Club rules | R3 | medium | P0 | yes, after P0 |
| D Delhivery | R1.5, R2.5 | medium | P0; wiring B, A, H | adapter yes |
| E Watcher | R4.1, R4.3, R4.5, R4.8, R5.1 to R5.3, R6.3 | large | P0; wiring B, H | `react` yes |
| F Dispatch read side, By hand, screens | R5.7, R6.4 to R6.6, R8 | large | A, B, screen design | no |
| G Hold list | R4.6 to R4.8 | medium | P0; wiring B, H | pure list yes |
| H Alerts | channels | small | P0 | yes, after P0 |
| I Owner parcel actions | R5.4 to R5.6 | medium | A, B, F | no |
| J Courier status checks | R6.6 to R6.8 | medium | B, D, H | no |
| K QC holds and cancels | R4.2, R5.2 | small | A | no |
| L Bot alert door | WhatsApp channel | small | none | yes |

Merge order into `claude/order-flow`: P0, H, A, B with C, D, E, G, then F, I, J, K. Live order: §4 step 9.

## 4. The owner's steps

1. DTDC: ask for a new X series (it ran out on 7 Dec). Until then every X booking stays red.
2. Approve the WhatsApp template `loupe_order_alert` (UTILITY), submitted by L.
3. Deploy L (the `loupe-alert` door and the numbers ending 3748 and 4998 in the bot's config), dry run first.
4. Telegram: put the "Adam Smith" bot's token and your chat id in `~/loupe/shared/.env` (and `.env.railway`) as
   `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`; `sudo systemctl restart loupe`.
5. Delhivery: in the same file, the six `D1_*` values of `Qimati SHIPPING/DELHIVERY_MCP.json` (wallet). `DELHIVERY_API_KEY`
   is already there for the pin check; D's first live booking shows whether it books too (the Mac books with the same
   kind of token). Check the pickup location is named `Qimati`. `BOT_ALERT_WEBHOOK_URL` only if the door
   is not beside the missing-pieces door.
6. Push the india-post tag branch from the second Mac to origin (`git push origin claude/india-post-tag`), or let B rebuild it.
7. Migrations (`npm run db:push`): each package's, right before that package's push (B, D, F, G, H have one).
8. `npm run cron:configure` on the server after B, E, H, G, J and D go live: each adds its job.
9. Deploys (push to main) after each review, in this order: H; A (independent); B and C together; E; G; D; F; I; J; K.
10. Shopify: nothing new. Polling uses reads the app has; Send again's `fulfillmentTrackingInfoUpdate` takes
    `write_merchant_managed_fulfillment_orders`, which it holds.
11. Office PC: nothing new; the auto page stays open past 4:30 pm, as it does.
12. The live proofs listed under each package, one at a time, on your word.

## 5. Risks and unknowns

Each with the default chosen.
1. **R2.1 is broken live today**: account answers move parcels to Delhivery. Default: B's classification fixes it; until
   B is live it keeps happening.
2. Whether a hold on a fulfilment order moves the order's `updatedAt`, which the 3-minute read relies on. Default: the
   30-minute sweep of live numbers, and the scan's own fresh read at the table; E's live test answers it.
3. A DTDC booking whose answer is lost may exist. Default: never retried by itself until DTDC is shown to refuse a second
   booking with the same reference (B's live proof); Delhivery is checked by reference first.
4. Delhivery's wallet and pickups exist only behind the Delhivery One MCP gateway (wallet proven from the Mac, pickups
   not found). Default: wallet through the gateway; until a pickup read is found, staff press "Delhivery pickup booked"
   (question 6) and R8.1 shows "not known".
5. Delhivery's packing-slip JSON fields are not recorded anywhere. Default: the slip prints the header with number,
   barcode and DELHIVERY until D's live booking shows them.
6. R3.9 (lead) contradicts R3.3 (owner): re-booking a Delhivery club kills the number already printed on the older
   slip, and RULES.md says the owner's words win. Default: built as R3.9 says, with a `club` page that replaces the older
   label, behind the one `rebook` flag in C's decision so it is a one-line change; ask before B and C go live (question 2).
7. Courier status is not trusted (DTDC showed "pickup completed" for an unused number). Default: R6.7 only shows and
   alerts, one morning message per kind.
8. "Retried every few minutes" (R2.3, R4.3) against hard rule 4 (bounded). Default: red pages tried while the office
   prints, for up to 2 days, then Retry by hand; refused cancels every 5 min for 2 h, then an alert.
9. A's spec and diff release holds; that breaks R4.4 and R7.8. Default: A drops it before merging.
10. "D189" is three things and one of them is only on the second Mac. Default: renumber the tag rule under B.
11. The twin is shared and outside git. Default: one editor at a time, new files per pretend service (section 3).
12. A "first page" has no fixed height in HTML. Default: at most 8 item lines, then "N more lines on the slip printed <date>".
13. R0's same person is stricter than the packing list's grouping. Default: marks on paper unchanged; riding and carrying
    only between the same person; other pairs listed for the owner.
14. D184 stores the normalised name, address and phone in `strip.tracking.addressKey`, though `slip_prints` says it holds no
    customer information. Default: kept (A compares with it); the new `address_key` column is a hash.
15. Riders wait while their carrying order is red. Default: one parcel, one fate; the red list names both.
16. Delhivery's 14-digit waybills read as Tirupati in `detectCarrier`. Default: D adds Delhivery's waybill pattern; the
    carrier stays editable.
17. pg_cron is the only clock. Default: the watch route's last run on the day summary, red after 15 minutes.

## Questions for the owner

1. May Loupe send alerts with the Adam Smith bot's token, copied into Loupe's server? Default: yes; otherwise a separate alert bot.
2. A Delhivery club: cancel and re-book with the joint weight (a new first page, the older label thrown away), or keep the number as for DTDC (your R3.3)? Default: as R3.9 says, re-book.
3. International parcels: which courier is typed in the hand list? Default: India Post.
4. Unpaid orders of the window on the 4:30 hold list (R1.3 counts them as held)? Default: yes, in their own section.
5. By hand: the bot sends the shipped message 12 hours later with "Not available yet" as tracking, because it waits for a number. Change the bot to send at once for By hand? Default: no change.
6. If Loupe cannot read Delhivery's pickups, may staff press "Delhivery pickup booked" in Dispatch each day? Default: yes.
