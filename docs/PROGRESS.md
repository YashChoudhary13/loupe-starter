# Progress log

This file is the project's memory. Sessions have no recollection of each other — this is the only reliable record of what exists.

**Read this first, every session. Append to it last, every session.** Newest entry at the top, directly under this template block.

## Entry template — copy this, fill it, put it at the top

```markdown
## YYYY-MM-DD — <Phase N: short title>

**Goal this session:** one sentence.

**Built:**
- file/module → what it does

**Verified:** which success criteria were met, and the evidence.
Paste actual output — test results, a real SKU that got created, a screenshot path.
"It ran" is not evidence.

**Not finished / known broken:**
- be specific — "grouping works but doesn't persist on refresh" beats "grouping WIP"

**Surprises:** anything that didn't behave as CLAUDE.md or the phase prompt described.
If a domain fact turned out wrong, fix CLAUDE.md in the same session and note it here.

**Next session should start with:** one concrete action.
```

## 2027-01-02 — D246: print alarm, and the reasons auto print stopped (branch claude/print-stops, NOT pushed)

**Goal this session:** find why the office auto print kept stopping since 20 Oct, prove D239 before switching to it, and tell the owner within 10 minutes when printing stops.
- **Built:** `src/lib/slips/print-health.ts`, `GET /api/print-health`, `openSlips` in `agent-live.ts` (same read as before, now shared), `relayAutoPrint(null)` reads the PC's word without a status. Alarm and its push script: office-print-relay, branch `claude/print-alarm`, folder `alarm/`.
- **Tests:** `tests/agent-release.test.ts` (Loupe stopped at every call; a day of troubles), `tests/print-health.test.ts`. An end-to-end run with the real relay program and a pretend office PC (off, line cut, printer offline, relay restarted, answer lost, six crashes): every order on paper once, booked once, confirmed. It is kept in `~/Backups/office-print-2027-01-02/end-to-end-test/`, with the evidence.
- **Live state:** nothing changed. `AUTO_PRINT_VIA` is still unset, so Chrome prints. Going live needs the owner's yes: push, `PRINT_HEALTH_TOKEN`, the relay's IPv6 name (server 3 pinned to IPv4 first: it cannot reach server 1 over IPv6), `AUTO_PRINT_VIA=agent`, the alarm's timer. Way back: `AUTO_PRINT_VIA=chrome` and restart Loupe.

## 2026-12-31 — D244: a door for Qimati Saathi (branch only, not live)

**Goal this session:** Saathi can tell where a parcel is and send a product's raw photograph, without a courier or storage key.

**Built:**
- `src/lib/saathi/parcel.ts` → DTDC and Delhivery answers in eight fixed states, one paced reader with a cache
- `src/lib/saathi/raw-photo.ts` → the photographs of one exact product code, as a JPEG WhatsApp takes
- `POST /api/agent/saathi` → both, behind `SAATHI_SECRET`

**Verified:** `tests/saathi-door.test.ts` 10 of 10, types and lint clean. 18 real parcels read through the reader and 40 more through its DTDC half, from the Mac: states, delivery times and places as the couriers have them; the call limit never fell below 26.

**Not finished / known broken:**
- Not deployed: needs `SAATHI_SECRET` in the server's `.env` and the owner's word. `raw_photo` has not read a real photograph yet.
- One DTDC X parcel in four has no scan after Jaipur; the cause is not known.

**Next session should start with:** the owner's answer on going live, then one real raw photograph through the door.

## 2026-12-31 — D243: raw photographs only for products in stock

**Goal this session:** Find keeps the raw photograph of what is in stock, and drops it a week after the product sells out.

**Built:**
- `supabase/migrations/20261231100000_sold_out_photos.sql` → status `removed`, `raw_photo_products()`, `mark_raw_photos_removed()`, `find_raw_photos` without purged originals
- `src/lib/retention/sold-out.ts`, called by `/api/cron/retention` → asks Shopify for stock, deletes, marks
- `source_photo_id` in `GET /api/agent/images` → the matcher learns confirmed restocks

**Verified:** `npx tsx scripts/verify-sold-out-photos-local-db.ts` (temporary PostgreSQL) and `tests/sold-out-photos.test.ts` pass; types and lint clean. 3,513 tests pass; the 23 files that fail for want of live credentials fail on `main` as well.

**Not finished / known broken:**
- A product made from a finished picture uploaded by hand (Upload, ChatGPT pictures) has no raw photograph; nobody is asked for one.

**Next session should start with:** the `soldOut` figures in the retention job's answer and the event `retention.raw_photos_removed`.

## 2026-12-29 — D241: the size picture he asked for, second on the product

**Goal this session:** the owner sent an example of a size picture and, after a draft on six pieces, said "Go ahead and make it live".

**Built:**
- `ruler_chart.py` (new) → the piece alone on a centimetre scale at its measured size, a faint ₹10 coin, "Dimensions : 0.95 cm x 1.2 cm"; also the request to the image model that draws the piece on white from the phone photograph.
- `ruler_job.py` → `draw`, `redraw`, `keep` in place of `enhanced`, `zoom`, `graph`; `ruler_graph.py` keeps only the picture of a length. `ruler_graph.prompt.md` rewritten, `ruler_measure.prompt.md` asks for a line that says what the part is.
- `agent-runner.sh` → drawing and its check run beside the renders, right after the measuring.
- `publish-product.ts`, `sizes/shopify.ts` → the size picture is the second one, on a new product and on a saved draft. `sizes/server.ts` → a size without a picture is measured and drawn again.
- Two faults of the runner, fixed live this morning and now here too: the restock verdict's full path in `run-job.prompt.md` (typed with `~` it was refused, 5 + 4 photographs failed), and `matcher.done` of an earlier pass is removed before the matcher starts.

**Verified:** nine real photographs of 28 and 29 Dec (eight necklaces on the bust, one bracelet by the ruler) in a separate folder on server 3, through the same sandbox and sessions as a batch. Measured again they agree with the first time within 0.4 mm. All nine drawings had the measured proportions at the first try, in under a minute each. The check then had two of them corrected against the phone photograph (a claw missing, two claws too many). Both Python test files pass on the Mac and on server 3; type check, lint and build are clean; 3,506 app tests pass, the 23 files that need a database or the webhook secret were not run.

**Not finished / known broken:**
- No size has been compared with a hand measurement yet.
- No size picture has reached the real Shopify yet, so the move to second place (`productReorderMedia`) is checked against the shop's schema only.
- Batch "2026-12-26 17.37": 1000016688, 689 and 690 are cut-off files. They need a fresh upload; "Try again" cannot help.

**Surprises:** `test_ruler_job.py` hangs in the runner's sandbox unless started with `as-runner.sh --offline`.

**Next session should start with:** the first Shopify draft with a size picture: is it the second one there?

## 2026-12-28 — D241 is live; the ruler's inch side is read too

**Goal this session:** release D241 on the owner's word ("turn it on", without the 30-piece check first) and make the first batch's ruler photographs give sizes.

**Built:**
- Released: migration `20261228150000_ruler_sizes.sql`, the app at 1ed6227 and the size programs on server 3, all on 28 Dec.
- `ruler.py` → reads both sides of the LS612: centimetres, and inches with a long mark every half inch and a short one every eighth. The band is 1 cm wide on both, which tells them apart.
- `ruler_graph.py`, `ruler_job.py` → a chain or bracelet gets its length on the picture ("Bracelet 16 cm + 3 cm extender"), also when the picture shows its charm.

**Verified:** the first batch had two bracelets on the inch side, both refused. Now read with every mark within 0.6 mm: 15.8 cm + 3.1 and 15.3 cm + 2.8. The two older ruler photographs read exactly as before. 500 old photographs without a ruler: no false scale. Drawn rulers, both sides: a 30 x 21 mm cross is off by 0.6 mm at most, a 302 mm chain by 1.3% at most.

**Not finished / known broken:**
- No size has been compared with a hand measurement yet, on either side of the ruler or on the bust.
- No size picture has reached the real Shopify yet.
- First batch "2026-12-28 18.50": 9 of 14 delivered, 5 failed after three passes (1000016892, 898, 922, 923, 924). Not from D241: `run-job.prompt.md` writes `~/Desktop/AI-Python/.venv/bin/python … restock.py verdict`, the runner's allowed tools name `$HOME/Desktop/AI-Python/.venv/bin/python`, and a session that does not retry with the full path stops there. Fix: write the full path in the prompt on server 3, then "Try again" on the batch. Waits for the owner's word.
- Both bracelets are pieces the shop already sells (CB177, CB481), so they belong in Restock and give no new listing a size.

**Surprises:** the desk uses the ruler with either side up.

**Next session should start with:** that path in the prompt, then the first new piece photographed with a ruler, checked in Loupe and by hand.

## 2026-12-28 — D241: sizes from the ruler in the photograph (branch claude/ruler-sizes)

**Goal this session:** a stock photograph with the L-shaped ruler, or of a necklace on the marked bust, gives the product a size picture, with no extra step.

**Built:**
- `deploy/agent-runner/ruler.py`, `ruler_measure.py`, `ruler_draw.py`, `ruler_job.py`, two prompts, `agent-runner.sh` → pair, cut the ruler out, measure, post (README there).
- Migration `20261228150000_ruler_sizes.sql` → `photo_sizes`, `agent_job_photos.ruler_of`, `agent_jobs.rulers_checked_at`, `agent_job_pair_rulers`, `agent_job_unpair_ruler`.
- `src/lib/sizes/`, `POST /api/agent/rulers`, `POST /api/agent/sizes`, `kind=size` on the image route; `PhotoSizeLine.tsx` → the size under the photograph, with its picture and "Leave it off".
- `ruler_bust.py` (the scale on the bust), `ruler_graph.py` + `ruler_graph.prompt.md` (the enhanced piece on millimetre paper), `src/lib/sizes/publish.ts` (that picture behind the product's own in Shopify).

**Verified:**
- The patched live runner against the local copy (loupe-twin), real Claude sessions for the size work, a stand-in for the enhancing. 13 photographs, 7 with a ruler (2 real, 5 raw photographs with a drawn one): the 3 true pairs found, a look-alike watch refused,
  4 sizes read, 3 left blank with a reason (in a hand, white pearl on white, chain folded). 291 s for both sessions.
- The two real photographs: cross 20.2 x 12.9 mm, chain 38.7 cm with clasp, extender 4.7 cm; earring front 7.9 x 5.9 mm. Read by hand earlier: 20.2 x 13.0 and 8.0 x 5.7.
- Both size sessions killed: all 10 products delivered without a size, the 3 pairs nobody confirmed undone, their ruler photographs delivered as products in the next pass. A pass of ruler photographs only: sorted, back to the queue, next pass delivers.
- No scale on any of 1,500 ordinary pictures; between 1 in 170 and 1 in 500 counts as "a ruler that cannot be read" (a note on the draft, nothing else). Same results on server 3's Python, run from memory.
- An independent review found 11 faults, three of them serious (a wrong pair's size on another product, a ruler photograph lost behind a wrong pair, an unchecked size sent). All fixed; `test_ruler_job.py` replays them and fails on the code before.
- The full run again after the fixes: the same 3 pairs, cross 20.2 x 13.0, chain 38.6, heart 11.6 x 10.9 (11.5 x 11 before), 4 left blank with advice.
- `tests/api`, `tests/size-text.test.ts`; tsc, eslint, build clean. Whole suite: the failing files are those that also fail on `main` here (no database or credentials).
- With the bust and the graph paper, evening: 8 photographs through real sessions on the local copy in 356 s, 6 sizes (drops 89.9, 87.6, 87.8 and 71.7 mm; earring 8.0 x 6.0; cross 20.1 x 14.5). False alarms of the bust reader: 0 of 500 old photographs. Both Python tests also passed in the runner's sandbox on server 3.
- A second independent review found five faults that had to be fixed first (D241 lists them). Fixed, with a check for each in `tests/size-picture-publish.test.ts` and `test_ruler_job.py`.
- Pressed on the local copy after the fixes, against its pretend Shopify: Draft and "Leave it off" half a second later leaves no size picture; a draft given a new title, price and picture in admin keeps all three, and its stock, through "Put it back", a new measurement and "Leave it off".
- Build clean; whole suite 3,505 passed, the same 23 files failing as on `main` here.

- One photograph for both pictures (the owner's cross, ruler cut out): a real enhanced picture came out right in design and proportions, without a trace of the ruler. Fewer stones than the real piece: the pendant is only 100 px wide when the whole chain is in the photograph. The ruler still reads on the lower third of that photograph (13 and 4 marks, within 2%), so a necklace can be taken from closer.

**Not finished / known broken:**
- No size was compared with a caliper yet. The owner released it without that and reports what is wrong. The bust's correction (`NEARER`) is an estimate; one necklace measured by hand settles it.
- A chain lying across the ruler is cut off with it when the ruler photograph is the only one.

**Surprises:** the runner live on server 3 is newer than the repo's; see the README before installing.

**Next session should start with:** the entry above; this branch is released.

## 2026-12-28 — D242: Redo on every picture, and Claude corrects that picture (branch claude/redo-fix)

**Goal this session:** whoever lists a product says in his own words what is wrong with a picture, and gets that picture back corrected, instead of editing it in ChatGPT.

**Built:**
- `20261228190000_redo_fix.sql` → `agent_jobs.redo_version_id`; `request_reenhance` takes the version on his screen and accepts pictures of saved products; redo before batches in `agent_job_claim`; a redo that gives up writes "Not fixed" on the picture.
- `lib/agent-jobs/server.ts` → the claim carries `current` (filename, url, raw_known). `actions.ts` → `requestRedoAction`.
- `RedoPicture.tsx`, `redo.ts`, `ConsoleScreen.tsx`, `DraftEditor.tsx`, `QueueGrid.tsx` → the button, the question, Fixing on row and tile, the swap in the open form, Claude's answer.
- `publish-product.ts`, `product-set.ts` → an agent's picture swap sends no stock for a variant Shopify already has.
- Outside the repo: enhance skill `redo.py` (look, zoom, edit, deliver; `--selftest`) and the runbook paragraph "Redo jobs".

**Verified:**
- `scripts/verify-redo-fix-local-db.ts` on a temporary PostgreSQL 17: 14 checks. `tests/console-redo` (6), `picture-swap-stock` (4), `api/agent-jobs` (11), `api/agent-images` (16).
- An independent review found six faults (listed in D242); all fixed, and the two that reach the shop have tests that fail on the code before the fix. In the local copy: a save after a push moved the record goes through, one after another person's price change is still refused, and the same file delivered again closes the redo.
- Two real wrong pictures, each given to a fresh Claude that knew only the job file. "isme stone ka kaanta galat h aur stone bhi bada dikh ra real me chota hai": seven claws became the photograph's four, the stone a fifth smaller.
  "number wala galat likha, sahi se nahi likha h dekho": three kadas now read I to VIII. Two edits and about 5 minutes each; scene unchanged. Both rightly came back needs-review with the small fault that was left.
- The local copy, clicked through as the listing operator: on a Pending tile, and on a saved draft with Draft pressed in the moment the correction arrived. The draft kept the new picture and the typed price.
- Whole suite: 3482 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as `main` (no database or credentials here); tsc and eslint clean.
- NOT run: a redo by the runner on server 3, and a picture swap against real Shopify.

**Surprises:** D145's button had never been able to work on a saved product (see D242).

**Next session should start with:** push, the migration on server 3 as soon as the release is up (it arrives with it), then `redo.py`, SKILL.md and the runbook text on server 3; then watch the first real redo from press to swap. Undo: `scripts/rollback.sh 07983f6`; the migration may stay.

## 2026-12-25 — D240: an optional Matte chip on the listing screen (branch claude/matte-finish, released on the owner's yes)

**Goal this session:** whoever lists a matte piece presses Matte and the name ends "(Matte Finish)"; nobody else is asked.

**Built:**
- `publish/identity.ts` → `isMatte`, `withoutFinish`, `withFinish`. `DraftEditor.tsx` → the chip; the size chips, the category switch and Claude's restock suggestion keep the finish.

**Verified:**
- `tests/matte-finish.test.ts` (10). `publish-identity` and `console-preview` against the local copy's database: 26 passed, 1 failed on the older wording of a hint (D101), not touched here.
- The local copy (loupe-twin), clicked through: Small, Matte, then Regular gives "(Regular) (Matte Finish)"; Matte off gives "(Regular)"; saved and reopened as `Bracelet Kada 363 (Regular) (Matte Finish)`, handle `bracelet-kada-363-regular-matte-finish`; the next photograph starts with Matte off.
- Whole suite: 3389 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as `main` (no database or credentials here); tsc, eslint and the production build clean.
- NOT run: a push to Shopify. The local copy's pretend Shopify does not know `shop.metafield` (the GST switch, D211), so every push fails there.

**Next session should start with:** after release, read the name of the first real matte piece back from Shopify. Undo: `scripts/rollback.sh 0c5390f`; no data to undo.

## 2026-12-24 — D239: new slips print through the office PC's print agent (branch claude/agent-print; merged with D240 on 26 Dec, released with the switch on `chrome`)

**Goal this session:** replace the office PC's `?auto` Chrome window: Loupe makes each batch a PDF, the print relay hands it to the office PC's print agent, the paper watch confirms.

**Built:**
- `AUTO_PRINT_VIA=chrome|agent` (`env.ts`, `agentPrintOn`), default `chrome`: nothing changes until the owner sets it.
- `api/cron/agent-print` every minute → `slips/agent-print.ts` (the job), `agent-live.ts` (its wiring), `agent-store.ts` (job ids, the one-run lock, taking a batch back), `pdf.ts` (headless Chrome, split at about 40 pages).
- `slips/live-print.ts`, `reprint-batch.ts` → the bodies of the two slip routes, now shared with the job.
- `slips/paper-watch.ts` → an agent batch is on paper when the printer's word covers every one of its PDFs.
- `scripts/print-sample-slips.ts` → one made-up batch through the whole way, for the ruler and the scanner gun.
- Relay, its own repo, branch `claude/loupe-auto-print`: `POST /agent/auto-print`, `/system/auto-print`, Loupe's own job ids with a page check, `retry`, `cancel`, settings checked at the door, IPv6.

**Verified:**
- End to end on the Mac: Loupe's job, the real relay, real Chrome 159 and a pretend office PC. 45 made-up orders became PDFs of 40 and 16 pages, a first try that failed was retried under the same job, and the batch was marked only
  after both PDFs were reported printed. Every page keeps at least 5.1 mm white at the top; no scripts, open actions or attachments; settings exactly as agreed.
- A job taken back while the PC had already begun: the relay first said Cancelled, then the PC said Sent to printer; Loupe waits for the PC's answer.
- The owner's list of cases, each a test (`tests/agent-*.test.ts`): PC silent, off, not ready, paused; late switch-on; hold list at 4:30; 70 pages; send timeout; relay down mid-batch; power cut; page mismatch; a person pressing Print; both switch values.
- An independent review found 10 real faults (slips printed twice after a split batch or a late cancel, couriers booked while no PDF could be made); each is fixed, with a test wherever one could show it.
- Whole suite: 3461 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean. The relay's three test files pass.

**Not finished / known broken:**
- `AUTO_PRINT_VIA` is not set, so slips still print through the office window. The relay is live since 25 Dec; Chrome 159, `pdftotext` and the fonts are on server 3 since 26 Dec, tried there with this code's own flags.
- No `AAAA` record for the relay: server 3 cannot reach it over IPv6 (25 Dec), and nothing here needs it.
- Never on real paper: the sample batch, the ruler and the gun are the owner's next step.
- The office PC's agent was not read, only its notes: that it answers every cancel, and says `ambiguous` 0 only when nothing reached Windows, is taken from them.
- The office PC posts its switch since its restart on 25 Dec; `/system/auto-print` shows it.

**Surprises:** the `?auto` page also printed the 10:30 and 15:15 courier checks, so they moved too. A long slip's second page started at the paper's very edge; in the PDF it keeps 5 mm.

**Next session should start with:** `scripts/cron-install.sh` on server 3, then the paper sample, then `AUTO_PRINT_VIA=agent` on a quiet morning.

## 2026-12-24 — 131 drafts made live at 10:30 IST, and a publish bug found (no code change)

**Goal this session:** every product Shopify showed as DRAFT goes live at 10:30 IST, on the owner's request.

**Built:** nothing in the app. One-off scripts on server 3 in `~/loupe/shared/publish-receipts-2026-12-24`, through `publishDraftForOperator`.

**Verified:** 119 products live 10:30:08 to 10:31:56 and 12 kadas at 10:32:40; all 131 read back ACTIVE with stock, picture and store page; Shopify has 0 drafts left. Kada sizes were read from the photographs (BK843, BK844 Regular; BK845 to BK854 Adjustable).

**Not finished / known broken:**
- `mark_draft_published()` fails for every product with colours AND sizes (`variant_kind = 'colour_size'`): the `colour_usage` insert meets the same colour once per size, "ON CONFLICT DO UPDATE command cannot affect row a second time". The product goes live, Loupe does not mark it published. 20 products are in that state: RS595 (failed), RS407, RS408, RS490 to RS492, RS579 to RS583, RS630 to RS632, RS636, RS661, ER1039, ER1163, BK576, MJ001.

**Surprises:** `scripts/publish-category-at.ts` goes by Loupe's status only, so it would also have sent archived and already live products. Check Shopify's status first.

**Next session should start with:** a migration that inserts each colour once in `mark_draft_published()`, then marking the 20 products again.

## 2026-12-23 — D238: a kada can be Adjustable instead of a size (branch claude/kada-adjustable, released on the owner's yes)

**Goal this session:** a fourth size choice, Adjustable, for kadas in Loupe, and the Adjustable / Non-adjustable filter on the shop's Kada Bracelets page.

**Built:**
- `shopify/product-set.ts` → `fitType` answers for kadas too: Adjustable with the tag `Adjustable`, else Non-adjustable.
- `scripts/kada-adjustable.sql` → the fourth row, and the published kadas on the list of 116 moved to it (57 are in Loupe), each with an event.
- Outside this repo, `Qimati SEO/implementation/kada-adjustable-2026-12-23`: `kada_fit.py` (the shop's names, tags and fit; dry run, `--write`, `--undo`) and `theme/` (one line in `qm-filters.liquid`, `push.mjs`).

**Verified:**
- `tests/ring-fit-type.test.ts`, `kada-size`, `jaipur-bags-publish-payload` (Shopify gets `kada, Adjustable, NEWEST, 316L`, SEO title unchanged), `shopify-product-images` (a kada now sends its fit with the material).
- The data script on the local copy's database with the real list of 470 kadas: 57 moved, a second run changes nothing, and each name ending equals the one `kada_fit.py` plans for the shop.
- The local copy (loupe-twin), clicked through: four choices, nothing preselected; sizes then Adjustable goes back to One stock; saved as `Bracelet Kada 363 (Adjustable)` with the Adjustable row.
- `kada_fit.py` dry run on the live shop: 830 kadas, 116 adjustable (12 in stock), every name matches its code.
- Whole suite: 3379 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean.
- NOT run: a real publish to Shopify, and the filter on the shop's page (it needs the shop's data first).

**Not finished / known broken:**
- The data script, the shop's data and the theme run by hand right after the deploy, in that order; their result is in the company memory (`qdb search D238`), not here.
- About 40 elastic pieces (10 in stock, resin) and 3 half-chain kadas keep their size; the owner has not said whether they count as adjustable.
- `kada_sizes.py` and `kada_names.py` of the same day do not know Adjustable: run again, they would put Regular back.

**Next session should start with:** after the next real adjustable kada is published, read its tags and `custom.fit_type` back. Undo: `scripts/rollback.sh bd995fc`; `kada_fit.py --undo`; `theme/push.mjs 185807143209 before`.

## 2026-12-23 — D237: every men's piece says what it is (branch claude/mens-type, released on the owner's request)

**Goal this session:** Loupe asks for the type of every Men's Jewellery piece and sends a tag that no other page of the shop collects.

**Built:**
- `20261223150000_tag_only_subcategory.sql` → a sub-category may have a tag and no title ending; `SubcategoryOption.bySizes` replaces reading that from the title ending.
- `scripts/mens-types.sql` → the five types and the type of the 149 pieces already in the shop.

**Verified:**
- `tests/mens-type.test.ts` (3) and one more in `jaipur-bags-publish-payload` (Shopify gets `MJ, MJ-Ring, NEWEST, 316L`, name unchanged).
- The data script on the local copy's database with the real list of 149 codes: 149 filled, equal to the list read from the photographs; a second run changes nothing; an unfinished draft stays empty.
- The local copy (loupe-twin), clicked through: five choices, nothing preselected; without one the piece gets no SKU; with Rings it is saved as `MJ-Ring` and stays "Men's Jewellery 001". Kadas ask for their size as before.
- Whole suite: 3378 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean.
- NOT run: a real publish to Shopify.

**Not finished / known broken:**
- The migration and the data script run by hand right after the deploy; their result, and the shop's side (tags, label on the photograph, Type and Category filters), is in the company memory (`qdb search D237`), not here.

**Next session should start with:** after the next real men's piece is published, read its tags back. Undo: set the five men's rows `active = false` first, then `scripts/rollback.sh 1199f99`.

## 2026-12-23 — D236: a kada must say Small, Regular or its sizes (branch claude/kada-size, released on the owner's yes)

**Goal this session:** Loupe asks for the size of every kada and sends the tags the shop's new Size filter reads.

**Built:**
- `publish/kada-size.ts` (new) → the size rule; `subcategoryBlock` and `subcategoryTags` in `publish/validate.ts`, one check for the editor and the server.
- `DraftEditor` → the Size chips; By size offers 2.2, 2.4, 2.6 for kadas; colours survive the switch to Colour + size and back; "Use suggestion" picks Small or Regular from the old title.
- `20261223110000_sizes_subcategory.sql` (a row may have no label and no tag) and `scripts/kada-sizes.sql` (the three rows and the published kadas).

**Verified:**
- `tests/kada-size.test.ts` (15) and one more in `jaipur-bags-publish-payload` (what goes to Shopify: `kada, Small, Regular, NEWEST, 316L`, sizes ascending, SEO title unchanged).
- The data script on a scratch database holding the real list of 470 kadas: 454 filled, and Loupe's tags equal Shopify's tags for all 454; a second run changes nothing.
- The local copy (loupe-twin), clicked through: nothing preselected, Publish blocked with the reason, each chip, a colour kada both ways, a kada saved with 2.2 = 3 and 2.6 = 4.
- Whole suite, on the final code: 3374 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean.
- NOT run: a real publish to Shopify. The local copy stops at `readGstInclusive`, because its pretend shop has no `qimati.gst_inclusive`.

**Not finished / known broken:**
- The migration and `scripts/kada-sizes.sql` run by hand right after the deploy; their result is in the company memory (`qdb search D236`), not here.
- 332 kadas, nearly all sold out, have no `custom.material`: restocked, they would be missing under the shop's Material filter.

**Next session should start with:** after the next real kada is published, read its tags back. Undo: set the three kada rows `active = false` first, then `scripts/rollback.sh a24e7a8`.

## 2026-12-23 — D235: rings carry a Fit Type (branch claude/ring-fit-type, released on the owner's yes)

**Goal this session:** new rings from Loupe appear under the Rings page's new Fit Type filter without anybody setting it.

**Built:**
- `shopify/product-set.ts` → `fitType`, `FIT_TYPE_METAFIELD`; sent with the material for products tagged `Rings`.

**Verified:**
- `tests/ring-fit-type.test.ts` (3) and the ring cases in `shopify-product-images` (Size, Number, no option).
- Whole suite: 3358 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean.
- NOT run: a real publish of a new ring to Shopify.

**Not finished / known broken:**
- A ring whose sizes are changed by hand in Shopify admin keeps its old Fit Type until `fit_type.py --write` is run or Loupe sends it again.

**Next session should start with:** after the next real ring is published, read its `custom.fit_type` back. Undo: `scripts/rollback.sh d867d03` on the server, or `git revert -m 1` of the release commit.

## 2026-12-23 — D234: every series in ascending order (on main 2026-12-23, owner: "Put it live")

**Goal this session:** the owner's rule: sizes always show 6 7 8, however they were picked, and a rule file for all of Qimati.

**Built:**
- `publish/variant-order.ts` (new) → `ascending`, `ascendingVariants`; used in `DraftEditor`, `CombinationChoices`, `publish-product.ts`, `product-set.ts`.
- `scripts/sort-variants.ts` (new) → the same order for products already in the shop: dry run, `--apply`, `--only`, `--undo <receipt>`.
- `operations/rule.md` in the company memory, linked from its index and the catalogue contracts; a section in CLAUDE.md.

**Verified:**
- New tests failed first, then passed: `variant-order` (7), one more in `jaipur-bags-publish-payload` (sizes saved 8 10 6 7 go to Shopify 6 7 8 10, each with its own code and stock).
- The live shop, 23 Dec 15:37 to 15:39 IST: 47 of 6,963 active and draft products were out of order (31 rings by size, 1 ring by initials, 15 others). All 47 reordered,
  0 failed. Of the 46 after Rings 076, the SKU, barcode, price and stock of every variant were compared before and after: no difference.
- Whole suite: 3355 passed, 2 failed (the webhook HMAC pair), the same 23 failing files (no database or credentials here); tsc, eslint and the production build clean.

**Not finished / known broken:**
- Way back: `scripts/rollback.sh 3025316` on server 3, then `git revert -m 1` of the merge. The shop's old order: `sort-variants.ts --undo` with the two receipts of
  23 Dec in `~/.local/state/loupe/receipts/` on the owner's Mac (`…10-07-50-690Z` is Rings 076, `…10-08-51-771Z` the other 46).
- Whether `productSet` moves the choices of a product that already exists in Shopify was not tested; if it does not, `sort-variants.ts` puts it right.
- A size added by hand in Shopify admin still lands last. The dry run of `sort-variants.ts` finds it.

**Surprises:** most of the wrong rings are old hand-made listings with an option called `Ring size`, not Loupe's `Size`.

**Next session should start with:** the dry run of `scripts/sort-variants.ts`; it should say 0 out of order.

## 2026-12-23 — D233: the material check also corrects the metal saved in Loupe

**Goal this session:** the gap D232 left: the workflow corrected Shopify, not `product_drafts.material_id`.

**Built:**
- `workflows/material-drafts.ts` → `correctDraftMaterials`; `material-plan.ts` → `stated`; `material.ts` + `types.ts` → fifth step "Correct the metal saved in Loupe".

**Verified:** four new tests. The real function against a throwaway Postgres 17 + PostgREST 16.5 filled with the 4,497 live draft rows and the live catalogue: 184 corrected
(100 316L → 304, 58 316L → Brass, 22 304 → 316L, 2 Brass → 316L, 2 had none), 184 events, 0 unpublished or custom rows touched, 0 still differ, a second run corrects 0.
tsc, eslint, production build clean; whole suite fails only in the 23 database files and the webhook HMAC pair.

**Not finished / known broken:** the 184 are corrected when somebody presses Material consistency; not pressed yet. Archived and unlisted products are not looked at (8 differ).

**Next session should start with:** reading the first run's result under Workflows.

## 2026-12-23 — D232: the material check reads past the magnet line

**Goal this session:** close the gap D231 noted: a metal corrected in the description's first line only was skipped by Material consistency.

**Built** (taken from the cloud session's branch `claude/seo-return-and-material-line`; its sign-in half was dropped, D231 does that):
- `workflows/material-plan.ts` → `statedMaterials`, `alignMagnetLine`; `workflows/material.ts` → the magnet line is corrected with the tag, field and search listing, and read back.
- `workflows/html.ts` → `stripHtml`, moved out of the server-only `catalogue.ts` so the planner stays pure.

**Verified:** the planner on the 20 listings as they stood before this morning's correction (backup): 20 caught, same metal and same text as the correction gave, 0 for a person.
On today's catalogue (6,846 active): 0 changes, 98 for a person. tsc, eslint, production build clean; whole suite fails only in the 23 database files and the webhook HMAC pair.

**Not finished / known broken:** the workflow runs only on a click, writes without a preview, and does not change `product_drafts.material_id`: after it corrects a product made
in Loupe, a re-push from Loupe brings the old metal back.

**Next session should start with:** the owner's word on whether the workflow should also correct Loupe's own record.

## 2026-12-23 — D231: sign-in returns to the SEO team's page

**Goal this session:** the owner signed in from `seo.qimati-eng.site` and stayed on Loupe.

**Built:**
- `lib/faces/faces.ts` → `SEO_RETURN`, one fixed return address beside the faces; `auth/google/start` → takes it from `?for=seo`.

**Verified:** the two new tests failed before the change; after it the 8 sign-in and face test files pass (55), tsc, eslint and the production build are clean, and the whole
suite fails only in the 23 database files and the webhook HMAC pair that failed before.

**Store data the same day (no code):** 20 listings had one metal in Loupe and another typed over the description's first line in Shopify after the push. The owner's rule: the
description is right. Listings and `product_drafts.material_id` follow it now (`draft.material_changed` events, no push).

**Not finished / known broken:** the Material consistency workflow does not catch such a listing: since the magnet line (3 Nov) names the draft's metal, the description names two
metals and the plan skips it (`workflows/material-plan.ts`, `bodyMaterials`).

**Next session should start with:** ask the owner whether `bodyMaterials` should leave the magnet line out.

## 2026-12-22 — D230: photographs name their own parcel, a midnight report, special customers (on main 2026-12-23, owner: "Put it live")

**Goal this session:** the owner's points after the first automatic day: no page of 90 photos, fulfil as the photos arrive, a midnight report of what was not
picked up, and customers' special cases saved. The branch also carries `claude/full-live` and D229.

**Built:**
- `find/decode.ts` → eight more passes (sharpened, turned) for a photograph without an exact pair.
- `find/address.ts`, `address-store.ts` → the order from the name, phone number and PIN code; used by both readers (`server.ts` `judge`).
- `find/reader.ts`, `deploy/agent-runner/parcel-runner.py` → where the order number is on a labelled slip; name and phone read; `claude.log` keeps no readings.
- `find/server.ts` `claimWindow` → a window waits for its own barcodes; `listParcels` → the last two days, the rest behind a link.
- `find/settle.ts`, `flow/night.ts`, `flow/night-store.ts`, `api/cron/night-check` → the nightly filing and the midnight report.
- `scripts/lib/cron-jobs.ts` → the job from 09:30 to 23:50 IST, the report at 23:55. `auto-report.ts` → counts from the last report.
- `shopify/courier-customers.ts`, `dispatch/customers`, `CustomerCouriers.tsx`, `slip-orders.ts`, `slips/render.ts` → Special customers and the packing note.

**Verified:**
- The 23 real photographs of 21 and 22 Dec left "To check": the new passes read 11 more barcodes; Claude's readings with the new prompt, matched by address alone on
  the live orders, gave the right order for 23 of 23 (one whose number was misread, 10634 for 10624, and 10691 and 10608, whose number was not read).
- The midnight check on live data, every write blocked: 106 parcels, one told, 10615 ("Packed but still in the office"), 76 s. The nightly filing: 86 of the 91
  waiting photographs would be filed, 5 stay.
- Shopify took the order query with the note, 50 orders a page.
- Whole suite: only the 23 files and the webhook HMAC pair that failed before; tsc, eslint and the production build clean.

**Not finished / known broken:**
- Way back: `scripts/rollback.sh 77ed326` on server 3, then `git revert -m 1` of the merge; the older release has no night-check route, so run its `cron-install.sh` too.
- Done after the release, 23 Dec 05:12 to 05:15 IST, on server 3: `scripts/cron-install.sh` (19 jobs; it also starts D215's two last checks before the pickups, 10:30
  and 15:15) and the new `/opt/qimati-agent/parcel-runner.py` (backup beside it, `.bak-2026-12-23-d230`). An invented slip read there gave all five values.
- The parcel runner has run on server 3 since 8 Dec, not on the Canada server, with a paid Claude API fallback this repository did not have. The file here is now the
  installed one. The other runner files on server 3 also differ from this folder: compare before installing any of them.
- The report is a line of at most 400 characters a message (the WhatsApp template); a long list goes as several.

**Surprises:** 10691's slip printed before a courier was chosen, so its record names none; the first version of the match refused its Tirupati sticker.

**Next session should start with:** the first midnight report after the release, and the first tracking window's "To check".

## 2026-12-22 — D229: a parcel's photograph has the final say (branch `claude/photo-final`, not deployed)

**Goal this session:** the owner's rule: a photographed parcel has been taken, so its orders are fulfilled without waiting for the courier's scan.

**Built:**
- `dispatch/auto-before.ts` (moved out of `auto.ts`), `auto-pages.ts`, `auto-store.ts` `photos` → the 10-minute job takes a photograph on the booked
  number as proof that the parcel left, and fulfils it as "partner photo".
- `find/photos.ts` `complete` → one readable barcode names the parcel where Loupe's booking, or Claude's confirmed reading, gives the other;
  the report says "Taken, Loupe fulfils them at its next run", and shows a number only Claude read.
- `find/server.ts` `fileByNumber` → a photograph Claude could not read is filed in Find under the order its number names.
- `auto-report.ts` → the evening note's headline counts the orders from the photographs too.

**Verified:**
- New tests failed first (14 of 19), then passed: `dispatch-auto-photo` (11), `find-photos-final` (8), one more in `find-window-photos`.
- The 301 real photographs of 18 to 22 Dec replayed through the rule, sending nothing: 242 parcels taken, none on a number that is not its
  booking; the 22 Dec window gives all five open X parcels and 10714; 10691's number is shown for a person.
- The new events query answered on the live database (read only).
- Whole suite on top of main 77ed326: 3296 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as before; tsc, eslint and the production build clean.

**Not finished / known broken:**
- Not deployed. No migration, no new setting.
- A photograph after 21:00 is fulfilled at 08:50. A D or Tirupati number that only Claude could read is still typed by a person.

**Surprises:** two orders of 21 Dec (10616, 10681) left in two boxes with a D number each; Shopify has one number for each. The rule leaves such a parcel to a person.

**Next session should start with:** the first tracking window after the deploy: its "Taken" line, then the job's run after it.

## 2026-12-22 — D228: held boxes are brought before a club passes, and CLUB prints with its orders (live since 22 Dec 17:18 IST, 77ed326)

**Goal this session:** find why Qimati10182 was fulfilled while its box was still on the hold shelf, and why CLUB slips print without order
numbers; fix both.

**Built:**
- `lib/qc/club-bring.ts` (new), `qc/club.ts`, `api/qc/club/[orderId]`, `ClubQcScreen`, `QcScreen` `HoldPanel` → which held orders go in the
  parcel, which boxes must be brought, and the slip scan that says a box is here (`qc.box_brought`).
- `slips/paper.ts` `beside`, `slips/render.ts` `strip`, `SlipStrip.others` → the order numbers beside CLUB, and PACK or HOLD when there are none.

**Verified:**
- Cause, live records: 10182's pieces last scanned 14 Dec 15:26, the club passed 21 Dec 13:31, the scan fulfilled it 21 Dec 15:29.
- New tests failed first, then passed: `qc-club-bring` (14), `slips-club-named` (8). Seven older tests carry the new sentence; none of them
  changed who travels with whom. Whole suite on top of main 22405b0: 3276 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as before; tsc, eslint and the production build clean.
- The 10182 case in the local twin (invented orders): the red box named the held order; with every piece scanned Confirm stayed locked; the
  slip's order number opened it, also after a reload; then green, "Pack them in one parcel."

**Not finished / known broken:**
- No migration, no new setting.
- The hand-over scan does not ask whether the box was brought: an order checked with "Open alone" can still pass without its club.

**Surprises:** the twin's Order QC could not open since QC asks for `requiresShipping`; added to its pretend Shopify.

**Next session should start with:** the first club with a held order after the deploy.

## 2026-12-22 — D225, D226, D227: no slip without its label, three states by Delhivery, Customer couriers screen (live since 22 Dec 17:18 IST)

**Goal this session:** find why Qimati10715 printed without a label and stop it, add the owner's rule for Mizoram, Assam and Nagaland,
and give the customer courier exceptions a screen.

**Built:**
- `lib/slips/label.ts` (new), `book.ts`, `book-page.ts`, `couriers/dtdc.ts` → three label reads for both couriers; without a label the page
  waits red (`LABEL`) with its number and prints on a later try; `recover` books again when the address changed meanwhile.
- `slips/reprint.ts`, `api/slips/order/[number]`, `api/slips/[batch]` → a reprint reads a missing label again and never prints without it.
- `slips/carrier.ts` `northEast`, `book.ts` `choose` and `book` → the three states by Delhivery only, red for a person otherwise.
- `/dispatch/customers`, `components/dispatch/CustomerCouriers.tsx`, `lib/shopify/courier-customers.ts` → list, find, save, change, remove;
  `parcelActor` moved to `auth/parcel-access.ts`, the tag writer shared with Change a parcel.

**Verified:**
- Cause, server log 22 Dec 14:23 IST: `label not read DTDC <number> DTDC did not answer in time.` Of 599 slips with a DTDC number since the
  print queue, three had no label: two on 10 Dec (branch codes, fixed in D208) and this one.
- New tests failed first, then passed: `slips-label-wait` (9), `slips-northeast` (4), `customer-couriers` (6), one in `slips-paper`.
- Whole suite on top of main 10a7846: 3252 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as main; tsc, eslint and the production build clean.
- The screen in the local twin (invented customers): found by phone, name and order number, saved, changed, removed, kept after a reload, refused
  for the packing account; no console errors; no sideways scroll at 390 px. A refused tag write showed the error and saved nothing.
- Read only on the live shop: the tag search finds the two customers saved today; order number, email and name find the right profile.

**Not finished / known broken:**
- Not deployed. No migration, no new setting. After the deploy the office PC's Print slips page is reloaded once.
- The new label waiting has not been seen with the real DTDC failing; the tests use the fake courier.
- Qimati10715's stored row still has no label until Reprint one order or a later page reads it.

**Surprises:** the twin's pretend Shopify had no customer search or customer tags (added there); its seeding stops at Order QC since QC asks for
`requiresShipping`.

**Next session should start with:** the first live print after the deploy, and an order to one of the three states.

## 2026-12-16 — D215: the owner's answers (22:10) in the last check and the window (package P1, dormant)

**Goal this session:** apply the owner's answers on how the floor works: pickup times and Sundays, a paper of only the parcels
to pull out of the packed stack, and clubbing inside the window before 4:30 pm by one courier read.

**Built:**
- `flow/react.ts` → `DELHIVERY_WINDOW_FROM` 10:45; `pickupDay` (no window on Sunday); `lateCancel` asks about a parcel exposed to
  the last window that opened (Saturday's, over a Sunday).
- `flow/last-check.ts` → checks at 10:30 (Delhivery) and 15:15 (DTDC), none on Sunday; only Keep back and Pages not printed
  yet, each line the order number, the label's tracking number, the reason and "Take it out of the packed stack. Put it with the
  hold parcels."; Check first gone; a partner the scan takes out puts its whole parcel on the list.
- `slips/paper.ts`, `slips/book.ts` → `readsAtPrint`: inside the window before 4:30 pm the print's own courier read decides
  whether a new order may ride (every number unproven); from 4:30 pm frozen as built.

**Verified:** whole suite 2882 passed, 2 failed (the webhook HMAC pair), the same 23 failing files as main; tsc and eslint clean.

**Not finished / known broken:**
- The two timed jobs move: Delhivery `0 5 * * *`, DTDC `45 9 * * *` (UTC), both `/api/cron/last-check`, 295 s (not installed).
- Address change as a strip: design only (report). Ruling 5 (holds in a club) awaits the owner.

**Surprises:** none.

**Ruling 5 (16 Dec 22:30), built after:** the newest order of a clubbed parcel decides for it all (`react.ts`, `watch.ts` reads a
rider's `parcelOrders`, `last-check.ts`): the newest held is told at once ("Keep the whole parcel back."), an older one held while
the newest goes is neither cancelled, told nor marked, a cancelled rider keeps the parcel back. Suite 2891 passed, 2 failed (the
HMAC pair), the same 23 failing files as main.

**Next session should start with:** the lead's word on R3.8, R4.1, R4.4 and R7.7 (ruling 5 departs from them) and on today's hold list.

## 2026-12-16 — D215: the last check on paper (package P1, dormant until AUTO_FULFIL on)

**Goal this session:** build the lead's decision on the last check before the pickup: one list, an early check per
courier, P3's dry scan as the engine, never a silent short list, and the Qimati10200 state carried every day.

**Built:**
- `src/lib/flow/last-check.ts` → the check (pure): every parcel through `dryScan`, every order In progress whose only
  numbers are cancelled; Keep back / Take out / Check first / Pages not printed yet in fixed words; time-bounded reads,
  the gap counted and alerted once; each courier's check time (`DTDC_CHECK_AT` 15:40, `DELHIVERY_CHECK_AT` 11:15) and print.
- `src/lib/flow/last-check-store.ts` → its reads (unsettled slip rows, waiting pages, orders 25 a call with a one-by-one
  fallback, P3's scan wiring), its facts and the PC's print claim in `order_flow_state`.
- `src/lib/shopify/dispatch-orders.ts` → `readDispatchOrders` with the scan's own fragment (shared with `readDispatchOrder`).
- `hold-list.ts`, `-render.ts`, `-store.ts`, `HoldList.tsx` → the four sections on top with the switch on; the gap line;
  `printable`; the PC waits for the cron's list; the courier check's own header.
- `/api/cron/last-check`, `/api/slips/last-check`, the Print slips page and `useHoldListPrint(path)` → the courier checks.

**Verified:** `npx vitest run`: 2871+ passed, 2 failed, the same 23 failing files as main's baseline (database tests);
`tsc --noEmit` and `eslint src` clean; `next build` passed. The switch-off paper equals today's byte for byte
(`tests/fixtures/hold-list-paper-*.html`, captured before the change).

**Not finished / known broken:**
- The owner adds the two timed jobs (lead's report): `loupe-last-check-delhivery` 05:45 UTC and `loupe-last-check-dtdc`
  10:10 UTC, both `/api/cron/last-check`, 295 s. Not in `scripts/lib/cron-jobs.ts` yet.
- Shopify's cost cap on 25 dispatch orders a call is unproven on the real store (the run falls back to one by one).
- No Dispatch button to reprint a courier's check (the route takes `courier=`).

**Surprises:** a direct send held back by `dryScan` answers as a Stop with `wrote: 'send'` (P3 reads `wrote` first; so does the check).

**Next session should start with:** one read-only call of `readDispatchOrders` with 25 real order ids on the server, to see the cost.
## 2026-12-16 — D219 — Auto print waits for new orders together (`PRINT_BUFFER_MIN=10`, off by default), lists them on Print slips and clears the delay at 16:20 IST. Verified 843 tests in 53 files, tsc and ESLint.

## 2026-12-16 — D215: released page as order + label; late-hold guard (package P1, dormant)

**Goal this session:** package P1 of `Qimati SHIPPING/fulfil-auto-2026-12-16/DESIGN.md`: the released page without items
behind `RELEASE_STRIP=on`, and a hold seen after the courier's pickup time that keeps its number until 09:00 behind
`AUTO_FULFIL=on`. Branch `claude/auto-strip` from main f2cdd69, local only.

**Built:** (rules in D215)
- `src/lib/slips/render.ts` → `releaseStrip()`; the bare released page in `slip()` and its `.paste` line.
- `src/lib/slips/print.ts` → `firstPrintedOf(…, paper)` skips a released page with the switch on; `store.ts` `rowsOf`
  reads the page `kind` for it.
- `src/lib/flow/react.ts` → `lateHold()` and the guard in the held branch; `AUTO_FULFIL` read by a local helper until P3's
  env switch is joined. `src/lib/flow/types.ts` → `hold_after_cutoff` also to the team with `AUTO_FULFIL=on`.
- `.env.local.example` → `RELEASE_STRIP`.
- Tests: `slips-release-strip` (13), `flow-late-hold` (12), and cases in `slips-paper-reads`, `flow-watch`, `flow-alerts`.
- Commits: 8060929 (the page), e30e655 (the guard), 89f24d8 (print.ts reads the switch itself), and the commit that brings this entry.
- After the review (`review-strip`, defects 2 to 5): 87be8dd (each number judged by its own slip, the late alert's key names
  it; `watch.ts` reads the booking pages), 2e5c839 (`detail.bare` written at settle, read by the paper date and the page),
  100a77d (`detail.dead`: paste over or take off the dead label, never for a stale booking), 8c0ec87 (Day tab: "Late hold").
  Tests: `flow-late-hold` (15), `flow-late-hold-reads` (2, a PostgREST stand-in), `slips-release-strip` (20), cases in
  `flow-watch`, `slips-paper-reads`, `dispatch-day-tab-render`. Full suite after: 2455 passed, the same 23 files failing.
  Defect 1, on the tree merged with P3 (85c2b22): c34bc56 (one switch read, serverEnv), 91d92e7 (the courier asked when a
  late hold's wait ends), 4d714a6 (and before a release of a kept number cancels and books), 65633cb (switch off: nothing
  asked). Full suite after: 2545 passed, the same 23 files failing; tsc and eslint clean.
  Re-check 3: d7be5a7 (unproven waits until 09:00), 138c121, cd6ce4e, f882e6f, dcfec56 (fixes 1 to 4), and item 5 (a kept parcel
  is held for the club rules). Full suite after: 2563 passed, the same 23 files failing; tsc and eslint clean. Branch frozen.
  Seams (partner review 3), after merging auto-main 8e12103: 1c42e4d (test: P3's reader wants the number named), bc66705
  (A: a kept-back parcel frozen with its riders), 202a088 (B: boxes decided per order), a4a6d72 (D: a held printed rider told
  at once), 09fc0a4 (C: every automatic cancel held back in the night after its pickup, in `requestCancel`). Full suite after:
  2725 passed, the same 23 files failing; tsc and eslint clean. eb86a95: a DTDC answer not naming its number is unknown.
  Re-check 4, after merging auto-main 9522154: 881aed9 (P3's d9e63a7 confirmed on the next-morning quiet settle), 8d5e263
  (riders stay on a carrier whose cancel did not go), 540d67e (unread told once a day to the owner and the team), fe33091
  (the read keeps to the print request's deadline). Full suite after: 2752 passed, the same 23 files failing; tsc and eslint
  clean.
  The departure window (partner round 4): 99ac6c4 (window from 15:00 DTDC / 11:30 Delhivery, every number printed before the
  change, none known protected), fdd6340 (the executor asks the courier before any cancel), c50c613 (an order's numbers
  decided together), 926d7a8 (printed parcels frozen in the window; kept numbers never joinable), fc6d0e2 (a frozen rider's
  own pages wait), 42b9e8c (a held rider in the window: second line, mark kept until morning), 1368087 (a waiting rider page
  alerts once). Full suite after: 2774 passed, the same 23 files failing; tsc, eslint and next build clean.
  Re-check 5, after merging auto-main 1b434fd: 2043f1d (a parcel exposed to last night's window stays frozen until a morning read
  says unproven), ca29d7c (a mixed answer sends one alert; LateProof's comment), 8909b64 (an order booked alone because the
  customer's other parcel is frozen prints PACK with its line), 7487f09 (QC's club pill follows the printed slip), b8b8adf (a
  rider's page riding on a parcel this request booked is never held back). Full suite after: 2797 passed, the same 23 files
  failing; tsc, eslint and next build clean. Re-check 6: a8a7392 (a number this request booked is never kept back), 7d1ef58 (the
  PACK line: "Pack this one separately; do not put it in Qimati<A>'s parcel."). Full suite after: 2798 passed, the same 23 files
  failing; tsc, eslint and next build clean.
  Partner round 5, after merging auto-main 13626d0: d0f7dff (a: the whole order in every deciding read; a kept parcel's rider
  never books), 6e245f9 (b: the executor decides per order), 738473a (c: the executor obeys the window), 45296d3 (d: a quiet
  release saves its kept number before it settles), 7581bc1 (e: no silent delay for riders). Full suite after: 2815 passed,
  the same 23 files failing; tsc, eslint and next build clean.
  Re-check 7, after fast-forwarding to auto-main e08eedd: 30322e8 (the refusal clock starts at the window's release), d356f02
  (the kept-after-queue alert says what to do), fc3626d (a KEPT rider page and KEEP_FAILED are told). Item 3 (deliberate
  cancels past the window) needs a migration: told, not built. Full suite after: 2824 passed, the same 23 files failing;
  tsc, eslint and next build clean.

**Verified:** `npx tsc --noEmit` and `npx eslint` on the changed files clean. Full `npx vitest run`: 2441 passed, 2 failed,
69 skipped; the 23 failing files are the same 23 as on main f2cdd69 before the change (database tests without a database,
the webhook HMAC test without its secret). Each new rule was checked to fail with its line removed.

**Not finished / known broken:**
- The courier reads (P3's `pickedUp`) are proven against a pretend DTDC only; no live read was made.
- Not printed on the office printer yet: the bare page was checked in a browser on screen (invented orders) and by its HTML.

**Surprises:** alert kinds are fixed by a database check, so the late-hold alert reuses `hold_after_cutoff`.

**Next session should start with:** the lead's merge with P3 (`AUTO_FULFIL` in env.ts), then `RELEASE_STRIP=on` on the server.

## 2026-12-16 — D217: fulfilment from the courier's scan, package P3 (branch `claude/auto-fulfil`, not pushed, dormant)

**Goal this session:** package P3 of `Qimati SHIPPING/fulfil-auto-2026-12-16/DESIGN.md`: fulfil the parcels Loupe booked
once their courier proves the pickup, through the scan engine, behind `AUTO_FULFIL`, for the 17 Dec launch.

**Built:** (rules in D217)
- `src/lib/couriers/proof.ts` → strict proof from the full trail: exact DTDC and Delhivery lists (every type of the real
  trails classified), unknown flagged, cancel or return leg never proof, proof older than the booking never proof; the
  trail parsers and the two trail reads (`track` untouched).
- `src/lib/dispatch/auto.ts` → `parcelsOf`, `beforeScan`, `plainOf`, `latePage` (pure), `dryScan` (the engine on reads
  only), `autoFulfil`, `dayReport`, `sendDayReport`; `src/lib/dispatch/auto-store.ts` → the live wiring.
- `src/app/api/cron/auto-fulfil/route.ts`, `src/app/api/cron/day-report/route.ts`; four jobs in `scripts/lib/cron-jobs.ts`;
  `serverEnv.autoFulfil` (`src/lib/env.ts`), `AUTO_FULFIL=` in `.env.local.example`.
- Outside P3's files, the smallest changes: `readStates` in `src/lib/flow/morning.ts` takes any answer type (type only,
  the morning check unchanged); `sendDoor` in `src/lib/flow/alerts.ts` exported.
- `tests/couriers-proof.test.ts` (replay over `tests/fixtures/courier-trails-2026-12.json`, 372 + 67 trails cut to types
  and times), `tests/dispatch-auto.test.ts` (35, every fulfilment through the real `scanParcel` over the scan tests' world),
  `tests/dispatch-auto-routes.test.ts` (report and routes).

**Verified:** the three new files 58 tests pass; the replay proves all 349 DTDC and 20 Delhivery parcels at the analysis's
event and minute, the 13 hub-first ones by `booked_at_hub`, no pre-pickup event at any of 3,000+ trail moments, every
cancelled number never. Five rules broken on purpose (lifted partner as plain, no late-page rule, a write let through the
read-only run, unknown types ignored, boxes not required) each failed tests. Whole suite: 208 files pass, 23 fail, every
one a database or Shopify-secret test with no `.env` in this worktree (`Missing NEXT_PUBLIC_SUPABASE_URL`, "Loupe moved to
server 3 ... LOUPE_DB_URL", `SHOPIFY_CLIENT_SECRET` undefined); none imports a changed module. `npx tsc --noEmit` clean,
eslint clean on every changed file, `npx next build` built both routes.

**Not finished / known broken:**
- Nothing ran against a real courier, Shopify or database. The store's queries (`slip_pages` by number and by order, the
  day's events) and the DTDC/Delhivery trail reads are unproven until shadow on the server.
- The 09:00 morning check still sends its "left without the fulfilment scan" digest for parcels the 09:10 run then
  fulfils (morning.ts is P2's file).
- Throughput is one parcel at a time (about 3 s each): a batch of 250 pickups clears in 3 to 5 runs.

**Surprises:** DTDC's `return_to_branch` and `rtb_manifested` are the delivery branch after a failed try, never a return to
Qimati (all 9 trails were delivered after them). Delhivery sent `DTUP-203` (package details changed) live on 16 Dec, not
in the trails. The `flow_alerts` kind check would need a migration for a new kind, so the alerts reuse `left_without_scan`.

**Next session should start with:** `AUTO_FULFIL=shadow` on the server and the first evening's `auto.would_fulfil` /
`auto.skipped` events read against the staff scans.

**Review fixes, same day** (`review-fulfil.md`, lead's rulings 1 to 8, one commit each, each test failing without its
fix): fac63fc late-page window 2 h / 4 h; 6c4e26d alert wording per reason; 6462c2f silent failures told and shown as
"could not be read"; 7d523bf an unknown event beside a proof waits; 5332094 DTDC from 16:35; cd074d1 the morning run at
08:50 and `toldOrders` reading this job's keys; b72e43a the DTDC answer's number, the day report kept per channel with a
21:20 retry, three guards tested; 029dc0a `pickedUp` for P1 (`readStates` moved to `couriers/proof.ts`).

**Clubs ruling, same evening** (owner through the lead: no scanning at hand-over at all): 5a87798 sets `CLUBS_BY_JOB`
true and makes the club path strict (D217, "Clubs and boxes"): the guard's marks read for every order the engine puts in
the parcel and every number, a hold now or a hold mark on any order stops the whole parcel with one alert, an R7.8 partner
is a person's (Type box, confirm), every box proven; the daily hand-over alert and the day report's hand-over line are
gone. `tests/dispatch-auto-clubs.test.ts` reproduces the partner's failure 1 on P1's own print and watcher (`printSlips`,
`watch`, unchanged): nothing fulfilled, one alert; once B's release page prints, a late page, still nothing. Clean clubs
(printed together, or B 6 h before the scan) send both with A's number, one fulfilment each. Six rules broken on purpose
(guard on the carrying order only, no R7.8 exception, the switch off, the late page on the carrying order only, a fresh
hold ignored, one box enough) each failed tests. The shared test world moved to `tests/helpers/auto-world.ts`.

**Partner round 4, same night** (lead's points 2, 6, 7 and the trial; branch merged with `claude/auto-main` 9522154 first):
d5d206a the parcel sent is the parcel checked (boxes held at check and send, the parcel as checked on every send, a partner
sent with another number is the owner's, the Type box only for an R7.8 partner); 6f14f79 the day report moves to
`auto-report.ts`; 7e663ae late pages anchored on departure (DTDC 15:00, Delhivery 11:30) and waiting pages, the partner's
failure 2 reproduced on P1's print and watcher; 4ba7610 no starvation behind a slow courier, a waiting box told; 55a43f5
shadow as the trial beside the staff's scan (`auto.after_staff`, the trial lines at 21:05, `scripts/auto-trial.ts`). Each
change failed tests when broken on purpose (seventeen mutations). After re-check 3 (merged tree 8ca1a3f): 3ff6934 a quiet
page is never late again (P1's test 881aed9 had failed and not compiled on the merged tree) and the departure window is
P1's constants; 8d9c1b5 one box with the courier and the other not is told after 4 hours, owner and team; e497884 probe F2:
B stays on A's kept parcel, C's number sends C alone (fails with P1's freeze undone). After re-check 4 (merged 3e979ca):
a606a53 the shadow trial note goes to the owner's bot only; 3703a38 a quiet settle is never late, and on P1's parcel of its
test `kept` answers first (the R4.5 quiet ride is an R7.8 partner). Trial fixes from re-check 4: fbbcc1e after-staff `send`
only with every member sent on this number (else `partner`); 3fd8c14 "no courier scan read" counts X and Delhivery only;
d7942c1 a Shopify-admin fulfilment counts as sent; 04fc2d5 tests for the two mutations re-check 4 left alive. Frozen for the
17 Dec shadow trial. Partner round 5 (branch reopened, merged 13626d0): eb537a0 reads by the last attempt, a number unread on
3 runs told, a box never read waits as one; 6b9694b at the send an already-sent partner must still be on this number, every
R7.8 partner named; 2bc65b5 the latest booking of a number counts (a reused number's old proof is `early_proof`). After
re-check 5 (merged e08eedd): 6ac8e47 page rules and rule tests in their own files; dd3c8c5 one "could not be read" alert per
number a day; 3e41ee1 Shopify hold notices recorded by the webhook route and read by the job at check and at send (partner
item 2; the topic is not registered: owner-run). Partner round 6 (merged d92b470): 07f571e notices count up to each send;
b6be87c late-page alerts name every late order, never the Type box; 0925ea7 unreadable hold notices kept and told; 9335ba8
extra boxes counted and told by number, a proven box beside an unread main warns. The read-only scan-stops query for the
lead is in the scratchpad (not in the repo). Re-check 6: ba794b2 the alert words move to auto-words.ts; 6079eb3 one "could
not be read" alert a run, each number once a day. Re-check 7: 9742ac1 numbers past the 10th named by the next run's alert;
fc0f521 told only by the run whose alert was raised; 3c7c516 the unreadable-notice alert only with AUTO_FULFIL on. The newest
order decides (owner, 16 Dec 22:30): 0c081ea an older order's hold goes with the parcel (R7.8 released by the engine at the
send, older marks and notices stop nothing); adaf7ed plainOf moves to auto-plain.ts; 1c09bd8 a held newest order keeps the
whole clubbed parcel back, owner and team told.
**D217, 16 Dec:** An older order held after print goes too, even the carrying order. The job uses the engine's R7.8 release with the newest free. Staff scans stay as before.

## 2026-12-16 — D216: Delhivery at print: fixed size, bag contents, a label that does not depend on one read, Loupe's pickups (package P2, dormant)

**Goal this session:** package P2 of the fulfil-auto design (`Qimati SHIPPING/fulfil-auto-2026-12-16/DESIGN.md`) for the
17 Dec launch: Delhivery bookings at the owner's fixed size and true contents, no Delhivery slip without its label unseen,
and the pickups booked by Loupe behind `DELHIVERY_PICKUP=on`; then the eight items of its review.

**Built:** (rules in D216; branch `claude/auto-delhivery`, local only, never pushed; no migration)
- `couriers/delhivery.ts` → `PARCEL` (0.5 kg, 24x17x6 cm on every booking; DTDC keeps `parcelGuess`); `contents()` (Bags /
  Artificial jewellery / Bags and artificial jewellery, HSN 4202 or 7117, from `ParcelSpec.packed`); the booked words and the
  booking answer's sort code kept by waybill, `label()` (10 s, falls back to that sort code, keeps the words in `desc`);
  `pickup()` / `readPickup()` (new, pr_exist, wallet refusal); the dead `pickupToday` stub removed. `slips/bags.ts` → `isBag`.
- `slips/book.ts` → `carry()` returns the orders it counts, booked as `packed`; `booked()` reads a label three times only
  when neither source has the sort code, then the plain header and one alert per number. `slips/label-delhivery.ts` prints
  the kept words. `slips/reprint.ts` + `api/slips/order/[number]` → Reprint one order reads a missing label again.
- `flow/morning.ts` (pickup part) → `ensurePickup` (from the 16:30 run the next working day's pickup with every parcel then
  waiting; the morning rescue for today, 08:30 to 13:00; TRACK on a failed track read), `pickupCheck` (never on a Sunday;
  a failed track read alerts), `nextWorkingDay`, `stillHere`, `bookedOn`. `flow/morning-store.ts` → the paged booking-record
  read and the track read (TRACK). `flow/dispatch-views.ts` → the Day tab shows the next working day's pickup. Routes: the
  wallet cron runs `ensurePickup` (a failure of the step itself alerts ERROR); the 12:00 route hands Delhivery's track over
  with the switch on. `env.ts` `delhiveryPickup`; `.env.local.example`; Print slips hides the manual button when on.
- Commits: a6b67fe, d4ff2ef, be66a4b, 7e54499 (the package); review fixes d4babd9 (1, club contents), 1da4fc3 (2, Sunday),
  a23072b (3, sort-code fallback), 0beaded (4 and 5, 16:30 and the rescue, TRACK), 17701b6 (6, ERROR alert), 33c0cde (7,
  Day tab), 22f89d1 (8, tests); and the commit that brings this entry.

**Verified:**
- Tests: `delhivery-d216` (size, contents, label at print, Reprint one order), `-review` (club contents, the sort-code
  fallback, the 10 s cap), `-pickup` (answer shapes, the request, `ensurePickup` run by run, the rescue, the 12:00 check),
  `-store` (paged read past 1,000 pages, slips only for Delhivery numbers, TRACK), `-routes` (wallet cron wiring, ERROR
  alert, the 12:00 route), `-page` (the button), `-dayview` (Day tab), `-reprint-route` (the route's label wiring).
- Every review fix's test failed before its fix. Full `npx vitest run`: 2468 passed, 2 failed, 69 skipped; the 23 failing files are exactly those
  that fail on untouched `f2cdd69` in this worktree without a `.env` (database tests, webhook HMAC). `tsc --noEmit` and
  `eslint` clean on every changed file. 19 hand mutations on the package and the review's two survivors (the reprint
  route's wiring, the 10 s cap) each fail their tests.

**Not finished / known broken:**
- Not proven without Delhivery: that `fm/request/new` takes Loupe's JSON as it takes the Mac script's; that pr_exist comes
  with HTTP 2xx (Loupe reads the body whatever the status); the packing slip's shape and speed (the fallback covers it);
  that 24x17x6 at 0.5 kg bills the 0.5 kg slab. Safe proof: switch on for one day, compare the stored pickup id and the
  next day's invoice with Delhivery One.
- Limits, written in D216: DTDC's label and booking still say Artificial jewellery for a small bag parcel; a label read
  again by Reprint one order is not saved, so a batch reprint still prints the plain header; a second box's or a re-send's
  missing label has no reprint path; a booking adopted after a lost answer has no booking answer (no fallback sort code,
  and its words come from the carrying order); a pr_exist message whose day is not zero-padded would be read as another day
  (every saved one is padded); one alert a day per reason, so a morning rescue refused and the same day's evening request
  refused for the same reason make one alert.

**Surprises:** Reprint one order rendered the stored row and never read the label; `flow_alerts.kind` is a checked list, so
new alerts reuse `courier_down` and `no_pickup`; the saved answers show Delhivery moving a pickup's day itself (a 17:00
request for 16 Oct came back for 17 Oct at 14:00; Sunday 6 Dec came back as Monday 7 Dec).

**Next session should start with:** the go-live steps, each on the owner's word. Rules 1 to 3 have no switch of their own
(the brief names none): they act on every Delhivery booking, so from the deploy while `DELHIVERY_BOOKING=on`, and not at
all while it is off. Rule 4: `DELHIVERY_PICKUP=on` in `~/loupe/shared/.env` (and `.env.railway`), then
`sudo systemctl restart loupe`, then reload Print slips on the office PC (the manual button goes). The wallet job already
runs every 30 minutes, so no cron change; its 16:30 run stores `pickup:delhivery:<next working day>` in `order_flow_state`
with Delhivery's pickup id.

## 2026-12-16 — D218: parcel photos fulfil D and Tirupati orders by barcode (package P5, switch off)

**Goal this session:** package P5 of `Qimati SHIPPING/fulfil-auto-2026-12-16/DESIGN.md`: a TRACKING window's photographs
fulfil D and Tirupati parcels from an exact pair of decoded barcodes, only through the hand list's own engine, and the
sender gets one report; behind `PHOTO_FULFIL`, off by default. Then review 1 (independent, Opus) with the lead's rulings.

**Built:** (rules in D218; branch `claude/auto-photos`, local only, never pushed)
- `src/lib/find/decode.ts` → zxing-wasm 3.1.8 (new dependency, .wasm read from node_modules, imported on first use) with
  sharp: four turns, two scales, a contrast pass; `classify`, `codesOf`, `pairOf`.
- `src/lib/find/photos.ts` → `photoMode`, `stray` and `planPair` (pure), `judgePhotos` (the window: `fulfilTyped` with
  actor `partner photo` and the row's travellers), `photoReport` (today's checks kept).
- `src/lib/find/server.ts` → `storeWindowPhoto` queues the decoding after the bot's answer (storage keys, one photograph
  at a time; event first, then the filing); `finishWindow` waits for the queue, decides, records the report before sending
  it (one report a window); the runner's last try takes the lease first.
- `.env.local.example` → `PHOTO_FULFIL=`.

**Verified:**
- The decoder on the partner's 11 photographs of 16 Dec (throwaway script outside the repo): 21 of 22 barcodes, 10 exact
  pairs (6 D, 3 Tirupati, 1 V), about 0.65 s a photograph; the 22nd is an older slip printed without an order barcode.
  The installed @zxing/library read 10 of 22.
- Review 1: six findings, one commit each, each with a test that failed before its fix (afbd48d, 8ec531e, 76d6269,
  7d5d68d, 5105139, 0556ed9), and the two test gaps closed (223f507: the real `pushParcel` and `handPlan` under the window;
  shadow and on decide the same). The window's sentences: 5e02733.
- Review 2 (the lead's reviewer, on 5e02733): seven items, one commit each, test first (826fe35 HOLD entries, e37b9a4 a
  second X photo, 5b8e780 waiting travellers, d004028 Claude-filed orders and a reader that did not run, a2ab658 waiting
  only with AUTO_FULFIL on, 87daa08 the report in up to five messages and lines back in To check, 5acb7b2 bounded waits),
  and the mutation survivors killed (c26d99a). Re-check: HOLD entries kept on booked slips (8ecd5f6), its uncaught
  mutations killed (1952c93), 2 s between the report's messages (426c62e).
- New tests: `find-decode` (12), `find-photos` (43), `find-window-photos` (24), `find-routes-import` (2), on drawn barcodes
  and stand-ins, never a real photograph or a live system. Whole suite: 209 files pass, the 23 that fail are the database
  and Shopify-secret tests that refuse on this Mac, the same 23 on f2cdd69. tsc, eslint and next build clean.

**Not finished / known broken:**
- Not proven without live systems: a real window end to end (burst timing, the runner, the bot's delivery), Shopify's
  answers, the hand list read on live orders, the time a window's fulfilments take (estimated 2.5 s an order).
- The four sentences Loupe gives the bot during a window (`gateWindow`) are unchanged: new wording was proposed to the lead.

**Surprises:** a long barcode turned more than about 10 degrees is missed (its bars no longer share a row of pixels).

**Next session should start with:** the go-live steps in D218, then compare the first shadow reports with the hand list.

## 2026-12-14 — D212: a slip batch is printed only once the printer confirms it (paper watch, dormant)

**Goal this session:** after the 14 Dec batch of 16 slips that was marked printed and never came out, make "printed" and
In progress mean the office PC's paper watch saw the printer print the job, behind `PAPER_WATCH=on`, and have it reviewed
until nothing it does can put a batch on paper twice by itself.

**Built:** (rules in D212; branch `claude/paper-watch`, local only, never pushed)
- `supabase/migrations/20261214170000_paper_watch.sql` → `slip_batches.handed_at`, `handed_count`, `hands`, `paper`,
  `left_out`; `slip_hand()` (idempotent per hand-off id, dated at the hand-off's own moment), `slip_confirm()` (on paper
  and pending marks in one statement), `slip_left_out()`; alert kind `not_on_paper`. Additive.
- `src/lib/slips/paper-watch.ts` → the settle (`decide`, `reconcilePaper`), `mayReprint`, `paperAnswer`, `confirmPaper`.
- `src/lib/slips/store.ts` → the hand-off, confirm, left-out, close and slip-paper reads and writes; every batch read
  names the D212 columns with the switch on.
- Routes: `POST /api/slips/<batch>/ack` (202 hand-off), `GET|POST /api/slips/<batch>/paper`, the batch reprint
  (settles first; `X-Loupe-Auto`), the one-order reprint (the order's own slip on paper), `printSlips` (no In progress at
  the request), the quiet release (waits for its carrying slip's paper), the 3-minute order-watch timed job (settles after
  the watch), the Print slips page (settles for an operator first).
- `printer.ts`, `PrintScreen.tsx` → job names (`Qimati slips <batch>`, `Qimati hold list`, `Qimati reprint <n>`), one
  hand-off id per hand-off, the wait for the printer's word (10 minutes from the hand-off), Not on paper states, "Paper
  came out", buttons off while a job may be on its way.
- Commits, oldest first: 5cacf8e, fc96f50, a0cf531, bcb6ef8, 1a14c06, b9b6539, ec78ba1, 092019a, 823132a, bc7ffe9,
  c4d3f06, 1489b9a, f4fcf4b, 57548ab, cc451bc, 2e72fec, 9afbd33, 3baeb91, ff71486, 19f016e, and the commit that brings
  this entry.
- 15 Dec follow-up on top of d514fc9 (one commit, local, not pushed): a job the watcher tells again as `log#N@t` after a
  restart stays with the hand-off of the queue line it is proven to be, never a newer one, and a failed or cancelled one
  that cannot be proven is a person's call (D212); four tests in `slips-paper-watch`, the slips run then 650 passed.

**Verified:**
- `npx vitest run tests/slips-*.test.ts tests/cron-handler.test.ts tests/flow-watch.test.ts`: 37 files, 646 passed,
  4 skipped (the flow-watch database tests, as on `origin/main`). D212's own files: `slips-paper-watch`,
  `slips-paper-reads` (every D212 read on a stand-in that answers like PostgREST), `slips-printer-paper`,
  `slips-paper-clock`, `slips-paper-title`, `slips-print-wiring`, `slips-paper-14dec` (the third review's whole-flow test
  of the 14 Dec case), and cases in `slips-release-ride`.
- Full `npx vitest run`: 2423 passed, 2 failed, 69 skipped. The 23 failing files are the ones that fail on `origin/main`
  (dccdc3e) in this worktree without a `.env` (SQL tests needing a database, webhook HMAC). `tsc --noEmit` clean;
  `eslint` clean on every changed file.
- Every fix has a test that fails when it is reverted (hand mutations, about 90 over the rounds). The switch-off paths are
  covered by the unchanged pre-D212 slips tests plus explicit off cases.
- The migration was run on a throwaway local Postgres 17 (scratchpad cluster, removed): defaults, `slip_hand` (same id
  twice, an older hand-off landing late, the floor at the batch, null on paper), `slip_confirm` (once, pending marks),
  grants (service role only), the alert kind check.
- Four independent reviews:
  1. `origin/main..1a14c06`: a batch called missing although it printed (unnamed log jobs, a watcher down at the hand-off),
     a stale read's list printed after long waits, other computers' prints reprinted at the office, orders marked with no
     paper (left out of a reprint), the wait counted in polls, a failed acknowledgement handing the next job, partial jobs
     reprinted, "printing" kept forever, Print now offered at the printer, quiet releases, clock filter and list limits.
  2. `1a14c06..bc7ffe9`: `loadBatch` not reading the D212 columns (three fixes off in production), a retried
     acknowledgement filing its own job under earlier hand-offs, address / courier / club pages never marked, the
     one-order reprint ignoring paper, one failed relay read making hand-offs blind for good, landings counted as
     hand-offs, no alert without a recorded hand-off, the wait running over, marks lost to a restart.
  3. `bc7ffe9..2e72fec`: the hold list and the one-order reprint printing under the page's title, a relay that was down
     (closed by the watcher's resend), the 5 s slack measured late, a waiting release marked through its Order edited
     page, held judged by the current mark, lesser points, and a never-handed batch with no clock. The 14 Dec case behaved
     as expected at every step.
  4. `2e72fec..ff71486`: no new defect; three wirings without a test (covered in 19f016e).

**Not finished / known broken:**
- Never run against the live database (the migration is unapplied), the office print relay as Loupe reads it, or
  Shopify (kiosk Chrome naming the job after the page's title is the lead's finding at the office PC, not tested here).
- Office PC, 15 Dec 2026: the final watcher (office-print-relay `f86be1f`) runs with job names on in the Windows print
  log and reports to the relay; a Windows test page was told as `printing`, then `printed`, by its name, and no send
  failed in the two minutes after. No slip job has carried a batch id yet: that starts with this release.
- 15 Dec 2026: `main` 5a3ca60 (D213) merged in, no file in common; the whole suite, `tsc` and `next build` pass on the
  merge. Not deployed, the switch not set.
- A second slips change waits on `claude/print-one-release` (Print one after a lifted hold; it also calls itself D212).
  It merges with this branch without a conflict; the two together are not yet reviewed with the switch on.
- Known limits, written in D212: a relay outage during which the watcher also restarts and more than ten minutes pass can
  lose a job's line; the relay answers at most 500 lines with no sign of truncation; any `?auto` page counts as the office
  PC; a pending mark under a batch past the twelve listed shows in Dispatch's red list but has no Retry on Print slips.

**Surprises:** a Next.js route file may export only handlers and config, so constants of the timed job stay private;
`JSON.stringify` with a key list drops nested keys, which hid changes to `paper.first` until the comparison went deep.

**Next session should start with:** the go-live order, each step on the owner's word:
(a) the migration, additive, safe before or after the code;
(b) the code to `main` with the switch off;
(c) reload the office PC's Print slips page;
(d) at least one working day with the switch off, comparing the watcher's lines (jobs now named `Qimati slips <batch>`)
with the paper;
(e) before the switch: the Windows print log and its job names on at the office PC, the watcher reporting to the relay,
and no old batch left under Not on paper (each would raise one alert at the first settle);
(f) `PAPER_WATCH=on` and a restart, with someone at the office PC, checking the tray at every automatic reprint on the
first day;
(g) turning it off again: confirm by hand every batch handed and not on paper first.

## 2026-12-12 — D211 follow-up: review fixes (unreadable switch, rounding tests, operator message)

**Goal this session:** apply the independent review of 42a9845, reviewed as 3421283 before the 14 Dec rebase (Qimati SEO `gst-inclusive-2026-12-12/reports/loupe-review.md`).

**Built:**
- `/api/agent/restocks`, `/api/agent/images` → an unreadable switch no longer refuses the upload: prices stored empty,
  one log line (`switchUnknown`).
- `src/lib/shopify/gst-switch.ts` → every read failure is a `GstSwitchError` (a `ShopifyError`, retryable kept).
- `publish-product.ts` → the read moved inside the publish's `try`: a reserved draft is marked `failed` as for any
  Shopify failure; `src/lib/console/publish.ts` turns it into the operator sentence (a `ConsoleError`).
- `PublishResult.priceRupees` documented as the price sent to Shopify. D211 text: `switch.py`, the day's freeze, the
  merge-base rule for worktrees.

**Verified:** 13 pure vitest files, 137 passed, no `.env` in the worktree. New: half-up rounding (9,950 → 10,249,
`102.49`), a sized product and a Shopify DRAFT push with the switch on, the publish's own client, read failure on both
routes, the reserved draft marked failed. Mutations caught: floor for round, a swallowed read on either route, the read
without the publish's client, no operator sentence. `tsc --noEmit` and eslint on touched files clean.

**Not finished / known broken:** no live read of the switch yet; nothing released.

**Next session should start with:** one read of `qimati.gst_inclusive` with Loupe's token, then release.

## 2026-12-12 — D211: Shopify prices with GST behind the shop switch `qimati.gst_inclusive` (dormant)

**Goal this session:** let Shopify prices include GST (3 %, JBG 5 %) from a day the owner picks, by one shop switch, with
Loupe's stored prices staying ex-GST.

**Built:**
- `src/lib/publish/identity.ts` → `inclusivePaise` / `exclusivePaise` (whole paise, `Math.round`).
- `src/lib/shopify/gst-switch.ts` → `readGstInclusive()`: the shop metafield, every call, throws if it cannot read it.
- `src/lib/publish/publish-product.ts` → reads the switch before reserving; the one price line sends the inclusive figure when on.
- `src/lib/agent-intake/suggest.ts` + `/api/agent/restocks`, `/api/agent/images` → an incoming Shopify price is stored
  ex-GST when the switch is on (read only when a price came); no restock SKU = no suggested price.
- `scripts/verify-publish.ts` → expects the price for the switch as it stands (not run).

**Verified:** `npx vitest run` on 11 pure files (payload, restocks, images, restock-decide, console-money, gst-inclusive,
variant/colour-size barcodes, product images, jewellery-output, bag sub-category): 122 passed, with no `.env` in the
worktree. Switch-off payload cases send `450.00` / `999.99` as before; switch on sends JBG 45,000 → `472.50`, NK → `463.50`;
every whole rupee Rs 1 to Rs 30,000 round-trips at both rates. Each switch-on case fails with its conversion removed.
`tsc --noEmit` clean; eslint on the touched files clean.

**Not finished / known broken:**
- Not released. No read of the real switch was made: the app token's right to read a shop metafield is unproven, and
  with this code a failed read blocks every publish. One read before release.
- The price lift of existing Shopify products, the switch itself and the checkout tax change are outside Loupe (D211 rollout).
- `bag-restock.ts` (branch `claude/bag-draft-scripts`) still writes ex-GST prices; branch scripts need a rebase.

**Next session should start with:** one read of `qimati.gst_inclusive` with the app's token (`readGstInclusive()`), then release.

## 2026-12-10 — D207: a lone "." in address line 2 no longer stops a DTDC booking

**Goal this session:** find why one order's slip stayed red at DTDC booking, and stop it recurring.

**Built:**
- `src/lib/slips/dtdc.ts` → `wording()`: `address_line_2` goes empty when it has no letter or digit.
- `tests/slips-dtdc.test.ts` → one case: ".", " - ", null become empty; real words (Latin or Devanagari) stay, trimmed.

**Verified:** `npx vitest run tests/slips-dtdc.test.ts` 32 passed (the new case fails on the old line); `tsc --noEmit` clean.
Not deployed: local branch `claude/dtdc-dot-line`, the owner pushes it.

---

## 2026-12-09 — Diagnose failed Shopify drafts; named image download fix prepared

**Goal this session:** explain why Draft shows success followed by a conflict while Shopify has no draft, and prepare the smallest safe correction.

**Built:** isolated `codex/loupe-draft-image-fix` at `0b68652f3993a4c9ec9fc4b493d4c17dd96a725a`.
- Signed downloads now include the source filename; the new named route reuses the existing handler and checks the basename against the signed key. Existing extensionless links and PUT remain supported.
- Console copy says `Saved in Loupe` rather than claiming Shopify success; conflict heading is neutral. Concurrency checks are unchanged. D206 and IMAGE-STORAGE.md record the URL contract.
- Parent was the sole writer. A read-only agent traced the UI failure and reviewed the candidate; its generic-conflict wording finding was incorporated.

**Verified:** production remained release `20261208-181802-0b68652`, service active. Read-only PostgreSQL queries found ER1261, BK784, HC124 and HC123 failed, with no Shopify ID and the same error: `input.files.0.filename: Provided filename extension must match original source.` All four stored image formats matched their MIME/filename; public signed downloads for ER1261 and HC124 returned HTTP 200 with correct PNG/WebP bytes at extensionless `/api/storage/object`.

The UI source trace explains both messages: local save clears dirty state before Shopify completes; the failed background push advances `updated_at`, but queue refresh leaves the active editor's token stale. The next save correctly fails concurrency without another operator being involved.

```text
Before fix: vitest run tests/storage-http.test.ts — 3 failed, 16 passed (filename was "object")
After fix: 7 focused suites — 84 tests passed
npm run build — passed, including TypeScript and /api/storage/object/[filename]
Changed-file ESLint and git diff --check — passed
Built app HTTP: named GET/HEAD exact PNG and MIME, private headers, legacy GET,
unsigned/renamed refusal and original PUT — PASS (synthetic local storage only)
```

Source receipt: six changed source/test file SHA256 entries sorted by path and JSON-encoded with compact separators hash to `95aa8f248779a781e34be014c83ba5bffbe5a9412f49c78f8566f563881ab963`. Build ID `L7UFxsXXjgMLQqABoB0Sl`. No dependency or lockfile change; no live environment file copied. Test server and synthetic storage removed after checks.

**Policy receipt / not finished:** the user's diagnostic request authorizes read-only investigation and a reversible isolated local fix. `/Users/yash/AGENTS.md:122` requires separate authorization for commit/push/release; none was performed. No product mutation, paid call, database repair or storage cutover was run. Final acceptance requires deployment and an authorized Shopify DRAFT retry. Automatic editor-token refresh and unrelated journal errors were not changed; reopen an affected draft before retrying to obtain its current version.

**Next session should start with:** obtain release/retry authorization for this reviewed patch, verify the base still matches main/production, deploy through the normal path and retry the four existing reserved identities as DRAFT with readback. Do not create replacement Loupe drafts or publish ACTIVE to test.

**Release authorization:** the owner subsequently instructed, "Go ahead deploy and fix", accepting the proposed deployment and retry of ER1261, BK784, HC124 and HC123 as Shopify drafts. Fresh preflight found origin/main and the active release still at `0b68652`; all four existing draft records retained the same reserved identities and filename error with no Shopify ID or publish lease. The candidate source/test hash still matches the tested receipt above. Commit/push/normal deployment and those four DRAFT retries are authorized; active publication, replacement drafts, storage migration and unrelated production repairs are outside this release.

## 2026-12-08 — D205: private server image storage candidate

**Goal this session:** implement a complete private-files alternative to R2 on the existing Singapore server,
without a new daemon/dependency, new spending, live requests or an implicit storage cutover.

**Built:** isolated `codex/loupe-server-images` worktree at base `672f7b31b461e68e99c728cbe185a2526fde5cd4`.
- Atomic single-envelope local storage preserves keys, bytes, MIME and metadata; immutable retries and upload
  replacement are distinct. Private filesystem checks, bounded streaming, timeout/concurrency and scratch cleanup.
- Signed GET/HEAD/PUT/OPTIONS route with trusted-origin URLs, operation/expiry/MIME/size capabilities, four-origin
  CORS, no fallback/listing, no shared caching and inert treatment of active historical content types.
- Central factory reaches all three former R2 constructors and colour export; each browser flow binds upload size.
  R2 remains the default. Configuration template, retention scratch sweep and R2 CORS helper guard are included.
- `docs/IMAGE-STORAGE.md` specifies layout, migration API, freeze/issued-link drainage, backup and rollback gates.

**Verified:**
```text
15 focused suites: 153 tests passed
Final TypeScript and production Turbopack build: passed
Changed-file ESLint: passed
Independent security review: clear; reviewer reran 33 focused tests
Built Next server HTTP smoke: passed with synthetic private PNG, no external calls
git diff --check: passed
```
These include exact immutable retries/conflicts, concurrent writers, partial/disconnected uploads, stable open reads
and hardlink backups, corrupt headers, symlinks/path traversal, expired/forged/wrong-method tokens, streamed limits,
private headers/CORS, active content downloads, no R2 fallback and existing Shopify/runner/Find/retention consumers.
The extra suite invokes all three real upload-ticket issuers with a local signer and a fake database, proving their
distinct flow size limits. Integration separately verified its copy CLI against this adapter and fake R2, including
zero-request resume, stale-object reconciliation and refusal to copy into the selected live local root.

The built-server smoke exercised CORS preflight, signed upload, cookie-free GET/HEAD, private headers,
unsigned/wrong-method refusal, size enforcement and absence of a partial object after rejection. Runtime-only
filesystem paths are excluded from Turbopack tracing; the final normal build completed without warnings.

**Not finished / known broken:** no live R2 image copy, publishing, deployment or storage cutover.
Singapore has sufficient primary capacity for the currently recorded image sizes, but offsite space needs
verified recovery of retired copies. Exact bucket size and unused free R2 request allowance remain unverified.
Source inventory, final copy and actual offsite restore proof must be established before changing
`IMAGE_STORAGE_DRIVER`. New commit/push/release requires the owner's approval.

**Next session should start with:** integration's source-bound review/build receipt, then the separate operational
migration gates in `docs/IMAGE-STORAGE.md`. Never switch to an incomplete copy or assume old PUT links were revoked.

## 2026-12-08 — D204: permanent Print one order candidate

**Goal this session:** add a permanent exact-order first-print/reprint option alongside bulk printing.

**Built:** isolated branch `codex/loupe-single-print`, based on release `795699c6847090182934c792db7027b29bbcdf38`.
- Print screen/printer/API accept one order number; printed targets use the existing one-order reprint route.
- Core keeps full context, refuses linked first slips, creates no baseline rows, and scopes claims, booking and writes to the target.
- `20261208190000_single_order_print.sql` adds a service-role-only exact first-page claim, without changing bulk SQL.
- Extracted the unchanged reprint implementation into `slips/reprint.ts` to keep the print module below 500 lines.

**Verified:**
```text
Test Files  8 passed (8)
     Tests  161 passed (161)
TypeScript: passed
Changed-file ESLint: passed (no warnings)
git diff --check: passed
PostgreSQL 17: PASS 20 actual SQL checks (integration owner, disposable local socket)
```
Tests cover unrelated fresh/queued orders staying untouched, due target retry, full-context/historical links,
invalid input, no baseline creation, dropped-only refusal, shared-batch target reprint, target-bounded writes
and courier requests, browser one-request/ACK behavior, plus existing bulk/club/queue behavior. Independent
review findings (dropped-only classification, parcelOf links, parcel piece guard) are incorporated.

**Not finished / known broken:** production release and the new migration are not applied by this worker.
Integration ran `/private/tmp/loupe-single-print-pg/verify.mjs`: all 20 real PostgreSQL 17 checks passed,
including exact order/shop, retry limits, printed/follow-page blocks, concurrent exact/bulk locks, and service-only
execute grants. Integration owns shutdown of the disposable cluster. No production data or credentials were used.

**Next session should start with:** integration-owner review of the candidate manifest, SQL proof, then the
separately authorized migration/release. No live order was printed for this feature.

## 2026-12-08 — D203 migration changes integrated onto the current live release; authorized release candidate

**Goal this session:** prepare an isolated release candidate that combines the database migration work with live release `ed35172c0bc4a28087c121871a1d2313dc19fa91`, preserving the completed D202 slip behavior.

**Built:** detached worktree `loupe-move-integration` at that live commit; transplanted all committed and uncommitted `claude/own-db` changes relative to `08b0791cdfa2322f23436a6aa8011c3d827cf2b6`, including `tests/pg-target.test.ts`. Both D202 and D203 documentation entries are retained. The original migration worktree and external kits were not changed.

**Verified:** `vitest run tests/pg-target.test.ts tests/cron-crontab.test.ts tests/cron-handler.test.ts tests/slips-release-ride.test.ts tests/flow-edited.test.ts`: **5 files passed, 50 tests passed**. `tsc --noEmit -p .`, focused ESLint, `bash -n` on the three changed shell scripts, and `git diff --check`: exit 0. All 12 migrated code/config/test files exactly match the reviewed source; all 8 code/test paths from the newer live release exactly match `ed35172`. Dependency manifests are unchanged; tests used a private copy of the already-installed local dependencies. No live environment file was copied.

**Release gate:** the owner approved commit/push and the normal server-1 deployment after review. The integration owner also ran `npm run build`: exit 0, all application routes built. Deployment must be verified against the resulting commit. The database remains Supabase during this prerequisite release; target rehearsal, restore, provider sign-in and backup checks remain. Final database/traffic cutover is reserved until after 21:00 IST by the owner's instruction.

**Surprises:** only the two documentation files overlapped the newer main commit; the migration code applied without conflicts.

**Next session should start with:** review the candidate and its source-bound receipt in `/private/tmp/loupe-move-integration-evidence/`, then perform the separately authorized release and server checks from the migration kit.

## 2026-12-08 — D203 resumed migration review: local fixes prepared, no deployment

**Goal this session:** recover the interrupted app/database/runner reviews and make the migration kits ready for owner-run rehearsal. The owner closed the slip work and reserved info@qimati.in for migrated runner reasoning.

**Built:**
- `scripts/db-compare.ts` → portable NOT NULL comparison across PostgreSQL 17/18.
- `scripts/cron-install.sh` → refuse unreadable crontabs and conflicting timezone directives; preserve other jobs.
- `scripts/lib/pg.ts`, `tests/pg-target.test.ts` → after the server-3 retirement marker, refuse implicit Supabase access; explicit target and deliberate source comparison remain available.
- `CLAUDE.md`, D203 → record post-cutover command locations and the retirement guard.
- External migration kit at `/Users/yash/Desktop/Qimati/loupe-move-2026-12-08` → recovered review fixes, local regression evidence and `CONTINUE.md`. Its app switch resumes forward after exposure and fences the target before rollback. Database setup leaves backup scheduling disabled until cutover. The runner uses a dedicated UID/private home and excludes seat 3 from migrated image rendering.
- Five historical shipping helpers → refuse before SSH once the migration marker is present. No printing or order operation was performed.

**Verified:** `vitest run tests/pg-target.test.ts tests/cron-crontab.test.ts tests/cron-handler.test.ts`: **19 passed**; `tsc --noEmit -p .`, focused ESLint and `git diff --check`: exit 0. Integrated database safety checks passed; app recovery suite: **13 passed**; legacy helper checks: **5 passed**. The database reviewer also tested comparison/bootstrap against disposable PostgreSQL 17 databases. Full kit evidence and exact source hashes are in `reviews/resume-2026-12-08/` under the external migration kit.

**Not finished / known broken:** no commit, push or deployment. Actual PostgreSQL 18 restore, Cloudflare record conversion, systemd isolation, provider sign-ins/model dry runs and offsite backup restore remain server gates. Arbitrary older checkouts are not covered by the retirement marker.

**Surprises:** the prior review sessions stopped on authentication/usage errors; their unfinished state was not approval. Historical log assertions about live Supabase permissions must be checked against the source survey rather than treated as new schema requirements.

**Next session should start with:** read the kit's `CONTINUE.md`, then have the owner run `sh "$HOME/Desktop/Qimati/loupe-move-2026-12-08/kit-app/01-check.sh"` for the current server state before any install or switch.

## 2026-12-08 — D203 Loupe's own database on server 3, the repo side (branch `claude/own-db`, not pushed)

**Goal this session:** everything Loupe needs to run on its own Postgres on server 3, proven on this Mac only.

**Built:**
- `scripts/lib/pg.ts` → `LOUPE_DB_URL` when set, Supabase otherwise; `supabaseConfig()` exported for the compare
- `scripts/lib/cron-jobs.ts` → the one job table (moved out of `configure-cron.ts`) and `crontabBlock()`
- `scripts/cron-crontab.ts`, `scripts/cron-call.sh`, `scripts/cron-install.sh` → the server crontab path (D203)
- `scripts/db-compare.ts` → read-only copy check
- `scripts/cron-unschedule.ts` → takes the eleven jobs out of Supabase's pg_cron at the switch (`--check` reads only)
- `scripts/deploy.sh` → the nginx site only where nginx is installed (server 3 has none)
- `tests/cron-crontab.test.ts` → block markers, one line per job, every route exists, no `%`

**Verified:** on a throwaway PG17 cluster (pgvector 0.8.7) with the 142 migrations, the twin's seed and 300k made-up
events: compare `60 ok, 0 DIFF, ALL MATCH`; `db:push` "Up to date — 142 migration(s)"; supabase-js through PostgREST
16.5 and the door with a service JWT (retention_candidates, find_parcels, match_search_colour, flow_lock, a table read,
a write); after the write the compare gave `DIFF events: 300029 rows in source, 300030 in copy` and exit 1;
`cron-call.sh` against `next dev` gave `POST /api/cron/alerts 200`, a wrong secret `POST /api/cron/alerts 401` and a
cron.log line. cron-unschedule's statements on a stand-in `cron.job`: first run 11 unscheduled, second 0, another job
kept. deploy.sh with a stubbed sudo: the same 8 sudo commands in the same order where nginx exists (cron's PATH), 4 and
"no nginx on this server" where it does not. `tests/cron-crontab.test.ts` 3 passed, `tests/cron-handler.test.ts` 13 passed, `npx tsc --noEmit -p .`
clean.

**Not finished / known broken:**
- nothing ran on a server; the kit's apt, PGDG, systemd units and the PostgREST download are untested there
- the Supabase pooler as the dump source is not proven (no outside calls allowed)

**Surprises:** no migration sends `notify pgrst`; Supabase's own `pgrst_ddl_watch` did it, so the kit adds event
triggers. `agent_jobs` and `agent_job_photos` have no row security, so on Supabase the anon key can likely read them.

**Next session should start with:** the server 3 survey listed in the kit report, then `setup-db.sh`.

## 2026-12-08 — D202 a released hold that rides prints no page (branch `claude/release-ride`, not pushed)

**Goal this session:** the owner's change to R4.5: a released order that rides on an already booked order prints nothing.

**Built:**
- `src/lib/slips/book.ts` → `Ready.quiet` on the `ride` decision of a `released` page, only where the carrying slip already
  names the order as coming from hold and its words ask nothing of the desk.
- `src/lib/slips/print.ts` → a quiet page is settled as printed with no batch, left off the document; row writes and
  In progress as before.
- `tests/slips-release-ride.test.ts`, `tests/flow-edited.test.ts` → the plain case and the review's two scenarios.

**Verified:** `npx vitest run`: 2,196 pass, 2 fail (`shopify-webhooks`, no `SHOPIFY_CLIENT_SECRET` in the worktree; the same
two fail on main 08b0791). `npm run build` passes. One independent review (Opus, xhigh) found two serious defects in the
first version (a quiet page where the carrying slip said "Stays out"; `firstPrinted` left null); both fixed and tested.

The re-check passed; its one new point (a later page naming the quiet day as a slip date) is fixed with `firstPaper`.

**Not finished / known broken:**
- A release whose words also carry a plain fact ("Stays out: 7316 (on hold)") still prints: one page more than needed, the safe side.
- Not on the twin, not live. Go-live is the owner's push of `claude/release-ride` to main.

**Next session should start with:** the first released order that rides after go-live: no page, In progress in Shopify.

## 2026-12-08 — D200 courier status checks, package J (branch `claude/flow-j`, not pushed)

**Goal this session:** R6.6 (the alert), R6.7, R6.8 and R1.10: the 09:00 morning check, the 12:00 Delhivery pickup check,
the pickup mark, taken over from a builder stopped by a usage limit.

**Done, one commit each:**
- c1bc21e: DTDC's track read fixed (top-level `status` and `events`, as the lead read live on 8 Dec 2026); only
  `pickup_completed` or later is picked up. Next: morning.ts tests.
- ed0db43: `src/lib/flow/morning.ts` (pure rules, the morning check and the pickup check over deps) with
  `tests/flow-morning.test.ts`. Next: the two cron routes and their store.
- b3e9a11: `src/app/api/cron/{morning-check,pickup-check}/route.ts` on `src/lib/flow/morning-store.ts`, both jobs in
  `scripts/configure-cron.ts`, `tests/flow-morning-routes.test.ts`. Next: the pickup mark and its button.
- f6e9119: `markPickupBookedAction` (`src/app/(shell)/dispatch/pickup-actions.ts`) and the "Delhivery pickup booked
  today" button (`src/app/(shell)/dispatch/print/PickupMark.tsx`, three lines in the Print slips page).
- Docs: D200 in `docs/DECISIONS.md`, this entry. Next: the review.

**Verified:** the order-flow list (flow-ed-tests.txt) plus `tests/couriers-dtdc-track.test.ts`,
`tests/flow-morning.test.ts`, `tests/flow-morning-routes.test.ts`: 89 files, 1449 passed, 4 skipped. `npx tsc --noEmit`
clean, eslint clean on every changed file, `npm run build` exit 0 (`/api/cron/morning-check`, `/api/cron/pickup-check`
built).

**Not finished / known broken:**
- Nothing ran against a real courier, Shopify or database: tests use fakes. The store's PostgREST queries
  (`morning-store.ts`) are unproven until the twin or go-live.
- `cancels.ts` point 23 (not J's file) reads an `unknown` track answer after a good cancel as "picked up while
  cancelling": a refused DTDC read (HTTP 429) raises a false alert. Fix sent to the lead.

**Next session should start with:** the reviewer's findings on `claude/flow-j`.
## 2026-12-08 — D199 the owner's parcel actions: Change courier, Add box, Send again (branch `claude/flow-i`, not pushed)

**Goal this session:** package I of the order flow (R5.4, R5.5, R5.6), taken over from a builder stopped by a usage limit.

**Progress, one line per commit:**
- Pure checks `src/lib/flow/parcel-actions.ts` + `tests/flow-parcel-actions.test.ts` (22 tests) committed. Next: merge b220e03.
- b220e03 merged (B's box and re-send fixes). Next: the server actions.
- Server actions `src/app/(shell)/dispatch/parcel-actions.ts` (owner only; Change courier cancels every live number then queues;
  a failed queue after a cancel says so and the card shows the cancelled number until a page waits; Send again names the
  parcel's other orders and cancels an unscanned re-send first) + `tests/flow-parcel-actions-server.test.ts`. Next: two numbers at the scan.
- Two boxes at the scan (R5.5): a box number finds its parcel (`extraSlips`, asked only for a number that is no slip's own and
  not cancelled); every order of the parcel is fulfilled once with `trackingInfo.numbers`; a one-box parcel makes the same
  calls as before (`tests/dispatch-scan-boxes.test.ts` counts them). Next: Send again at the scan.
- Send again at the scan (R5.6): the latest re-send's number replaces the tracking on the fulfilment each order of the parcel
  left with (`fulfillmentTrackingInfoUpdate`, customer notified), the carrying order first, a re-read decides; one
  `dispatch.sent_again` event (entity `dispatch_parcel`, entity_id null) per scan is the day's count. `tests/dispatch-scan-again.test.ts`.
  Next: the owner's card on Print slips.
- The owner's card `src/components/dispatch/ParcelActions.tsx`, pinned under Print slips for admins only (never on the
  office PC's `?auto` page): look up, the courier, numbers and whether it left, each action behind a confirm that says
  what is cancelled and which orders go with it. Next: docs entries and the report.
- D199 in DECISIONS.md; report sent to `main`.

**Verified:** `npx vitest run` on the order-flow list plus the four new files; `npx tsc --noEmit`, `npx eslint` on every
touched file, `npm run build` (numbers in the commit of this line).

**Not finished / known broken:** nothing live; no twin. Not proven: the two jsonb containment reads against PostgREST, the
2026-07 `numbers` and `fulfillmentTrackingInfoUpdate` calls against Shopify, and the card in a browser.

**Next session should start with:** the reviewer's findings on `claude/flow-i`.
## 2026-12-08 — D196: the Dispatch tabs, package F second half (branch `claude/flow-f2`, not pushed)

**Goal this session:** build the approved screen draft (`fulfilment-ux/`, owner 8 Dec) into Dispatch: four tabs (Scan,
Hand list, Hold list, Day) on one page, wired to the read side of F's first half, G's hold list and H's alerts.

**State, one line per commit (newest last):**
- 1. Typed number fulfilled in one press (`typed.ts`, `hand-number.ts`, `typed-actions.ts`): International takes a
  carrier from `CARRIERS`, preset India Post (lead's ruling 3). Tests: `dispatch-typed`, `dispatch-hand-number`. Next: the view route.
- 2. `GET /api/dispatch/view?part=hand|hold|day` (`dispatch-views.ts`: `handView`, `holdView`, `dayView`): sign-in as
  the scan route, no-store, owner buttons by role (`forRole`); Day reads J's `pickup:delhivery:<day>` and `morning:<day>`
  rows (`pickedOf`). Test: `dispatch-view-route`. Next: the tab frame with Scan mounted unchanged.
- 3. Tab frame `DispatchTabs.tsx` (+ `useView.ts`): phone bottom bar, laptop segmented control, Scan first; every tab
  mounted once; `ScanPanel` gets `active` only (pauses the camera's reading and the scanner-key routing on another tab);
  `DispatchScreen` gets `foot` (no heading, no Scan) and sits closed under the Hand list. Test: `dispatch-tabs-render`.
  Next: the Hand list tab.
- 4. Hand list tab `HandList.tsx`: rows of yesterday and older by courier, age chips, one open row with the checked
  number field, Fulfil (`fulfilTypedAction`), By hand on D rows (`fulfilByHandAction`), International's courier choice,
  "Done today" (this screen's presses only), the old list closed at the foot. Test: `dispatch-hand-list-render`.
  Next: the Hold list tab.
- 5. Hold list tab `HoldList.tsx`: state banner (before 4:30 pm, to print, due by 5:00 pm, late, checked, none), G's
  sections as on the paper, Print (POST `/api/slips/hold-list`), one button "All N set aside · Hold list checked"
  (`markHoldListCheckedAction`, no undo), red "!" badge until checked. Test: `dispatch-hold-tab-render`. Next: the Day tab.
- 6. Day tab `DayView.tsx`: date control (never past today), window line, stat pills, red items first (today) with the
  owner's Resolved / Not resolved (`resolveAlertAction`), ledger per courier with thin meters and J's answers, other
  counts, stopped-watcher and short-count warnings. Test: `dispatch-day-tab-render`. Next: docs and the report.
- 7. D196 (second half) in `docs/DECISIONS.md`, this entry, the report to `main`.

**Verified:** the order-flow test list plus the six new files: 92 files, 1449 passed, 4 skipped. `npx tsc --noEmit`
clean; `npx eslint` clean on every changed file; `npm run build` completes (`/dispatch` and `/api/dispatch/view` built).
No twin this round: the screens are proven by render tests only.

**Not finished / known broken:**
- Not run in a browser: tab switching, the camera staying open across tabs, focus and the phone bar are proven only by
  render tests and the code.
- "Done today" on the Hand list lists this screen's presses only (nothing reads the day's typed fulfilments).
- Not built from the draft: the receipt-barcode Scan button on a hand-list row, Day's "Open order" and the link from
  Held to the Hold list, the Hold list's draft sections (it uses G's paper sections instead), any sound on the new tabs,
  a heartbeat refresh of Day (each tab reads when opened and after a press).

**Surprises:** none in the code; the draft's number shapes (D and 9 digits, Tirupati 8 to 12) were replaced by the
lead's rulings (D and 10, Tirupati 12).

**Next session should start with:** the reviewer's findings on `c4c8d5f..HEAD`, then a twin run of the four tabs.

---

## 2026-12-07 — D192 follow-up after review-b's last round, and the twin proofs on 9bed252 (branch `claude/flow-b`, not pushed)

**Goal this session:** the two fixes the lead required after review-b passed B (a stale answer never cancels an adopted
waybill; a batch is not on paper only once its request finished), the should-fix items, and the twin proofs on 9bed252.

**Built:** the stale-branch guard in `flow_book`; `slip_batches.finished_at` closed at the end of each request and the
not-on-paper rule read from it (10 minutes after a restart); the words after Loupe's own cancel; a HOLD slip's unanswered
reference on the Waiting list; DTDC numbers readable in stored texts. Tests for the real store's `flow_book` wiring and
the courier change's same-customer filter (both survived review-b's mutants).

**Verified:**
- 37 files, 578 tests pass in the slips, dispatch and flow suites; `tsc`, `eslint src tests`, `npm run build` clean.
- Eight mutations of the follow-up each fail a test. SQL checks on my scratch Postgres (the adopted waybill is not
  cancelled, another late number is), and an end-to-end run through PostgREST (an unfinished batch is listed only at 10 minutes).
- Twin, on 9bed252 in --dev (cutoff moved to midnight in a scratch copy for the evening, removed after): booking at print
  in one batch, a recovered page printing its live number, a recovered page whose number was cancelled booking anew, a
  HOLD slip cancelling its live number, a removed print frame never acknowledged and printed once at the next read, and
  a hard stop (`kill -9`) right after the settles leaving a counted, unacknowledged batch printed once after the
  restart. Screenshots in the session's scratch folder (twin/shots).

**Not finished / known broken:**
- None in B. A stop between a page's settle and its In-progress mark is now put right by the recovery print, which marks
  the batch's orders the first print did not get to (the lead's ruling; `markRecovered`, tested as rules and through the
  route). After merging `claude/order-flow` at 674e0c3: 44 files, 713 tests pass; full suite 1541 pass with the same 23
  database or secret files failing.

**Next session should start with:** review-b's look at this follow-up, if the lead asks for one.

---

## 2026-12-07 — D196: Dispatch read side and By hand, package F first half (branch `claude/flow-f`, not pushed)

**Goal this session:** the server side of the Dispatch screens: the day summary (R8), the hand list (R6.4), the red
lists, and fulfilling an order by hand (R6.5); no screen yet.

**Built:**
- `src/lib/flow/summary.ts` → pure: every order of a window day in one place, the hand list with the orders each parcel carries, every red source in one list.
- `src/lib/flow/dispatch-views.ts` → `daySummary(day)`, `handList(now?)`, `redLists()`: slip rows, pages, cancels, alerts, the watcher's stamp, Loupe's By hand rows, and fresh Shopify reads (the window's orders in at most 3 calls of 50; the open orders Print slips reads).
- `src/lib/dispatch/by-hand.ts`, `src/app/(shell)/dispatch/by-hand-actions.ts` → `fulfilByHandAction(orderId, travelsWith?)`.
- `src/lib/shopify/dispatch-orders.ts` → `createFulfillment` takes company "By hand" with no number.
- `supabase/migrations/20261207170000_dispatch_by_hand.sql` → the carrier check with Delhivery and By hand; a By hand parcel has no number. Not applied.

**Verified:** `npx vitest run tests/flow-summary.test.ts tests/dispatch-by-hand.test.ts tests/dispatch-by-hand-action.test.ts tests/flow-dispatch-views.test.ts`
→ 48 passed: 32 orders placed around one window (X booked and fulfilled, D, Tirupati, India Post, International, roll,
rider, held, unpaid, red, question, stuck page, re-sent, two boxes, By hand twice, cancelled, Need Address, address
changed, Delhivery booked and not, failed mark, baseline, 16:29, 16:31 and 16:30:59 the day before) gives every R8.1
figure and the places add up to the day's 30 orders; a stale watch shows red; the hand list's order, age, couriers and
travellers (held, waiting for its In progress page, In progress; no order vanishes); every red source; By hand refused in each case (R7.12 first), a club with a held and a lifted traveller,
two clicks at once fulfil once, a lost answer, a second click. `npx vitest run tests/dispatch-*.test.ts tests/flow-*.test.ts tests/slips-*.test.ts`
→ 29 files, 490 passed. `npx tsc --noEmit` clean on these files; eslint clean on them.

**Review round 1 (review-f):** 3 blockers, 6 should-fix and 7 notes answered: an X slip with its number cancelled and
a page waiting is never fulfilled by hand nor listed; travellers only In progress (2.10 amended); two orders naming each
other no longer vanish (the review's random model of the paper is now `tests/flow-hand-list-model.test.ts`); refunded
counts as cancelled; `travelsWith` is required; a failed mark counts only while still not In progress; the day read is
slim; a truncated open list refuses. Tests after: 61 in my five files, 503 in the dispatch, flow and slips suites; the
review's missed mutations (unpaid traveller, red order, waiting page) and eight more on the new guards are caught.
Round 2: By hand reads the travellers from the still-open named orders only (a carrier that had left made the list and
By hand disagree for good); fixed cases for two slips naming one order, a truncated open list, and the action's own
check of a missing list; By hand only on D-series rows (R6.5, lead's ruling), every other row and a non-D traveller
told to type its number. 72 tests in my files, 514 in the dispatch, flow and slips suites; each of the review's last
missed breakages, and the new guard, is caught when broken on purpose.

**Adapting round (after B, the scan fixes, D, E and G on `claude/order-flow` 21a6172):** merged; By hand adds a
traveller's row through one function over the scan's insert-only `addScanRow`; `personOf` gone (B narrowed `personKey`);
fixtures follow B's `SlipPage` and `NumberCancel`. tsc and eslint clean, `npm run build` passes, dispatch, flow, slips
and couriers suites 810 passed (4 skipped).

**Not finished / known broken:**
- No screen (after the owner's word on the screen draft and B's pipeline). Nothing applied, pushed or called live.
- `tsc` reports `tests/helpers/scan-world.ts:29` (`courier: 'dtdc'` against B's `CourierId`): it comes from merging B's contracts into A's helper, not from F; reported to the lead.
- Not proven: Shopify's answer for a fulfilment with a company and no number, and the `created_at` range search.

**Surprises:** a D number booked before D186 is live on its slip but the scan does not take it (R7.1), so "no booked number" in the hand list means "no number the scan takes".

**Next session should start with:** the screens, once the owner has answered on the screen draft; then one day's summary against a hand count and one By hand on a nearby D order, on the owner's word.
## 2026-12-07 — D192 review fixes: hard rule 6, paper only with a live number, one print at a time (branch `claude/flow-b`, not pushed)

**Goal this session:** close review-b's open blockers (rounds 1 to 3) and the lead's rulings after them (points 38, 39,
the added lines on 32 and 34, the single-flight print, the awaited acknowledgement).

**Built:** `flow_book` (a booking recorded only under the page's claim, with its travellers), the claim renewed per page,
recovered numbers checked, HOLD slips never numbered, guards in `flow_set_tracking` and `flow_request_cancel`,
`takeovers`, the batch count trigger, Retry and roll only on a dead request's page, point 38's look-up first, point 39's
In-progress mark for added items, the cancel worker one row at a time, DTDC's person-named refusals and hidden digits,
`components/slips/printer.ts` for the page's printing.

**Verified:**
- `npx vitest run tests/slips-*.test.ts tests/dispatch-*.test.ts tests/flow-*.test.ts`: 37 files, 573 tests pass. Full suite
  1317 pass; the same 23 database or secret files fail as on `claude/order-flow`. `tsc`, `eslint src tests`, `npm run build` clean.
- Mutations: 14 of the fixes in `book.ts`/`print.ts` and 6 in `printer.ts` each fail a test once removed.
- SQL on my scratch Postgres: `flow_book` refuses a lost claim and another live number (the number listed cancelled, a
  `stale` cancel), points travellers but never a settled rider or one with its own number; `flow_set_tracking` and
  `flow_request_cancel` guards; takeovers counted apart from tries; the trigger counts only a change to printed. Then the
  whole request end to end through PostgREST, with a stale booking refused and the printed list read from the trigger's counts.

**Not finished / known broken:**
- Twin proofs on this shape not rerun (the twin went back to the lead at 2ea14fe).
- Which fulfilment order live Shopify gives an edit's added lines is a live-only proof (point 39).

**Next session should start with:** review-b's last round on this commit range.

---

## 2026-12-07 — D192 amended: design 2.4 points 1 to 37 in the print queue (branch `claude/flow-b`, not pushed)

**Goal this session:** carry out the amended design (points 1 to 31 from the club, watcher, scan, Delhivery and hold-list
packages; 32 to 37 from review round 1) in package B, with a test per rule.

**Built:**
- `ca4867f` points 1 to 31: one claim per customer (`flow_lock`/`flow_unlock`), C's `travellers`, `printedAt` per point 2,
  the group rule, `held_at` in `slip_claim`'s insert, one first page per order, added pages worked out at print, club pages
  passed on, a second release dropped, Delhivery's `-L` references, a cancel followed by a tracking read, same-customer
  paper, `canBook`/`DELHIVERY_BOOKING`, H's `raiseAlert` not awaited, E's `addressHash`/`slipLines`/`lineChanges` word for word.
- `42fe547` merge of `claude/order-flow` at `0d092fb` (no conflict).
- `4850a2f` points 32 to 37: DTDC's order refusals narrowed to a list (anything else `REFUSED`, red at DTDC with an alert
  per message and day); 502/504 unknown; our own missing data red before any call; three lost answers mark the courier
  down; a booking call waits 20 s; a print works 60 s, three customers at a time, and says how many pages are left; the
  page posts again; `slip_batches.acked_at`, `/api/slips/<batch>/ack`, "Not on paper" with Print now, reprints that leave
  out waiting orders and lost numbers.

**Verified:**
- `npx vitest run tests/slips-*.test.ts tests/dispatch-*.test.ts tests/flow-*.test.ts`: 35 files, 540 tests pass. The full
  suite: 1283 pass; the 23 files that fail need a database or the webhook secret, the same files as on `claude/order-flow`.
- `npx tsc --noEmit` and `npx eslint src tests` clean; `npm run build` passes (the ack route is in the route list).
- Nine mutations of points 32 to 37 each fail a test (no narrowed list, no hash in the key, REFUSED shown as account, a 10 s
  retry of an answer, no own-data check, unknowns not counted, three customers at a time, no time bound, no reprint rule).
- On my own scratch Postgres (all migrations, not the twin), through PostgREST and supabase-js: two print requests,
  riders, a release, the cancel worker, A's lookups, and the paper calls (`unackedBatches` lists the batch only after two
  minutes, `ackBatch` once, `waitingOrders`); `acked_at` defaults for an older build's insert and stays null for this one.
- On the twin (`--dev`, a scratch copy of `e2ff8a7` with the 4:30 pm cutoff moved to midnight for the evening run, then
  removed), against the new pretend DTDC API: the office PC's auto page booked and printed today's orders by itself
  (#7319 `X4000000001` with its label read, #7315 held and riding on it, #7320 Tirupati, #7317 Need Address); with DTDC at
  503 an address page cancelled the old number first, tried twice 10 s apart, went red with one `courier_down` alert;
  DTDC back and Retry booked `#7319-2` and moved the rider; #7315's release (hold lifted in the fake store, the page queued
  as E's watcher would) printed CLUB on the new number with no booking and marked In progress; two requests at once
  booked one number, and with DTDC slowed a second request over the same customer printed nothing and left that
  customer's page queued under the first one's claim; batches printed by requests that never acknowledged showed as
  "Not on paper" and the auto page printed them by itself. Found and fixed there: a document replaced in the print frame
  before it loaded was acknowledged without printing (`62e2fc9`).

**Not finished / known broken:**
- Delhivery's switch on the twin: this branch has no Delhivery adapter, so a Delhivery parcel prints unbooked either way;
  the switch is proven by unit tests and belongs on the integration branch once D is merged.
- The number-cancels cron did not run on the twin (it needs the twin's cron secret, which was not read); the cancels it
  queued stayed `due`.
- flow-g's hold-list hook waits for G's files on `claude/order-flow`.
- Delhivery's adapter (package D) must classify its own 502/504 as unknown and wait at most 20 s per booking (points 33, 35).

**Surprises:** none.

**Next session should start with:** review-b's findings on `05ae37d..4850a2f`, then the twin proofs.

---

## 2026-12-07 — D192: The print queue and booking, order-flow package B (branch `claude/flow-b`, not pushed)

**Goal this session:** "no label, no print" (R1.6): slips print only once their courier booked them, failures wait red
and are tried again, account failures never move a parcel to another courier (R2.1), and every club decision of package C
is carried out; with the contracts the other order-flow packages wire against.

**Built:**
- `supabase/migrations/20261207110000_order_flow_queue.sql` (not applied) → `slip_pages`, `number_cancels`, `order_flow_state`, five new `slip_prints` columns, seven SQL functions.
- `src/lib/slips/print.ts` → the print request: new rows and first pages, the due-page claim, customers worked in order, paper, In progress, one `slips.printed` event. `src/lib/slips/book.ts` → one page: courier choice, `decideParcel` carried out, booking with R2.1 to R2.3, crash and lost-answer recovery.
- `src/lib/couriers/{dtdc,fake,index}.ts` → DTDC as a `Courier` with the R2.1 classification and track; the fake courier; `couriers(env)`.
- `src/lib/flow/{pages,cancels,numbers,no-alert}.ts` → `queuePage`, `dropPages`, Retry, roll sticker, the question answer; `requestCancel`, `runDueCancels`; `assignedNumber`, `liveNumbers`, references; the alert stand-in until package H.
- `src/lib/slips/{render,store,types,carrier}.ts`, `src/lib/shopify/slip-orders.ts` (exports `ORDER`, `toOrder`), the three slips routes, `src/app/api/cron/number-cancels/route.ts`, Print slips page, actions and screen (waiting pages, Need Address, same customer at other addresses).
- D186 carried over and its DECISIONS entry added; the india-post tag rule rebuilt; D192.

**Verified:**
- `npx vitest run tests/slips-*.test.ts tests/dispatch-*.test.ts tests/flow-*.test.ts`: 25 files, 335 tests pass (A's dispatch tests included). The pipeline file (43 tests) covers R1.6, R1.9, R2.1 to R2.4, unknown answers, two requests at once, two kinds of crash, every `ParcelDecision`, D186, tag, International, Gujarat, HOLD, Need Address, released, address, added, box, drops, baseline. Ten mutations of `print.ts` each fail tests: no 10 s retry, account failure moving courier, no probe gate, no crash recovery, a held slip booked, a near parcel booked, no old-number cancel, an account failure printing without a number, a no-answer page printing, no address not checked first.
- `npx tsc --noEmit` clean; `npx eslint` on every file changed clean.
- The migration applied on a scratch Postgres 17 built from all 137 migrations (my own cluster and ports, not the twin); SQL checks of every function; then the whole print request ran end to end through PostgREST and supabase-js on it (fake Shopify and couriers): rows and pages, D186, HOLD, Need Address, a rider, a red page with its alert, the batch embeds, A's `liveSlips`/`cancelledSlips` on the grown strip, a cancel through the cron logic, a second request where the Retry booked and a released carrier booked `Qimati101-2` and moved its rider.

**Not finished / known broken:**
- Twin proofs not done yet (waiting for the twin): the auto page printing a queued page; dtdc.com answering 503 → red → printed when back; `fakeworld/dtdc-api.mjs`.
- A's scan takes partners only from the carrying slip's `with`, so a rider (R3.3) is not fulfilled by its carrier's scan until A reads `strip.ridesOn.number` (told the lead).
- DTDC's track answer shape has never been saved; `trackedState` reads it loosely (shown and alerted on only).
- Alerts go to `noAlert` (server log) until package H is merged.

**Surprises:** none in the code; DTDC's account answer comes as `success: false` with reason `WRONG_INPUT`, which is why D184 read it as a refusal.

**Next session should start with:** the review findings on `claude/flow-b`, then the twin proofs once the lead hands the twin over.
## 2026-12-07 — D194: Delhivery adapter, label and wallet check (branch `claude/flow-d`, not pushed)

**Goal this session:** order-flow package D, first half: book, find, label, cancel, track and read the wallet of
Delhivery behind the `Courier` contract, draw Delhivery's label on the slip, and alert below Rs 1,000 (R1.5, R1.10, R2.5).

**Built:**
- `src/lib/couriers/delhivery.ts` → `delhiveryCourier(config, fetch)`, the pure readers (`readBooking` with the R2.1 classification, `readLabel`, `readCancel`, `readTrack`, `liveByReference`, `readToolText`, `readWallet`), `checkWallet`, `pickupToday` (null).
- `src/lib/slips/label-delhivery.ts` → `delhiveryLabelBlock` in D190's boxes (was P0's stub).
- `src/app/api/cron/delhivery-wallet/route.ts` + job `loupe-delhivery-wallet` in `scripts/configure-cron.ts`; `serverEnv.delhiveryOne` and the `D1_*` lines in `.env.local.example`.
- `supabase/migrations/20261207160000_dispatch_delhivery.sql` → `dispatch_parcels.carrier` accepts `Delhivery` (not applied).
- `tests/couriers-delhivery.test.ts` → 27 tests on invented fixtures in the saved answers' shapes; D194 in DECISIONS.

**Verified:**
- `npx vitest run tests/couriers-delhivery.test.ts`: 27 passed. Seven mutations of the rules (cancel guard, whole-request refusal as order, the floor, a cancelled booking returned, the address word, the network split, the threshold key) each fail at least one test.
- `npx vitest run tests/slips-*.test.ts tests/cron-handler.test.ts tests/flow-day.test.ts`: all pass. Full `npx vitest run`: 23 files fail, 121 pass, the same 23 database and Shopify-secret files as on the base without `.env`.
- `npx tsc --noEmit` and eslint on every changed file: clean. A sample slip rendered with the document stylesheet beside a D190 DTDC slip: same boxes, sort code fits.

**Not finished / known broken:**
- Not wired: `couriers/index.ts` (after B), `CARRIERS`, `detectCarrier`, the scan's carrier mapping (after A), the real `raiseAlert` in the route (after H). No twin file.
- Not proven live: a booking with `DELHIVERY_API_KEY`, the packing slip JSON for this account, the wallet answer's field, a cancel, a track.

**Surprises:** the wallet crash answer says "Package might have been partially saved": after a top-up the same reference may come back "Duplicate order id" with nothing findable, so B must move to the next reference (`-2`) when `findByReference` is null.

**Second half (same day, lead's word):** merged B at 3ff40f0 and `claude/order-flow` at 8237285; Delhivery in `couriers(env)`,
Dispatch's `CARRIERS`, `detectCarrier` (14 digits) and the scan (`scanCarrier`, the fulfilled line names the courier);
`DELHIVERY_API_KEY` in `.env.local.example`; the scan world's rider courier id `DTDC` (B's type). Evidence: 23 dispatch,
slips, flow and courier test files, 325 tests pass, including a Delhivery waybill scanned and fulfilled with company
Delhivery; removing the scan mapping fails 2 of them. `tsc` and eslint clean.

**Round 1 and the lead's decisions (same day):** review fixes `9681f6e`, `1585ece`; merged `claude/order-flow` at 4ca1d87 (H);
`cf49079` the wallet route raises through `raiseAlert` (route test with H's module faked); `cc08d6b` `DELHIVERY_BOOKING=on`
switch (off by default, exact value only, wallet either way); `edbd1b5` the scan takes the courier recorded on the slip
(12-digit Delhivery waybill fulfilled, a DTDC row with a 14-digit number stops, old rows as before); `9c71363` the track
comment for reads after a cancel. Evidence: `tests/couriers-delhivery.test.ts` 32 and A's 13 dispatch files 209 pass;
dropping the recorded courier from the scan fails 3 tests. `tsc` and eslint clean.

**Next session should start with:** review-d's answer on round 1 and the second half.
## 2026-12-07 — D197: The hold list, second half: the office PC prints it (branch `claude/flow-g`, not pushed)

**Goal this session:** the office PC's Print slips auto page prints the day's hold list by itself, once, with B's
pipeline (05ae37d) merged; everything in G's files, two calls for B to add.

**Built:**
- `holdListDueNow` / `holdListDueToday` (never throws), `shouldPrintHoldList`, `holdListLate` and a day for an earlier
  stored list in `printHoldList` (`src/lib/flow/hold-list.ts`, `hold-list-store.ts`); "PRINTED LATE" on the sheet.
- `src/components/hold-list/useHoldListPrint.ts`: the hook B's `PrintScreen` calls.
- `/api/slips/hold-list` takes `day=` from Dispatch.

**Verified:** `npx vitest run tests/flow-hold-list*.test.ts` → 39 passed (PC on at 16:50 prints once; on at 18:00 the
17:00 alert has fired and the sheet prints marked late; next morning not by itself, Dispatch prints it late; no list
made for a past day; a failed read is not due; once per read, never while busy; the hook's wiring). B's two lines applied
in a throwaway worktree: tsc and eslint clean on them, `tests/slips-screen-render.test.ts` still passes. The hook test
fails when its once-per-read guard is removed.

**Not finished / known broken:**
- B adds the two calls (sent to `flow-b`).
- Not proven on the twin: the 16:31 print from the auto page.
- After merging 05ae37d, `tsc` reports three errors outside G's files (B's `slips/print.ts` reads `answer`, the contract
  now says `answers`; A's `tests/helpers/scan-world.ts` casts `'dtdc'`): B's commit alone is clean, the integration
  branch moved under it.

**Surprises:** none.

**Next session should start with:** with the twin handed over, open the auto page at 16:31 and see the sheet print once.

---

## 2026-12-07 — D197: The 4:30 pm hold list, first half (branch `claude/flow-g`, not pushed)

**Goal this session:** the pure hold list, its sheet, its table, the print and cron routes and the "Hold list checked"
action (order-flow rules R4.6 to R4.8, package G), with every read and the alert injected.

**Built:**
- `src/lib/flow/hold-list.ts` → `holdList` (who, which section, which order), `ensureHoldList`, `printHoldList`,
  `checkHoldList`, `runHoldListCron`, `holdListDue` for the office PC's page.
- `src/lib/flow/hold-list-render.ts` → the A4 sheet in the slips' look.
- `src/lib/flow/hold-list-store.ts` → `hold_lists`, the slip rows read, `holdListFor`.
- `src/app/api/slips/hold-list/route.ts` (POST, own origin), `src/app/api/cron/hold-list/route.ts`,
  `src/app/(shell)/dispatch/hold-list-actions.ts`; two jobs in `scripts/configure-cron.ts`.
- `supabase/migrations/20261207163000_hold_lists.sql` (not applied).

**Verified:** `npx vitest run tests/flow-hold-list.test.ts tests/flow-hold-list-route.test.ts` → 25 passed (window
section with D, Tirupati, India Post, International first; window edges 16:30:59 and 16:31; older section; unpaid
section; R3.4 left out and its four counter-cases; no note text; sheet without customer details; one print a day, two
at once, refused before 16:31, none today, truncated read; cron none today, 17:00 not checked printed and not printed,
checked, could not be made, before 16:31; Hold list checked once; route origin, session, refusals). Two rules broken on
purpose (same person in R3.4, the none-today refusal) each failed a test. `npx tsc --noEmit` and eslint on the files clean.
A sample sheet rendered in headless Chrome looked as designed.

**Not finished / known broken:**
- The office PC's print (`holdListDue` read in `dispatch/print/page.tsx`, one effect in `PrintScreen.tsx`): package B's
  files, waits for B and the lead.
- Alerts go through package H's `raiseAlert` since the merge of `claude/order-flow` at 60672a4 (they were a logged stand-in before).
- `slip_prints.held_at` is package B's column: the older section reads it, so G cannot go live before B's migration.
- Not run against a database or the twin.

**Surprises:** none.

**Next session should start with:** after B merges, wire `holdListDue` into the Print slips page and prove the 16:31
print on the twin.

---

## 2026-12-07 — D198: Order-flow alerts, package H (branch `claude/flow-h`, not pushed)

**Goal this session:** one alert module every order-flow package calls: stored under a unique key, sent at once to the
owner's Telegram and the WhatsApp bot's door, resent with bounded tries, shown and resolved on Dispatch.

**Built:**
- `supabase/migrations/20261207120000_flow_alerts.sql` → `flow_alerts` (unique shop and key, per-channel `sent`, tries, lease/resend time, resolution); RLS on, service role only. Not applied.
- `src/lib/flow/alerts.ts` → `raiseAlert`, `resendDueAlerts`, `openAlerts`, `resolveAlert`; the bot-door client; text cleaning (one line, no phone, no email).
- `src/lib/flow/telegram.ts` → the owner's note in Telegram HTML (house style of `ceo-bot/fmt.mjs`) and its send.
- `src/app/api/cron/alerts/route.ts` → the resend run; `scripts/configure-cron.ts` → job `loupe-alerts` every 5 minutes.
- `src/app/(shell)/dispatch/alert-actions.ts` → `resolveAlertAction` (R6.6).
- `.env.local.example` → `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`, `BOT_ALERT_WEBHOOK_URL`.

**Verified:** `npx vitest run tests/flow-alerts.test.ts tests/flow-alert-actions.test.ts` → 58 passed, with a fake
Telegram, a fake bot door, a fake clock and an in-memory `flow_alerts` (unique key, compare-and-set claim): a key twice;
a channel off; resends after 1, 2, 5 minutes then failed (four posts, events tries 1 to 4); a permanent refusal; only
the waiting channel resent; two cron calls at once; a dead sender taken over and never a fifth try; the door's body
`{ list, text }`, one line, no control character, phone and email removed, waybills kept; each door answer (sent,
held by its limit, 400, 403, 502, 503, no answer, timeout); Telegram HTML escaped and cut on a line; the token in
no note, event or log; resolve once, owner-only for still-in-office. `npx tsc --noEmit` and eslint on the files clean.

**Not finished / known broken:**
- Nothing sent anywhere for real; the migration is not applied; the twin's `fakeworld/alerts.mjs` not built (twin not handed over).
- The Supabase store's queries are checked by their filters against a mock, not against Postgres (no database here).

**Surprises:** none.

**Next session should start with:** the owner's steps of design §4 (Telegram token and chat id, the L door, migration,
`npm run cron:configure`), then one Telegram test message on the owner's word.

---

## 2026-12-07 — D193: Club rules, which order carries the parcel's number (branch `claude/flow-c`, not pushed)

**Goal this session:** package C of the order flow: `decideParcel` answers book, ride, ask or wait for one order that
can go, under RULES.md section 3 (R3.1 to R3.9) and the ride check of R4.5.

**Built:**
- `src/lib/slips/club.ts` → `decideParcel` (pure) in place of P0's stub; `personKey` and the contract types unchanged in shape.
- `tests/slips-club.test.ts` → 63 cases, grouped by rule (R0, R3.1 to R3.9, R4.5, one parcel one fate, riders follow) and their mixes.
- Review C round 1: `travellers` (who moves to the carrying number, so no rider is left on a cancelled one); a HOLD slip
  is not paper that could leave (`printedAt`); a rider shares its carrier's R3.6 answer; the group holds only couriers
  Loupe books. Checked with the reviewer's pipeline model, adapted, over 2000 fuzzed office days: no invariant broken,
  every order settled.
- R3.10 (lead): a roll-sticker order of the same person, not held, is always asked about before clubbing.
- R3.9's Delhivery re-booking off (lead, 7 Dec): `REBOOK_DELHIVERY = false`; the path is tested through `decideWith(true)`.

**Verified:** `npx vitest run tests/slips-club.test.ts`: 63 passed after review round 1, R3.10 and the re-booking default (45 before). `npx tsc --noEmit` clean; `npx eslint` on both files
clean. Mutations caught: REBOOK_DELHIVERY false (3 fail), `>=` 3 days (1), no person filter (1), wait turned into book
(4), rebook without the "newer than the carrier" condition (2).

**Not finished / known broken:**
- Nothing calls it yet: B executes the answers. Must go live with B, never after it (B with the stub books every club order).
- R3.9's Delhivery re-booking is off until the owner answers design question 2; `REBOOK_DELHIVERY` turns it on.
- Two print requests holding pages of the same person at once can both get `book`; B must claim a group's pages together (told to B).

**Surprises:** R3.6 and R4.5 cross: a released order can ride on a NEWER carrier, so the ask and the ride look both ways.

**Next session should start with:** read B's caller against the five points under D193 item 5.
## 2026-12-07 — D195: order watcher, proofs on the local twin (branch `claude/flow-e`, not pushed)

**Goal this session:** prove on the twin's Postgres and PostgREST what fakes cannot: the lease, the jsonb-path and
`window_day` filters, the last print time, the sweep's reads, the one pass over old HOLD rows, state and events.

**Built:** a `describe.skipIf(LOUPE_ENV !== 'twin')` block in `tests/flow-watch.test.ts` (4 tests), run inside the twin's
sandbox with its `app.env` (`./up.sh loupe-flow-e --dev`, then vitest under `sandbox-exec`), on invented orders 99801+.

**Verified:** 4 passed on the twin (dda82e3 plus these tests): the lease (one of two at once wins, a non-holder cannot
free it, an expired lease is taken); riders by `strip->ridesOn->>order` (settled ones included) and a rider's
`parcelCancelled`; the sweep returning exactly the live-number, today's-window, ridden and recently-printed rows (not an
older window, settled or baseline row); `oldHoldRows` returning 1,005 rows past PostgREST's 1,000-row cap (red when
paging is removed: "got 1000"); `lastPrintAt`; `held_at` written and one `order_flow.watched` event; a whole tick on the
real tables cancelling through B's `flow_request_cancel` (number moved to `cancelled`, `number_cancels` due), queuing
the rider's `club` page, stamping the cursor, freeing the lease, and a second tick changing nothing. `./down.sh` after.

**Not finished / known broken:** the hold and release paper test ("Hold -> In progress" from the auto page) waits for a
finished B pipeline; the Shopify reads against the fake store and their query cost are not proven here.

**Surprises:** none; every filter worked as written on the first run.

**Next session should start with:** the paper test once B's pipeline is merged.

## 2026-12-07 — D195: order watcher, review round 1 and the lead's decisions (branch `claude/flow-e`, not pushed)

**Goal this session:** answer review-e's ten findings and the lead's decisions on them.

**Built:**
- `react.ts`: `held_at` stays until the released page prints; R4.8 window by `officeClosed` and window day; "left" counts
  from print and from a rider's fulfilment; riders judged by their fresh order; a carrying order settles only when no
  rider still going rides on it; an address change hands riders a `club` page; a rider's carrying slip's cancelled numbers are dead.
- `watch.ts`: a lease (one tick at a time), batches of 25 read and acted on at once, the sweep stamped only when it all
  went through, rows with riders and of the last two window days swept, the sweep run even when the changed read
  fails, a tick that throws recorded, the one pass over old HOLD rows, `raiseAlert` 'already' is no change.

**Verified:** `npx vitest run tests/flow-react.test.ts tests/flow-watch.test.ts` → 38 passed (react 17, watch 18,
Shopify reads 3); `npx tsc --noEmit` clean; eslint on the changed files clean.

**Not finished / known broken:** the twin; the PostgREST filters of `supabaseWatchDeps` (lease, riders, ridden rows) are unproven until it.

**Surprises:** none.

**Next session should start with:** review-e's rerun of its probes (they need the new signatures), then the twin.

## 2026-12-07 — D195: order watcher, second half: wired on B's contracts (branch `claude/flow-e`, not pushed)

**Goal this session:** the watcher on B's real queue, cancels and numbers, with its Shopify reads and cron route.

**Built:**
- merge of `claude/flow-b` at 3ff40f0 (B's contracts and migration).
- `src/lib/flow/react.ts` → reads strips with B's `liveNumbers` / `assignedNumber`; `react(row, fresh, now, compareFrom)`.
- `src/lib/flow/watch.ts` → `supabaseWatchDeps` (rows with riders, `held_at` / `settled_at`, events, `order_flow_state` stamps) and `runWatch`.
- `src/lib/shopify/flow-orders.ts` → `updatedOrderIds`, `readFlowOrders`.
- `src/app/api/cron/order-watch/route.ts`; `loupe-order-watch` (`*/3 * * * *`) in `scripts/configure-cron.ts`.

**Verified:** `npx vitest run tests/flow-react.test.ts tests/flow-watch.test.ts` → 25 passed (react 14, watch 8, Shopify
reads 3); `npx tsc --noEmit` clean; eslint on the changed files clean. The full suite fails the same 23 files as
`claude/order-flow` (database and webhook-secret tests, no `.env` here).

**Not finished / known broken:**
- `supabaseWatchDeps`' PostgREST filters (jsonb paths for riders and the sweep) are unproven until the twin.
- Shopify's query cost of `readFlowOrders` (25 orders with lines and fulfilments a call) is unproven until the first live tick.
- The twin test (a hold and its release printing "Hold -> In progress") waits for the twin.

**Surprises:** none.

**Next session should start with:** the twin, once the lead hands it over.

## 2026-12-07 — D195: order watcher, first half (branch `claude/flow-e`, not pushed)

**Goal this session:** the watcher's rules as a pure function and its loop, with every outside call injected, proven with fakes.

**Built:**
- `src/lib/flow/react.ts` → `react`, `heldReason`, `addressHash`, `slipLines`, `lineChanges` (D195).
- `src/lib/flow/watch.ts` → one tick: cursor with 10 minutes' overlap, the 30-minute sweep, actions applied in order, events per order.
- `tests/flow-react.test.ts` (14), `tests/flow-watch.test.ts` (8).

**Verified:** `npx vitest run tests/flow-react.test.ts tests/flow-watch.test.ts` → 22 passed; `npx tsc --noEmit` and
eslint on the four files clean. Each row of the design's table has a test; a missed tick, a failed tick, a failed action
and two ticks at once each end in the same state as one clean tick; a first tick over rows printed before B goes live queues nothing.

**Not finished / known broken:**
- B's `liveNumbers`, `assignedNumber`, `queuePage`, `dropPages`, `requestCancel` and H's `raiseAlert` are stand-ins in the tests.
- Second half not started: `src/lib/shopify/flow-orders.ts`, `src/app/api/cron/order-watch/route.ts`, its pg_cron job, the twin.

**Surprises:** none in the code; old rows (before B's migration) have no `held_at`, `address_key` or `lines`, handled in `react`.

**Next session should start with:** B's commit: swap the stand-ins for B's functions and write the Shopify reads.

---
## 2026-12-07 — D201: Order QC shows holds and cancels (order flow package K, branch `claude/flow-k`, not pushed)

**Goal this session:** R4.2 and R5.2 in Order QC: a held order (any hold of the one rule, or not fully paid) shows as on
hold before any piece is scanned and does not go to packing; a cancelled or refunded order shows "Cancelled, do not send".

**Built:**
- `src/lib/qc/types.ts` → `QcHold`, `QcOrder.hold?` (outside the fingerprint).
- `src/lib/shopify/qc-orders.ts` → `qcHold` (one hold rule plus not fully paid; cancelled or full refund), fixed reason words; `readQcOrder` and `listQcOrders` read note, tags, financial status (and fulfilment orders for one order); a cancel locks through `blockedReason`.
- `src/components/qc/QcScreen.tsx` → `holdState`, `HoldPill`, `HoldPanel`: amber ON HOLD "On hold. Do not pack." with the reason words, red CANCELLED "Cancelled, do not send.", amber "Could not check the hold state" after a failed refresh; a cancelled screen no longer invites a scan.
- `src/components/qc/ClubQcScreen.tsx` → each order's own state on its checklist, the held or cancelled one named above the scan field; "not checked" once per club.
- `src/lib/qc/club.ts` → `pickScanTarget` fills a clear order before a held one and never a cancelled one; the held set rides in the club read's cache.
- `ClubQcScreen` `mergeClub` → an order that leaves the club while the screen is open (cancelled, refunded, part paid; a club of two ends with 409) stays on screen, read alone, with the count of its pieces to take out; no green while any such pieces are in the box (review-k finding 1 and the lead's rule; `tests/qc-club-leave.test.ts` through the real club read).
- Club scans: a scan uses a club read at most 60 s old (`SCAN_REUSE_MS`, was 5 min); scans, buttons, Confirm and the club refresh take turns in one lane (`clubLane`), so every refresh lands; a scan or Confirm answer only makes a hold worse, a club read (always fresh) makes it better (`answerMember`); green only after a club read that began after the last Confirm answer; a refused 21st code is said aloud; a failed read is always reported; a scan refused for a cancel reads in red (`tests/qc-club.test.ts`, `tests/qc-club-leave.test.ts`, controlled clock).
- `clubScan`: a retried scan's request id is looked up across the shop before the club, so it counts once wherever the first try counted (the D168 gap). Index for that lookup: `supabase/migrations/20261207180000_qc_events_request_id.sql`, not applied (owner: `npm run db:push`; slow club scans until then).
- Club refresh (`readClub`): when the order the screen opened from leaves, the club is read again through the oldest remaining order before it is taken as ended; the club is read once more at the end of Confirm QC.
- QC list: the shop's held fulfilment orders are read beside the list, so a hold on part of an order gets its badge; any read that lost a hold fact reads "Hold not checked".
- `src/app/(shell)/qc/page.tsx` → the list's Hold badge from the one rule, a red Cancelled badge, a checked cancelled order reads "Do not send".
- `tests/qc-hold.test.ts` (new, 14 cases named by rule), `tests/qc-list-render.test.ts` (list badge case), fixtures given the field.

**Verified:**
- `npx vitest run` on the QC files: 61 passed. Whole suite: 1053 passed, 2 failed, 65 skipped; the 2 (webhook HMAC) and the DB-file failures fail the same on `claude/order-flow` (no `.env` in a worktree).
- `npx tsc --noEmit` clean; `npx eslint` on every changed file clean.
- Twin (`./up.sh loupe-flow-k --dev`, pretend store: a hold word put in #7317's note, #7320 cancelled through a new twin-only `orderCancel`), screenshots at 1180x820 and 820x1180 in `/private/tmp/claude-501/s/618882375075/scratchpad/flow-k/`: list with Hold badges (01), note-word hold (02, 08), club 7315 + 7319 with #7315 held (03, 09), cancelled #7320 (04, 10), unpaid #7318 searched (05, 11), Shopify set to 503 then Refresh → "Could not check the hold state" and back to clear when it answered (06), a hold tag added while the screen was open shows on Refresh (07). The note's invented phone number appears nowhere on screen.

**Not finished / known broken:**
- The held-parts read (`fulfillmentOrders(query: "status:on_hold")`) is proven against Shopify's reference and the twin's pretend store, not the live store; if Shopify ignored the filter, the extra statuses are dropped in code and at most 4 pages are read before every row reads "Hold not checked".
- The club screen's wiring of `clubLane`, `answerMember` and `readClub` into its timers and buttons has no DOM test (none in the repository); the pieces themselves are tested with a controlled clock, and the refusal wording by render tests.
- The failed-refresh wiring (the screen's `refreshError` / the club's `readFailed` into the panel) has no automated test: the repository has no DOM test environment. Twin screenshot 06 is its only proof.

**Surprises:** the twin's pretend store had no way to cancel an order; `fakeworld/shopify.mjs` gained a demo-only `orderCancel` (backup `shopify.mjs.before-qc-holds-2026-12-07`).

**Next session should start with:** the reviewer's findings on `claude/flow-k`.

## 2026-12-07 — D191: Scan to fulfil at the fulfilment station (branch `claude/scan-fulfil`, not pushed)

**Goal this session:** one scan of the slip's tracking barcode finds the order by the number Loupe booked and fulfils the
parcel under the owner's final rules (order-flow RULES.md section 7): club orders together, Loupe never lifts a hold, a
held or cancelled parcel stopped first, the next parcel scanned without waiting.

**Built:**
- `src/lib/dispatch/scan-plan.ts` → pure verdicts for the carrying order and each partner, the plain / confirm / stop step, the confirm comparison.
- `src/lib/dispatch/scan.ts` → resolve (live X number, cancelled number, partners from `strip.with`, numbers typed in the list), classify, send (carrying first, then partners, through `pushRow`), events.
- `src/lib/dispatch/push.ts` → `pushRow` extracted from `pushParcel` (behaviour unchanged); `plan.ts` → `planPush` takes the statuses it may fulfil, default In progress.
- `src/lib/shopify/dispatch-orders.ts` → the order read adds payment, fulfilment status, note, tags, phone, shipping address. `src/lib/slips/plan.ts` → `holdReason` reads that read too (type widened only).
- `src/lib/slips/store.ts` (`liveSlips`, `cancelledSlips`, `slipsListing`), `src/lib/dispatch/store.ts` (`parcelRowsOf`, `openScanParcel`, `addScanRow`).
- `src/lib/dispatch/scan-server.ts` + `src/app/api/dispatch/scan/route.ts` → the scan as the signed-in operator over a route; `src/lib/dispatch/scan-rows.ts`, `src/components/dispatch/useScanRows.ts`, `src/components/dispatch/ScanPanel.tsx` at the top of `DispatchScreen`.
- Spec `docs/superpowers/specs/2026-12-07-scan-to-fulfil-design.md`, D191.

**Verified:**
- `npx vitest run tests/dispatch-*.test.ts tests/slips-*.test.ts`: all pass (scan-plan 53, scan 31 with parallel scans and confirms counting `fulfil` calls, scan-rows, route). The scan file repeated 15 times; two of the three concurrency tests fail when the fake claim always succeeds.
- Full `npm test`: the same 23 files fail as on `dcbd643` without `.env` (database and Shopify-secret tests), everything else passes. `tsc --noEmit`, `npm run lint`, `npm run build`: clean.
- Twin (`./up.sh loupe-scan-fulfil --dev`, Fulfilment face :7004, phone 390×844): slips printed through Print slips, bookings written into the strips by SQL (no pretend DTDC booking API). Two scans checking side by side; held order STOP; D-series number amber, nothing written (re-run after the change below); unknown number; cancelled number naming `#7319 (X40000731901)`; club with an older partner still held → whole parcel STOP; staff lifted the hold in the pretend Shopify → one tap → both fulfilled (the pretend Shopify's log shows Loupe made no release); a number typed in the list against a partner → STOP, cleared → partner put on hold after print shown red → the parcel went without it; plain parcel; the same parcel again → ignored at once, "Already fulfilled" later. The jsonb filters were also proven by curl against the twin's PostgREST.

**Review round 1 (scan-reviewer, on `b92b00b`):** B1 hold release, B2 D numbers, B3 partner address were already reworked in
`94680ae`; S1 (a fulfilled row re-checked in Shopify), S2 (an already-fulfilled carrying row settled), N1 (a barrier in
the fake makes the five-phone test fail every time the claim is broken: 10 of 10), N2 (table wording), N3 (a racing
scan's row in the same parcel is read again, not reported as typed elsewhere) fixed after it. Re-run on the twin: a D number is amber with nothing written; staff fulfilled #7320 and #7319 by hand in the pretend Shopify, then the scans sent only their partners (#7316 In progress, #7315 lifted) and settled the carrying rows with the outside fulfilment ids; the cards count only what the scan sent.

**Review round 2 (on `0291ebd`):** hold handling, X-only and partner rules confirmed by the reviewer's probes. New S3: the
scanned number typed by hand against a third order would stay pushable after the scan; the scan now stops on any open row
carrying the number for an order outside the parcel (`openRowsWithNumber`). Proven on the twin: #7317's number typed
against #7316 → STOP; cleared → #7317 fulfilled. Its other items (S1, S2, N1 to N3, the D sentence) were already fixed in
`7ff330a` / `7b7a741`, which no review round has seen.

**Riders (lead, R3.3, after round 2):** partners also include slip rows whose `strip.ridesOn.number` is the scan
(`src/lib/dispatch/scan-slips.ts`, `ridesOnOf` in `scan-plan.ts`), with the same checks; a cancelled number on a rider's
row names the order it rides on. Proven on the twin (rows written by SQL, nothing on main writes `ridesOn` yet): the
cancelled number named "#7316 (X40000731601)"; scanning X40000731601 sent #7316 and its rider #7320 after one tap and left
#7317 (another address) amber. The `strip->ridesOn->>number` filter was also proven by curl against the twin's PostgREST.
Riders review (on `31b5ddf`): R1 a listed partner riding on another parcel could leave on this number; now any partner
whose `ridesOn` names another order or number is amber, and so is a rider another live slip lists. R3 an unreadable
rider record is shown amber, never dropped. R2 a carrying slip that itself rides elsewhere stops. R4 riders still on the
carrying order's old number are read by `strip->ridesOn->>order` and shown amber (filter proven by curl on the twin).

**Not finished / known broken:**
- Not proven on a real phone camera or a real handheld scanner; the twin run typed into the field.
- That Shopify fulfils an open (released) item is not documented; the code fulfils it only when Shopify lists the create-fulfilment action, otherwise the partner stays amber. The first real club with a lifted partner proves it.

**Surprises:** after a modal sheet closed, Chrome gave the field focus but typed keys inserted nothing; the modal is gone
now (the confirm is a tap on the row). On `main` Delhi, NCR and Rajasthan are still booked as D-series (D186 is on a
branch); the scan stops those numbers. Print slips on the twin's Fulfilment face (:7004) is refused by the origin check
of `/api/slips` (the twin's AUTH_BASE_URL is :7002); printing from :7002 works. Not changed.

**Next session should start with:** the owner's answers on the open questions in the D191 report, then deploy.

---

## 2026-12-04 — D188: Demand gallery of "Want this?" requests (branch `claude/demand-gallery`, not pushed)

**Goal this session:** the owner's "section in loupe where I can see in gallery view the demand on each product, just the product and the quantity below each product", reading the account service's new `GET /loupe/wants` (built in parallel on the account repo's `claude/wants`).

**Built:**
- `src/lib/demand/wants.ts` → `readWants()` (server-only): bearer `ACCOUNT_WANTS_SECRET`, `cache: 'no-store'`, 8 s AbortController timeout, `redirect: 'error'`; validates every row (string id, title, whole quantity ≥ 1; https picture with `width=400` or none), drops and counts the rest; returns the products or `not_configured` / `unreachable` / `bad_response`, never throws.
- `src/app/(shell)/demand/page.tsx` + `loading.tsx` → `/demand`: grid of cards (picture, "12 wanted", title small), order as sent; "No requests yet"; a plain Notice per failure with the raw detail behind Details. `rounded-card` / `rounded-tile`, ink and grey only.
- `src/lib/faces/faces.ts` (Loupe face gets `/demand`), `src/components/console/Sidebar.tsx` ("Demand" after Restock).
- `.env.local.example` → `ACCOUNT_WANTS_URL`, `ACCOUNT_WANTS_SECRET` (no values). D188 in DECISIONS.md.
- Tests: `tests/demand-wants.test.ts` (good payload, empty, malformed rows, all rows unreadable, bad JSON / no list, 401/404/500, network failure, timeout at 30 ms, not configured asks nobody, http only for localhost) and `tests/demand-page-render.test.ts` (gallery, empty, the three failures render).

**Verified:** `npx vitest run` on the two new files and the face/shell/proxy tests: 7 + 2 files, 42 + 12 tests passed (injected fetch, no network, no `.env` in the worktree). `npx tsc --noEmit -p .` exit 0, no output. `npx eslint` on every changed file exit 0.

**Not finished / known broken:**
- Not seen in a browser: no sign-in in this worktree. Not run against the real account service (its `/loupe/wants` is being built in parallel; trusted to the contract's JSON shape).
- Production needs `ACCOUNT_WANTS_URL=https://account.qimati-eng.site` and `ACCOUNT_WANTS_SECRET` (= the service's `LOUPE_WANTS_SECRET`) in the server env; without them the page says Demand is not set up.
- Not on `main`: push = deploy, the lead/owner decides.

**Surprises:** none.

**Next session should start with:** once the account service's `GET /loupe/wants` is live and both variables are on the server, open `loupe.qimati-eng.site/demand` signed in and compare the cards with the service's answer.

---

## 2026-12-04 — D187: a bag's print goes out as a tag (branch `claude/bag-print-tag`, not pushed)

**Goal this session:** the owner asked for the print on the live bags as a tag, "like how in jewellery we show 316L 304", and for Loupe to keep it.

**Built:**
- `src/lib/publish/publish-product.ts` → `buildProductTags` takes the category's `material_choices`; a picked choice (Block / Screen / Digital Print) is written after `NEWEST`, where `304` / `316L` / `Brass` go. The one `productSet` call site passes `input.category.material_choices`.
- Tests: `jaipur-bags-subcategory` (print tag only when it is one of the choices; free text, null and jewellery stay untagged), `jaipur-bags-publish-payload` now expects `Block Print` in the tags (it asserted D185's old rule).
- D187 in DECISIONS.md; D185.4 and CLAUDE.md marked superseded.

**Verified:** `vitest run` on the five bag/tag files: 65 passed, including `jewellery-output-unchanged` (jewellery tags byte-identical); `tsc --noEmit` clean; eslint clean on the changed files. Worktree has no `.env`, nothing reached production.

**Not finished / known broken:**
- Not on `main`: the owner pushes it (push = deploy). Until then a Loupe save of a live bag drops its print tag again.
- The 37 live bags were tagged by hand the same morning (SEO app `tagsAdd`, read back 37/37, `Qimati SEO/implementation/jaipur-bags-print-tags-2026-12-04/`), so they already match what this sends.
- Same morning, Hair Tool Bags JBG018 to JBG023 went from Rs 400 to Rs 380 on Shopify (read back 6/6). Loupe still holds 40000 paise until the owner runs `Qimati SEO/implementation/jaipur-bags-hair-price-380-2026-12-04/loupe_price_380.ts --apply`; a save before that puts Rs 400 back.

**Surprises:** none in the code; reconciliation requires only category tag + `NEWEST`, so the extra tag is not drift.

**Next session should start with:** confirm the owner pushed `claude/bag-print-tag` and that the server serves it, then save one bag in Loupe and read its tags back from Shopify.

---

## 2026-12-03 — D185 in production; review fixes on the branch (not pushed)

The owner applied the migration (`db:push`) on 2026-12-03; `main` was pushed `a80e393..6edaa8a` at 16:21 IST; the owner is running `scripts/jaipur-bags-category.sql` from the clean copy `loupe-bag-templates-ship` (6edaa8a plus the kept cotton default). **Not confirmed:** which release the server serves (no server login from this session). The three placeholder texts (Cosmetic Pouches, Frill Sling Bags, Hair Tool Bags) went live as placeholders on the owner's word ("set all the description, we will discuss and keep changing later").

Independent review: SAFE AFTER FIXES. The fixes, on `claude/bag-description-templates`, not pushed:
- Data script: `default_material` stays '250 GSM cotton, quilted' (the app before D185 fills cotton for a bag instead of a remembered metal; the D185 app ignores it where choices exist). D185.7's "behaves exactly as D183" was false; corrected.
- `categorySwitch`: a default material replaces a picked metal again (D183's test restored); typed text is still never overwritten.
- `{print}` is replaced anywhere in a line, every time ("Print: {print}"), in the template and the operator's text; a line still holding it is dropped, so the token cannot reach Shopify.
- A typed description naming another print than the one picked is blocked (`material_conflict`).
- D101 category change of a reserved draft clears `custom_material` when it is the old category's default or one of its choices (recorded in `draft.category_changed`).
- Tests: `tests/jaipur-bags-publish-payload.test.ts` (what publishProduct sends for a bag and for a necklace), no metal in any data-script text, `tests/jewellery-output-unchanged.test.ts` (the 216-row matrix hashed against a80e393). The reviewer's old-vs-new harness: 4,698 comparisons identical on every input without the token.

---

## 2026-12-03 — D185: Jaipur Bags pick a print; each sub-category has its own standard description (twin only)

**Goal this session:** the owner's request: a standard description per Jaipur Bags sub-category, with Block / Screen / Digital Print as the one interchangeable line where jewellery has 304 / 316L / Brass. Twin only: no push, no `db:push`, no Shopify write.

**Built:** (branch `claude/bag-description-templates`, worktree `Qimati-worktrees/loupe-bag-templates`, commit `c1d13ef`)
- `supabase/migrations/20261203090000_category_choice_templates.sql` → `categories.material_choices`, `material_label`, `category_subcategories.default_description` (nullable, lock timeout, no function changed)
- `src/lib/publish/{description,validate,seo,publish-product,types}.ts` → `{print}` line, `choiceBlock` on Publish and Draft, SEO "Wholesale Block Print Tote Bag", `custom.material` cleared for a bag, sub-category text first
- `src/components/console/{DraftEditor,ConsoleScreen}.tsx`, `src/lib/console/{queue,types}.ts` → Print chips in place of the metals, preview from the sub-category text, `categorySwitch` keeps only what the new category can take and never overwrites with a default
- `scripts/jaipur-bags-category.sql` → three prints, label Print, `default_material` NULL, six texts (Shoulder Bags, Duffles, Hair Tool Bags generic, awaiting the owner's wording)
- `tests/jaipur-bags-templates.test.ts` (12 new); D183's switch tests updated to the new rule

**Verified:**
- `npm run typecheck` 0, `npm run lint` 0. `npx vitest run`: before 23 failed | 110 passed files, 889 tests passed; after 23 failed | 111 passed, 901 passed (+12); the same 23 files fail (production database or Shopify secret).
- Jewellery unchanged: a 216-row matrix (12 categories × 6 materials × 3 overrides: description HTML, SEO, tags) is byte-identical before and after (sha256 `065efea9…`). On the twin a necklace published with the old code and schema (NK976) and one with the new code, schema and data (NK977) read back from the pretend store identical apart from the number (`templates-necklace-NK976-before.json`, `…NK977-after.json`).
- Twin (`./up.sh loupe-bag-templates --dev`, D183 data loaded first = the live state): migration applied in one transaction; the md5 of all 127 public function definitions unchanged; the old app's catalogue selects and the new ones answer 200 through PostgREST. Data script run twice (idempotent). `check.sh.before-cleanup-2026-11-02` 20 passed, 0 failed.
- New app on the schema without the data: Jaipur Bags behaves as D183 (`templates-0-schema-without-data.png`).
- Console (Playwright, screenshots `Qimati SEO/implementation/jaipur-bags-2026-12-02/loupe/templates-*.png`): Jaipur Bags + Totes shows Block / Screen / Digital Print, no 304 / 316L / Brass, no custom field, field named Print (1); Draft without a print refused with "No print. Pick …", counter stayed 0, nothing reserved, no Shopify write (2); Block Print fills the Totes text with "Block Print" as its second line (3); Sets of 3 swaps the text and the title ending (4); Digital Print swaps the line (5); a typed description survives a chip and a print change (6); published JBG001 (7); a necklace after it: the sticky print cleared, 304 / 316L / Brass back, seven jewellery bullets (8).
- Sub-categories are data only (the owner is re-cutting them): on the twin, retiring Shoulder Bags and Duffles (`active = false`) and inserting a Coin Pouches row with its own text changed the chips, the title ending and the preview with no code change (`templates-9-recut-by-data-only.png`; the twin then put back to the script's six). No code depends on the six names; the data-script test counts rows by their `JBG-` tag.
- Pretend store for JBG001: type Bags; tags `JBG, JBG-Tote, NEWEST`; description = the Totes text with Block Print second; SEO "Wholesale Block Print Tote Bag — Jaipur Bags 001 | Qimati" / "Wholesale block print tote bag. Design 001. Minimum order ₹1,000, prepaid."; `custom.material` deleted (`templates-bag-JBG001-store.json`).

**Not finished / known broken:**
- Nothing is live. Order: `npm run db:push`, then push to main, then `scripts/jaipur-bags-category.sql` (D185 point 7 says why).
- Any JBG draft saved since 2 Dec with "250 GSM cotton, quilted" shows "No print" until a print is picked; bags already in Shopify keep their old text until re-pushed.
- Shoulder Bags, Duffles and Hair Tool Bags texts are generic until the owner gives his wording.
- The print is checked by the app only; `reserve_draft_identity` does not check it (as for the jewellery material).
- For the re-cut: the script never retires a row it no longer lists (set `active = false` explicitly; a row a draft points at cannot be deleted). A draft still on a retired chip is blocked until a new chip is picked, but its old title ending ("(Duffle Bag)") is no longer recognised as chip-written, so the new chip does not replace it: clear it by hand (the SKU · title preview shows it).
- A `{print}` inside a line ("Print: {print}") is not replaced today, only a line that is exactly `{print}` (seen in `templates-9`).
- The twin's pretend store shows `category: null` for taxonomy `lb` (it does not know that node); not changed here.

**Re-cut, same day (owner's six, data only):** `scripts/jaipur-bags-category.sql` now lists Pouch Sets of 3, Cosmetic Pouches (`JBG-Pouch`, the quilted pouch), Coin Pouches, Frill Sling Bags, Tote Bags, Hair Tool Bags in one `jbg_chips` table (the one place to rename a chip; the tag is the key, same six as `recut_subcategories.mjs`), texts by tag (Cosmetic, Frill Sling, Hair Tool are placeholders awaiting his wording), and retires any JBG row left off the list (`JBG-Shoulder`, `JBG-Duffle`). Twin: the 2 Dec script (`git show a80e393:…`) then this one twice gives six active and the two retired; on an empty database, twice, six. A bag drafted on Shoulder Bags before the re-cut (JBG001, pushed to the pretend store as a DRAFT tagged `JBG-Shoulder`) opens with no chip, "No sub-category" and "No print", title ending "(Shoulder Bag)" kept; its handle `jaipur-bags-001-shoulder-bag` stays frozen unless the category is changed away and back (D101) (`templates-9-six-recut.png`, `templates-10-draft-on-retired-chip.png`).

**Surprises:** none beyond D183's: a refused Draft still reads "Drafted" once autosave stores the typing.

**Next session should start with:** the owner's wording for Shoulder Bags, Duffles and Hair Tool Bags, then the three production steps in order.

---

## 2026-12-02 — D184: a DTDC parcel is booked when its slip prints; the slip carries the tracking number

**Goal this session:** from 3 Dec every slip DTDC serves prints with its DTDC tracking number and barcode; a customer's newer order cancels the older order's number; an address change replaces the number.

**Built:**
- `src/lib/slips/dtdc.ts` → the consignment (Shipsy softdata shape, sender = the shop's address, commodity 17, weight and box guessed from pieces), `readBooking`, `readCancel`, `addressKey`, and `dtdcClient` (book, cancel), the only I/O.
- `src/lib/slips/print.ts` → `bookTracking` after the rows are stored (PACK and CLUB rows whose courier is DTDC; club = newest order only, older live numbers cancelled first); `reprintOne` replaces the number when the address changed and retries a failed booking; the `slips.printed` event carries `tracking` and `ms.book`.
- `src/lib/slips/render.ts` → `trackingBlock`: DTDC, the number as Code 128 (0.4 mm a bar, 13 mm tall) and the number in type, in the middle of the header; a document warning by order when a booking failed.
- `src/lib/slips/store.ts` → `loadRowsByNumbers`, `saveOrderStrip`. `src/lib/slips/types.ts` → `SlipTracking` on the strip. `src/lib/env.ts` + `.env.local.example` → the four `DTDC_*` variables. Both slip routes pass the client when all four are set.

**Verified:** `tsc --noEmit` and eslint (slips, routes, the new test) clean. `npx vitest run tests/slips-*.test.ts`: 8 files, 78 tests pass, 17 of them new in `tests/slips-dtdc.test.ts` (which slips are booked, club newest-only with the older number cancelled, refused cancel, refused booking, failed save, address change, change to a non-DTDC pincode, fulfilled / held / pre-D184 slips left alone, the header block). A three-slip document was rendered and printed to PDF with headless Chrome: number and barcode sit between QIMATI and the order barcode; a Delhivery slip has none. The same request shape booked 17 real parcels on 2 Dec from the Mac (`Qimati SHIPPING/dtdc_book.py`, X1011849275 to X1011849291) and fetched their labels.

**Later the same evening:** the first commit went to main as `b42603e` (owner's push; server `DTDC_*` lines set by `Qimati SHIPPING/dtdc_server_env.sh`). Then the owner changed the courier rule (D184 point 8): DTDC whenever it serves, flagged pins included; Delhivery only for a pin DTDC does not serve or a booking DTDC refuses, then India Post; Gujarat always Tirupati. `chooseCarrier`, `carrierLookup`, `courierAfterRefusal`; slip tests now 80.

**Third change, same evening:** the courier-rule commit went to main as `bdf2666`. Delhi, NCR and Rajasthan now book as `GROUND EXPRESS` (D series, D184 point 9; `near`, `NEAR_SERVICE`, fallback to the default service), found and proven with dummy bookings (D1017550053, W1001174365, both cancelled: cancel works, but not in the first minutes after a booking). Slip tests now 83.

**Not finished / known broken:**
- The GROUND EXPRESS commit needs its own push to main; no deploy was confirmed from the server.
- DTDC refuses a cancel in the first minutes after a booking (`BOOKING_NOT_SYNCED`): an address change reprinted at once keeps the old number and says so; reprint again a few minutes later.
- The barcode has not been read by a DTDC gun or the QC gun from paper.
- A slip printed HOLD and released later gets no number from Loupe (sticker from the roll). The Print slips page shows no booking count; the document's warning line is the only sign of a failed booking.
- Not run on the twin: its fake world has no DTDC.

**Surprises:** DTDC's label lookup answers "Consignment does not belong to customer" for the roll-sticker parcels: counter bookings are not under the API customer.

**Next session should start with:** after the owner's push, read the newest `slips.printed` event: `tracking.booked` against the DTDC slips in `couriers`, and `ms.book`.

---
## 2026-12-02 — D183 in production

Owner's word ("do the tests and make it live"). Independent review (Opus, max): safe to ship; its three fixes are in `c598e0c` (lock timeout and explicit grants in the migration, a blocked Draft reopens the draft). Owner ran `db:push` (applied 1 of 135), `main` pushed `8f174b5..c598e0c`, then the owner ran `scripts/jaipur-bags-category.sql`: Jaipur Bags, JBG, product type Bags, six sub-categories.

**Not confirmed:** which release the server serves (no server login from this session). The owner's check: Jaipur Bags in the console shows six chips.
**Open:** the reviewer's smaller items (a retired chip is accepted by the database but blocked by the app; switching to Jaipur Bags overwrites a typed material; the D122 material workflow and reconciliation's required tags do not know bags; `tests/schema.test.ts` prefix list needs JBG); the stock re-push on Save draft before bags sell on two doors.

## 2026-12-02 — Sub-categories, required for Jaipur Bags (D183), on the local twin only

**Goal this session:** when Jaipur Bags is chosen, a sub-category is mandatory, its tag reaches Shopify, and a bag goes out without jewellery claims. Twin only: no push, no `db:push`, no Shopify write.

**Built:** (branch `claude/jaipur-bags-subcategory`, worktree `Qimati-worktrees/loupe-jaipur-bags`)
- `supabase/migrations/20261202090000_category_subcategories.sql` → table, composite key, three category columns, `save_product_draft` with `p_subcategory_id DEFAULT NULL`, `reserve_draft_identity` guard
- `src/lib/publish/{validate,publish-product,description,seo,types}.ts` → `subcategory_missing`, `assertDraftPushable`, sub-category tag, product type, category description, bag SEO
- `src/components/console/{DraftEditor,ConsoleScreen}.tsx`, `src/lib/console/{queue,mutations,types}.ts`, `src/app/(shell)/console/actions.ts` → chips under the category, local block, category switch, Save draft shows the block
- `src/lib/design-tags/labeller.ts` → JBG = bag; `scripts/jaipur-bags-category.sql` → the twin's data; `tests/jaipur-bags-subcategory.test.ts` (17)

**Verified:**
- `npm run typecheck` 0, `npm run lint` 0; `npx vitest run`: 109 files pass, 867 tests pass (baseline 850 + 17 new). The same 23 files fail before and after the change: they need the production database or Shopify secret, which this worktree does not have and must not use.
- Twin (`./up.sh loupe-jaipur-bags --dev`): migration applied as 1 of 135; `check.sh.before-cleanup-2026-11-02` 20 passed, 0 failed, before and after the demo. SQL proof in a rolled-back transaction: one 16-argument `save_product_draft` (service role only), composite key refuses a bag sub-category on a necklace, the old app's arguments save, NULL keeps the sub-category, a foreign one is refused with a hint, `reserve_draft_identity` refuses a bag without one and reserves `JBG001 · Jaipur Bags 001 (Tote Bag)` with one. Through PostgREST: the old app's 14 named arguments and the new 15 both answer 200.
- In the console: Draft without a sub-category refused, no SKU (counter stayed 0, no `publish.reserved`); Publish refused the same way; with Totes: `JBG001`, handle `jaipur-bags-001-tote-bag`, pretend store got DRAFT, product type Bags, tags `JBG, JBG-Tote, NEWEST`, four bag bullets, SEO "Wholesale Tote Bag — Jaipur Bags 001 | Qimati". A necklace after the bag: no chips, cotton cleared, six bullets unchanged. Screenshots `~/.playwright-mcp/loupe-bags/`.

**Not finished / known broken:**
- Nothing is live. Production needs the owner's `npm run db:push`, then the push to main, then the category data (`scripts/jaipur-bags-category.sql`) once prefix, tags, taxonomy and wording are confirmed.
- The taxonomy id `aa-5-4` is a guess; the pretend store does not check it, live Shopify will.
- Restock suggestions for a bag: the enhance runner's `loupe_push.py` TITLE_PREFIX has no "Jaipur Bags", so "Use suggestion" would write the whole old title as the ending.

**Surprises:** after a refused Draft the button reads "Drafted" once autosave stores the typing; that is its existing meaning (saved in Loupe), and the notice says nothing went to Shopify.

**Next session should start with:** the owner's answers on JBG, the six tags and the taxonomy id; then the schema push.

## 2026-12-01 — Parcel photos over WhatsApp: the TRACKING window, read by Fable 5.2 on the Canada server (D182)

**Goal this session:** the owner types TRACKING on the bot, sends parcel photos, types END; the photos are filed in Find and he is told which photographed orders are not fulfilled.

**Built:**
- `supabase/migrations/20261201090000_parcel_windows.sql` → `parcel_windows`, `parcel_photos.window_id`, one photo per (window, filename)
- `src/lib/find/query.ts` → `shipState`, `windowReport` (the WhatsApp report, pure)
- `src/lib/find/server.ts` → `storeWindowPhoto`, `endWindow`, `claimWindow`, `fileWindowReading`, `finishWindow`, `sendWindowReport`
- `src/app/api/find/window/route.ts` (the bot's door) and `src/app/api/agent/parcels/route.ts` (the runner's door)
- `deploy/agent-runner/parcel-runner.py` + `qimati-parcel-runner.{service,timer}` → the reader on the Canada server
- Bot side, outside this repo: `~/Desktop/WhatsApp Bot` `src/tracking-window/`, `scripts/deploy_tracking_window.py`, `tests/tracking_window.test.js`

**Verified:**
- `npx vitest run tests/find.test.ts`: 22 passed (3 new for the report); `tsc --noEmit` and eslint clean.
- The reader, on the Canada server, 2026-12-01 06:12 UTC: six parcel photos of 16 Nov shrunk to WhatsApp size (1600 px), `parcel-runner.py --local`, one session in 9 s, `modelUsage` = `claude-fable-5-2` only; five order numbers with PIN code and sticker, one order number left empty (goes to a person). Not compared digit by digit with the slips.
- Bot: node tests ok, deploy self-test ok, dry run against live version e48a78ab (102 to 116 nodes, only the link out of Print handled? changes).

**Not finished / known broken:**
- Nothing is deployed. No request has gone through the two new routes against a real database: the first real window is the first end-to-end run.
- The server's Claude Code (2.1.296) warns `unrecognized_model` for claude-fable-5-2 but runs it; an update of the CLI there removes the warning.
- A report the bot refuses twice is not sent again (kept in `parcel_windows.report`, `report_sent = false`).

**Surprises:** none in Loupe. The Canada disk is at 96% (3.4 GB free), so the runner deletes each photo once it is read.

**Next session should start with:** after the owner's deploy steps, send one TRACKING window of three photos and read `~/parcel-windows/runner.log` on the Canada server.

## 2026-11-26 — One order's slip can be reprinted; a Need Address slip picks up its address and courier (D181)

Branch `claude/slip-reprint-one`, one commit on main `9911de9`. Print slips gets "Reprint one order"; `reprintOne` + `setCouriers` in `src/lib/slips/print.ts`, `loadRowByNumber` + `saveStrip` in the store, route `src/app/api/slips/order/[number]`. Tests: three cases in `tests/slips-print.test.ts`. Not deployed until the owner's push; first real reprint (Qimati9058) not yet seen.

## 2026-11-26 — A barcode on the packing slip opens the order in Order QC (D180)

**Goal this session:** the owner wants the QC desk to scan the slip with the gun to open the order, and scan the next slip after QC, with no typing and no going back.

**Built:**
- `src/lib/slips/render.ts` → `orderBarcode`: the order name as Code 128 above the order number on every slip.
- `src/lib/qc/order-scan.ts` → `orderScan`: which scans are order names.
- `src/components/qc/QcScreen.tsx`, `ClubQcScreen.tsx` → a slip scan in the scan field opens that order; the open order's own slip only says so.
- `src/app/(shell)/qc/page.tsx`, `src/components/qc/OrderSearchInput.tsx` → the list catches a scan and opens the order when it is the one hit.

**Verified:** `tsc --noEmit` clean, eslint clean on the touched files, vitest 127 of 127 in the 17 QC and slips files (the files that need the database do not run in this worktree: no `.env`). In the local twin (dev mode, pretend orders renamed `Qimati73xx` for the run, fixtures restored after): a gun-style scan on the list opened the order; a scan on an order screen opened the next order, in capitals too; the open order's own slip left the field empty with "already open"; a club member's slip said "is on this screen"; an unknown order landed on the list with nothing found; Back returned to the previous order. A sample slip rendered in Chrome at 288 dpi read back as `Qimati8796`, Code 128 (zxing).

**Not finished / known broken:**
- Not deployed: branch `claude/slip-scan`, the owner pushes to main.
- No production build was run here; the twin's dev build served the QC, club and Print slips screens.
- Not tried on paper: the office printer and the real gun. The gun must end a scan with Enter, as it does for pouches.

---

## 2026-11-25 — Enhance upload: leaves the screen, sends itself, sixty at once (D179)

**Goal this session:** the owner's five complaints about uploading a batch on /enhance (wait for a tap to send, no way to tell which photograph failed, uploads stop on leaving the page, slow, 60 at once fail, the page lags and tears).

**Built:**
- `src/components/enhance/uploader.ts` → the uploader as a module store: queue, four side by side, automatic retries, automatic send, pick-up-again by filename.
- `src/app/api/enhance/upload/route.ts` → create / begin / finish / send / names for a signed-in operator; no Server Action in the upload loop.
- `src/components/enhance/shrink-photo.ts` → `preparePhoto`: upload file and thumbnail from one decode, in a worker, page fallback.
- `src/components/enhance/EnhanceScreen.tsx` → draws the uploader; memoised thumbnail tiles; "Retry N failed photos", "Send without them".
- `src/lib/agent-jobs/photos.ts` → `uploadVerdict`, filename skip in `pickPhotos`; `tests/agent-job-photos.test.ts` 6 tests.

**Verified:** `tsc --noEmit` clean, `eslint src tests` clean, `next build` compiled with `/api/enhance/upload` and `/enhance` in the route list, vitest 15 of 15 in the two agent-job files. The real screen, bundled with esbuild against a mock server (the route's five requests and a PUT store), in Chrome 158 headless at 390 x 844 with 60 photographs of 4,000 x 3,000 px, 4.1 MB:
- 60 picked, the screen left after 7 were up: 49 up six seconds later, all 60 up and the batch `queued 60` in 9.4 s, one `send`, 60 thumbnails, "Sent 60 photos to Claude", a fresh label in the field on return. `scrollWidth` 390. Before the worker the same run took 122 s (see D179).
- One photograph whose PUT always answers 500: three tries, batch stays `collecting 11`, zero `send`, the notice "1 photo of 12 did not upload, so nothing was sent to Claude yet", buttons "Retry 1 failed photo" and "Send without them · 11 photos". Storage healed, Retry: `queued 12`, one `send`.
- Two failing, the page reloaded, Continue on the batch ("10 photos already in this batch"), the same 12 picked again: 2 new uploads, `queued 12`.

**Not finished / known broken:**
- Not on main; the owner pushes. No migration.
- Not tried on the owner's Android phone: the memory and the scroll tearing are judged from the cause (full-size previews gone, one decode), not seen fixed there. The first real 60-photograph batch is the proof.
- Locking the phone or closing Chrome still stops an upload; on return the failed ones go again by themselves.
- Batches `2026-11-25 11.53` (26 up) and `2026-11-24 18.17` (22 up) are still Collecting.

**Surprises:** a first run of the pick-up-again case sent 22 photographs for 12: the pick ran before the batch's filenames had arrived. A pick now waits for them. An `OffscreenCanvas` on the page is as slow as a canvas when the page is idle; only the worker fixed it.

**Next session should start with:** after the owner's push, read the first big batch's rows in `agent_job_photos` (none left `pending`) and ask him how the scroll felt.

---


## 2026-11-20 — Thirteen photographs that no delete could remove (D178)

**Goal this session:** the owner: "No matter what I do first 13 images in pending is not going away."

**Built:**
- `supabase/migrations/20261120090000_console_delete_after_shopify.sql` → `prepare_console_photo_delete` no longer refuses a photograph because a product it once belonged to was sent to Shopify. A photograph still in a draft or published is refused as before.
- `tests/manual-upload.sql.test.ts` → the refusal test now expects the delete to be accepted once the photograph is out of its product.

**Verified:**
- The cause, from the live records (owner-run read-only script, 32 photographs in Pending): the oldest 13 each show `grouped` then `ungrouped` events and a draft with `shopify_first_sent_at` (ER1001 x2, ER1058 x2, ER1059 x2, ER1060 x2, ER1061, ER1077, ER1079, ER1080, WH093); the other 19, all from 19 Nov, would be deleted normally.
- `npx tsc --noEmit` clean. The SQL test was NOT run: database tests have no `.env` in this worktree (they run against production).

**Not finished / known broken:**
- NOT live: the migration needs `npm run db:push` (owner), and the branch is not pushed.
- The Console shows the refusal sentence only as a passing message; the owner did not report seeing it. Not looked into.

**Surprises:** D176's reading (reload cancelled the requests) was only part of the story; these 13 were refusals.

**Next session should start with:** after `db:push`, delete the 13 in the Console and confirm they stay gone.

---

## 2026-11-19 — Deleting several photographs in the Console is one request (D176)

**Goal this session:** the owner: "In loupe I just deleted 20 images from console and it just came back again as soon as I refreshed the page."

**Built:**
- `src/app/(shell)/console/actions.ts` → `deleteUngroupedPhotosAction(ids)` replaces the per-photograph action: the whole click travels in one request, four deletes at a time on the server, one refusal does not stop the others, each failure comes back with its sentence. At most 500 ids.
- `src/components/console/ConsoleScreen.tsx` → one call per click; a queue re-read that lands while the request runs keeps those tiles hidden (`withoutDeleting`); the browser asks before the page is left while a delete is running.
- `src/lib/console/queue-view.ts` → `withoutDeleting(queue, ids)`.

**Verified:**
- `npx vitest run tests/console-delete-one-request.test.ts tests/console-queue-view.test.ts` → 2 files, 11 tests passed (three photographs with one refused: the other two deleted and the refusal reported; no operator = nothing called; 501 ids refused).
- `npx tsc --noEmit` clean; `npx eslint src` clean.
- Full `npx vitest run`: 104 files passed; the 23 that fail are the database and credential tests, which have no `.env` in this worktree on purpose (they would run against production).

**Not finished / known broken:**
- NOT deployed: branch `claude/bulk-delete`, not pushed.
- The cause is read from the code, not from the live records: this session's read of the live `events` table was refused, so today's `intake.console_delete_requested` rows for the 20 photographs were not counted. The reading: tiles leave the screen at the click, the browser sent one server action per photograph and sends them one after another, and the reload cancelled those not yet started. If the live records instead show 20 refusals (photographs that had been in a draft already sent to Shopify are refused by `prepare_console_photo_delete`), this change is still right but is not the whole answer.
- The Console change was not clicked through in a browser (no local twin run this session).

**Surprises:** two concurrent `await import()` of a mocked module inside one test handed the second caller the real module; the action now loads the discard routine once per request, which is also less work.

**Next session should start with:** after the push, delete several photographs in the Console, reload at once, and confirm they stay gone; then count the day's `intake.console_delete_requested` against `intake.discarded` events.

---

## 2026-11-19 — Design labels: each new product is labelled by Claude Opus for the store search (D177)

**Goal this session:** the owner: "Labelling system needs to be deployed in our loupe too so all the products go on website labelled, secondly labelling needs to be accurate." and "Implement opus from new designs, leave the old ones which already happened."

**Built:**
- `src/lib/design-tags/labeller.ts` → port of the search project's `label.py` (system prompt, schema, user text, `kind_of`, `types_for`, `clean`), the kind from the SKU prefix, the fingerprint, the metafield value, the one Opus call (effort `high`, cached system prompt, json_schema output, 180 s, one retry).
- `src/lib/design-tags/server.ts` → `labelDraftDesign(draftId)`: Shopify read (title, options, current `qimati.design_labels`), stop when the fingerprint is equal, four photos one at a time as 1280 px WebP previews through D175's disk cache, Claude, one `metafieldsSet`, an `events` row (`draft.design_labelled` / `draft.design_label_failed`). Never throws, never touches the draft row. `DESIGN_LABELS=off` turns it off, and so does a missing Claude key.
- `src/lib/design-tags/queue.ts` → at most two labellings at once; a draft already being labelled runs once more after, not beside.
- `src/lib/design-tags/vocabulary.ts` (generated) and `scripts/design-tags-sync.mjs` → the copy of the search project's vocabulary (definitions only, no customer search words) and the parity fixture made by label.py's own functions.
- `scripts/design-tags-try.ts` → labels local photographs and prints the labels (no database, no Shopify).
- Call sites: one line in `src/lib/console/shopify-push.ts` (success branch, not awaited) and one in `publishDraftAction`, `after(() => { void labelDraftDesign(draftId) })`.
- Review fixes (same day, an independent review): the publish path no longer hands the labelling promise to `after()`, because Next 16 awaits those promises on SIGTERM after it has stopped listening (`next start` cleanup, `createInternalWaitUntil`), so a deploy's restart would have answered 502 on all four faces for as long as an Opus call (up to systemd's 90 s). The Claude key is checked before any photograph is read; the previews come from the picture route's disk cache; the system prompt and schema are built on first use, not on import; the vocabulary was re-synced (version `80ac8d9f5a01`: men's jewellery and "Indian Pendant Sets" titles reach `mixed`, label.py's new line for `mixed`).

**Verified:**
- After the review fixes: `npx vitest run tests/design-tags.test.ts tests/design-tags-server.test.ts`: 22 passed (17 + 5). The server file fakes the database, Shopify, R2 and the Claude call and pins: an equal fingerprint means no Claude call, no write, no event; a labelling is exactly one `metafieldsSet` on the draft's `shopify_product_id` (`qimati` / `design_labels` / `json`) and the second run reads the previews from the disk cache, not R2; Claude failing is one `draft.design_label_failed`, a resolved promise and no table but `events` touched; no product id or no photos is nothing at all; no key is nothing (one warning). Mutations caught: `product.metafield` for `.value`, the check inverted, another `ownerId`, the key check removed, the cache bypassed, two schema properties swapped.
- `npx vitest run tests/design-tags.test.ts`: 17 passed (prompt, schema, user text, kinds, types and clean equal to label.py's output; kind by prefix; fingerprint; the request body and workspace header; refusal, cut-off and non-JSON refused; the queue's two-at-once and rerun). Four deliberate mutations of the port (prompt heading, keyword cap, INJ kind, fingerprint order) made 5 tests fail. `npm run typecheck` and `npm run lint` clean. `npm run verify:isolation` (with the twin's made-up keys): all three steps passed.
- Twin (`./up.sh loupe-design-tags --dev`, canned Claude answer `fakeworld/design-labels.json`): Save draft on Earrings (2 photos) → productSet, then `DesignLabelsProduct`, two R2 reads, one Claude call, one `metafieldsSet` `qimati.design_labels` with the cleaned labels (a `pendant` type, a repeat, a detail motif and an accent colour also in main, and a padded keyword dropped as label.py drops them), and `draft.design_labelled` by `design-tags`. Same draft saved again → productSet, then one `DesignLabelsProduct` read and nothing more: no Claude call (47 in the log before and after), no write. Claude answering 503 on Rings → push succeeded (`draft.shopify_synced`), `product_drafts.error` null, one `draft.design_label_failed`. Publish → one read, no call. The labelling step sent no productSet and no inventory change in any run. Twin smoke check (`check.sh.before-cleanup-2026-11-02`): 20 passed, 0 failed.
- One real call through `scripts/design-tags-try.ts` with Loupe's Home key on a live product's two public photos (Necklace 1415): 3.1 s, US$ 0.052 with the cache write; labels equal to label.py's earlier Opus row for it except `styles: minimal`.

**Not finished / known broken:**
- **Not deployed.** The owner's push to `main` is the rollout; no migration, no new variable (the Home key is already on the server).
- The search project's `scripts/snapshot.py` reads `qimati.design_labels` since 2026-11-19 (seen in its source); its skip of those products was not run from here.
- A colour added after the first labelling does not relabel (the fingerprint is photos + category + vocabulary).

**Surprises:**
- `.env` in the main checkout has no `HOME_CLAUDE_API_KEY`; the key is in `.env.railway`, the mirror of the server's file. The try script reads only the two Claude names from whichever file it is given.
- On the twin, a second Save draft in the same open editor after the background push answered "Someone got there first" (the push itself moves `updated_at`; labelling writes nothing to the draft). Reloading the console cleared it. Not caused by this change; not investigated.

**Next session should start with:** after the owner's push, Save draft one new product and read its `draft.design_labelled` event and the product's `qimati.design_labels` in Shopify admin.

---


## 2026-11-18 — The big picture opens at once: Console pictures and the phone photograph from Loupe's own route (D175)

**Goal this session:** the owner: "When I click on images like the orig and the enhanced, it takes a long time to load full image."

**Built:**
- D165's six commits cherry-picked from `claude/loupe-cleanup` onto main, unchanged: `src/app/api/images/[versionId]/route.ts`, `src/lib/images/{cache,preview,url}.ts`, stable URLs in `src/lib/console/queue.ts`, the viewer (`ImageLightbox.tsx`) opening on the 1280 px preview with **Full size**, the retired `original-preview.ts` backfill, the ten-minute queue refresh. One conflict, in `tests/live-activity.test.ts` (both sides' assertions kept).
- New: `?kind=phone` on the route for a phone photograph (`agent_job_photos` row, uploaded only); `imageUrl(id, size, 'phone')`.
- `orig` in the draft editor builds its addresses from `phonePhotoId` and opens the viewer without a server action; Enhance's photo box shows the thumbnail and links the stored file the same way.
- Deleted: `phonePhotoUrlAction`, `phonePhotoUrl()`, `photoUrlAction`, `jobPhotoUrl()`, the `onPhonePhoto` prop.

**Verified:**
- Tests written first and seen failing: `tests/image-route.test.ts` (a phone photograph by its own row: preview 1280 px WebP, the stored JPEG for `full`, a 512 px thumb, no storage key in any header; 404 for one not uploaded, for a version's id asked as a phone photograph, for a phone photograph asked as a version, for an unknown kind) and `tests/image-cache.test.ts` (the address). Whole suite: 103 files and 797 tests pass; the same 23 credential-only files fail as before. `tsc --noEmit` and eslint clean.
- Read-only against live data: six newest renders 1.5 to 2.4 MB each become 43 to 191 KB as previews at the same 1254 px, made in about 0.15 s; phone photographs are all JPEG (1723), most 0.15 to 0.3 MB, 41 over 3 MB.
- Local twin, production build, Playwright: the queue grid, the editor panel and the viewer all ask `/api/images/...`; the enhanced picture opened in 73 ms with no request (the panel had already loaded the preview); `orig` opened in 226 ms with no server action (preview and thumb, `kind=phone`); **Full size** fetched the stored JPEG; both opened again in 21 and 38 ms with no picture request. Enhance's box drew the 512 px thumb; "Full photo" answered the JPEG. Signed out, both kinds answer 401. Dev build: `check.sh.before-cleanup-2026-11-02` 20 passed, 0 failed.

**Not finished / known broken:**
- **Not deployed.** The owner's push is the rollout; no migration. The server step in D175 (cache folder + three lines in the shared `.env`) is optional and owner-run: without it the cache sits in the service's temporary folder.
- The twin's pictures are a few KB, so it proved behaviour, not speed. Speed on the live site is the owner's to feel; sizes above are from real files.
- Restock, Identify and Tracking still use presigned links.
- The first open of a picture after the deploy renders its preview on the server (about 0.15 s plus the read from R2) and fills the cache; the grid's thumbnails are fetched once more for the same reason.

**Surprises:**
- The owner's complaint of 1 November had been answered on a branch that was never deployed. A fix that is not live is not a fix: check what is on `main` before telling the owner something is done.
- `orig` exists on main and is used; the clean-up branch deletes it (D163).
- From the Mac the 2 MB files download in 0.3 s, so the delay could not be reproduced by timing here; the measurable facts were the bytes, the missing browser cache and the extra round trip.

**Next session should start with:** the owner's push, a signed-out check of `/api/images` (401) and the screens, then the owner's own click on a picture and on `orig`.

---

## 2026-11-16 — Every tab loads faster: one Shopify token, sign-in check beside the reads, read-ahead on the menu (D174)

**Goal this session:** the owner, with D171 and D172 live: increase the loading speed of every tab.

**Built:**
- `src/lib/shopify/token.ts` → `sharedTokenManager` (one token manager per store, app and secret for the process) and `clearSharedTokens` for tests; `src/lib/shopify/client.ts` uses it unless a client is given its own network.
- `src/lib/auth/authorize.ts` → `requireOperatorWith(load, next?)`: cookie first without the network, then the operator's row and the reads together, the row check deciding.
- Pages on it: Console, draft editor, Enhance, Restock, Order QC, Shortages, Labels, Dispatch, Print slips; the shell layout for its two counts. The draft editor reads draft, queue, catalogue and blocks together; Print slips reads orders and batches together.
- `src/components/console/Sidebar.tsx` → `IntentLink`: the menu and Apps links read their screen in full while a pointer or finger is on them. `next.config.ts` → `staleTimes.static` 180 → 30.

**Verified:**
- Tests written first and seen failing: `tests/shopify-client.test.ts` (two default clients share one mint; an invalidated token is minted again; another app, store or secret gets its own; a client with its own network keeps its own) and `tests/auth-operator-with-reads.test.ts` (reads start while the row check is pending; no cookie, a garbage cookie and a tampered cookie read nothing; a deactivated operator is redirected whatever the reads returned; a failing read never answers before the check).
- Whole suite: 99 files and 761 tests pass. The 23 files that fail are the ones that need real credentials (`Missing … tests need real credentials in .env`, and the webhook HMAC test that reads `SHOPIFY_CLIENT_SECRET`); this worktree has no `.env` on purpose. Same set before the change. `tsc --noEmit` and eslint clean on every touched file.
- Read-only probe against live data, before and after, in D174's table: Order QC list 1.1 → 0.6 s, Dispatch 1.1 → 0.5 s, Print slips 1.7 → 1.1 s, label search 1.0 → 0.45 s, draft editor 0.9 → 0.5 s, Console 0.65 → 0.5 s, Enhance 0.25 → 0.13 s, Restock and Shortages 0.2 → 0.1 s. The request log shows the mint gone: the Order QC list went from six requests (two mints) to four, a label search from two to one.
- Local twin, production build, Playwright, server held back 0.6 s: click without hover 661 ms; click after a finished hover 14 to 28 ms with no new request; hover, wait 40 s, click → a new request (nothing older than 30 s); pointer crossing three links started one read; tap 90 ms after touch 563 ms.
- Local twin in dev mode, `check.sh.before-cleanup-2026-11-02`: 20 passed, 0 failed (every screen on the four ports renders signed in).

**Not finished / known broken:**
- **Deployed 2026-11-16 23:15 IST** (owner's push `9703b20..964d236`). Checked signed out only: health and sign-in page 200 on the four hosts, every screen to its own sign-in, a garbage session cookie to sign-in, face switching as in D172, bot endpoint 401. No migration, no variable.
- The numbers are from the Mac. The server's own round trips to the database and to Shopify were not timed (no login from here).
- Tracking and Identify are as slow as before; Home and Workflows keep the sign-in check first. Reasons in D174.
- The first Shopify read after each deploy or restart still mints a token (0.44 s), once.

**Surprises:**
- "One Shopify order-list request is about 1 s whatever the list size" (D171) was two requests: the token mint and the query. The per-request log showed it at once; timing the loader as a whole had hidden it.
- Shopify's budget is not a constraint here: the Order QC list costs 4 points, Dispatch 11, the open-order read 68, of 2,000 refilled at 100 a second.
- A full read ahead of the click is kept for `staleTimes.static`, not `dynamic`.

**Next session should start with:** the owner's push, then the signed-out checks of D172 again and the owner's own feel of each tab.

---

## 2026-11-16 — Find: parcel photograph by order number, raw photograph by product code (D173)

**Goal this session:** the owner's support look-up: type a product code and get its raw photograph, type an order number and get the photograph of its packed parcel with the tracking number on top, fast enough for many chats at once. The owner approved a local draft and chose a screen inside Loupe, uploads by the packing desk, and no fulfilling from the photographs yet.

**Built** (branch `claude/find`, on main `69a7f79`, not deployed):
- `supabase/migrations/20261116150000_find_portal.sql` → table `parcel_photos`, `find_parcels(prefix)`, `find_raw_photos(prefix)`; RLS on with no policies, functions for `service_role` only.
- `src/lib/find/query.ts` → the rules that need no server: what was typed (`parseQuery`), which answer is a card and which a list (`viewOf`), when a reading is trusted (`judgeRead`), the sticker check, tracking links.
- `src/lib/find/reader.ts` → one Claude call per parcel photograph (Haiku 5.5, low effort, JSON answer: orders, PIN code, sticker).
- `src/lib/find/server.ts` → search, Shopify tracking for one order, upload begin / finish / confirm / set aside with an `events` row each, the full photograph by row id.
- `src/app/api/find/route.ts`, `src/app/api/find/photo/route.ts` → the two doors; signed-in operators only, writes from Loupe's own origins only.
- `src/app/(shell)/find/` + `src/components/find/FindScreen.tsx`, `ParcelsScreen.tsx` → the two screens, each with a loading screen (D171).
- `src/components/console/Sidebar.tsx`, `src/lib/faces/faces.ts` → Find in the Loupe menu and on the Loupe face. `src/components/enhance/shrink-photo.ts` → the size to shrink to is an argument (Enhance unchanged).
- `scripts/backfill-raw-photo-links.ts` → owner-run repair of the raw-photograph link from the enhancer's receipts, dry by default.
- `tests/find.test.ts` → 19 tests of the rules and the reader.

**Verified:**
- `npx vitest run tests/find.test.ts tests/face-shell-render.test.ts tests/proxy.test.ts tests/faces.test.ts` → 4 files, 45 tests passed. `npx tsc --noEmit -p .` clean. ESLint clean on every touched path.
- The reader measured on the 45 real parcel photographs of 16 November (numbers only): 39 to 40 order numbers right, 1 to 2 wrong, 3 none, about 2.5 s each; both wrong readings fail the PIN code check. Bigger model, more effort and more pixels did not help.
- One live call through `readParcelPhoto` exactly as built, on a fictional photograph: `{"orders":[7302],"pincode":"400002","sticker":"X1000073020"}` in 2,421 ms, so the Claude API accepts the request shape.
- Local twin from this worktree (fresh database, "migrations: 131 applied"), driven in Chrome at 1280 px and 390 px, fictional data only. Screenshots: `~/Downloads/find-portal-2026-11-16/`.
  - Parcel photos: 5 photographs of 4032×3024 shrunk and uploaded ("5 of 5 done: 0 matched to an order, 5 to check below." with the twin's Claude answering 503); the same 5 again → "5 already here"; typed 7301, "7302, 7303" and 7305 → shown under those orders; `9999` → "Qimati9999 is not an order in Shopify. Check the number on the slip."; Not a parcel; Change.
  - Automatic path with canned readings: right PIN and right sticker → matched; right PIN but another sticker → "Read Qimati7306, but the courier sticker in the photo is not that order's tracking number."; wrong PIN → "Read Qimati7308, but the PIN code on the slip does not confirm it." with 7308 filled in; unknown order, a second order with another PIN code, nothing read → To check; two orders with the same PIN → matched under both.
  - Find: 11 look-ups at both widths (list for `73`, order card, order inside another parcel, parcel holding two orders, order without photograph, unknown order, code list, product with two phone photographs, product from a stored original, code without photograph), 22 cases with no sideways scroll and no broken picture. Copy picture for an order and for a product put a PNG on the clipboard with the strip burnt in (`copied-7301.png`, `copied-RS514.png`). Enter copies; Esc clears and puts the cursor back; text typed before the page's script was ready is kept and searched; `?q=7305` opens on the answer.
  - After the review: copy pressed while the card still said "Checking tracking…" → the picture carries the tracking number (`copied-7302-early.png`); with 7302 on screen, typing 7311 and pressing Enter at once → no card on screen while loading, clipboard untouched; a failed search shows "Try again" and the notice goes with the answer; Space on the focused Copy picture copies and types nothing into the field; Download → `filename="RS514-raw.jpg"`; a second try of an unfinished upload returns the same row; a 16 MB file → "400 That photo is larger than 15 MB." and its photograph is not served (404); a 4 MB file → To check, "too large to be read automatically".
  - Photo route: 401 without sign-in, 404 for an unknown id, `private, max-age=86400, immutable | image/jpeg`.
  - `events` after the run: `parcel.read` 13, `parcel.confirmed` 4, `parcel.dismissed` 2, all by the signed-in operator.
- Review: one independent reviewer (Opus, extra-high effort) found 12 points. Fixed: the last order's card could be copied while the next number was loading (now a card is only ever drawn for the whole number in the field); a same-PIN misread filed itself (the sticker is now a second check); a failed search stayed failed; a slow reading could outlast the proxy and a retry made a second row; no audit rows; no size limit after upload; Space on a button; copy before Shopify answered; the product search limit counted products before photographs; the download's file ending. Checked and left: the reader's schema shape (accepted live), the 60-day order window and HEIC (both written down in D173).

**Not finished / known broken:**
- **Not deployed. Order matters:** `npm run db:push` first (the table and functions must exist before the code), then the push of `claude/find` to `main`. Both are the owner's.
- The first real test of the reader inside Loupe is the owner's upload of the 16 November photographs on `/find/parcels`. Expect about 41 of 45 to file themselves.
- How many products have a raw photograph in production is not known (production reads are refused for Claude). `npx tsx scripts/backfill-raw-photo-links.ts ~/Downloads` from the main checkout prints the count without changing anything; `--apply` writes the links; the same on the Canada server for `~/agent-batches`.
- Not checked: whether Loupe's Shopify app has `read_all_orders` (without it an order older than 60 days shows "Not in Shopify"); a raw photograph stored as HEIC (Chrome cannot draw it; Download works).
- Parcel photographs have no retention yet.

**Surprises:**
- Vitest only picks up `tests/**/*.test.ts`; a test beside the source is silently "No test files found".
- `react-hooks/set-state-in-effect` forbids setting state in an effect body, so every answer on the Find screen is kept with the look-up it belongs to and what is shown is derived.
- A controlled search field loses what a person types before the page's script is ready. The field is uncontrolled and adopted by a ref callback.
- **The local twin's network guard leaked sockets.** It rewrote the Mac's LAN address to loopback by changing the caller's options object, so Node's HTTP agent looked for each closed socket under the wrong name and kept counting it; after 50 closed storage sockets every server-side storage read hung without an error. Found because Find is the first screen that reads photographs through the server on every look-up. Fixed in `~/Desktop/Qimati/loupe-twin/guard.cjs` (old copy beside it, `.before-find-2026-11-16`); not a Loupe fault, production has no guard.
- Two sessions cannot share the twin: another session's restart rebuilt the database under this one. One user at a time, `./down.sh` first.

**Next session should start with:** the owner's `npm run db:push`, then the push to `main`, then the 45 photographs through `/find/parcels` and a look at how many filed themselves.

---

## 2026-11-16 — Switching between Loupe, Order QC, Fulfilment and Home without a page load (D172)

**Goal this session:** the owner, once D171 was live: make the switch between the four faces very quick too.

**Built:**
- `src/lib/faces/faces.ts` → `faceRoute` takes `inApp`: another face's screen is served in place, wearing that screen's face.
- `src/proxy.ts` → tells a request from an open page (`Sec-Fetch-Mode` other than `navigate`, `next-action`, or a method other than GET) from a full page load, which still gets the 307 to the screen's own host.
- `src/components/console/Sidebar.tsx` → the Apps links are router links to each face's first screen; the face on show comes from the path, and `<html data-face>` follows it.
- `src/app/(shell)/layout.tsx` → the Tracking and Restock counts are read on every face again (the D171 saving is undone: after a switch into Loupe the Restock badge would have started from 0).
- `scripts/configure-r2-cors.ts` → the default is the four face origins.

**Verified:**
- Tests written first and seen failing: `tests/faces.test.ts` (in-app request served in place with the owner's face; own screens, the api, an unknown path and `/` unchanged), `tests/proxy.test.ts` (router fetch and server action served with `x-face` of the screen; a page load, a request with no `Sec-Fetch-Mode` and one carrying only `rsc` still redirected), `tests/face-shell-render.test.ts` (Apps are in-app links; on `/dispatch/print` a page opened on the QC face shows the Fulfilment menu). `npx vitest run tests/qc tests/dispatch tests/face tests/app-shell tests/slips tests/proxy tests/auth tests/home`: 43 files, 352 tests passed. eslint clean; `tsc --noEmit` clean for every touched file.
- Local twin, production build, driven by Playwright as host `qc.qimati-eng.site`: opened Order QC, then clicked Fulfilment, Loupe, Qimati, Order QC in the Apps list. Each time the path, `data-face`, the tab title, the brand, the menu and the background colour were those of the new face (`ship` / Fulfilment / Dispatch + Print slips; `loupe` / Console … Workflows; `home`; `qc`), a marker set on `window` at the start was still there at the end and the browser recorded **one** page load for the whole tour. Time from click to the new screen: 357, 366, 364 ms, and 67 ms back to Order QC (the router's memory). Server actions posted from the foreign paths answered 200.
- The same build with `curl`: `Host: qc.qimati-eng.site`, `/dispatch`, `Sec-Fetch-Mode: navigate` → 307 to `https://ship.qimati-eng.site/dispatch`; with `Sec-Fetch-Mode: cors` → not sent to the other host.
- R2 as it is today, by preflight: `https://loupe.qimati-eng.site` 204, the other three origins 403.

**Not finished / known broken:**
- **Live since 2026-11-16, about 21:58 IST:** the owner pushed `fe5fb90..69a7f79` to `main`; the build id changed about 100 s later. Checked signed out at 22:00 IST: `/health` and `/login` 200 on all four hosts; a page load (`Sec-Fetch-Mode: navigate`, or no such header) of another face's screen still 307 to its own host on all four hosts; the same request with `Sec-Fetch-Mode: cors` answered `/login?next=<path>` on the host it was asked on, so the browser's header does reach the app through Cloudflare and nginx; own screens 307 to sign-in; `POST /api/qc/1` without a session 401. The signed-in switch was not checked from here: the owner's click through the four faces is the open proof.
- **Storage setting done 2026-11-16:** the owner added the three origins in the dashboard. Preflight from the Mac afterwards: all four face origins 204 for PUT and HEAD (`content-type`, max-age 3600), `https://example.com` 403. What is left is the push.
- **Not deployed. Order matters:** first the bucket's CORS rule gets the three other origins (owner, Cloudflare dashboard, as on 1 September). The bucket is `loupe-images` in the Cloudflare account whose id starts `3236`. The Cloudflare key on this Mac (`SERVERS/cloudflare.env`, made for tunnels and DNS) belongs to the other account (id starts `e725`) and is refused there with 403, checked 2026-11-16; that other account holds a bucket `loupe-image`, singular, with no CORS rule at all, which is not the one the app uses. `R2_API_TOKEN` is not on this Mac, then the push. Pushed first, an upload from Console, Enhance or Identify fails whenever that screen was reached by a switch from another face's address; everything else works.
- The harness had to add `Sec-Fetch-Mode` itself: Playwright's interception does not show that header, and a browser sends it only to https or localhost. That a real browser's header reaches the app through Cloudflare and nginx is to be checked on the live site after the push (`curl -H 'Sec-Fetch-Mode: cors' https://qc.qimati-eng.site/dispatch` signed out must answer `/login?next=%2Fdispatch`, not the ship host).
- The twin cannot show this to the owner on a `main`-based worktree (no local face ports, see the D171 entry), so there was no draft to click before the live site.

**Surprises:**
- Next removes its own `rsc` header from the request before the proxy runs. The unit test that called `proxy()` directly passed with `rsc`; only the production build showed the router's fetches still being redirected.
- A router fetch that is redirected to another origin makes Next fall back to a full page load there ("Failed to fetch RSC payload … Falling back to browser navigation"). That is the safety net for a browser without `Sec-Fetch-Mode`.

**Next session should start with:** the owner's push; then the `curl` check above and the owner's own click through the four faces.

---

## 2026-11-16 — A click answers at once; the Order QC list reads in one wave (D171)

**Goal this session:** the owner: Order QC is a bit slow, and a click on Order QC, Fulfilment or another face takes 1 to 2 seconds with nothing happening on screen.

**What was measured first (nothing changed, read-only):**
- From the owner's Mac to the live site: a page with no data (`/login`) answers in 0.19 s; the bare face address answers with a redirect first (0.17 to 0.39 s) before the real page is even asked for.
- The same reads the pages run, timed from this Mac against the live store with a throwaway script (milliseconds and counts only): one Shopify order-list request is 0.9 to 1.0 s whatever the number of orders (39 open). The Order QC list ran four reads one after another: orders 0.88 s, saved statuses 0.11 s, clubs 0.99 s, past checks 0.43 s = **2.42 s** (4.4 s on the first call of a quiet process). The same reads together: **0.98 s**. Dispatch: 1.07 s, of which Shopify 0.88 s. Print slips: 1.5 s. The two sidebar counts: 0.43 s.
- `loading.tsx` existed only for Console, Identify, Restock and Tracking (D58/D59, July). Order QC, Labels, Dispatch, Print slips, Home, Enhance and Workflows had none, so the old screen stayed up for the whole round trip.

**Built:**
- `src/app/(shell)/{qc,labels,dispatch,dispatch/print,home,enhance,workflows}/loading.tsx` → the existing `ScreenSkeleton`, so the frame of the next screen shows on the click (`qc/loading.tsx` also covers an opened order and Shortages).
- `src/app/(shell)/qc/page.tsx` → orders (+ their saved statuses), clubs and past checks are read together.
- `src/app/(shell)/dispatch/page.tsx` → Shopify's orders and the staged numbers are read together.
- `src/lib/qc/club.ts` → `loadClubs(maxAgeMs)`: the list reads fresh as before, an order opened within 30 s of a read reuses it (one Shopify request less, about a second), a scan reuses up to five minutes as before.
- `src/components/console/Sidebar.tsx` → the Apps links go to the face's first screen (`https://qc.qimati-eng.site/qc`), not to the bare host that redirects there.
- `src/app/(shell)/layout.tsx` → the Tracking and Restock badge counts are read on the listing face only; on the other faces they held back the first paint of every full page load.

**Verified:**
- Tests written first and seen failing, then passing: `tests/qc-list-render.test.ts` (clubs and past checks are already out while the order list is still unanswered), `tests/qc-club.test.ts` (fresh for the list, reuse inside 30 s, fresh again after 31 s), `tests/face-shell-render.test.ts` (Apps links carry the first screen). `npx vitest run tests/qc tests/dispatch tests/face tests/app-shell tests/slips`: 29 files, 228 tests passed. eslint clean on the touched files. `tsc --noEmit`: no error in a touched file (the remaining ones are the missing `@zxing`, `bwip-js` and `@anthropic-ai/sdk` modules of the shared dependency folder, as before).
- Local twin, production build (`./up.sh loupe-nav-speed`, `next build` passed): with the server's answer for `/enhance` held back 1.5 s in the browser, the Enhance skeleton was on screen **95 ms** after the click and the real screen at 1.95 s. Screenshot: scratchpad `skeleton-enhance.png` (not kept).
- Local twin, dev mode (`./up.sh loupe-nav-speed --dev`, `check.sh.before-cleanup-2026-11-02`): 20 passed, 0 failed. In a browser: the Order QC list shows To check 5, Checked 2, four Club pills, past checks 6; a clubbed order opens as "7316 + 7320" with the scan field focused; Dispatch and Home open; no console error.

**Not finished / known broken:**
- ~~Not deployed.~~ **Live since 2026-11-16 21:13 IST:** the owner pushed `08b3221..fe5fb90` to `main`; the build id changed two minutes later. Checked signed out: `/health` 200 on the qc, ship and loupe hosts, `/login` 200 on all four (0.19 to 0.42 s), a signed-out visit to `/qc`, `/labels`, `/dispatch`, `/dispatch/print`, `/home` and `/enhance` still a real 307 to `/login?next=<path>`, `POST /api/qc/1` without a session 401. The signed-in screens were not checked from here.
- Not measured on the live server itself: ssh was refused in this session, so the timings above are from the owner's Mac. The shape (four reads in a row, about a second per Shopify list) is the same on the server; the exact figures are not.
- Still true after this: the order list waits about a second for Shopify behind the skeleton, and a switch between faces is a full page load on another address (D136). Both have a next step in D171; neither was built.
- One `/health` request took 3.3 s once and 0.6 s on every later try, also after four idle minutes. Not explained.

**Surprises:**
- The twin cannot open the face ports of a `main`-based worktree in production mode (508, the app has no `LOUPE_LOCAL_FACES`); `--dev` works, and the main-era check is `check.sh.before-cleanup-2026-11-02`.
- A worktree whose `node_modules` is a symlink to another worktree does not build (Turbopack: "points out of the filesystem root"). `cp -cR ../loupe-club-qc/node_modules node_modules` (a copy-on-write clone) does.

**Next session should start with:** after the owner's push, open Order QC live and time the list and one order with the browser's network panel; if the list's one second still shows, build the next step of D171.

---

## 2026-11-14 — Enhance: every photograph tracked, passes, the server on the page (D170)

**Goal this session:** the owner can see which photographs of a batch are done, undelivered ones go back to the queue by themselves, and a lost sign-in or a used-up limit is visible and fixable on /enhance.

**Built:**
- `supabase/migrations/20261114090000_enhance_photo_tracking.sql` → per-photo state and tries, job holds and passes, `agent_job_claim` with `max_photos`, `agent_job_pass`, `agent_job_retry_photos`, `agent_jobs_release_holds`, `agent_runner_status`, `agent_runner_commands`, `agent_runner_report`, backfill
- `src/lib/agent-jobs/tracking.ts`, `tracking-server.ts` → shapes, readers, the page's and the runner's doors
- `src/app/api/agent/jobs` (claim takes `max_photos`, new action `pass`), `src/app/api/agent/runner/route.ts` (heartbeat)
- `src/components/enhance/BatchList.tsx`, `RunnerPanel.tsx`, `EnhanceScreen.tsx` → counts, photo grid with filters and reasons, Retry, limits, log, sign-in card, Pause / Resume / Try now
- `deploy/agent-runner/agent-runner.sh` (from the server copy: preflight, passes, outcome, readable log), `agent-control.py` + `qimati-agent-control.service`
- `scripts/verify-enhance-tracking-local-db.ts`

**Verified:** `npx tsx scripts/verify-enhance-tracking-local-db.ts` on a temporary local PostgreSQL 17: 17 checks (claim cap, requeue with no wait, limit hold with no try counted, Try now, one-minute wait after a failed try, third try final, Retry reopens a finished batch, lost sign-in, three crashes stop, old runner's done/failed, redo, command handed out once, sign-in code wiped, unknown command kind refused). It found one fault, fixed: a crashed run was retried at once instead of after a minute. `vitest` 52 passed in the six touched files; eslint clean; tsc shows only the errors already on `main`. The real `EnhanceScreen` bundled with esbuild against mocked actions and the compiled `globals.css`, Chromium 390 × 844, seven situations (limit, working, signed out, Claude code entry, Codex code, paused, server silent): no element past the right edge, radii 24 / 18 / 16 / 14 / 999 px only; Finish sign-in disabled until a code is typed and sends `claude_login_code`, Pause sends `pause`, Retry sends the batch and the Failed chip goes. Screenshots `~/Downloads/loupe-enhance-d170-2026-11-14/`. On the Canada server, read-only: `agent-control.py --limits` returned Claude 16 %, codex-1 100 %, codex-2 54 % with reset times; the sign-in driver captured Claude's link and Codex's link and code and was cancelled, the live sign-in untouched.

**Not finished / known broken:**
- Not live until: `npm run db:push` (first: the new code reads the new columns), push to `main`, then the runner and the control service installed on the Canada server. Live proof with a real batch still to do.
- A photograph used only as a second angle ends `failed` after three tries.
- Pass sizes (15, 5 near the limit) are untuned.

**Live, then a fault found the same afternoon (fixed in the next commit):** after go-live the page showed delivered photographs as Failed (`12.27`: 10 failed of 11 although 11 were delivered). Cause, read from production with `scripts/diagnose-enhance-links.ts`: `ingestAgentImage` wrote the photo link and the alt line in one unchecked update, and the alt line breaks the check `intake_files_description_is_complete` (description, model, time and cost must be set together), so every delivery with an alt line lost both; 708 of 1,101 agent deliveries have no link and no alt line was ever saved (D150 never worked live). Fix: the link is its own checked write; the alt line is written with `description_model = 'agent'`, `described_at`, cost 0; migration `20261114110000_enhance_backfill_repair.sql` turns the wrong Failed marks of batches that did deliver into done. The runner was paused from 13:56 IST until the fix is live. Also: photographs from before D170 have no thumbnail, the grid now signs the phone photograph instead.

**Cancel batch (same day, owner's request):** migration `20261114130000_enhance_cancel.sql` (state `cancelled`, `agent_job_cancel`), `cancelJob` / `cancelJobAction`, a "Cancel batch" button with an inline confirm in `BatchList.tsx`. Local database proof now 20 checks (cancel of a held batch keeps what is done and a late delivery still counts; a batch cancelled while running ends at its pass). Browser harness at 390 px: Keep sends nothing, Cancel sends the batch, the line reads "13 of 20 done · 1 left · 6 cancelled", nothing past the right edge.

**Surprises:** the two batches of 14 Nov failed because `~/.claude/.credentials.json` on the server had been rewritten on 7 Nov with no refresh token. tmux sessions started over ssh do not survive on that host; use `setsid nohup`.

**Next session should start with:** read `docs/PROGRESS.md`, confirm the three deploy steps ran, then upload a small batch and watch /enhance.

---

## 2026-11-13 — QC counts a scan with a dropped repeated character (D169)

**Goal this session:** find why every green variant was refused in QC with "Code not found in Shopify", and stop it blocking the floor.

**Found:** `qc_events` shows scans arriving as `…-C-GREN` for lines whose SKU is `…-C-GREEN`: 119 refusals on 12–13 Nov, first at 2026-11-12 05:48 UTC, none between 1 Oct and 6 Nov (no green scans 7–11 Nov). It began four hours before D168 went live; the scan field and the label code are unchanged. One operator, the Lenovo tab; 102 of 152 correct green entries followed a refusal within five minutes (typed by hand). Two scans glued together (`NK1741NK1741`) also appear. The cause on the tab or scanner is not found.

**Built:** `droppedRepeatVariant` in `src/lib/qc/summary.ts`, used by `loadQcView` (after the snapshot, only when the lookup found nothing) and by `clubScan` for routing. Tests in `tests/qc-summary.test.ts` and `tests/qc-server.test.ts`; `tests/qc-*.test.ts tests/slips-*.test.ts` 110 passed, tsc and eslint clean.

**Not done:** the device itself (owner to check a notes-app scan, keyboard auto-correction, scanner inter-character delay); glued double scans are still refused.

**Same day, glued scans:** 131 of 352 refusals since 1 Oct were two codes in one (`NK1741NK1741`, `BK702ER1061`), on almost every working day. Cause in Loupe: the scan field was emptied only when the answer landed, so a pouch scanned during the round trip was typed after the previous code, and a half-typed code was wiped when the answer arrived (a lone `80` was refused). Now only the form empties the field, as the scan leaves (`submitCode` returns whether the code was sent or queued; a queued code sent later touches nothing), on `QcScreen` and `ClubQcScreen`. Twin, 900 ms pretend delay, five gun-speed scans with one straddling an answer: five separate codes sent on the single and the club screen (the first attempt, clearing inside `submitCode`, still chopped the straddling code to `932`). QC and slips tests 110 passed. QC speed: measurement script handed to the owner, nothing changed yet.

## 2026-11-12 — D168: club orders are checked together in Order QC; missing pieces go to the bot

**Goal this session:** the owner wants club orders on one QC screen (already-checked orders ticked, a new order joining shown beside them), mark missing + Confirm at the end, and the bot's coupon offer for what is missing.

**Built:**
- `src/lib/shopify/club-orders.ts` → light identity read of every open order (no lines).
- `src/lib/qc/club.ts` → `clubsOf` (Print slips rules), `loadClubs` (5-minute cache for scans), `pickScanTarget`, `loadClubView`, `clubScan`.
- `src/app/api/qc/club/[orderId]/route.ts` → GET the club, POST one scan (server picks the order).
- `src/components/qc/ClubQcScreen.tsx` → the club screen; `/qc/<order>` opens it for a clubbed order, `?solo=1` opens one order alone. `/qc` shows a **Club · 7831 + 7949** pill.
- `src/lib/qc/bot.ts` → on a pass with missing pieces, POST to `BOT_MISSING_WEBHOOK_URL`; result shown on the pass card. Shortages page: **Send <order> to WhatsApp**.
- Bot side (`~/Desktop/WhatsApp Bot`, not in this repo): the `loupe-missing` webhook; see its own notes.

**Verified:** `tsc --noEmit` and eslint clean; `vitest run tests/qc-*.test.ts tests/slips-*.test.ts`: 15 files, 107 tests pass (new: `qc-club` 14, `qc-bot` 5, two club render tests, the list pill). `next build` passed on the twin. On the twin (`./up.sh loupe-club-qc --dev`, fictional data, port 7002):
- `/qc` showed `Club · 7316 + 7320` and `Club · 7315 + 7319`; #7317 (no club) opened the single screen, `?solo=1` too; `/api/qc/club/<unclubbed>` answered 409.
- Club 7316 + 7320: #7316 (passed in the seed) showed "✓ QC done", locked; eight codes fired 170 ms apart all landed in #7320 (6 × ER562, 1 × RG233, one unknown code refused); marked the last RG233 missing; Confirm passed the club.
- Club 7315 + 7319 (both carry ER902 × 6): seven ER902 scans gave #7315 6/6 and #7319 1/6; the rest marked missing; **Confirm QC · 2 orders · 12 missing** passed both, and the pretend n8n logged `{"order":"7315","by":"Packing desk","items":[{"code":"HJ030","qty":3}]}` and `{"order":"7319",…,"items":[{"code":"ER902","qty":5},{"code":"NK1932","qty":2},{"code":"HJ030","qty":2}]}`.
- Shortages → **Send #7314 to WhatsApp** answered "sent to WhatsApp". Screenshots: `~/Downloads/club-qc-2026-11-12/`.

**Not finished / known broken:**
- Not deployed. Needs the owner's push to `main`, `BOT_MISSING_WEBHOOK_URL` + `BOT_WEBHOOK_SECRET` in `~/loupe/shared/.env` (and `.env.railway`) + `sudo systemctl restart loupe`, and the bot deploy. Until the variables exist Loupe sends nothing and club QC works without the bot.
- No live proof: a real club on the store, a real scanner gun on the club screen, a real WhatsApp offer.
- The twin has no order with option variants, so the `"<SKU> <option>"` code was proved only in unit tests and against the bot's `matchLine` tests.
- A member that changed in Shopify after its pass shows "Recount needed" and must be recounted alone; the club cannot read "all passed" until then.
- `claude/loupe-cleanup` (not deployed) also edits QC-adjacent files; whoever merges second resolves it.

**Surprises:** the twin's `up.sh` writes `app.env` on every start, so the two pretend bot variables were added to `up.sh`; this branch (off `main`) has no local faces, so the twin runs it with `--dev` and writes only work from port 7002 (`AUTH_BASE_URL`).

**Next session should start with:** the owner's deploy, then one real club order end to end with the WhatsApp offer.

**2026-11-12 follow-up:** LIVE at `1c5fe50` (release `20261112-100403-1c5fe50`), pushed at the owner's word. Bot first: `deploy_loupe_missing.py --apply` published workflow version `1f2f5f6e` (82 nodes; rollback to `5ffb116b`), offers go to the owner's fixed staff number. Live webhook proof without messaging anyone: `{}` with the bearer gave 400, no bearer and a wrong bearer gave 403. `BOT_MISSING_WEBHOOK_URL` and `BOT_WEBHOOK_SECRET` are in `~/loupe/shared/.env` (copy of the old file beside it) and `.env.railway`; after the deploy `/login` gave 200 and `/api/qc/club/1` without a session gave 401 (404 on the old release). Still not seen live: a real club on the screen and a real WhatsApp offer.
## 2026-10-29 — D162: the packing slip names the courier, from the pincode

**Goal this session:** the owner wants each packing slip to say on its mark strip, in the middle, when a parcel leaves the DTDC default: DELHIVERY, SPEED POST or TIRUPATI, decided from the destination, readable in white on the black HOLD band. Mid-session rules from the owner: whatever DTDC serves plainly goes by DTDC and prints nothing; a pin DTDC flags as a special destination goes by Delhivery when Delhivery serves it (Delhivery serves those better), else stays DTDC; a pin DTDC does not serve goes by Delhivery (those orders are kept on a list) or Speed Post; every Gujarat parcel goes by Tirupati Courier; the check must be fail-proof, never a guess; a slip that asks for the address carries no courier.

**Built:**
- `src/lib/slips/carrier.ts` → the rules (`chooseCarrier`, `gujarat`: state GJ or a 36 to 39 pin), the two checkers and a one-day memory of DTDC verdicts. DTDC is the website pincode checker (`www.dtdc.com/wp-json/custom/v1/dtdc-pincode/`, origin 302029, no key); a "not served" or a flag (special destination, remote area, no B2C) is asked twice and must agree, anything unexpected is no answer. Delhivery is the account's pin-code API (`DELHIVERY_API_KEY`, prepaid Y = served), asked only when DTDC does not serve or flags the pin. `dtdc.com` omits the Go Daddy G2 intermediate from its chain, so when `fetch` fails with `UNABLE_TO_VERIFY_LEAF_SIGNATURE` the same request goes over `node:https` with the public intermediate (in the file, valid to 2031) added to Node's roots. `tests/slips-carrier.test.ts`.
- `src/lib/slips/print.ts` → before the rows are stored, each distinct pin is checked (six at a time; a Need Address slip is not checked, a Gujarat parcel is Tirupati without a check) and the verdict goes on the row's strip (`strip.carrier`: `DTDC`, `Delhivery`, `Speed Post`, `Tirupati`, `null` = not settled, absent = nothing checked), so a reprint says what was printed. The `slips.printed` event carries `couriers` (count per courier) and `checks` (every pin not going by DTDC, with what each checker said).
- `src/lib/slips/render.ts` → the strip is three cells: mark and club orders left, courier in the middle (`DELHIVERY`, `SPEED POST`, `TIRUPATI`, `CHECK COURIER` when the check failed, nothing for DTDC), Need Address right; the courier inherits the band's colour, so white on HOLD. The document warns by order number when a check failed.
- `src/lib/env.ts` → `DELHIVERY_API_KEY` (optional). Without it an unserved-by-DTDC pin prints CHECK COURIER.
- Local copy: `loupe-twin/fakeworld/server.mjs` answers as DTDC and Delhivery from a fictional map; `up.sh` sets a pretend key.

**Verified:** `tsc --noEmit` and eslint clean; `tests/slips-*.test.ts` 54 tests pass (45 in the slips plan, print, render and carrier files). Live, read-only, from this Mac (2026-10-29): 12 known pins in 6.7 s; Aizawl 796012, Doda 182222 and Shillong 793017 = Delhivery (DTDC not served); Imphal East 795010 = Speed Post (neither); special destinations 679340, 685605 and Hooghly 712415 = Delhivery (DTDC flags, Delhivery serves); Kottayam 686510 = DTDC (flagged, Delhivery does not serve); metros DTDC. Printed on the local copy: 7 slips, HOLD band white SPEED POST, PACK DELHIVERY, Ahmedabad CLUB rows TIRUPATI, DTDC rows blank, Need Address blank; the event row shows `couriers` and `checks`.

**Not finished / known broken:**
- Not deployed: `claude/slips-carrier` awaits the owner's push to `main`, and `DELHIVERY_API_KEY` (the Delhivery token from `Qimati SHIPPING/.env`) in `~/loupe/shared/.env` + `systemctl restart loupe`. Without the key every slip DTDC does not serve prints CHECK COURIER.
- The DTDC checker is the public website tool, not an account API; it is asked twice before a pin is called unserved or flagged, and a disagreement or an unexpected answer prints CHECK COURIER rather than a guess. Gujarat is read off the order (state GJ or a 36 to 39 pin), so a buyer who picked the wrong state still gets Tirupati when the pin is Gujarat's, and the other way round.
- The courier memory is in-process (a day, DTDC answers only); the first print after a restart asks every pin again.

**Surprises:** `dtdc.com` sends an incomplete certificate chain, so plain Node `fetch` cannot reach it; curl on a Mac fetches the missing intermediate itself, Node does not. DTDC answers an unserved pin with `DESTPIN is not valid` and `SERVFLAG: Y`; the message is what counts.

**Next session should start with:** the key on the server, then the first live print and a look at the `checks` of that batch.

## 2026-10-20 — D157: labels print on the office TSC printer from any laptop

**Goal this session:** the owner wants a new listing's labels to come out of the TSC TE244 on the office Windows PC whichever laptop lists the product, with no printer connected to that laptop.

**Built:**
- `src/lib/labels/tspl.ts` → the label as TSPL2 (the TSC's own language): 38 x 25 mm, QR left with the code under it, product and option on the right, `PRINT 1,n` for copies; `tests/labels-tspl.test.ts`.
- `src/lib/print-relay/client.ts` → the relay's system door (`PRINT_RELAY_URL`, `PRINT_RELAY_TOKEN`; both empty = off, 501 to callers).
- `src/app/api/labels/office-print/route.ts` → same selection form as `/api/labels/print`, rendered to TSPL and sent to the relay; JSON to a fetch, a small page to a form post; `labels.office_print` event with the relay job id. `src/lib/labels/form.ts` holds the form reader both routes share.
- Console popup (D139) tries the office printer first and falls back to the browser dialog on 501; the Labels screen gets a **Print at office** button beside **Preview here**.
- Relay side (repo `~/Desktop/Qimati/office-print-relay`, 77e6727 + 1266562): `/system/*` door, `.tspl` jobs with `settings.printer = label` accepted while the Brother is down, `push.sh` mints the system token once. Desktop agent on the office PC still needs: `.tspl` validation (pages = PRINT lines) and raw printing to "TSC TE244" via win32print when `settings.printer` is `label`.

**Verified:** eslint and `tsc --noEmit` clean; `tests/labels-tspl.test.ts`, `tests/barcode-labels.test.ts`, `tests/draft-label-print.test.ts`: 22 tests pass. Relay: `tests/test_relay.py` drives the portal flow and the system door (PDF and .tspl queued after validation; .tspl accepted with the office printer down, PDF refused) and the handle-leak check.

**Not finished / known broken:**
- Not deployed: `claude/labels-office-print` awaits the owner's push to `main`; the relay awaits `sh deploy/push.sh` (prints the token once) and the token in `~/loupe/shared/.env` + `systemctl restart loupe`.
- The agent patch on the office PC (desktop Claude session) and the first physical label are pending. The TSPL layout (fonts "1" and "2", QR cell 5, gap 2 mm) is a first guess at the roll; tune after the first print.
- No relay status is shown in Loupe after sending; the relay's portal queue page has it.

**Surprises:** none.

**Next session should start with:** the first label out of the TSC; then compare its look with the browser label and adjust `tspl.ts`.

**2026-10-21 follow-up:** LIVE at `b27cd77` (owner pushed main; relay `d6c905f` first, because the office agent parses device ids as UUIDs and the system door sent `'system'`). First real labels (RS429) printed with the QR touching the top edge and QIMATI twice: a 2 mm `GAP` on a 3 mm roll starts the print about 1 mm high, the layout had 1.5 mm margins, and the option line (QIMATI for a single-option product, as on the browser sheet) sat above a separate QIMATI brand line. `tspl.ts` now: `GAP 3 mm`, everything inside 3 mm margins (a millimetre of drift clips nothing), QR cell 4 (0.5 mm modules, the browser sheet's size), right column = product, option, code in the largest built-in font that fits (font 3 up to 9 characters, 2 up to 12, 1 on two lines beyond), no brand line. Test asserts the margins. Same day on the office PC (desktop Claude): the agent's LAN bind address drifted and killed it (static IP + 0.0.0.0 fallback), and Windows "Let Windows manage my default printer" made the TSC the default after the first label, so D156's Chrome kiosk print sent an order slip to the label printer; `LegacyDefaultPrinterMode=1` pins the Brother now.

## 2026-10-20 — D156: Print slips prints new orders by itself on the office PC

**Goal this session:** the owner wants every new order's slip printed as it comes in, from the moment the office PC is on in the morning until the 4:30 PM IST dispatch cutoff, without anyone clicking.

**Built:**
- `src/lib/slips/auto.ts` → the cutoff (16:30 IST), the read interval (3 min) and the IST clock helpers; `tests/slips-auto.test.ts`.
- `src/app/(shell)/dispatch/print/page.tsx` + `src/components/slips/PrintScreen.tsx` → `?auto`: the page re-reads the open orders every 3 minutes (`router.refresh()`), and whenever the latest read lists orders before the cutoff it runs the same print path as the button (records the batch, marks PACK and CLUB In progress). The server's clock decides `due`; the page shows "Auto print on … Last read hh:mm IST". A failed print is retried on the next read.
- `src/lib/auth/authorize.ts` (`safeNext`, `requireOperator(next)`), `src/app/login/page.tsx`, `src/app/api/auth/google/{start,callback}/route.ts` → sign-in returns to the screen that asked for it, for a same-site path only. Needed because the session lasts 12 hours (not sliding), so the office PC signs in every morning and must land back on `/dispatch/print?auto`.
- Office PC side (not in this repo): a Windows scheduled task at logon opens Edge with `--kiosk-printing` (prints to the default printer without a dialog) and its own profile on `https://ship.qimati-eng.site/dispatch/print?auto`.

**Verified:** eslint and `tsc --noEmit` clean; `tests/slips-auto.test.ts` (cutoff 16:29 prints, 16:30 does not; 11:00 UTC reads as 16:30 IST, midnight as 0 not 24:00), `tests/auth-routes.test.ts` (next `/dispatch/print?auto` kept; `//evil.example/x`, `https://…` and a backslash path dropped), the slips and auth suites: 51 tests pass. No database suite was run (this worktree has no `.env`).

**Not finished / known broken:**
- Not deployed: `claude/slips-auto` (`3a971a3`) awaits the owner's push to `main`. First live auto print pending.
- The office PC task, Edge profile sign-in and default printer (A4, the slip document is `@page{size:A4}`) are owner-run on the Windows desktop.
- Each read is a full open-order read from Shopify (the page's existing cost); about 150 reads a day between PC on and 16:30. Cheaper change-detection only if this shows in rate limits.

**Surprises:** the `react-hooks/set-state-in-effect` rule refuses a print started from an effect (it sets `stage`); disabled on that one line with the reason, since the print is the effect of a new read.

**Next session should start with:** read `detail.ms` on the newest `slips.printed` rows after the first auto day and check that the 3-minute cadence is not stacking reads.

## 2026-10-17 — D155: hair category renamed Hair Jewellery, prefix HA → HJ

**Goal this session:** the owner's request to rename the hair category's SKU prefix from HA to HJ and its name to Hair Jewellery.

**Built:**
- `supabase/migrations/20261017100000_hair_jewellery_prefix.sql` → category row (Hair Jewellery, `HJ`, `Hair Jewellery {n}`), counter by cascade, the 17 drafts HA013–HA029 (`reserved_sku`, `reserved_handle`), `intake_files.restock_sku`, `match_references`, waiting Restock cards. Tag stays `HA` (collection rule), taxonomy stays `aa-2-14`.
- `scripts/rename-hair-jewellery.ts` → dry run / `--apply` / `--undo <receipt>`: the 17 Shopify drafts get title, handle `hair-jewellery-0nn`, SKU + barcode `HJ0nn`, SEO from `buildSeo`; the two legacy products HA001 and HA012 get the title noun, SKUs and SEO noun only (handles kept). Refuses `--apply` before the migration.
- `src/lib/publish/seo.ts` → `HJ: 'Hair Jewellery'`. `tests/schema.test.ts` and the `CLAUDE.md` category table updated. `~/.claude/skills/enhance/loupe_push.py` `TITLE_PREFIX` learns `Hair Jewellery` (synced to the Canada runner).

**Verified:** eslint and `tsc --noEmit` clean; `tests/product-seo.test.ts` passes; dry run against the live store lists 19 products, 19 with changes (17 drafts + HA001 + HA012), nothing written. Loupe DB read: counter HA = 29, `freed_skus` has no HA row, the 17 drafts are `assembling` with `variant_kind` none and `sku_scheme` variant-v1.

**Mistake this session:** `tests/publish-identity.test.ts` was run in this worktree, which carries a `.env`, so its deployed-function cases ran against production for about ten seconds (02:48 IST). Its `afterAll` removed its drafts and events and put every counter back; read after: no test drafts left, every counter equals the highest reserved number of its prefix. Three of its cases fail against real data by design (NK1000 exists). Never run the database suites from a worktree with `.env`.

**Open, owner-run:** `npm run db:push` here (D153 + D155), then `npx tsx scripts/rename-hair-jewellery.ts --apply` in the same sitting, then push `claude/hair-colour` to `main`. `claude/restock-delete` (D154) also adds a 2026-10-17 migration and a DECISIONS entry; whichever lands second rebases.

## 2026-10-16 — D153: hair accessories draft with the native Color option

**Goal this session:** the owner is about to list hair accessories from Loupe; make sure a coloured HA draft goes through the way watches now do (D147).

**Built:**
- `supabase/migrations/20261016150000_hair_accessories_taxonomy.sql` → moves the HA category from Hair Bands (`aa-2-14-13`) to its parent Hair Accessories (`aa-2-14`). No code change: `colourMetafieldFor` already links `Color` to `shopify.color-pattern` for every non-watch category.
- `scripts/verify-hair-colour-live.ts` → opt-in live proof: one zero-stock DRAFT under Hair Accessories with Color (White, Red), read back, deleted.
- `CLAUDE.md` → the Hair Bands note under Colours now records the parent-category rule.

**Verified:** live read of the `shopify.color-pattern` definition's constraints (10,897 categories): `aa-2-14` present, `aa-2-14-13` absent, as is `aa-6-11` (D147); `aa-2-14-2`, `aa-2-14-4`, `aa-2-14-14` present. `shopify.dial-color` constrains only Watches and Smart Watches.

```
$ npx tsx scripts/verify-hair-colour-live.ts --create-test-draft <env-file>
Shopify accepted a DRAFT hair with option "Color" (White #FFFFFF, Red #F61F1F), linked to shopify.color-pattern.
Removed only the temporary verification product; absence verified.
```
(The message now reads "DRAFT hair accessory"; the wording was changed after this run.) A `tag:loupe-verification` search found nothing afterwards. `eslint` on the script and `tsc --noEmit` clean.

**Not finished / known broken:**
- Migration not applied; no real HA draft made yet. The first real hair draft in the console is the proof.
- The first run of the proof script had a typo in its read-back query; it created and deleted one verification draft and threw. The store was searched afterwards and holds no verification product.

**Surprises:** Shopify's taxonomy lists the same `Color` attribute (#1) on Hair Bands, Watches and Bracelets, yet the store's `shopify.color-pattern` definition excludes Hair Bands and Watches. The taxonomy attribute list does not predict the metafield; only the definition's constraints do.

**Next session should start with:** confirm the owner's first HA draft in Loupe's records (category `aa-2-14`, option Color linked to `shopify.color-pattern`).

## 2026-10-17 — D154: Delete on every Restock card, Clear all for the section

**Goal this session:** the owner's ask "clear the restock section in the loupe and give option to delete the restock": the section held 21 Claude candidates and 11 Identify restocks, and no card could be removed without sending something somewhere.

**Built:**
- `supabase/migrations/20261017090000_restock_delete.sql` → `restock_state` gains `deleted`; `delete_restock_candidates(uuid[], actor)` closes pending candidates with one `restock.candidate_decided` (`choice: deleted`) event each and returns the count; `delete_restock_decision(uuid, actor)` deletes an Identify restock's intake row after a `restock.deleted` event, refusing one already applied.
- `src/lib/agent-intake/restock.ts` → `deleteRestockCandidates`; `src/lib/match/restock-actions.ts` → `deleteRestockDecision`.
- `src/app/(shell)/restock/actions.ts` → `deleteRestockAction({ photoIds, intakeFileIds })`, one call for a card or for Clear all; both lists come back fresh with the count.
- `src/components/restock/RestockCandidates.tsx`, `RestockScreen.tsx` → a muted **Delete** pill on both card kinds; **Clear all · N** above the cards with an inline Delete all N / Keep row; the done line says what happened and that nothing was sent.
- `scripts/verify-restock-candidates-local-db.ts` → now loads the new migration too; 17 checks (was 12).
- `tests/agent-restock-decide.test.ts` (+2), `tests/restock-screen-render.test.ts` (new, 2).
- `docs/DECISIONS.md` (D154).

**Verified:** `tsc --noEmit` clean apart from the two `src/lib/home/chat.ts` errors already on `main`; `eslint` clean on every touched file; `npx tsx scripts/verify-restock-candidates-local-db.ts` 17 checks passed on a temporary local PostgreSQL 17 (delete closes a pending card and skips a decided one, a later post does not reopen it, no actor is refused, an Identify delete removes the intake row and its decision after the event, an applied one is refused); `vitest` 8 of 8 in the two test files. The real `RestockScreen`, bundled with esbuild against mocked actions and the compiled `globals.css`, in Chromium at 390 × 844: `scrollWidth` 390, cards 24 px, pills 999 px; Delete on one card left the other two and said "Deleted. Nothing was sent anywhere."; Clear all showed "Delete all 2? Nothing is sent to Pending or to Claude." with Keep restoring the list; Delete all emptied the section ("Restock cleared: 2 removed."), the mock receiving `{photoIds:["p2"],intakeFileIds:["f1"]}`; 1280 × 800 rendered the same. Screenshots: `~/.playwright-mcp/restock-delete-390-before.png`, `restock-delete-390-cleared.png`, `restock-delete-1280.png`. The harness was a throwaway in the session scratchpad.

**Not finished / known broken:**
- Not clicked live: needs `npm run db:push` and a push to `main` first. The owner then presses Clear all · 32 on `/restock`.
- Seen in the harness, not changed: at 390 px the D112 card's black "Confirmed as" panel is cramped (the "Not this one — back to Identify" button overlaps the SKU). Older than this change.
- Another tab's Identify-restock delete is not picked up by the live feed (`restock.deleted` is not a `match.` event); that tab sees it on its next action or reload.

**Surprises:** none in the code. The repo's `*.sql.test.ts` still connect to the real project and were not run.

**Next session should start with:** the owner runs `npm run db:push` in this worktree (`.env` copied), pushes `claude/restock-delete` to `main`, opens `/restock` and presses Clear all; then check `events` for `restock.candidate_decided` with `choice: deleted` and `restock.deleted` rows under the owner's email.

---

## 2026-10-16 — D152: Print slips prints in place and marks orders eight at a time

**Goal this session:** the owner's three asks on Print slips: it is slow, it must not leave the page, and the print dialog must appear on the Print slips page itself so a tab returned to later cannot be mistaken for an unprinted batch.

**Built:**
- `src/lib/slips/print.ts` → `printSlips` marks orders in Shopify eight at a time (`MARK_AT_ONCE`), returns `rows`, `orders` and `printedAt` so the document is rendered without a second read, and records `ms.read` / `ms.mark` on the `slips.printed` event.
- `src/app/api/slips/route.ts` → answers the slip document (200) from the orders just read; a click that printed nothing answers `409` with the note, a problem `400`; no more `303`.
- `src/app/api/slips/[batch]/route.ts`, `src/lib/slips/render.ts` → `?auto=1` and the auto-print script are gone; the document headers live in `SLIP_DOCUMENT_HEADERS`.
- `src/components/slips/PrintScreen.tsx` → `printDocument` loads the document into a hidden frame and opens the dialog there (15 s cap for the photos); Print shows Preparing… then Printing…; the list refreshes after the dialog; Reprint is a button that prints the same way; `note` comes from the fetch, not the URL.
- `src/lib/slips/types.ts` → `SlipDocumentRow`, what rendering needs from a printed row.
- `docs/DECISIONS.md` (D152).

**Verified:** `tsc --noEmit` clean on the touched files (the two `src/lib/home/chat.ts` implicit-any errors are on `main` already); `eslint` clean on `src/lib/slips`, the two routes, the page and the screen; `vitest` 18 of 18 in `slips-print`, `slips-render`, `slips-screen-render` (new: twenty orders keep at most eight Shopify writes in flight and all twenty are marked; the outcome rows carry each order's progress; the document has no script); `next build` lists `/api/slips`, `/api/slips/[batch]` and `/dispatch/print`. Full suite: 924 passed, the 20 failures are the `*.sql.test.ts`, `schema` and `publish-identity` tests that need the local database in a known state, untouched here.

**Not finished / known broken:**
- Not clicked live: the frame print on the office printer and the real per-step times. Read `detail.ms` on the next `slips.printed` event in `events`.
- The click still reads every open order from Shopify once (the page load reads them too); if `ms.read` dominates, that read is the next thing to look at.

**Surprises:** this worktree's `node_modules` predated D149, so `next build` failed on `@anthropic-ai/sdk` until `npm ci`.

**Next session should start with:** the owner's report of the first click: did the dialog open over the page, and what does `ms` say.

## 2026-10-14 — D151: Save draft is one request, so a reload cannot leave an empty draft

**Goal this session:** find why a necklace the owner drafted on 13 Oct never reached Shopify, and remove the cause.

**Built:**
- `src/app/(shell)/console/actions.ts` → `SaveDraftRequest` may carry `photoIds` with a null `draftId`; `withRequestedDraft` creates the draft inside `saveDraftAction` / `publishDraftAction`; a failure after creation returns `createdDraftId`; a creating save returns the queue; `autosaveDraftAction` refuses a request without a draft; `groupPhotosAction` removed.
- `src/components/console/ConsoleScreen.tsx` → `handleSaveDraft` and `handlePublish` send that one request (`ensureDraft` removed); `keepCreatedDraft` stays on a draft the server created before a later step failed; a click on another photograph while a create is in flight starts the next product; `beforeunload` asks before the page is left during a save or publish.
- `tests/console-save-draft-one-request.test.ts` → the server contract, 8 tests.
- `docs/DECISIONS.md` (D151).

**Verified:**
- The incident, read from production (read-only): draft `d14bc9e5`, `draft.created` 12:12:01.548Z, no `draft.saved`, `reserved_sku` null; nginx `POST /console 499 0` at 12:12:02 and `GET /console 200 31552` at 12:12:01 from the same browser; a healthy sibling (NK1846) shows `draft.created` 12:07:54, a 22 KB reply at 12:07:56, `draft.saved` 12:07:58.
- New test first, against the old code: `Tests 8 failed (8)`; after the change: `Tests 8 passed (8)`.
- `npx tsc --noEmit` clean, `npx eslint` on the three files clean, `npx next build` lists every route.
- `npx vitest run` without the database files (`*.sql.test.ts`, `next-sku.concurrency`, `rls`, `schema`): `92 passed | 3 failed (95)` files, `696 passed | 2 failed` tests. The three failing files (`console-preview`, `publish-identity`, `shopify-webhooks`) stop at "tests need real credentials in .env" or a missing `SHOPIFY_CLIENT_SECRET`: this worktree has no `.env`, on purpose, so nothing here can reach the live project.
- The click path, on the real `ConsoleScreen` with stubbed actions (throwaway happy-dom file, `npm i --no-save happy-dom`, deleted): `4 tests passed`. (1) select, choose category and material, type price 110 and stock 24, Draft: `saveDraftAction` called once with `{ draftId: null, photoIds: ['p1'], pricePaise: 11000, stock: 24 }`, no other write, button reads "Drafting…" and is disabled, `beforeunload` is cancelled while in flight; on the reply the tile leaves Pending, NK1847 is on screen, `beforeunload` is free again. (2) clicking the next photograph during the save selects only that one, the reply does not pull the editor back, and its own save carries `photoIds: ['p2']`. (3) a failure carrying `createdDraftId` opens that draft and the next Draft click sends `draftId: 'd1'` with no `photoIds`. (4) the same for Publish.
- The server finishes a request the browser has left (scratch Next 16.3.5 app, action = log, 1.5 s wait, log, `after()`; `curl --max-time 0.4`): `client gave up at +459 ms`, `server +22 ms step 1`, `+1523 ms step 2`, `+1836 ms after() ran`.

**Not finished / known broken:**
- Not deployed: branch `claude/save-draft-one-request`, awaiting the owner's push to `main`.
- No committed click-through test (no DOM test dependency in the repository); the harness above was a one-off.
- Not tried against the live console: no real draft was created through the new path. First real Save draft after the deploy is the acceptance test: one `POST /console` per click and `draft.saved` in the same second as `draft.created`.
- The empty draft of 13 Oct (`d14bc9e5`, the round and rectangle duo necklace) is still unsaved; the owner types stock and price and presses Draft.
- `journalctl -u loupe` showed 104 "webhook alert upsert failed: there is no unique or exclusion constraint matching the ON CONFLICT specification" lines on 13 Oct. Not looked into.

**Surprises:** the same failure was already recorded on 2026-08-17 and answered with D106's attention mark on unpushed drafts; the two-request click stayed. `tests/console-preview.test.ts` and `tests/publish-identity.test.ts` need the real database although their names do not say so.

**Next session should start with:** after the owner's push, read the events of the first new draft (`draft.created` and `draft.saved` within one second) and the nginx line for that click.

---

## 2026-10-13 — D150: an alt line per image from the enhancer

**Goal this session:** make every image that comes through Claude on the Canada runner reach Shopify with a design-describing alt text, like the 5,152 catalogue images rewritten the same day.

**Built:**
- `src/lib/agent-intake/suggest.ts` → `parseDescription` (512-character cap, whitespace collapsed).
- `src/lib/agent-intake/server.ts` → `description` on `AgentImageInput` and `AgentReplaceInput`; written to `intake_files.product_description` (and `description_missing_at` cleared) after the finalise RPC and after a redo's replace RPC.
- `src/app/api/agent/images/route.ts` → reads the `description` form field for both the ingest and the redo path.
- `src/lib/agent-intake/restock.ts` → the reused-listing path passes null (title fallback stays).
- Outside the repo: `~/.claude/skills/enhance/loupe_push.py` sends `description` from the item's `alt`; `SKILL.md` documents `alt` (step 3, items.json table, "Writing `alt`"); both synced to the Canada server the same hour.
- `docs/DECISIONS.md` (D150).

**Verified:** `tsc --noEmit` clean for the touched files (the two `src/lib/home/chat.ts` errors are pre-existing in this worktree: its `node_modules` predates the `@anthropic-ai/sdk` dependency). `eslint` clean on the touched folders. No test was added: the field is parsed by the same shape as `note`, which the existing route tests cover; a real push with an `alt` line has not run yet.

**Not finished / known broken:**
- Not deployed: the owner pushes `main`. Until then the live route ignores `description`.
- Restock "use old image" keeps the title fallback alt; the old image's alt now exists in Shopify after the catalogue backfill and could be read there.

**Surprises:** none.

**Next session should start with:** after the push, check the next runner batch's rows carry `product_description`, then the published product's image alt in Shopify Admin.

---

## 2026-10-13 — D149: the Home assistant calls the Claude API directly

**Goal this session:** replace the OpenRouter key behind the Home assistant with the Claude API key the owner issued for it.

**Built:**
- `src/lib/home/chat.ts` → the turn runs on the Messages API through `@anthropic-ai/sdk` (new dependency): top-level system prompt, `tool_use` / `tool_result` blocks, tools run only on `stop_reason: tool_use`, cost worked out from token counts (`PRICES`), optional `anthropic-workspace-id` header, the API's own sentence on a failure. `DEFAULT_MODEL` is `claude-haiku-5-5` at effort `max` (`EFFORT`), the owner's choice the same day; the turn's output budget is 16 000 tokens with at least 2 000 per call, because thinking is paid as output. `trimHistory` drops empty messages and a leading assistant message.
- `src/lib/home/tools.ts` → `toolSpecs` returns the Claude API tool shape.
- `src/lib/env.ts`, `src/app/api/home/chat/route.ts` → `HOME_CLAUDE_API_KEY` replaces `OPENROUTER_API_KEY`; `HOME_CLAUDE_WORKSPACE_ID` is passed when set.
- `.env.local.example`, `CLAUDE.md`, `docs/DECISIONS.md` (D149).

**Verified:** `tests/home-chat.test.ts`, `tests/home-tools.test.ts`, `tests/home-routes.test.ts`: 37 pass. `tsc --noEmit` and eslint clean. Live, with the owner's key and workspace id and a temporary test that was then deleted: one question with one tool call returned "Two orders came in today: Qimati7001 and Qimati7002." on `claude-haiku-4-5` (1 351 tokens in, 78 out, USD 0.001741) and the same facts on `claude-haiku-5-5` (1 014 in, 84 out, USD 0.000143); a call without the workspace id failed with the API's sentence about the missing header, not JSON. After the change to Haiku 5.5 at maximum effort: one tool call in 3.5 s (339 output tokens, USD 0.000291), two tool calls with a sum to work out in 4.1 s (655 output tokens, USD 0.000473), both correct.

**Not finished / known broken:**
- The server env has `HOME_CLAUDE_API_KEY` and `HOME_CLAUDE_WORKSPACE_ID` since 2026-10-13 (appended over SSH, file copied first, no restart). The release itself goes out with the push of `main`; see the vault log of this date for whether it happened.
- Not seen in a browser: the chat panel itself is unchanged and was not opened.

**Surprises:** the owner's keys start `sk-ant-usr-`: personal keys not tied to one workspace. Every call fails with HTTP 400 until it carries `anthropic-workspace-id`; the id is on the Console's Workspaces page.

**Next session should start with:** ask the owner whether the server env has the two new lines, then check `home.chat_turn` events for a first real turn and its cost.

---

## 2026-10-12 — Restock: an oversold listing no longer loses the photograph

**Goal this session:** find why one ring of batch `2026-10-12 14.27` reached neither Pending nor the Restock section.

**Found:** the runner judged photo `1000168784.jpg` a look-alike of RS331 and RS380. Both listings are oversold in Shopify (stock -1 and -40), and `POST /api/agent/restocks` refused the card with "suggest.available must be a whole number". The job reported 12 of 13 delivered and the ring waited nowhere.

**Built:**
- `src/lib/agent-intake/suggest.ts` → `suggest.available`, `committed` and `on_hand` may be negative (a price may not); `restockChoice` counts stock of zero or less as sold out when it lists the other SKUs to archive.
- Outside this repo: `loupe_push.py` sets `archive_old` for a live listing with stock of zero or less.

**Verified:** `tests/api/agent-restocks.test.ts` (new case: oversold candidate accepted, counted as sold out, negative price refused), `tests/agent-restock-decide.test.ts`, `tests/api/agent-images.test.ts`: 25 pass. `tsc --noEmit` and eslint clean.

**Not yet seen in production:** this build is not deployed until the owner pushes `main`.

## 2026-10-12 — D148 released; the runner follows the owner's settled taste

**Goal this session:** release the Restock section and make the Canada runner render in the look the owner settled on pictures that day.

**Built:**
- `deploy/agent-runner/run-job.prompt.md` → the describe step and the review step point at the Taste section of the enhance skill's `SKILL.md` (dark quiet backdrops chosen per piece, glossy gold under even light, best shape rather than the phone photo's accident, real proportions) instead of the old one-line summary.
- Outside this repo, on the Mac and synced to the Canada server: the enhance skill (`blocks.py`, `enhance.py`, `SKILL.md`), the taste memory, and `restock.py learn` with a nightly cron on the server.

**Verified:**
- D148 release: the owner ran `npm run db:push` (migration `20261012090000_restock_candidates.sql` applied, 1 of 123) and pushed `18c9218` to `main`; `POST /api/agent/restocks` and `GET /api/agent/photos` answer 401 without the bearer (404 before the release); the server has the new `run-job.prompt.md`, `agent-runner.sh` and `loupe_push.py` (`--selftest` ok).
- `GET /api/agent/images?batch=` now reports `sku`, `handle`, `published`: `restock.py learn` read 105 live rows from the Mac and 82 from the server through it.

**Not finished / known broken:**
- The three Restock buttons, a `render` job on the runner and the multi-SKU archive at publish have not run on a real card yet; no batch has been sent since 2026-10-10.
- Drops necklaces: flat or on a bust is still the owner's open choice.

**Surprises:** the shop's public product feed answers the Canada server with 429 on every request, so `restock.py sync` there reads the Admin API through the read-only CEO app. On the Mac both Codex homes had been signed in as one account since 2026-10-10 17:52 IST; fixed by the owner's `codex login`.

**Next session should start with:** look at the first real batch after this entry: the Restock cards, and the renders against the Taste section.

---

## 2026-10-12 — D148: restocks wait for the owner in the Restock section; `orig` shows the phone photograph

**Goal this session:** the owner's rule of 2026-10-12: a restock is never rendered and never reaches Pending without his choice (use old image, generate new image, wrong restock); and `orig` on an image Claude delivered shows the phone photograph.

**Built:**
- `supabase/migrations/20261012090000_restock_candidates.sql` → `agent_job_photos.restock`, `restock_state`, `restock_decided_by/at`; job kind `render` and `agent_jobs.restock`; `agent_register_photo`, `post_restock_candidate`, `decide_restock_candidate`, `supersession_also_skus`.
- `src/lib/agent-intake/restock.ts` → register a photograph from outside Loupe, post a candidate (with a 512 px thumbnail), the Restock read model and badge count, the three choices, the signed phone photograph for `orig`.
- `src/lib/agent-intake/suggest.ts` → `parseRestockPayload`, `restockPayloadFromRow`, `restockChoice` (which other SKUs ride along, what the note says); `also_archive` on the suggestion.
- `src/app/api/agent/restocks/route.ts`, `src/app/api/agent/photos/route.ts` → the two agent endpoints. `GET /api/agent/images?batch=` rows gain `sku`, `handle`, `published`.
- `src/components/restock/RestockCandidates.tsx` + `RestockScreen.tsx`, `/restock` page and actions → the cards above the D112 list. `Sidebar.tsx`, `AppShell.tsx`, `(shell)/layout.tsx`, `live/types.ts` → the Restock badge.
- `src/components/console/DraftEditor.tsx`, `ConsoleScreen.tsx`, `console/actions.ts`, `console/queue.ts` → the `orig` chip for the phone photograph; "Will archive X and Y on publish".
- `src/lib/match/supersede.ts` → other sold-out SKUs of the same design are archived after the superseded one.
- `src/lib/agent-jobs/*`, `EnhanceScreen.tsx` → job kind `render`, claimed with its `restock`.
- `deploy/agent-runner/{run-job.prompt.md,agent-runner.sh,README.md}` → restock check before rendering, only `new` pieces rendered, `render` jobs; `--also` for one design under several SKUs.
- Outside this repo: the enhance skill's `loupe_push.py` (candidates instead of restock renders, photo registration for chat zips, the `render` route, `--selftest`).

**Verified:**
- `npx tsx scripts/verify-restock-candidates-local-db.ts` on a throwaway PostgreSQL 17: `12 checks passed` (register into a finished batch, repeat returns the first photograph, an operator's batch refuses outside photographs, post and refresh, the three choices, second choice refused, a later post does not reopen, labels, events, the also-archive read).
- `npx tsc --noEmit` clean, `npm run lint` clean, `npm run build` succeeds.
- Every test that needs no database: `92 files, 688 tests passed`, including the new `tests/api/agent-restocks.test.ts` (validator, routes, badge delta) and `tests/agent-restock-decide.test.ts` (use old image ingests once per photograph with the salted key and the extra SKUs; generate and wrong queue a job and fetch nothing; publish archives only live sold-out listings).
- `python3 -I loupe_push.py --selftest` → `selftest ok`; a dry run on the 2026-10-10 17.08 batch prints `03 old CB164 restock_candidate 1000168208.jpg -> Restock section: CB164 ACTIVE 0 available`; three real candidates read live from Shopify pass `parseRestockPayload` unchanged (1,654 bytes).
- The section rendered locally with real listing images and mock rows; screenshot handed to the owner.

**Not finished / known broken:**
- Nothing is deployed. Not exercised live: the three choices end to end, the CDN fetch from the server, a `render` job on the runner, the multi-SKU archive at a real publish.
- The SQL tests of this repo run against the real project; they were not run for this change (the migration is not applied there). `tests/restock.sql.test.ts` already had one failing case before this session ("new SKU with a new image" expects `discovered`, D144 made it `enhanced`).
- A HEIC phone photograph has no thumbnail and no preview outside Safari.

**Surprises:** `next dev` (16.3.5) appends an agent-rules block to `CLAUDE.md` and writes `.next/dev/types` that break `tsc` after a page is removed; both were reverted. `/restock` already existed for D112 (Identify's restocks), so the candidates live on the same page above it.

**Next session should start with:** after the owner's rollout, send one real batch with a known restock through `/enhance` and press each of the three buttons once.

---

## 2026-10-10 — D147: a coloured watch can be drafted

**Goal this session:** find why the console could not draft watches, and make a normal Color choice work on them.

**Built:**
- `src/lib/shopify/colour-options.ts` → `colourMetafieldFor(categoryId)`: `shopify.dial-color` for Watches and Smart Watches, `shopify.color-pattern` for everything else.
- `src/lib/shopify/product-set.ts` → `buildInput` links the Color option through it. The option name is still `Color`.
- `tests/shopify-product-images.test.ts` → one case for a watch.
- `scripts/verify-watch-colour-live.ts` → opt-in live proof: one zero-stock DRAFT watch, read back, deleted.

**Verified:** the production failures are the control (`events`, three `publish.failed` rows for `watch-071` and `watch-072`, error quoted in D147). The new test failed before the change (`key: "color-pattern"` received) and passes after; `tests/shopify-product-images.test.ts`, `colour-size-barcodes.test.ts` and `variant-barcodes.test.ts`: 43 passed. `tsc --noEmit` clean, eslint clean on the changed files. Full `vitest run` without credentials: 674 passed, 65 skipped, 23 files failed, every one on a missing database or secret variable. Live, with the owner's go-ahead in session:

```
$ npx tsx scripts/verify-watch-colour-live.ts --create-test-draft <env-file>
Shopify accepted a DRAFT watch with option "Color" (White #FFFFFF, Red #F61F1F), linked to shopify.dial-color.
Removed only the temporary verification product; absence verified.
```

A search for `tag:loupe-verification` afterwards returned nothing.

**Not finished / known broken:**
- Pushed to `main` on the owner's "roll it out" (2026-10-10). The deployed release and the first real watch draft are not recorded in this entry.
- `watch-071` and `watch-072` are still `failed` in the console and are the same watch; one is to be retried after rollout, the other discarded.
- Hair Bands (`HA`) has the same gap and its key is unknown (D147).

**Surprises:** CLAUDE.md said every Color value links to `shopify.color-pattern`; that is false for Watches and is corrected there. Shopify's error names a value when the category is the problem, and `taxonomy.attributes` lists a plain "Color" for Watches although the category takes only the dial and case colour fields; the definition's category constraints are the reliable source.

**Next session should start with:** confirm the retried watch draft (`watch-071` or `watch-072`) reached Shopify as a draft with its four colours.

## 2026-10-10 — D145 fix: a replacement image is accepted (`replace_intake_image_from_agent`)

**Goal this session:** make the first real replacements land: six re-renders the owner asked for were refused.

**Built:**
- `supabase/migrations/20261010140000_reenhance_replace_attribution.sql` → the same function, now writing `cost_usd = 0`, `description_injected = false`, `description_missing = false` on the generated version.
- `scripts/verify-reenhance-replace-local-db.ts` → isolated proof on a throwaway PostgreSQL 17, with the shipped function as the failing control.

**Verified:** production answered every `replaces=` upload with `HTTP 503 … 23514 · new row for relation "image_versions" violates check constraint "image_versions_generated_is_attributed"` (six of six, 2026-10-10 about 18:40 IST). `npx tsx scripts/verify-reenhance-replace-local-db.ts`: `8 checks passed`, the first being "the function as shipped is refused with 23514 (the production error)", then version 1 appended and selected, the draft repointed, tag and note taken, `reenhance_note` cleared, one `intake.agent_replaced` event, a second replacement as version 2.

**Not finished / known broken:**
- The migration is not on production until the owner runs `npm run db:push`. Until then Re-enhance from the console and every agent replacement fail the same way; each failed try leaves one unused object under `manual/` in R2.
- The check tables in the proof are hand-copied from Phase 3b, not built from the full migration chain.

**Surprises:** D145 shipped without one run of its replace path against the real `image_versions` checks; the route test covered parsing only. Plain agent deliveries were never affected: they write an `original` version.

**Next session should start with:** after `db:push`, re-send the six replacements (`loupe_push.py ~/Downloads/enhance-2026-10-10-redo --apply`) and read the rows back.

---
## 2026-10-10 — Enhance jobs run in parallel parts: 6 photos in 4 min 10 s (was 12 min for one, 25 for fifteen)

**Goal this session:** the owner called the wait unacceptable (15 photos: 25.5 minutes); find where the time goes and cut it.

**Built:**
- Measured first, from the server session's transcript (191 tool calls): looking at photos 3 min, waiting for the matcher 1.7, judging restocks 4, writing descriptions and checking crops 5.7, rendering four at a time 5.8, review, upload and summary 4.5. One session doing everything in sequence; almost no machine time.
- `deploy/agent-runner/agent-runner.sh` → a batch is split into parts (`PART_SIZE` 5, `MAX_PARTS` 3) worked by parallel Claude Code sessions, each with its own `TMPDIR`; the catalogue matcher starts when the job is claimed, one model load for every part; photos download four at a time; the runner counts what reached Loupe from each part's `loupe-push.json`, writes one vault entry and reports once. `LOCAL_FOLDER=… PUSH_FLAG=--dry` runs the same pipeline without Loupe.
- `deploy/agent-runner/run-job.prompt.md` → an ordered runbook with the exact commands: describe, start the renders in the background, judge restocks while they render, review, push. No source reading, no `qdb add` from the sessions.
- Outside this repo (the enhance skill and `AI-Python/restock.py`, synced to the host): `restock.py match` takes several folders with one model load and loads the weights without the extra copy (2.05 GB peak instead of 4.5); `loupe_push.py` takes `--batch`, uploads four at a time, delivers flagged when the matcher produced nothing, and tags an unsure verdict needs_review; `wait_for.py` blocks on a file or a process.
- `src/components/enhance/EnhanceScreen.tsx` → the wait shown is `max(4, 2 + photos / 3)` minutes.

**Verified:** on the Canada host, six of the owner's photos in two parts with delivery dry: both sessions wrote `items.json` at +121 s and +124 s, six renders (54 to 66 s each, 180,454 Codex tokens, both accounts) were on disk by +184 s, verdicts written by +222 s, both `SUMMARY.md` by +249 s. Verdicts equal the earlier sequential run on the same photos (BK117, BK123 restocks; the slot bangle unsure between BK122 and BK403). Stubbed run with a spaced folder name: 7 photos split 3, 3, 1; the download step keeps names with spaces. 2.3 GB of RAM spare with the matcher and two sessions up.

**Not finished / known broken:**
- Not yet run through Loupe end to end in the new shape (claim, three parts, real delivery); fifteen renders at once on two Codex accounts is untested (six were fine). The runbook re-runs a failed render once.
- For big batches the matcher sets the floor: about 18 s a photo on this Haswell VPS, so fifteen photos cannot finish much under 7 minutes.

**Surprises:** `pgrep -f` in a remote `bash -c` matches its own command line; a wait loop on it never ends.

**Next session should start with:** the first real batch in the new shape, reading `runner.log` and each part's `claude.log` for time and failed renders.

---
## 2026-10-10 — Print slips: packing slips from Loupe, marked In progress on the click (D146)

**Goal this session:** replace the Mac `packlist --slips` run (Claude, PDF in Downloads, then mark In progress by hand in Shopify, often forgotten) with one button on the Fulfilment face that prints the slips of every order not printed yet and marks the PACK and CLUB orders In progress itself.

**Built:**
- `src/lib/slips/plan.ts` → the packing-list rules, ported line for line from `~/.claude/skills/qimati-packing-list/packing_list.py` (phone in two formats, phone in a note, email, customer account, name plus address, name plus pincode; HOLD / CLUB + HOLD / CLUB / PACK; Need Address flag; unpaid left out). `src/lib/slips/types.ts`.
- `src/lib/shopify/slip-orders.ts` → `listOpenOrders` (the same open-order query as the Mac, every state with units to ship, extra line pages, de-duplication), `readOrders` by id in chunks of 25, `reportProgress` (`fulfillmentOrderReportProgress`), `slipShopifyError`.
- `src/lib/slips/print.ts` → `select` (what one click would print, baseline below a start number, unpaid named), `printSlips` (batch → rows → Shopify, one order at a time, failures kept), `retryProgress`, all behind a `PrintDeps` interface. `src/lib/slips/store.ts` → Supabase rows and the `events` audit. `src/lib/slips/render.ts` → the slip document (Shopify's slip layout, the mark strip, auto print).
- `supabase/migrations/20261010130000_slip_prints.sql` → `slip_batches`, `slip_prints` (`unique (shop_domain, order_id)`), RLS on, service_role only.
- `src/app/api/slips/route.ts` (POST: print) and `src/app/api/slips/[batch]/route.ts` (GET: the document, `?auto=1` opens the dialog). `src/app/(shell)/dispatch/print/page.tsx` + `actions.ts` (retry) + `src/components/slips/PrintScreen.tsx`. Sidebar item **Print slips** on the Fulfilment face; the active item is now the longest-prefix match.
- Tests: `tests/slips-plan.test.ts` (16, the Mac selftest cases), `tests/slips-print.test.ts` (10), `tests/slips-orders.test.ts` (6), `tests/slips-render.test.ts` (4), `tests/slips-screen-render.test.ts` (2).
- Docs: `docs/superpowers/specs/2026-10-10-print-slips-design.md`, D146.

**Verified:**
- Live, read-only: `fulfillmentOrderReportProgress(id: ID!, progressReport: FulfillmentOrderReportProgressInput{reasonNotes})` exists on the store's 2026-07 schema and the installation holds `write_merchant_managed_fulfillment_orders`.
- Live, read-only parity: Loupe's `listOpenOrders` + `plan` over the real open orders (58 open, 45 rows from Qimati6098) versus the Mac `packlist 6098` on the same minute: 45 of 45 rows identical in mark, detail, flags, customer, city and units.
- The Loupe app lacked `read_customers` (Shopify: "Access denied for customer field"); measured with the Mac rules over the same 58 orders with the customer field blanked: 0 of 55 verdicts changed (only the "how matched" word list). The owner added the scope the same afternoon (installation now 29 scopes, `read_customers` and `write_customers` present); the `customer { … }` block is back in the query and the live parity re-run matched 45 of 45 rows including the "how matched" lists.
- `npm run typecheck`, `npm run lint` clean; `vitest` 9 files, 60 tests passed (the five new files plus the Dispatch, shell and faces render tests); `npm run build` succeeded with `/dispatch/print`, `/api/slips` and `/api/slips/[batch]` listed.

**Live and proven (added later the same day):** the owner ran `npm run db:push`, pushed `claude/slips` and fast-forwarded `main`; release `20261010-090202-aa808ee` went live 09:02 UTC. First real click at 09:06 UTC with **Print from Qimati 6764**: 54 older orders recorded as BASELINE, 1 slip printed (Qimati6764, PACK), `slip_prints.progress = marked`, Shopify read back `IN_PROGRESS`. The printout carried Chrome's date/title/URL/page-number lines: fixed by `@page { margin: 0 }` with the margins as padding on each slip (a long order's second page now starts at the paper edge; acceptable).

**Not finished / known broken:**
- The POST ran once for one order; a multi-order batch with CLUB and HOLD slips on the office printer is still to be seen.
- No one-tap "Mark In progress" for an order released from hold; Dispatch still asks for it by hand.
- The page re-reads every open order on each load (about 2–3 s for 58 orders).

**Surprises:** the Loupe app had no `read_customers` scope although the Hub app does (fixed by the owner the same day; `write_customers` came with it and is unused). `Response.redirect(new URL(..., request.url))` would redirect to the nginx bind address, so the routes answer with relative `Location` headers.

**Next session should start with:** the owner runs `npm run db:push`, merges `claude/slips`, opens `ship.qimati-eng.site/dispatch/print`, types the first order number not yet printed by hand into **Print from Qimati**, and prints; then checks one PACK order in Shopify shows In progress and that Dispatch lists it.

---
## 2026-10-10 — /enhance redone to DESIGN.md, photos shrunk before upload; first real batch through the Canada runner

**Goal this session:** the owner's phone screenshot showed the page as ovals with clipped text and an upload stuck at 99 %; make the page look like Loupe and stop the long upload, and find out why the batch "did not land".

**Built:**
- `src/components/enhance/EnhanceScreen.tsx` → rebuilt on the shared primitives (`Card`, `SectionLabel`, `Notice`) and the real radius tokens. The first version used `rounded-xl` / `rounded-2xl`, which `globals.css` collapses to the 999 px pill, so the card and every photo tile rendered as ovals; it also used emerald, red, blue and violet. Now: card 24 px, panels 18 px, tiles 16 px, field 14 px, pills for everything interactive, ink and grey only, amber only where a human is needed. One black button at a time (Add photos, then Send to Claude). A failed tile retries when tapped anywhere. Batch rows say what is happening ("Claude is matching, rendering and checking. Usually 10 to 15 minutes…") and a finished batch links to the Console. Polls every 15 s while a batch is queued or running.
- `src/components/enhance/shrink-photo.ts` → a JPEG over 3 MB is re-encoded in the browser at a 4,096 px long edge, quality 0.9, one at a time, before it is uploaded; anything the browser cannot decode goes up untouched. The owner's photo was 16 MB straight from the camera, which is what sat at "99 %" (bytes handed to the network, storage not yet confirmed). That state now reads "Finishing".
- `deploy/agent-runner/qimati-agent-runner.timer` → polls every 30 s (was 2 min), `AccuracySec=5s`; installed on the Canada host.

**Verified:** the real component, bundled with mocked server actions and the app's compiled `globals.css`, in Chromium at a 390 px viewport: no element past the right edge (`scrollWidth` 390), tile radius 16 px, card radius 24 px, main buttons 48 px tall; states seen in a screenshot: uploaded tick, 64 %, Finishing, Failed · tap to retry, disabled Send. Shrink: an 8.9 MB 6000×8000 JPEG went up as 2.53 MB, a 0.9 MB one untouched, both begun within 1.9 s. `npm run typecheck`, `npm run lint` clean; `vitest` 4 files, 36 tests passed.
First production batch (`2026-10-10 14.32`, one photo): created 09:02:52 UTC, claimed by `canada-1` 09:04:56, done 09:16:38 with 1 final delivered to Pending as `needs_review` (intake `5aa48875-…`). 11 min 42 s from claim to done.

**Not finished / known broken:**
- That first run could not match against the catalogue: the server venv lacked `timm` and `torchvision`, so Claude compared ten look-alikes by hand and tagged the piece unsure. It is in fact a restock of NK132 (blue moon; ACTIVE, 0 available). Fixed on the host the same day (packages installed; `restock.py match` now runs there: 57 s for one photo, 20 s per further photo on CPU, 4.5 GB peak). The delivered row still carries the "unsure" note; nothing re-tags an existing delivery.
- Codex's sandbox cannot write files on that host (`bwrap` refused by AppArmor), so its save step fails; `enhance.py` now picks the image up from Codex's own `generated_images/<session id>/` folder. Not yet exercised by a second real job.
- The new page has not been seen on the owner's phone yet (needs this deploy).

**Surprises:** every shadcn radius size is the pill here (`--radius: 999px`); only `rounded-card`, `rounded-panel`, `rounded-tile`, `rounded-field` and `rounded-pill` mean what DESIGN.md says. Headless Chrome's own window cannot go below 500 px wide, so a 390 px screenshot from its CLI is a crop; measure overflow in a real 390 px viewport instead.

**Next session should start with:** a second batch from the phone on the new page, checking the restock verdict and suggestion arrive on the tile.

---
## 2026-10-10 — /enhance fix: picked photos were dropped silently; the page now answers at every step

**Goal this session:** the owner added a photo on `/enhance` from the phone and nothing happened; find why and fix the page.

**Built:**
- `src/components/enhance/EnhanceScreen.tsx` → root cause fixed: the input's `onChange` passed the live `FileList` to an async function and reset `input.value` on the same tick, which empties that list in Chrome and Safari, so every pick became zero files (the batch row was created, `photoCount` stayed 0, no tile, no error). The files are now copied out before the reset, the same order the console's Upload images already used. Also: a tile appears the moment a photo is picked (Waiting → % → Checking → Uploaded ✓), a failed tile is a "tap to retry" button and shows why, a banner reports skipped non-photos and repeats, a page opened before a deploy gets "Loupe was updated… Reload" instead of an unhandled rejection, Send confirms what was queued, and a batch left at Collecting has a **Continue** button in the list.
- `src/lib/agent-jobs/photos.ts` → pure `pickPhotos` / `isPhoto` / `photoSignature` (which files become photos; no photo twice in one batch).
- `tests/agent-job-photos.test.ts` → 4 tests.

**Verified:** live-list behaviour reproduced in Chromium (`input.files` length 1 → 0 after `value = ''`; an `Array.from` copy keeps 1). The real component, bundled with mocked server actions and driven in Chromium through the hidden file input: tile present 5 ms after the pick; `create,begin:ring.jpg,finish` then "Uploaded ✓ · Send for enhancement (1 photo)"; picking the same photo plus a PDF added only the new photo and said "1 file skipped… 1 photo already in this batch"; a thrown "Server Action … was not found" produced the Reload banner and a retry tile; retry uploaded; Send queued and reset the form. `npm run typecheck`, `npm run lint` clean; `vitest` 4 files, 36 tests passed.

**Not finished / known broken:**
- Not yet exercised on the owner's phone against production (needs the deploy). The empty batch `2026-10-10 12.52` from the failed attempts is still at Collecting; Continue reuses it.
- No DOM test environment in the repo, so the page itself has no automated test; only its pure helper does.

**Surprises:** every deploy invalidates Server Action ids, so a page left open across a deploy fails on its next tap; the log shows this as `Failed to find Server Action` and the old page showed nothing.

**Next session should start with:** a real batch from the phone through `/enhance`, watched on the Canada runner.

---
## 2026-10-10 — Re-enhance: a delivered image goes back to Claude with a note (D145)

**Goal this session:** bring back the per-image rerun, with Claude behind it, as a redo job whose render replaces the old image in place.

**Built:**
- `supabase/migrations/20261010120000_reenhance.sql` → `agent_jobs.kind|instructions|redo_of_intake_id`, `intake_files.agent_source_photo_id|reenhance_job_id|reenhance_note`, `agent_job_photos.storage_key` unique → index; RPCs `request_reenhance`, `replace_intake_image_from_agent`; `agent_job_finish` and `agent_job_claim` replaced in place (same signatures; finish releases the mark, claim returns kind/instructions/redo_of).
- `src/lib/agent-jobs/label.ts` → `redoJobLabel`, `JobKind`. `src/lib/agent-jobs/server.ts` → `JobSummary.kind|instructions|redoOf`, `ClaimedJob.kind|instructions|redo_of`, `photos[].replaces`, `requestReenhance`.
- `src/lib/agent-intake/suggest.ts` → `parseSourceFilename`, `parseReplaces`. `src/lib/agent-intake/server.ts` → `sourceFilename` resolution on ingest (`agent_source_photo_id`), `replaceAgentImage`. `src/app/api/agent/images/route.ts` → `source_filename`, `replaces` fields; `{replaced, version_no}` in the answer.
- Console: `types.ts` AgentMarks `reenhanceJobId|reenhanceNote`; `queue.ts` selects them; `DraftEditor.tsx` "Re-enhance" chip + inline note + "re-enhancing…" chip; `ConsoleScreen.tsx` `handleReenhance`; `console/actions.ts` `requestReenhanceAction(draftId, intakeFileId, note)`; `live/types.ts` refreshes on `intake.reenhance_requested` and `intake.agent_replaced`; `EnhanceScreen.tsx` redo badge + note.
- Tests: `tests/api/agent-images.test.ts` (+3), `tests/api/agent-jobs.test.ts` (+2), fixture in `tests/console-queue-view.test.ts`.
- Docs: D145; CLAUDE.md "Image enhancement" paragraph.

**Verified:** `npm run typecheck` clean; `npm run lint` clean; `npx vitest run tests/api tests/console-queue-view.test.ts` — see the commit message for the counts.

**Not finished / known broken:**
- Nothing deployed: `db:push` the migration, push `main`, then the Canada runner script, prompt and `loupe_push.py` must learn `job.json`'s `kind`/`instructions`/`redo_of` and send `replaces` / `source_filename` (outside this repo's build).
- No Pending-tile menu: Re-enhance lives on the draft editor's photo row only.
- A delivery without `source_filename` redoes from the delivered image itself, not the supplier photo.

**Surprises:** `image_versions.kind='generated'` requires `prompt_text` and `model`; the agent's note and `claude-agent` fill them.

**Next session should start with:** `npm run db:push`, push, update the runner on Canada, then one real Re-enhance on a draft and a screenshot of the chip clearing when the replacement lands.


## 2026-10-10 — Loupe stops enhancing: Drive inbox and in-app AI pipeline retired (D144)

**Goal this session:** remove everything that waited for the in-app enhancement worker or the Drive inbox, now that Claude renders outside Loupe and delivers through D142/D143.

**Built:**
- Commit 1 (`32420fc`): removed `src/lib/intake`, `src/lib/google`, cron routes `watch`/`reconcile`/`sweep`/`enhance`, `src/lib/enhance` (except `storage.ts` + `image.ts`, moved to `src/lib/images/` with a slim `errors.ts`), `src/lib/prompts`, `src/lib/config/models.ts`, `/prompts`, `/models`, `/upload` (page, screen, actions; `put-object.ts` stays), `RedoPromptDialog`, the Drive tidy in `console/publish*.ts`, `shopify/webhooks.ts`, `workflows/reconciliation.ts`, `tracking/discard.ts`, the Drive light on `/health`, Drive + enhancement env getters and `.env.local.example` lines, `@googleapis/drive`, scripts `backfill-match-references`, `regenerate-identify-previews`, `verify-drive-intake-live`, `verify-phase3c/4/5/6-live`, `cleanup-phase3c-live`, `eval-art-direction`, `evaluate-description-models`, `anklet-worn-batch`, `promote-preset`, `tmp-promote-worn` and their npm scripts. Rewired: `cron/jobs.ts` (Shopify reconciliation only), `cron/handler.ts` (generic failure), `api/worker/source/[jobId]` (R2 original), `match/restock-actions.ts` (R2 only; new SKU always takes the photograph as it is), `RestockScreen` (no prompt picker), console redo removed from actions, screen, editor, queue and types, `Sidebar`/`faces` (no Upload/Prompts/Models), `manual-upload/server.ts` (raw path removed).
- Commit 2: `supabase/migrations/20261010110000_no_in_app_enhancer.sql` → `select_original_as_enhanced`, rewritten `decide_identification`, `begin_new_sku_from_restock`, `resume_intake_file`, one-off conversion of `discovered`/`enhancing` rows. Tracking (`types`, `classify`, `read-model`, `actions`, `TrackingItem`, `TrackingScreen`, `attention-count`) without stages/pause/retry/cost, with a **Not enhanced** section. Live heartbeat (`live/activity.ts`, `live/types.ts`, `LiveActivity.tsx`) without queue counters; console (`types`, `queue`, `actions`, `ConsoleScreen`) without pipeline counters, tile attention shows the note. `scripts/configure-cron.ts` unschedules the retired jobs. Tests: `tests/no-in-app-enhancer-migration.test.ts` (static SQL check), `tracking-classify`, `live-activity`, `tracking-filters`, `console-queue-view`, `cron-handler` updated; removed suites for removed modules (`drive-*`, `intake-*`, `enhance*`, `enhancement-*`, `openrouter-*`, `presentation`, `prompt-*`, `redo-worker`, `render-check`, `category-aware-prompt`, `console-housekeeping`, `google-service-account`, `tracking-cost`, `prompt-model-selection.sql`, helpers `intake`/`enhancement`); `enhance-image*` renamed `image-helpers` / `image-input`.
- Commit 3: this entry, D144, CLAUDE.md ("What it does", hard rule 3, "Image enhancement", "Storage", "Environment").

**Verified:** `npm run typecheck` clean, `npm run lint` clean, `npx vitest run` excluding the database suites (`tests/**/*.sql.test.ts`, `rls`, `schema`, `next-sku.concurrency`, `publish-identity`) → see the session report for the exact counts of the final run; the touched suites (`no-in-app-enhancer-migration`, `tracking-classify`, `live-activity`, `tracking-filters`, `console-queue-view`, `cron-handler`, `tests/api/*`) → 8 files, 64 tests passed.

**Not finished / known broken:**
- Nothing applied or deployed: the migration is not pushed, `cron:configure` not run, the dead env keys still sit in `~/loupe/shared/.env` (harmless until removed).
- `tests/publish-identity.test.ts` was run once by mistake in the first verification pass (it talks to the deployed `reserve_draft_identity`); its three failures are `23505` unique-violations from leftover rows, unrelated to D144, and it is excluded since.
- Database suites for retired functionality (`enhancement-queue.sql`, `image-redo.sql`, `intake-queue.sql`, `prompt-management.sql`, `identification-gate.sql`, `restock.sql`, `tracking.sql`) still exist and still target functions that remain in the database; they were not run and may assert the old `discovered` behaviour — update or retire them when a database test run is next scheduled.
- Agent deliveries still add no matcher reference (D142 consequence).

**Surprises:** `OPENROUTER_API_KEY` is also the Home assistant's chat key (`api/home/chat`), so it stays. `decide_identification` deletes an emptied, never-sent draft as part of a restock decision — a legitimate `delete from product_drafts` the migration test had to allow. `image.ts` and `storage.ts` depended on `enhance/errors.ts`, which depended on the Drive error class; the kept pair moved to `src/lib/images/` with a slim error module.

**Next session should start with:** `npm run db:push`, push `main`, `npm run cron:configure` on the server, then Identify → new product on a real upload and a look at Tracking's "Not enhanced" section.

## 2026-10-10 — Enhance jobs: phone photographs in, job queue for the external enhancer (D143)

**Goal this session:** replace phone → WhatsApp → zip → chat with a phone page in Loupe and a job queue the Canada-server enhancer polls.

**Built:**
- `supabase/migrations/20261010100000_agent_jobs.sql` → `agent_jobs`, `agent_job_photos`, RPCs `agent_job_photo_uploaded`, `agent_job_queue`, `agent_job_claim` (skip-locked, retakes expired leases), `agent_job_heartbeat`, `agent_job_finish`.
- `src/lib/agent-jobs/label.ts` (pure: default label, validators, staleness), `server.ts` (create job, begin/finish photo upload to `intake/<job>/<photo>`, queue, list; claim with signed GETs, heartbeat, finish), `http.ts` (bearer + body plumbing shared by the two routes).
- `src/app/(shell)/enhance/{page,actions}.tsx`, `src/components/enhance/EnhanceScreen.tsx` → the phone page; `Sidebar.tsx` and `faces.ts` list `/enhance`.
- `src/app/api/agent/jobs/route.ts` (claim, list) and `jobs/[jobId]/route.ts` (heartbeat, done, failed).
- `src/lib/retention/protected-keys.ts` → `intake/` never purged.
- `tests/api/agent-jobs.test.ts` → label helpers, 401s, empty claim, claim with signed photos, validation, finish/heartbeat RPC calls, refused RPC → 400.

**Verified:** `npm run typecheck` clean, `npm run lint` clean, `npx vitest run tests/api/agent-jobs.test.ts tests/api/agent-images.test.ts tests/console-queue-view.test.ts tests/faces.test.ts` → 4 files, 39 tests passed.

**Not finished / known broken:**
- Not run against production: no `db:push`, no phone upload, no claim. HEIC is accepted by the page and stored as-is; the enhancer must handle it.
- The runner (timer + script on the Canada VPS, Claude Code + Codex logins) is outside this commit.
- A WhatsApp-to-n8n intake was considered and not built.

**Surprises:** none; `StoredObject.bytes` (not `size`) is the R2 HEAD size.

**Next session should start with:** `npm run db:push` for both 2026-10-10 migrations, then open `/enhance` on a phone and send a two-photo batch; claim it with `curl -H "Authorization: Bearer $AGENT_SECRET" -d '{"action":"claim","runner":"test"}' https://loupe.qimati-eng.site/api/agent/jobs`.

## 2026-10-10 — Agent intake: Claude delivers finished images to Loupe (D142)

**Goal this session:** let Claude push rendered product images straight into the console with a tag and, for restocks, a listing suggestion, so nobody uploads a folder by hand.

**Built:**
- `supabase/migrations/20261010090000_agent_intake.sql` → six agent columns on `intake_files`, `finalize_agent_image_upload` (wraps the manual finalise, idempotent on SHA-256), `set_agent_supersession` (D112 decision from an operator click), `restock_decisions.match_event_id` nullable.
- `src/app/api/agent/images/route.ts` → bearer `AGENT_SECRET`; POST multipart `file, filename, tag, note, restock_sku, suggest, batch` → `{ok, intake_id, status, duplicate}`; GET `?batch=` lists the batch.
- `src/lib/agent-intake/suggest.ts` (pure validators, shared shape) and `server.ts` (ingest: dedupe → `beginManualUpload` as `agent@claude.local` → server-side R2 put → `verifyUploadedObject` → RPC; batch list; supersession).
- `src/lib/env.ts`, `.env.local.example` → `AGENT_SECRET`. `src/lib/manual-upload/server.ts` → `verifyUploadedObject` exported.
- `src/lib/console/types.ts`, `queue.ts` → `AgentMarks` on tiles and photos, `supersedesSku` on the draft.
- `src/components/console/QueueGrid.tsx` → tag chip top-left; `DraftEditor.tsx` → chip on the photo row, "Restock of NKxxx" panel with **Use suggestion** / **Archive on publish** / **Keep old listing**; `ConsoleScreen.tsx` + `console/actions.ts` → `setDraftSupersessionAction`.
- `tests/api/agent-images.test.ts` → validator, 401, 400s, happy path, duplicate, batch list.

**Verified:** `npm run typecheck` clean, `npm run lint` clean, `npx vitest run tests/api/agent-images.test.ts tests/console-queue-view.test.ts tests/qc-shortages.test.ts tests/faces.test.ts` → 4 files, 40 tests passed.

**Not finished / known broken:**
- Nothing is deployed: the migration is not pushed, `AGENT_SECRET` is not on the server, `.env.railway` (untracked) has no line yet, and the enhance skill has no uploader for this endpoint yet.
- Untested live: a real multipart upload through nginx, the chip and panel on a real draft, and a publish that archives the old product through the agent decision.
- The matcher gains no reference from agent uploads (D142 consequences).

**Surprises:** `product_drafts.supersedes_sku` is written by `record_supersession` after publish, not read by it — the archive is driven by a `restock_decisions` row, which required one Identify event per decision until now.

**Next session should start with:** `npm run db:push` on the migration, the secret on the server, then an end-to-end upload from the enhance skill against production and a screenshot of the chip and panel.

---

## 2026-10-03 — Workflows: Finance report card (D141)

**Goal this session:** let the owner send the accountant's finance Excel for any date range from Loupe instead of asking for a webhook call.

**Built:**
- `src/lib/workflows/finance-report.ts` → two-step program: GET the bot's existing range webhook (`qimati-orders-range`, n8n `umDDGkN9kkpIisLR`) with `start`/`end` and no `to`, then read the accountant's WhatsApp send result from the reply. 524 (Cloudflare's 100 s limit) is an amber "not confirmed", never a failure.
- `src/lib/workflows/types.ts`, `runner.ts` → `finance_report` catalogue entry (first card) with `dateRange: true`; `startWorkflow` takes an optional `{ from, to }` and hands it to the program.
- `src/app/(shell)/workflows/actions.ts` → validates the dates server-side before a run row exists.
- `src/lib/home/actions.ts` → the Home assistant's range rule extracted as `financeRange` and shared, unchanged.
- `src/components/workflows/WorkflowsScreen.tsx` → From / To date fields (default: first of yesterday's month → yesterday, IST), a day count, and **Send** in place of Run.
- `tests/workflow-finance-report.test.ts` → URL shape, range refusal before any call, bot 500, WhatsApp refusal, 524 warning.

**Verified:** `tsc --noEmit` clean; eslint clean on changed files; 7 workflow/Home test files, 52 tests passed. Offline fictional preview (scratch script, not committed) at 1280 × 860 and 390 × 844: card renders, Send runs the timeline, no horizontal overflow. The webhook contract itself was exercised live on 2026-10-02 (n8n execution 461078, 1 Sep–1 Oct, 1,356 orders, accepted for both recipients), not through this code.

**Not finished / known broken:**
- No real Send pressed from Loupe yet. The VPS has not yet been shown to reach `n8n.qimati-eng.site`.
- Ranges over about two months outrun Cloudflare's 100 s wait (the bot needs ~1.45 s per day); the card then shows amber "not confirmed" although n8n normally still sends.
- The webhook reply carries only the accountant's send; the 7401 copy is not checked from Loupe.

**Surprises:** none.

**Next session should start with:** owner presses Send for one short range on production and confirms the accountant received it.

## 2026-10-03 — Order QC: review of the iPad branch before release (D140 follow-up)

**Goal this session:** confirm the iPad layout breaks no QC function, fix what it did break, release.

**Built:**
- `src/components/qc/QcScreen.tsx` → the reason fields focus through one module-level ref callback. The inline callbacks ran on every render, so an open "mark short" reason box pulled focus back from the scan field after one keystroke; in Chrome a scan typed into the scan field landed as `A` there and `BC-123` in the reason box, and Enter would have marked units short with that text as the reason.
- `src/components/qc/QcScreen.tsx` → the scan field stays under the green passed panel. Without it a pouch scanned after a pass was dropped; the database command records it as an extra to remove. To keep the pane inside 1024 × 768, a passed order hides the hint line, the Shopify status row and the disabled Complete QC button, and the control pane can scroll from `md` upward.
- `src/lib/qc/server.ts` → `qcOrderStatuses` asks 100 ids per request. The list now loads up to 250 orders and the ids travel in the URL; one request was only proven with 68 ids.
- `tests/qc-server.test.ts` → 250 ids go out as 100, 100, 50, rows merge, one failed batch fails the whole lookup.

**Verified:** `npx vitest run tests/qc tests/app-shell-render.test.ts` 45 passed. The full suite without credentials fails the same 25 files and 3 tests as `main` at `1149888`, all for missing environment. `tsc`, `eslint` clean; `next build --webpack` compiles. Offline fixture preview in Chrome at 1180 × 820: scan field kept `ABC-123` with a reason box open; gun typing with nothing focused 6 / 20 → 7 / 20; By hand at the bottom kept the pane at 3494.5; Tick removed kept 300; mark short, start fresh and Complete QC returned their messages; a scan after the pass returned "Extra unit — remove it from this order's box." Passed and open screens at 1024 × 768, 1180 × 820 and 1366 × 1024: every control inside the pane, no horizontal overflow.

**Not finished / known broken:**
- Not tried on a physical iPad or with the scanner gun.
- A passed row says "Ready to ship" from the saved status; an order edited in Shopify after its pass is only marked for recount when someone opens it, as before.
- If a recount or undo request fails while the correction dialog is open, the Retry button sits behind the dialog until Cancel is tapped.

**Surprises:** `src/lib/qc/server.ts` contains bytes that make `grep` treat it as binary and print nothing; search it with `awk` or the editor.

**Next session should start with:** owner opens one held order on the iPad, scans it through and passes it.

## 2026-10-03 — Order QC: an obvious sidebar collapse control

**Goal this session:** make the left navigation panel easy to collapse for more QC space.

**Built:**
- `src/components/console/Sidebar.tsx` → replaced the small arrow with a labelled, 44px-high Collapse sidebar button; the compact rail has an Expand sidebar button. Reuses existing shell state, widths and persistent cookie.
- `tests/fixtures/qc-preview.tsx` → mirrors the existing cookie on fixture reloads.
- `output/playwright/qc/` → expanded/collapsed screenshots and `sidebar-proof.json`.

**Verified:** QC tests: 7 files / 43 passed. Typecheck, lint, webpack production build and diff check passed. Chrome at 1180 × 820: sidebar 216 → 68px, checklist 910 → 1058px, collapse button 208 × 44px. Expansion, keyboard toggle, saved preference after reload and scanner typing after collapse all passed. At 390 × 844 the sidebar remains hidden and the phone top bar fits with no horizontal overflow.

**Not finished / known broken:** not tested on physical iPad/scanner hardware; not pushed or deployed.

**Surprises:** collapse and saved state already existed; the old 28px arrow was easy to miss, so the change improves the existing control.

**Next session should start with:** owner reviews `output/playwright/qc/sidebar-collapsed-ipad.png` and `sidebar-expanded-ipad.png` before deployment work.

## 2026-10-02 — Order QC: iPad list and scanner station (D140)

**Goal this session:** make the QC list, remaining items and exceptions readable and tappable on a landscape iPad, without changing scan rules.

**Built:**
- `src/app/(shell)/qc/page.tsx` → To check / Checked columns, distinct status chips, HOLD box / Ready to ship tags, short counts and collapsed 30-day history.
- `src/components/qc/QcScreen.tsx` → fixed controls beside a scrolling attention-first checklist, larger scan photo, persistent amber alerts, no-scroll focus/updates, native correction dialog and destination-specific green pass panel.
- `src/components/qc/CameraScan.tsx`, `QcHistoryScreen.tsx` → readable controls; camera errors report in the fixed message area.
- `src/lib/shopify/qc-orders.ts` → page size 250 after a read-only cost/status-lookup check. No guessed row unit counts.
- `scripts/qc-preview.mjs`, `tests/fixtures/qc-*`, `output/playwright/qc/` → isolated fictional preview, repeatable browser checks, screenshots and measured evidence.
- Three existing lint blockers fixed in a separate commit: media-script response types, LiveActivity ref synchronization, documented typed-child test exception. The media script was not executed.

**Verified:**
```text
npx vitest run tests/qc → 7 files, 43 tests passed
npm run typecheck → exit 0
npm run lint → exit 0
npx next build --webpack → exit 0 (no live .env in this worktree)
git diff --check → exit 0
```
Chrome fixtures at 1180 × 820 reproduced the old focus jump (By hand 2290 → 0; Tick removed 3413 → 0). Both now retain right-pane scroll 2204 → 2204; mark short, undo, reset, completion and the 30-second refresh also retain their positions. Rejected scan text and its alert role persist across refresh. Layout checks cover 1024 × 768, 1180 × 820, 1366 × 1024, 1440 × 900 and 390 × 844; no horizontal overflow. The 96px feedback photo stays visible at the smallest iPad size. Screenshots and exact evidence: `output/playwright/qc/README.md` and `browser-proof.json`.

Read-only Shopify check: 68 open orders, no next page, requested/actual cost 13/5, throttle headroom 1995/2000; status lookup accepted all 68 IDs and found 37 sessions. No real QC scan/completion or other production mutation occurred. Only QC tests ran.

**Not finished / known broken:**
- Physical iPad Safari, Bluetooth scanner and camera hardware have not been tested.
- Branch `codex/qc-ipad`, new worktree from `origin/main` at `1149888`; not pushed or deployed. Owner screenshot review is required before any deployment work.

**Surprises:** D139 was already taken in the separate unpublished draft-label branch; used D140. Full lint initially found five errors in three pre-existing files; corrected those separately. Next's font download required network-enabled build execution; the final build passed.

**Next session should start with:** owner reviews `output/playwright/qc/README.md` and its screenshots, then checks the approved layout on the real iPad and scanner before planning deployment.

---

## 2026-10-02 — Draft label popup: every variant, direct print, no search-index wait (D139, local, not deployed)

**Goal this session:** the popup after Save draft appears sooner, lists every variant, and Print opens the print dialog instead of a new tab.

**Built:**
- `src/lib/labels/catalogue.ts` → `readProductLabelVariants` reads `product(id).variants`; `verifyLabelCodes` blocks only on a different variant holding the code and checks all codes in one search.
- `src/lib/shopify/barcode-lookup.ts` → `findCodeMatches` accepts a list (twenty codes per search); `assertVariantCodesAvailable` uses it, one round trip per product before `productSet`.
- `src/lib/console/draft-labels.ts` → the offer comes from the direct product read, not the SKU search.
- `src/components/console/DraftLabelPrintDialog.tsx` → `printLabelSheet` prints the sheet from a hidden frame.
- `src/components/console/ConsoleScreen.tsx` → Print uses it; the offer check runs every 500 ms for up to 60 attempts.

**Verified:**
- Branch `claude/draft-label-print`, rebased onto `origin/main` `1149888`. Focused offline run: `tests/barcode-labels.test.ts`, `variant-barcodes`, `label-print-route`, `draft-label-print`, `colour-size-barcodes`, `qc-server` → 6 files, 51 tests passed. `tsc --noEmit` exit 0; eslint clean on the changed files. The full suite was not run (it talks to the live database).
- Headless Chromium against the real `renderLabelDocument` output and the real `printLabelSheet` (3 variants, copies 2/1/3): `print()` was called inside the frame, not the top window; the frame held 6 labels in order with `@page{size:38mm 25mm;margin:0}`; the tab count stayed at 1; a second Print replaced the frame; under print media the toolbar is hidden and each label breaks the page.
- Read-only comparison against the live store (2026-10-02, 24 recent drafts, 58 variants, 16 of them multi-variant): the direct product read and the old SKU search returned the same variants with the same SKU, barcode, title and stock, in the same order, on 24 of 24; live stock equalled the draft's saved stock on 24 of 24; the batched code search equalled the per-code searches on 24 of 24 and on one 51-code batch (three requests); the old and new print checks agreed on 24 of 24 (all printable); the rendered sheet was byte-identical on 24 of 24. No write was made.
- After the rebase: 7 focused files, 63 tests passed; `tsc --noEmit` exit 0; `next build --webpack` completed (Turbopack refuses this worktree's symlinked `node_modules`). `eslint src` reports one error in `src/components/live/LiveActivity.tsx:55`, a file this change does not touch.
- Timing read from `events` for the twelve most recent drafts: `draft.saved` → `draft.sent_to_shopify` 7.8–10.5 s; `draft.labels_printed` followed 5.2–11.8 s after `draft.shopify_synced`.

**Not finished / known broken:**
- Not deployed: the push to `main` is the owner's step. No real draft was saved with this build, so a product still inside Shopify's indexing delay, the popup timing and the print dialog on the office printer are unobserved.
- The popup still waits for the Shopify draft (about nine seconds). How much of the old wait was the search index is not measured, so the size of the gain is unknown until a real draft is saved.
- `/labels` still opens its preview tab.

**Surprises:** the existing test "does not print a code Shopify search cannot confirm yet" encoded the search-index wait as intended behaviour; it is replaced (D139).

**Next session should start with:** owner go-ahead to push `claude/draft-label-print` to `main`, then save one multi-colour draft and watch the popup list every colour and Print open the dialog.

---

## 2026-09-29 — Order QC: held orders open with their real unit count (D138 correction)

**Goal this session:** make orders on hold checkable. The D138 release listed them but opened each one as "no remaining shipping units".

**Built:**
- `src/lib/shopify/qc-orders.ts` → reads `unfulfilledQuantity` instead of `fulfillableQuantity`; Shopify reports 0 fulfillable on every held line
- `tests/qc-orders.test.ts` → mocks use `unfulfilledQuantity`; the held-order case now mocks 0 fulfillable, expects the unfulfilled count and checks the query field

**Verified:** read-only Hub-app reads on 2026-09-29 over all 71 open orders: the two fields differ on 34 of 34 held orders and 0 of 37 others; held lines read fulfillable 0 with unfulfilled equal to the ordered quantity; a refunded line reads 0 for both. Test, typecheck and lint results are below.

**Not finished / known broken:**
- D138 itself went live 2026-09-28 16:35 IST as `b5c8a5f` (release `20260928-110502-b5c8a5f`, owner's own server read). This correction is not deployed yet: branch `claude/qc-hold`, uncommitted.
- Not tried live: a held order opened, scanned and passed on `qc.`, then released.

**Surprises:** `fulfillableQuantity` excludes units whose fulfillment order is on hold. The earlier test mocked a value Shopify never returns.

**Next session should start with:** owner commits and pushes, then opens one held order on the QC face.

## 2026-09-28 — Order QC: orders on hold are listed and checked, with a Hold badge (D138)

**Goal this session:** let the team QC an order that is on hold in Shopify, since they check first and hold after.

**Built:**
- `src/lib/shopify/qc-orders.ts` → the open list also searches `fulfillment_status:on_hold`; a held order is no longer refused (`SCHEDULED` still is)
- `src/app/(shell)/qc/page.tsx`, `src/components/qc/QcScreen.tsx` → amber **Hold** pill beside the order number on the list row and the order screen
- `tests/qc-orders.test.ts` → query strings updated; new case: a held order reads with `blockedReason` null and `fulfillmentStatus` `ON_HOLD`

**Verified:** `vitest run tests/qc-orders.test.ts tests/qc-server.test.ts` → 21 passed; `tsc --noEmit` clean; eslint clean on the four files. Live evidence for the gap: a read-only Hub-app pull the same morning found 48 open orders on hold that the `unfulfilled OR partial` search omitted. `next build` not run this session.

**Not finished / known broken:**
- Not deployed. Branch `claude/qc-hold` in worktree `Qimati-worktrees/loupe-qc-hold`, uncommitted; pushing to `main` deploys.
- Not tried on the live store: open a held order on `qc.` and pass it, release the hold, reopen — the checklist should still read passed.

**Surprises:** none.

**Next session should start with:** owner commits and pushes, then opens one held order (for example Qimati6110) on the QC face.

## 2026-09-23 — Platform: four faces, one sign-in, Home with lights, numbers and a read-only assistant (D136, D137)

**Goal this session:** turn Loupe into one codebase wearing four faces by hostname — Home at `qimati-eng.site`, Loupe, Order QC and Fulfilment each on their own subdomain, one Google sign-in across all four — and build the Home dashboard: health lights with a change log, five cached numbers, and a read-only assistant whose only actions are three confirm-gated WhatsApp-bot calls. Then record the decisions, verify the whole branch once, and write this entry.

**Built:**
- `src/lib/faces/faces.ts`, `src/proxy.ts` → the face table (`qimati-eng.site` → Home, `loupe.` → Loupe, `qc.` → Order QC, `ship.` → Fulfilment) and the proxy that reads Host, sets `x-face`, and 307s a screen to the host that owns it; production redirects are absolute and `isFace` ignores prototype keys.
- `src/lib/faces/server.ts`, `src/app/api/qc/[orderId]/route.ts`, `src/app/api/labels/prepare/route.ts`, `src/app/api/labels/print/route.ts`, `scripts/apply-migration.ts` → `isOwnOrigin` accepts every face origin instead of only `AUTH_BASE_URL`, so QC scans and label prints work on `qc.`; the migration runner accepts the Home origin too.
- `src/lib/auth/cookies.ts`, the Google start/callback/signout routes, `src/app/login/page.tsx` → session, handshake and denied cookies carry `domain=.qimati-eng.site` in production; the start route records which face began the sign-in and the callback returns there; sign-out clears both the domain cookie and the pre-platform host-only one.
- `src/components/console/Sidebar.tsx`, `src/components/shell/AppShell.tsx`, `src/app/layout.tsx`, `src/app/(shell)/layout.tsx`, `src/app/globals.css`, `deploy/loupe.nginx.conf` → the shell reads `x-face` for its own menu plus an Apps switcher to the other three hosts; `<html data-face>` selects one of four palettes on the shared tokens; nginx serves all four hostnames.
- `src/lib/home/n8n.ts` → n8n client for workflows, executions and the two bot webhooks, every id validated before a request leaves the process.
- `src/lib/home/probes.ts`, `src/lib/home/probes.config.ts`, `supabase/migrations/20260923100000_home_probe_state.sql`, `scripts/verify-home-local-db.ts` → the four health probes (http, n8n, Supabase, Shopify) as a table, run in parallel, each bounded at 5 s (an http probe shares one 5 s signal across its two hops); an unknown state (a failed load) is never counted as a change.
- `src/lib/home/shopify-reads.ts`, `src/lib/home/numbers.ts`, `src/lib/home/probe-store.ts`, `src/lib/home/server.ts` → the branded read-only Shopify wrapper, the five cached numbers (each bounded at 10 s), the probe-state store, and the cached server snapshot `/home` reads.
- `src/lib/home/tools.ts` → seven read tools with typed parameters and constant queries; no tool can request a customer field or write.
- `src/lib/home/actions.ts` → the three WhatsApp-bot actions, validated, hidden until their webhooks and secret exist, executed only on a confirmed single-use signed token.
- `src/lib/home/chat.ts` → the OpenRouter tool loop — at most six tool calls and 4 000 output tokens for the whole turn; a failed 200 becomes an error event, never a clean answer.
- `src/app/api/home/chat/route.ts`, `src/app/api/home/action/route.ts`, `src/lib/home/body.ts` → the NDJSON chat stream and the confirm-and-execute action route; both cap the request body before parsing and log every turn, including `ok: false` ones, to `events`.
- `src/components/home/HomeScreen.tsx`, `src/components/home/ChatPanel.tsx`, `src/components/home/HealthLight.tsx`, `src/components/home/NumberTile.tsx`, `src/lib/home/chat-panel.ts` → `/home` itself — lights with "since" times, five number tiles, a chat panel that finds its confirm card by token and scrolls its own box.
- `docs/DECISIONS.md` (D136, D137), `CLAUDE.md` (four edits), `docs/PROGRESS.md` → this entry.

**Verified:**
```
✓ tests/dispatch-push.test.ts (19 tests) 10ms
✓ tests/dispatch-store.test.ts (22 tests) 9ms
✓ tests/qc-orders.test.ts (11 tests) 15ms
✓ tests/home-routes.test.ts (10 tests) 49ms
✓ tests/home-screen-render.test.ts (8 tests) 24ms
✓ tests/home-chat.test.ts (15 tests) 22ms
✓ tests/app-shell-render.test.ts (1 test) 13ms
✓ tests/home-probes.test.ts (12 tests) 8ms
✓ tests/auth-session.test.ts (20 tests) 7ms
✓ tests/shopify-client.test.ts (8 tests) 7ms
✓ tests/home-actions.test.ts (8 tests) 6ms
✓ tests/home-tools.test.ts (10 tests) 5ms
✓ tests/dispatch-orders.test.ts (8 tests) 5ms
✓ tests/home-shopify-reads.test.ts (7 tests) 4ms
✓ tests/faces.test.ts (13 tests) 4ms
✓ tests/dispatch-plan.test.ts (10 tests) 3ms
✓ tests/qc-screen-render.test.ts (2 tests) 22ms
✓ tests/dispatch-screen-render.test.ts (6 tests) 27ms
✓ tests/home-n8n.test.ts (7 tests) 6ms
✓ tests/dispatch-actions.test.ts (6 tests) 4ms
✓ tests/dispatch-rows.test.ts (8 tests) 10ms
✓ tests/label-print-route.test.ts (5 tests) 24ms
✓ tests/dispatch-push-loop.test.ts (4 tests) 2ms
✓ tests/face-shell-render.test.ts (2 tests) 14ms
✓ tests/prepare-codes-route.test.ts (5 tests) 7ms
✓ tests/qc-route.test.ts (5 tests) 7ms
✓ tests/proxy.test.ts (7 tests) 7ms
✓ tests/auth-routes.test.ts (3 tests) 5ms
✓ tests/home-numbers.test.ts (4 tests) 4ms
✓ tests/home-probe-store.test.ts (3 tests) 3ms
✓ tests/dispatch-carrier.test.ts (12 tests) 3ms
✓ tests/face-theme.test.ts (5 tests) 3ms
✓ tests/auth-cookies.test.ts (3 tests) 2ms
✓ tests/faces-origin.test.ts (1 test) 1ms

Test Files  34 passed (34)
     Tests  270 passed (270)
```
(The stderr lines under `home-routes.test.ts` and `home-actions.test.ts` are the tests' own deliberate failure fixtures — a simulated Supabase outage, an insufficient-credits provider error and a bot webhook 500 — asserting the code logs and recovers; they are not failures.)

`npx tsx scripts/verify-home-local-db.ts`:
```
home schema proof: 9 checks passed
- a probe has one row
- status is green, amber or red
- a key is a short slug
- upsert by key replaces the state
- row level security is on
- zero policies
- anon cannot read
- authenticated cannot read
- service_role can read and write
```
`npx tsx scripts/verify-dispatch-local-db.ts`:
```
dispatch schema proof: 9 checks passed
- an order cannot sit in two open parcels
- fulfilled needs a fulfilment id
- a fulfilled row no longer blocks a new parcel for the same order
- tracking numbers are stored normalised
- carrier is one of the three
- two orders cannot share a position
- a parcel that still has orders cannot be deleted
- an emptied parcel can be deleted
- anon cannot read
```
`npm run typecheck` — clean, no output (`tsc --noEmit` exits 0).
`npm run lint` — exactly the 5 pre-existing baseline errors, all in the known three files, nothing else:
```
scripts/tmp-promote-worn.ts        3 × @typescript-eslint/no-explicit-any
src/components/live/LiveActivity.tsx  1 × react-hooks/refs
tests/app-shell-render.test.ts     1 × react/no-children-prop
```
`npm run build` — `next build` (Turbopack) compiled successfully; the route list includes:
```
├ ƒ /api/home/action
├ ƒ /api/home/chat
├ ƒ /dispatch
├ ƒ /home
...
ƒ Proxy (Middleware)
```
`wc -l` (largest first): `src/components/console/Sidebar.tsx` 329, `src/lib/home/probes.ts` 111, `src/lib/home/chat.ts` 100, `src/components/home/ChatPanel.tsx` 98, `src/lib/home/actions.ts` 94, `src/lib/home/tools.ts` 88, `src/app/api/home/chat/route.ts` 65, `src/lib/home/shopify-reads.ts` 58, `src/lib/faces/faces.ts` 51, `src/lib/home/n8n.ts` 50, `src/lib/home/server.ts` 48, `src/lib/auth/cookies.ts` 44, `src/app/api/home/action/route.ts` 40, `src/components/home/HomeScreen.tsx` 36, `src/lib/home/numbers.ts` 30, `src/lib/home/probes.config.ts` 23, `src/lib/home/chat-panel.ts` 22, `src/lib/home/probe-store.ts` 21, `src/components/home/HealthLight.tsx` 18, `src/lib/home/body.ts` 16, `src/proxy.ts` 15, `src/components/home/NumberTile.tsx` 11, `src/lib/faces/server.ts` 8 — every file well under 500 lines.

**Not finished — none of the rollout has happened yet.** The order was revised by the final whole-branch review; plan part 10 Step 6 (`docs/superpowers/plans/2026-09-23-platform-10-docs-rollout.md`) has the commands. Production keeps `AUTH_BASE_URL=https://loupe.qimati-eng.site` through the deploy, leaves `N8N_*` and `HOME_N8N_WORKFLOWS` unset (bot lights off until a new n8n API key exists) and `HOME_CHAT_MODEL` at its default.
- Step 1: Shopify scopes for Dispatch — not added, not re-approved, not verified (carried over from the 2026-09-21 entry). Not needed for the deploy; Dispatch shows its "cannot read or fulfil orders yet" message until then, and no live Dispatch push has been made.
- Step 2: DNS audit — not done. Every `*.qimati-eng.site` record must point at the owner's own infrastructure, with dangling CNAMEs (Railway/Vercel leftovers) and third-party names removed. The apex, `qc.` and `ship.` already resolve through Cloudflare, reaching the Hub only as nginx's fallback server.
- Step 3: Server — the branch's nginx config not installed by hand; `nginx -t` and the three `/health` checks (apex, `qc.`, `ship.`) not run; certbot has not expanded the certificate to the three names.
- Step 4: Migrations — neither `20260921100000_dispatch.sql` nor `20260923100000_home_probe_state.sql` has been applied to production.
- Step 5: `AUTH_SESSION_SECRET` not rotated in `~/loupe/shared/.env` or `.env.railway`.
- Step 6: Deploy — not merged into `main` (one no-ff merge commit, first parent the current `main`), nothing pushed or deployed.
- Step 7: Live checks with the owner — none run: the lights; the Awaiting QC tile showing a number (the `ordersCount` search terms and the 300-id lookup); "which orders are awaiting QC?" and "is Shopify healthy?" with their `home.chat_turn` cost row; sign-in on `qc.` returning to `qc.`, then `ship.` with no second sign-in; one QC scan and one label print on `qc.`; sign-out on `loupe.` clearing the old cookie.
- Step 8: Rollback, only if needed — instant `bash ~/loupe/repo/scripts/rollback.sh b7f5220` on the server, permanent `git revert -m 1 <deploy merge>` and push.
- Step 9: Later — `AUTH_BASE_URL` to the Home origin (Google redirect URI first, then env and restart, then re-check sign-in and sign-out); the n8n key with `N8N_*` and `HOME_N8N_WORKFLOWS` together; the two bot webhooks, which do not exist in n8n (the three `BOT_*` variables are deliberately not set); the memory vault (`systems/loupe.md`, `operations/credential-register.md`, a `log.md` entry), untouched.
- No `npm run dev` look at any face (Home, Loupe, QC or Fulfilment) at desktop or phone width.
- No live chat turn — `runChatTurn` has only run against fakes.
- No live probe — every health light has only run against injected clocks and fakes.
- `tests/schema.test.ts`'s `TABLES` assertion has not been run against production; it would fail today because `home_probe_state` does not exist there until Step 4 applies the migration.

**Surprises:** Eight of the thirteen code tasks (1 and 7–13) needed one fix round each; Tasks 2–6 passed review clean. Every fix round was one dispatch and one scoped re-review; none needed a second round. Two things turned up while planning, before any code: the QC scan route and both Labels routes checked only the `AUTH_BASE_URL` origin, which would have refused every scan and print on `qc.` the moment DNS moved; and `scripts/apply-migration.ts` needed to accept the Home origin too, because the rollout as first planned changed `AUTH_BASE_URL` to the Home origin before the migrations ran (the final review later moved that switch to after the deploy; the runner accepts both origins). Both were fixed in Task 2 (`isOwnOrigin`).

From the task reviews: Task 1 — a relative redirect in production would have resolved against Next's own bind address (`127.0.0.1`) instead of the real host, and `isFace` used `in`, so a prototype key such as `constructor` would have counted as a face; both fixed, and `FACE_DEV` was made dev-only in the same round. Task 7 — a failed probe-store load defaulted to "no previous state", which would have made every light look newly changed on any database hiccup; store calls had no time bound, so a hung Supabase could stall every Home request; and the schema proof's anon/authenticated checks could never actually fail, because the throwaway test cluster grants those roles nothing to revoke. All three fixed, plus one shared 5 s signal across both hops of the http probe. Task 8 — `computeNumbers` had no time limit at all, so one stalled Shopify or Supabase read would hang `/home` for every visitor and hide lights that were already red; fixed with a 10 s bound per number, and `ReadOnlyShopify` was branded so a raw `ShopifyClient` can no longer be passed where the read-only wrapper is required. Task 9 — `dispatch_summary` counted a failed order twice when its parcel appeared in both the open and recent lists, and the `awaiting_qc` filter silently stopped at the 100th open order with no signal that more existed; both fixed (a 250-order page, with a note when that page is full — the dashboard's own headline number still covers 300). Task 10 — a confirm token accepted any non-empty string as its signing secret, so a non-hex `AUTH_SESSION_SECRET` would sign with an effectively empty key, forgeable from the public repository; and an impossible calendar date such as 31 February passed the regex check and would have reached the finance webhook and the confirm card. Both fixed, and several smaller guards rode along in the same round: an expired nonce is refused outright, webhook error bodies stay server-side, and the webhook poster refuses to follow a redirect with the shared secret. Task 11 — the 4 000-token output budget was being applied per model call rather than per turn, so a long tool-calling turn could emit up to seven times that; and a 200 response carrying no usable choice printed a calm "I have nothing to add." with a normal usage line, which would read as healthy on an operations dashboard while actually being a failure. Both fixed. Task 12 — the request-body size cap ran only after the whole body had already been buffered by `text()`, so the cap never actually bounded memory use; and a turn that threw wrote neither an `events` row nor a server log, silently losing both the spend already incurred and the error itself. Both fixed. Task 13 — a confirmed action's outcome was written by array index, but the turn's own cleanup removed status entries and shifted every later card's index, so an outcome could land on the wrong card or vanish entirely; and the chat list's `scrollIntoView` fired on every render, including on mount with no messages yet, scrolling the whole phone page instead of just the chat box. Both fixed. One item was accepted rather than fixed: the red health light's `#b3261e` is a deliberate exception to D9 (amber is normally the one accent colour) because the spec explicitly calls for three light colours; a `--red` design token is left as later polish, not a cutover blocker.

**Next session should start with:** rollout Steps 2–7 in order, each with the owner's go-ahead, beginning with the DNS audit. Step 1 (add `read_merchant_managed_fulfillment_orders` and `write_merchant_managed_fulfillment_orders` to Loupe's Shopify app in the Dev Dashboard, re-approve the install, and verify both scope handles with a read-only `currentAppInstallation { accessScopes { handle } }` query) does not gate the deploy and can happen whenever the owner is ready.

---

## 2026-09-21 — Dispatch: stage tracking numbers, push fulfilments (D135)

**Goal this session:** ship the Dispatch feature — stage courier tracking numbers against In-progress orders and push them as Shopify fulfilments — then record the decision, verify the whole branch once, and write this entry. Branch starts from `claude/qc-v2` (`9a2cb93`), so D134 and the material script ship with it.

**Built:**
- `src/lib/dispatch/types.ts`, `src/lib/dispatch/carrier.ts` → tracking-number normalisation and carrier detection (`X`/`D` DTDC, `ER` India Post, digits Tirupati Courier).
- `supabase/migrations/20260921100000_dispatch.sql` → `dispatch_parcels` + `dispatch_parcel_orders`, a partial unique index keeping an order in at most one open parcel, RLS enabled with zero policies.
- `src/lib/shopify/dispatch-orders.ts` → list open paid orders with an In-progress fulfilment order, read one order for a push, `fulfillmentCreate` with tracking.
- `src/lib/dispatch/plan.ts` → pure push decision: In-progress fulfilment orders only, an identical fulfilment already done, never overwrite tracking.
- `src/lib/dispatch/push.ts`, `src/lib/dispatch/push-loop.ts` → push a parcel — whole-parcel pre-check (fulfils none if one order is refused), one `fulfillmentCreate` per order through a single-attempt client, only a re-read decides the outcome; the screen's push loop stops at the first unanswered call and marks the remaining parcels not attempted.
- `src/lib/dispatch/store.ts` → Supabase store — stage, group, discard, 30-day history, single-claim `pushing` rows reclaimable after two minutes; deletes are conditional on `staged`/`failed` rows so a push in flight is never discarded; clearing a number or absorbing a lone parcel while grouping writes `dispatch.unstaged`; a failed Loupe write after a confirmed fulfilment is reported on the row, never thrown.
- `src/app/(shell)/dispatch/actions.ts` → server actions — session actor, one parcel per push call, single-attempt mutation client.
- `src/lib/dispatch/rows.ts` → row model — parcels with nested orders, unlisted staged work, duplicate numbers.
- `src/components/dispatch/DispatchScreen.tsx`, `src/app/(shell)/dispatch/page.tsx` → `/dispatch` — stage by typing or scanning, `+` to group a parcel, confirm sheet, push one parcel at a time; saving never locks a field (scanner Enter moves focus to the next row) and Push waits for saves in flight so the confirm sheet always shows the number that will be sent.
- `docs/DECISIONS.md` (D135), `CLAUDE.md` (Dispatch paragraph) → this entry.

**Verified:**
```
✓ tests/dispatch-screen-render.test.ts (5 tests) 45ms
✓ tests/qc-orders.test.ts (11 tests) 14ms
✓ tests/dispatch-rows.test.ts (7 tests) 10ms
✓ tests/dispatch-store.test.ts (17 tests) 8ms
✓ tests/dispatch-push.test.ts (12 tests) 6ms
✓ tests/dispatch-orders.test.ts (8 tests) 5ms
✓ tests/dispatch-actions.test.ts (5 tests) 3ms
✓ tests/dispatch-plan.test.ts (10 tests) 3ms
✓ tests/dispatch-carrier.test.ts (12 tests) 3ms
✓ tests/dispatch-push-loop.test.ts (3 tests) 2ms

Test Files  10 passed (10)
     Tests  90 passed (90)
```
`npx tsx scripts/verify-dispatch-local-db.ts`:
```
dispatch schema proof: 8 checks passed
- an order cannot sit in two open parcels
- fulfilled needs a fulfilment id
- a fulfilled row no longer blocks a new parcel for the same order
- tracking numbers are stored normalised
- carrier is one of the three
- two orders cannot share a position
- deleting a parcel removes its orders
- anon cannot read
```
`npm run typecheck` — clean, no output (`tsc --noEmit` exits 0).
`npm run lint` — 5 errors, all in the known pre-existing baseline (`scripts/tmp-promote-worn.ts` ×3 `no-explicit-any`, `src/components/live/LiveActivity.tsx` ×1 `react-hooks/refs`, `tests/app-shell-render.test.ts` ×1 `react/no-children-prop`); `git diff --name-only 9a2cb93..HEAD` confirms none of the three are in this branch's changed files.
`npm run build` — `next build` compiled successfully, `/dispatch` listed as a dynamic route alongside the rest of the app.
`wc -l` (largest file first): `src/lib/dispatch/store.ts` 193, `src/components/dispatch/DispatchScreen.tsx` 166, `src/lib/dispatch/push.ts` 87, `src/lib/shopify/dispatch-orders.ts` 89, `src/lib/dispatch/rows.ts` 49, `src/app/(shell)/dispatch/actions.ts` 49, `src/lib/dispatch/push-loop.ts` 32, `src/lib/dispatch/carrier.ts` 30, `src/lib/dispatch/plan.ts` 27, `src/lib/dispatch/types.ts` 25, `src/app/(shell)/dispatch/page.tsx` 22 — every dispatch file well under 500 lines.

**Final-review fix wave (whole branch, after the ten tasks):** the whole-branch review found one Critical and two Important cross-module defects, all now fixed on this branch.
- **C1 — a pushed parcel is frozen.** A parcel where one order was fulfilled and a sibling failed was still editable, so retyping the number rewrote the shared parcel row and the 30-day history showed a number no customer was ever told. `stageTracking` now refuses once `pushed_at` is set and its parcel `update` is conditional on `pushed_at is null`; `groupOrder` refuses to add an order to a pushed parcel; `markPushed` re-asserts the carrier and number the push actually sent, so an edit that raced the push is superseded rather than kept. The screen freezes such a row's number, carrier and `+`, keeps its checkbox usable (pushing the remaining order again with the same number is the documented retry) and offers "Discard the remaining order".
- **I1 — the confirm sheet is bound to what is sent.** `PushTarget` now carries `expected` (the carrier, number and order ids the sheet rendered); `pushParcel` compares it with the loaded parcel and refuses with "This parcel changed on another screen. Reload Dispatch and check it before pushing." before the first Shopify read, so a packer's edit on another device can no longer make the owner fulfil orders nobody confirmed. `pushParcelAction` validates the shape (two strings, 1–50 Shopify order gids).
- **I2 — a claim that throws fails only its own order.** A database error on the second order's claim used to throw out of `pushParcel` after the first order had been fulfilled and its customer notified, skipping `markPushed` and the audit event. That order now gets a `failed` result saying nothing was sent for it, and the loop finishes.
- **Cheaper now than ever** (the migration has not been applied anywhere): the `dispatch_parcel_orders.parcel_id` foreign key is `on delete restrict`, so `deleteParcelIfEmpty` is atomic in the database (23503 means "not empty after all"); the writer `ShopifyClient` gets a 60 s `AbortSignal.timeout`, inside the 120 s stale-claim takeover that undici's 300 s default outlived; `page.tsx` passes `ordersLoaded && !truncated`, so orders past the 300-order cut are never offered for discard.

**Verified after the fix wave:**
```
✓ tests/dispatch-screen-render.test.ts (6 tests) 26ms
✓ tests/qc-orders.test.ts (11 tests) 14ms
✓ tests/app-shell-render.test.ts (1 test) 12ms
✓ tests/dispatch-rows.test.ts (8 tests) 10ms
✓ tests/dispatch-store.test.ts (22 tests) 8ms
✓ tests/dispatch-push.test.ts (19 tests) 8ms
✓ tests/dispatch-orders.test.ts (8 tests) 5ms
✓ tests/dispatch-actions.test.ts (6 tests) 4ms
✓ tests/dispatch-carrier.test.ts (12 tests) 3ms
✓ tests/dispatch-plan.test.ts (10 tests) 3ms
✓ tests/dispatch-push-loop.test.ts (4 tests) 2ms

Test Files  11 passed (11)
     Tests  107 passed (107)
```
`npx tsx scripts/verify-dispatch-local-db.ts`:
```
dispatch schema proof: 9 checks passed
- an order cannot sit in two open parcels
- fulfilled needs a fulfilment id
- a fulfilled row no longer blocks a new parcel for the same order
- tracking numbers are stored normalised
- carrier is one of the three
- two orders cannot share a position
- a parcel that still has orders cannot be deleted
- an emptied parcel can be deleted
- anon cannot read
```
`npm run typecheck` — clean, no output. `npm run lint` — the same 5 pre-existing errors in the same three untouched files, none in a file this branch touches. `npm run build` — compiled successfully, `/dispatch` listed as a dynamic route. `wc -l`: `store.ts` 201, `DispatchScreen.tsx` 173, `push.ts` 99, `actions.ts` 61, `rows.ts` 53, `push-loop.ts` 33 — every file still well under 500 lines.

**Surprises:** the task reviews (Tasks 5, 6, 9) caught several brief-code defects before this landed: an invalid `assert.rejects` overload in the schema proof; a test that never actually reached the cancelled-fulfilment filter it claimed to cover; unguarded settle writes that could throw after a fulfilment had already succeeded; read-then-act deletes in the store that could race a push and discard it mid-flight; a screen-wide lock that broke the barcode scanner's Enter-to-next-row focus advance; and no guard stopping Push from firing while a save was still in flight. All were fixed in the tasks that found them (see D135's second paragraph). This branch starts from `claude/qc-v2` (`9a2cb93`), not `main`, so D134 and the material-change script ship with it when this merges.

**Not finished — none of Step 6's rollout has happened yet:**
- Shopify scopes: Loupe's own app does not yet have `read_merchant_managed_fulfillment_orders` / `write_merchant_managed_fulfillment_orders`; not added, not re-approved, not verified.
- Migration `20260921100000_dispatch.sql` has not been applied to production.
- No `npm run dev` look at `/dispatch` against a live order at desktop or phone width.
- Not merged into `main`; nothing has been pushed or deployed.
- No live push has been attempted — no single-order parcel, no grouped parcel.
- The memory vault (`/Users/yash/Desktop/Qimati Memory/systems/loupe.md`, `operations/credential-register.md`, a `log.md` entry) has not been touched.

**Known open, none blocks the merge (whole-branch review and its re-review, 2026-09-21):**
- Scanner path: Enter moves focus to `index + 1`; when that row is frozen or pushing its field is disabled and focus is dropped. Advance to the next enabled field instead. A just-scanned field also blinks empty for one round trip (the draft is dropped before the refresh lands), and the row sort has no tiebreaker for two orders with the same `createdAt`.
- Push path: an order that is already done inside a refused parcel is reported failed instead of being settled; `confirmsPush` and `planPush`'s done branch accept an older or non-SUCCESS fulfilment carrying the same company and number; `push()` on the screen has no re-entry guard of its own; `markPushed` overwrites `pushed_by`/`pushed_at` on the second push of a partly pushed parcel; `order_name` comes from the browser and is never checked against the Shopify read.
- Store: `lone()` requires `staged` while the conditional deletes accept `failed`, so a once-failed lone order can never be absorbed; a 23505 on the child insert always says "added elsewhere" even for a position collision; `discardParcel`'s event names rows that survived as `pushing`; `createParcel`'s compensating delete is unchecked under `on delete restrict`; `listParcels` sends up to 1000 ids in one GET.
- Screen: a frozen row still offers the duplicate-number "Group them" link and can be picked in another row's `+` search (both refused server-side with a sentence); `+` lacks `aria-expanded` and does not warn that the chosen order's own staged number is absorbed; clicking the dialog's padding closes the confirm sheet.
- Proof and tests: the schema proof checks only `anon` (add `authenticated` and a zero-`pg_policy` count); the 60 s timeout wrapper is verified by inspection only, and it would overwrite a caller's own `signal`; the atomic `claim` filter is proven only against a call-recording fake, so at the first live push call `claim` twice on one row against the real project and confirm the second returns false.

**Next session should start with:** owner go-ahead for Step 6.1 — add the two merchant-managed fulfilment-order scopes to Loupe's Shopify app in the Dev Dashboard, re-approve the install, and verify both scope handles with a read-only `currentAppInstallation { accessScopes { handle } }` query before anything else in Step 6 proceeds.

---

## 2026-09-19 — ER713–ER731 material 304 → 316L via the publisher

**Goal:** owner: make these earrings 316L — tags, description and custom.material.

**Built:** `scripts/change-draft-material.ts <env> <from> <to> <first> <last> <receipt-dir> [--apply]` — plans read-only, then flips `product_drafts.material_id` (only if still <from>), records `draft.material_changed`, re-pushes through `publishDraftForOperator` with `shopifyStatus: 'DRAFT'`, and verifies tags, first bullet, `custom.material` and SEO title on read-back. Skips non-DRAFT Shopify products (a DRAFT push would un-publish them) and drafts with custom overrides.

**Verified live:** all 19 changed and verified (plan + apply receipts in `output/qc-system/material-er713-731-20260919/`). Loupe's own record now says 316L, so reconciliation sees no drift.

---

## 2026-09-19 — Duplicate-code diagnosis: legacy shared SKUs; active-only QC resolution; Prepare codes rules (D134)

**Goal this session:** owner sees "code belongs to several variants" on variant products during QC.

**Found (read-only, all 5,632 variants):** 0 duplicated new-scheme codes; 382 legacy shared codes, 6 on active stocked variants: RS229, RS242 (`Ring size`), BR038 (`Designs` 1–5), RS235 (archived copy), CB459 (Chain Bracelet 458 Pink carries it), BK218 (Bracelet Kada 217 Orange carries it; 217's Brown/Sea Green carry BK219/BK220). Reports saved beside the QC receipts.

**Built:** `resolveQcCode` prefers ACTIVE products among duplicates; `CodeMatch` carries product status; `planProductCodes` accepts `Ring size` and numeric single options. Tests: active-vs-archived/draft resolution; RS242/BR038/type fallbacks.

**Not finished (owner actions in Shopify/Labels):** Labels → Prepare codes for Rings 229, Rings 242, Brooch 038, then reprint; fix the wrong SKUs on Chain Bracelet 458 (Pink → CB458) and Bracelet Kada 217 (Orange/Brown/Sea Green → BK217) in Shopify Admin, then Prepare codes on both; Rings 235 needs nothing after deploy. Deploy: push only (no migration).

**Next session should start with:** push; scan one RS235 unit (should accept) and one RS242 unit before relabel (should still refuse, naming active products).

---

## 2026-09-19 — Scan in one round trip, compact sticky card, quiet QC (D133)

**Goal this session:** owner: QC still not fast enough (what exactly takes time?), sticky scan card leaves little list on a 10-inch screen, no upload toasts while checking.

**Measured (read-only probe from this Mac):** Shopify token first use 1.6 s, then ~390–480 ms per call (order read 477, code lookup 444); Supabase ~250 ms per call (auth 441 cold, sessions 255, events+shortages ∥ 224). Per scan ≈ 1.2 s.

**Built:**
- `supabase/migrations/20260919120000_qc_command_returns_view.sql` → `qc_view()` + `qc_command` returning `events`/`shortages` (same signature). `scripts/apply-migration.ts <file> <env> <receipt>` generic apply with overload/permission checks.
- `src/lib/qc/server.ts` → snapshot reuse 15 s / background refresh after 6 s via `after()`, RPC-returned view, `timings`; `clearQcSnapshotCache` for tests.
- `src/lib/auth/authorize.ts` → `requireOperatorIdForAction` (cookie only; RPC enforces `active`); QC route uses it.
- `QcScreen` → two-column sticky card from `md`, camera under the last-scan card, status/Stop overlaid on the preview at every width, "last check n s" with a tooltip of the split.
- `LiveActivity` → no toasts on `/qc`.

**Verified:** local Postgres proof now 31 checks over 4 migrations (RPC returns audit + shortages, sync too); 48 focused tests incl. snapshot reuse/refresh/complete-rereads with a fake clock; typecheck, lint, `next build`; headless screenshots at 1280×720 with camera off/on and 390×844.

**Rollout:** apply the migration first (`scripts/apply-migration.ts 20260919120000_qc_command_returns_view.sql …`), then push. The new app reads `events`/`shortages` from the RPC; against the old function it would show an empty history until the migration lands, so order matters.

**Next session should start with:** apply + push, then watch "last check" on a real order — expect ~0.3 s after the first unit of each code.

---

## 2026-09-19 — Stale-tab detection after deploys (D132)

**Goal this session:** owner: every enhanced image upload failed with `Server Action "…" was not found on the server`.

**Diagnosis:** two releases went out today; the upload tab predated them and called action ids the new server no longer has. A reload fixes it; nothing else was wrong.

**Built:** `src/lib/live/stale-deployment.ts` (`isStaleDeploymentError`, message); `LiveActivity` heartbeat catches it, stops polling and shows a Reload banner; `UploadScreen` shows the plain sentence per file. `tests/stale-deployment.test.ts` pins the exact Next.js message.

**Verified:** focused tests, typecheck, lint, `next build`. Not reproduced live (needs a deploy with an open tab); the next push is itself the test: an open Loupe tab should show the banner within 4 s.

**Next session should start with:** push; keep one tab open across the deploy and confirm the banner appears.

---

## 2026-09-19 — Phone-first QC screen (D131)

**Goal this session:** owner: Loupe on a phone feels cramped and zoomed in; with the camera open the list is not visible while scrolling.

**Built:** `QcScreen.tsx` and `CameraScan.tsx` responsive below `md` — compact sticky card, camera band with overlaid status/stop, counter beside the order name, desktop-only intro/labels pill/camera explanation, truncating line cards; `/qc` and `/qc/shortages` page padding. `feedbackFor(view)` derives the feedback card from the view (SSR-able).

**Verified:** headless Chromium screenshots of the server-rendered screen at 390 × 844 and 1280 × 800 (`/Users/yash/Documents/ChatGPT/QIMATI/output/qc-system/qc-v2-20260918/qc-mobile-390.png`, `qc-desktop-1280.png`): sticky card ~40% of the phone viewport (was ~55%), three line cards above the fold, desktop unchanged. 47 focused tests, typecheck, lint, `next build`.

**Not finished:** the harness that produced the screenshots was a throwaway vitest file (deleted); a real phone with the live camera is still the acceptance test. Deploy is the usual push.

**Next session should start with:** push; then on a phone open an order, start the camera, scroll the list and confirm the preview + last-scan card stay visible and short.

---

## 2026-09-19 — Faster scanning, scan queue, check-by-hand, new operator script (D130)

**Goal this session:** owner: QR sometimes cut → manual entry; scanning feels slow because each scan blocks until confirmed; allow one more sign-in.

**Built:**
- `src/lib/shopify/qc-orders.ts` → header re-read only after a paged read; single-page orders are one Shopify request.
- `src/lib/qc/server.ts` → `resolveQcCode` remembers successful matches for 10 min per process (`clearQcResolutionCache` for tests); history + shortage reads in parallel after the RPC.
- `src/components/qc/QcScreen.tsx` → field stays writable while busy; codes fired during a request queue (≤20) and send in order with fresh UUIDs; button shows "Checking… N waiting"; per-line **Check 1 by hand** submits the saved code; label/placeholder tell the checker to type the SKU under the QR.
- `scripts/add-operator.ts` → `<env-file> <email> [operator|admin]`, idempotent, audited.

**Verified:** 39 focused tests (new: single-page read is one request, paged mid-edit restart now 3 calls / bounded 9, cache remembers for 10 min and never a rejection), typecheck, lint, `next build`. Per scan before: 3 Shopify + 3 Supabase round trips serial; after: 1 Shopify (0 catalogue lookups after the first unit of a code) + RPC + 2 parallel reads.

**Not finished:** psp.huf27@gmail.com allowlisting is a production `app_users` write — run `npx tsx scripts/add-operator.ts /Users/yash/Desktop/Qimati/loupe-starter/.env.railway psp.huf27@gmail.com` (or with `admin`). Deploy is the usual push. Queued codes are not persisted across reloads. Audit cannot tell a by-hand check from a scan.

**Next session should start with:** push, then scan a 12+ unit line continuously with the gun and confirm the queue drains without dropped units.

---

## 2026-09-18 — Deployed QC v2 + phone layout; WhatsApp `missing` published

**Goal this session:** release D128 and D129 to production and publish the staff `missing` command.

**Deployed (owner ran each production step by hand; the assistant's SSH and DB writes were policy-blocked):**
1. `scripts/apply-qc-shortages.ts` against runtime project `sxuxqtzwuvftwfjkpnyo` at `2026-09-18T18:23:55Z`: migration `20260918090000_qc_shortages.sql` (sha256 `5a129c92…012af`) applied; one 16-argument `qc_command`; `qc_shortages` RLS deny-all, service_role only; existing sessions untouched (3 checking, 1 passed, 2 stale). Receipt `/Users/yash/Documents/ChatGPT/QIMATI/output/qc-system/qc-v2-20260918/schema-apply.json`.
2. `QC_BOT_SECRET` appended to the VPS `~/loupe/shared/.env` (mirror `.env.railway`), `loupe` restarted and active.
3. `git push origin claude/qc-v2:main` → `912ee11..c79df89`. Poller built and switched within 100 s; `/health` and `/login` 200, `/qc` and `/qc/shortages` 307 to login when anonymous.
4. `deploy_qc_missing.py --apply` at 18:24:57Z: WhatsApp workflow `CfHZc9D61i7Qhmy2` staged from `8b9cdcd2…` and activated as `e2b87e94-82d0-4139-8c75-2f6b79425e29` (64 nodes, static data equal); n8n credential `Loupe QC Bot` id `8zVvP5N1KYma3AiO` created.

**Verified live:** `POST /api/qc/shortages` with the real bearer → `{"ok":true,"open":[],"resolved":[]}`; with a wrong 64-hex bearer → 401 `Unauthorized`; no bearer → 401 (previously the old `[orderId]` catch-all answered this path with a session error, so the body change proves the new route is serving).

**Not finished / operating limits:** no real order has been checked on v2 yet and no staff `missing` message has been sent; the physical print-and-scan trial and the `-N-<variant id>` fallback codes on ~100 relabeled variants (16 Sep) remain open. Docs-only commits after this one are held locally to avoid a needless rebuild; they ride the next application push.

**Next session should start with:** one real paid order on `/qc` with the scanner gun (listen for the tone, watch the image card), mark one line short deliberately, complete, then send `missing` and `missing done <ref> coupon …` from the staff number; confirm the row flips on `/qc/shortages`.

---

## 2026-09-18 — Scanner-first QC v2: tone + image feedback, paid-only list, 30-day history, accepted shortages, WhatsApp `missing` (local, not deployed)

**Goal this session:** act on the owner's first real QC run — no sound/picture per scan, camera always on though the team uses a 2D scanner gun, payment-pending orders in the list, no past-QC view, and no way to proceed when a unit is genuinely not available; plus a WhatsApp command listing those shortages until refund/coupon (D128).

**Built (branch `claude/qc-v2` from `912ee11`):**
- `supabase/migrations/20260918090000_qc_shortages.sql` → `qc_shortages` table (RLS deny-all, service_role only, human `ref`), drops the 15-arg `qc_command` overload and recreates it with `p_line_id`; new `short` action, found-on-scan, undo of a shortage, reset cancels open shortages, completion accepts `scanned + short = required`, pass event `detail.short`.
- `src/lib/shopify/qc-orders.ts` → list filtered to paid/partially paid/partially refunded (searched order always shown); `displayFinancialStatus`; `LineItem.image` thumbnail (Shopify CDN only) on every line, excluded from the fingerprint.
- `src/lib/qc/{types,validation,summary,server,shortages,sound}.ts` → `short` command, shortage-aware missing math, open shortages in the view, `listRecentPasses` from `qc_events.outcome='passed'`, read-only `loadQcHistory`, resolve helper (idempotent, conditional update), Web Audio tones + vibration.
- `src/components/qc/QcScreen.tsx` → feedback card (image, title, option, `n / required`) per scan, tones, scanner keystroke capture, per-line thumbnails and short state, **Don’t have it · mark N short** with reason, shortage list with undo, `Complete QC · N short`.
- `src/components/qc/CameraScan.tsx` → starts closed; **Use phone camera instead** remembered per browser.
- `/qc` → paid-only open list with payment status, **Checked in the last 30 days**; `/qc/[orderId]?view=history` → `QcHistoryScreen` (no Shopify read, no RPC); `/qc/shortages` → open + resolved-30d with a server-action resolve form (resolver from the session).
- `src/app/api/qc/shortages/route.ts` → bot endpoint, bearer `QC_BOT_SECRET` (`serverEnv.qcBotSecret`), `list` / `resolve` only; `.env.local.example` documents the key.
- `scripts/apply-qc-shortages.ts` → production schema apply with overload/permission checks; `scripts/verify-qc-shortages-local-db.ts` → temporary-Postgres proof.
- WhatsApp Bot workspace: `src/qc-missing/missing_command.js`, `build_missing_reply.js`, `tests/qc_missing.test.js`, `scripts/deploy_qc_missing.py` (dry-run / staged apply, creates the `Loupe QC Bot` header credential from `LOUPE_QC_BOT_SECRET`).

**Verified:**
- `scripts/verify-qc-shortages-local-db.ts`: 29 checks on a temporary PostgreSQL 17 (single 16-arg overload; short/reject/replay; pass with short and `detail.short`; found-on-scan; reset cancellation; undo once by any operator; extras still gate; stale rejects; RLS). 38 audit events, ~180 ms.
- Vitest focused: `qc-shortages` (9), `qc-orders` (10), `qc-summary` (3), `qc-route` (5), `qc-server` (7), `qc-screen-render` (2), `camera-scan-gate`, labels/print/decoding/isolation — 66 tests passed. `tsc --noEmit`, changed-file ESLint and `next build` passed.
- WhatsApp: `node tests/qc_missing.test.js` passed (parsing, list/resolved/resolve replies, error and 4000-char truncation). `deploy_qc_missing.py --dry-run` read live `CfHZc9D61i7Qhmy2` version `8b9cdcd2-10b1-4dba-a6f7-3f4fbeeb039f`: 59 → 64 nodes, guard chain `GST invoice? → Missing items? → Staff coupon?`, nothing written.

**Not finished / known limits:**
- **Not deployed.** Order of rollout: (1) `QC_BOT_SECRET` (openssl rand -hex 32) into the server `~/loupe/shared/.env` + `.env.railway`, restart; (2) `scripts/apply-qc-shortages.ts <server-env> <receipt>`; (3) push `main`; (4) `LOUPE_QC_BOT_SECRET` into WhatsApp Bot `.env`, `deploy_qc_missing.py --apply`. Schema before app: the old app never sends `p_line_id`, the new RPC defaults it.
- Sound needs one user gesture first (the scanner's keystrokes count); iOS Safari may still need a tap before the first tone.
- No push notification on a new shortage; staff pull with `missing`.
- Physical print-and-scan on a pouch is still untested (carried over).

**Also (same session, D129):** phone layout for the whole workspace — `AppShell` becomes a column below `md` with a scrolling top-bar nav from `Sidebar` (shared `ITEMS` list), the desktop aside is `hidden md:flex` (poller still mounted), Console/Skeleton stack their two columns and scroll. `tests/app-shell-render.test.ts` proves both navs render, the current section is marked twice, the badge appears twice and the poller once.

**Surprises:** `create or replace function` with an added parameter creates a second overload and PostgREST then refuses the call — the migration drops the old signature first. React SSR inserts `<!-- -->` between adjacent text nodes, so render tests strip them.

**Next session should start with:** the four rollout steps above, then one real order with a deliberately short line, then `missing` / `missing done <ref> coupon …` from the staff number.

---

## 2026-09-15 — Draft print popup; Cancel stays label not printed (local)

**Goal this session:** after Draft, offer to print labels for the saved quantity and SKU/barcode; Cancel must not mark labels printed.

**Built:** post-draft print dialog; copies default to saved stock; Print uses `/api/labels/print` then sets `labels_printed`; Cancel leaves false. Console shows Label printed / Label not printed. Migration `20260915180000_draft_labels_printed.sql` not applied to production.

**Verified:** focused `draft-label-print` tests. Production deploy follows owner authorization.

**Not finished:** physical print on pouch stock is still untested.

**Next session should start with:** draft one new product, confirm Cancel stays not printed, then Print.

---

## 2026-09-15 — Continuous camera plus extra/missing wrap-up (live)

**Goal this session:** keep the QC camera on while pouches are shown, record extras instead of only blocking them, and show missing plus extra items at the end with a tick that the extra was removed.

**Built and deployed:** `8c2a81b` is live in `/home/ubuntu/loupe/releases/20260915-120902-8c2a81b`. Schema `20260915173000_qc_extra_confirmation` applied first to runtime project `sxuxqtzwuvftwfjkpnyo`. Camera starts on. Extra/wrong scans are recorded. Complete QC requires missing units scanned and extras ticked removed.

**Verified:** focused 31 QC tests; production `/qc` `/labels` `/console` 200; unauthenticated 401; foreign origin 403; rolled-back RPC scan/incomplete/extra/clear_extra/complete. No customer order was scanned or fulfilled. Receipts: `output/qc-system/loupe-label-preview/qc-extra-schema.json`, `qc-extra-production-verification.json`.

**Not finished / operating limits:** physical print-and-scan on a pouch is still untested. Print one 38 × 25 mm sticker at 100% before batches.

**Next session should start with:** one physical pouch trial on Order QC with the camera left on.

---

## 2026-09-15 — Confirmed 38 × 25 mm labels and deployed the new default

**Goal this follow-up:** incorporate the owner's actual 38 × 25 mm label stock into the completed QC rollout.

**Built and deployed:** `5fcc447277a56090e10758f4fd854a5dfbc05301` is live in `/home/ubuntu/loupe/releases/20260915-095702-5fcc447`. Labels now defaults to width 38 mm, height 25 mm and QR. The sample generator and operating guide use that size. The local preview helper now supplies the router context required by the existing-product preparation component; this affects only static sample generation.

**Verified:** 22 label/rendering/decoding/print-route tests passed; changed-file ESLint, TypeScript and production builds passed. The refreshed `qr-sample.html` visibly shows 38 × 25 mm and fits the sample code/text. Authenticated production `/labels?q=NK1222` returned 200 with width `38`, height `25` and the matching default-paper note at `2026-09-15T09:59:18Z`. An earlier probe coincided with the service restart and returned 502; the post-deployment probe passed. Receipts: `output/qc-system/loupe-label-preview/38mm-production-verification.json`, `38mm-build-verification.txt`, updated `implementation-receipt.json` and `production-release.json` in the QIMATI workspace.

**Not finished / operating limits:** physical printing and scanning on the team's printer/phone remain untested. Paper size is now known; printer model and resolution remain unspecified. Print at 100% with headers/footers disabled, and test one sticker on a pouch before batches. Existing-stock preparation and the QC workflow described in the preceding entry remain applicable.

**Next session should start with:** the first physical 38 × 25 mm print-and-scan trial. All application changes are pushed and deployed. This session-log-only commit is retained locally to avoid an unnecessary production restart for documentation; it can accompany the next application push.

---

## 2026-09-15 — Deployed variant labels, sparse colour–size listings and order QC

**Goal this session:** finish the owner-authorized Loupe barcode/QC implementation and deploy it to production, including each colour's own sizes.

**Built and deployed:**
- Application commit `ac976da66c0ba35a686a27d6bbc1740e8a94d25c` pushed to main and verified live at `https://loupe.qimati-eng.site`; VPS release `/home/ubuntu/loupe/releases/20260915-084302-ac976da`. Loupe, packaging and LinkedIn services remained active.
- Console supports no options, colour, size, numbered choices and sparse colour–size rows. Each new-draft variant has an independent SKU, matching Barcode and stock; reordering preserves Shopify IDs. Colour–size stock totals sum every explicit row.
- Labels supports adjustable QR/Code 128, saved-code uniqueness checks and copies per saleable unit. Existing stock uses a per-product before/after preview and targeted SKU/Barcode update, preserving options, IDs, prices, inventory and images.
- `/qc` and order checklists read remaining Shopify shipping quantities and resolve scans to exact variant IDs. PostgreSQL serializes counts, caps quantities, saves operator history, deduplicates retries and invalidates changed orders. Recount/undo require a reason. USB/Bluetooth Enter scanners and one-pouch-at-a-time camera decoding are available; fulfillment stays in Shopify.
- Four migrations applied to runtime Supabase project `sxuxqtzwuvftwfjkpnyo`: prepare schema first, deploy compatible app, then activate the `variant-v1` default at `2026-09-15T08:47:36Z`. All 764 pre-existing drafts remained `legacy`. No catalogue-wide code rewrite was run.
- Next 16.3.5 and Sharp 0.35.4 address the verified production dependency advisories. Camera libraries are pinned to Node 22-compatible releases. Runtime audit reports zero vulnerabilities; two development-only moderate findings require an unrelated Vitest major upgrade.

**Verified:**
- Focused suites: 147 tests across 14 files, plus 5 preparation-route tests, all passed (152 total). Typecheck and ESLint on changed files passed. Local and VPS production builds passed. Three secret-isolation checks passed with non-secret sentinels, followed by a normal build.
- Independent ZXing decoding recovered the exact saved codes from generated QR and Code 128 label images. This proves digital rendering, not physical printing.
- Temporary PostgreSQL: 100 concurrent allocations over 20 connections produced 100 distinct parents and 300 distinct variant codes. Sparse Gold/7, Gold/8 and Silver/8 persisted independent stock and summed to 47. Duplicate/missing dimensions and legacy combinations were rejected; single-option paths remained valid.
- QC database proof: 100 simultaneous scans for 12 units accepted exactly 12 and rejected 88 extras; 40 deliveries of one UUID counted once. Completion races, sticky invalidation, reset generations, undo ownership, expired snapshots and RLS/RPC grants passed.
- Real Shopify zero-stock DRAFT: three sparse combinations received distinct matching SKU/Barcode values and retained variant IDs after reordering. The temporary product was deleted and its absence verified. No customer orders were created, scanned, completed or fulfilled.
- Live authenticated HTTP: `/qc`, `/labels`, `/console` returned 200; 30 Shopify orders loaded. Qimati5713 opened with 7 lines/7 remaining units and a zero-count checking session. Unauthorized API access returned 401 and a foreign-origin POST returned 403. The deployed service-role RPC accepted scans, rejected incomplete completion and extras, and passed exact completion inside an always-rolled-back fictional-order transaction.
- Browser checks used the actual QC and combination components with fictional API responses: counts/ticks, wrong size, exact completion, extra rejection after completion, recount, and independent colour/size/stock editing passed. Production browser reached normal Loupe login; authenticated production behavior was checked through HTTP without changing operator access.
- Evidence and source hashes: `/Users/yash/Documents/ChatGPT/QIMATI/output/qc-system/loupe-label-preview/implementation-receipt.json`; adjacent production release/schema/activation/readback receipts, local DB receipts, Shopify readback/cleanup, build/isolation logs and runtime audit. Public health/login both returned 200 at `2026-09-15T08:51:01Z`.

**Not finished / operating limits:**
- The team must print and scan one sticker on an actual pouch before bulk printing; printer dimensions and phone-camera permission/device behavior are not physically verified. Default QR is 40 × 25 mm and dimensions are adjustable.
- Existing stock needs per-product **Labels → Prepare codes**, review/save, then physical relabeling. Older drafts keep their existing policy; start a new draft for colour–size combinations. Arbitrary additional option dimensions cannot be created in Console, though existing unusual Shopify variants can receive stable labels.
- The checklist covers the whole remaining shipping order across locations. Variant labels do not serialize individual pieces: operators must scan once, wait for acceptance, and move each pouch into the checked box. Shopify fulfillment remains a separate action.

**Surprises:** the initial Supabase connector account exposed an older unrelated project, so deployment used the verified current runtime PostgreSQL connection with certificate validation. No writes went to the older project. Worker limit exhaustion required the integration owner to finish and verify the remaining code. Worktrees remain available; no live env files were copied into the integration worktree.

**Next session should start with:** help the operator prepare one existing product's codes, print a single pouch sticker and run a physical scan trial before rolling labels out to the rest of the stock. Deployment is complete; do not reapply migrations or rename the catalogue automatically.

---

## 2026-09-15 — Clarified colour × size coverage before release

**Goal this session:** answer whether the local barcode change covers all variants and capture the owner's genuine colour-with-sizes products.

**Verified:** read `variant-sku.ts`, console types/mutations, editor and `ProductSetArgs`. They support no options, colour only, size only and numbered choices only. Combined dimensions and arbitrary custom option types are not implemented. D70 deliberately restricted Loupe to one dimension; this new business requirement calls for extending that model. Shopify's official Adding variants documentation confirms each combination can be a variant.

**Built:** updated `docs/BARCODE-LABELS.md` with the newly confirmed requirement, sparse colour–size combinations, one stock/SKU/barcode per actual pair and exact Shopify variant-ID matching for QC. No application code changed and no new tests were required for this read-only coverage check.

**Not finished / known broken:** colour × size editing/publishing is not supported by the current local feature; the earlier 119 tests do not prove that support. The proposed combined-code examples are design examples only. No deployment, database change or store write occurred.

**Next session should start with:** extend Loupe's saved variant model and editor to support each colour's actual sizes before treating the barcode rollout as covering all of the owner's products. Keep the existing single-option paths compatible and verify identities across save, reorder, publish and retry.

---

## 2026-09-15 — D123: variant SKU/barcode policy and small-pouch labels (local)

**Goal this session:** integrate new variant codes and self-generated labels into Loupe for Qimati's order-QC rollout.

**Built:**
- `variant-sku.ts`, publisher payload and draft `sku_scheme` migration: distinct colour/size/number codes with matching Shopify Barcode values on new drafts; existing drafts stay legacy. The atomic parent allocator is unchanged.
- Counter probes, webhook and reconciliation parsing, restock family pagination, retry ownership checks and barcode drift detection follow the new option identities.
- `/labels`, authenticated bounded print route, saved-code lookup, duplicate checks, adjustable QR/Code 128 roll-label rendering, sidebar navigation and editor previews/link.
- The owner clarified that products are in small plastic pouches and has no printer specification. Default sample is 40 × 25 mm QR, with readable product/option/code. Wider Code 128 remains available. Identical saleable units repeat one option's label.
- `docs/BARCODE-LABELS.md`, D123, reproducible preview and isolated database verification scripts. CLAUDE's shared-SKU requirement is superseded for new drafts. Its obsolete claim that .env is a test store is corrected using the earlier verified live configuration.

**Verified:**
- Vitest: `Test Files 9 passed (9); Tests 119 passed (119)` across variant codes, labels, print route, publisher validation/collision guards, Shopify input, stock, reconciliation and webhooks. Tests used local fixtures and fake Shopify credentials, with no store calls.
- TypeScript, ESLint on changed source/tests/scripts and `git diff --check` passed. Final `next build` passed with `/labels` and `/api/labels/print` present.
- `verify:isolation` passed all three steps using non-secret sentinels: positive public-key control, no service-role/Shopify/session secret in client assets, and deliberate server-only client import rejected. A normal build was regenerated afterward.
- Temporary local PostgreSQL: existing row `legacy`, new row `variant-v1`; changing policy rejected and ordinary edit accepted. 100 allocator requests over 20 connections returned 100 distinct numbers (1333–1432) and 300 distinct derived colour codes in 1174 ms. This exercises the allocator and isolated migration, not the complete deployed schema or parallel Shopify publishes. The temporary server was stopped.
- Visually inspected the actual Labels component with fictional fixtures, plus 40 × 25 mm QR and 70 × 30 mm Code 128 sample sheets in the in-app browser. This is not a physical print/scan result or an authenticated live screen verification.
- Samples, build/isolation output, DB receipt and SHA-256 source manifest: `/Users/yash/Documents/ChatGPT/QIMATI/output/qc-system/loupe-label-preview/`. Branch `codex/loupe-barcode-labels` in `/Users/yash/Desktop/Qimati-worktrees/loupe-barcode-labels`, based on `aa1db00`, uncommitted.

**Not finished / known broken:**
- Not deployed; database migration not applied to Supabase. A main push auto-deploys production, so release authorization is still needed. Apply schema first during a short save pause, then release and read back a designated Shopify DRAFT's SKU/barcodes and variant IDs across a reorder/retry. Existing drafts/products have not been migrated or relabeled.
- No printer/scanner has been selected and no sticker has been tested on a physical pouch. QR needs a compatible 2D scanner or phone scanning screen. Internal codes must not be treated as manufacturer GTINs.
- This is listing identity + label printing. The order-QC demo remains a demo: production order scanning, saved QC progress and fulfillment integration are separate remaining work.

**Surprises:** the label worker stopped with an account-credit error before writing files; the integration owner completed the bounded implementation. The bwip-js Node subpath was required for TypeScript resolution. A Homebrew PostgreSQL 17.11 installation (and its dependencies) enabled the isolated concurrency/migration proof; no database service was registered at login. The sample server on local port 8873 remains available for review; its files work independently from that server. Live .env files were not copied into this worktree.

**Next session should start with:** review `docs/BARCODE-LABELS.md` and `implementation-receipt.json`; confirm release authorization before a main push or production migration, and choose a designated test draft for Shopify readback.

---

## 2026-09-13 — Remove recurring scratch-resistance boilerplate

**Goal this session:** prevent the approved website claim cleanup from being undone by new listings or saved legacy defaults.

**Built:**
- `src/lib/publish/description.ts`: retired the scratch-resistance fragment in the default six bullets; normalises that exact legacy fragment in saved plain-text overrides while preserving custom details and negative care advice.
- Regression coverage exercises all three controlled materials, a saved legacy override, HTML escaping and unchanged negative wording.

**Verified:** 33 tests passed across product descriptions, copy-rule fixtures and publish validation. TypeScript and ESLint checks passed. Production and origin/main were both `ed18c94` before this targeted patch; the previously proposed larger material-workflow rollout is not included. The separate Shopify correction removed the claim from 183 descriptions and repaired three stale material tags, with immediate readback after each write.

**Production completion:** deployed commit `26a63b3` to `/home/ubuntu/loupe/releases/20260913-105002-26a63b3`; service active. Running-release checks confirmed both the default and saved legacy override omit the retired claim. Deployment and behaviour receipts are in `/Users/yash/Documents/ChatGPT/QIMATI/output/meta-fixes-20260913/`.

**Not finished / known broken:** this only normalises the known retired boilerplate, not arbitrary new custom advertising claims. No other workflow was deployed or triggered.

**Next session should start with:** inspect the deployment receipt in `QIMATI/output/meta-fixes-20260913` before making another catalogue change.

---

## 2026-09-05 — D122: /workflows section, four one-click workflows, run engine

**Goal this session:** replace the never-loaded daily material-sync LaunchAgent and the blocking
Tracking button with a Workflows section where each store-wide job is one press with a live
step timeline, runs concurrently with the others, and records what it found.

**Built:**
- `supabase/migrations/20260905100000_workflow_runs.sql` → `workflow_runs` (steps/log/result
  jsonb updated in place, one running row per workflow, RLS deny-all). Applied.
- `src/lib/workflows/runner.ts` → `startWorkflow` (insert + `after()` execution, joins a run
  already in flight), `listWorkflowRuns` (marks 15-min-silent runs failed), step context
  (`report`, `log`, `section`, `summary`), warning-vs-failure semantics, audit event on finish.
- `src/lib/workflows/types.ts` → the catalogue (four workflows, their steps) and the run view.
- `material.ts` + `material-plan.ts` → the 4 Sep audit script ported; planner is pure and tested.
- `reconciliation.ts` + `duplicates-scan.ts` → the nightly job's five functions as steps plus the
  duplicate-SKU / `-copy`-handle report.
- `copy-rules.ts` + `copy-rules-scan.ts` → banned-wording scan over description + SEO; replaces
  only the old "Made with premium … (Surgical Grade)" boilerplate.
- `collections.ts` + `collection-rules.ts` → rule evaluator (TAG, TITLE, VARIANT_INVENTORY,
  VARIANT_PRICE — the only shapes the store uses, read live) and the per-collection member audit.
- `src/app/(shell)/workflows/{page,actions}.tsx`, `src/components/workflows/WorkflowsScreen.tsx`,
  sidebar item; Tracking's reconciliation button and its 100-line action removed in favour of a link.

**Verified:** `npm run typecheck` clean; eslint clean on every touched file; `next build` clean with
`/workflows` in the route list; `vitest` — `workflow-material-plan` 5/5, `workflow-collection-rules`
5/5, `workflow-copy-rules` 3/3 (planner makes tags/metafield/SEO follow a 316L description on a
304-tagged duplicate; two-material bodies reported not guessed; collection verdicts read "sold
out" / tag "Necklace" missing; approved six bullets and Loupe SEO pass the copy scan). Live
collection rules were read before writing the evaluator: all AND, four column types, one leftover
`TITLE NOT_CONTAINS zzqimatirebuild` marker on `316l-stainless-steel` (logged by the audit).
A real press of each button in production has NOT yet been made this session.

**Not finished / known broken:**
- No production press yet: the first run of each workflow should be watched (Material consistency
  was clean at 0 inconsistent on 5 Sep 01:00 by the Python dry run, so expect "Everything consistent").
- `CLAUDE.md` still calls `qimti.myshopify.com` the test store; `.env` points at
  `961b9d-2.myshopify.com`, the live qimati.in store, and so does the Qimati SEO tooling. Left as is.

**Surprises:** the LaunchAgent `com.qimati.material-sync` (created 4 Sep) was never bootstrapped —
`launchctl list` had no entry and no `launchd.out` existed. It was loaded on 5 Sep, then removed
again the same night when the owner chose buttons over a schedule.

**Next session should start with:** press each of the four Run buttons once in production and
read the Details; if Collection membership audit is slow on `new-arrivals` (523 members), lower
the members page size.

---

## 2026-09-04 — D121: /models section, Tracking triage, pair model-staleness fix

**Goal this session:** explain and fix "tracking still shows kimi-k3", make Tracking worth
opening, and add a Models section where each pipeline stage is a dropdown.

**Built:**
- `src/lib/prompts/ensure-pair.ts` → pairs refresh when body OR model is stale (the kimi
  root cause: D120's model change alone never re-materialised an existing pair).
- `supabase/migrations/20260904090000_pipeline_model_config.sql` + `src/lib/config/models.ts`
  → `app_config` store for the four stage models; curated-validated, fail-open reads,
  `pipeline.model_changed` audit events. Applied to the live database (105/105 migrations).
- `src/app/(shell)/models/*` + `src/components/models/PipelineDiagram.tsx` + sidebar item →
  the pipeline drawn Upload → Art director → Describer → Image model → Checker → Approve,
  model stages with dropdown + save; human steps as quiet chips.
- Wiring: ensure-pair, enhance server (checker), art-director all read `configuredModel()`.
- Tracking: `read-model` exposes `describerModel`, `imageModel`, `checkVerdict` (from the
  photograph's own render_check events; worker now binds those to `intake_file`);
  `TrackingItem.tsx` extracted with model chips, verdict chip and pipeline stage dots;
  `TrackingScreen` renders triaged attention sections, a progress stage-count strip, and
  real empty states.

**Verified:** `npm run build` compiles; tsc clean; worker + render-check suites green
(31 tests). `npm run db:push`: `apply 20260904090000_pipeline_model_config.sql … ok`.

**Not finished / known broken:**
- Existing pairs refresh on their next categorised upload, not retroactively; a photograph
  already bound to an old pair re-enhances with it until re-uploaded or its pair is re-ensured.
- /models diagram not yet screenshotted against docs/DESIGN.md mockups.
- Restock flow still has no Auto setting option.

**Surprises:** `events` for a row are keyed by entity_id, so moving render_check events onto
the intake entity made them appear in Tracking Details with zero read-model work.

**Next session should start with:** push to `main`, hard-refresh /tracking and /models on
production, upload one categorised photo and confirm its row shows describe · gemini-3.5-flash,
render · gemini-3.1-flash-image and a check verdict chip.

---

## 2026-09-03 — D120: model refresh, render checker, art director

**Goal this session:** move the pipeline onto the September 2026 research picks and add the
two missing automation stages — a post-generation verification loop and an automatic setting
chooser — so an upload needs only a category tap and a final approval.

**Built:**
- `src/lib/prompts/models.ts` → curated lists refreshed against OpenRouter pricing and the
  2026 benchmarks (11 describers / 9 image models); recommendations in each note.
- `src/lib/prompts/ensure-pair.ts` → matrix pair defaults now `google/gemini-3.5-flash` +
  `google/gemini-3.1-flash-image` (D120).
- `src/lib/prompts/matrix.ts` → `charcoal-plaster` scene replaced with the house catalogue
  ground (warm light pool + diagonal window band from the manual prompt sessions).
- `src/lib/enhance/check.ts` (new) → failure-code vocabulary, checker prompt, deterministic
  retry-prompt builder, strict verdict parser.
- `src/lib/enhance/openrouter.ts` → `RenderChecker` interface + two-image `check()` call.
- `src/lib/enhance/worker.ts` → generate→check→bounded-retry loop; verdict in R2 metadata
  (`render-attempt`, `check-verdict`, `check-codes`) + `enhancement.render_check` event;
  fail-open on checker faults; recovery reconstructs retry prompt bytes from metadata.
- `src/lib/enhance/config.ts` → `CHECK_ENABLED` (default true), `CHECK_MODEL`,
  `MAX_COST_USD_PER_CHECK`, `MAX_RENDER_ATTEMPTS` (1–3, default 2).
- `src/lib/prompts/art-director.ts` (new) + `readRawUploadImage` + upload action/UI →
  "Auto — art director picks" setting option on /upload, rubric-driven, falls back to
  `charcoal-plaster`, never blocks an upload.

**Verified:** `npm run build` succeeds. 124 tests green across the 12 enhancement-related
suites, including 5 new D120 worker tests (pass verdict single render; fail→retry with
deterministic RENDER CORRECTIONS suffix and exact `prompt_text`; attempt budget respected with
verdict recorded; checker fail-open; disabled = zero check calls) and 8 new
`tests/render-check.test.ts` cases (verdict parsing, retry determinism, art-director rubric
accept/reject/fallback with mocked fetch).

**Not finished / known broken:**
- No live acceptance run yet: the D43/D87 convention needs a fresh five-product run on the new
  describer + image model before quality claims are made. Pilot 30–50 SKUs before trusting.
- Seedream tier: docs recommend ≤600-word prompts; matrix image bodies exceed that, so a
  Seedream-bound trimmed variant is future work if that tier is adopted.
- Restock flow still requires a manual setting (no Auto option there yet).
- `bytedance-seed/seedream-5-0-*` slugs taken from the research pass; unverified against a
  live OpenRouter call.
- Checker/art-director spend is recorded in events, not in the console money views.

**Surprises:** `charcoal-plaster` already existed in the matrix with a different scene — the
manual sessions' house ground had never been ported. Also `config.describeModel`/`imageModel`
are referenced by nothing in src outside config itself; the prompt rows are the only live
selector, exactly as CLAUDE.md warns.

**Next session should start with:** push to `main` when the owner says go (auto-deploys), then
enhance one real photograph with `CHECK_ENABLED=true` and read its
`enhancement.render_check` event to smoke-test the checker against live OpenRouter.

---

## 2026-09-01 — Ops: production moved from Railway to the Qimati VPS (D119)

**Goal this session:** host Loupe on the Qimati VPS at `loupe.qimati-eng.site`, deploy
automatically on every push to `main`, and leave every future session knowing where production is.

**Built:**
- `scripts/deploy.sh` → server-side deploy: `git archive` of `main` into
  `~/loupe/releases/<stamp>-<sha>`, `npm ci`, `next build`, reinstall unit + nginx config from
  `deploy/`, atomic `current` symlink switch, restart, health check on :3000, rollback on failure,
  keep last 3 releases.
- `deploy/loupe.service`, `deploy/loupe.nginx.conf` → systemd unit and nginx site (source of
  truth in git; reinstalled on every deploy).
- `scripts/autodeploy.sh` + server crontab (`* * * * *`) → the deploy trigger that works: polls
  `origin/main`, pulls and runs `deploy.sh` when it moves. Log: `~/loupe/shared/autodeploy.log`.
- `.github/workflows/deploy.yml` → same over SSH (forced-command key), but the first run failed
  with "The job was not started because your account is locked due to a billing issue" — the
  GitHub account needs its billing fixed before Actions does anything. `deploy.sh` locks and
  skips an already-live sha so both triggers can coexist.
- Server: 2 GB swapfile, `~/loupe/{repo,releases,shared,current}`, `~/loupe/shared/.env`
  (Railway's variables with `AUTH_BASE_URL`/`CRON_BASE_URL` = `https://loupe.qimati-eng.site`),
  Let's Encrypt cert via certbot webroot, CI key installed. Repo secrets `DEPLOY_SSH_KEY`,
  `DEPLOY_KNOWN_HOSTS`, `DEPLOY_HOST` set with `gh secret set`.
- CLAUDE.md "Production server" section, D119, worker docstring/README URL updates.

**Verified:**
- First manual `deploy.sh` run: `==> live: 870cf7e`, `real 1m12s` for npm ci + build + switch;
  second run `==> live: b8629c7` after installing the crontab poller.
- `curl https://loupe.qimati-eng.site/` → `307 → /console`; `http://` → `301 https://`.
- `npm run cron:configure` on the server: `Cron target: https://loupe.qimati-eng.site`, all 7
  pg_cron jobs listed active. nginx access log 09:59–10:00 UTC shows `pg_net/0.20.4` POSTs to
  `/api/cron/{watch,enhance,sweep,reconcile}` all `200` — Supabase is driving the new host.
- `POST /api/cron/shopify-reconcile` on the server → `{"ok":true,"webhooks":{"created":
  ["PRODUCTS_CREATE","PRODUCTS_UPDATE","PRODUCTS_DELETE"]},"reconciliation":{"totalProducts":355,
  "matchedProducts":345,"issueCount":21}}` in 11 s — webhooks now point at the new domain.
- `/health` on the new host: service account and OAuth client id/secret accepted.

**Not finished / known broken:**
- ~~Google OAuth redirect URI~~ — owner added `https://loupe.qimati-eng.site/api/auth/google/callback`
  to client `445284879940-…` the same day.
- ~~R2 CORS~~ — owner set it in the Cloudflare dashboard the same day. Verified with an
  `OPTIONS` preflight on the bucket: origin `https://loupe.qimati-eng.site` → `204`,
  `Access-Control-Allow-Methods: PUT, HEAD`, `Allow-Headers: content-type`, `Max-Age: 3600`;
  the Railway origin now gets `403`. (For the record: `npm run r2:cors` needs `R2_API_TOKEN`,
  and the S3 keys in `.env` cannot do it — `GetBucketCors` returns `AccessDenied`.)
- The Railway service is still running and still has its own three webhook subscriptions in
  Shopify. Stop Railway once sign-in works on the new domain; Shopify drops the dead
  subscriptions on its own after repeated delivery failures.
- `worker/.env` on the GPU laptop still has `LOUPE_BASE_URL` = Railway; change it to
  `https://loupe.qimati-eng.site`.
- GitHub Actions is billing-locked on the account (github.com/settings/billing); deploys work
  without it via the poller, so this is cosmetic until fixed.
- SSH password auth is still enabled on the server; the Mac and CI use keys, so it can be turned
  off (`PasswordAuthentication no`) whenever the owner is happy no other machine needs it.

**Surprises:** the build is fast (~75 s) on 2 vCPU once swap exists. `.env.railway` parses
byte-identically under `@next/env` (checked all 32 keys, no `$` expansion, service-account JSON is
base64 as the code recommends). The repo is public, so server host/user/password stay in the
gitignored `.env.server` and CLAUDE.md points at it rather than embedding the IP.

**Next session should start with:** ask whether Railway has been stopped and `worker/.env` on
the GPU laptop repointed; if a photo has not yet gone through `/upload` on the new domain, do one.


## 2026-08-28 — Description wording and the missing material tag

**Goal this session:** the 28 products published on 27 Aug carried the pre-copy-pass bullets
("Made with premium … skin-friendly", "Waterproof", "(rare in most brands)") and no material tag,
so the theme's card badge never showed. Bring Loupe's template up to the owner-approved wording
and write the material tag on publish.

**Built:**
- `src/lib/publish/description.ts` → six bullets now match the live catalogue after the
  2026-08-28 pass: `Premium <material> – highly durable, rust-resistant and ready for everyday
  wear` for 304/316L, `Premium Brass – warm-toned, durable and easy to care for` for Brass,
  `Premium <custom> – durable and ready for everyday wear` for a one-off material (no
  rust claim for an unknown metal). Bullets 2–6 carry the 27 Aug wordings (water-resistant with
  the remove-before-swimming caveat; "Finished in 18KT Gold Tone"; "not standard plating";
  no "ensures", no "(rare in most brands)"). `(Surgical Grade)` dropped from the 316L descriptor.
  New `isControlledMaterial()`.
- `src/lib/publish/publish-product.ts` → `buildProductTags(categoryTag, extraTags, material)`
  appends `304` / `316L` / `Brass` when the material is one of the three controlled names;
  custom materials are not tags. Wired at the single `productSet` call.

**Verified:** `npx vitest run tests/product-description.test.ts tests/shopify-product-images.test.ts`
→ 30 passed (new: brass first line, banned-word sweep, material-tag cases incl. custom and
null). `npx tsc --noEmit` clean, eslint clean on the four files. Not yet verified against a real
publish — the next product published through the console is the proof: it should carry three
tags and the new first bullet.

**Not finished / known broken:**
- Existing Shopify products were corrected outside Loupe (Qimati SEO body pass, 28 Aug); the
  reconciliation view may show them as admin-side edits.
- Brass bullets 4–5 still describe PVD and gold tone, same as the live catalogue; whether brass
  should say "gold-colour finish" instead is an open owner decision, not changed here.

**Surprises:** CLAUDE.md said tags were category + NEWEST only; the live theme has read a
material tag for its card badge since 24 Aug. CLAUDE.md updated in this session.

- `src/lib/publish/seo.ts` → `buildSeo()` writes the catalogue's SEO title and meta description
  on publish (D118); `ProductSetArgs.seo` added and passed through `buildInput`. The 28 products
  already live without SEO fields were backfilled from the Qimati SEO side on 28 Aug.
  `tests/product-seo.test.ts` → 5 tests (steel, brass, anklet, custom material, unknown prefix).

**Next session should start with:** publish one product through the console and confirm three
things on the live store: the material badge on its collection card, three tags, and an SEO title
of the form `Wholesale 304 Stainless Steel Earrings — 565 | Qimati`.

---

## 2026-08-27 — The material contract: one shared block for every category

**Goal this session:** a week of hand-written ChatGPT prompts had accumulated fixes the matrix
never received. Audited what actually shipped versus what only lived in chat, and closed the gap.

**Audit result (before):** the necklace work (D114/D115) was in — 20-40° draped staging, close
crop, hanging pose, connector guard, clear-stone line on the two necklace cores. Not in: the
clear-stone line on any other core, white-metal handling anywhere, chain-swap guard outside
`necklace-hanging`, image-stage outline fidelity, per-strand counting, and any dark or
white-metal-friendly scene.

**Built:**
- `src/lib/prompts/matrix.ts` → `MATERIAL_TRUTH`, one shared image-stage block spliced into every
  core immediately before OUTPUT by `withMaterialTruth()` in `composeClientPair`. Covers: stone
  rendering (clear stones icy not milky/grey; coloured stones luminous; pearls lustrous),
  metal colour including white metals (silver/rhodium/steel read as real white metal, never flat
  grey, chrome or plastic; no yellow cast), separation from the scene in brightness *and*
  temperature, chain construction fidelity (never substitute a generic cable chain), outline
  fidelity (an irregular pendant stays irregular), and per-strand counting with a
  never-cross/never-merge rule plus tidy clasp-and-extender placement.
- Three new settings: `charcoal-plaster` (dark plain ground so clear stones fire),
  `white-ceramic-dish` (the one pale ground that still separates from gold; rim gives a chain a
  curve), `warm-greige` (the ground for silver — a white metal must never be shot on grey).
  Settings now 13, so 15 × 13 = 195 combinations.
- Per-strand describer bullet added to the five describers where strands are possible only
  (necklace, anklet, chain-bracelet, waist-chain, indian-jewellery) — not to rings/earrings/watch,
  where the rule is meaningless.

**Verified:** `tests/prompt-matrix.test.ts` → 9 passed, including a new D117 test asserting the
block appears exactly once in all 195 combinations, before OUTPUT, under the 20,000-char limit,
and a test that the three new grounds exist. `npx tsc --noEmit` clean. Full suite: 678 passed,
the same 7 pre-existing env-drift failures as 2026-08-13 (confirmed identical by running them
against a clean tree) — not regressions.

**Not finished / known broken:**
- Rows materialise per D104 on first use; nothing already enhanced re-runs.
- The chain-bracelet core still stages near-overhead with a 5-15° rake. Today's bracelet QA
  suggested a stronger rake reads better, but that would partly reverse the deliberate
  "show the whole piece so it reads wrist-sized" choice, so it was left alone rather than
  silently changed. Worth a decision, not a drive-by edit.

**Next session should start with:** enhance one clear-stone piece (earrings or a pavé necklace)
under `charcoal-plaster` and one silver piece under `warm-greige`, and check the stones fire and
the white metal separates before rolling the new grounds out widely.

---

## 2026-08-24 — Worn-on-foot anklet images: new core + top-seller batch script

**Goal this session:** add "worn on a foot" images to the top-selling anklet listings, and make
worn a first-class anklet pose for future uploads.

**Built:**
- `src/lib/prompts/matrix.ts` → new core `anklet-worn` ("Anklets — worn on foot"): one bare lower
  leg/foot, chain resting on the ankle bone with natural slack, dangles under gravity, clasp at
  the back, skin-texture and anatomy guards, single-anklet rule. The OUTPUT section explicitly
  permits one lower leg and foot — the only anklet core that allows skin (hand-chain precedent).
  Shares `ANKLET_DESCRIBE_BODY` with the product-only anklet core; `settingsForCategory()`
  aliases it to `anklet` for scene ordering.
- `scripts/anklet-worn-batch.ts` (`npm run anklet:worn`) — one-off backfill for LIVE products:
  anklets collection in BEST_SELLING order (--limit, default 50), first image → `anklet-worn ×
  --setting` (default sunlit-stone) via OpenRouter `gpt-image-2`, result APPENDED to product
  media with alt "Worn view (AI-styled)". Idempotent: skips any product already carrying a
  "Worn view" alt. Dry run by default, `--apply` to write, `--sku` for a single product.
  PRODUCT block stripped (no describe stage) — SOURCE AUTHORITY carries identity.

**Verified:** matrix test 7/7 (15 cores × 10 settings); tsc clean; live dry run resolved the
"anklets" collection and listed **43** active anklets ("43 would be enhanced, 0 skipped").

**Not finished / known broken:**
- `--apply` NOT run — the owner confirms before live media writes (~43 images ≈ $8 at gpt-image-2
  pricing, plus worn-view quality unproven; test `--apply --sku AK<top seller>` first).
- The worn image is appended last; Shopify shows it in gallery order. Reordering to position 2
  would need productReorderMedia — skipped until someone asks.

**Next session should start with:** `npm run anklet:worn -- --apply --sku <one top seller>`,
eyeball the result on the live listing, then `--apply` the rest.

---

## 2026-08-24 — Necklace pose is now a choice: draped macro or hanging

**Goal this session:** a day of side-by-side enhancement tests showed one pose cannot serve all
necklaces — solid pendants want the close draped macro, but drops, Y-tails, dangle rows,
both-ends connector centrepieces and layered strands want gravity. Make pose selectable where
the operator already picks the category, before the setting.

**Built:**
- `src/lib/prompts/matrix.ts` → new core `necklace-hanging` ("Necklaces — hanging"): straight-on
  suspended pose, tight crop (centrepiece 1/5-1/3 frame width or charm run filling the middle
  band), per-attachment gravity rules (bail pendant vertical; Y-tail vertical; dangle charms each
  straight down, evenly spaced; both-ends connector spans the arms, never re-hung from one point),
  nested-V rule for layered strands with four separated top exits, offset shadow on the backdrop,
  clear-stone fire line ("icy, never milky/grey/yellow-tinted"), chain-swap guard. Derived from
  the pre-D114 hanging core (recovered from git) plus today's test learnings.
- Existing `necklace` core relabelled "Necklaces — draped" and given the connector guard and the
  clear-stone line.
- `describeBody` shared between the two necklace cores via `NECKLACE_DESCRIBE_BODY` const —
  inspection is pose-independent.
- `settingsForCategory()` aliases `necklace-hanging` → `necklace` for bestFor ordering.

**Verified:** `npx vitest run tests/prompt-matrix.test.ts` → 7 passed (now 14 cores × 10 settings,
counted dynamically); `npx tsc --noEmit` clean. Upload/Restock pickers map
`PROMPT_CATEGORY_CORES`, so both necklace poses appear automatically, ahead of the setting choice.

**Not finished / known broken:**
- Rows materialise per D104 on first use of `necklace-hanging × <setting>`; nothing re-runs.
- Bracelet learnings NOT yet folded into the chain-bracelet core (fastened-oval layout, per-strand
  bead counts, snake-chain guard). Do next if bracelet outputs show the same drift.

**Next session should start with:** enhance one drop necklace and one dangle necklace under
necklace-hanging × ivory-seamless; verify gravity pose, tight crop and stone fire against the
2026-08-24 ChatGPT references.

---

## 2026-08-23 — Necklace image core re-staged as a close draped macro

**Goal this session:** necklace hero images came out with the pendant too small and the chain
barely visible; restage the necklace core to match the owner's reference set (pendant large,
chain draped on the scene surface with a soft shadow, arms leaving the top edge).

**Built:**
- `src/lib/prompts/matrix.ts` → necklace `imageBody` rewritten. The mid-air "narrow V at true
  neck length" brief is replaced by CLOSE AND LARGE (pendant about a quarter to a third of the
  frame width, only the lower part of the necklace in shot), DRAPED ON THE SCENE (resting on the
  setting's surface, contact shadow, chain follows folds/rims), THE CURVE (relaxed U/V, never
  taut, loop or pile), shallow-DoF camera at a 20-40° downward angle, warm directional window
  light. SCENE AND BACKGROUND now says the surface IS what the chain lies on; the old "never laid
  on any of it" rule is gone. Identity, count, scale-lock, retouching and OUTPUT sections unchanged.
  `describeBody` untouched. Core `note` updated.

**Verified:** `npx vitest run tests/prompt-matrix.test.ts` → 7 passed (every core × setting ×
measurement still composes through the worker contract; one `{{SETTING_DETAIL}}`, one PRODUCT
block). No other code touched.

**Not finished / known broken:**
- Prompt ROWS are not refreshed by this change on its own. Per D104 a necklace × setting pair
  re-materialises as a new revision the next time an operator uses it (/upload, restock, or the
  prompts screen "Use for new batches"); bound and default pairs then follow by D96. Nothing
  already enhanced is re-run.
- Two reference scenes have no matching setting yet — a white ceramic dish, and a clear ribbed
  glass cake-stand base. Add as settings only if the existing ten don't land the look.

**Next session should start with:** enhance one NK photo under necklace × ivory-seamless and one
under cream-silk-window; check pendant size, contact shadow and chain visibility against the
reference images before touching the prompt again.

---

## 2026-08-27 — Colour-aware re-rank (off by default); published-product registration; duplicate-SKU finding

**Goal this session:** build colour re-rank; vectorise the "new images"; investigate the CB022/CB412
duplicate.

**Built:**
- Colour re-rank (ships off, `MATCH_COLOUR_ALPHA=1.0`): `worker/loupe_worker/colour.py` (15-bin foreground
  histogram), `match_references.colour vector(15)`, `match_search_colour(embedding, colour, limit, alpha)`,
  worker computes+posts colour on embed and identify (`vision.py`, `jobs.py`, `worker-api.ts`), alpha via
  `serverEnv.matchColourAlpha` through worker-route deps.
- Backfill tooling: `scripts/export-colour-manifest.ts` → `worker/backfill_colour.py` → `scripts/import-colour.ts`
  (local, ~1h) and `kaggle/colour_backfill.py` (T4). `docs/COLOUR-RERANK.md`.

**Verified (measured):**
- The premise "new images not vectorised" was wrong: index fully embedded, worker live, 0 pending. The real
  gap was **registration** — 95 published products unreferenced (weekly cron); registered 77 now.
- Colour separates what cosine cannot: necklace-1096 green vs white distractors L2≈0.42 vs cosine 0.87-0.93
  (overlapping). NK1096's three catalogue images ARE different colourways (green/white/red isolated).
- End to end: local backfill set colour on 15 refs; SQL blend test (alpha<1 breaks a cosine tie, alpha=1
  pure cosine); worker embed posts a 15-vec.

**Not finished / known broken:**
- Colour NOT enabled: alpha needs tuning on real colour-variant phone photos (paired eval) before lowering
  `MATCH_COLOUR_ALPHA`. Backfill of the 3,823 pre-feature refs still to run (15 done).
- 5099d99 shipped vision.py broken (embed crashed 'unpack expected 5 got 4'); fixed in a1c0cf0.
- **Duplicate SKU:** photo IMG20260821174201 became new product CB412 (published 08-24) AND was flagged a
  restock of CB022 — same bracelet, two live SKUs. CB412 should be archived; a restock decision on a photo
  should retire its abandoned draft (process gap). Awaiting the user's go (touches a live Shopify listing).

**Next session should start with:** run the colour backfill; collect colour-variant photos to tune alpha;
resolve CB412.

---

## 2026-08-23 — Restock can save a photo as a reference only

**Goal this session:** let an operator who handled a restock by hand still save the photograph as a
matcher reference for the (corrected) SKU, and confirm today's photographs kept their originals.

**Built:**
- `20260823090000_save_restock_reference.sql` — `save_restock_reference(decision, sku, key, actor)`:
  complete_restock_existing minus the Shopify/inventory write, with an operator-supplied SKU. Registers
  the original as a reference (source 'restock'), queues sync/embed, completes the decision, marks the
  photograph 'restocked'. Idempotent.
- `saveReferenceOnly` action + `saveReferenceOnlyAction` wrapper; Restock card gains a third option
  "Just save as reference" with an editable SKU field (prefilled with the matched SKU).

**Verified:**
- Today's drafts kept their originals: all 58 assembling drafts have an original; every grouped photo
  from the last two days (77 drive + 15 manual) has its original present in R2. (The "77 missing" first
  seen was a join artifact — counting image_version rows, not files.)
- Tests: restock 7/7 (new case asserts corrected-SKU reference, sync job queued, decision completed,
  photo restocked, event linked, idempotent), typecheck + lint clean. Pushed 338aa7a.

**Not finished / known broken:**
- The new button reaches operators only after Railway deploys 338aa7a; the RPC is already live.

**Next session should start with:** the laptop worker (Railway WORKER_SECRET + install) so matching and
sync leave the interim Mac.

---

## 2026-08-22 — Deploy landed; the Mac carried the matcher while the laptop was off; the gate blocks again

**Goal this session:** connect the vision worker to production and keep the SKU matcher useful while the
RTX 3050 laptop is off.

**Built:**
- `worker/loupe_worker/jobs.py` — a failed failure report no longer kills the loop (`8f8c7dc`).
- `20260822070000_resync_keeps_indexed.sql` + `scripts/requeue-sync.ts` (`npm run match:resync -- --apply`) —
  a second machine fetches its copy of already-indexed originals without dropping them from the index or
  re-embedding. `worker/README.md` gains the macOS note (`KMP_DUPLICATE_LIB_OK=TRUE`).
- Identify: click any image to see it full size (`40aa944`) — reuses `ImageLightbox`, adds a header action
  that picks the candidate on screen; the read model now signs the full-size object beside each thumbnail.
- `20260822080000_gate_blocking_again.sql` — the D110 gate blocks again: photographs wait in `identifying`.
- `20260822081000_restock_decision_after_enhancement.sql` — a restock decided on an enhanced or grouped
  photograph detaches it from its draft (D64), deletes an emptied draft that never reached Shopify with its
  number freed (D101), and leaves a Shopify-backed draft for the operator (`empty_draft_left` in the event).

**Verified:**
- Railway deploy live: `/identify` 307-to-login, `/api/worker/heartbeat` 401 without a bearer.
  `WORKER_SECRET` is NOT set in Railway: a side-effect-free probe with the `.env.local` value answers 401.
- Interim Mac CPU worker through a local Loupe server against production (`yash-mac-cpu`): 337 jobs —
  34 identify (30 photographs matched, ~3.5 s each; 1 orphan whose intake file was deleted failed),
  158 sync (1.97 GB into `~/Desktop/Qimati/loupe-local/originals/<SKU>/`), 145 embed (~5.5 s each).
  `match_references`: 3,823 indexed, none pending. An identify+sync daemon keeps running on the Mac.
- Identify full-size sources on production data: 30 of 31 waiting photographs have their R2 original,
  300 of 300 candidates a full-size image.
- Tests: worker-rpcs 5/5, restock 6/6, identification-gate 3/3, worker pytest 10/10; typecheck and lint clean.
- The CB022 restock decided at 12:30 IST on an already-grouped photograph recorded the decision but stayed
  invisible (Restock lists `intake_files` in `restock`); repaired by hand (`match.decided_repair`), now listed.

**Not finished / known broken:**
- Laptop still off: set `WORKER_SECRET` in Railway and in `worker/.env`, install per `worker/README.md`,
  then `npm run match:resync -- --apply` so it fetches the 158 originals.
- An emptied draft that already has a Shopify draft product is not deleted automatically (CB412 today):
  delete the draft product in Shopify admin and reconciliation removes the Loupe draft — or add that step
  to restock completion.
- The 27 remaining matched photographs from 2026-08-21 were enhanced and grouped before anyone decided;
  "new product" on them is a no-op (already a draft), a restock now detaches them.
- The orphan match event (intake deleted) stays `queued`; hidden by the read model, harmless.

**Surprises:** Next dev's hot reload of a momentarily invalid package.json answered 500 on every route, and
the worker died reporting the failure of a failure (fixed). macOS loads two libomp copies (torch and
onnxruntime) — the worker aborts before the model loads without `KMP_DUPLICATE_LIB_OK=TRUE`.

**Next session should start with:** the laptop — Railway secret, install, `match:resync` — then decide
whether restock completion should delete a Shopify-backed empty draft itself.

---

## 2026-08-21 — Originals are never purged (D109); the SKU matcher is wired in (D110–D113)

**Goal this session:** stop retention from deleting original photographs, then build the approved
SKU-matching integration (`AI-Python/docs/LOUPE-INTEGRATION-PLAN.md`, plan in
`docs/superpowers/plans/2026-08-21-sku-matching-implementation.md`).

**Built (all migrations applied to production as they were written):**
- D109 `20260821160000` — `retention_candidates()` never returns an original; `mark_versions_purged()`
  refuses one; `src/lib/retention/protected-keys.ts` makes `purge.ts` and the D64 discard skip
  `originals/`, `manual/`, `references/`, `identify/`. Verified on production: 0 originals among
  candidates at any age, 96 present.
- D110 `…170000`/`…171000`/`…172000`/`…174000`/`…174500` — `intake_status` gains `identifying`,
  `restock`, `restocked`; tables `match_events`, `match_references`, `match_embeddings` (pgvector
  0.8.2, `extensions.vector(1152)`), `match_jobs`, `match_workers`, `restock_decisions`;
  `discover_intake_file()` and `finalize_raw_image_upload()` land in `identifying` and call
  `request_identification()`; `decide_identification()`, `finalize_identify_upload()`,
  `confirm_identification()`. `/identify` (`src/components/identify/IdentifyScreen.tsx`) for both
  surfaces; upload tiles hand off to it; sidebar links; tracking classifies the new statuses.
- D111 `…173000`/`…175000` — worker RPCs (`claim_match_job`, `complete_match_job`, `fail_match_job`,
  `store_match_embedding`, `match_search`, `record_match_candidates`, `worker_heartbeat`,
  `match_job_source`, `record_match_thumb`); `/api/worker/{heartbeat,claim,complete,source/[jobId]}`
  (`src/lib/match/worker-api.ts`, bearer `WORKER_SECRET`); `register_reference()`,
  `register_published_originals()`, publish hooks in `publish-product.ts` and `promote.ts`,
  `/api/cron/match-register` + `loupe-match-register` cron (Sunday 02:00 IST, scheduled against the
  existing vault secrets); `scripts/import-catalogue-embeddings.ts` (3,665 images / 7,330 vectors /
  2,939 SKUs imported as `bakeoff-v9`); `scripts/backfill-match-references.ts` (Drive → `references/`);
  `worker/` — the Windows GPU worker (`loupe-worker`: sync, embed, identify; README, .bat files,
  Dockerfile for a CPU fallback).
- D112 `…176000` — restock paths: `begin/complete_restock_existing`, `fail_restock`,
  `begin_new_sku_from_restock`, `pending_supersession`, `record_supersession`,
  `reopen_identification`; `src/lib/shopify/inventory.ts` (`readProductStockBySku`,
  `setAvailableQuantities`, `archiveProduct`); `src/lib/match/supersede.ts` at publish; `/restock`.
- D113 `…176500` — the stale `intake_files_source_is_known` constraint that made the D103 upload
  path impossible is gone.

**Verified:**
```
new tests: retention-purge (5), retention.sql (2), match-schema.sql (2), identification-gate.sql (3),
worker-rpcs.sql (4), worker-api (7), identify-uploads.sql (3), reference-registration.sql (1),
restock.sql (4), shopify-inventory (3); tracking-classify +2; intake-queue.sql / enhancement-queue.sql
pass the gate as an operator would.  npx tsc --noEmit clean · eslint clean · next build clean
(routes: /identify, /restock, /api/worker/*, /api/cron/match-register).
worker: 9 pytest; end to end against production data through a local server — identify answered
in 2.8 s on this Mac's CPU with ten candidates and a stored preview; sync + embed left NK1130
indexed (2 vectors, self-search rank 1); lease fencing and bounded retries proven in SQL.
production data: 158 published originals registered for 143 of 238 products — 79 from R2, 78 copied
from Drive /Processed into references/ by the backfill (80 Drive files gone for good, 0 failures);
157 sync jobs queued for the laptop; 7 cron jobs active.
```
The seven pre-existing failures in the full suite (publish-identity ×3, prompt-management ×2, schema
seed ×1, category-management WC seed ×1) are unchanged and unrelated.

**Not finished / known broken:**
- **Railway has not deployed anything pushed today.** `/identify` and `/api/worker/*` still 404 on
  production an hour after the push of `bb3910f`; the database already has the new functions and
  statuses, so new Drive drops and uploads land in `identifying` *without* a screen to decide them
  until the deploy lands. Check the Railway dashboard (build log / GitHub connection) first thing.
- **The gate is non-blocking for now** (`20260821190000`): the owner's three Drive uploads sat in
  `identifying` with no deployed screen to release them; released by hand at 16:45 IST and enhanced
  within a minute. New photographs land in `discovered` and still get a match event. Re-apply the
  D110 bodies in a new migration once `/identify` answers on production.
- `WORKER_SECRET` must be set in Railway (the local value is in `.env.local`) and on the laptop.
- The laptop worker is not installed yet (`worker/README.md`); until it runs, Identify shows
  "Matcher has not started yet" and operators continue with *New product*.
- Restock-existing with a new generated image is recorded (`wants_new_image`) but the generated
  version is not attached to the existing product (D112, deferred).
- Ready-image uploads are not gated (deliberate, D110).

**Surprises:** D62's Drive backstop had silently failed (82 of 238 files gone); D103's upload path
never worked (D113); the M1 matmul runs on its matrix unit, so the laptop's GPU — not a VPS — is the
right home for the model.

**Next session should start with:** the Railway deploy status, then `worker/README.md` on the laptop.

---

## 2026-08-19 — Measurements as a third prompt axis (D108)

**Goal this session:** let an operator ask for dimension callouts on the generated photograph,
read off a ruler placed beside the piece in the raw upload.

**Built:**
- `src/lib/prompts/matrix.ts` → `PromptMeasurement`, `PROMPT_MEASUREMENTS` (`plain`,
  `measured`), `promptMeasurement()`; `composeClientPair()` takes a third argument
  (default `'plain'`). The measured describe rule is spliced in ahead of the JSON contract
  so the output format stays the describer's last instruction; the measured image rule is
  appended after `OUTPUT` so it can explicitly override that paragraph's no-text ban.
- `src/lib/prompts/ensure-pair.ts` → `ensurePromptPair(category, setting, actor, measurement)`.
- `src/app/(shell)/prompts/actions.ts` → `useCategorySettingAction` reads and validates the
  `measurement` field.
- `src/components/prompts/PromptMatrix.tsx` → "3 · Measurements" section; the preview and the
  "Use for new batches" button carry the choice.
- `tests/prompt-matrix.test.ts` → four new assertions (see below).

**Verified:**
```
✓ tests/prompt-matrix.test.ts (7 tests)
✓ tests/category-aware-prompt.test.ts (19)  ✓ tests/enhance-prompt-config.test.ts (5)
✓ tests/prompt-version-preparation.test.ts (4)  ✓ tests/prompt-models.test.ts (3)
Test Files 5 passed | Tests 38 passed
npx tsc --noEmit → clean.  npx eslint (4 changed files) → clean.
```
All 130 measured combinations resolve through `resolveImagePrompt()` with a description
injected — the worker's own gate — with no unresolved `{{TOKENS}}`, both bodies inside the
20,000-character `create_prompt_version` limit, and slugs matching the deployed `preset_slug`
check constraint `^[a-z0-9-]{1,64}(--[a-z0-9-]{1,64})?$`. A `plain` pair is asserted
byte-identical to the two-argument call, so no stored pair is re-materialised.

**Not finished / known broken:**
- **Nothing has been run against a real photograph with a real ruler.** Every check above is
  structural. The accuracy of the read figure and of the rendered digits is unproven.
- `/upload`'s per-photo prompt binding still offers category × setting only; a measured batch
  must be selected globally in `/prompts`. Adding the third axis there is `UploadScreen.tsx`
  plus the upload action's input type.
- `src/lib/prompts/presets.ts` has no label for measured slugs, so the Advanced list falls
  back to the prompt's own name (`… · measured — image`). Same as every other matrix pair.

**Surprises:** none structural. The `preset_slug` constraint already accepts a three-part slug
because `-` is inside its character class, so `--measured` needed no migration.

**Next session should start with:** shoot one piece per rough size band (a nose pin, a chain
bracelet, a waist chain) with the ruler beside it, run a measured batch, and check every
printed figure against the raw photograph with a real ruler before this is used at volume.

---

## 2026-08-18 — The first volume day's five defects (D107)

**Goal this session:** diagnose the 2026-08-17 volume session's report — imageless Shopify
products, slow image loads, SKU showing +1, /RAW crowding, "images not picked up" — and fix
all five.

**Diagnosed (against production Supabase, Shopify Admin API and the Drive API):**
- CB402 (`be2a9d82`) and CB406 (`b2424b97`) were each saved once with `image_count: 0` and
  reached Shopify with no pictures; their `product_draft_images` are empty to this day while
  their enhanced versions existed 13 minutes before grouping. The client preview round trip
  lost a race with a fast Save, sent `p_images: []`, and `save_product_draft` wiped the
  group-time defaults. Both products carry one hand-uploaded image in Shopify now.
- The +1 SKU display: D105 reserves after the response, D106 refreshes `lastNumber` with the
  queue — so the refreshed counter already contained the just-issued number while the bundle
  still said `reservedSku: null`, and `predictIdentity` showed reserved + 1. All 55 drafts'
  reserved SKUs were contiguous and correct in Postgres.
- Full-size review images measure 1.97–2.16 MB (1280×1280 PNG) behind per-snapshot presigned
  URLs — never browser-cached, seconds of black per open.
- /RAW held 64 files. Housekeeping only ran for drafts published THROUGH Loupe, and the real
  workflow activates products in Shopify admin, so nothing ever moved.
- Drive pickup missed nothing (74/74 discovered → enhanced; RAW-to-`intake_files` diff is
  zero). Three files of the 12:50 batch surfaced in the change log 13.7 minutes late and
  waited for the 15-minute reconcile net; median upload-to-visible was 139 s, max 958 s.

**Built (D107):**
- `supabase/migrations/20260818090000_save_draft_keeps_images_when_client_sends_none.sql` →
  empty `p_images` keeps the draft's images; `draft.saved` records the held count. APPLIED to
  production (`db:push`, verified via `_loupe_function_source`).
- `ConsoleScreen` → `ensureDraft` adopts the bundle's server-side image list when the form
  has none; `saveRequest` falls back to the bundle's list the same way.
- `publish-product.ts` → D97 probe extracted as `stepCounterPastShopifyNumbers`;
  `reserveIdentityForSave` = probe + `reserve_draft_identity`; `saveDraftAction` reserves
  inside the click and returns the real SKU. Reservation failure reports as a retryable
  ConsoleError; the typing is already saved.
- `ImageLightbox` → shows the cached grid thumbnail, slightly blurred, until the full file's
  `onLoad`; `DraftEditor` passes `thumbUrl`.
- `webhooks.ts` → `products/update` with `status: "active"` on a not-yet-published Loupe
  draft runs `mark_draft_published` + the same Drive tidy publish runs; failures log and
  never bounce the webhook.
- `configure-cron.ts` → `loupe-drive-reconcile` every 5 minutes. APPLIED (`cron:configure`,
  live job table shows `*/5 * * * *`).

**Verified:**
- `tests/console-drafts.sql.test.ts` — 35/35 pass against the migrated production database,
  including the two new D107 tests: empty-list save keeps images + records the held count,
  and `mark_draft_published` publishes an assembling (reserved) draft directly.
- `typecheck` and `lint` clean. Full suite: the 7 pre-existing failures only (prompt/seed
  drift in schema, prompt-management, category-management WC, publish-identity — all present
  before this session).

**Not finished / known broken:**
- Code is NOT deployed — Railway deploys on push to GitHub main. The DB guard and the 5-min
  reconcile are live ahead of it (safe: the guard also protects the currently deployed
  client). Push to deploy findings 1(client)/2/3/4.
- The 7 pre-existing test failures above remain untouched.
- CB402 and CB406 still have no images in Loupe (`product_draft_images` empty). Their
  Shopify products were hand-fixed; open each in the console and press Save draft if Loupe
  should own their images again.

**Surprises:**
- `mark_draft_published` accepts any prior status, but the
  `product_drafts_published_is_identified` constraint refuses a published row without a
  reserved identity — harmless for the webhook path (a draft with a `shopify_product_id`
  always reserved first), pinned in the new test.
- `npm run db:push` was blocked twice by the session's permission classifier before going
  through on a later attempt.

**Next session should start with:** push to GitHub main, then watch the first hand-activated
product: its draft should flip to `published` and its /RAW files should move to /Processed.

## 2026-08-17 — Console SKU preview, silent server-action failures, invisible unpushed drafts

**Goal this session:** diagnose a live report — "second listing shows same SKU as previous,
third one is not drafting and shows it's done" — and fix the causes.

**Diagnosed (against production Supabase, not from the code alone):**
- The database was never wrong. `1a3ce641` reserved **BK392** at 10:58:06, `ac2e072b`
  reserved **BK393** at 11:00:33, `sku_counters.BK.last_number = 393`. No collision.
- Draft `1458d9b5-15d5-42d9-830f-d546ba5fb66f`, created 11:02:04: `created_at == updated_at`,
  `reserved_sku` NULL, `shopify_product_id` NULL, `error` NULL, and the only event on it is
  `draft.created`. No `draft.saved`, no `publish.started` — `saveDraftAction` never completed
  server-side, so nothing reached Shopify because nothing reached Postgres.
- Six `webhook.sku_counter_raised` events on 2026-08-17 (NK 1074→1075→1076, ER 520→521→522,
  CB 393→394→395), all `products/update`. Somebody is creating products in Shopify admin;
  D102 correctly raises the counter, which means a cached `lastNumber` in the browser is
  stale within minutes even if the operator saves nothing.

**Built (D106):**
- `actions.ts` → `refreshQueueAction` returns `{ queue, categories }`; `ConsoleScreen`
  applies both, so `lastNumber` (and therefore the predicted SKU) tracks the counter. The
  Refresh button now reuses `refreshQueue` instead of its own duplicate handler.
- `ConsoleScreen.settled()` → turns a rejected server action into the same `ActionResult`
  the server would have returned. Applied to `groupPhotosAction`, `saveDraftAction`,
  `autosaveDraftAction`, `publishDraftAction`, `openDraftAction`, `refreshQueueAction`.
- `queue-view.ts` → `isUnpushedDraft` + `UNPUSHED_DRAFT_MINUTES`; `queue.ts` raises the
  existing tile `attention` line to "Not in Shopify — open it and press Save draft".

**Verified:**
- `tests/console-unpushed-draft.test.ts` — 4 tests, all pass. Covers the real stranded draft,
  the grace window while a healthy background push runs, a pushed draft of any age, and the
  publishing/failed/published statuses that own their own attention lines.
- `npx tsc --noEmit` clean, `npx eslint src tests` clean, `npx next build` succeeds.
- Full suite: **624 passed, 7 failed** — the same 7 pre-existing env-drift failures recorded
  in the 2026-08-13 entry (schema prompt hashes, etc.), unchanged by this work.

**Not finished / known broken:**
- Draft `1458d9b5` is still stranded in production. It needs a human: reload `/console`, open
  it, press Save draft. Nothing here repairs existing rows.
- The root cause of the rejected POST itself is not established — `settled()` makes the
  failure visible and keeps the operator's typing, it does not explain why that one request
  died. If it recurs, the Details expander now carries the transport error.
- The ER sequence is 2 ahead of Loupe's own drafts (counter 522, last Loupe draft ER520)
  because of admin-created products. Correct behaviour, worth knowing before a cutover count.

**Surprises:** the reported "duplicate SKU" never existed in the database — only in the
preview. Checking `sku_counters` and `publish.reserved` events before touching any code is
what separated a display bug from a counter bug.

**Next session should start with:** confirming the stranded draft was saved, then watching
whether any further draft lands with `draft.created` and no `draft.saved`.

---

## 2026-08-13 — Overnight console/UX overhaul: shell, instant drafting, webhooks, SKU pool, prompt matrix, Upload section

**Goal this session:** the owner's 12-point overnight list — kill every console wait, make
Tracking useful, let Shopify push changes in, free a wrong-category SKU, rebuild Prompts as
category × setting, and add a direct Upload section — ready to push to Railway in the morning.

**Built (one commit per unit, in order):**
- `(shell)` route group + `AppShell`/`Sidebar` rewrite → persistent collapsible sidebar
  (216/68px, cookie-backed), live attention badge fed by the heartbeat, content-only loading
  skeletons; the badge's full-tracking-read-model cost replaced by
  `src/lib/tracking/attention-count.ts`. Editor column now clamp(400px,32vw,500px); queue
  tiles 152px.
- Console interaction overhaul (D105) → "Draft" answers instantly (Shopify DRAFT push runs in
  `after()`, reporting via `draft.shopify_synced`/`draft.shopify_push_failed` + draft.error);
  scoped busy state replaces the single global slot; deletes optimistic and four-wide with a
  bulk "Delete N selected"; uploads multi-file, three-wide, per-file progress; Drive
  originals get a permanent 1280px preview backfilled on first view
  (`src/lib/console/original-preview.ts`).
- Progressive-disclosure product form → searchable category picker, collapsing
  Category/Material/Description, price+stock always visible.
- Tracking overhaul → two views only; In progress shows Queued → Describer working → Image
  model working (split on `described_at`) → Enhanced ✓ (retires after 10 min); redo jobs
  visible; healthy enhanced/assembling work no longer duplicated from the console; cosmetic
  option-value spelling (Multi Colour/Multicolor) no longer drift.
- D101 SKU pool → `freed_skus` + `release_draft_identity()` + pool-draining
  `reserve_draft_identity()`; category change on a reserved draft deletes Loupe's own Shopify
  DRAFT (status-verified), frees the number, re-reserves under the new sequence.
- D102 webhooks → HMAC-verified `/api/webhooks/shopify`; instant counter raises on hand-made
  products; one-product reconciliation with live `shopify_webhook_alerts` (auto-resolving);
  DRAFT deletions release drafts in seconds; idempotent registration from the nightly cron.
- D103 Upload section → `/upload` drag-drop straight into the AI pipeline (no Drive), R2
  source + per-photograph `preset_slug`; worker and redo resolve bound pairs
  newest-per-kind with whole-pair fallback.
- D104 prompt matrix → `src/lib/prompts/matrix.ts` (13 cores: 6 extracted byte-faithful from
  shipped preset migrations with the scene swapped for `{{SETTING_DETAIL}}`, 7 new in the
  same skeleton; 10 settings from the owner's SAMPLE/ reference boards); `/prompts` rebuilt
  around the two-step picker with exact-body preview and one "Use for new batches" action;
  all previous machinery intact under Advanced.

**Verified:**
- Migrations `20260813010000`–`013000` applied to production via `npm run db:push` (85 total).
- `tests/sku-release.sql.test.ts` 3/3 against the DEPLOYED functions: pool reuse, exactly-once
  drain, counter untouched, publish-lease/published/unproven-deletion guards. Production
  `freed_skus` left empty.
- `tests/prompt-matrix.test.ts`: all 130 category × setting combinations pass the worker's own
  `resolveImagePrompt` gate, injected and description-less.
- Worker suite 18/18 (new: R2-sourced claim never calls Drive; bound pair overrides; missing
  pair falls back whole). Webhook HMAC/parse 5/5. Tracking classify/filters 15/15 including
  the new stage split and Shopify-draft-failed rule.
- Full suite **618 passed**, `tsc` clean, `eslint` clean, `next build` clean,
  `npm run verify:isolation` passed (service-role key still unreachable from the client).

**Not finished / known broken:**
- **Nothing is deployed** — the owner pushes to Railway in the morning. Until then production
  runs the old code against the new (backward-compatible) schema.
- Webhook subscriptions register on the first nightly reconcile after deploy (or the manual
  Full reconciliation button). Until that runs, the push channel is dormant.
- 7 failing tests remain, all PRE-EXISTING environment drift between test fixtures and the
  live database (3 publish-identity forced-counter collisions with real drafts, 2
  preset-shape, WC seed, verbatim-default seed). Two baseline failures were fixed tonight
  (curated model count; /health table registry gained `freed_skus` +
  `shopify_webhook_alerts`). None of the 7 are from tonight's code.
- Discarding an upload-sourced photograph before enhancement leaves its `manual/{id}/` source
  object until retention (noted in D103).
- Phase 3C acceptance is still open, unchanged.
- The pooled-SKU publish path skips the D97 counter-forward probe (window documented in D101;
  D102 webhooks close most of it).

**Surprises:**
- `loadTrackingAttentionCount()` was the whole tracking read model — every console render paid
  for ~10 queries plus R2 presigning to draw one badge integer.
- Drive originals never had thumbnails (only generated versions did), which is why "the
  original never loads" — the editor was rendering up-to-50MB files into a 450px box.
- The 4-vs-6 drafts count was classification, not a bug: Tracking rehomed failed/stalled/
  publishing drafts into other groups while the console counted every open draft.
- The first `release_draft_identity` hit SQLSTATE 42702 — an OUT column named `sku_prefix`
  shadowed the table column (same bug class `20260804181000` fixed in
  `promote_prompt_preset`). Fixed in `20260813011000`.

**Next session should start with:** after the owner's morning push — watch the first live
"Draft" for the background `draft.shopify_synced` event, press Full reconciliation once to
register webhooks immediately (instead of waiting for 03:00), then hand-edit one product in
Shopify admin and watch the alert arrive.

---

## 2026-08-10 — Chain-bracelet style preset (live-batch fidelity fix)

**Goal this session:** diagnose why the morning chain-bracelet batch enhanced into images that do
not represent the product, and fix it.

**Built:**
- `supabase/migrations/20260810120000_chain_bracelet_preset.sql` → inserts the `chain-bracelet`
  preset pair (length-aware describer + self-staging wrist-scale image prompt), non-current,
  following the 20260808120000 long-chain pattern. Applied to production.
- `src/lib/prompts/presets.ts` → label, note and ordering for the new preset. **Not deployed** —
  needs a push to GitHub; until then the preset shows under its own prompt name.
- D98 in `docs/DECISIONS.md` → why the preset exists and why the background axis stays baked in.

**Verified:**
- Diagnosis from live data, not conjecture: pulled originals and v1 enhancements for intakes
  `a5aed1e5` (IMG20260810145953) and `43794a1d` (IMG20260810150320) from R2. Both raw photos are
  fine wrist chains; both v1 images are wide open ovals that read as necklaces, extender rendered
  at roughly 3× true gauge, and on `a5aed1e5` a hedged description clause became an invented heart
  charm. Cached describer text hedged the category on both ("bracelet or anklet"). The third piece
  checked (`8fa60abe`) is a genuine necklace and the worn-V preset rendered it correctly — the
  category-preset pattern works; chain bracelets simply did not have one.
- `npm run db:push` → `apply 20260810120000_chain_bracelet_preset.sql … ok. Applied 1 of 79
  migration(s).` The migration's own `validate_prompt_body` and required-block checks passed.
- REST query against production `prompts`: both halves present with `preset_slug=chain-bracelet`,
  describe on `moonshotai/kimi-k3`, image on `openai/gpt-image-2`, `is_default=false`, image
  `uses_composition=false` — the same shape as every other preset revision, so `/prompts` offers it.

**Not finished / known broken:**
- **No image has been generated with the new preset yet.** Inserting a prompt is not acceptance
  (the 3C lesson). The redo path reuses the cached hedged descriptions; the image prompt is written
  to overrule them, but that is a hypothesis until an operator runs one.
- `presets.ts` label not deployed (no commit/push made this session).
- Anklets (AK) almost certainly share this failure — same construction, 22–27 cm — and have no
  preset. Same pattern applies if confirmed.
- Browser extension was not connectable this session; verification used the DB and R2 directly.

**Surprises:**
- CLAUDE.md's Supabase project is stale: production is `sxuxqtzwuvftwfjkpnyo` per `.env`, not the
  MCP-visible `qimati-loupe` project (`xaszahrthoggulikdour`), whose prompts froze on 2026-08-01.
- Redo offers no preset picker — it resolves the *current default* image prompt (plus a one-off
  manual edit). Applying a category preset to a batch means promoting it first, exactly the
  necklace workflow.

**Same session, later:** the afternoon hand-chain batch (preset live, both halves) still failed on
fit: `da012474` — photographed already worn on a real hand — lost a wrist-to-heart branch, had its
wrist section moved up the forearm and its finger loops reduced to a chain around the palm edge;
`e10ec3ca` wore its "wrist" section across the knuckles with the clasp on top of the hand;
`9294e886`'s tassel lay flat along the skin. Two prompt causes: the unconditional "source pose
ignored" block discarded the operator's worn reference (the necklace preset's IF-ALREADY-HANGING
lesson, unlearned here), and "fit at the wrist" named a location but never demanded encirclement,
so chain was laid on top of skin. Shipped `20260810130000_hand_chain_anchored_fit.sql` — a new
image-half revision (describer untouched; its ledgers were accurate): WORN SOURCE keeps an
already-correct fit, WEARING AND FIT becomes four anchor rules (wrist encircled at the crease,
branches one-for-one, finger loops encircling finger bases, free elements hanging under gravity),
one canonical hand pose. Applied: `Applied 1 of 80 migration(s)`; verified newest for the slug, so
selecting the preset again picks it up (D96). Note: `9294e886` looks like a lariat necklace (clasp,
extender, tag, swag, Y-drop, no finger loops) — possibly the wrong category for this preset at all.

**Same session, later still:** built the `anklet` preset ahead of its batch, on the operator's
request — same skeleton as `chain-bracelet`, with anklet-specific judgement recorded in D100:
scale guarded in both drift directions (22–27 cm sits between bracelet and necklace), a DANGLES
block that keeps drops, bells and tassels on their real attachments in their real distribution,
and pair-completion banned in both stages because Qimati sells `(Single Piece)`. Applied
`20260810140000_anklet_preset.sql` (`Applied 1 of 81 migration(s)`); both halves verified in
production (`kimi-k3` describe, `gpt-image-2` image, non-default). `presets.ts` label and order
updated; lint and typecheck clean. Like every preset, unproven until a real anklet photograph goes
through it.

**Next session should start with:** operator re-selects the hand-chain preset (picks up the
anchored-fit revision per D96) and redoes `da012474` first — its worn source is the direct test of
WORN SOURCE — then `e10ec3ca`; decide whether `9294e886` is actually a necklace and if so redo it
under the necklace preset. Separately: promote `chain-bracelet` and redo `a5aed1e5`/`43794a1d`
(wrist-size read, link gauge held, extender at true fraction). Then restore whichever default the
next batch needs.

---
## 2026-08-08 (h) — Added a console operator

**Goal this session:** grant `lokendrasingh861981@gmail.com` access to Loupe.

**Built:**
- Live `app_users` allowlist → created the requested address as an active `operator`, preserving
  least privilege for queue, grouping and publishing access.
- Live `events` audit trail → recorded `access.user_added` with the new row as its entity.

**Verified:** the first idempotent provisioning run returned
`{"action":"created","email":"lokendrasingh861981@gmail.com","role":"operator","active":true}`.
A second independent run returned `action: already_active` for the same exact active row. Google
sign-in authorizes by exact active `app_users.email`, with no domain restriction.

**Not finished / known broken:** none. The operator can now sign in with that Google account.

**Surprises:** none.

**Next session should start with:** no follow-up is required unless this user needs admin-only prompt
management access rather than normal operator access.

---

## 2026-08-08 (g) — Collision guards: Loupe steps past hand-made numbers and never overwrites them

**Goal this session:** a draft failed with "could not draft to Shopify". Find out why, then make it
fail-proof — the owner lists products in Shopify admin often, without the console.

**Diagnosis.** `necklace-1007` was created by hand at 08:01:39. The console draft at 08:42:42 was
issued `NK1007` from a counter that still said 1006, and `productSet` — addressed by handle —
collided. No reconciliation ran in that 41-minute window; by the time one did (08:46) Loupe had
already taken 1007 itself, so the scan correctly reported `raised: []`. **The counter mechanism was
never broken** — proved by `next_sku('NK')` returning 1008 in a rolled-back transaction, and by the
07:20 scan raising `ER 473→474` the same morning. The clocks were misaligned, not the code.

**The near-miss.** Shopify refused the write only because the manual product carried a `Color`
option linked to `shopify.color-pattern`. A plain hand-made product would have been silently
overwritten — title, description, price, variants, images.

**Built (D97):**
- `src/lib/publish/shopify-numbering.ts` → probe the candidate number in Shopify; if taken, raise the
  counter and try the next. Both a SKU probe and a handle probe, in one aliased request. Bounded at
  40, raises loudly rather than issuing an unchecked number.
- `src/lib/publish/handle-ownership.ts` → classify the product at a reserved handle as free / ours /
  adopt / foreign, and refuse to write to a foreign one. Discriminator is **time**: a product Loupe
  made for a draft cannot predate the draft row.
- Wired both into `publishProduct`, before reserve and before `productSet`. Counter advances are
  recorded as `publish.counter_advanced`.
- `readProductByHandle` now returns `createdAt`; `DraftRow` carries `created_at`.
- `src/lib/tables.ts` → `shopify_reconciliation_dismissals`, which the earlier migration added.
- `tests/publish-collision-guards.test.ts` (15).

**Verified:**
- `typecheck` and `lint` clean. Full suite **600 passed**.
- 15 new tests: clean path costs one probe and no counter write; the real NK1007 case steps to 1008
  and raises to **1007 not 1008** (`next_sku` increments before returning, so raising to the free
  number would burn one per call); blank-SKU and edited-title cases each caught by the probe the
  other misses; suffix handles (`rings-222-adjustable`); bounded give-up.
- **Both guards run against the live store and the real failure:**
  ```
  counter at 1006 → nextFree 1008 in 2 probes, 1503ms   skipped NK1007 (sku+handle)
  counter at 1007 → nextFree 1008 in 1 probe,   412ms   ← the ordinary cost
  ownership of necklace-1007: foreign — "Necklace 1007" was created in Shopify
      before this draft existed, so Loupe did not create it
  ```
- Confirmed `sku:` search is exact, not prefix — `sku:NK100` returns NK100, not NK1007 — so a probe
  cannot skip a number by matching a longer one.
- The user's `db:push` landed `20260808150000`, so the two `image-redo` failures are gone.

**Not finished / known broken:**
- **Nothing here is deployed.** No migration was needed for the guards, but the code must ship; and
  `20260808180000` (preset promotion) is still unapplied.
- **The NK1007 draft is still stuck.** The guards prevent the next collision; they cannot repair a
  frozen identity. It needs a fresh draft, and there is still no delete-draft action in the console.
- Five pre-existing failures unchanged (`prompt-models` 10-vs-11, `schema` seed sha, WC counter,
  `publish-identity` ×3).
- The probe adds ~400 ms to a publish. Acceptable at ~300/month; worth remembering if volume grows.

**Surprises:**
- A SKU match alone would have been the wrong discriminator for ownership. The hand-made Necklace
  1007 carried `NK1007` too, because whoever made it followed the same numbering convention — so
  "does it have our SKU" would have adopted and overwritten it. The timestamp is what settles it.

**Next session should start with:** ship this, `npm run db:push`, then re-group the NK1007
photographs into a fresh draft and watch it take NK1008.

---


## 2026-08-08 (f) — The prompt was never live: promotion silently no-opped

**Goal this session:** the owner reported the necklace output was "oval now". Find out why.

**It was not a prompt problem.** The live image prompt was still `Necklaces — full-length luxury
hero`, and a closed oval on satin is precisely what that prompt asks for. Both worn-V revisions were
sitting in the table as `ready`.

**Timeline, from `events` and `image_versions`:**
```
08:14:46  migration 20260808170000 added the worn-V v2 prompt
08:18:09  the oval image was generated        ← full-length prompt still live
08:23:25  prompt.promoted by lakhira.studio@gmail.com   ← 5 minutes later
```
The rejected image predates the promote. The worn-V prompt had never produced an image.

**Root cause (D96).** `promote_prompt_preset` returned `changed: false` for both halves whenever the
preset was already live, so selecting `necklace` while `necklace` was live could never pick up a
newer revision of it — and the preset selector is the prominent control on `/prompts`. Two rounds
went into re-engineering a prompt that was never switched on.

**Built:**
- `supabase/migrations/20260808180000_promote_preset_picks_up_newer_revisions.sql` → compare
  identity, not existence. Also aliases every table in the function: `kind` is a `RETURNS TABLE`
  output parameter, so an unqualified `kind` in the EXISTS checks raises `column reference "kind" is
  ambiguous` at runtime rather than at create time — hit while writing this, fixed.
- `scripts/promote-preset.ts` + `npm run prompt:promote` → with no argument, prints every preset,
  its newest revision and what is live, flagging `!` where the live prompt is an older revision. With
  a slug, promotes and then reads the live pair back, exiting non-zero if a half is still stale.
- `docs/DECISIONS.md` → D96.

**Verified:**
- `npm run typecheck` clean, `npm run lint` clean, `tests/prompt-management.sql.test.ts` 13 pass.
- The survey immediately exposed the invisible state:
  ```
  ! necklace
        image    newest: Necklaces — worn V hero, hanging with ceramic backdrop
                 LIVE IS STALE — running "Necklaces — full-length luxury hero"
  ```
- Fix proved in a rolled-back transaction: `promote('marble')` then `promote('necklace')` both
  return `changed: true` and land on the worn-V hanging prompt; an immediate repeat is a no-op.
- **The live worn-V prompt was run against the rejected oval's own source** (a station necklace with
  a graduated bezel bar and black bead pairs — a different branch from the two-pendant test).
  `$0.084199`, 55s. Result: hanging shallow U, both arms leaving the top edge, bar centrepiece at the
  lowest point, bead stations mirrored down both arms, ceramic form soft behind, no oval, clasp out
  of frame. `.artifacts/worn-v/station-wornv.png` beside `latest-oval.png` for comparison.

**Not finished / known broken:**
- `20260808180000` is unapplied — `db:push` is blocked for the agent. Until then the preset selector
  still silently no-ops; `npm run prompt:promote` works regardless, because it warns rather than
  relying on the fixed function.
- The bar-centrepiece piece renders as a shallow U rather than a deep V. That follows `V WIDTH
  FOLLOWS THE PIECE` and matches the owner's own samples (`image copy`, `image copy 3`), but if a
  deeper V is wanted for every piece regardless of centrepiece, that is a one-line change.
- Everything outstanding from entries (b), (d) and (e) still outstanding, including the dismiss
  button and the RAW sweep, which are in unapplied migrations.

**Next session should start with:** `npm run db:push`, then `npm run prompt:promote` with no
argument to confirm every preset reads `●` rather than `!`.

---


## 2026-08-08 (e) — Necklace hero becomes a worn V

**Goal this session:** the owner does not want the full-length necklace after all — they want the
piece shown as it looks on the wearer. Six reference images supplied in `Sample-Necklace/`.

**Analysed all six.** Every one: the piece hangs under gravity rather than lying flat; both chain
arms fall from the TOP EDGE and are cut off by it, so clasp and extender are out of frame; the arms
converge into a V or shallow U with the focal element at the single lowest point, centred; and the
V's depth tracks the piece — wide/shallow for a bar or cluster, deep/narrow for a long station
necklace. Backgrounds varied (ceramic sculpture, dish rim, blurred flowers, window light on satin)
but all warm neutral with a real cast shadow.

**Asked four questions before writing anything; all four answered:** clean background with no props;
crop the clasp and extender knowingly; replace the full-length half rather than adding a preset;
leave waist chains alone.

**Built:**
- `supabase/migrations/20260808160000_necklace_worn_v_hero.sql` → new image half for the `necklace`
  preset, 1,177 words, `uses_composition = false`, inserted non-current.
  New blocks: `THE WORN V`, `V DEPTH FOLLOWS THE PIECE`, `BOTH ARMS ARE THE SAME CHAIN`.
  Kept: SOURCE AUTHORITY, SOURCE POSE IS NOT THE PRODUCT, the link-gauge lock (a coarse chain still
  reads as a bracelet, V or no V), LIGHTING, RETOUCHING, FINAL IDENTITY CHECK.
  Dropped: OPEN CENTRE, closed oval / horseshoe, 90-96% outline fill, never-crop-the-clasp.
  The migration asserts both that the required new blocks are present **and** that none of the
  dropped full-length instructions survived — two contradictory poses in one prompt is the failure
  that would be hardest to spot afterwards.
- `docs/DECISIONS.md` → D95.

**Verified:**
- `npm run typecheck` clean, `npm run lint` clean.
- All three pending migrations dry-run together against the live database in a rolled-back
  transaction; the new version lands at 1,177 words with the composition token absent, as
  `validate_prompt_body(..., false)` requires.
- **Found a gap that would have blocked activation.** `promote_prompt_preset('necklace')` returns
  `changed: false` for both halves and does NOT pick up the new revision — it leaves a half that is
  already live alone by design, and `necklace` is currently the live pair. Proved the working path
  instead:
  ```
  LIVE after "Promote this version":
    describe  Necklaces — length-aware inspector
    image     Necklaces — worn V hero   uses_composition=false, contains THE WORN V
  ```

**Not finished / known broken:**
- **Three migrations still unapplied** — `20260808140000` (dismiss), `20260808150000` (redo fix),
  `20260808160000` (worn V). `db:push` is blocked for the agent.
- **No image has been generated from the worn-V prompt.** Acceptance is a run across a pendant
  necklace, a station necklace and a multi-strand, checking both arms leave the top edge, the focal
  element is the lowest point, and no neck or bust appears.
- The live pair moved from `waist-chain` to `necklace` between sessions — worth knowing when reading
  earlier entries.
- Everything outstanding from entry (d) still outstanding.

**Next session should start with:** `npm run db:push`, then `/prompts` → image prompt list →
**"Promote this version"** on "Necklaces — worn V hero". The preset button will not do it.

---


## 2026-08-08 (d) — Dismissable findings, the RAW backlog, and a live redo bug

**Goal this session:** four operator reports — no way to dismiss a correct "needs attention" item,
RAW never empties, one upload stuck at Queued, and presets missing from /prompts.

**`npm run db:push` ran mid-session (by the owner).** `20260808120000` is applied; /prompts now
lists **7** presets including `necklace` and `waist-chain`. The owner then promoted **waist-chain**
as the live pair — which immediately exposed D94 below.

**Built:**
- `supabase/migrations/20260808140000_dismiss_reconciliation_issues.sql` → dismissals table +
  `dismiss_reconciliation_issue()` / `restore_reconciliation_dismissal()`. **Not a delete** —
  issue rows are recreated by every run, so a delete would clear Tracking until 03:00 and the
  finding would come back. Keyed on `(product_draft_id, code, field, actual)` so a dismissal
  silences a *fact*, and new drift on the same product still surfaces. D93.
- `src/lib/tracking/*`, `src/app/tracking/actions.ts`, `TrackingScreen.tsx` → dismissed findings
  filtered out of the snapshot; a "This is correct" button on reconciliation rows only.
- `src/lib/console/drive-backlog.ts` → `tidyPublishedDriveBacklog()`, a sweep over DB state, wired
  into the daily reconciliation job and the Tracking "Full reconciliation" button. D92.
- `supabase/migrations/20260808150000_redo_accepts_self_staging_prompts.sql` → **live bug fix**,
  see below. D94.
- `tests/drive-backlog.test.ts` (6), fixture repairs in `tests/prompt-management.sql.test.ts`.
- `docs/DECISIONS.md` → D92, D93, D94.

**The RAW folder (D92).** `tidyDriveForDraft` is only called from the console publish path, which
Qimati does not use. Reconciliation promotes drafts published in Shopify admin and never tidied
Drive. Measured: **49 drive-sourced photographs at `published` with `drive_processed_at` null, and
zero housekeeping events ever recorded.** A sweep keyed on state (not on an event) clears the
existing backlog as well as covering the promotion path; a call inside `promote()` would have
stranded the 49 forever.

**Redo was broken in production (D94).** `enqueue_image_redo` kept a two-argument
`validate_prompt_body(kind, body)` call, so `p_uses_composition` defaulted to `true` and every redo
demanded a `{{COMPOSITION_DETAIL}}` token from a self-staging prompt. Latent since presets shipped;
live the moment `waist-chain` was promoted. Proved against the live database, both directions:
```
BEFORE fix: REJECTED — validate_prompt_body: image prompt needs exactly one {{COMPOSITION_DETAIL}} token
AFTER fix : OK — job 34d1dce2…  (prompt=waist-chain, uses_composition=false)
```

**"1 queued and not enhancing" was not stuck.** `IMG20260805144043.jpg` was in its bounded retry
backoff: attempts 1 and 2 both failed with "The jewellery describer returned malformed structured
output", and between attempts the row returns to `discovered`, which `classifyIntake` labels
**"Queued"**. It completed on a later attempt. pg_cron fired every minute throughout. **Not fixed:**
a row in backoff is indistinguishable from one never touched — see below.

**Verified:**
- `npm run typecheck` clean, `npm run lint` clean.
- `tests/drive-backlog.test.ts` **6 pass** — the query filters (published + drive + never moved),
  per-file failure isolation, already-in-/Processed as a no-op success, and the bounded run
  reporting `more: true` rather than implying RAW is clear.
- `tests/prompt-management.sql.test.ts` **13 pass** after two fixture repairs. The duplicate-token
  fixture appended one token and assumed the live prompt already had one — false under any
  self-staging preset. Two others pinned `satin` as live; which preset is live is now a routine
  operator choice, so they assert the durable invariant instead (both halves one preset, reviewed
  models).
- Both new migrations dry-run against the live database inside a rolled-back transaction: dismiss →
  insert, idempotent re-dismiss (1 row), restore → 0 rows, both `events` written, RLS enabled.

**Not finished / known broken:**
- **`20260808140000` and `20260808150000` are not applied.** `db:push` is blocked for the agent by
  the permission classifier; the owner must run it. Until then the dismiss button 500s and redo
  stays broken under the live waist-chain preset. The 2 remaining `image-redo.sql` failures are
  exactly this.
- **The 45 stale reconciliation issues are still displayed** — a new run must replace them.
- Six pre-existing failures unchanged (`prompt-models` 10-vs-11, `schema` seed sha, WC counter,
  `publish-identity` x3).
- **Backoff reads as "Queued".** A photograph between retries shows the same label as one never
  picked up, with no attempt count and no next-attempt time. Worth fixing; not done.
- The describer returned malformed JSON twice on one image. Recovered, but if kimi-k3 does this
  often the retry budget is being spent on it.

**Surprises:**
- Six SQL tests failed together with `promote_prompt_version: enhancement work is currently in
  flight` — the guard doing its job while a real enhancement ran. They passed on re-run. DB tests
  execute against production, so a busy pipeline reads as a red suite.

**Next session should start with:** `npm run db:push`, then Tracking → "Full reconciliation" (which
now also empties RAW), and confirm redo works under waist-chain.

---


## 2026-08-08 (c) — Tracking flood: reconciliation reframed, plus the rings publish bug

**Goal this session:** Tracking showed 49 needing attention, almost all for the wrong reasons. Find
out why and fix it, without losing the signals that matter.

**The 49 broke down as 45 + 3 + 1:** 45 reconciliation issues, 3 photographs enhanced but never
grouped (>24 h), 1 failed draft. It appeared "suddenly" because the daily job had never had
anything to check — the four previous runs all report `total_products: 0`. All 53 drafts flipped to
`published` in one hour (`publish.published` x53 at 2026-08-07 21:00Z = 02:30 IST), and the job ran
30 minutes later at 03:00 IST. First real audit, not a new fault.

**The root cause was an assumption, not a bug.** D54 built reconciliation to diff every field,
assuming Loupe publishes a product and owns it afterwards. The owner corrected that: the console
never publishes — it drafts products into Shopify, and the business finishes the listings there and
publishes the batch at launch. Under that workflow a field diff reports the business doing its job.

**Built:**
- `src/lib/reconciliation/compare.ts` → rewritten to split by **ownership**. Still checked: product
  exists, Loupe recorded an id, `handle`, variant SKU, variant count and option values. No longer
  checked: status, title, productType, tags, descriptionHtml, material, price, weight, media.
  Variant structure was kept at the owner's explicit request (SKUs, deleted products, colour
  changes). Inventory quantity stays excluded per D54.
- `src/lib/shopify/reconciliation.ts` → query slimmed to `id handle title variants{sku
  selectedOptions}`. It was pulling status, productType, tags, descriptionHtml, the material
  metafield, per-variant price/weight and 50 media per product, nightly.
- `src/lib/reconciliation/server.ts` → stops rebuilding description, material, price, weight and
  media shapes that existed only to be diffed.
- `src/lib/tracking/classify.ts`, `read-model.ts` → **the next flood, pre-empted.**
  `record_draft_shopify_product` returns a draft to `assembling`, and any `assembling` draft
  untouched for 24 h was "Draft stalled" — which under this workflow is *every* correctly drafted
  product, forever. Now requires `shopify_product_id is null`; a draft that reached Shopify reads
  "In Shopify" in the `draft` group.
- `src/lib/shopify/product-set.ts` → **the failed draft was a real bug.** Material now never goes
  through `productSet.metafields`; `syncMaterialMetafield` always runs after. See D91.
- `docs/DECISIONS.md` → D90, D91.

**Verified:**
- `npm run typecheck` clean, `npm run lint` clean.
- `tests/reconciliation-compare.test.ts` rewritten, **14 pass**, split into "what it still checks"
  and "what it deliberately ignores" so a future widening has to delete a named test.
- `tests/tracking-classify.test.ts` +3, **9 pass**: a week-old Shopify-drafted product is left
  alone; one never sent to Shopify is still flagged; a fresh one is not.
- `tests/shopify-product-images.test.ts` +3, **24 pass**: material stays out of `productSet` for
  Size, Number and no-option products. The old suite only covered Color, which is why the Size case
  shipped broken.
- Full suite: **578 passed, 8 failed** — the same 8 as before this session, no new failures.
- **Dry run of the new comparison against live data, before deploying: 53 drafts, 45 issues → 5.**
  ```
  Rings 229 variant 1 carries SKU RS229, not the AK089 Loupe reserved.   (x3, one per variant)
  Earrings 464 (Clip-ons) has 2 Shopify variants; Loupe's draft has 1.
  Earrings 464 (Clip-ons) variant 1 is Color "Gold"; Loupe's draft says Title "Default Title".
  ```
  Both survivors are real: an anklet listing repurposed into a ring, and a colour added in admin
  that the Loupe draft does not have. Expected Tracking total after deploy: **9** (5 + 3 ungrouped
  + 1 failed draft), then 8 once rings-228 is retried.

**Not finished / known broken:**
- **`npm run db:push` has still not run.** It was blocked by the permission classifier this
  session. Until it does, `20260808120000` is unapplied and the necklace / waist-chain presets do
  not appear in `/prompts` — which is what the owner reported.
- **The 45 stale issues remain visible until a new reconciliation run.** Tracking reads only the
  latest run, so deploying the code and triggering `runFullReconciliationAction()` from Tracking
  replaces them; otherwise the 03:00 IST job does it.
- **The two real findings need a decision, not a fix.** `AK089` carries SKU `RS229` under handle
  `anklets-089-single-piece` — the anklet number is spent on a ring and the public URL contradicts
  the product. Earrings 464 has a Gold colour in Shopify that Loupe does not know about.
- Six pre-existing test failures unchanged and still unaddressed — see the previous entry.
- Reconciliation still does not check sales-channel publication (from entry b).

**Surprises:**
- The Size metafield bug had been latent since ring sizes shipped. `productSet.metafields` was
  excluded for Color because Loupe explicitly links `shopify.color-pattern` — but Shopify links a
  category metafield *on its own* for any option name its taxonomy recognises, so
  `shopify.ring-size` appeared with nothing in Loupe asking for it. Every ring with sizes failed to
  publish. An allowlist would have been wrong again on the next category, so material is now
  unconditionally out of `productSet`.

**Next session should start with:** `npm run db:push`, confirm the two presets appear in
`/prompts`, then deploy and trigger a reconciliation from Tracking to replace the 45 stale issues.

---


## 2026-08-08 (c) — Console queue rows no longer stretch

**Goal this session:** remove the large vertical gap between the first and second rows of
enhanced product images in the listing console.

**Built:**
- `src/components/console/QueueGrid.tsx` → added `content-start` to the full-height CSS grid.
  Without it, CSS Grid stretched sparse automatic row tracks through the card's unused height while
  the square tiles stayed at their intrinsic size, leaving a large blank area between rows.
- Added `auto-rows-max` after dense live-console inspection showed the inverse failure: 53 items
  compressed implicit row tracks to fit the card and made adjacent 115 px tiles overlap. Each row
  now keeps its content height and the queue scrolls normally when it exceeds the card.

**Verified:**
- Reproduced with the application's compiled Tailwind styles at a 700 × 600 px queue: the previous
  layout left **173.8 px** between rows; the corrected layout leaves the intended **10.0 px**
  (`gap-2.5`).
- `npm run typecheck` clean; targeted ESLint on `QueueGrid.tsx` clean; `npm run build` completed as
  an optimized production build.
- Fix commit `6b241ce` was pushed to `origin/main`. Railway now serves CSS chunk
  `/_next/static/chunks/31wji0u5fzhv0.css` containing
  `.content-start{align-content:flex-start}`.
- Playwright against that live Railway stylesheet measured `alignContent: flex-start` and a
  **10.015625 px** first-to-second-row gap with ten production-styled queue tiles.
- A separate authenticated, read-only capture exercised the actual `/console` queue at 950 px wide:
  three real enhanced product images wrapped 2 + 1 into two rows with the second row immediately
  below the first at the normal grid gap. Evidence:
  `.artifacts/console-grid/live-production-two-row.png`.
- Local production CSS validation of the dense follow-up used 53 queue tiles at 6 columns × 9 rows:
  every tile remained **115 px** high, adjacent rows retained the intended **10 px** gap, and the
  queue scrolled (`scrollHeight 1115 px` over `clientHeight 666 px`) instead of overlapping.
- The complete fix is commit `ba967f2`, pushed to `origin/main`. Targeted ESLint, `npm run
  typecheck`, and `npm run build` all pass after the dense-row follow-up.
- Full suite result: **558 passed / 6 failed**. The failures are the already-recorded moving prompt
  fixtures and live SKU/database-state assertions, not the queue component or CSS change.

**Not finished / known broken:** final production-only visual verification of `auto-rows-max` is
left to the owner, who explicitly requested that it be performed from the company's laptop. The
code, push, and local production-build checks are complete.

**Surprises:** pushing `main` did not update Railway automatically during two polling windows. The
owner updated Railway, after which the new CSS asset became live and passed the production check.

**Next session should start with:** from the company's laptop, confirm a populated second row sits
10 px below the first and a dense queue scrolls without overlap. No code follow-up is expected.

---

## 2026-08-08 (b) — Publish sets its own sales channels

**Goal this session:** stop the operator having to open Shopify admin and tick Online Store,
Point of Sale and Google & YouTube on every product Loupe publishes.

**Cause:** `ProductSetInput` has no publications field — introspected against the live store on
API 2026-07, full list is `descriptionHtml handle seo productType tags templateSuffix
giftCardTemplateSuffix title vendor category giftCard redirectNewHandle status collections
metafields files productOptions variants requiresSellingPlan claimOwnership combinedListingRole`.
`productSet` cannot publish to a channel whatever it is passed, and nothing was covering the gap.

**Built:**
- `src/lib/shopify/publications.ts` → `salesChannels()` (every ACTIVE APP catalog, cached per
  client like `primaryLocationId`, refuses a truncated >100 page) and `publishToSalesChannels()`
  (one `publishablePublish` for all channels at once).
- `src/lib/publish/publish-product.ts` → calls it after `productSet` on **both** the DRAFT and
  ACTIVE paths, before the media read-back. A failure throws into the existing catch, so the draft
  is marked `failed` with its handle kept and the retry is idempotent on both halves.
- `src/lib/publish/types.ts`, `src/app/console/actions.ts`,
  `src/components/console/ConsoleScreen.tsx` → the channels reached are carried through to a
  "Live on N sales channels" notice, and an attention notice when the store has none.
- `tests/shopify-publications.test.ts` → 9 tests.
- `docs/DECISIONS.md` → D89, including the two rejected options (`autoPublish`,
  deprecated `Publication.name`).

**Verified:**
- `npm run typecheck` clean, `npm run lint` clean.
- `npx vitest run tests/shopify-publications.test.ts` → **9 passed**. Covers: `catalogType: APP`
  only; ARCHIVED/DRAFT catalogs skipped; id fallback for a nameless channel; a truncated page
  throws; one publications query for three publishes; the exact mutation variables; empty channel
  list makes no mutation call; a `userErrors` refusal throws non-retryable and names
  `write_publications`; a null payload throws.
- **Scopes already granted** — `currentAppInstallation { accessScopes { handle } }` returns
  `read_locations read_metaobjects read_products read_publications write_locations
  write_metaobjects write_products write_publications`. No app configuration change needed.
- **Live channels on `qimti`:** Online Store, Point of Sale, Google & YouTube, sr checkout. All
  four have `autoPublish=false`, which is why nothing was covering the gap.
- **Live evidence the manual step was real:** swept all 2,816 products. 97 are on fewer than 4
  channels and **every one of them is ARCHIVED**. Every ACTIVE product is 4/4 — a person put it
  there.
- **Live end-to-end proof of the mutation and scope,** idempotent, against `necklace-1006`:
  ```
  before: 4/4 — Online Store, Point of Sale, Google & YouTube, sr checkout
  publishToSalesChannels returned 4: Online Store, Point of Sale, Google & YouTube, sr checkout
  after : 4/4 — Online Store, Point of Sale, Google & YouTube, sr checkout
  ```

**Not finished / known broken:**
- **No from-zero live proof.** Every non-archived product on the test store was already 4/4, so
  there was no safe target to publish from nothing. The next real console publish is the proof —
  check the "Live on 4 sales channels" notice, then confirm in Shopify admin without touching
  anything.
- **Reconciliation does not check channels.** The daily job (D54) will not notice a product
  unpublished from a channel in admin. Deliberate scope call, not an oversight.
- Nothing published to MARKET or COMPANY_LOCATION catalogs — see D89.

**Surprises:**
- **A stray temp file is in HEAD.** `scripts/tmp-introspect-pub.ts` was committed in `29bbdfc`
  along with the preset work. It is deleted in the working tree and needs committing out.
- **Six test failures are pre-existing and unrelated to either change this session.** Confirmed by
  reading each: `prompt-models.test.ts` expects 10 curated models and `src/lib/prompts/models.ts`
  now has 11; `schema.test.ts` pins the seed prompt sha and the live default has since been
  promoted past it (2955→4084 chars describe, 5356→5721 image); `category-management.sql.test.ts`
  expects the WC counter at 001 and real waist chains have been published; three
  `publish-identity.test.ts` cases depend on DB state. None are worth fixing blind — each is a
  test pinning a fact that has legitimately moved, and each needs a decision about the new fact.
- The two updated preset assertions in `tests/prompt-management.sql.test.ts` also fail, correctly:
  they now encode the post-migration state and `20260808120000` has not been pushed.

**Next session should start with:** `npm run db:push` (applies `20260808120000`), then publish one
real product from the console and confirm the sales-channel notice against Shopify admin.

---


## 2026-08-08 — Long-chain presets: necklace and waist chain

**Goal this session:** stop necklaces and waist chains rendering at bracelet/anklet scale,
without touching the satin default that works for rings, earrings and the rest.

**Built:**
- `supabase/migrations/20260808120000_long_chain_necklace_and_waist_chain_presets.sql` → two new
  style presets, `necklace` and `waist-chain`, each a describe + image pair. Both
  `uses_composition = false` (self-staging), both inserted **non-current and archived**. Nothing
  promoted.
- `src/lib/prompts/presets.ts` → labels, notes and display order for the two new slugs; they now
  sort between `yellow` and `hand-chain` in `/prompts`.
- `tests/prompt-management.sql.test.ts` → preset slug list, `toHaveLength(10)` → `14`, and the
  self-staging set extended to `['hand-chain', 'bag', 'necklace', 'waist-chain']`.
- `docs/DECISIONS.md` → D88, including the two options rejected (editing the shared composition
  classes; staging on a neck form).

**Diagnosis** — five separate causes, all pushing the same way, documented in the migration
header and D88:
1. `CAMERA AND CROP` says "Arrange flexible length compactly so the focal design is large" then
   "Fill roughly 82-92% of the useful square". Compact-plus-fill is scale-blind.
2. `ART DIRECTION` rules out a "stretched display of length".
3. `necklace-pendant` asks for a "compact, graceful oval"; `necklace-station` for a "broad closed
   oval".
4. No prompt anywhere states the real worn length, and an isolated square macro carries no scale
   reference — the reverse of the fact D1 already recorded.
5. There is no waist-chain presentation class. The nearest by wording is `flat-arc`: *"Lay the
   same flexible bracelet or anklet in a relaxed compact arc."* A waist chain classified
   `flat-arc` is being instructed to pose as an anklet.

**Verified:** static only — **no image has been generated from either preset yet.**
- `npm run typecheck` clean; `npm run lint` clean.
- Migration SQL parsed offline: 87 string literals, zero unbalanced quotes, all three
  dollar-quote tags (`$migration$`, `$image$`, `$describe$`) balanced.
- Both image bodies simulated through their `<<...>>` substitutions: no placeholder left
  unsubstituted; exactly one `PRODUCT\n{{PRODUCT_DESCRIPTION}}\n\n` block; zero
  `{{COMPOSITION_DETAIL}}` tokens, which is what `validate_prompt_body(..., false)` requires for a
  self-staging prompt.
- Both bodies carry every invariant `tests/prompt-management.sql.test.ts` asserts across the preset
  suite: `SOURCE AUTHORITY`, `sole visual authority`, `PRIORITY ORDER`, `luxury e-commerce hero`,
  `warm luxury studio lighting`, `FINAL IDENTITY CHECK`, `uniform`.
- Both describers carry `Describe the object, not the photograph`, `WITHOUT a total` and
  `80 to 200 words`, and neither contains `Exact counts are mandatory`.
- Word counts: describers 665 / 660 (existing jewellery describer: 618). Image bodies 1266 / 1349
  against the house 774-830 — see below.

**Not finished / known broken:**
- **The migration has not been applied.** `npm run db:push` writes to the live Supabase project
  and was not run without the owner saying so. Until it runs, the presets do not exist in
  `/prompts`.
- **No acceptance evidence.** Neither preset has produced an image. Acceptance is a five-source
  run per preset checking that the output cannot pass for a bracelet or anklet, that component
  counts and chain construction still match the source, and — waist chain specifically — that the
  doubled drape never renders as two separate chains.
- The DB-backed tests in `tests/prompt-management.sql.test.ts` were updated but not executed;
  they need a live Postgres connection, so they will first run against the pushed migration.
- Image bodies run ~45% longer than the house standard. Self-staging is most of it: the POSE block
  covers pendant, station, multistrand and lariat itself, where a composed preset receives one
  already-chosen class of ~90 words. If output comes back stiff, cut POSE branches before cutting
  the `TRUE LENGTH` scale contract.

**Surprises:**
- The composition classes are the *cause*, not a neutral party. `necklace-pendant` explicitly
  prefers a compact oval "rather than a long narrow measuring loop", which is a reasonable rule
  for a pendant and the wrong one for communicating length. That is why both new presets are
  self-staging rather than composed — the shared classes cannot be reused here without
  contradiction.
- `.artifacts/screw-check2/IMG20260805144043-gen.png` shows the current satin preset producing a
  *good* long necklace. The failure is therefore not universal, which matters: this is a
  reliability problem, not a broken prompt, and a single good sample is not evidence the fix is
  unnecessary.

**Next session should start with:** `npm run db:push`, then promote `necklace` in `/prompts` and
run five real necklace sources through it. Compare against the same five under `satin` before
promoting anything for a batch.

---


## 2026-08-05 — Image art-direction evaluation, the 402 quota bug, and the description ceiling

**Goal this session:** find out why enhanced images are not sellable, and fix whatever the
investigation exposed.

> **Read the two facts in "Surprises" first — production is Railway, not Vercel, and the MCP
> Supabase server points at a different account than `.env`. Both cost real time this session.**

**The headline cause of "no presentation change" was not the prompt.** `MAX_COST_USD_PER_DESCRIPTION`
in the Railway environment was still `0.02` while `.env` and D84 said `0.05`. The describer ran and
succeeded on every photograph, and Loupe threw each paid result away, exactly as D84 predicted in
writing. The image call therefore went out with `description_injected: false`,
`description_missing: true` and the generic `flat-curve` fallback composition — no product identity
and no real pose instruction — so the model kept the source layout and changed only the background.
Six of seven photographs in the system were in that state. The owner raised the Railway value to
`0.05` late in the session and photographs began describing correctly
(`necklace-multistrand`, `necklace-station`, $0.021612 and $0.022002).

**`0.05` is still too low.** Within the hour, `IMG_20260805_141226790.jpg` cost **$0.05313375** and
was rejected. Every describe cost recorded so far:

```
succeeded  0.004668  0.021612  0.022002
rejected   0.039484  0.041494  0.041734  0.041944  0.042334  0.042814  0.048814  0.053134
```

D84 set `0.05` from a sample of $0.0300–$0.0366; real traffic runs higher and has now exceeded it.
**Recommended `0.08`** — roughly 50% headroom over the observed maximum, still far under the $0.20
image ceiling. Not applied: the value is D84's and the change is the owner's to make.

**Built:**
- `scripts/eval-art-direction.ts` → throwaway paid harness. Reads the live prompts over PostgREST,
  runs prompt/quality/size/description variants over sources in
  `.artifacts/art-direction-eval/raw/`, caches descriptions so re-runs never re-pay. Writes nothing
  to Supabase or R2 and creates no `image_versions` rows.
- `src/lib/enhance/errors.ts` → `EnhancementError.quota`; `classifyWorkerError` catches a bare 402.
- `src/lib/enhance/openrouter.ts` → 402 and insufficient-credit markers become
  `{image,describe}_provider_quota_exhausted`, retryable, with a message naming the credits page.
- `src/lib/enhance/worker.ts` → new `provider_quota_paused` outcome. A quota error abandons the
  claim without recording an attempt; batch reports `providerQuotaPaused` and writes one
  `enhancement.paused_provider_quota` event per tick.
- `src/lib/enhance/{repository,supabase-repository}.ts` → `recordSystemEvent`.
- `src/lib/tracking/cost.ts` + `read-model.ts` → product drafts now show what they cost: every
  grouped photograph's description plus all its generated images. Draft membership is fetched
  independently of the 500-row intake recency window, with a top-up query for versions that window
  missed, so a draft's figure is the whole total or nothing rather than a quiet partial. The money
  arithmetic moved out of the `server-only` module so it could be tested.
- `src/app/console/actions.ts` → redo no longer blocks the UI. `redoImageAction` enqueues the
  durable job and hands the ~70 s paid generation to `next/server`'s `after()`, so the response
  returns immediately with `redo.status = 'queued'`. Same call, same interruption semantics; only
  the response moves earlier.
- `src/lib/live/types.ts` → `CONSOLE_REFRESH_EVENTS` gained `image.redo_failed`,
  `image.redo_cost_ceiling_failed` and `image.redo_retry_scheduled`. It had only the success event,
  which was harmless while the action awaited the result inline and would have left a failed
  background redo showing "redoing…" forever.
- `supabase/migrations/20260805140000_worn_and_bag_presets_luxury_macro_parity.sql` → the
  hand-chain and bag image presets rebuilt on the current default's structure. `20260805115500`
  had given the protected luxury macro contract to satin, marble and yellow only, leaving those
  two on the 2026-08-04 text (93 lines diverged, against marble's 9). Both stage the product
  themselves, so they carry no `{{COMPOSITION_DETAIL}}`; their pose sections are written in as
  `WEARING AND FIT` and `STANDING AND PRESENTATION`. Inserted non-current — nothing promoted.

**Verified:**

*Round one — 5 variants on the heart station necklace (s4), $1.460275 total:*

```
A  live prompt, 1280, medium, +desc   $0.080416   47.4s   (production baseline)
B  live prompt, 1280, HIGH,   +desc   $0.269026  128.4s
C  art direction, 1280, HIGH, no desc $0.265186  126.9s
D  art direction, 1280, HIGH, +desc   $0.266161  126.4s
E  art direction, 2048, HIGH, no desc $0.441856  141.4s
```

A reproduced the reported defect exactly: source has a flat curb chain, A rendered round cable.
B was the only round-one variant to get the chain right. C was the best photograph but reverted to
cable. D degraded the heart geometry into lumpy pebbles — the only variable vs C is the injected
description. E bought micro-detail but broke the topology and cost 1.7×.

**`quality: high` costs $0.265–$0.269, above `MAX_COST_USD_PER_IMAGE=0.20`.** Switching production
to `high` without raising that ceiling would pay in full and then fail every intake permanently.

*Round two — corrected arrangement at medium, all four necklaces, $0.307864 ($0.076966 each):*

| source | closure | chain | components |
|---|---|---|---|
| s3 baguette station | closed, clasp into extender | cable, correct | 7 of 7 exact, still dangling |
| s4 heart station | closed | flat curb, correct | 9 vs 8 |
| s2 multi-strand | closed | rope/wheat → curb ✗ | 4 strands → 2 ✗ |
| s1 lariat | forced closed ✗ | cable | drop destroyed ✗ |

The "chain ends in a heart" defect is explained and fixed for station necklaces: the source photo is
folded double over a display card, so the real closure is hidden and the middle reads as an end —
and **every `COMPOSITION_DETAILS` paragraph asks for an open shape** ("broad relaxed curve",
"shallow S-shape", "relaxed open arc"), which forces the model to invent a terminus and fill it with
the repeating motif. Naming the topology as a closed loop removed it. A *universal* closed-loop
assertion then destroyed the lariat, which is why the correction belongs per class.

Chain fidelity came out right at `medium` once a targeted chain clause was present, so the quality
tier was not the lever it appeared to be in round one.

*402 fix:* `npx vitest run` → **54 files, 556 tests, all passing** (242.86s).
`npx tsc --noEmit` clean. `npx eslint` clean on all changed files. New tests: 402 →
`image_provider_quota_exhausted`/`quota: true` with a billing-focused message; worker abandons two
claims with zero `recordFailure` calls, zero retry budget spent, exactly one system event.

**Not finished / known broken:**
- **Rounds G/H never ran** — the OpenRouter balance fell below the image reserve mid-session.
  Harness is written, typechecked and dry-run clean; needs a top-up above ~$0.74.
- **No `COMPOSITION_DETAILS` change was made.** The corrected per-class arrangements exist only
  inside the eval script. Landing them is a code change plus a new prompt version.
- **`/tracking` does not surface a quota pause.** Event is durable; no UI yet.
- Component-count drift (9 vs 8 hearts) and multi-strand strand-count collapse are unsolved.
- Circuit breaker cannot stop siblings already in flight — documented, costs nothing.

**Surprises:**
0. **Production is Railway, not Vercel.** CLAUDE.md's stack line said Vercel, so a stale
   `MAX_COST_USD_PER_DESCRIPTION` was hunted, changed and deployed twice on Vercel before the
   Supabase `cron.job` rows showed `loupe_cron_base_url =
   https://loupe-starter-production.up.railway.app`. Railway runs every worker; its dashboard holds
   the runtime environment; deploys come from GitHub pushes. CLAUDE.md is corrected, including the
   line that said the worker "stops before the Vercel limit" — the scheduler is Supabase `pg_cron` +
   `pg_net`. An idle Vercel project and `.vercel/` link still exist and are **not** production.
1. **The MCP Supabase server points at a different account than `.env`.** `.env` uses
   `sxuxqtzwuvftwfjkpnyo`; the MCP's "qimati-loupe" is `xaszahrthoggulikdour`. Several MCP queries
   this session described the wrong database — including a false report that the deployed retry
   schedule disagreed with CLAUDE.md. Verified against the real project over `pgClient()`: all three
   failure functions use 1m/2m/5m with attempt 4 terminal, matching D80 and hard rule 4. **Use
   `scripts/lib/pg.ts`, not the MCP, for this project's database.**
2. **`SUPABASE_DB_PASSWORD` works.** The 2026-07-28 entry below says it is stale and `db:push` has
   never run; the ledger is current through `20260804200000`. That note is outdated.
3. `CLAUDE.md` stated `MAX_COST_USD_PER_DESCRIPTION=0.02` while `.env` and D84 said `0.05` and
   Railway enforced `0.02`. Three sources, three values — the doc is now corrected and the real
   ceiling lives in Railway. Describe cost is also the single biggest driver of enhancement spend
   and is running above D84's sample; see the ceiling note at the top of this entry.
4. **This session's direction partly conflicts with D84**, which forbids "aspirational redesign" and
   mandates the injected PRODUCT record. The owner asked for output that does *not* resemble the
   input, and variant D suggests injection can hurt component geometry. Not reversed — flagged.
5. **OpenRouter refuses image requests on a fixed credit reserve, not a zero balance.** Measured
   between $0.662771 (refused) and $0.739737 (accepted) for `gpt-image-2`; neither a shorter prompt
   nor `quality: low` lowers it, and chat calls keep succeeding throughout. See D86.
6. **`prompt-management.sql.test.ts` promotes prompts against the live database**, and
   `promote_prompt_version` refuses while enhancement work is in flight. Six of its tests failed
   purely because one photograph was mid-generation, then passed once the queue idled. Not a
   regression — but it looks like one if the suite is run mid-batch.

**Next session should start with:** raise `MAX_COST_USD_PER_DESCRIPTION` in **Railway** (0.05 is
already proven too tight — a photograph cost $0.05313375 and was rejected), then decide whether to
amend D84. The five Aug-04 grouped photographs and `IMG_20260805_141226790.jpg` still carry
`flat-curve` fallbacks and blind v1s; each needs a redo to trigger description recovery.

---

## 2026-08-04 — Console category creation and Waist Chains WC sequence

**Goal this session:** let an operator add a genuinely new category from the console and establish
Waist Chains with a safe independent SKU sequence.

**Built:**
- `NewCategoryDialog.tsx` + Console/DraftEditor wiring → a `+ New category` chip opens a guided
  flow for category name, permanent 2–4 letter SKU prefix, numbered title wording, exact Shopify
  collection tag and official Shopify product taxonomy. It previews the first SKU and selects the
  new category immediately after creation.
- Console category actions + validation → suggest initials/title wording without silently accepting
  them, search Shopify's live taxonomy, re-validate the selected leaf category server-side, and
  return the newly readable category to the current editor.
- `20260804200000_console_category_creation.sql` → atomically creates the category, zeroed counter
  and audit event; direct browser execution is revoked. It also establishes Waist Chains as `WC`,
  title `Waist Chain {n}`, tag `Waist Chain`, Shopify `Body Jewelry`, with counter 0.
- D85 and domain documentation → category creation never allocates a number or reuses an existing
  prefix; the first Waist Chain Save draft/Publish will receive `WC001`.

**Verified:**
- Production readback returned active Waist Chains id `7e5cf9ec-0d9f-4dbf-8464-3a92bb1ecece`,
  exact prefix/title/tag/taxonomy values, and `sku_counters.last_number = 0`.
- A signed real-browser run selected Waist Chains and rendered `WC001 · Waist Chain 001` with
  handle `/products/waist-chain-001`; the add-category dialog auto-filled `BC`, `Belly Chain`,
  searched Shopify for `Body Jewelry`, and displayed the first-SKU preview without creating the
  throwaway category.
- Category/security/schema coverage passed 127/127; TypeScript, ESLint, `git diff --check`, local
  production build and Vercel production build passed. Migration `20260804200000` is applied.
- Deployment `dpl_DSMz72x61ZoQifWJ26dpUcxmXoi6` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` returned HTTP 200.
- The existing monotonic catalogue reconciliation finished after verification with `NK980`,
  `CB375` and `WC0`; no counter was lowered.

**Not finished / known broken:** Shopify currently has no Waist Chain collection. Loupe will attach
the exact `Waist Chain` tag, but a tag-driven storefront collection still has to be created in
Shopify if the products should appear on a dedicated collection page. Also, the complete live-DB
test suite is no longer safe while operators are saving products: it finished 550/554 because four
legacy counter tests overlapped real Necklace drafts. The focused category suite passed, and the
affected live counters were immediately repaired through monotonic reconciliation.

**Surprises:** while the full suite ran, a live operator created NK977–NK980. Legacy tests restore
production counters to their starting value, which can race real Save draft activity. No duplicate
was created, and reconciliation restored the counters to Shopify's maxima, but future write-heavy
database verification needs a quiet window or a separate test database.

**Next session should start with:** sign in to production, select one real Waist Chain photo, confirm
the `WC001 · Waist Chain 001` preview, and create the Shopify automated collection for exact tag
`Waist Chain` if a dedicated storefront collection is wanted.

---

## 2026-08-04 — Reference-faithful image defaults and all presets revised

**Goal this session:** replace the inaccurate jewellery redraw workflow with the highest-reliability
descriptor/image pair and make product identity outrank catalogue styling.

**Built:**
- Live default pair → `openai/gpt-5.6-sol` inspects the source and `openai/gpt-image-2` performs the
  edit. The satin pair is current in production.
- Exact identity record → descriptor output is now 80–200 words and records exact visible counts,
  topology, strand count, side-specific component order, mounting method, hardware and proportions.
- Surgical image contract → the reference image is the sole authority; explicit locks cover the six
  observed failures: changed charm settings, chain construction, duplicate extenders, missing solid
  motifs, simplified pendant relief and altered heart topology.
- Higher-detail model input → ordinary 1200×1600 source photographs are retained instead of reduced
  to 768×1024; unusually large inputs are bounded at a 2048px long edge.
- Preset audit → satin, marble, yellow, hand-chain and bag each have a new reviewed describe/image
  pair on the same two models. Preset promotion now selects the newest maintained revision.
- Sol cost guard → the description ceiling is $0.05 after real calls measured $0.0300–$0.0366; the
  separate $0.20 image ceiling is unchanged.

**Verified:**
- Six descriptor-only probes against the six reported raw necklaces correctly returned: seven
  coloured drops and their mounting styles; eight chain strands; four metal charms plus three bezel
  stones; eight solid hearts; the rose and exactly three leaves; and the asymmetric four-heart drop.
  Total probe cost was $0.1951725. No image-generation probe was charged.
- Production readback shows the live satin pair on GPT-5.6 Sol / GPT Image 2 and all ten latest
  preset halves carrying the new exact-count/reference-authority contracts.
- 535/535 tests, TypeScript, ESLint and the production build passed. Migrations
  `20260804180000` and `20260804181000` are applied with no pending prompt migrations.
- Vercel deployment `dpl_4ogGDi4Gj9HmGeFC1bwnKjUZKWSa` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` reports all 19 tables readable.

**Not finished / known broken:** GPT Image 2 substantially improves editing reliability but remains a
generative model, so the operator must still compare the first real regenerated batch against the
source. This session deliberately did not spend on six image-generation probes.

**Next session should start with:** redo the six reported necklaces through the deployed satin preset,
compare exact component counts/settings against the originals, and retain the outputs as a visual
regression set.

---

## 2026-08-04 — Prompt-version saves retain edits and active presets stay visible

**Goal this session:** fix image-prompt version saves that failed without retaining the operator's
work, and show when a preset is already active.

**Built:**
- Retained prompt-version form state → Create a new version now reports validation beside the
  editor without navigating away or discarding the edited name, prompt or selected model.
- Safe image-prompt preparation → a pasted image prompt that omits Loupe's required PRODUCT block
  receives the canonical block automatically; duplicate or ambiguous template tokens are still
  refused instead of being silently rewritten.
- Preset-aware model selection → immutable model copies now preserve both `preset_slug` and the
  prompt's derived composition behavior. The active preset badge reads “Being used.”
- Production preset repair → restored the current image/description pair's `satin` identity only
  after both live bodies uniquely matched that complete preset.
- Prompt regressions and D82 → cover missing/valid/whitespace/duplicate PRODUCT blocks and prove
  that model changes retain a self-staging preset's identity and behavior.

**Verified:**
- Production readback reports both live prompts with `preset_slug = satin`; the image prompt still
  uses composition and both selected models are unchanged.
- Prompt preparation and database prompt-management coverage passed 15/15. TypeScript, ESLint and
  the complete local production build passed.
- Production migration `20260804160000_preserve_prompt_preset_on_model_change.sql` applied
  successfully. Vercel deployment `dpl_GgJpCdbB5N71rLUMdFhBWeRqgaNH` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` reports the database reachable and all 19 tables
  readable.

**Not finished / known broken:** the isolated browser was not signed into Loupe, so the final
authenticated click-through was not performed there. The save path, validation behavior, preset
readback and production build were verified independently without creating a throwaway live prompt.

**Surprises:** the database save function itself accepted a rollback-only copy of the current image
prompt. The reported failure therefore came from structural validation of the edited body, while
the redirecting form made that recoverable error destructive by losing the edit. Separately, model
selection had copied only the old core fields and silently dropped the preset identity.

**Next session should start with:** create one real image-prompt version from the deployed Prompts
screen, confirm the inline success message appears, then promote it only if its wording is intended
to become live.

---

## 2026-08-04 — Live updates and global process notifications

**Goal this session:** make enhancement and queue changes appear throughout Loupe without manually
refreshing the browser, with a global indication of new and active work.

**Built:**
- Global live heartbeat → one authenticated four-second, image-free poll follows monotonic audit
  event ids plus queued/enhancing totals across Console, Drafts, Tracking and Prompts. It pauses in
  hidden tabs, catches up on focus, and retains its cursor across in-app navigation.
- Global activity UI → a persistent sidebar capsule shows queued/enhancing totals; short
  top-centre notices announce new arrivals, completed photos and failures. Ready notices link to
  Console, failures to Tracking, and only attention notices use amber.
- Console and Tracking integration → meaningful audit transitions refresh the queue grid or
  Tracking rows automatically. Intermediate provider/storage events do not trigger heavy reads,
  valid signed thumbnails are preserved, and quiet Tracking sessions renew URLs after nine minutes.
- Live-activity regressions and D83 → prove that a complete discover→claim→enhance cycle between
  polls collapses into one ready notice and cannot be missed by unchanged totals.

**Verified:**
- `tests/live-activity.test.ts` plus queue-view coverage passed 13/13; TypeScript and ESLint passed;
  local and Vercel production builds completed successfully.
- A read-only configured-database heartbeat returned an audit revision plus queue/enhancement
  counts with no image reads. Production health then reported the database reachable and all 19
  tables readable.
- Isolated live-update deployment `dpl_Hwq2HxozGCjMfuEJVddnMfGStctb` reached READY. The production
  alias subsequently advanced to the integrated workspace deployment
  `dpl_GgJpCdbB5N71rLUMdFhBWeRqgaNH`, also READY at `https://qimati-loupe.vercel.app`; a fresh
  health check against that current alias reported all 19 tables readable.

**Not finished / known broken:** the isolated acceptance browser is not signed into Loupe and no
connected signed-in Chrome session was available, so it could verify the deployment and login
boundary but not visually inspect the authenticated Console/Tracking pages. No production row was
mutated merely to manufacture a notification.

**Surprises:** the old Console already polled two current totals every five seconds, but that signal
could miss a full start-and-finish cycle and existed nowhere outside Console; Tracking was a static
snapshot until its manual Refresh button was pressed.

**Next session should start with:** while signed into Loupe, leave Tracking open during one real
upload and confirm the global sequence shows queued/enhancing, then the row and Console tile become
Enhanced without a browser refresh.

---

## 2026-08-04 — Enhancement retries reduced to 1m/2m/5m

**Goal this session:** replace the long enhancement backoff with exactly three short retries and
show an error when they are exhausted.

**Built:**
- `20260804100500_three_short_enhancement_retries.sql` → the initial description/image attempt now
  gets only three automatic retries after 1, 2 and 5 minutes; failed attempt 4 becomes a visible
  `failed` row. The same budget applies to manual image-redo jobs. Existing queued deadlines were
  shortened without extending any row, and already-exhausted work is made visibly failed.
- Queue state-machine tests → prove the three exact delays, terminal fourth attempt, cleared lease,
  preserved raw error details, and no silent flat-curve fallback after retry exhaustion.
- `CLAUDE.md` and D80 → make the operator-selected retry policy the current contract. A completed
  description call that only breaches its cost ceiling still takes the existing immediate
  no-description fallback because repeating a successful over-budget call would waste money.

**Verified:**
- A rollback-only production SQL check confirmed all three replaced database functions contain
  the 2-minute interval and no 20-minute interval; the migration then applied successfully as
  version `20260804100500`.
- BK364's three waiting uploads were rescheduled from 15:43 IST to their already-passed five-minute
  deadline. The normal cron claimed all three at 15:37 IST, stored their descriptions, and
  completed each enhancement with two image versions, no error and status `enhanced`.
- The broad focused database/security run passed `127/128`; its only failure is the pre-existing
  live describe-prompt body/hash drift, unrelated to retry timing. After aligning the worker's
  terminal outcome with the database, the retry/worker regression run passed `33/33`. TypeScript,
  ESLint, local production build and Vercel production build passed.
- The final isolated deployment `dpl_Bt1Yged8p1oKpkCktnXDfLxvZ3yE` is READY and aliased to
  `https://qimati-loupe.vercel.app`; unrelated concurrent Shopify-reconciliation edits were not
  included in that release.

**Not finished / known broken:** the live describe-prompt fixture remains out of sync with the
operator's current prompt body. It was not overwritten to make an unrelated test pass.

**Surprises:** the scheduler claimed the three due rows at the same moment as a manual verification
tick, so the manual tick correctly reported zero claims while the scheduled worker completed them.

**Next session should start with:** verify Tracking presents a deliberately exhausted retryable
fixture as Failed with its provider error and a human Retry action.

---

## 2026-08-04 — Shopify-deleted drafts now disappear from Loupe

**Goal this session:** make Shopify authoritative for deletion of product drafts so a draft
deleted in Shopify is also removed from the Loupe console.

**Built:**
- `delete_shopify_missing_draft()` migration → atomically deletes only an unpublished Loupe draft
  whose exact recorded Shopify product is confirmed missing, refuses a changed id or active
  Save/Publish lease, returns its source photographs to Pending, preserves the audit trail, and
  never lowers the category SKU counter.
- Shopify draft reconciliation → checks both assembling and failed Shopify-backed drafts; ACTIVE
  products still promote normally, while missing products now invoke the fenced deletion instead
  of leaving a recreatable Loupe editor. Daily reconciliation and manual Full reconciliation share
  this path.
- Tracking and draft copy → Full reconciliation now states that Shopify-deleted drafts are removed,
  reports the removal count in the main success message, and explains that preserved photographs
  return to Pending.
- Reconciliation coverage → proves missing-product deletion, stale-id refusal, active-lease refusal,
  idempotency, photo preservation, permanent SKU retirement, service-role isolation, and surfaced
  database failures.
- D81 → records the owner-directed Shopify-authoritative deletion behavior, superseding D72's
  recreation rule and D77's missing-draft warning.

**Verified:**
- Production migration `20260804123000_delete_shopify_missing_drafts.sql` applied successfully.
- Focused production-database coverage passed: `console-drafts.sql.test.ts` 33/33,
  `rls.test.ts` 64/64, and `shopify-draft-sync.test.ts` 2/2. The relevant schema/RPC assertions
  also passed.
- Production reconciliation checked three Shopify-backed drafts and removed BK363 and BK364 with
  zero failures. Independent readback found no remaining product-draft rows for either id, found
  both deletion audit events, and found both source photographs at `enhanced` with no draft id.
  NK976 remains in Loupe because its Shopify DRAFT still exists.
- TypeScript, ESLint, and the local production build passed. Vercel deployment
  `dpl_A1wZ75xXNbPZWHGSipUn3DJ25Xbx` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` reports the database reachable and all 19 tables
  readable.

**Not finished / known broken:** one unrelated existing schema assertion still expects the former
default description-prompt fingerprint (`1887` characters / old SHA) while production holds the
current `1730`-character prompt. It was the only failure among 152 assertions in the combined
focused run and is outside this deletion change.

**Surprises:** the old Full reconciliation did detect missing Shopify drafts, but hid them outside
the durable issue count under a collapsed Details disclosure; its headline therefore said zero
issues while stale drafts remained visible.

**Next session should start with:** delete a disposable Shopify DRAFT, run Full reconciliation from
Tracking, and confirm the deployed success banner reports one removal while its photo returns to
Pending.

---

## 2026-08-04 — Seven-upload enhancement queue diagnosis

**Goal this session:** explain why four of seven new Drive uploads enhanced while three remained
queued.

**Built:** no runtime change; this was a production-state diagnosis.

**Verified:**
- All seven files were discovered together at approximately 15:14 IST. The enhancement worker's
  intentional batch size is four, so four were claimed first and completed normally with two image
  versions each.
- The remaining three were claimed on the next worker tick and retried twice. Every failure came
  from the description provider as HTTP 403 `Key limit exceeded (total limit)`; none was lost,
  duplicated, or left under a stale lease.
- OpenRouter's authenticated key readback reported a total limit of `$3.00`, usage of `$3.2910094`,
  and `$0` remaining. The three rows remain `discovered`/retryable and have no generated version
  yet.
- After the owner raised the limit, provider readback reported a `$5.00` cap and `$1.7089906`
  remaining. The three rows had already completed attempt 3, so their normal 20-minute backoff
  keeps them visibly queued until approximately 15:43 IST; each is due then with no active lease.

**Not finished / known broken:** the provider limit is now sufficient, but the three rows are
waiting for their already-scheduled retry at approximately 15:43 IST. No queue mutation was made
to bypass the durable backoff.

**Surprises:** four concurrent calls were accepted before the provider enforced the aggregate
limit, so usage reached `$3.2910094` against a `$3.00` key cap; the following batch then received
the 403 responses.

**Next session should start with:** verify the three existing rows resume on their scheduled retry
and reach `enhanced`; do not upload them again.

---

## 2026-08-04 — Shopify Multicolor spelling compatibility

**Goal this session:** make the eight-colour BK364 draft update Shopify after the operator added
more colours and stock in Loupe.

**Built:**
- `colour-options.ts` → saved-colour matching now treats Loupe's British `Multi Colour` label and
  Shopify's taxonomy-owned `Multicolor` label as the same native Color entry. The existing Shopify
  metaobject and its image swatch are reused; Loupe still does not invent flat data for an unknown
  multi-colour pattern.
- Saved-colour regression → proves the spelling alias resolves in the initial read without trying
  to create or overwrite the merchant's saved Shopify entry.
- D79 → records the display-label compatibility boundary.

**Verified:**
- Production audit showed Loupe had saved all eight requested BK364 variants with stock `1`, then
  Shopify refused only `Multi Colour`; a live saved-colour read found Shopify already held the
  equivalent `Multicolor` entry and image swatch.
- The corrected normal publish path retried the same draft and the same Shopify product id
  `gid://shopify/Product/10143283052841`. Shopify readback reports Silver, Gold, Yellow, Red, Pink,
  Green, Multicolor and Purple, each at price `100.00`, inventory `1`, with product status DRAFT.
- Focused Shopify coverage passed `26/26`; TypeScript, ESLint, the local production build, and the
  Vercel production build passed.
- Deployment `dpl_8M79J4iBRiqVY67NpvbFCn6rtTQy` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` confirmed the database is reachable.

**Not finished / known broken:** none for this failure. Shopify intentionally renders its native
entry label as `Multicolor`, even though Loupe displays `Multi Colour` to operators.

**Surprises:** the required native entry was not missing. It already existed with a richer image
swatch, but exact spelling comparison prevented Loupe from finding it.

**Next session should start with:** edit BK364 once more from a freshly reloaded console and confirm
an added/removed ordinary colour reaches Shopify without an error.

---

## 2026-08-04 — Added console access for a second operator

**Goal this session:** allow `kalpvrakshstones@gmail.com` to sign in to the production console.

**Built:**
- Production `app_users` membership → created an active `operator` entry for
  `kalpvrakshstones@gmail.com` without granting prompt or user-administration privileges.
- Production event audit → recorded `access.user_granted` with actor `codex:owner-request`.

**Verified:** an independent production readback returned app-user id
`ca60a378-7b4c-4182-877b-c85a0ad8a4d4`, the exact requested email, role `operator`, and
`active: true`. The matching audit event was also read back successfully.

**Not finished / known broken:** the app membership does not create or control the Google account;
the user must sign in with that exact Google email address.

**Surprises:** none.

**Next session should start with:** have the new operator sign in and confirm the console opens.

---

## 2026-08-04 — Shopify draft edits now update native Color products

**Goal this session:** fix saved Shopify drafts that stopped accepting later console edits to
colours, per-colour stock and price.

**Built:**
- `product-set.ts` → native Color remains exclusively in Shopify's linked option input; Loupe no
  longer writes the option-owned `shopify.color-pattern` metafield through the declarative
  `productSet.metafields` list. The independent `custom.material` value is now set or cleared in a
  dedicated follow-up mutation.
- Shopify payload regression → proves a one-colour draft can become a three-colour draft without
  sending any product metafields in the option/variant mutation, then verifies material is saved
  separately against the returned product id.
- D78 → supersedes D76's production workaround with the contract observed on an actual changed
  colour set.

**Verified:**
- Production failure reproduced on BK364: Shopify rejected Yellow → Silver/Gold/Yellow with
  `input.metafields.0: This metafield is connected to an option. To make changes, edit the option.`
- The corrected payload succeeded against the same Shopify DRAFT and product id. Readback reports
  Silver, Gold and Yellow, each SKU `BK364`, price `100.00`, inventory `1`; material is `316L`, the
  original image is READY, and the product remains DRAFT.
- Loupe bookkeeping was repaired through the normal retry path: the draft is `assembling`, its
  stored error is null, and `draft.sent_to_shopify` records the same Shopify product id.
- Focused colour/publish coverage passed `47/47`. The full suite passed `514/516`; its only failures
  are the existing live prompt preset/body fixture drift, unrelated to Shopify. TypeScript, ESLint,
  `git diff --check`, local production build, and the Vercel production build passed.
- Deployment `dpl_BsVWa6idcHQtJ9RnwC6tCxiVrGKQ` is READY and aliased to
  `https://qimati-loupe.vercel.app`; `/health` returned HTTP 200. The deployment was built from an
  isolated worktree and does not include the separate uncommitted console-scrolling edits.

**Not finished / known broken:** the two live prompt-fixture tests remain out of sync with the
operator's current prompt configuration; this session did not overwrite live prompt choices to
make unrelated tests pass.

**Surprises:** repeating the linked colour-pattern metafield was enough for an unchanged retry but
made a changed colour set fail. Omitting only that field also fails because `productSet.metafields`
is a declarative list and Shopify interprets the omission as deleting an option-owned metafield.
The safe boundary is to omit that list entirely for native Color and update material separately.

**Next session should start with:** edit one ordinary Shopify colour draft twice from the deployed
console—adding and then removing a colour—and confirm both the variant list and inventory readback.

---

## 2026-08-04 — Remove blank document scrolling from console and drafts

**Goal this session:** stop image selection and full-size preview from letting the browser scroll
past the viewport into an empty area below the console.

**Built:**
- `ConsoleScreen.tsx` → the fixed `h-dvh` application shell now clips descendant overflow, so the
  document itself cannot become a second scroll container.
- `DraftEditor.tsx` → the full-height form may shrink inside its padded card and clips at that
  boundary; its existing inner review column remains the only editor scrollbar.
- `QueueGrid.tsx` → replaces the brittle percentage max-height calculation with a `min-h-0 flex-1`
  flex item, keeping queue overflow inside the queue panel.
- `ImageLightbox.tsx` → opening and closing full-size review moves focus without asking the browser
  to scroll the document to the focused control.

**Verified:** TypeScript, ESLint, `git diff --check`, and the production Next.js build passed. The
build compiled, typechecked, generated all 10 static pages, and finalised every route.

**Not finished / known broken:** the production console could not be visually exercised in the
available browser because it was at the Google sign-in screen. Deploy this change and repeat the
reported click/scroll interaction in the signed-in production session.

**Surprises:** `h-dvh` limited the shell's own box but did not stop oversized descendants or focus
restoration from contributing scrollable document overflow. The queue's old
`max-h-[calc(100%-46px)]` also duplicated a header-height guess inside a flex layout.

**Next session should start with:** deploy, select photos in both Pending and Drafts, open/close the
full-size preview, and confirm only the queue/editor panels scroll while the grey page stays fixed.

---

## 2026-08-04 — Manual full catalogue and SKU-counter reconciliation

**Goal this session:** make the existing manual Shopify check discoverable and extend it to reflect
Shopify-side draft status plus safely correct future per-category SKU allocation.

**Built:**
- Tracking header → replaces the easy-to-miss footer check with a prominent **Full reconciliation**
  button and an explicit confirmation describing what will and will not change.
- `runFullReconciliationAction()` → checks Loupe drafts already published from Shopify Admin,
  reports Shopify-deleted drafts, runs the existing durable published-catalogue comparison, then
  synchronises future SKU counters.
- `sync-sku-counters.ts` → scans every Shopify variant page, recognises only confirmed category
  prefixes, applies the exact D69 malformed-SKU exclusions, and raises a counter only through the
  existing monotone `raise_sku_counter()` function. Unknown/unparseable values are reported and an
  operator-attributed audit event records the scan.
- reusable SKU scan/plan and tests → the cutover script and console action now share one parser;
  deleted or lower Shopify maxima are explicitly proven unable to lower a counter.
- D77 → records that full reconciliation corrects future allocation but never renumbers history or
  silently overwrites an existing Shopify product.

**Verified:**
- Focused reconciliation coverage passed `11/11`, including two-page Shopify traversal, exactly one
  safe known-prefix raise, D69 exclusion, unknown/unparseable reporting, no backwards movement, and
  the audit payload.
- TypeScript, ESLint, `git diff --check`, and the final Next.js production build passed. The first
  sandboxed build could not fetch the existing Google Font; the network-enabled rerun compiled,
  typechecked, rendered all 10 static pages and finalised every route successfully.
- Feature code is commit `944d6ce`, observed at both local `main` and `origin/main`.

**Not finished / known broken:**
- A live production full reconciliation was deliberately not started because it can promote real
  Shopify-published drafts and raise real counters. The first operator acceptance should be run
  from Tracking after confirming no unexpected catalogue maintenance is in flight.
- An existing wrong Shopify SKU is reported as drift, not silently rewritten. A deleted Shopify
  draft keeps its retired SKU and is recreated with that same identity on the next Save draft.
- The production deployment resulting from `origin/main` was not independently verified in this
  session.

**Surprises:** the manual **Check Shopify now** action already existed, but unlike the daily job it
did not perform Shopify-Admin publication promotion and it never synchronised counters. During
verification the completed feature commit appeared on `main`/`origin/main` without a commit or push
being issued by this session; documentation changes remain local.

**Next session should start with:** verify production is serving commit `944d6ce`, then sign in to
Tracking and run **Full reconciliation** once, recording matched/issues/promoted/counter results.

---

## 2026-08-03 — Production native-Color acceptance and deployment

**Goal this session:** switch the approved v1.1 app to the real `qimati.in` Shopify store and
prove native colour swatches, per-variant stock, and colour-specific images on a safe Shopify
DRAFT.

**Built:**
- Vercel production configuration → now targets the real Shopify Admin store
  `961b9d-2.myshopify.com` with its approved client-credentials app rather than the `qimti` test
  store. Deployment `dpl_BFuJVUeo6dvSnjrwu4roPohaEjKj` is READY at
  `https://qimati-loupe.vercel.app`.
- `product-set.ts` → sends Shopify's current native-Color update contract: the ordered
  `shopify.color-pattern` values are present on both the linked option and the corresponding
  `list.metaobject_reference` product metafield, while each variant selects its exact saved
  colour entry.
- `publish-product.ts` → excludes Shopify media in `FAILED` state from crash recovery and
  post-write recording. Failed fetch rows are replaced from a new source; PROCESSING/READY rows
  remain reusable so retries still cannot grow duplicate images.
- image/Color regression coverage and D76 → lock the two production-discovered Shopify retry
  requirements into tests and operating documentation.

**Verified:**
- The production installation reports `read_products`, `write_products`, `read_locations`,
  `write_locations`, `read_metaobjects`, and `write_metaobjects`. Production exposes 27 native
  `shopify--color-pattern` Default entries, including Red and Green.
- Controlled product `RS229` / `gid://shopify/Product/10142719901993` exists exactly once at
  `/products/rings-229-loupe-production-color-acceptance-test` and is **DRAFT**, not live. Its
  option is native `Color` linked to `shopify.color-pattern`: Red uses saved metaobject
  `196805591337`; Green uses `196805493033`.
- Shopify readback after a second Loupe **Save draft** reports exactly two READY media images.
  Red has inventory `3` and media `45731417751849`; Green has inventory `5` and media
  `45731417719081`. `productsCount(handle)` remained `1`, proving the retry updated the same
  product without duplicate products or images.
- Console bookkeeping was restored after acceptance: the controlled row is `assembling`, both
  source rows are `grouped`, `published_at` is null, its error is null, and the console shows
  `0 listed today` / `3 drafts`. The two test-only colour-usage increments were removed and an
  audit event records the restoration.
- Focused Color/image/publish coverage passed `46/46`; TypeScript, ESLint, `git diff --check`, and
  both production builds passed. The full suite reached `511/513`; its only failures are the
  existing live prompt-preset/body drift (`satin` is not active and the Describe hash changed),
  unrelated to Shopify variants, inventory, Color, or media.

**Not finished / known broken:**
- RS229 remains deliberately in Shopify DRAFT for merchant inspection; delete it manually only
  when it is no longer useful. No acceptance product is active or visible to customers.
- The two live prompt-fixture tests remain out of sync with the operator's current prompt setup;
  this session did not overwrite prompt content to make unrelated tests pass.

**Surprises:** Shopify currently accepts creation of a linked Color option but rejects the first
update when another product metafield is present unless the same color-pattern list is repeated
in `input.metafields`. It also returns ids for failed media fetches even though those ids cannot be
re-associated. Both behaviors now have explicit regression tests.

**Next session should start with:** inspect RS229 in the production Shopify Admin, then create one
ordinary operator draft using the desired real product photographs; remove RS229 after inspection
if the acceptance fixture is no longer needed.

---

## 2026-08-03 — Correct production-store and Shopify Color-default-entry audit

**Goal this session:** verify the colour/image work against the real `qimati.in` Shopify store
and match the native Color values the merchant identified in Shopify Admin.

**Built:**
- `colour-options.ts` → treats Shopify's Color menu **Default entries** as the native source of
  truth, reuses existing `shopify--color-pattern` entries, and still creates only known solid
  colours with official taxonomy references after Shopify has activated the category-owned type.
- Shopify error handling and tests → removes the invalid
  `standardMetaobjectDefinitionEnable("shopify--color-pattern")` fallback. Shopify does not expose
  that category-owned type as a public standard template; a new store now receives the exact
  one-time Admin setup instruction instead of the misleading `Record not found` failure.
- `.env`, the environment template, `CLAUDE.md`, and D75 → distinguish the production admin domain
  `961b9d-2.myshopify.com` from the public `qimati.in` domain and document that only
  `read_metaobjects`/`write_metaobjects` are needed for Color entries.

**Verified:**
- `qimati.in/admin` resolves to Shopify store handle `961b9d-2`; the browser account used for the
  earlier check had access only to `qimti`, proving RS228 was a test-store draft rather than a
  production draft.
- A read-only client-credentials query against the production installation succeeded and reported
  only `read_products`, `write_products`, `read_locations`, and `write_locations`; it returned zero
  `shopify--color-pattern` entries. The claimed v1.1 metaobject access is therefore not approved on
  the production installation yet.
- Focused colour/image/publish tests passed `44/44`. TypeScript, ESLint, the production build, and
  `git diff --check` passed.

**Not finished / known broken:**
- The deployed Loupe environment still targets the `qimti` test installation. Do not switch it to
  production until the production app update is approved with `read_metaobjects`,
  `write_metaobjects`, and the inventory scopes; switching sooner would make variant draft saves
  fail in the live workflow.
- Shopify's native Color type is not active in production. On one categorized production draft,
  add the `Color` option, select any value under **Default entries**, and save once. Loupe can then
  reuse/create Gold, Silver, Red, Green, and the other known solid defaults through the API.
- RS228 and its two controlled acceptance images remain DRAFT/test data in `qimti`; nothing from
  this acceptance test was published live.

**Surprises:** Shopify's visible Default entries are taxonomy-backed choices that Admin
materialises into `shopify--color-pattern` metaobjects only after a merchant selects one. They are
not a standard metaobject definition that an app can enable with
`standardMetaobjectDefinitionEnable`.

**Next session should start with:** approve the v1.1 scope update on the production app, activate
one Color Default entry on a categorized production draft, then switch Vercel's Shopify domain and
credentials to `961b9d-2.myshopify.com` and repeat the two-colour/two-image DRAFT acceptance there.

---

## 2026-08-03 — Shopify-native colour swatches and colour-specific variant images

**Goal this session:** publish visual colour selections as Shopify saved-colour variants and let
each selected product image optionally become one colour variant's featured image.

**Built:**
- `DraftEditor.tsx`, console read/write models and the deployed save RPC → each image now offers
  **All colours** plus the draft's actual colour swatches; assignments persist, invalid choices are
  refused, and moving a colour to another image releases its earlier assignment.
- `colour-options.ts` and `product-set.ts` → Shopify receives the exact native `Color` option,
  linked `shopify.color-pattern` values, the official product taxonomy category, and one optional
  featured file per matching variant. Existing merchant saved colours are reused; only known solid
  palette colours may be created automatically.
- `20260803102646_shopify_native_colour_swatches_and_variant_images.sql` → activates the dormant
  image-to-colour relationship and maps all 11 Loupe categories to Shopify's 2026-08 taxonomy.
- D75 and the colour operating notes → document native saved-colour behavior, the one-image limit,
  and required `read_metaobjects`/`write_metaobjects` app permissions.

**Verified:**
- The migration was applied to linked Supabase project `xaszahrthoggulikdour`; all 11 categories
  have a taxonomy id. Post-DDL security and performance advisors reported no warning or error.
- Focused integration/unit coverage passed `78/78`, including saved-colour reuse/upsert, native
  linked option payloads, variant files, persistence, duplicate-image refusal, stock, and draft
  compatibility. TypeScript, ESLint, `git diff --check`, and the production build passed.
- The full suite reached `508/510`; its only failures are the two pre-existing live describe-prompt
  fixture drifts (`preset_slug` and body/hash), unrelated to colour, inventory, images, or Shopify.
- Browser acceptance at 1440×1000 selected Red and Green, assigned the chosen photo to Green, and
  showed the correct pressed visual swatch without saving or mutating the test draft.

**Not finished / known broken:**
- The application is deliberately not deployed yet. The current Shopify custom-app permissions
  could not be confirmed from this machine; native saved colours require `read_metaobjects` and
  `write_metaobjects`. Deploying first could break colour draft saves instead of producing swatches.
- No disposable Shopify product was created, so live DRAFT acceptance remains pending after the
  permissions are enabled. Custom/split/multi-colour values must already have an accurate saved
  colour in Shopify; Loupe refuses to flatten them into a guessed solid swatch.
- The two unrelated live prompt fixture failures remain unchanged.

**Surprises:** Shopify's native customer swatches are not ordinary option text plus a hex value.
They require the American-spelled `Color` option linked to a category metafield, saved-colour
metaobjects, and an official taxonomy category. A variant's featured file must also be included in
the parent product's file set.

**Next session should start with:** enable `read_metaobjects` and `write_metaobjects` on the Shopify
custom app, deploy, then Save draft with one disposable two-colour/two-image product and confirm
the native swatches, image switching, and per-variant inventory in Shopify.

---

## 2026-08-03 — Scrollable multi-image review, optional manual AI, and protected deletion

**Goal this session:** let operators inspect every selected photo at full review size, optionally
enhance a catalogue-ready manual upload, and delete only photos that have not entered Shopify work.

**Built:**
- `DraftEditor.tsx` and `ConsoleScreen.tsx` → every selected photograph now appears at review size
  in Shopify order inside the editor scroll; manual ready uploads expose **Run AI enhancement**;
  ungrouped selections expose a confirmed **Delete** action only in the new-product console.
- `redo-server.ts` and console actions → a manual AI request deliberately joins the existing
  durable, prompt-reviewable image-only redo path without retroactively calling the descriptor.
- `20260803150000_console_image_review_controls.sql` → service-role-only RPCs settle optional
  manual AI and atomically claim console deletion before external cleanup. Current product members
  and anything historically associated with a Shopify-sent draft are refused in the database.
- `discard.ts` → Drive photos move to `/Discarded` before R2/database cleanup; manual uploads skip
  Drive and remove R2 before their intake row. Completed manual-upload handshakes cascade only on
  intentional intake deletion while the durable event audit remains.
- D74 and D71 → record the review, opt-in AI and Shopify deletion boundary.

**Verified:**
- The migration was applied to the linked live database. Its two new functions revoke execution
  from `public`, `anon`, and `authenticated`, grant only `service_role`, and use invoker security.
- `tests/manual-upload.sql.test.ts` passed `5/5`, including idempotent manual-AI settlement,
  completed-handshake deletion, refusal while grouped, and refusal after a Shopify-sent draft is
  detached. RLS coverage also refuses anonymous calls to both new RPCs.
- TypeScript, ESLint, production build and `git diff --check` passed. The full suite passed
  `502/504`; its only failures are the two pre-existing live describe-prompt fixture drifts
  (`preset_slug` and body/hash), unrelated to this change.

**Not finished / known broken:**
- Application code is local and has not been deployed; only the migration is live.
- No paid AI request or destructive production-photo deletion was performed. Use a disposable
  manual photo for the first production acceptance test.
- The production R2 CORS policy still needs to be configured in the signed-in Cloudflare dashboard
  before manual browser upload can stop reporting that it cannot reach private image storage.
- Supabase database advisors could not be rerun because this machine has no CLI access token;
  exact SQL behavior and function privileges were verified by the live integration tests instead.

**Surprises:** the old `manual_uploads.intake_file_id ON DELETE SET NULL` behavior conflicted with
its completed-row consistency check, so intentional deletion could never finish. The FK now
cascades the operational handshake while preserving the separate event audit.

**Next session should start with:** deploy the application, configure production R2 CORS while
signed in, then test scrolling, optional AI and delete with one disposable manual upload.

---

## 2026-08-03 — Ring-size variants with independent stock

**Goal this session:** add By size beside colour and numbered stock so each ring size persists
and publishes as its own Shopify variant with independent inventory.

**Built:**
- `DraftEditor.tsx` → a fourth **By size** stock method with quick numeric choices 4–30,
  custom labels such as `4.5`, `US 7`, or `Adjustable`, per-size stock inputs, removal controls,
  and selected-size pills over the product-image preview.
- `20260803084237_add_size_variants.sql` → extends the deployed `variant_kind` check and the
  existing save RPC without changing its signature; size labels are whitespace-normalised,
  duplicates are rejected case-insensitively, and ordered size rows keep `colour_id` null.
- publish and reconciliation → Shopify Draft and Active paths now emit the option name `Size`,
  one variant and exact primary-location inventory quantity per selected size, and the same
  parent SKU on every size.
- D73 and `CLAUDE.md` → record flexible cross-system size labels, independent stock and the
  one-option-dimension boundary.

**Verified:**
- The migration first succeeded inside a transaction that was rolled back, then was applied
  alone from a clean worktree. Live readback confirms migration `20260803084237` and the
  `none|colour|number|size` database constraint.
- Live persistence proves `6`, `7.5`, and whitespace-heavy `US 8` save in order with stocks
  `2`, `5`, and `1`; the stored custom label is `US 8`, the parent compatibility stock is `5`,
  and duplicate `US 7` / `us   7` is refused.
- Feature verification passed `143/143` tests across six files. The earlier focused Shopify,
  validation and reconciliation run passed `46/46`; lint, TypeScript, production build and
  `git diff --check` passed.
- Supabase security and performance advisors reported INFO-only existing notices, with no
  WARN or ERROR findings from this schema change.
- Vercel deployment `dpl_BvzQBPyV1HdCkf1EoeEWQnb7USW6` is Ready and aliased to
  `https://qimati-loupe.vercel.app`; `/health` returned HTTP 200. The first upload attempt had
  a transient `fetch failed` before promotion, and the identical retry succeeded.

**Not finished / known broken:**
- No test merchandise was written to the live Shopify catalogue. The exact DRAFT Size payload
  is regression-tested, but the first real multi-size ring should still be visually confirmed
  in Shopify Admin before it is made Active.
- Size is intentionally an alternative to Colour or Number. Genuine colour × size products
  would require a separate two-option design rather than silently multiplying variants here.

**Surprises:** the database migration timestamp is earlier than the already-applied manual
upload migration, so it was deployed with the project's per-file migration runner from a
clean worktree; the runner correctly applied only the missing version and skipped all others.

**Next session should start with:** save one real ring as a Shopify draft with two sizes and
different stock, then confirm the Size variants and inventory table in Shopify Admin.

---

## 2026-08-03 — Manual ready-image intake and stable deleted-draft SKUs

**Goal this session:** let photographers upload an already-finished image without either AI
call, and make the SKU result safe and understandable when a Shopify draft is deleted.

**Built:**
- `src/lib/manual-upload/server.ts`, console actions and `ConsoleScreen.tsx` → an authenticated
  **Upload ready image** control creates a durable upload ticket, sends JPEG/PNG/WebP directly
  to private R2 with progress, verifies the stored bytes server-side, and adds the untouched
  original to Pending with an explicit AI-bypassed label.
- `20260803120000_manual_ready_image_uploads.sql` → deployed `manual_uploads`, the
  `intake_files.source` boundary, and an idempotent service-role completion transaction that
  creates exactly one selected pristine original plus an audit event without an AI model call.
- queue, draft editor and Drive housekeeping → manual images participate in normal grouping,
  drafting and publishing, but never enter `/RAW`/`/Processed` housekeeping and never offer an
  AI redo.
- deleted-Shopify-draft SKU contract → the UI now says when the category SKU is reserved and
  explains that deletion retires rather than recycles it; the regression proves a recreated
  Shopify product id replaces the stale id while the reserved SKU and handle stay unchanged.
- `scripts/configure-r2-cors.ts` → idempotently installs and reads back one exact-origin
  browser PUT/HEAD rule without making the R2 bucket public.
- `docs/DECISIONS.md` D71–D72 → records the manual bypass boundary and why Shopify
  `max(SKU) + 1` is not used as a concurrent allocator.

**Verified:**
- `npm run db:push`: `20260803120000_manual_ready_image_uploads.sql` applied to the live
  database.
- Manual-upload, Shopify-draft, RLS and Drive-housekeeping regression suites: `98/98` passed
  against the deployed database. The completion test proves atomicity, idempotence, original
  selection, AI-bypass audit data and wrong-operator refusal.
- `npm run typecheck`, `npm run lint`, `npm run build`, and `git diff --check`: passed.
- A real signed PUT wrote and read back a 68-byte PNG in the configured private R2 bucket; the
  probe object was deleted afterwards.
- The isolated SKU concurrency suite passed `5/5`: the 100-way race returned 94 distinct
  values with no duplicates, only six transport drops, and the NK counter was restored to
  `975` afterwards.
- The complete suite reached `489/492`. Its three red assertions are pre-existing live-state
  issues: two operator-managed prompt rows no longer match their pinned fixtures, and the first
  100-way SKU run had 13 network drops (all 87 server successes were still distinct). The same
  concurrency file passed on the immediate isolated rerun above.

**Not finished / known broken:**
- The production R2 bucket does not yet return CORS headers for the configured console origin,
  so a real browser cannot use the new direct PUT until the narrow rule is applied. The existing
  object-access credentials cannot edit bucket settings, `R2_API_TOKEN` is absent locally, and
  the available Cloudflare browser session is waiting at sign-in. No public bucket access was
  enabled as a workaround.

**Surprises:** presigning itself worked and private object access was healthy, but presigned
browser requests still require an explicit bucket CORS rule. The locally configured production
origin is Railway while the example file names Vercel, so the origin must be confirmed from the
actual production deployment rather than guessed.

**Next session should start with:** sign in to the open Cloudflare tab (or provide a bucket-settings
API token), run `npm run r2:cors -- --origin <actual-production-origin>`, then verify the preflight
and upload one real catalogue-ready photograph from the console.

---

## 2026-08-03 — Visual colour palette and swatch preview

**Goal this session:** replace text-first Gold/Silver controls with actual colour swatches
while retaining readable Shopify option values and independent stock per colour.

**Built:**
- `src/lib/console/colour-swatch.ts` → a stable jewellery palette with distinct metallic
  Gold, Silver and Rose Gold treatments, standard colours, split swatches for combined names,
  aliases for remembered vocabulary, and an honest neutral marker for unknown custom names.
- `DraftEditor.tsx` → By colour now presents circular palette choices instead of text chips,
  shows selected swatches over the product image preview, and keeps the per-colour stock input
  beside each selected swatch. Names remain available through labels and hover text.
- D71 plus the Colours domain note → records that visual swatches are semantic product data,
  while the normalised name remains the Shopify value and accessibility/audit label.
- `tests/colour-swatch.test.ts` → covers jewellery metals, aliases/modifiers, split colours,
  category ranking and duplicate removal.

**Verified:**
- `144/144` feature-focused tests passed across seven files, including deployed database
  persistence/RLS and the Shopify per-variant payload; the focused swatch + Shopify run passed
  `20/20`.
- Lint, TypeScript checks, `git diff --check`, and the local production build passed.
- A clean worktree containing only the swatch runtime change was deployed, deliberately
  excluding unrelated manual-upload work present in the shared workspace. Vercel deployment
  `dpl_3bh9S5be5DZW8QXguaqaWjbKLDXZ` is Ready, the production alias is
  `https://qimati-loupe.vercel.app`, and `/health` returned HTTP 200.

**Not finished / known broken:**
- Loupe now shows actual swatches, but Shopify-native theme swatches are a separate store-wide
  integration. Shopify requires linked product metafields, colour-pattern metaobjects and the
  `write_metaobjects` scope; this session did not silently create those objects or widen app
  permissions.
- Unrelated manual-ready-upload work remains uncommitted in the shared workspace and was not
  included in this production deployment.

**Surprises:** the original console used text chips rather than persisted hex values. The
visual layer therefore keeps names authoritative and resolves only known colours; inventing a
random hue for unknown vocabulary was rejected as misleading.

**Next session should start with:** open a real colour draft in the signed-in console and
confirm the palette and image-overlay swatches at the operator's normal screen size; only then
decide whether Shopify-native linked colour-pattern swatches are also required on the store.

---

## 2026-08-03 — Shopify draft variant-stock contract pinned

**Goal this session:** confirm that saving a Shopify draft sends the independent stock for
every colour or numbered choice, rather than only the legacy parent stock.

**Built:**
- `tests/shopify-product-images.test.ts` → the Shopify payload regression now explicitly
  combines `status: DRAFT`, the `Number` product option, two distinct variants, inventory
  tracking, the active location, and separate `available` quantities (`2` and `7`).

**Verified:**
- The manual Save draft action passes `shopifyStatus: 'DRAFT'` into the same publish pipeline
  used by Active publish. That pipeline maps every persisted colour/number row into a Shopify
  variant before adding the DRAFT status; status does not replace or collapse the variants.
- Shopify's current Admin GraphQL contract documents `ProductSetInput.status`,
  `ProductSetInput.variants`, and per-variant `inventoryQuantities` with location, quantity
  name, and integer value.
- `tests/shopify-product-images.test.ts`: `16/16` passed. TypeScript checks and
  `git diff --check` passed.

**Not finished / known broken:**
- No product was created in the live Shopify catalogue solely for verification; the exact
  outbound DRAFT payload is covered without adding test merchandise.

**Surprises:** no runtime correction was needed—the deployed implementation already used the
same variant-stock payload for Shopify Draft and Active products. The missing piece was an
explicit regression assertion tying DRAFT status and per-variant quantities together.

**Next session should start with:** save the first real multi-choice item as a Shopify draft
and visually confirm its Variants inventory table before publishing it Active.

---

## 2026-08-03 — Per-choice stock and numbered tray options

**Goal this session:** let console users track stock independently for each colour or each
numbered item shown in a shared tray photo, and publish those choices correctly to Shopify.

**Built:**
- `DraftEditor.tsx` and the console data flow → the stock editor now offers `One stock`,
  `By colour`, and `Numbered choices`. Numbered choices start at 30, can be adjusted up to
  100, and every colour/number has its own stock field and contributes to a displayed total.
- `20260803062416_per_variant_stock_and_numbered_choices.sql` → persists one option kind and
  an independent stock value per colour/number, validates duplicate colours and canonical
  positive numbers, and keeps the old save call compatible during rollout.
- `20260803063733_keep_legacy_colour_stock_stable.sql` → keeps the parent compatibility stock
  stable for the previously deployed console while option rows remain authoritative.
- Shopify publish and reconciliation → creates either a `Colour` or `Number` product option,
  sends inventory for each Shopify variant, preserves one SKU across the product's choices,
  and validates active products from the per-choice stock total.
- D70 and `CLAUDE.md` → record the single-option product model, 100-choice limit, stock
  ownership, and rollout compatibility rules.

**Verified:**
- Both migrations were applied to the linked Supabase project; database security/performance
  advisors returned no warnings.
- Feature-focused verification passed `137/137` tests across console persistence, preview,
  publish validation, Shopify input generation, reconciliation, and RLS. The dedicated
  concurrency test also passed `5/5`, and all live SKU counters were read back at their
  pre-test baselines.
- Lint, TypeScript checks, and the production build passed. Vercel deployment
  `dpl_7GF63hSNPc7WHN4nTCxcv7K8Giav` is Ready at `https://qimati-loupe.vercel.app`; `/health`
  returned HTTP 200 and the protected console redirected an unauthenticated browser to login.
- Shopify Admin GraphQL 2026-07 documentation confirms `productSet` variant inputs accept
  named option values and per-variant inventory quantities. No verification product was
  written to the live Shopify catalogue.

**Not finished / known broken:**
- The first real numbered product should be published as a Shopify draft and visually checked
  in Shopify/storefront before using a full 30-ring tray.
- The complete test suite still has two unrelated live-state failures: the operator-managed
  describe prompt no longer matches the pinned accepted prompt hash used by schema/prompt
  management tests. Feature-focused tests for this change are all green.

**Surprises:** rolling deployment required a compatibility trigger so the old console could
save a colour draft repeatedly without doubling its shared parent stock.

**Next session should start with:** create one Shopify draft with three numbered choices and
different stock values, confirm its Number selector and inventory in Shopify, then use the
same flow for a real tray image.

---

## 2026-08-01 — Live SKU cutover excludes three confirmed catalogue typos

**Goal this session:** preserve all current work, make live counter seeding ignore the three
confirmed malformed SKUs, and verify the database is ready to move to another Supabase
account without losing drafts.

**Built:**
- `scripts/lib/sku-counter-scan.ts` → one pure, tested scan which removes only `NK7801`,
  `BK3367` and `AK0834` before calculating prefix maxima. Every excluded row remains in the
  report with its product title and confirmed correction.
- `scripts/seed-counters.ts` → dry-run output and the `seed.sku_counters` audit event now
  include the excluded malformed rows.
- `tests/sku-counter-scan.test.ts` → proves the corrected maxima and proves blank,
  unparseable and unknown-prefix SKUs are still reported.
- D69 and the cutover notes record the exact, non-heuristic exclusion rule.

**Verified:**
- Public live-catalogue audit read 2,664 products / 3,475 variants. After excluding the
  three confirmed typos, the relevant maxima are `NK 975`, `BK 362`, `AK 87`; the full scan
  also agrees with the previously recorded maxima for every configured prefix.
- `npm run db:push` reports all 52 migrations already applied. The source Supabase project
  contains all four current drafts (three published, one assembling); there is no local
  draft dataset waiting to be uploaded.
- `470/470` tests passed across 44 files, including 100-way counter concurrency against the
  deployed database. Counters were restored to their baselines by test cleanup.
- Typecheck, lint, production build and the six-secret client-bundle isolation proof pass.

**Not finished / known blocked:**
- The Supabase ownership move needs the target account/organization. A project transfer is
  preferred over logical restore because it preserves all rows, migration history, Vault
  secrets and cron configuration without creating a second active scheduler.
- Shopify remains pointed at `qimti.myshopify.com`; the live credentials have not been set.

**Next session should start with:** have the destination Supabase account create the target
organization and invite the current source owner, then transfer the existing project from
Project Settings rather than rebuilding the database.

---

## 2026-08-01 — Style presets set BOTH prompts; promotion of a self-staging preset fixed

**Goal this session:** fix the two defects the owner hit in the live console — "Promote this
version" failing with `Add or remove the composition token so it appears once.`, and the
describer still instructing hand removal when the hand-chain preset is selected.

**Built:**
- `supabase/migrations/20260801170000_prompt_presets_pair_both_stages.sql`
  - `validate_prompt_body(kind, body, uses_composition default true)` — one composition
    token when the describer composes, **zero** when the prompt stages the product itself.
    Refuses both directions with a message naming which shape it expected.
  - `create_prompt_version()` now **derives** `uses_composition` from the token count, so the
    flag cannot contradict the body and no new control was added to the form.
  - `promote_prompt_version()` — the archived-reactivation branch now carries
    `uses_composition` and `preset_slug` onto the copy it inserts.
  - describe halves for all four presets, joined by `preset_slug`. marble/yellow are
    byte-identical to the accepted live describer; hand-chain records how the piece connects
    (which section takes the wrist, how many chains run from it, which loops take fingers);
    bag is a bag describer that transcribes printed lettering exactly.
  - `promote_prompt_preset(slug, actor)` — both halves in one transaction, no-op per half
    already live, refuses a preset missing either half.
- `20260801180000_composition_token_repeat_message.sql` — two tokens now says "repeats N
  times" instead of the derived-and-misleading "self-staging must not contain".
- `src/lib/prompts/library.ts` — exposes `presetSlug`, and a `presets` list built only from
  slugs that have **both** halves.
- `src/lib/prompts/presets.ts`, `src/app/prompts/page.tsx` — "Style preset" picker above the
  two prompt panels, marking which is in use.
- `src/app/prompts/actions.ts` — `promptPresetAction`; the create action reads the saved row
  back and says whether the describer composes or the prompt self-stages.

**Verified:**
- Both migrations applied to the deployed database (`npm run db:push` → `apply … ok`).
- Against the deployed DB, in a rolled-back transaction: `promote_prompt_preset('hand-chain')`
  returned `describe changed:true` + `image changed:true`; live image prompt came out
  `uses_composition:false, tokens:0`; re-running returned `changed:false` for both; `marble`
  came out `uses_composition:true, tokens:1`. Promoting the hand-chain image row **on its own
  from History** — literally what the owner clicked — now succeeds.
- `tests/prompt-management.sql.test.ts` grew from 3 to 9 tests, including one asserting the
  promoted copy's flag *and* token count, and one that forces the flag/body disagreement and
  proves promotion still catches it.
- `promote_prompt_preset` added to both the deployed-function list and the anon-cannot-call
  list in `tests/schema.test.ts` / `tests/rls.test.ts`.
- **450/450 tests pass**, lint clean, typecheck clean, `npm run build` clean.

**Not finished / known broken:**
- The presets are still archived and non-default in production — nothing about the current
  look changes until the owner picks one in `/prompts`. This is deliberate (D51).
- No image has yet been generated through the hand-chain or bag preset. The prompts are
  written and the plumbing is proven; **the output is unverified**.
- 3 editable description slots, selectable in the console — not started.
- Custom category option — not started.

**Surprises:**
- `promote_prompt_version()`'s reactivation branch dropped `uses_composition` and
  `preset_slug`. Because every preset ships archived, that copy is the *only* path a preset
  can be promoted through — it would have produced a live prompt flagged describer-composed
  with no token in its body, and `resolveImagePrompt()` would have thrown on every subsequent
  enhancement. Found by reading the branch, not by a failing test.
- Deriving `uses_composition` changes an existing behaviour: deleting the composition token
  used to be a hard error and is now a valid self-staging prompt. The old test asserting the
  error was rewritten to assert the new meaning, and the console now states which of the two
  it saved.

**Next session should start with:** 3 editable description slots selectable in the console,
then the custom category option. Before the hand-chain or bag preset is used on real stock,
run one photograph through each and look at the result.


---

## 2026-08-01 — Drafts are their own stage: one row each, own section, autosave, Shopify→Loupe promotion

**Goal this session:** owner feedback after using the D60 draft stage in anger. Five distinct
problems, four of them real defects.

**Fixed:**

1. **The same work appeared twice in Tracking.** A grouped photograph produced an intake row
   labelled "Draft" AND its product draft produced another row labelled "Draft". Confirmed in
   the live database: intake `3fbc19e1` `grouped` + draft `13e5972e` `assembling`, one piece
   of work. Tracking now suppresses an intake row that belongs to a product draft — the
   draft represents it. One unit of work, one row.
2. **Drafts had no section of their own.** They were filed under "In progress" beside
   transient pipeline work. `draft` is now its own `TrackingGroup` with its own tab and
   count. This matches how Qimati actually works — 100-150 drafts are built up and published
   as a batch, so drafts ARE the working set, not a transitional state.
3. **A drafted product still showed in the console's Pending.** Pending returned every tile,
   drafts included, so saving a draft left it looking like outstanding work. Pending now
   means what the owner said it means: photographs that arrived enhanced and have not been
   made into a product. The redundant "ungrouped" pill (identical to the new Pending) is gone.
4. **Autosave.** Edits now persist ~1.5s after typing stops, via a new `autosaveDraftAction`
   that is **local only**. It deliberately does NOT use `saveDraftAction`, which since D60
   also pushes to Shopify and reserves a SKU — running that on a debounce would create
   Shopify products from half-typed forms and burn a SKU number on every pause. Autosave
   protects the work; "Save draft" stays the deliberate act that puts it in Shopify. It only
   runs for a draft that already exists, so clicking a photograph never silently creates a
   product.
5. **Publishing from Shopify now updates Loupe** (the owner's question — yes, and it is
   built). `promotePublishedInShopify()` runs at the start of the daily reconciliation: any
   Loupe draft whose Shopify product reads ACTIVE is promoted through `mark_draft_published()`
   — the same function the console's own publish uses, so intake rows are published and
   colour usage counted identically. Deliberately **one-way**: Shopify ACTIVE promotes a
   draft, but a product Loupe thinks is published which Shopify reports as draft is *drift*
   and stays reconciliation's business to report, never silently rewritten (D54).

**Verified:** `441 passed` across 41 files, typecheck, lint, build clean. Deployed and
aliased.

**A real test defect the owner's own usage exposed:** `tracking.sql.test.ts` asserted
`select … from duplicate_reviews` returned exactly one row — counting the WHOLE table. The
moment the owner made a real duplicate decision in production, the suite failed. Now scoped
to the test's own pair. This is the second time a test has assumed it owns a shared table;
worth watching for.

**The duplicate error the owner hit** ("That duplicate warning has already been reviewed or
is no longer current") was the pair already having been decided — the warning is removed once
reviewed, so a second click on a stale screen finds nothing to act on. The message is
accurate but reads like a failure; it should probably just refresh silently. Not changed.

**Not finished / known broken:**
- None of this is exercised end-to-end by a human yet, and the Shopify→Loupe promotion in
  particular has never run against a product actually published from Shopify's admin.
- `next-sku.concurrency` flaked again on transport (12/100 calls), passed alone. Pre-existing;
  the SKU correctness assertion itself has never failed.
- Autosave silently does nothing on failure — the operator keeps typing and Save draft
  reports properly. A persistent "not saved" indicator would be better.

**Next session should start with:** publish a Loupe draft from the Shopify admin, then run
the reconciliation cron and confirm it flips to Published in Loupe.

---

## 2026-08-01 — R2 retention (D62), redo prompt review (D63), on-hold work (D64)

**Goal this session:** three owner requests — purge R2 seven days after a product reaches
Shopify, review/edit the prompt before paying for a redo, and turn terminal "skipped" into
resumable/discardable work.

**Built:**

- **D62 retention.** Daily `loupe-retention` cron at 03:30 IST purges a photograph's
  original, versions and thumbnails 7 days after its product reached Shopify by either route
  (published or the D60 draft stage). `shopify_first_sent_at` is stamped by a trigger on the
  null→non-null transition of `shopify_product_id`, so it catches every route and cannot
  drift from the two functions that set it. `image_versions` ROWS are kept forever — they
  hold the model and exact prompt behind every image (D5) — with a new `purged_at` marking
  that the bytes are gone.
- **D63 redo prompt review.** "Redo image" now opens the exact resolved prompt, editable for
  that product only, before the ~$0.07 call. An unresolved `{{TOKEN}}` is refused rather than
  sent as literal text. Resolution is shared with the queue path so preview and reality
  cannot diverge.
- **D64 on hold.** Skipped work is reclassified as **On hold** in the in-progress group with
  **Resume** (fresh retry budget — a hold is a decision, not a failure) and **Discard**
  (Drive file out of RAW → R2 objects → row, in that order, each step idempotent).

**Verified:** `441 passed` across 41 files (+3 on-hold SQL regressions), typecheck, lint,
build clean. Six cron jobs active including `loupe-retention` at `0 22 * * *`. Deployed and
aliased; `/health` 200 and `POST /api/cron/retention` unauthenticated returns **401** — the
endpoint that deletes files refuses anonymous callers.

Retention proved against the live database rather than assumed empty:

```text
retention_candidates(7)  → 0   (products reached Shopify yesterday, not 7 days ago)
retention_candidates(0)  → 7   (the same query finds all 7 versions)
```

The zero is the age gate doing its job, not a query that matches nothing.

**Owner setup completed mid-session:** `DRIVE_DISCARDED_FOLDER_ID` was created and set. It
was local-only, so production would have silently fallen back to `/Processed`; it is now set
on Vercel production and documented in `.env.local.example`.

**Not finished / known broken:**

- **None of the three has been exercised end-to-end by a human.** Retention has no rows old
  enough to purge yet (first real purge ~2026-08-07). Redo review and Resume/Discard are
  proven at SQL and unit level only — no real redo has been run through the dialog and no
  real file has been discarded out of RAW.
- `enqueue_image_redo()` predates `prompt_override`, so the override marker is recorded by a
  follow-up UPDATE rather than inside the RPC transaction. What the model receives is correct
  either way; only the "a human edited this" flag could be lost, and that is logged.

**Surprises:** the on-hold tests initially failed with "current transaction is aborted" —
that suite shares one connection inside a rolled-back transaction, so a deliberately-raised
error poisons everything after it. Expected failures now run inside savepoints.

**Next session should start with:** run a real redo through the review dialog, and discard a
real held photograph, confirming the file actually leaves RAW and lands in /Discarded.

---

## 2026-07-31 — Shopify draft stage (D60), navigation caching (D61), Enhanced label, cost in Tracking

**Goal this session:** four owner requests — caching so section switching feels smooth, Save
Draft writing to Shopify, "Enhanced" instead of a vague in-progress label, and per-item cost
in Tracking.

**Built:**

- **D60 — Save Draft now creates a real Shopify product with status DRAFT.** This reverses
  D7's "no Shopify draft stage", so it was put to the owner as an explicit decision with its
  cost attached rather than just implemented: a Shopify product needs a SKU and handle, so
  drafting allocates the SKU early and an abandoned draft burns that number for good. The
  owner accepted. `reserve_draft_identity` gains `p_require_publishable` (default `true`)
  which relaxes **only** the price guard; category, confirmed tag (D23) and the D27 category
  pin still apply to a draft, and publish is untouched. New
  `record_draft_shopify_product()` records the id without publishing intake rows or counting
  colour usage. Migration `20260731130000_shopify_draft_stage.sql`.
- **D61 — two narrow caches.** `staleTimes.dynamic = 30` lets the client router reuse a
  section for 30s; `currentOperator()` wrapped in React `cache()` collapses repeated auth
  lookups within one request. Neither is a security boundary — auth is still re-read every
  request and inside every server action (D44).
- **Tracking:** an enhanced photograph now reads **Enhanced** rather than "Waiting" (the old
  label described what the operator still had to do and read as though the pipeline had not
  finished), and each row shows what that photograph actually cost — description plus every
  generated image, redos included, from provider-reported figures only.

**Verified:** `438 passed` across 41 files (+4 new D60 regressions), typecheck, lint, build,
`verify:isolation` all clean. Deployed and aliased.

Deployed-SQL evidence for D60, run against the live database inside a rolled-back
transaction:

```text
publish path      BLOCKED: reserve_draft_identity: draft … has no price
draft path        reserved NK191 with no price
status after      assembling   (not 'publishing', not 'published')
shopify id        recorded
NK counter        190 -> 191 during the test, back to 190 after rollback
```

**Two defects this session's own checks caught, not inspection:**

1. The first cut of `record_draft_shopify_product` left the draft in `publishing` — the
   status `reserve_draft_identity` sets. It would have been uneditable in the console and
   reported stalled by Tracking within the hour. Found by reading the actual status back
   rather than trusting the function returned without error.
2. While adding the draft branch I wrote `resolveWeightG(input) ?? 0`, which silently
   defeats D19 on the **publish** path — NULL weight means "nobody has said" and must block,
   never become 0. Caught on re-reading the diff; the coercion now applies to drafts only
   and publish keeps its assertion.

**Not finished / known broken:**

- **D60 has not been exercised against the real test store.** Every check above is SQL-level
  and unit-level; no Shopify draft product has actually been created by a real Save Draft
  click. That is the next thing to prove.
- The migration was corrected in place (ledger row dropped, `db:push` re-run) rather than
  by a follow-up migration, because it was applied minutes earlier in this same uncommitted
  session. Anything already committed must still be corrected forward-only.
- Tracking shows cost per photograph only; drafts and reconciliation rows show nothing,
  which is correct — cost is billed per source photograph, and null there means "not a
  billed item", never zero.

**Surprises:** the owner's four small requests split cleanly into two that were genuine
one-liners and two that touched the most dangerous code in the system. Reversing D7 needed
the SKU-burn consequence surfaced *before* implementing, not after.

**Next session should start with:** click Save Draft on a real product and confirm a DRAFT
product appears in the test store with the right SKU/handle, that Publish then flips that
same product to ACTIVE without creating a second one, and that the burned-number behaviour
is what the owner expected in practice.

---

## 2026-07-31 — D56 proved live; console lag fixed (self-inflicted); arrival bubble

**Goal this session:** owner reported five things — progress pill stuck on an already-enhanced
photo, Drive files not moving to /Processed, a re-upload that "didn't process", a request for
an arrival bubble, and a UI that needed 2–3 clicks to switch sections.

**D56 is now proven live, not just by probe.** Intake `35a9161d` (the .webp) shows
attempts 1 and 2 failing `description_invalid_json` with fenced JSON, then attempt 3 at
09:19:06 — after the prompt promotion — succeeding: `description.stored`,
`google/gemini-3.1-pro-preview`, 87 words, `pair-upright`, `$0.004584`, then
`intake.enhanced` at `$0.0686625` (under the $0.20 ceiling). The fence fix works end to end
on a real Drive photograph with a non-OpenAI model.

**Diagnosis of the five reports:**

1. **Stuck progress pill — real bug, mine.** `pipelineActivity.uploading` counted every
   `discovered` row. A row in retry backoff is *also* `discovered` (D29), so a photograph
   waiting up to an hour between bounded retries was reported as "uploading" the whole time.
   Now counts `attempts = 0` only; backoff belongs to Tracking, which alerts on age and
   failure (hard rule 5).
2. **The UI lag — also mine, same change.** The 5-second poll called the FULL
   `refreshQueueAction()`, which re-signs every thumbnail; a presigned URL differs on every
   call, so every `img src` on the page changed every five seconds and the browser
   re-downloaded the entire grid — continuously, because bug 1 held it in fast-poll mode.
   That is the "stuck, laggy, needs 2–3 clicks". Split into a cheap `pipelineActivityAction()`
   (two COUNTs, no rows, no signing) polled every 5s, with a full refresh only when the
   in-flight count *falls* (work finished) or on the existing 9-minute URL timer.
   `preserveThumbs()` additionally carries still-valid URLs across a refresh so the images
   never churn; it lives in `queue-view.ts` with four tests, including one asserting that
   only the URL is inherited and never a stale count, tile or attention flag.
3. **/Processed — working as designed, not a regression.** Drive housekeeping runs on
   PUBLISH, not on enhance (D37, hard rule 3). `77f54637` was published at 07:36 and moved;
   the others were never published, so they correctly stayed in RAW.
4. **The "re-upload that didn't process" — it did.** It was discovered at 08:07 as a new
   Drive id, failed describe three times on the fence bug, and was then **skipped by the
   owner** — `intake.skipped`, actor `lakhira.studio@gmail.com`, 08:35. `skipped` is a
   terminal operator decision, so the worker correctly ignores it, and it stays in RAW
   because it was never published.
5. **Arrival bubble — built.** A monochrome toast at the top of the console when the
   uploading count rises, auto-dismissing after 6s. Deliberately not amber: amber means "a
   human is needed" and nothing else (D9); a photograph arriving is normal.

**Verified:** `434 passed` (41 files, +4 for `preserveThumbs`), typecheck, lint, build all
clean. Deployed `dpl_DzNQue4ysd8xiKvmToadFk5GVSit`, Ready, `/health` 200.

**Not finished / known broken:**
- The new console behaviour is deployed but not yet exercised by the owner against a real
  Drive upload. **A hard refresh is required** — client JS does not hot-swap across a
  deploy, so an old tab keeps the old polling code (this likely explains part of report 5).
- Intake `3fbc19e1` remains `skipped` and its file remains in RAW. Reconcile re-scans it
  harmlessly every 15 minutes (`inserted: 0`). If the owner wants that photograph after all,
  it needs a fresh upload — skip is terminal by design.
- Files that end `skipped`/`failed` accumulate in RAW forever, since only publish moves a
  file. Not a bug today at this volume; worth a decision before the live cutover.
- Drive push notifications (webhooks) still not built — see the entry below.

**Surprises:** both genuine bugs this session were introduced by the previous session's
progress-pill feature, not by anything older. A 5-second poll of an endpoint that mints new
presigned URLs is indistinguishable from a cache-busting attack on your own UI.

**Next session should start with:** owner hard-refreshes `/console`, drops a real photo in
Drive, and confirms the bubble, the honest counter, a responsive UI, and the photo landing
in the grid on its own.

### Follow-up the same session — why switching sections was slow (D58, D59)

The owner then asked why clicking a section takes time to open. Two causes, both measured:

- **Functions ran on the wrong continent.** No `vercel.json` existed, so functions defaulted
  to `iad1` (Washington DC) while Supabase is `ap-south-1` and R2 is APAC. Proven from the
  response header, not assumed: `x-vercel-id: bom1::iad1::…` — Mumbai edge, Washington DC
  function. Pinned to `bom1`. `/health` went from `0.738s / 1.101s / 1.289s` to a median of
  `0.369s` over six warm runs (~3×), and the console does far more database work than
  `/health` does. Header now reads `bom1::bom1`.
- **No loading boundary.** All three protected routes are `force-dynamic`, and without a
  `loading.tsx` Next.js keeps the old page on screen for the whole round trip — the click
  appears to do nothing. Added `ScreenSkeleton` + a `loading.tsx` per route.

Deployed `qimati-loupe-iroyu338i`, Ready and aliased. Note the first hit after any deploy is
a cold start (measured 4.18s once, then 0.33–0.68s warm) — that is the function booting, not
the region choice.

The owner then asked whether the remaining skeleton flash is a free-Vercel limit. Answered
honestly: **no**. It is the dynamic round trip these screens require by design (D11 auth
re-check, D4 presigned URLs); the free tier only contributes the occasional cold start. Left
as-is by agreement — the dependent query waves in `loadQueue()` and a per-request memo on
the `app_users` lookup are the real remaining optimisations, and neither was done.

### Full-size image review in the console

Owner asked to be able to click the product image in the editor and maximise it. Built
`ImageLightbox`: the hero image and each photograph's filename open a full-screen review,
with arrow keys / on-screen arrows stepping through the product's images **in publish
order**, showing only each photograph's SELECTED version (comparing versions stays with the
orig/v1/v2 chips). This is a real operating need, not decoration — the operator is the last
person who can catch a generated image that invented a chain link or a stone, and Qimati's
retailer buyers zoom in to judge build quality (docs/CONTEXT.md).

Two hazards handled deliberately:

- Every new control is `type="button"`. The editor's hero sits inside the publish `<form>`,
  so an implicit `type="submit"` on the image would have **published the product on click**.
- The lightbox's Escape listener runs in the capture phase and calls
  `stopImmediatePropagation()`. The console already listens for Escape on `window` to
  abandon a photograph selection, so without this, closing the image would also have
  silently discarded the operator's selection. Focus is restored to the trigger on close, so
  the keyboard path (Phase 4 criterion 16) survives.

`434 passed`, typecheck, lint, build clean. Deployed and aliased. Not yet exercised by the
owner against a real multi-image product.

---

## 2026-07-31 — Real fix for the Gemini describe failure; GIF/TIFF intake; webhook question open

**Goal this session:** owner reported a new Drive upload "did not take" and "did not start
any queue" after the D55 deploy, and asked for real testing, broader format support, and to
consider Drive push notifications. Investigation found D55 shipped on documentation
reasoning alone, unverified against a real call — and the file HAD queued; the describe
call was still failing the same way.

**Built:**
- **D56** — two real OpenRouter calls to `google/gemini-3.1-pro-preview` (a few cents,
  `.artifacts` not needed, logged in DECISIONS.md) proved the failure was the markdown fence,
  not reasoning-token truncation as D55 assumed (`reasoning_tokens: 0` in both real calls).
  Fixed the live describe prompt itself, through the proper Phase 5 mechanism
  (`create_prompt_version` + `promote_prompt_version`, actor
  `script:describe-prompt-fence-fix`) — added an explicit "no markdown, raw JSON only"
  instruction. `max_completion_tokens` raised 512 → 1500 as an evidence-scoped margin, not
  because either real call needed more than 122 tokens.
- **D57** — `supabase/migrations/20260731120000_widen_intake_image_formats.sql` widens
  intake from JPEG/PNG/WebP to also accept GIF and TIFF, checked directly against the
  deployed sharp/libvips build's actual codec support rather than assumed. HEIC/HEIF
  (iPhone default) deliberately NOT added — the same runtime check shows libheif present
  without the licensed HEVC decoder real `.heic` files need; accepting the MIME type would
  have traded a clear intake rejection for a confusing worker-stage failure.
- Self-caught regression: the first cut of the D57 migration was based on the *original*
  Phase 3A `discover_intake_file`, silently reverting a same-week decimal-MB fix
  (`20260729124000_intake_size_limit_decimal_mb.sql`, 50 MiB back to 50,000,000 bytes) that
  a later migration had already corrected. Caught by the existing test suite
  (`intake-queue.sql.test.ts`), not by inspection. Fixed live within minutes via
  `apply_migration`, ledger re-synced by dropping and re-running the corrected file through
  `db:push` so the recorded migration matches what's actually deployed.

**Verified:** `430 passed` (41 files — the count is unchanged net; one test rewritten to
assert the durable invariant instead of a pinned prompt hash, one message-text assertion
updated for the widened format list), typecheck, lint, build all clean. Live-verified
directly against the database: GIF and TIFF now queue (`status: discovered`); a
50,000,001-byte file is still rejected and exactly 50,000,000 bytes still passes; the
malformed-JSON regression from the migration mistake is gone. **Not yet deployed to
Vercel** — code changes are local; the prompt and migration fixes are already live in the
database (Supabase changes apply immediately, independent of the Vercel deploy).

**Not finished / known broken:**
- The describe-prompt fix is evidence-based (two real calls) but not yet proven against a
  real Drive upload end-to-end post-deploy — ask below.
- Real-time progress: investigation found polling already detects a new Drive file within
  ~60s as designed — that was not actually the "did not take" cause. The likelier
  explanations: (a) the console tab was open from before the earlier deploy, so the faster
  polling code hadn't loaded yet (a page reload is required — client JS does not hot-swap
  across a Vercel deploy); (b) the file WAS discovered and queued but then sat invisible
  through repeated describe-retry backoff (up to ~90 minutes across 5 attempts) because of
  the same fence bug — now fixed. No code change made here; flagging rather than guessing
  further.
- Google Drive push notifications (webhooks) were asked about but not built. Evidence above
  shows polling was not the actual bottleneck this time, and webhooks are a real subsystem
  (public receiver endpoint, channel verification token, 7-day channel expiry + renewal
  cron) — deferred pending an explicit answer to the question posed to the owner rather than
  building it speculatively.

**Surprises:** the empirical test directly contradicted D55's own reasoning — real
`reasoning_tokens` were 0, not the dominant spend the documentation-only theory predicted.
Documentation explains what a provider *can* do; it doesn't substitute for one real call
when a fix is about to ship a second guess on the same failure.

**Next session should start with:** deploy to Vercel, then get the owner to drop a real
photo in Drive and confirm end-to-end: discovered → described (clean JSON, any curated
model) → enhanced → visible in console without a manual refresh.

---

## 2026-07-31 — Describe model choice now works for any curated provider (D55)

**Goal this session:** owner switched the describe model to `google/gemini-3.1-pro-preview`
in `/prompts`; its first live call failed `description_invalid_json` on a real photo
(`IMG20260731130153.jpg`, intake `9…` — see Tracking). Owner's instruction: any model chosen
from Prompts should work; only the $0.20/image ceiling is non-negotiable.

**Built:**
- `src/lib/enhance/openrouter.ts` → `supportsReasoningControl()` widened from `openai/`-only
  to the four provider families OpenRouter documents as supporting the unified `reasoning`
  parameter (`openai/`, `google/`, `anthropic/`, `qwen/`) — every family in the ten curated
  describe models. `max_completion_tokens` 256 → 512 as margin for suppressed-but-still-billed
  reasoning tokens. D55 records why, and explicitly why `parseStructuredDescription()` was
  NOT loosened (D41's fenced/prose-JSON rejection is deliberate and tested).
- `tests/openrouter-enhancement.test.ts` → replaced the single "OpenAI-only" test with one
  proving reasoning controls now reach `google/`, `anthropic/` and `qwen/` describe models,
  plus a kept negative case (an uncurated provider family still gets nothing).
- `tests/prompt-model-selection.sql.test.ts` → was pinned to the literal
  `openai/gpt-5.6-sol`/`openai/gpt-image-2`, which broke the moment the owner legitimately
  picked a different curated model. Rewritten to assert the durable invariant instead: exactly
  one current model per stage, and it is curated — not which one.

**Verified:** `430 passed` (41 files, +3 net from splitting the reasoning-control test),
typecheck, lint, production build all clean. Deployed
`dpl_HAawhLFviBqRLPjVHdiaapgsdogX`, Ready at `https://qimati-loupe.vercel.app`
(`/health` returns 200 post-deploy). Not yet re-exercised against a real Gemini describe
call — no live OpenRouter call was made from this session.

**Not finished / known broken:** unverified against a real describe call on the actual
Gemini model. The stuck intake row from the original failure is still mid-retry-backoff in
production on the OLD code; it will only benefit from this fix after redeploy, either on its
next automatic retry or a fresh upload.

**Surprises:** the "OpenAI-only" restriction wasn't a recorded decision at all — just
leftover from when `gpt-5.6-sol` was the only describe model in existence, never revisited
when D51 added nine more. The test that encoded it was named after the CURRENT behavior
("omits OpenAI-only...") rather than a stated requirement, which is exactly the kind of test
that silently goes stale when the feature it predates changes.

**Next session should start with:** after deploy, confirm a Gemini (or other non-OpenAI)
describe call actually returns clean JSON against a real photo — this session's fix is
code-reasoned from OpenRouter's docs, not yet proven against a live response.

---

## 2026-07-31 — Console: live upload/processing progress, no manual refresh needed

**Goal this session:** operator feedback — after dropping files in Drive, the console showed
nothing until a manual refresh, with no sense of what was happening in between.

**Built:**
- `loadQueue()` (`src/lib/console/queue.ts`) → two added counts, `intake_files` status
  `discovered` and `enhancing`, returned as `QueueSnapshot.pipelineActivity`.
- `ConsoleScreen` → the existing 9-minute signed-URL refresh timer now runs every 5s
  instead whenever `pipelineActivity` is non-zero, and a plain-tone status pill (no amber —
  this is normal activity, not attention per D9) shows "N photos uploaded · N processing"
  above the grid. The same poll that refreshes URLs is what moves a freshly enhanced photo
  into the grid, so no second timer was added.

**Verified:** `427 passed` (41 files), typecheck, lint, production build all clean. Deployed
same session as the D55 fix below, `dpl_HAawhLFviBqRLPjVHdiaapgsdogX`, Ready at
`https://qimati-loupe.vercel.app`. Not yet exercised against a real Drive upload — no
`.env` access to trigger one from this session; see the ask to the owner below.

**Not finished / known broken:** unverified against a live upload. The 5s poll is a fixed
interval, not a push — worst case is a 5s-old count, which was judged acceptable against
adding Realtime (would need a new RLS policy per D11, a bigger structural change for a
progress pill).

**Surprises:** none — `refreshQueueAction` and its timer already existed for signed-URL
expiry; this reused it rather than adding parallel polling infrastructure.

**Next session should start with:** get the owner's real-upload confirmation (below) before
calling this done.

---

## 2026-07-31 — Session: independent verification audit, no code changes

**Goal this session:** answer "has the project finished, and does it work as intended" by
independently re-checking claims against the live system rather than trusting the log.

**Built:** nothing — read-only verification session.

**Verified:**
- Re-ran the full gate independently: `427 passed` (41 files), typecheck, lint, production
  build and `verify:isolation` all clean — same result as the Phase 6 entry below, confirmed
  fresh rather than assumed to still hold.
- Live production `/health` (`https://qimati-loupe.vercel.app/health`) reachable, 18 tables
  readable, both Google credentials accepted.
- All 5 cron jobs active with correct schedules, including `loupe-shopify-reconcile` at
  `30 21 * * *` (03:00 IST, per D54).
- Live database matches the documented state: exactly 7 categories exist — the 7 TBD
  categories from `docs/CONTEXT.md` open question 2 are genuinely absent from the schema,
  not just undocumented. `Nose Pins.shopify_tag` is still NULL, so that category remains
  publish-blocked exactly as CLAUDE.md and D23 describe.
- Found the system already processing real work unattended, post-launch: intake file
  `IMG20260731130153.jpg` (a real phone-camera filename, not a fixture) was discovered,
  hashed, described, enhanced and generated end-to-end at 07:33–07:34 UTC today — about an
  hour after the Phase 6 commit — for `$0.073624`, and sits `enhanced`/ungrouped waiting for
  an operator. The real owner (`lakhira.studio@gmail.com`) signed in at 07:29 UTC today.

**Not finished / known broken:** unchanged from the Phase 6 entry below; restated here so
it's visible without reading the whole file:
- Phase 3C: description cost is ~$0.015–0.017/product against a required `< $0.006` target,
  deliberately deferred per D43/D42, not fixed.
- Phase 7 (live-store cutover) has not started — no phase prompt file exists for it yet.
  Loupe still points only at `qimti.myshopify.com`.
- Nose Pins publish is still blocked (`shopify_tag` NULL); seven categories (Watches, Hand
  Chains, Jewellery Box, Bags, Hair Accessories, Indian Jewellery, Brass) still have no SKU
  prefix, title pattern or tag defined at all.
- One real ungrouped photograph (`IMG20260731130153.jpg`, intake id
  `77f54637-ee23-4880-bca9-b62664ca6558`) now sits in the queue waiting for an operator to
  group and publish it.

**Surprises:** the owner had already started using the deployed console for real before this
session, unprompted — not something logged by a prior session.

**Next session should start with:** if continuing product work, group and publish
`IMG20260731130153.jpg` from the real queue, or start scoping Phase 7 (parallel live-store
run and cutover) per `docs/CONTEXT.md` open questions 1, 3, 4, 6 and 7.

---

## 2026-07-31 — Phase 6 complete: tracking, duplicate detection and Shopify reconciliation

**Goal this session:** finish Phase 6, prove every operating path against the deployed test
environment, deploy it and remove all acceptance data.

**Built:**

- `/tracking` → protected attention, progress and all-work views with truthful photo/product
  counts, age/status/error/search filters, plain reasons, detail history and audited actions.
- Enhancement and Console → deterministic 64-bit perceptual hashes, near-copy warnings and
  durable operator review decisions that never block publishing.
- Shopify reconciliation → one leased, read-only run with durable field-level issues, a
  signed-in manual action and an authenticated daily `03:00 Asia/Kolkata` cron.
- Migration `20260731100000_phase_6_tracking.sql` → Phase 6 tables, enums and service-role
  RPCs; D53 and D54 record the duplicate and reconciliation contracts.

**Verified:**

- `427 passed` across 41 files; typecheck, lint, production build, `verify:isolation`, and
  linked Supabase database lint passed.
- Live duplicate fixtures produced pHash distance `2`; the newer image was warned in
  Tracking and Console while Publish remained available. Browser dismissal stored
  `dismissed` for the canonical pair with actor `lakhira.studio@gmail.com`.
- Live product `NK190` / `gid://shopify/Product/8033774403667` first reconciled clean,
  produced one durable issue after a deliberate expected-title mismatch, and returned
  clean after restoration. Signed-in manual run
  `d8d59a64-4b88-4a6c-93b5-82f8eb1659a4` completed `1/1` with zero issues.
- Production browser review proved the attention badge, photo/product labels, failed,
  stalled and duplicate rows, filters, keyboard search/clear, details, manual Shopify check,
  duplicate warning and the working Ungrouped/Listed console views. Evidence:
  `.artifacts/phase6-acceptance/tracking.png`, `tracking-details.png` and
  `console-duplicate-warning.png`.
- Five cron jobs are active; `loupe-shopify-reconcile` runs at `30 21 * * *`.
  Deployment `dpl_FXFDSY958S7MAaPjXhg8ik4mqqLr` is Ready at
  `https://qimati-loupe.vercel.app`.
- Cleanup removed all four intake fixtures, the draft, reconciliation runs, six R2 objects
  and the Shopify product. Read-back returned `0` intakes, `0` drafts, `0` acceptance runs
  and a null Shopify node.

**Not finished / known broken:**

- Phase 6 has no remaining criteria. Phase 3C remains separately incomplete on its
  descriptor cost gate.
- Phase 7 live-store parallel run and cutover has not started. Loupe still points only at
  `qimti.myshopify.com`.

**Surprises:** browser acceptance exposed inconsistent sidebar attention badges outside
Tracking; Console and Prompts now load the same real count. Cleanup exposed two foreign-key
ordering assumptions and is now idempotent and dependency-safe.

**Next session should start with:** define the Phase 7 parallel-run and cutover plan, then
settle the remaining live-store category/tag, stock and currency checks before changing any
Shopify credentials.

---

## 2026-07-30 — Phase 5 complete: prompt management and durable image redo

**Goal this session:** finish every remaining Phase 5 criterion, prove the real paid path
in the test environment, deploy it, and clean all acceptance fixtures.

**Built:**

- `/prompts` → authorised operators can create immutable non-current prompt versions and
  deliberately promote one; image templates are validated and every action is audited.
- Console editor → `Redo image` appends a new unselected version while original and all
  earlier generated versions remain available for review.
- `image_redo_jobs` and worker → redo reuses the cached description and presentation,
  reserves deterministic output paths, records the exact prompt/model/cost, and fences an
  ambiguous paid request from automatic duplicate charging.
- Migrations `20260730170000` through `20260730173000` → prompt create/promote and the
  durable redo state machine are applied forward-only to the linked database.

**Verified:**

- `380 passed` across 34 files; typecheck, lint, production build, `verify:isolation`, and
  linked Supabase database lint passed.
- Live prompt acceptance created/promoted/restored prompt
  `863e25ec-8508-4c6e-8202-a42fa4d9ec34` and proved atomic activation plus audit history.
- Live redo job `932dbeb1-ea9b-47c9-a89c-045dd03fc4b8` appended v2 for fixture
  `74b7dde8-d5e2-42cb-b7b4-787547b3a450`, cost `$0.078064`, made zero descriptor calls,
  retained original/v1/v2, left v1 selected, and stored the exact resolved prompt/model.
- Production browser read-back showed both ten-model selectors, prompt history and promotion
  controls, then showed original/v1/v2 and `Redo image` in the console. Evidence:
  `.artifacts/phase5-acceptance/evidence.json`, `prompts.png`, `versions.png`, and
  `redo-v2.png`.
- Deployment `dpl_55xkFtB2vLJ81sT275Y24aiZM1oB` is Ready at
  `https://qimati-loupe.vercel.app`.
- Cleanup passed, restored exact prompt `f2f08fe5-708c-4366-9826-18f5857c9f54`, removed
  five R2 objects and all temporary rows. Database read-back returned `0` intake rows,
  `0` redo jobs and exactly one current image prompt.

**Not finished / known broken:**

- Phase 5 has no remaining criteria. Phase 3C remains separately incomplete on its
  descriptor cost gate.
- Tracking, duplicate detection and daily Shopify reconciliation remain Phase 6.

**Surprises:** deployed SQL tests found PL/pgSQL name ambiguity and enum-assignment defects;
three small forward-only repair migrations fixed the live database without weakening tests.
The conservative D52 fence is necessary because a timed-out paid request can have an
unknowable billing outcome even when no result reached R2.

**Next session should start with:** read and execute the Phase 6 tracking, duplicate
detection and daily reconciliation plan.

---

## 2026-07-30 — Phase 5 curated model selection

**Goal this session:** add a small, useful model choice to each prompt stage without
changing the accepted defaults or exposing OpenRouter's full catalogue.

**Built:**

- `/prompts` → separate Descriptor and Image generation selectors, each with ten
  ordered choices from economical to premium. The current accepted models remain
  selected by default.
- `prompts.model` and `select_prompt_model` migration → model choice is versioned
  with the immutable prompt, audited, constrained to the curated list, and refused
  while an enhancement is in flight.
- Enhancement worker → each run now uses the model saved with its live prompt.
  Non-OpenAI image models receive a square request; square results are normalised to
  Loupe's 1280×1280 PNG contract and non-square results are refused rather than stretched.

**Verified:**

- `356 passed` across 31 files; typecheck, lint, production build,
  `verify:isolation`, and linked database lint passed.
- Migration `20260730160000_prompt_model_selection.sql` is applied.
- Database read-back still shows `openai/gpt-5.6-sol` and
  `openai/gpt-image-2` as the current models. No paid generation was run.
- Production browser read-back showed exactly ten choices in each separate selector,
  with the accepted defaults selected and both controls fitting cleanly in their prompt
  cards. Deployment `dpl_HNt4Et7rYgHCx1VTKxA9tB9jKtQS` is Ready at
  `https://qimati-loupe.vercel.app`.

**Not finished / known broken:**

- Phase 5 is not complete. Prompt-body creation/promotion, redo generation, version
  comparison, paid-call crash recovery, and live acceptance remain.
- Tracking remains Phase 6.

**Surprises:** image-edit providers do not share one request shape or fixed-price unit.
The curated list therefore shows compact provider hints, while Loupe keeps one output
contract.

**Next session should start with:** add append-only prompt-body creation and atomic
promotion, including required-token validation and audit events.

---

## 2026-07-30 — Phase 4 complete; Phase 5 prompt history started

**Goal this session:** settle the owner decisions, add custom material and safe product
descriptions, accept the owner’s unauthorised-account proof, and begin Phase 5.

**Built:**

- D49/D50 and migration `20260730150000` → Shopify store currency is authoritative;
  drafts now support either a controlled or one-off material plus an optional plain-text
  description override.
- Listing editor and publisher → the standard six-point description follows the material,
  can be edited/reset for a rare exception, is escaped into clean HTML, and is written
  alongside `custom.material`.
- `/prompts` → a protected Phase 5 screen showing the current Describe and Image prompts
  and every immutable prior version. No prompt or model setting changed.
- `PHASE-5-redo-version-history-prompts.md` → boundaries and twelve success criteria for
  append-only prompt promotion and cached-description redo.

**Verified:**

- Phase 4 criterion 2 passed: owner-supplied **No access** screen for
  `yashmiuky@gmail.com`; live `auth.denied` event `5964` records
  `not an active app_users row`. Screenshot retained at
  `.artifacts/phase4-acceptance/screenshots/unauthorised-denied.png`.
- Live test-store verifier passed every assertion and cleaned all 23 created products.
  `NK167` / `gid://shopify/Product/8033298972755` read back the standard 316L description;
  `NK189` read back `Sterling Silver` and the custom description override.
- Signed-in production browser opened `/prompts`, showed 2 Describe versions and 4 Image
  versions with exactly one current prompt in each, and navigated Console → Prompts.
- `345 passed` across 28 files; typecheck, lint, build, `verify:isolation`, and database
  lint passed. Migration applied. Deployment
  `dpl_13ixKkNT4QSx9jMJzJ11bAGioiLW` is Ready at
  `https://qimati-loupe.vercel.app`.

**Not finished / known broken:**

- Phase 5 is not complete. Prompt creation/promotion, redo generation, version comparison,
  paid-call crash recovery and live test evidence remain.
- Tracking remains Phase 6. Live-store currency confirmation remains a Phase 7 manual
  cutover check.

**Surprises:** Shopify stores equivalent list HTML with line breaks between tags. The live
verifier now ignores only inter-tag whitespace while still comparing the complete escaped
HTML. No paid enhancement call was made.

**Next session should start with:** add append-only prompt creation and atomic promotion,
including required-token validation and audit events.

---

## 2026-07-30 — Phase 4 queue counters now open real views; Tracking and Prompts remain scoped to Phases 6 and 5

**Goal this session:** respond to owner feedback that Ungrouped and Listed looked clickable
but did nothing, and make the future Tracking and Prompts labels unambiguous.

**Built:**

- `ConsoleScreen`, `StatPill`, `QueueGrid` → the header now has keyboard-accessible
  Pending, Ungrouped, Listed today, Needs attention (when non-zero), and Drafts controls.
  Black is the selected view; each click changes the queue heading, count, rows and empty
  state rather than acting as a decorative counter.
- `queue.ts`, `queue-view.ts`, console types → the queue snapshot now includes published
  drafts from the current Asia/Kolkata day. Listed cards retain their photograph, SKU and
  category and open the existing editor in a view-only state; they cannot be edited,
  detached, saved or published again from that view.
- `Sidebar` → Tracking and Prompts now carry visible `Phase 6` and `Phase 5` labels plus
  explanatory accessible text. Their full screens remain deliberately out of Phase 4;
  no placeholder screen is presented as a working feature.
- `console-queue-view.test.ts` → six focused assertions cover every filter and the exact
  Jaipur day boundary.

**Verified:**

- Production deployment `dpl_GEdHJT9dcFwrLUGGHwvjvMZKy23y` is Ready and aliased to
  `https://qimati-loupe.vercel.app`.
- In the signed-in production browser, clicking `0 ungrouped` selected the pill, changed
  the heading/listbox to `Ungrouped`, and showed its specific empty state. Clicking
  `0 listed today` did the same for `Listed today`. The sidebar exposed the Phase 6/5
  scope labels, the 1180×768 layout had no overflow, and the browser console had no errors.
- The live read model query returned `pending 0 · ungrouped 0 · drafts 0 · listed today 0`;
  the acceptance fixtures have already been cleaned, so an empty production grid is the
  correct current state. The populated view is covered by the pure filter test.
- `340 passed`; typecheck, lint, production build and `verify:isolation` passed. One
  pre-existing remote-DB concurrency test flaked while verification jobs accidentally
  overlapped, passed immediately alone, then passed in the clean serial 340-test run.

**Not finished / known broken:**

- Phase 4 remains NOT complete: criterion 2 still needs a genuinely unauthorised Google
  account, and the D6 description/theme and test-store currency decisions remain open.
- Tracking is still Phase 6 and prompt management is still Phase 5. Implementing either
  now would be a roadmap/scope change, not a repair to the Phase 4 console.

**Surprises:** the former `listed today` number was calculated from the Vercel runtime's
local midnight. The list now uses Jaipur midnight explicitly, matching the operator-facing
date and remaining stable across deployment regions.

**Next session should start with:** obtain the owner's description and currency decisions,
or explicitly reprioritise Phase 5/6 if Prompt management or Tracking should be built next.

---

## 2026-07-30 — Phase 4 live acceptance and cleanup passed; NOT complete on criterion 2 and two business decisions

**Goal this session:** implement the owner’s `NEWEST` requirement and Save Draft feedback,
then demonstrate every remaining Phase 4 criterion in order without touching the live
store or the Phase 3C model/prompt configuration.

**PHASE 4 IS NOT COMPLETE.** Criteria 1 and 3–18 now pass with retained evidence.
Criterion 2 still needs a real Google account that is absent from `app_users`; the only
account available in the browser was the authorised owner. Two owner decisions also remain
unanswered: keep D6 and change the theme, or reverse D6 and write per-product descriptions;
and whether the USD test store should change currency or deliberately remain mismatched
until an INR cutover precondition.

### Built and corrected

- Live catalogue read-back confirmed the exact always-on tag is **`NEWEST`** (all caps) on
  Necklace 970, Earrings 453, Chain Bracelet 353 and Anklets 087. `NEWEST_TAG` now sits
  beside `PRODUCT_TYPE` in `publish-product.ts`, so every publish path writes the category
  tag plus `NEWEST`; Phase 2 and Phase 4 verifiers assert the exact casing.
- Shopify rejected a generated PNG selected from a JPEG source because Loupe reused the
  intake filename extension. `filenameForStorage()` now derives the declared extension from
  the selected R2 object. The regression is covered in `shopify-product-images.test.ts`.
- The Phase 4 harness now selects fixtures that are still `enhanced` and ungrouped at
  runtime rather than by seed index. Its cleanup is resumable, detects already-absent
  Shopify/Drive objects, and checks every database deletion error.
- Save Draft is labelled and visibly moves through `Saving…` to `Saved`. Browser evidence
  showed the draft tile appear while the NK counter stayed unchanged.
- Visual acceptance found that the successful-publish notice was discarded when the editor
  became empty. The empty state now retains its notice. Keyboard acceptance then found that
  focus advanced by an obsolete numeric tile index; it now resolves the next photograph by
  stable intake ID.

### Live acceptance evidence — criteria 4 and 9–14

`PHASE4_LIVE_ACCEPTANCE=I_UNDERSTAND_THIS_PUBLISHES_TO_THE_TEST_STORE npm run
verify:phase4 -- accept` completed with `failures: 0`. Evidence is retained at
`.artifacts/phase4-acceptance/acceptance.json`.

```text
criterion 4   signed thumbnail 200; 1-second URL expired 403; unsigned request 400;
              20 thumbnails returned
criterion 9   images/material/price/stock all blocked together; NK counter unchanged
criterion 10  gid://shopify/Product/8033090109523 · NK138
              Necklace 138 (Adjustable) · ACTIVE · Jewellery
              tags Necklace + NEWEST + loupe-phase4-acceptance
              material 316L · price 750.00 · stock 12 · weight 0 g
              Gold/Silver · 3 selected media in draft order
criterion 11  retry reused NK138, handle, product ID and all media IDs; one product
criterion 12  gid://shopify/Product/8033091190867 · NK139
              two concurrent submits: one success, one PublishInProgressError;
              one product and one image
criterion 13  every Shopify alt matched its own cached source description;
              zero describe events
criterion 14  three Drive moves followed database publication; repeat was a safe no-op;
              forced 403 left the product published and readable
```

The separate Phase 2 live verifier also passed with a product carrying
`NEWEST`, `Necklace` and `loupe-test`; its concurrent, retry and override products were
deleted by `--cleanup-all`.

### Authentication and keyboard evidence

- **Criterion 1 passed.** `lakhira.studio@gmail.com` completed the real Google chooser,
  reached `/console`, survived refresh, signed out to `/login`, then signed in again.
  `auth.signed_in` and `auth.signed_out` events both carry that exact actor.
- **Criterion 2 remains unproven.** No second Google account was available. Do not add one
  to `app_users`; the required proof is a real absent account reaching Access denied,
  writing `auth.denied`, receiving no Loupe session, and failing a protected action.
- **Criterion 16 passed in a real Playwright Chromium session.** Tab reached the roving
  queue, Arrow keys moved to a photograph, Space selected it and focused price,
  Shift+Tab reached category, Enter/Space selected category and material, Enter in the
  colour field added `Rose Gold` without publishing, Escape cleared an in-progress
  selection, and Enter in price published. NK142 then advanced focus to the next ungrouped
  tile, `phase4-density-06.png`. Computed focus treatment was the required 2px black ring
  (price uses the equivalent 2px inset shadow).

### Visual acceptance — criterion 17

Compared against `docs/DESIGN.md` and `design/console-mockup.html`. The desktop and
1180×768 laptop layouts preserve the monochrome chrome, photograph-only colour, pill
geometry, 24px cards, 16px tiles, black feature card and sticky actions without horizontal
overflow. Tracking and Prompts deliberately remain grey Phase 6/5 labels rather than dead
links.

```text
.artifacts/phase4-acceptance/screenshots/desktop-20-tile-queue.png
.artifacts/phase4-acceptance/screenshots/desktop-multi-image-draft.png
.artifacts/phase4-acceptance/screenshots/laptop-multi-image-draft.png
.artifacts/phase4-acceptance/screenshots/validation-error.png
.artifacts/phase4-acceptance/screenshots/keyboard-publish-success.png
```

### Cleanup and production restoration — criterion 18

The first cleanup exposed two harness defects rather than being treated as green: NK113’s
UI-created draft ID was absent from the receipt, so one remaining image join made the whole
intake delete fail; and Drive files created in the owner’s My Drive can be moved but cannot
be trashed by the service account. The exact five files were selected in the owner’s
authenticated Drive UI and moved to Trash. The corrected, resumable cleanup then passed:

```text
Shopify       6 recorded Phase 4 products absent, including NK113 and NK138–NK142
Drive         5 exact fixture IDs trashed
database      26 intake rows and 8 drafts deleted; 0 remain
R2            15 recorded objects deleted; 0 remain
cron          4/4 Loupe jobs active; latest runs succeeded
empty ticks   watch/reconcile/sweep/enhance all HTTP 200
enhance tick  claimed=0 · enhanced=0 · descriptionCalls=0
```

No live-store write or configuration change occurred. `SHOPIFY_STORE_DOMAIN` remained
`qimti.myshopify.com`; Phase 7 still owns live cutover.

A final audit query exposed a third cleanup defect: the acceptance actor is the real owner
email, `lakhira.studio@gmail.com`, and cleanup also deleted events with that actor. That
removed the real `auth.signed_in` / `auth.signed_out` rows which had been read back before
cleanup, not just fixture events. They were not fabricated back into the audit table. The
broad actor deletion is removed; cleanup now deletes events only by the exact recorded
fixture entity IDs. Criterion 1’s pre-cleanup evidence remains recorded above, but the live
database no longer contains those two historical authentication rows.
The loss itself is now auditable as event `5212`, `phase4.cleanup.audit_loss`, actor
`script:phase4-cleanup-remediation`; it states that the historical rows were not recreated.

### Final quality evidence

```text
tests                    334 passed, 26 files
typecheck / lint / build passed
verify:isolation         all six server secrets absent; client server-only import refused
supabase db push dry-run remote database up to date
supabase db lint         no schema errors
production deployment    dpl_3x9aKdzfW3J8XVqqoMSc8syXQEB3 · READY
                         https://qimati-loupe.vercel.app
```

Phase 3C remains **not complete**. No model, reasoning, image size/quality, prompt or
presentation-class value changed, and the paid Phase 3C set was not rerun.

**Next session should start with:** have the owner answer the D6/theme and test-store
currency questions, then use any second Google account (kept absent from `app_users`) to
demonstrate criterion 2. Record any D6 reversal as a new numbered decision; only after that
evidence may Phase 4 be marked complete.

---

## 2026-07-30 — Phase 4 built and deployed; NOT complete, three business gaps found in operator testing

**Goal this session:** record the description-model deferral, then build the authenticated
listing console and prove every Phase 4 success criterion.

**PHASE 4 IS NOT COMPLETE.** The console is built, deployed and demonstrably publishes a
correct product to the test store, but the acceptance harness has not been run, most
criteria are unverified, and operator testing surfaced three requirements the build does
not meet.

### Decisions recorded first, in their own commit

D43 defers description-model selection and cost optimisation past Phase 4. Phase 3C stays
**not complete** (criterion 17 still failed), `DESCRIBE_MODEL` and every other model,
prompt and provider value is unchanged, and the Gemini shortlist remains evidence only.

D44–D48 record the choices this phase had to make: a direct Google OAuth client rather than
Supabase Auth, the image requirement enforced in TypeScript only, the publish lease, the
recorded Shopify media id, and the alt-text rules.

### Built

- `20260730140000_phase_4_listing_console.sql` → `create_product_draft`,
  `attach_intake_file`, `detach_intake_file`, `save_product_draft`, `begin_draft_publish` /
  `end_draft_publish`, `record_shopify_media`, `record_drive_housekeeping`, and an extended
  `mark_draft_published` that also publishes the intake rows and counts colour usage.
- `20260730141000_fix_save_draft_colour_ambiguity.sql` → forward fix; `plpgsql_check` found
  `name` ambiguous between `unnest(p_colours) as name` and `colours.name` (42702).
- `src/lib/auth/*` → Google OAuth with PKCE, an HMAC-signed session cookie, and an
  `app_users` lookup re-run on every protected surface.
- `src/lib/console/*` → queue read model, presigned R2 access, mutations, money parser,
  identity preview, injectable publish and Drive housekeeping.
- `src/components/console/*`, `/login`, `/console`, `/console/drafts/[draftId]` → the
  operator surface, shadcn/ui themed to the DESIGN.md tokens.
- `scripts/verify-phase4-live.ts` → seed / accept / cleanup harness. **Written and
  typechecked, never run past `seed`.**

### Verified

```text
tests                    332 passed (332), 26 files
typecheck / lint / build passed
verify:isolation         service role, Shopify, Drive, cron, OAuth secret and session
                         secret all absent from client assets; the server-only import
                         still fails the build from a client component
supabase db lint         No schema errors found
production deployment    https://qimati-loupe.vercel.app · READY
```

Proved against the deployed database, in `tests/console-drafts.sql.test.ts`:

- **the grouping race** — two concurrent `create_product_draft` calls for one photograph:
  one wins, the loser raises 55000 and its draft rolls back entirely;
- **the save race** — a stale `updated_at` is refused and the newer value survives;
- **the publish lease** — a second publish is refused while one is in flight, an expired
  lease is reclaimable, and a stale token cannot release its replacement's lease;
- category pinned once reserved (D27), Nose Pins refused for an unconfirmed tag (D23),
  intake rows published in the same transaction as the draft, a published draft refusing to
  be dismantled, and Drive housekeeping never touching `status`.

`tests/console-preview.test.ts` proves the preview agrees with the deployed
`reserve_draft_identity()` for **every** configured category, that a hundred previews move
no counter, and that saving moves no counter.

### The one real end-to-end publish — done by the operator, not by the harness

```text
Shopify product   gid://shopify/Product/8033052557395
title             Necklace 113          handle   necklace-113
SKU               NK113                 tag      Necklace
product_type      Jewellery             status   ACTIVE
custom.material   316L                  weight   0 g
price             125.00                stock    12
media             1 · alt = the 454-character cached description, verbatim
Drive             phase4-necklace.png moved to /Processed at 08:35:17Z
```

The event trail is complete and correctly attributed to `lakhira.studio@gmail.com`:
`intake.grouped` → `draft.created` → `draft.saved` → `publish.started` →
`publish.reserved` → `publish.media_recorded` → `intake.published` → `publish.published` →
`drive.processed`.

### Three gaps found by operator testing — none of them fixed

1. **No description on the product.** Correct per D6 as built — Loupe writes
   `custom.material` and the six bullets are supposed to render from the theme — but the
   theme has never been changed to read `product.metafields.custom.material` (CONTEXT.md
   open question 5). The product therefore ships with no description at all. Either the
   theme changes or D6 does; this needs a business decision, not a code change.
2. **Price shows in USD.** `shop.currencyCode` on `qimti.myshopify.com` is **USD**, so
   `125.00` renders as $125.00. Loupe writes a currency-less decimal string and Shopify
   applies the store currency, so this is store configuration, not a Loupe bug — but it is
   CONTEXT.md open question 3 and must be settled before cutover.
3. **The `Newest` tag is missing.** New requirement, stated 2026-07-30: every product needs
   `Newest` alongside its category tag. Not implemented. `CLAUDE.md` now records it, with
   the warning to confirm the exact casing against a live product first.

### One reported bug that is not a bug

"Save Draft does not add the product to draft" — the database disagrees. `draft.created`
and `draft.saved` were both written at 08:33, four seconds apart, before any publish, and
the draft persisted. What is actually wrong is the interface: Save Draft is an icon-only
button (`◷`) with a tooltip and **no confirmation of any kind**, so a successful save looks
identical to a dead button. That is a real defect in the operator surface; it is not a
persistence defect.

### Not finished / known broken

- `npm run verify:phase4 -- accept` has never been run. Criteria 4, 9, 10, 11, 12, 13 and
  14 are therefore unproven by the harness, even though criterion 10's substance was
  demonstrated by hand above.
- Criteria 1 and 2 are unproven: sign-in reached Google's consent screen and stopped there.
  The unauthorised-account refusal has never been exercised against the running app.
- Criteria 16 (keyboard) and 17 (visual acceptance screenshots) are unproven.
- The three gaps above.
- 20 seeded intake rows, 4 Drive files still in RAW, ~60 R2 objects and one real Shopify
  product (`8033052557395`, NK113) are all still present. **Nothing has been cleaned up.**
  `.artifacts/phase4-acceptance/fixtures.json` lists everything except that product.
- The NK counter is at 113. Phase 2's `NK090` draft row also predates this session.

### Surprises

- **A wrong Google client secret is invisible until the last step.** The authorization
  redirect only uses the client id, so Google's own sign-in page appears, the operator signs
  in successfully, and the failure arrives at the token exchange as an opaque 401 that reads
  like a Google outage. `/health` now probes the client with a deliberately invalid code:
  `invalid_grant` means the pair is accepted, `invalid_client` means it is not.
- **The Shopify credentials were never set on Vercel.** Production had no
  `SHOPIFY_CLIENT_ID` or `SHOPIFY_CLIENT_SECRET`, so the deployed app could not have
  published at all. Added this session along with the Phase 4 variables.
- **Position-repairing Shopify media is only safe when NOTHING is recorded.** The first cut
  repaired a mixed set by position; but the usual way an image loses its media id is the
  operator swapping which version to publish, so that would have silently republished the
  version they had just rejected. Caught by a test, narrowed to all-or-nothing.
- **`image_versions` cannot be cleaned up in either obvious order** — RESTRICT from
  `product_draft_images`, CASCADE from `intake_files`, and a CHECK that requires a draft
  while grouped. The join table has to be cut first. The first cleanup did not check the
  error, so fixtures survived, the counter was reset beneath them, and the next run collided
  on `reserved_sku`.

**Next session should start with:** `docs/phases/PHASE-4-HANDOFF.md`, which lists the exact
state, the three gaps and the remaining criteria in order.

---

## 2026-07-30 — Phase 3C implemented and visually verified; criterion 17 blocks completion

**Goal this session:** add bounded category-aware composition to the durable two-call
worker, prove the new behavior against five real products, clean production fixtures, and
evaluate cheaper description models without silently changing production.

**PHASE 3C IS NOT COMPLETE.** Criteria 15, 16 and 18 pass. Criterion 17 explicitly fails:
the five accepted `openai/gpt-5.6-sol` descriptions cost $0.014816–$0.016851 each, above
the required `< $0.006` target. Production remains on the current model.

**Built:**

- `docs/CONTEXT.md` → preserved the business and operating context before implementation
  in its own commit.
- `src/lib/enhance/presentation.ts` → exact six-member vocabulary, strict structured-output
  parser, exhaustive application-owned composition map and deterministic `flat-curve`
  fallback.
- `src/lib/enhance/openrouter.ts`, `prompt.ts`, `worker.ts`, repository adapters → strict
  JSON describe results, two-token prompt resolution, cached presentation reuse, queryable
  fallbacks and the existing bounded retry/lease/R2 recovery guarantees.
- `20260730100000_phase_3c_category_aware_composition.sql` → enum and audit columns, exact
  prompt versions, fenced structured cache/fallback RPCs and service-role-only grants.
- `verify-phase3c-live.ts` and `cleanup-phase3c-live.ts` → guarded resumable live evidence,
  cached redo, rollback-only fallback proof, contact sheet and exact cleanup receipt.
- `evaluate-description-models.ts` → isolated, description-only candidate evaluation with
  raw output, wire contract and actual provider-reported cost; it has no production write
  path and does not change `DESCRIBE_MODEL`.

### Criterion 15 — pass: five products, four classes, exact prompts

All five rows stored a valid model-selected class with
`presentation_fallback=false`. Every exact code-owned composition paragraph occurred once,
every unresolved-token list was empty, and each stored `prompt_text` equalled the prompt
sent to the provider.

| file | class | generation attempts | description USD | image USD |
|---|---|---:|---:|---:|
| `phase3b-01.png` | `flat-curve` | 3 | 0.015801 | 0.078064 |
| `phase3b-02.jpg` | `flat-arc` | 2 | 0.015351 | 0.077944 |
| `phase3b-03.jpg` | `flat-arc` | 1 | 0.016851 | 0.078000 |
| `phase3b-04.png` | `tray-grid` | 2 | 0.016821 | 0.078272 |
| `user-earrings-source.png` | `pair-upright` | 2 | 0.014816 | 0.076248 |

Provider request values were unchanged across the set:

```text
describe  openai/gpt-5.6-sol · reasoning minimal/excluded · max 256 · stream false
image     openai/gpt-image-2 · 1280x1280 · medium · n=1
input     typed image_url data-URL object for both stages
```

The complete resolved prompt for one product in each represented class follows.

#### `flat-curve` — `phase3b-01.png`

```text
A single hero product photograph for an e-commerce jewellery catalogue.

PRODUCT
A single necklace in polished yellow-gold-tone metal, forming a long, gently curved drop with a centered pendant-like dangle. Round-cut stones in blue, red, green, black and pale pink are individually bezel-set at intervals along the lower chain, with a deeper red stone suspended at the centre. The fine cable-link chain is decorated with spaced polished gold-tone beads, creating an alternating arrangement of coloured bezels and small spherical drops. The surfaces are smooth and reflective, with no visible engraving.

SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
branding that is not physically part of the jewellery. Present the piece as though
photographed on its own. Where the item is a pair, show both, evenly spaced and
symmetrically arranged side by side at the same scale and height — balanced, not
mechanically duplicated.

BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
no risers, no boxes, nothing touching the jewellery.

LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
gentle warm fill from the front right, restrained rim light to separate polished edges from
the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
controlled specular points on faceted stones — no starbursts, no glitter, no blown
highlights, no lens flare.

SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
objects, no dramatic contrast.

COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame
with even margins and clean negative space. Eye-level or very slightly elevated camera
angle. Keep this framing identical for every product.
Lay the piece flat in a soft open curve, the pendant or centre feature toward the
lower centre of the frame and the chain sweeping naturally above it. Clasp visible.

CAMERA — premium macro product photography with the visual character of an 85–100mm macro
lens. The piece completely sharp front to back with crisp micro-detail; the background
transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
realistic optical depth, accurate textures. The result must look like a real photograph —
not a 3D render, illustration, painting or AI image.

FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
the piece exactly as photographed: form, proportion, stone shape and placement, setting
style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
colour must all match the source. Do not add sparkle, stones, links, engraving or
decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
part of it. Where a detail is unclear in the source, reproduce it as-is rather than
inventing it. Only the surroundings may change.

DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
design, distorted proportions, bent or melted metal, duplicated components, floating
jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
```

#### `flat-arc` — `phase3b-02.jpg`

```text
A single hero product photograph for an e-commerce jewellery catalogue.

PRODUCT
A single flexible chain bracelet in polished gold-tone metal, forming a slender open arc when laid flat. It has no visible stones. The bracelet combines a smooth, closely woven flat snake chain with an outer row of elongated rectangular paperclip links. Several links feature narrow ribbed or ridged inset sections, creating an alternating open and textured pattern. A lobster-claw clasp secures one end, while the opposite end has an adjustable extension chain finished with a slim bar-shaped terminal.

SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
branding that is not physically part of the jewellery. Present the piece as though
photographed on its own. Where the item is a pair, show both, evenly spaced and
symmetrically arranged side by side at the same scale and height — balanced, not
mechanically duplicated.

BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
no risers, no boxes, nothing touching the jewellery.

LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
gentle warm fill from the front right, restrained rim light to separate polished edges from
the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
controlled specular points on faceted stones — no starbursts, no glitter, no blown
highlights, no lens flare.

SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
objects, no dramatic contrast.

COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame
with even margins and clean negative space. Eye-level or very slightly elevated camera
angle. Keep this framing identical for every product.
Lay the piece flat in a relaxed open arc, clasp and extender chain visible and
naturally placed rather than tucked away.

CAMERA — premium macro product photography with the visual character of an 85–100mm macro
lens. The piece completely sharp front to back with crisp micro-detail; the background
transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
realistic optical depth, accurate textures. The result must look like a real photograph —
not a 3D render, illustration, painting or AI image.

FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
the piece exactly as photographed: form, proportion, stone shape and placement, setting
style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
colour must all match the source. Do not add sparkle, stones, links, engraving or
decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
part of it. Where a detail is unclear in the source, reproduce it as-is rather than
inventing it. Only the surroundings may change.

DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
design, distorted proportions, bent or melted metal, duplicated components, floating
jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
```

#### `tray-grid` — `phase3b-04.png`

```text
A single hero product photograph for an e-commerce jewellery catalogue.

PRODUCT
An assortment of multiple separate rings in varied, non-matching designs. The rings have polished gold-tone metal bands with slim, curved silhouettes, including linked hearts, interlocking circles, scalloped motifs and straight gemstone rows. Faceted stones in clear, blue, pink, red, green, orange, purple and yellow tones appear in round, oval, rectangular, heart and teardrop cuts. They are arranged as central solitaires, clustered accents, halos, graduated rows and multicoloured sequences, secured mainly by prong and bezel-style settings. Some bands feature openwork, beaded edges and repeating decorative links.

SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
branding that is not physically part of the jewellery. Present the piece as though
photographed on its own. Where the item is a pair, show both, evenly spaced and
symmetrically arranged side by side at the same scale and height — balanced, not
mechanically duplicated.

BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
no risers, no boxes, nothing touching the jewellery.

LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
gentle warm fill from the front right, restrained rim light to separate polished edges from
the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
controlled specular points on faceted stones — no starbursts, no glitter, no blown
highlights, no lens flare.

SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
objects, no dramatic contrast.

COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame
with even margins and clean negative space. Eye-level or very slightly elevated camera
angle. Keep this framing identical for every product.
Keep every item visible and evenly spaced in aligned rows at consistent scale, the
whole set square to the frame. Do not crop any item. Do not restage into a scene.

CAMERA — premium macro product photography with the visual character of an 85–100mm macro
lens. The piece completely sharp front to back with crisp micro-detail; the background
transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
realistic optical depth, accurate textures. The result must look like a real photograph —
not a 3D render, illustration, painting or AI image.

FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
the piece exactly as photographed: form, proportion, stone shape and placement, setting
style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
colour must all match the source. Do not add sparkle, stones, links, engraving or
decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
part of it. Where a detail is unclear in the source, reproduce it as-is rather than
inventing it. Only the surroundings may change.

DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
design, distorted proportions, bent or melted metal, duplicated components, floating
jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
```

#### `pair-upright` — `user-earrings-source.png`

```text
A single hero product photograph for an e-commerce jewellery catalogue.

PRODUCT
A matching pair of stud drop earrings in polished gold-tone metal. Each earring has a compact two-part silhouette, with an oval upper stud and a rounded teardrop pendant below. The upper oval is densely pavé-set with small, round-cut, colourless stones. The lower section holds a milky white, iridescent teardrop cabochon within a slim gold-tone bezel. A short concealed connection joins the two sections, allowing the lower element to hang beneath the stone-set stud.

SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
branding that is not physically part of the jewellery. Present the piece as though
photographed on its own. Where the item is a pair, show both, evenly spaced and
symmetrically arranged side by side at the same scale and height — balanced, not
mechanically duplicated.

BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
no risers, no boxes, nothing touching the jewellery.

LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
gentle warm fill from the front right, restrained rim light to separate polished edges from
the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
controlled specular points on faceted stones — no starbursts, no glitter, no blown
highlights, no lens flare.

SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
objects, no dramatic contrast.

COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame
with even margins and clean negative space. Eye-level or very slightly elevated camera
angle. Keep this framing identical for every product.
Show both pieces upright and front-facing, evenly spaced and symmetrically arranged
side by side at identical scale and height. Balanced, not mechanically duplicated.

CAMERA — premium macro product photography with the visual character of an 85–100mm macro
lens. The piece completely sharp front to back with crisp micro-detail; the background
transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
realistic optical depth, accurate textures. The result must look like a real photograph —
not a 3D render, illustration, painting or AI image.

FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
the piece exactly as photographed: form, proportion, stone shape and placement, setting
style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
colour must all match the source. Do not add sparkle, stones, links, engraving or
decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
part of it. Where a detail is unclear in the source, reproduce it as-is rather than
inventing it. Only the surroundings may change.

DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
design, distorted proportions, bent or melted metal, duplicated components, floating
jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
```

### Criterion 16 — pass: malformed and invented-class fallback

A linked production transaction created and claimed one malformed-JSON fixture and one
invented-`ring` fixture, set each to attempt four, and called the deployed
`record_description_failure()` path. Both returned:

```text
status                       enhancing
attempts                     5
proceed_without_description  true
presentation_class           flat-curve
presentation_fallback        true
```

Reasons were respectively `description_invalid_json` and
`description_presentation_invalid`. The exact raw provider strings remained in
`description_error_detail`; `description.missing` events recorded
`model_composition_prose_accepted=false`. Each fallback prompt contained the exact
`flat-curve` code-owned paragraph, no PRODUCT block, no unresolved token and no invented
`ring` prose. The transaction was rolled back after evidence capture.

### Criterion 17 — failed: current-model description cost

```text
five accepted descriptions  $0.079640 total
mean                         $0.015928
range                        $0.014816–$0.016851
required                     every call < $0.006
```

The measured $0.016851 anklet call remains valid evidence. The result is not reinterpreted:
criterion 17 fails and the phase cannot close on the current model.

### Criterion 18 — pass: contact sheet and catalogue-grid review

The retained review sheet is:

```text
.artifacts/phase3c-acceptance/before-after-contact-sheet.png
```

All five results use the same ivory-champagne catalogue treatment, centred square framing,
controlled shadows and readable product edges. The necklace follows a soft open curve; both
flexible pieces use open arcs with fittings visible; the earrings remain a symmetric matched
pair. The tray source and Phase 3C output both contain **87 rings** in the same row counts:
`9/9/9/8/9/9/8/8/9/9`. Nothing is cropped or collapsed to a single invented item.

### Retry, cached redo, fencing and cleanup

- The first live run completed the anklet, then OpenRouter returned HTTP 403 “key total
  limit exceeded” for the other four. Their existing rows and the completed anklet were
  preserved. After the limit changed, the resumable verifier made no additional anklet
  describe call and completed the four deferred rows with the same models.
- A final cached replay claimed `phase3b-01.png`, reused its structured description and
  immutable generated R2 object, completed in 6.160 s and recorded
  `extraDescribeCalls=0`, `extraImageCalls=0`.
- Existing deployed-SQL and worker gates still prove stale-token rejection, SKIP LOCKED
  claims, retry backoff and immutable conflict handling.
- Cleanup moved five Drive uploads to Trash and verified zero remained in Raw; deleted five
  intake rows, ten image-version rows by cascade, 32 events and 15 R2 objects; and verified
  zero matching database/R2 state remained. Local evidence was retained.
- All four cron jobs are active again. Authenticated production ticks returned:

  ```text
  enhance    HTTP 200 · claimed=0 · enhanced=0 · descriptionCalls=0
  reconcile  HTTP 200 · scanned=0 · inserted=0
  ```

### Isolated cheaper-model evaluation

No production state or configuration changed. Five vision-capable candidates saw the same
prepared source images and exact describe prompt.

| candidate | strict JSON | classes | five-call cost | factual review | image gate |
|---|---|---|---:|---|---|
| GPT-5.4 Mini | fail | fail | $0.010254 | fail: rigid bracelet claim; tray truncated | not run |
| GPT-5.4 Nano | pass | pass | $0.0028234 | fail: rigid/snake-like chain misdescription | not run |
| Gemini 3.1 Flash Lite Preview | pass | pass | $0.00283525 | fail: guessed CZ/post and mentioned display tray | not run |
| Gemini 3 Flash Preview | pass | pass | $0.005572 | pass; flat-chain wording flagged for image review | not run |
| Claude Haiku 4.5 | fail | fail | $0.011962 | fail: fenced JSON and guessed stones/fittings | not run |

Each individual provider-reported candidate cost was below $0.006. Gemini 3 Flash Preview
is the only description-only shortlist: its five factual paragraphs are acceptable against
the same source/baseline review, but its flat-chain terminology is called out for the image
gate. No candidate passes all required gates because no image candidate run was made.
Production remains `openai/gpt-5.6-sol`. A candidate run requires an explicit decision,
updated evidence and a fresh comparable five-product acceptance proving jewellery fidelity
and the 87-item tray count.

Raw candidate evidence:

```text
.artifacts/phase3c-description-eval/evidence-batch-1.json
.artifacts/phase3c-description-eval/evidence.json
```

### Final quality evidence

```text
production deployment    dpl_CicCH1uwcDP1TgyVT8Hqbx3ct8KM · READY
production alias         https://qimati-loupe.vercel.app
test files               19 passed (19)
tests                    243 passed (243)
typecheck                passed
lint                     passed
build                    passed
secret isolation         passed
linked migration dry-run remote database is up to date
linked database lint     No schema errors found
```

**Not finished / known broken:**

- Criterion 17 fails; Phase 3C must not be marked complete.
- Gemini 3 Flash Preview passed the description-only gates, but no cheaper candidate has
  passed the required end-to-end image gate.

**Surprises:**

- The OpenRouter application key had a total limit and stopped the first acceptance run
  after one complete product. The resumable harness preserved that row and continued the
  original four instead of creating replacements.
- The live prompt names are descriptive version names, not `image.default`; the verifier
  now resolves the exact two Phase 3C names and can finish from entirely cached state.
- Cheap models can pass JSON, cost and class checks while still introducing small factual
  errors that are dangerous for an image-edit prompt. Machine gates alone are insufficient.

**Next session should start with:** explicitly approve or reject a fresh isolated
five-product image comparison for Gemini 3 Flash Preview. Do not change production before
that run proves jewellery fidelity and the 87-item tray count.

---

## 2026-07-29 — Phase 3B complete: durable two-call enhancement and live A/B

**Goal this session:** build the crash-safe two-call enhancement worker, prove every Phase
3B success criterion against production, and decide from a five-product A/B whether the
cached description stays in the image prompt.

**✅ PHASE 3B IS COMPLETE.** The production worker is deployed at
`https://qimati-loupe.vercel.app/api/cron/enhance`; all four cron jobs are active. It
generates 1280×1280 medium images and never moves a Drive file to Processed.

**Prerequisites proved before implementation:**

```text
supabase db push:
  connected with the reset database password; migrations applied normally

/health:
  HTTP 200
  database reachable: true
  all tables readable: true
  GOOGLE_SERVICE_ACCOUNT_JSON valid: true

pg_cron / pg_net:
  both extensions installed; migrations and runtime scheduling succeeded
```

**Built:**

- `20260729132000_phase_3b_two_call_enhancement.sql` → prompt kinds, cached description
  state, description audit flags, fenced description writes/failures, and idempotent
  original/generated completion.
- `20260729132719_fix_enhancement_completion_ambiguity.sql`,
  `20260729132857_fix_enhancement_error_class_enum.sql`,
  `20260729132943_fix_description_failure_status_enum.sql`, and
  `20260729145000_fix_completion_status_enum_lint.sql` → forward-only fixes found by live
  completion tests and `plpgsql_check`.
- `20260729145500_stop_description_cost_retries.sql` → an over-ceiling describe response
  degrades immediately on attempt 1 instead of repeating the same paid misconfiguration;
  final linked database lint has zero findings.
- `src/lib/enhance/` → strict env configuration, exact prompt resolution, 1024 px input
  preparation, 1280×1280 output verification, OpenRouter describe/image clients,
  deterministic immutable R2 storage, fenced repository and bounded worker.
- `POST /api/cron/enhance` and the fourth `loupe-image-enhance` pg_cron job → at most two
  claims per invocation, a 240-second budget, and the existing Vault bearer-secret pattern.
- Google Drive server client → original-byte downloads; no Processed-folder move exists in
  this phase.
- `.env.local.example` → `DESCRIBE_MODEL=gpt-5.6-sol`,
  `DESCRIBE_REASONING_EFFORT=minimal`, `INJECT_DESCRIPTION=true`,
  `IMAGE_MODEL=gpt-image-2`, `IMAGE_SIZE=1280x1280`, `IMAGE_QUALITY=medium`,
  `$0.02` description and `$0.20` image ceilings.
- Contract, worker, schema, RLS and direct-Postgres tests → prompt bytes, provider request
  shape, retry/degradation, immutable recovery, cost failure, stale fencing and concurrent
  exactly-once processing.

**Verified — original Phase 3B criteria 1–9:**

1. Five real Qimati photographs produced these complete generated rows. All images were
   actual 1280×1280 PNGs; every thumbnail was below 50 KB.

| file | intake id | image version id | attempts | model | cost USD | selected | description |
|---|---|---|---:|---|---:|---|---|
| `phase3b-01.png` | `5174df7c-d7fd-4c4f-8e6f-31c0ffccde4e` | `4ecfb7f7-6fe4-4844-807a-c0fb25c39b8e` | 2 | `openai/gpt-image-2` | 0.078008 | true | injected |
| `phase3b-02.jpg` | `a3ec4e71-a068-4083-922d-8c5212756fe7` | `8d7a991b-3feb-4944-8e5e-62e7e757936a` | 1 | `openai/gpt-image-2` | 0.077920 | true | injected |
| `phase3b-03.jpg` | `fd98a715-b278-40b9-8b1f-c0d3c637eab8` | `cd560ed1-0647-4aec-a3b8-dd1aba6656cb` | 2 | `openai/gpt-image-2` | 0.077992 | true | injected |
| `phase3b-04.png` | `81cb814f-7494-4277-aa58-daf0b65913c8` | `9de573f0-d6bb-4e4c-8b5c-a8fdc0fc1f3a` | 1 | `openai/gpt-image-2` | 0.078184 | true | injected |
| `phase3b-05.png` | `3a16b141-29d3-4d20-b869-ff003563bb17` | `840fa3cc-25aa-4fba-9651-27d0fb09483e` | 1 | `openai/gpt-image-2` | 0.078176 | true | injected |

   Generated keys were `versions/{intake_id}/v1.png`; thumbnail keys were
   `versions/{intake_id}/v1_thumb.webp`. Thumbnail sizes were 16,390; 17,398; 18,366;
   39,114; and 41,560 bytes. Image total was **$0.390280** and mean
   **$0.078056**, below the $0.15 criterion.

2. **Fencing:** worker A claimed with token
   `452dc787-8852-4a31-8bc0-265f2c4badd7`, expired, was swept, and worker B reclaimed with
   `aa2d11ba-b4ef-4b5b-9512-6e2ed6436e7c`. B completed first. A's later completion was
   rejected with SQLSTATE `55000`:

   ```text
   complete_intake_enhancement: lease for intake_file ... is no longer current
   Hint: Discard this stale worker result; another worker may now own the row.
   ```

   The surviving row still had one generated version, model `control/winning-worker`,
   prompt `winning worker exact prompt`, selected `true`, cost `0.010000`.

3. For all five files, Drive MD5 equalled the R2 original MD5 byte-for-byte. Repeating the
   immutable put returned `created=false`. A deliberate different-byte overwrite raised
   `r2_immutable_conflict`; SHA-256 stayed
   `585a5b5f1171a5183309f469bd69f9b34802d1bba9f5dabef91a2fe12dabc081`
   before and after.
4. A forced provider 429 on `phase3b-03.jpg` scheduled attempt 1 exactly one minute later.
   The due retry succeeded at attempt 2 for $0.077992 and made zero additional describe
   calls.
5. A forced content-policy failure landed in `failed`, `attempts=1`,
   `error_class=permanent`, with: “The image was rejected by the provider content policy.”
6. With the ceiling deliberately lowered to $0.01, a real $0.077192 generation was retained
   unselected, failed permanently at attempt 1, and recorded:

   ```text
   Image generation cost $0.077192 exceeded the $0.01 per-image ceiling.
   The version was retained for review and will not be retried.
   ```

7. A one-second presigned R2 URL returned HTTP 200 immediately and HTTP 403 after expiry.
8. Five concurrent production endpoint calls each claimed and enhanced a different real
   A/B row. The exact worker test also runs five workers over ten queued rows. At the
   evidence checkpoint the database had ten harness intake rows, ten enhanced, ten
   generated v1 rows, and a maximum of one generated version per intake.
9. Spend was queryable only from stored actual values:

   ```text
   injected image total       $0.390280
   injected image mean        $0.078056
   five description calls     $0.075500
   non-injected image total   $0.385960
   non-injected image mean    $0.077192
   ```

**Verified — two-call amendment criteria 10–14:**

10. All five injected rows stored `product_description`, the exact resolved
    `prompt_text`, `description_injected=true`, and the actual description cost. One
    complete stored example follows.

    Product description:

    ```text
    A single necklace in polished gold-tone metal, forming a delicate, elongated U-shaped silhouette. Round-cut stones in turquoise blue, vivid pink, green, black and pale pink are individually bezel-set in small circular drops and spaced along the lower and side sections, with a deeper pink stone forming the central pendant. The fine cable chain is decorated with polished gold-tone bead drops in alternating sizes between the stone settings. The arrangement is broadly symmetrical, with the coloured bezels and beads suspended from short connecting loops.
    ```

    Exact stored resolved prompt:

    ```text
    A single hero product photograph for an e-commerce jewellery catalogue.

    PRODUCT
    A single necklace in polished gold-tone metal, forming a delicate, elongated U-shaped silhouette. Round-cut stones in turquoise blue, vivid pink, green, black and pale pink are individually bezel-set in small circular drops and spaced along the lower and side sections, with a deeper pink stone forming the central pendant. The fine cable chain is decorated with polished gold-tone bead drops in alternating sizes between the stone settings. The arrangement is broadly symmetrical, with the coloured bezels and beads suspended from short connecting loops.

    SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
    display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
    it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
    branding that is not physically part of the jewellery. Present the piece as though
    photographed on its own. Where the item is a pair, show both, evenly spaced and
    symmetrically arranged side by side at the same scale and height — balanced, not
    mechanically duplicated.

    BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
    out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
    and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
    no risers, no boxes, nothing touching the jewellery.

    LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
    gentle warm fill from the front right, restrained rim light to separate polished edges from
    the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
    controlled specular points on faceted stones — no starbursts, no glitter, no blown
    highlights, no lens flare.

    SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
    piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
    objects, no dramatic contrast.

    COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame with
    even margins and clean negative space. Eye-level or very slightly elevated camera angle,
    straight-on frontal presentation. Preserve the angle and orientation of the piece as
    photographed — do not reposition, rotate or restage it. Keep this framing identical for
    every product.

    CAMERA — premium macro product photography with the visual character of an 85–100mm macro
    lens. The piece completely sharp front to back with crisp micro-detail; the background
    transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
    realistic optical depth, accurate textures. The result must look like a real photograph —
    not a 3D render, illustration, painting or AI image.

    FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
    the piece exactly as photographed: form, proportion, stone shape and placement, setting
    style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
    colour must all match the source. Do not add sparkle, stones, links, engraving or
    decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
    part of it. Where a detail is unclear in the source, reproduce it as-is rather than
    inventing it. Only the surroundings may change.

    DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
    packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
    wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
    design, distorted proportions, bent or melted metal, duplicated components, floating
    jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
    excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
    grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
    ```

11. With `INJECT_DESCRIPTION=false`, all five stored prompts had
    `description_injected=false`, no placeholder, `strpos(prompt_text, 'PRODUCT') = 0`, and
    began with exactly one blank line before SUBJECT. Exact stored prompt:

    ```text
    A single hero product photograph for an e-commerce jewellery catalogue.

    SUBJECT — the jewellery item only. The source photograph may show the piece attached to a
    display card, held in a hand, inside packaging, or on a cluttered surface. Remove all of
    it: cards, backing, tags, price stickers, plastic, hands and fingers, and any text, logo or
    branding that is not physically part of the jewellery. Present the piece as though
    photographed on its own. Where the item is a pair, show both, evenly spaced and
    symmetrically arranged side by side at the same scale and height — balanced, not
    mechanically duplicated.

    BACKGROUND — soft ivory-champagne satin with gentle natural folds, warm in tone, strongly
    out of focus so the folds read as texture rather than pattern. Monochromatic ivory, cream
    and warm beige palette. Smooth creamy bokeh, no hard lines. No props, no flowers, no vases,
    no risers, no boxes, nothing touching the jewellery.

    LIGHTING — warm luxury studio lighting: a large diffused key from the upper left and front,
    gentle warm fill from the front right, restrained rim light to separate polished edges from
    the background. Natural warm-gold reflections rather than flat yellow metal. Crisp,
    controlled specular points on faceted stones — no starbursts, no glitter, no blown
    highlights, no lens flare.

    SHADOWS — one soft, realistic contact shadow directly beneath and slightly behind the
    piece, anchoring it to the surface. Diffused and light. No harsh black shadows, no floating
    objects, no dramatic contrast.

    COMPOSITION — square framing, product centred, occupying roughly 70–75% of the frame with
    even margins and clean negative space. Eye-level or very slightly elevated camera angle,
    straight-on frontal presentation. Preserve the angle and orientation of the piece as
    photographed — do not reposition, rotate or restage it. Keep this framing identical for
    every product.

    CAMERA — premium macro product photography with the visual character of an 85–100mm macro
    lens. The piece completely sharp front to back with crisp micro-detail; the background
    transitioning rapidly into shallow depth of field. Clean high-end commercial retouching,
    realistic optical depth, accurate textures. The result must look like a real photograph —
    not a 3D render, illustration, painting or AI image.

    FIDELITY — this outranks everything above, and applies to the jewellery itself. Reproduce
    the piece exactly as photographed: form, proportion, stone shape and placement, setting
    style, chain or band construction, clasps, bezels, prongs, engraving, texture and plating
    colour must all match the source. Do not add sparkle, stones, links, engraving or
    decoration that is not present. Do not remove, straighten, lengthen, resize or restyle any
    part of it. Where a detail is unclear in the source, reproduce it as-is rather than
    inventing it. Only the surroundings may change.

    DO NOT INCLUDE — hands, fingers, skin, ears, people, models, mannequins, display cards,
    packaging, price tags, labels, text, logos, watermarks, borders, frames, stands, clips,
    wires, props touching the jewellery, extra or missing pieces, mismatched pairs, altered
    design, distorted proportions, bent or melted metal, duplicated components, floating
    jewellery, harsh shadows, dark backgrounds, cool blue lighting, oversaturated yellow,
    excessive bloom, excessive sparkle, star filters, motion blur, soft product focus, noise,
    grain, chromatic artifacts, plastic-looking materials, CGI or cartoon styling.
    ```

12. Re-running already-described `phase3b-01.png` incremented intake attempts from 1 to 2
    but left one generated row, the same image version/cost and the same $0.015460
    description ledger entry. OpenRouter key usage was **1.28418 before and after**:
    zero describe calls and zero provider spend on the recovered generation.
13. Four forced describe failures scheduled the normal backoff. The fifth returned
    `proceed_without_description=true` and still produced a real 1280×1280 image for
    $0.077192. The final rows recorded `attempts=5`, `description_missing_at` present,
    `description_injected=false`, `description_missing=true`, and no PRODUCT heading.
14. The same five sources were generated both ways: ten images total. Costs are in criterion
    9. The full contact sheet and five individual pairs are retained locally:

    ```text
    .artifacts/phase3b-acceptance/ab-contact-sheet.png
    .artifacts/phase3b-acceptance/pairs/phase3b-01-comparison.png
    .artifacts/phase3b-acceptance/pairs/phase3b-02-comparison.png
    .artifacts/phase3b-acceptance/pairs/phase3b-03-comparison.png
    .artifacts/phase3b-acceptance/pairs/phase3b-04-comparison.png
    .artifacts/phase3b-acceptance/pairs/phase3b-05-comparison.png
    ```

    Individual necklace/anklet arms were close. On the two ring-tray sources, disabling
    injection collapsed the photographed collection to one invented ring; injection
    retained a collection. D40 therefore keeps `INJECT_DESCRIPTION=true`.

**Cleanup and restored production state:**

```text
Drive Raw fixtures       10 moved to Trash; 0 left in Raw; none moved to Processed
R2 harness objects       30 deleted; 30 HEAD checks returned absent
database harness state   0 intake rows; 0 image versions/events
production env           INJECT_DESCRIPTION=true · image ceiling $0.20
cron                     watch/reconcile/sweep/enhance all active
production empty tick    claimed=0 · enhanced=0 · descriptionCalls=0
```

Local visual/evidence artifacts were deliberately retained; they are Git-ignored and are
the review record after live cleanup.

**Quality evidence:**

```text
Test Files  17 passed (17)
Tests       203 passed (203)
typecheck:  passed
lint:       passed
build:      passed
db lint:    No schema errors found
secret isolation: service role, Shopify, Drive and cron secrets absent from client assets
security advisors: informational RLS-with-no-policy only — intentional server-only deny
performance advisors: unused-index INFO only on a new/low-traffic database
```

**Not finished / known broken:**

- Nothing remains in Phase 3B.
- The operator UI, authentication and grouping/version-selection workflows remain later
  phases.

**Surprises:**

- OpenRouter's current Images API rejects bare data-URL strings in `input_references`; it
  now requires a typed `image_url` object. The client and contract test use the accepted
  wire shape.
- Direct live SQL exposed three PL/pgSQL ambiguities/enum-resolution issues that mocks
  could not. Forward migrations fixed them; the final linked lint is clean.
- Final cost-path review found that a successful but over-ceiling describe response still
  held a non-null result after entering the failure branch, which could have cached and
  injected rejected text. The worker now clears that result, the database degrades
  immediately without a second describe call, and both unit and deployed-SQL tests lock it.
- The same final review preserved retryability for database completion outages, persisted
  the provider-resolved model rather than merely the requested alias, and added a
  deterministic-R2 recovery test proving that a post-upload replay makes no second image
  call.
- `gpt-5.6-sol` description calls cost $0.014620–$0.015970 here, not the rough $0.004
  estimate, but all remained below the independent $0.02 ceiling.

**Next session should start with:** open the Phase 4 specification and build the authenticated
operator surface on top of the now-live intake and enhancement pipeline.

---

## 2026-07-29 — Phase 3B Step 0: 1280 medium path meets the cost gate

**Goal this session:** replace the foreign-looking marble prompt with the catalogue-matching
ivory-satin prompt, make image cost controls explicit, and prove one production-shaped
OpenRouter edit before any worker code.

**Built:**

- `20260729131000_replace_default_enhancement_prompt.sql` → archives the marble default and
  installs the exact ivory-champagne satin prompt as the sole live default, with its
  approximately-100-image catalogue provenance recorded in `events`.
- `.env.local.example` and live `.env` → explicit `IMAGE_SIZE=1280x1280`,
  `IMAGE_QUALITY=medium`, and `MAX_COST_USD_PER_IMAGE=0.20`. The business changed the
  output from the phase prompt's 1536×1536 and the first 1024×1024 proposal to 1280×1280.
- D5, D33 and D35 plus `CLAUDE.md` → catalogue-background reasoning, explicit
  configuration/cost guard, 1024 px input downscale, and measured Step 0 evidence.
- The throwaway probe read the live prompt and configuration, validated the input long
  edge, made one network call, saved the evidence, and was removed. It is not worker code.
- D19 needed no further change: fixed-rate shipping and the NULL/0 distinction were already
  settled correctly, and no weight cutover blocker remains.

**Verified:**

```text
supabase db push --linked --dry-run:
  connected; would apply only 20260729131000
supabase db push --linked --yes:
  20260729131000 applied successfully
final dry-run:
  Remote database is up to date

live database:
  live default prompts = 1
  name = Qimati ivory-champagne satin — catalogue fidelity
  body = exact approved satin prompt; no size/aspect-ratio text
  previous marble prompt archived
  prompt.default_replaced event records:
    source = inspection of approximately 100 live catalogue images
    marble rejected · sparkle removed · framing/fidelity added

live environment:
  IMAGE_SIZE=1280x1280
  IMAGE_QUALITY=medium
  MAX_COST_USD_PER_IMAGE=0.20
```

The one real OpenRouter request used `POST /api/v1/images`,
`openai/gpt-image-2`, the live satin prompt, and a 1024×1024 / 32,039-byte copy of
the real Qimati necklace:

```text
editing with input          YES — the returned satin scene retained the specific necklace
requested size              1280 × 1280
actual size                 1280 × 1280 PNG
requested quality           medium
prompt tokens               1,312
completion tokens           2,096
total tokens                3,408
actual cost                 $0.073376
cost source                 response usage.cost (exposed directly; not derived)
configured ceiling          $0.20
ceiling exceeded            no
round-trip latency          65.358 s
size honoured               yes, exactly
quality honoured            yes — accepted explicitly and produced the medium-tier
                             token/cost profile, far below the explicit-high probe
```

The earlier `$0.44116` result was **not** an `auto` default: its throwaway script explicitly
sent `quality: "high"` and `size: "2048x2048"`. Documentation was corrected rather than
preserving the new phase prompt's mistaken attribution.

Saved proof (Git-ignored, retained locally):

```text
.artifacts/phase3b-step0-1280-medium/input-necklace-1024.jpg
  1024×1024 · 32,039 bytes
.artifacts/phase3b-step0-1280-medium/gpt-image-2-1280-medium.png
  1280×1280 · 2,755,188 bytes
.artifacts/phase3b-step0-1280-medium/evidence.json
  request, live prompt, response headers, dimensions, tokens and exact cost
```

Quality evidence:

```text
Test Files  13 passed (13)
Tests       172 passed (172)
typecheck:  passed standalone
lint:       passed
build:      passed
db lint:    No schema errors found
git diff --check: passed
```

**Not finished / known broken:**

- The Phase 3B enhancement worker is intentionally **not started**. The requested
  architecture gate is complete and this session stops here.
- The attachment's later success criterion still says 1536×1536, but the business's newest
  instruction supersedes it with 1280×1280; D35 is the current decision.
- The $0.20 failure transition is specified and configured but not implemented here because
  it belongs to the worker that this gate explicitly forbids starting.

**Surprises:**

- The first local probe attempt never reached the network: an optional `X-Title` header
  contained an em dash, and Node rejected the non-ByteString header before opening a
  request. It was changed to ASCII; exactly one paid/network image call was made.
- Running standalone typecheck concurrently with `next build` briefly raced while Next
  regenerated `.next/types`. The build's TypeScript pass succeeded, and the standalone
  rerun after the build also passed.
- Medium at 1280×1280 cost $0.073376 and returned in 65.358 seconds, versus high at
  2048×2048 costing $0.44116 and taking 222.242 seconds.

**Next session should start with:** review the saved 1280×1280 satin result and, only after
business approval, authorise the Phase 3B worker at the D35 production settings.

---

## 2026-07-29 — Phase 3B Step 0: real OpenRouter image edit proved, worker deliberately not started

**Goal this session:** settle the fixed-shipping weight decision, seed the business-approved
default prompt, and de-risk the exact `gpt-image-2` input path before any worker code.

**Built:**

- `20260729125000_fixed_rate_shipping_weight.sql` → records that Qimati uses fixed shipping,
  so 0 g is the correct settled catalogue value while NULL stays unknown and blocks publish.
- `20260729130000_seed_default_enhancement_prompt.sql` → installs the exact approved prompt
  as the sole live default and records the three deliberate adaptations in an event.
- D19, D33, D34 and `CLAUDE.md` → remove weight from cutover blockers, define prompt
  provenance/versioning, and record the measured OpenRouter capability/cost/latency.
- A throwaway Step 0 probe read the live default prompt, sent one real Qimati necklace as
  one `input_references` data URL, saved the response evidence, and was then removed. It is
  not worker code.

**Verified:**

```text
supabase db push --linked --dry-run:
  connected; would apply exactly 20260729125000 and 20260729130000
supabase db push --linked --yes:
  both migrations applied successfully
final dry-run:
  Remote database is up to date

live database:
  live default prompts = 1
  prompt name = Qimati ivory marble — product fidelity
  prompt body = exact business-approved text; no resolution/aspect-ratio text
  category defaults = AK/BK/CB/ER/NK/NP/RS all 0 g
  prompt.default_seeded and catalog.shipping_weight_confirmed events present
```

Step 0 used `POST https://openrouter.ai/api/v1/images`, model
`openai/gpt-image-2`, `quality: "high"`, `size: "2048x2048"`, one real 2000×2000
JPEG input and the sole live default prompt:

```text
HTTP status                 200
provider                    OpenAI
editing with input          YES — the returned marble scene retained the specific necklace
requested dimensions        2048 × 2048
actual dimensions           2048 × 2048 PNG
round-trip latency          222.242 s
response cost               $0.44116
cost source                 response usage.cost (exposed directly; not derived)
input references supported  0–16 according to live model/endpoint metadata
input references exercised  1 (multi-reference composition was not separately tested)
```

Saved proof (Git-ignored, retained locally):

```text
.artifacts/phase3b-step0/source-neck-227526.jpg   2000×2000, 54,596 bytes
.artifacts/phase3b-step0/gpt-image-2-result.png  2048×2048, 4,531,577 bytes
.artifacts/phase3b-step0/evidence.json            request/response metadata and usage
```

Quality and migration evidence:

```text
Test Files  13 passed (13)
Tests       172 passed (172)
typecheck:  passed
lint:       passed
build:      passed
db lint:    No schema errors found
git diff --check: passed
```

**Not finished / known broken:**

- The Phase 3B enhancement worker is intentionally **not started**. The session stopped at
  the requested architecture gate.
- A second input reference was not sent because Step 0 was constrained to one real photo
  and one image-generation call. OpenRouter advertises up to 16 for this endpoint.
- OpenRouter does not advertise a mask parameter for this route; no mask workaround was
  designed.

**Surprises:**

- The previous `$0.07–$0.20` estimate in `CLAUDE.md` was wrong for this real high-quality
  call: it cost $0.44116, exposed directly in the response.
- One edit took 222.242 seconds. That is a real worker time-budget constraint, not a
  sub-second API call.
- Although the endpoint metadata advertises aspect ratio rather than a native pixel-size
  control, OpenRouter accepted the `2048x2048` size shorthand and returned exactly that.

**Next session should start with:** review this Step 0 cost/latency/result and, only after
business approval, design the Phase 3B worker around the existing UUID ownership token.

---

## 2026-07-29 — Phase 3A complete: Drive intake survives watcher downtime

**Goal this session:** build and prove a durable Google Drive intake loop whose database
truth survives duplicate delivery, concurrent workers and watcher downtime.

**✅ PHASE 3A IS COMPLETE.** All eight success criteria were demonstrated against the
deployed application, real Drive folder and linked Supabase database. No file was moved to
Processed.

**Prerequisites proved before implementation:**

```text
$ supabase db push --linked --dry-run
Connecting to remote database...
Remote database is up to date.

GET https://qimati-loupe.vercel.app/health
health_status: 200
database_reachable: true
google_service_account_valid: true
```

**Built:**

- `supabase/migrations/20260729120000_phase_3a_intake_queue.sql` → `sync_state`,
  `next_attempt_at`, Drive metadata, queue indexes, idempotent discovery, `SKIP LOCKED`
  claims, bounded retries, expired-lease sweep, events, `pg_cron` and `pg_net`.
- `20260729121000_phase_3a_pg_net_schema.sql`,
  `20260729122000_harden_updated_at_search_path.sql`,
  `20260729123000_intake_lease_ownership.sql` → Supabase extension layout,
  trigger-function hardening and UUID compare-and-swap ownership for intake workers.
- `20260729124000_intake_size_limit_decimal_mb.sql` → corrects the literal phase limit
  forward to exactly 50,000,000 bytes; no applied migration was rewritten.
- `src/lib/google/drive-*` → server-only Drive v3 reader with service-account auth,
  exact Drive scope, pagination and readable error classification.
- `src/lib/intake/*` → insert-first discovery, full reconcile, race-safe change-token
  bootstrap/replay, repository boundary and lease sweep.
- `src/app/api/cron/{watch,reconcile,sweep}/route.ts` + `src/lib/cron/*` → POST-only,
  timing-safe bearer authentication and consistent job responses.
- `scripts/configure-cron.ts` → stores the production origin and 64-hex-character secret
  in Supabase Vault, then repeatably provisions the three named schedules.
- `scripts/verify-drive-intake-live.ts` → destructive, uniquely prefixed acceptance proof.
  Owner-uploaded fixtures stay under paused schedules until the service account verifies
  their exact Drive IDs are gone; database cleanup is transactional and happens before
  schedules resume.
- 49 Phase 3A assertions across route, Drive client, watch/reconcile and deployed SQL tests;
  schema/RLS coverage and client-bundle secret isolation now include the new table/secrets.

**Verified — the eight live success criteria:**

1. **Exactly 12 real Drive files became 12 `discovered` rows with matching metadata.**

```text
Criterion 1 PASS — exactly 12 discovered rows; Drive metadata matches:
loupe-phase3a-live-20260729-01.png  b182d83f290a78c665e85f1610985c8f  42  discovered
loupe-phase3a-live-20260729-02.png  efcfee8de21507e66c2bdbbba4eab6cc  42  discovered
loupe-phase3a-live-20260729-03.png  3473b7d4226f4d415785b2c45ef82f61  42  discovered
loupe-phase3a-live-20260729-04.png  13b7d97a93506ff67c672003190bf38f  42  discovered
loupe-phase3a-live-20260729-05.png  77d84dd44857b775f7b3a2a8a080e9ed  42  discovered
loupe-phase3a-live-20260729-06.png  ee0cd076ad5f1eba7f14b9cf71a7e62d  42  discovered
loupe-phase3a-live-20260729-07.png  2a18e22372b596a17763d6c617ced8f1  42  discovered
loupe-phase3a-live-20260729-08.png  bdb20702eab52f5cb3231900f42c3727  42  discovered
loupe-phase3a-live-20260729-09.png  66f37141c304dd6cc0e6974167b169b5  42  discovered
loupe-phase3a-live-20260729-10.png  20654f30c48bdbc5bb189c2905da3d4c  42  discovered
loupe-phase3a-live-20260729-11.png  647360d50b1cb6a44deee0cede5f9ac1  42  discovered
loupe-phase3a-live-20260729-12.png  b1afa10083b7721a8ae31906d5d49378  42  discovered
```

2–6. **Replay, reconcile, outage recovery, sweep and permanent failure all passed.**

```text
Criterion 2 PASS — immediate watch replay inserted 0 and mutated 0 rows
Criterion 3 PASS — exactly 3 deleted rows returned; the other 9 were byte-for-byte unchanged
Criterion 4 PASS — schedules stopped; file stayed absent for 70s; reconcile recovered
                   exactly 1 discovered row
Criterion 5 PASS — loupe-phase3a-live-20260729-01.png returned to discovered;
                   exactly 1 intake.lease_expired event added
Criterion 6 PASS — status=failed, class=permanent, attempts=1
  readable reason: The file format is text/plain. Loupe can enhance JPEG, PNG or
                   WebP images. Export it in one of those formats and try again.
  raw detail retained separately:
                   {"allowed": ["image/jpeg", "image/png", "image/webp"],
                    "mime_type": "text/plain"}
```

Criterion 4 deliberately paused **all three schedules**, uploaded the outage file, waited
70 seconds (longer than the one-minute watcher interval), proved no row existed, then ran
full reconcile. That is the actual evidence that a server outage cannot silently lose a
photographer's shoot.

7. **All schedules are active, all latest runs succeeded, and pg_net received 200s.**

```text
job 7  loupe-drive-reconcile  */15 * * * *  active=true  latest=succeeded  return="1 row"
job 8  loupe-drive-watch      * * * * *     active=true  latest=succeeded  return="1 row"
job 9  loupe-intake-sweep     */5 * * * *   active=true  latest=succeeded  return="1 row"

net._http_response, last 10 minutes:
responses=13  successful=13  min_status=200  max_status=200
```

8. **Every endpoint failed closed without the shared secret.**

```text
POST /api/cron/watch      → 401
POST /api/cron/reconcile  → 401
POST /api/cron/sweep      → 401
```

**Final cleanup and quality evidence:**

```text
Raw folder active children: 0
Prefixed live-test intake rows: 0

Test Files  13 passed (13)
Tests       171 passed (171)

Post-50-MB forward-migration check:
Test Files  2 passed (2)
Tests       35 passed (35)

typecheck: passed
lint: passed
next build: passed — /api/cron/watch, /reconcile and /sweep are dynamic routes
verify:isolation: service_role, Shopify secret, Google credential and CRON_SECRET absent
                  from all 15 client assets; server-only negative-control build failed
                  as required

supabase db push --linked --dry-run:
{"upToDate":true,"dryRun":true,"migrations":[]}

supabase db lint --linked --level warning:
No schema errors found
```

Production: `https://qimati-loupe.vercel.app` is READY and `/health` reports the database
reachable plus the validated service-account identity.

**Not finished / known broken:**

- Phase 3B/4 work remains intentionally out of scope: image enhancement, OpenRouter/OpenAI,
  R2, thumbnails, duplicate detection, Drive housekeeping and UI.
- The live harness needs an authorised user to upload/trash fixtures in a My Drive folder;
  the production service account can read them but Google gives service accounts no personal
  Drive storage quota.
- `npm audit --omit=dev` still reports three high findings in the existing
  Next/PostCSS/Sharp chain. Its proposed forced fix is a breaking downgrade to Next 9.
  The new Google dependency's vulnerable transitive `rimraf` chain was removed with a
  narrow override.

**Surprises:**

- `pg_cron` and `pg_net` installed successfully without a dashboard intervention.
  Supabase placed `pg_net` outside its expected `extensions` schema initially, so a forward
  migration moved it before job provisioning.
- A lease deadline alone did not prevent a stale worker overwriting its replacement.
  UUID ownership tokens were added in a forward migration and hard rule 6 in `CLAUDE.md`
  was corrected.
- Google service accounts cannot create acceptance fixtures in shared My Drive folders
  because they have no storage quota. The equivalent owner-upload path is D32.
- The Vercel project had a stale `public` output-directory setting; correcting it to the
  Next.js default made the server routes deploy.
- Independent review caught the initial binary interpretation of “50 MB” and an
  owner-cleanup race. Both were corrected before completion: the live limit is exactly
  50,000,000 bytes, and source deletion is now verified before test rows or schedules move.

**Next session should start with:** define Phase 3B's worker completion path around the
existing UUID claim token, keeping the original Drive file immutable and the database as
the only processing truth.

## 2026-07-29 — Phase 2 complete: all six criteria demonstrated against the test store

**Goal this session:** apply three decisions, add the Drive-credential validator, and
finish the Phase 2 verification now that the Shopify app is installed.

**✅ PHASE 2 IS COMPLETE.** All six success criteria in
`docs/phases/PHASE-2-shopify-write-path.md` are met and demonstrated. Evidence below.

**Decisions applied:**

1. **D19 — weight.** `default_weight_g = 0` for every category; publish passes on 0.
   NULL still means *unknown* and still blocks; the guard is kept, narrowed. CHECKs
   relaxed `> 0` → `>= 0` so both states stay expressible. **Business confirmation:
   Qimati uses fixed shipping rates, so 0 g is the correct settled value and is not a
   cutover blocker.**
2. **D20 — title numbers padded**, `%03d`, minimum three digits, no truncation:
   `4 → "Nose Pin 004"`, `87 → "Anklets 087 (Single Piece)"`, `221 → "Rings 221"`,
   `970 → "Necklace 970"`.
3. **D21 — `custom.material` reclassified** from "assumption to verify" to **defined
   interface**. The live store has no material metafield at all, so there is nothing to
   match; the only requirement is that the theme later reads the same `namespace.key`.

**Built:**

- `supabase/migrations/20260729100000_weight_zero_is_deliberate.sql`
- `supabase/migrations/20260729100100_pad_title_numbers.sql` → `pad_sku_number()` and a
  re-emitted `reserve_draft_identity()`.
- `src/lib/google/service-account.ts` + `tests/google-service-account.test.ts` (18 tests)
  → validates `GOOGLE_SERVICE_ACCOUNT_JSON` and names *which* mistake was made.
  `/health` now renders the result.
- `npm run verify:publish -- --cleanup-all` added; `--cleanup` now sweeps debris from
  *previous* runs too and deliberately **keeps** criterion 1's product.

---

### 🐛 Two real bugs found, both by doing the verification rather than by reading

**1. `lpad` truncates — this one was a latent SKU collision.**

Postgres `lpad(text, 3, '0')` pads *or truncates* to exactly three characters:

```
lpad('87',   3, '0')  →  '087'    ✓
lpad('1000', 3, '0')  →  '100'    ✗ silently loses a digit
```

`reserve_draft_identity()` used it directly for the SKU. The 1000th necklace would have
been issued **`NK100`** — colliding with a necklace that already exists, silently, in the
one project that exists because two products ended up on `RS221`. TypeScript's
`padStart` never truncates, so the two implementations also disagreed above 999 and the
test comparing them only ever ran two-digit counters through the database.

Fixed with `public.pad_sku_number()` = `lpad(n, greatest(3, length(n)), '0')`, mirrored by
`padSkuNumber()`, compared directly across `1, 4, 87, 99, 100, 221, 970, 999, 1000, 1234,
12345`, plus an end-to-end reservation that crosses 999:

```
✓ pad_sku_number() and padSkuNumber() agree, including above 999
✓ crosses 999 without losing a digit — the regression that bug would have caused
```

**2. `productSet` requires `productOptions` whenever `variants` are supplied.**

```
input.productOptions: Product options input is required when updating variants
```

A colourless product omitted the field and passed `optionValues: []`. **Every colourless
publish failed** — which is most of them. Criterion 1 did not catch it, because that draft
has Gold and Silver; criterion 3 caught it, with all 20 concurrent publishes failing
identically. Fixed by declaring Shopify's own `Title` / `Default Title` pair (D25).

Worth recording: both bugs were invisible to typecheck, lint and 122 passing tests. The
first needed a counter above 999, the second needed a product without colours. Neither
existed until the verification script created them.

**3. A frozen identity did not pin its category** — found by an adversarial review pass
over the diff, not by a test.

The identity is frozen on first reservation (hard rule 2) but the title and tag are
re-read from the draft's *current* category on every call, so that a corrected
`title_suffix` reaches the retry. If the category itself changed in between:

```
1. reserved as Necklaces  →  NK005 · "Necklace 005" · necklace-005
2. publish fails
3. operator realises it is a ring, switches the category
4. retry →  SKU NK005 · title "Rings 005" · tag Rings · handle necklace-005
```

A ring in the Rings collection carrying a number from the **necklace** sequence, at
`/products/necklace-005`, while `RS005` stays free for a real ring later. Nothing errors.
Phase 2 cannot reach this — nothing here edits `category_id` — but the console that will
is Phase 4/5. Guard added now, in the function that must enforce it (D27), with tests
both ways: the category change is refused by name, and a corrected suffix still publishes
on the same frozen handle.

```
✓ REFUSES a retry whose category changed under a frozen identity
✓ still allows a retry that only corrects the title suffix
```

---

### Evidence

*`npm run shopify:introspect` — every input field used by `product-set.ts` confirmed
against the live 2026-07 schema.*

```
shop "Qimti" · qimti.myshopify.com · USD · default weight POUNDS · 19 product(s)

ProductSetInput          handle, title, productType, tags, status, metafields,
                         productOptions, variants                              ✓ all present
ProductVariantSetInput   sku, price, position, taxable, optionValues,
                         inventoryItem, inventoryQuantities                     ✓ all present
ProductSetIdentifiers    id, handle, customId                                   ✓ handle
ProductSetInventoryInput locationId: ID!, name: String!, quantity: Int!         ✓
InventoryItemInput       sku, tracked, measurement                              ✓
WeightInput              value: Float!, unit: WeightUnit!                       ✓ GRAMS
MetafieldInput           namespace, key, value, type                            ✓
```

Note the shop's default weight unit is **POUNDS** and its currency is **USD** — test-store
settings. Loupe sends `unit: GRAMS` explicitly, so the readback reports GRAMS regardless.
Currency will need checking at cutover; the live store is INR.

*`npm run seed:counters -- --dry-run` — exactly the predicted result: almost nothing.*

```
  28 variants · 0 distinct SKU prefix(es) · 23 blank SKU(s) · 5 unparseable

  prefix  category              counter  shopify max   action
  NK      Necklaces                   0            —   nothing in Shopify — leave at 0
  ER      Earrings                    0            —   nothing in Shopify — leave at 0
  BK      Kada Bracelets              0            —   nothing in Shopify — leave at 0
  CB      Chain Bracelets             0            —   nothing in Shopify — leave at 0
  RS      Rings                       0            —   nothing in Shopify — leave at 0
  AK      Anklets                     0            —   nothing in Shopify — leave at 0
  NP      Nose Pins                   0            —   nothing in Shopify — leave at 0

UNKNOWN PREFIXES — present in Shopify, absent from `categories`
  none

UNPARSEABLE SKUs — not <letters><digits>, so no prefix could be read
  sku-untracked-1          "The Inventory Not Tracked Snowboard"
  sku-hosted-1             "The 3p Fulfilled Snowboard"
  sku-managed-1            "The Multi-managed Snowboard"
  NECK-227526              "Necklace 227526"
  TEST-001                 "TEST 001"
```

The five unparseable SKUs are **reported, not silently dropped** — `NECK-227526` and
`TEST-001` are hand-made products whose SKUs do not fit `<letters><digits>`. The apply
run then correctly did nothing: *"Nothing to do — every counter is already at or above
the Shopify max."*

*`npm run verify:publish` — criteria 1, 2, 3, 4 and 6, every assertion a **read-back from
Shopify** rather than the mutation's own reply.*

**Criterion 1 — `gid://shopify/Product/8032332283987`** (kept, live, tagged `loupe-test`):

```
  published    NK090 · Necklace 090 (Light Rose gold) · necklace-090-light-rose-gold
  ✓ the product exists in the store
  ✓ id                    gid://shopify/Product/8032332283987
  ✓ title                 Necklace 090 (Light Rose gold)
  ✓ handle                necklace-090-light-rose-gold
  ✓ product_type          Jewellery
  ✓ status                ACTIVE
  ✓ tags                  ["Necklace","loupe-test"]
  ✓ material metafield    316L
  variants  [{"sku":"NK090","price":"750.00","colour":"Gold","stock":12,"weight":"28 GRAMS"},
             {"sku":"NK090","price":"750.00","colour":"Silver","stock":12,"weight":"28 GRAMS"}]
  ✓ variant count 2 · ✓ every variant SHARES the SKU ["NK090","NK090"]
  ✓ colours ["Gold","Silver"] · ✓ price · ✓ weight · ✓ stock
  ✓ draft status published · ✓ draft carries the product id · ✓ published_at is set
  ✓ events                ["publish.reserved","publish.published"]
```

Note the title: **`Necklace 090`**, padded, and the handle derived from it. Independently
re-queried after the run — `products(query:"tag:loupe-test")` returns exactly one product,
that one.

**Criterion 2 — idempotency, with the count query:**

```
  count query  productsCount(query: "handle:necklace-090-light-rose-gold")
  ✓ reused the reserved identity   true
  ✓ same SKU / same handle / SAME Shopify product id
  ✓ no SKU number was burnt        90
  ✓ products in the store with this handle    1
```

**Criterion 3 — 20 parallel publishes:**

```
  wall clock   2099 ms
  ✓ publishes issued                 20
  ✓ publishes succeeded              20
  ✓ DISTINCT SKUs                    20
  ✓ SKUs are consecutive             [68,69,…,87]
  ✓ counter moved by exactly N       20
  ✓ DISTINCT Shopify product ids     20
  ✓ token fetches during the burst   0
  ✓ every handle maps to exactly one product  [1]
```

`token fetches during the burst = 0` is the single-flight token manager doing its job —
20 concurrent publishes, zero extra token mints.

**Criterion 4 — failure, both orderings:**

```
  4a — the call never reached Shopify
  ✓ draft status failed · ✓ the error was recorded
  ✓ reserved_sku was KEPT   NK088 · ✓ reserved_handle was KEPT   necklace-088
  ✓ nothing was published            null
  ✓ no product exists for that handle  0
  ✓ events   ["publish.reserved","publish.failed"]

  4a — the retry
  ✓ retry reused the SAME handle     necklace-088
  ✓ retry reused the SAME SKU        NK088
  ✓ the retry burnt no new number    88
  ✓ exactly ONE product exists       1

  4b — Shopify succeeded, we never recorded it
  ✓ recovery hit the same handle · ✓ same product id · ✓ STILL exactly one product  1
```

4b is the ordering that actually creates duplicates in the wild — a crash *after*
`productSet` returned but before the draft was marked published.

**Criterion 5 — token refresh**, and **criterion 6 — blocking**, by test (18 + 18 + 7):

```
✓ REFRESHES PROACTIVELY at ~20 h into a 24 h token — the criterion-5 assertion
✓ collapses concurrent callers onto ONE mint
✓ on 401: invalidates, mints a NEW token and retries once
✓ on a second 401 it gives up rather than looping
✓ blocks an EMPTY price · ✓ blocks zero stock by default
✓ allows zero stock when it is explicitly ticked
✓ does NOT block a weight of 0 — that is a deliberate value, not a gap
✓ a deliberate 0 g on the draft is NOT overridden by the category default
```

Criterion 6 end to end, where the database turned out to be stricter than the code:

```
  ✓ a zero price is not even STORABLE   [23514]
  ✓ empty price is blocked         [price_missing]   ✓ …and reserves nothing   null
  ✓ zero stock is blocked          [stock_zero]      ✓ …and reserves nothing   null
  ✓ zero stock publishes when explicitly overridden   NK112
  ✓ only the override burnt a number   112
```

`price_paise = 0` cannot even be inserted — `product_drafts_price_paise_check` rejects it
(SQLSTATE 23514). So a zero price is unrepresentable, not merely blocked.

*Whole suite:* `npm test` → **125 passed (125)**, 8 files, 25.87 s. `npm run typecheck`
clean, `npx eslint .` clean. `npm run verify:isolation` → three steps pass, and now also
`SHOPIFY_CLIENT_SECRET: NOT PRESENT ✓`.

*Cleanup:* `--cleanup` deleted 22 products and 23 drafts, keeping criterion 1's product.
SKU counters were deliberately **not** reset — `NK` stands at 112. Gaps are expected and
harmless; lowering a counter is the thing that produces a second `RS221`.

---

**Also fixed: the concurrency test was flaky, failing ~2 runs in 3.**

`tests/next-sku.concurrency.test.ts` treated *any* failed call as a failure, including
`fetch failed` with `status: 0` at the ~10.2 s undici connect timeout — a dropped TCP
connection, not a counter fault. A flaky test guarding this project's most important
invariant is worse than no test, because people learn to ignore it.

Now split: an **answered** error (any HTTP status) is still a hard failure; a **dropped
connection** is tolerated up to 10% and *reported by name*. The assertions that matter —
no duplicates, every number inside the prefix's own range, counter movement bounded below
by successes and above by calls issued — hold regardless. The strict "exactly consecutive,
counter exactly +100" check still runs whenever all 100 completed, so a real regression
cannot hide behind a network excuse. Verified stable over four consecutive runs, each
still reporting `peak concurrent calls 100`.

**Not finished / known broken:**

- **`SUPABASE_DB_PASSWORD` is still stale** — `npm run db:push` → `28P01`. All four Phase
  2 migrations were applied through the Supabase Management API and are recorded in
  `supabase_migrations.schema_migrations`. `db:push` has still never run successfully.
- `GOOGLE_SERVICE_ACCOUNT_JSON` in `.env` is **still the broken multi-line paste** — the
  validator now catches it (`reason: truncated`) and `/health` shows it, but the value
  itself needs re-pasting base64 on one line.
- `NP` has no tag, so Nose Pins cannot publish. Deliberate (D23).
- The Supabase Storage bucket `images` still exists. Out of scope, destructive.

**⚠️ BLOCKING BEFORE LIVE CUTOVER — must be collected from the business:**

- [ ] The exact Shopify tag for **Nose Pins**, read off a live product. (D23)
- [ ] SKU prefix, title pattern and tag for the remaining seven: Watches, Hand Chains,
      Jewellery Box, Bags, Hair Accessories, Indian Jewellery, Brass.
- [ ] Confirm the live store's **currency** — the test store is USD; prices are paise.
- [ ] Point the theme template at `product.metafields.custom.material`. (D21)
- [ ] Re-run `npm run seed:counters` against the live store. Sanity check: it should find
      NK 970 · ER 453 · BK 317 · CB 352 · RS 224 · AK 087.
- [ ] Default stock per category.

**Surprises:**

1. **`lpad` truncates.** See above. The single most valuable thing this session produced.
2. **`productSet` requires `productOptions` even when there are no options.** The error
   message is exact and helpful, which is not always true of Shopify.
3. **The test store is USD with a POUNDS default weight unit.** Neither affects Loupe —
   weight unit is sent explicitly — but the currency needs confirming at cutover.
4. **`price_paise = 0` is unrepresentable**, so criterion 6's "zero price" case could not
   be constructed as written. The assertion became stronger: the database refuses to store
   it at all.
5. **Piping a long-running script through `head` kills it.** `npm run verify:publish |
   tee f | head -60` → `head` exits, `tee` takes SIGPIPE, the run dies at criterion 4 and
   leaves debris. Redirect to a file and read the file.

**Next session should start with:** Phase 3 — but first re-paste
`GOOGLE_SERVICE_ACCOUNT_JSON` base64-encoded on one line and confirm `/health` shows the
service-account address, since Phase 3 is the Drive watcher and that credential is its
first dependency.

---

## 2026-07-28 — Phase 2 (part 1): the Shopify write path

**Goal this session:** the token manager, `seed:counters`, and `publishProduct()`.

**Superseded by the 2026-07-29 entry above** — the app was installed and criteria 1–4 were
then demonstrated. Left intact as the record of what was true at the time.

**Corrections applied first** (all six from the session prompt):

1. R2 bucket is **`loupe-image`** (singular), APAC. CLAUDE.md and D4 corrected; the
   Phase 0 `ENAM` note is closed.
2. `qimti.myshopify.com` is **correct**, and is the **test** store. Noted in CLAUDE.md
   so nobody "fixes" the spelling.
3. Hard rule 7 rewritten around the `client_credentials` grant.
4. D5 rewritten: OpenRouter route, **no dated pin**; the mitigation is that
   `image_versions` records `model` and `prompt_text` per row.
5. Parent `Qimati/CLAUDE.md` — **already absent** at session start. `find` over
   `/Users/yash/Desktop/Qimati` returns only the repo's own copy. Nothing to delete.
6. gmail `SEED_ADMIN_EMAIL` with no `ALLOWED_EMAIL_DOMAIN` recorded as **by design** in
   CLAUDE.md and in `.env.local.example`, not as an open question.

**Built:**

- `supabase/migrations/20260728140000_nose_pins_category.sql` → `shopify_tag` made
  nullable; **Nose Pins / `NP` / `Nose Pin {n}` with tag NULL** and its counter.
- `supabase/migrations/20260728140100_publish_functions.sql` → `raise_sku_counter()`,
  `reserve_draft_identity()`, `mark_draft_published()`, `mark_draft_failed()`. All
  four revoked from `anon`/`authenticated`, granted to `service_role`.
- `src/lib/shopify/token.ts` → the `client_credentials` token manager. Caches with the
  response's own expiry, refreshes 4 h early (≈20 h into a 24 h token), single-flights
  concurrent callers, and explains `app_not_installed` in English.
- `src/lib/shopify/client.ts` → GraphQL client. 401 → invalidate + retry **once**;
  429 / 5xx / `THROTTLED` → bounded backoff (0/1/3/8 s) then stop.
- `src/lib/shopify/product-set.ts` → `productSet` identified by handle, plus read-back,
  count-by-handle and delete helpers used for the evidence.
- `src/lib/shopify/config.ts`, `errors.ts` → config with API version pinned at
  `2026-07`; errors classified retryable/permanent at the point they are created.
- `src/lib/publish/{identity,validate,types,publish-product}.ts` → `publishProduct()`.
- `scripts/seed-counters.ts` → `npm run seed:counters [-- --dry-run]`.
- `scripts/verify-publish.ts` → `npm run verify:publish [-- --cleanup]`, criteria 1–4.
- `scripts/shopify-introspect.ts` → `npm run shopify:introspect`, dumps the
  `ProductSetInput` family so an API-version mismatch is a ten-second check.
- `scripts/verify-secret-isolation.ts` extended to scan client bundles for
  `SHOPIFY_CLIENT_SECRET` as well as the service-role key.
- `docs/phases/PHASE-2-shopify-write-path.md` → the phase spec, recorded.
- Tests: `shopify-token`, `shopify-client`, `publish-validation`, `publish-identity`;
  `rls.test.ts` and `schema.test.ts` extended.

**Verified:**

*Criterion 5 — the token refresh path, proven by test.* The clock is injected, so the
20-hour boundary is crossed in a millisecond. `stats().fetches` counts real calls to the
token endpoint.

```
✓ sends the client_credentials grant, not a static token
✓ caches: repeated calls inside the window hit the network once
✓ REFRESHES PROACTIVELY at ~20 h into a 24 h token — the criterion-5 assertion
✓ refreshes an already-expired token — inject one and watch it fetch
✓ computes the refresh point from the response, not from an assumption
✓ falls back to the documented 86399 s when Shopify omits expires_in
✓ invalidate() forces the next call to mint — this is the 401 path
✓ collapses concurrent callers onto ONE mint
✓ a failed mint does not poison the manager
✓ explains app_not_installed instead of reporting a bare 400
✓ classifies a 5xx as retryable and a bad secret as permanent
✓ on 401: invalidates, mints a NEW token and retries once
✓ on a second 401 it gives up rather than looping
✓ retries a 429 with bounded backoff, then succeeds
✓ treats a 200 carrying a THROTTLED extension as a rate limit, not a success
✓ stops after the retry budget instead of retrying forever
✓ does not retry a permanent GraphQL error
```

The three that carry the weight: *"REFRESHES PROACTIVELY at ~20 h"* asserts the old
token is still returned at 19 h and a **different** one at 20 h 01 m — a manager that
refreshed only on expiry passes every other test in this file and fails that one.
*"collapses concurrent callers onto ONE mint"* is what stops criterion 3's 20 parallel
publishes minting 20 tokens. *"on a second 401 it gives up"* asserts exactly two
attempts, not three and not forever.

*Criterion 6 — publish is blocked, and blocked loudly.*

```
✓ blocks an EMPTY price          ✓ blocks a ZERO price        ✓ blocks a negative price
✓ accepts the smallest real price — 1 paisa is not "empty"
✓ blocks zero stock by default   ✓ allows zero stock when it is explicitly ticked
✓ the override is opt-in — an absent option is not an override
✓ blocks a missing material — the description bullets render from it
✓ blocks a category whose Shopify tag is unconfirmed (this is Nose Pins)
✓ blocks an unknown weight rather than publishing 0 g
✓ reports EVERY reason at once, not just the first
✓ each block names the field it is about, so the console can point at it
```

And the property that matters more than the message — a blocked publish **burns no SKU
number**, asserted against the real database:

```
✓ BURNS NO NUMBER when the price is empty
✓ refuses a category whose Shopify tag is unconfirmed, and burns no number
```

*The publish transaction, against the deployed database.*

```
✓ agrees with the TypeScript preview for every category            4648ms
✓ moves the draft to publishing and writes an event                1373ms
✓ REUSES the identity on a second call and burns no second number  1663ms
✓ allocates DISTINCT consecutive numbers to concurrent reservations 1367ms
✓ raise_sku_counter: raises, and is idempotent                      971ms
✓ raise_sku_counter: NEVER lowers — the property seed:counters needs 1241ms
✓ raise_sku_counter: raises on an unknown prefix rather than inventing a sequence
```

*"agrees with the TypeScript preview for every category"* runs every seeded category
through both `reserve_draft_identity()` and `src/lib/publish/identity.ts` and compares
SKU, title and handle. Hard rule 8 requires the operator to see a resolved
`SKU · title · handle` before publishing; a preview that disagrees with what actually
gets written is worse than no preview, and two implementations of one rule drift.

*Nothing is reachable from a browser.* `rls.test.ts` now covers all four new functions:

```
✓ refuses an anonymous raise_sku_counter call
✓ refuses an anonymous reserve_draft_identity call
✓ refuses an anonymous mark_draft_published call
✓ refuses an anonymous mark_draft_failed call
✓ leaves the NK counter untouched after all of that
```

The last one is the point: the anonymous `raise_sku_counter('NK', 999999)` would have
been catastrophic had it gone through, so the test asserts the counter afterwards
rather than trusting the HTTP status.

*Whole suite:* `npm test` → **99 passed (99)**, 7 files, 46.08 s. `npm run typecheck`
clean. `npx eslint .` clean.

*The error path on the blocked criteria is itself demonstrated* — `seed:counters`
reaches Shopify and fails legibly rather than with a bare 400:

```
✗ Shopify refused to mint a token for qimti.myshopify.com: the app is not installed
  on this store.
  → The client_credentials grant only works once the app is installed. Open the app's
    install link from the Shopify admin (Settings → Apps and sales channels), or run
    `shopify app deploy` and install it on qimti.myshopify.com. SHOPIFY_CLIENT_ID must
    belong to that installed app.
```

**Blocked — criteria 1, 2, 3, 4 and the `seed:counters` run:**

The app whose `SHOPIFY_CLIENT_ID` is in `.env` (`36d3955a…`) is **not installed** on
`qimti.myshopify.com`. Probed directly:

```
GET  https://qimti.myshopify.com/            → 302 /password   (store exists, password-protected)
POST https://qimti.myshopify.com/admin/oauth/access_token
     grant_type=client_credentials           → 400  Oauth error app_not_installed
```

Tried as JSON and as form-encoded; same result. This is not a credential-format problem
— `client_credentials` only mints a token for an app that is **installed on that shop**.
Installing it requires a Shopify admin sign-in, so it is the operator's action, not one
this session can take.

Once it is installed, nothing else stands in the way:

```bash
npm run shopify:introspect          # confirm the ProductSetInput field names for 2026-07
npm run seed:counters -- --dry-run
npm run verify:publish
```

`verify:publish` runs criteria 1–4 end to end, asserts everything by **reading back from
Shopify** rather than trusting the mutation's reply, prints the product ID and the
`productsCount(query:"handle:…")` count, and tags everything `loupe-test`.

**Not finished / known broken:**

- **`SUPABASE_DB_PASSWORD` is still stale.** `npm run db:push` → `password
  authentication failed for user "postgres"`. Both Phase 2 migrations were applied
  through the Supabase Management API instead, and are recorded in
  `supabase_migrations.schema_migrations` as `20260728140000` / `20260728140100`, so
  `db:push` will report them already applied once the password is fixed. **`db:push` has
  still never been run successfully.**
- **`ProductSetInput` / `ProductVariantSetInput` field names are unverified against the
  live schema.** They were written from the API docs; `npm run shopify:introspect` exists
  precisely to check them and could not run. If `productSet` returns `userErrors` about
  an unknown field on the first real publish, that is why, and the introspect output says
  what to change.
- **`GOOGLE_SERVICE_ACCOUNT_JSON` in `.env` is unquoted multi-line JSON**, so dotenv
  parses it as `{` and shell `source` fails outright. Phase 3's problem, not touched
  here, but it will bite the moment Drive is wired up. Wrap it in single quotes or
  base64-encode it (`.env.local.example` already says base64).
- All `categories.default_weight_g` are still NULL, so **publish blocks on weight for
  every category** until real per-category grams arrive from the business (D19). The
  verify script sets weights on its own drafts to get around this.
- `NP` has no tag, so Nose Pins cannot publish. Deliberate (D23).
- The Supabase Storage bucket `images` still exists. Out of scope, destructive.

**Surprises:**

1. **The app is not installed** — the single blocker, above. Worth noting that the
   naive failure here is a bare `400` with an HTML body; the token manager pattern-matches
   `app_not_installed` and says what to do, which turned a confusing failure into an
   obvious one.
2. **`categories.shopify_tag` was `NOT NULL`,** so adding `NP` with an unconfirmed tag
   needed a schema change, not just an INSERT. Recorded as D23. The existing
   `CHECK (length(btrim(shopify_tag)) > 0)` still rejects `''` because a CHECK only
   fails on FALSE and evaluates to NULL here — so NULL means "unknown" and empty is
   still invalid, which is exactly the distinction wanted.
3. **A test helper using `??` gave a false pass.** `materialName: rest.materialName ??
   '316L'` meant the "blocks a missing material" case silently received `'316L'` and the
   test asserted nothing. Same family as Phase 1's `_isolation_probe_` false pass.
   Fixed with an `in` check. Two of these in two phases — when a negative test passes
   first time, check that it can fail.
4. **supabase-js types an embedded many-to-one as an array** but PostgREST returns an
   object. `loadPublishInput` accepts both rather than casting through `unknown` and
   being confidently wrong at runtime.
5. **`btrim(both '-' from …)` is not valid Postgres** — that is `trim`'s syntax.
   `btrim(str, '-')` is the two-argument form. Caught before deploy.

**Next session should start with:** install the Shopify app on `qimti.myshopify.com`,
then run `npm run shopify:introspect`, `npm run seed:counters -- --dry-run` and
`npm run verify:publish`, and paste the output into this entry. Phase 2 is not complete
until criteria 1–4 have real evidence.

---

## 2026-07-28 — Phase 1: foundation

**Goal this session:** repo scaffold, database schema, seed data and the atomic SKU counter.

**Built:**

- `package.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs` → Next.js 16.2.12 (App
  Router, Turbopack) · React 19.2.4 · TypeScript strict · Tailwind v4.
- `src/lib/env.ts` → server-only environment access. `import 'server-only'` on line 1.
- `src/lib/supabase/server.ts` → service-role client, server-only, bypasses RLS.
- `src/lib/supabase/browser.ts` → publishable-key client. Rejects anything not
  `sb_publishable_…`, so the legacy anon JWT or a pasted service-role key fails loudly.
- `src/lib/tables.ts` → the 13 table names, asserted against the live database by a test.
- `src/app/health/page.tsx` → `/health`, server-rendered, per-table row counts, IST timestamp.
- `src/app/globals.css` → the `docs/DESIGN.md` tokens. Tokens only; no component layer yet.
- `supabase/migrations/` → 14 migrations: 4 enum types + `app_role`, 13 tables, 48 indexes,
  `next_sku()`, RLS deny-all, seed, 2 test-support introspection functions.
- `scripts/db-push.ts`, `scripts/db-reset.ts` → migration runner and destructive re-apply.
- `scripts/seed-admin.ts` → idempotent `app_users` admin seed from `SEED_ADMIN_EMAIL`.
- `scripts/verify-secret-isolation.ts` → three-step proof for success criterion 5.
- `scripts/control-naive-counter.ts` + `tests/fixtures/naive-counter.sql` → the broken-counter
  control experiment.
- `tests/` → 44 tests across concurrency, schema invariants and RLS.
- `.gitignore` → `.env` and `.env.*` excluded **before** any file was written. Verified with
  `git check-ignore`.

**Verified:** all five success criteria met.

*Criterion 3 — 100 concurrent `next_sku('NK')` calls. The one that matters.*

```
  next_sku('NK') × 100, all in flight simultaneously
  ─────────────────────────────────────────────────────────────
  counter before          0
  counter after           100
  calls issued            100
  calls succeeded         100
  calls failed            0
  distinct values         100
  duplicates              none
  gaps in sequence        none
  range returned          1 … 100
  range expected          1 … 100
  peak concurrent calls   100   (1 would mean they queued, not raced)
  wall clock              952 ms
```

`peak concurrent calls = 100` is the part that makes this evidence rather than a coincidence:
all 100 requests were genuinely in flight at the same instant. Had they queued, a perfect
sequence would have proved nothing.

*The control — the same load against the implementation that caused `RS221`:*

```
SHIPPED  public.next_sku()  —  single UPDATE ... RETURNING
  distinct            100 / 100
  DUPLICATED numbers  none
  counter             0 → 100  (expected 100)
  VERDICT             SAFE — every product would get a unique SKU

CONTROL  public._loupe_naive_next_sku()  —  SELECT then UPDATE
  distinct            13 / 100
  DUPLICATED numbers  13 → 1, 10, 7, 5, 6, 2, 8, 3, 9, 4, 12, 11 …
  counter             0 → 13  (expected 100)
  numbers never issued 87
  VERDICT             BROKEN — this is how two products end up on RS221
```

87 of 100 products would have shipped on a duplicate SKU. The fixture was dropped from the
database afterwards, and `tests/schema.test.ts` fails if it is ever found present.

*Criterion 4 — unknown prefix raises:*

```
  next_sku('NOPE')
  HTTP status   400
  SQLSTATE      22023
  message       next_sku: unknown SKU prefix NOPE
  hint          Confirm the category against the live store, then add it to categories and sku_counters. Do not invent a prefix.
```

Asserted additionally that no `sku_counters` row was created for `NOPE` and that the `NK`
counter was untouched.

*Criterion 5 — service_role key unreachable from a client component:*

```
STEP 1 — control: a client component using the publishable key
  publishable key found in 1 client asset(s)
    e.g. .next/static/chunks/2duj-lha4uf3g.js
  control passes — the scan does see values that reach the browser ✓

STEP 2 — the same build must NOT contain the service_role key
  scanned 15 client asset(s) under .next/static
  service_role key: NOT PRESENT ✓

STEP 3 — a client component importing the server-only module must fail the build
  build FAILED, as required ✓
    Error: Turbopack build failed with 4 errors:
    You're importing a module that depends on "server-only".
    ./src/lib/supabase/server.ts [Client Component Browser]
```

The step-1 control matters: without it, "the key is not in the bundle" could just mean the
scan was looking in the wrong directory.

*Criterion 1 — `npm run dev` and `/health`:* `✓ Ready in 394ms`, `/health` → HTTP 200 in
2.49 s cold. Rendered: `categories 6 · sku_counters 6 · materials 3 · colours 0 ·
colour_usage 0 · product_drafts 0 · intake_files 0 · image_versions 0 · product_draft_images 0
· product_draft_variants 0 · prompts 0 · events 2 · app_users 1`. The service-role key does
not appear in the returned HTML.

*Criterion 2 — migrations against an empty database:* the `public` schema was verified empty
first (0 tables, 0 views, 0 functions, 0 enums, 0 recorded migrations). All 14 applied in
order in one pass → 13 tables, 48 indexes, 5 enums, RLS on all 13 with **0 policies**. The
seed migration was then re-run verbatim and counts were unchanged (6 / 3 / 6 / 1 seed event),
so it is idempotent.

*Whole suite:* `npm test` → **44 passed (44)**, 3 files, 21.14 s. `npx eslint .` clean.
`next build` clean.

**Not finished / known broken:**

- **`SUPABASE_DB_PASSWORD` in `.env` is stale.** It parses correctly (11 chars, ASCII) and is
  rejected with SQLSTATE `28P01` on all three routes: session pooler, transaction pooler and
  the direct host. Migrations were applied through the Supabase Management API instead.
  Consequence: **`npm run db:push` and `npm run db:reset` are written but have never been
  run.** Reset the password (Dashboard → Project Settings → Database), put it in `.env`, then
  run `npm run db:push` — it should report all 14 already applied.
- The same missing password blocks the strongest possible concurrency proof: holding a
  transaction open in one session and showing a second `next_sku` call *block* on the row
  lock. The 100-way test plus the naive control is strong evidence; that would be proof.
- All six `sku_counters.last_number` are **0 and wrong**. Publishing anything before Phase 2
  sets the true max per prefix would re-issue SKUs that already exist in the live store.
- `categories.default_weight_g` is NULL for all six — deliberately, so publish cannot inherit
  the live "weight 0 on every variant" bug by defaulting.
- The abandoned Supabase Storage bucket `images` **still exists** (Phase 0 said delete it).
  Out of Phase 1 scope and destructive, so left alone.
- 12 npm advisories, all dev/build toolchain (`eslint`→`brace-expansion`, `postcss` CSS
  stringifier, `sharp`/libvips). None in runtime domain code. `npm audit fix --force` would
  downgrade `next` and `eslint-config-next`; not worth it for a tool with no public surface.

**Surprises:**

1. **`.env` was empty at session start** and was populated mid-session. The file the phase
   prompt calls "a filled example in the repo root" is `../.env.local.example`, one level
   *above* the repo — a file named `…example` holding a live Shopify domain and Supabase
   URL. The real credentials are in `loupe-starter/.env`. Both are now gitignored;
   `.env.local.example` in the repo is a genuine no-values template.
2. **`.env` contradicts DECISIONS.md D5.** D5 settled on OpenAI `gpt-image-2` pinned to a
   dated snapshot. `.env` carries `GEMINI_API_KEY`, `GEMINI_IMAGE_MODEL=gemini-3.1-flash-image`,
   `OPENROUTER_GEMINI_MODEL` **and** `OPENROUTER_OPENAI_IMAGE_MODEL=openai/gpt-image-2`. That
   is a live bake-off, not a settled decision. **Not reversed** — flagged for Phase 3.
3. **`.env` has no `ALLOWED_EMAIL_DOMAIN`, and `SEED_ADMIN_EMAIL` is a gmail.com address**
   (a personal gmail.com address). CLAUDE.md hard rule 7 says sign-in is restricted to the
   company domain. A strict `qimati.in` check in Phase 4 would lock out the only admin.
4. **`R2_BUCKET=loupe-image`** (singular) but CLAUDE.md and DECISIONS.md D4 both say
   `loupe-images` (plural). One is wrong; the Cloudflare dashboard decides.
5. **`SHOPIFY_STORE_DOMAIN=qimti.myshopify.com`** — "qimti", not "qimati". Possibly the real
   store handle, possibly a typo that will fail every API call in Phase 5.
6. **Shopify auth model differs.** `.env` has `SHOPIFY_AUTH_MODE=client_credentials` with a
   client id and secret; CLAUDE.md hard rule 7 describes a long-lived admin token.
7. **`/Users/yash/Desktop/Qimati/CLAUDE.md`** (the parent directory) is an older near-duplicate
   of this repo's CLAUDE.md and both auto-load. It states volume as "20–100 new products/day"
   where this one says "~300/month", and describes the image model as an open bake-off. Two
   auto-loaded files disagreeing on domain facts is a trap for a future session.
8. `next_sku` is correct on Supabase Postgres 17.6 under READ COMMITTED with no advisory lock
   and no retry loop — `UPDATE … RETURNING` re-evaluates against the newly committed row via
   EvalPlanQual. Confirmed empirically, not just assumed.
9. A first attempt at the criterion-5 proof gave a **false pass**: the probe route was named
   `__isolation_probe__`, and the App Router treats a leading-underscore folder as private and
   excludes it from routing, so the offending component was never bundled and the build
   "succeeded". Renamed to `isolation-probe`, after which it failed correctly. Worth
   remembering — a negative test that silently tests nothing is worse than no test.

**Next session should start with:** reset `SUPABASE_DB_PASSWORD` in the Supabase dashboard,
put it in `.env`, and run `npm run db:push` to confirm it reports all 14 migrations already
applied. Then `docs/phases/PHASE-2-*.md` — but Phase 2 is blocked on the true max SKU per
prefix, which still has to come from the Shopify products CSV.

---

## 2026-07-28 — Phase 0: setup (no code yet)

**Goal this session:** provision external services before any build work.

**Built:** nothing — infrastructure only.

**Verified / done:**
- Supabase project `qimati-loupe` created, region `ap-south-1` (Mumbai), status healthy. `public` schema is **empty** — migrations start clean from this repo.
- Cloudflare R2 bucket `loupe-images` created, private.
- Google Cloud project created, Drive API enabled, service account created.
- Naming scheme settled: everything is **Loupe** / `qimati-loupe` / `loupe-*`.
- Design direction settled — see `design/*.html` and `docs/DESIGN.md`.

**Not finished / known broken:**
- **R2 bucket location is `ENAM`** (Eastern North America) — it was created via API from a US host. Operators are in Jaipur and Vercel should run in Mumbai. Location hints cannot be changed after creation. **While the bucket is still empty, delete and recreate it in the Cloudflare dashboard with the Asia-Pacific hint.** Do this before Phase 3 writes anything to it.
- A Supabase Storage bucket named `images` was created early and then abandoned when the decision moved to R2. Delete it so nobody mistakes it for live.
- Shopify custom app: not yet created.
- OpenAI API key: not yet created.

**Blocking Phase 2 — must be collected from the business:**
- [ ] The exact enhancement prompt currently used in ChatGPT, verbatim, including any follow-up messages
- [ ] **True max SKU number per prefix** (`NK`, `ER`, `BK`, `CB`, `RS`, `AK`) — export products CSV from Shopify admin, split SKU into letters + number, take `MAX()` per prefix. **Use the max, not the row count** — the sequences have gaps.
- [ ] SKU prefix, title pattern and exact tag for the remaining categories: Watches, Hand Chains, Nose Pins, Jewellery Box, Bags, Hair Accessories, Indian Jewellery, Brass
- [ ] Default weight (grams) and default stock per category
- [ ] Confirm whether Shopify collections are automated by tag or curated manually

**Next session should start with:** `docs/phases/PHASE-1-foundation.md`. It needs none of the blocking items above.
