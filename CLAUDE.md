# Loupe — Qimati Listing Console

Internal tool for Qimati (qimati.in), a wholesale jewellery Shopify store in Jaipur. It replaces a manual process where one person enhanced photos across five ChatGPT tabs and hand-typed every Shopify listing.

**Stack:** Next.js (App Router) + TypeScript · Supabase Postgres · Cloudflare R2 · **self-hosted VPS**

**One app, four faces (D136):** the same deploy answers on `qimati-eng.site` (Home: health lights,
numbers, the read-only assistant), `loupe.qimati-eng.site` (listing), `qc.qimati-eng.site` (Order QC,
Labels) and `ship.qimati-eng.site` (Dispatch). `src/proxy.ts` picks the face from the Host header and
redirects a screen to the host that owns it; the face table is `src/lib/faces/faces.ts`. One Google
sign-in with a `.qimati-eng.site` cookie covers all four. `FACE_DEV=home npm run dev` shows one face
locally; without it every screen is allowed.

⚠️ **Production is `https://loupe.qimati-eng.site` on the Qimati VPS, deployed automatically on
every push to `main`** (`YashChoudhary13/loupe-starter`): a crontab poller on the server
(`scripts/autodeploy.sh`, every minute) pulls `main` and runs `scripts/deploy.sh`. It moved off Railway on 2026-09-01 (D119);
`loupe-starter-production.up.railway.app` is dead — never point anything at it. An idle Vercel
project and a `.vercel/` link also exist and are *not* production.

### Production server — read before touching deployment

- **Access:** host IP, user and password are in the gitignored `.env.server` (`SERVER_IP`,
  `SERVER_USER`, `SERVER_PASSWORD`) — never commit them or paste the IP into tracked files; the
  repository is public. This Mac's SSH key is installed, so `ssh $SERVER_USER@$SERVER_IP` works
  without the password. Ubuntu 26.04, 2 vCPU, 3.7 GB RAM + 2 GB swap, passwordless sudo.
- **Neighbours:** `packaging.qimati-eng.site` (:8787) and `linkedin.qimati-eng.site` (:8788) run
  on the same box as `systemd` units `qimati` and `inpulse`, and `print.qimati-eng.site` (:8790,
  nginx site `office-print-relay`) runs there too. Do not touch their nginx sites, units or
  directories.
- **Domain:** `loupe.qimati-eng.site`, Cloudflare-proxied A record → nginx (`deploy/loupe.nginx.conf`,
  TLS from certbot, auto-renewed) → Next.js on `127.0.0.1:3000`.
- **Layout:** `~/loupe/repo` = checkout of `main` (source only) · `~/loupe/releases/<stamp>-<sha>/`
  = one built tree per deploy (last 3 kept) · `~/loupe/current` → the release being served ·
  `~/loupe/shared/.env` = runtime variables, symlinked into every release.
- **Environment variables live ONLY in `~/loupe/shared/.env`** (`.env.railway` here is the
  local mirror — change both). After editing: `sudo systemctl restart loupe`. `NEXT_PUBLIC_*`
  values are baked in at build time, so changing one needs a redeploy, not just a restart.
- **Process:** `systemd` unit `loupe` from `deploy/loupe.service`. `sudo systemctl status loupe`,
  logs `journalctl -u loupe -f` (journald, rotates).
- **Deploy:** push to `main` → within a minute the crontab poller `scripts/autodeploy.sh` sees
  `origin/main` move → `scripts/deploy.sh` on the server: `npm ci`,
  `next build` into a fresh release (~75 s measured), reinstall the unit + nginx config from `deploy/`,
  atomic symlink switch, restart, health check on :3000, automatic rollback if it never answers.
  A failed build leaves the running release untouched. Manual: `ssh … 'cd ~/loupe/repo &&
  git pull -q && bash scripts/deploy.sh'`. Tests are not a gate (see D119).
- **`deploy/` is the source of truth** for the unit and nginx config — `deploy.sh` reinstalls them
  every run, so change them in git, never by hand on the server.
- **GitHub Actions** (`.github/workflows/deploy.yml`) does the same over SSH and is only a
  visible status check: the account was billing-locked on 2026-09-01 so the job never starts.
  Repo secrets `DEPLOY_SSH_KEY` / `DEPLOY_KNOWN_HOSTS` / `DEPLOY_HOST` are set; the key's
  `authorized_keys` entry is a forced command (pull `main`, run `deploy.sh`) and can do nothing
  else. `deploy.sh` holds a lock and skips a sha that is already live, so the two paths never
  collide. Deploy log on the server: `~/loupe/shared/autodeploy.log`.
- **Everything that knows the public URL** (repoint all of it if the domain ever changes):
  `AUTH_BASE_URL` and `CRON_BASE_URL` in the server `.env`, both the Loupe host
  (`https://loupe.qimati-eng.site`) for now; the four face hosts are constants in
  `src/lib/faces/faces.ts` and `deploy/loupe.nginx.conf`; the `loupe_cron_base_url` vault secret
  (`npm run cron:configure` on the server); Shopify webhook callbacks (shopify-reconcile re-registers
  them); the R2 CORS origin stays `https://loupe.qimati-eng.site`
  (`npm run r2:cors -- --origin https://loupe.qimati-eng.site`); the Google OAuth redirect URI
  `https://loupe.qimati-eng.site/api/auth/google/callback` (Google Cloud console, by hand);
  `LOUPE_BASE_URL` in `worker/.env` on the GPU laptop. Every face signs in through that one Loupe
  callback; the session cookie is on `.qimati-eng.site` either way (D136).
  **Moving `AUTH_BASE_URL` to the Home origin (`https://qimati-eng.site`) is a later step**, in this
  order: add `https://qimati-eng.site/api/auth/google/callback` in the Google console first, then
  edit `~/loupe/shared/.env` (and `.env.railway`) and `sudo systemctl restart loupe`, then re-check
  sign-in and sign-out. After that switch, rolling back to any pre-platform release needs
  `AUTH_BASE_URL` reverted first.
**Volume:** ~300 products/month, 1–2 images each

---

## Session protocol — follow this every session

**First action of every session:** read `docs/PROGRESS.md`. It is the only reliable record of what exists and what state it is in. Do not infer progress from the code alone — half-finished work looks identical to finished work.

**Also read** `docs/DECISIONS.md` before changing any architectural choice. Decisions in there were made deliberately; if you think one is wrong, say so and ask, don't silently reverse it.

**Last action of every session:** append an entry to `docs/PROGRESS.md` using the template at the top of that file. Do this even if the session was short or went badly — a recorded failure is worth more than a gap.

**Whenever you make a decision the phase prompt didn't specify** — a library choice, a schema change, a workaround for something that didn't behave as documented — append it to `docs/DECISIONS.md` with one line of reasoning.

**Never mark a phase complete** until every success criterion in its prompt file has been met *and demonstrated*. Record the evidence in `docs/PROGRESS.md`. "It ran without errors" is not evidence.

---

## What it does

New stock is photographed on a phone and sent from the **/enhance** page (D143) as a batch; the batch sends itself once every photograph is uploaded (D179). An
external enhancer — Claude Code on the Canada VPS, running the `enhance` skill — claims the batch
through `/api/agent/jobs`, matches each piece against the catalogue, renders it through the Codex
image tool, and delivers the finished images to `POST /api/agent/images` (D142) with a tag
(`needs_review`, `ready`, `restock`) and, for a restock, the old SKU and a listing suggestion. They
land in the console's Pending grid as ready images; an operator groups them into products, picks
category / material / colours, types a price (or clicks **Use suggestion**), and publishes to
Shopify. The console's own **Upload images** is the third door, for a finished image made
elsewhere. A tracking page surfaces what needs a human; Shopify webhooks (D102) push admin-side
changes back into Loupe in seconds. **Loupe itself never calls an image model and has no Drive
inbox** (D144). It calls a text model in three places only: the Home assistant (D149), Find's
reading of a parcel photograph (D173), and the design labels written to `qimati.design_labels` after
Save draft and Publish for the store search (D177, `src/lib/design-tags/`).

**Every photograph of a batch is tracked (D170):** a batch is worked in passes, a photograph that did not land goes back
to the queue (three tries; none counted for a used-up limit or a lost sign-in), and /enhance shows which are done, the
server's Claude and Codex limits, its log, and a sign-in card. The page sends the server fixed requests only, never text to run.

A photograph that still arrives without a render — an operator's Identify or Restock decision on
an older upload — goes to the console as it is, original selected, carrying a "Not enhanced" note.
**Identify** (D110) and **Restock** (D112) remain for those uploads; the matching runs on the owner's
Windows GPU laptop (`worker/`, D111) through `/api/worker/*`, and Loupe owns every write.

Of the twelve fields on a product, only **two** need human judgement: **category** and **price**. Everything else is derived.

**Dispatch** (`/dispatch`, D135) is the last step after QC: operators stage courier tracking numbers against
orders marked In progress in Shopify, group orders that share a parcel, and push — Loupe fulfils each order
with carrier and number and Shopify notifies the customer. It is the only place Loupe writes to orders.

**Print slips** (`/dispatch/print`, D146) comes before it: every open paid order without a slip yet, marked
HOLD / CLUB / PACK by the packing-list rules (`src/lib/slips/plan.ts`, the same rules as the owner's Mac
`packlist`), printed from the browser in one click; the click records the batch and marks the PACK and CLUB
orders In progress in Shopify (`fulfillmentOrderReportProgress`). The second place Loupe writes to orders. Needs
`read_customers` (added 2026-10-10) for the customer-account identity key.
A slip with a booked number prints with its courier label or waits red (D225). Mizoram, Assam and Nagaland go by Delhivery only (D226).
A parcel photographed in a TRACKING window on its booked number counts as taken: the 10-minute job fulfils it without the courier's scan (D229).
A photograph whose order number cannot be read is matched by phone number, PIN code and name; at 23:55 the team is told what was not picked up (D230).
**Who prints new slips by themselves (D239):** `AUTO_PRINT_VIA=chrome` = the office PC's `?auto` window; `agent` = the minute job `/api/cron/agent-print` makes each batch a PDF
(Chrome and `poppler-utils` on the server) and the office PC's print agent prints it through the print relay. Never both: on `agent` every `?auto` door is refused. A new batch needs the PC's word (30 s old at most, on, ready, not paused).
**Special customers** (`/dispatch/customers`, D227, D230) lists and edits the customers with special cases: their own courier (a `Courier:` tag on the
Shopify profile), the saved address for an order that has none (`Address:Saved`), and a packing note printed on every slip (`loupe.packing_note`).

**Find** (`/find` on the Loupe face, D173) is the support desk's look-up, built for many chats at once. One field:
an order number shows the photograph of the packed parcel with the order and its tracking number in a strip on top
(Enter copies the picture with the strip burnt in); a product code shows the phone photograph the listing was made
from. The packing desk adds the day's parcel photographs on `/find/parcels`; each is read by Claude Haiku on the Home
key and shown under an order only when the order number read from the slip is a Shopify order **and** the slip's PIN
code is that order's (and, once the order has a tracking number, the courier sticker is not clearly another one).
Everything else waits under "To check" for a person to type the number. The tracking number always comes from Shopify
at the moment of the look-up, never from the photograph. **Find writes nothing to Shopify.** A parcel photograph shows
a buyer's name and address: an order's card is drawn only for the whole number typed, and full photographs are served
by `/api/find/photo` by row id to a signed-in operator, never by a storage key.

**Home** (`/home` on `qimati-eng.site`, D137) shows a health light per service (Loupe, Packaging,
LinkedIn, the bot's n8n workflows, DTDC reachability, Supabase, Shopify), five numbers (orders today,
paid unfulfilled, awaiting QC, awaiting tracking, open shortages) and an assistant that answers from
those facts and seven read tools. **The assistant never writes** to Shopify, the website, products,
discounts, customers or orders; its only actions are three WhatsApp-bot calls behind a confirm card,
hidden until the bot's webhooks exist.

---

## Domain facts (verified against the live store — do not guess these)

### Categories

Category drives the SKU prefix, the title, the tag and therefore the collection. **Each prefix has its own number sequence.**

| Category | SKU prefix | Title pattern | Shopify tag |
|---|---|---|---|
| Necklaces | `NK` | `Necklace {n}` | `Necklace` |
| Earrings | `ER` | `Earrings {n}` | `earrings` |
| Kada Bracelets | `BK` | `Bracelet Kada {n}` | `kada` |
| Chain Bracelets | `CB` | `Chain Bracelet {n}` | `cb` |
| Rings | `RS` | `Rings {n}` | `Rings` |
| Anklets | `AK` | `Anklets {n} (Single Piece)` | `anklets` |
| Nose Pins | `NP` | `Nose Pin {n}` | `NP` |
| Watches | `WH` | `Watch {n}` | `watch` |
| Hand Chains | `HC` | `Hand Chain {n}` | `Hand Chain` |
| Indian Jewellery | `INJ` | `Indian Pendant Sets {n}` | `INJ` |
| Hair Jewellery | `HJ` | `Hair Jewellery {n}` | `HA` |
| Waist Chains | `WC` | `Waist Chain {n}` | `Waist Chain` |
| Jewellery Box, Bags, Brass | **TBD — ask before inventing** | | |

**Sub-categories (D183).** A category may have sub-categories (`category_subcategories`); when it has
active ones, every product must pick one (`subcategory_missing` blocks Save draft and Publish), its
`shopify_tag` goes out beside the category tag and its `title_label` fills the title ending.
`categories.product_type`, `default_description` and `default_material` (NULL = the jewellery
behaviour) are what a non-jewellery category sets. **Jaipur Bags (`JBG`, title `Jaipur Bags {n}`,
tag `JBG`, six sub-categories) is in the live database since 2026-12-02**
(`scripts/jaipur-bags-category.sql`, run by the owner; taxonomy `lb` Luggage & Bags, read from Shopify).
Before rolling the app back past D183, set the category inactive: the older app would publish a bag as jewellery.
**D237:** Men's Jewellery (`MJ`) requires a type (Necklaces, Chain Bracelets, Rings, Kada Bracelets, Earrings), sent as `MJ-Ring` and so on: never the plain
tag, which would put the piece on the shop's Rings page too. `title_label` NULL leaves the title alone; `shopify_tag` NULL means the sizes decide (kadas, D236).
**D185:** `categories.material_choices` / `material_label` replace the three metals with the category's own chips
(Jaipur Bags: Block / Screen / Digital Print, field "Print", required on Draft and Publish, stored as `custom_material`,
written as a tag since D187 the way `304`/`316L`/`Brass` are, `custom.material` cleared), and `category_subcategories.default_description` is each sub-category's
standard text, the print wherever `{print}` stands. Jaipur Bags keeps `default_material` (cotton) for the app before
D185 only; the D185 app ignores a default where choices exist.
**D236: Kada Bracelets must say its size:** Small (2.2 to 2.4), Regular (2.4 to 2.6), or the sizes 2.2 / 2.4 / 2.6 with their own stock. These are
three sub-category rows; the third has no title ending and no tag of its own, its tags come from the sizes (`src/lib/publish/kada-size.ts`: up to 2.4
Small, from 2.4 Regular). The shop's Size filter on Kada Bracelets reads the tags `Small` and `Regular` exactly. The SEO title does not change.
**D238:** the fourth choice is `Adjustable` (open cuffs, wire coils): it stands instead of a size, sends the tag `Adjustable` and no size tag. `fitType()` turns that
tag into `custom.fit_type` for the page's Fit Type filter: Adjustable with the tag, Non-adjustable for every other kada. Rings keep their own rule (D235).

`NP` was added in Phase 2 with `shopify_tag` **NULL**, then confirmed from all 20 live Nose Pin
products as exact tag `NP` on 2026-08-01. Publish still refuses any future category whose tag is
null rather than guessing one — an invented tag drops the product out of its collection silently,
which is worse than a blocked publish.

**`{n}` is zero-padded to a MINIMUM of three digits, in the SKU *and* in the title.** Confirmed against live data:

```
   4 → NP004 · "Nose Pin 004"        87 → AK087 · "Anklets 087 (Single Piece)"
 221 → RS221 · "Rings 221"          970 → NK970 · "Necklace 970"
```

A minimum, never a fixed width — `1000` stays `1000`. ⚠️ Postgres `lpad(n, 3, '0')` **truncates**, so `lpad('1000', 3, '0')` is `'100'`; use `public.pad_sku_number()`, which wraps the length in `greatest(3, length(n))`. Bare `lpad` here issues the 1000th necklace `NK100` and collides with an existing product, silently. See D20.

Existing tags are inconsistent (`cb` vs `Necklace` vs `anklets`). **Match the existing tag exactly.** Collections appear to be tag-driven, so a "tidier" tag would silently drop the product out of its collection.

⚠️ **Every product also needs a second tag, `NEWEST`** — stated by the business on
2026-07-30 after reviewing the first console-published product, then confirmed against
Necklace 970, Earrings 453, Chain Bracelet 353 and Anklets 087 in the live catalogue.
The exact all-caps casing is load-bearing: a near-miss (`Newest`, `newest`, `New`)
publishes successfully and drops the product out of its collection silently.

⚠️ **A third tag, the material — `304`, `316L` or `Brass` — is written automatically** from the
selected material (2026-08-28). The theme's product-card badge ("Material badge (Qimati)",
top-right of the image) and the material collections read exactly these tags; the 28
products published on 27 Aug 2026 had no badge for this reason and were re-tagged by hand.
A custom material is not a store tag and is never written as one.

**SEO title and meta description are written on publish** (D118, 2026-08-28):
`Wholesale <material> <Category> — <n> | Qimati` plus a ≤160-character description. Always send
title and description together — Shopify's `SEOInput` replaces the whole object.

Titles take an **optional free-text suffix**: `(Adjustable)`, `(Huggies)`, `(Single Piece)`, `(Light Rose gold)`. Title is *not* purely category + number.
**D240:** the optional chip **Finish: Matte** writes `(Matte Finish)` into that suffix, always last: `(Small) (Matte Finish)`. No column of its own: the words are the record.

`product_type` is currently `jewelery` / `Jewelery` / blank. Write `Jewellery` consistently on new products.

### Materials

The normal choices are **`304`**, **`316L`**, **`Brass`**. The operator may enter a
one-off custom material when needed; it stays on that product draft and does not silently
expand the global suggestions.

Write the material to the metafield **`custom.material`** (`single_line_text_field`) — a defined interface, not a guess: the live store has no material metafield at all today, so Loupe is establishing it. The theme template must later read the same `namespace.key`. See D21.

Write clean `descriptionHtml` containing Qimati's six standard bullets, with the selected
material in the first bullet. The operator may rarely edit the default as plain text.
Escape it before producing HTML; never accept raw HTML or reproduce the WhatsApp CSS
classes (`class="_aupe copyable-text xkrh14z"`) and `<h5>` tags found in the old catalogue.
See D50, which supersedes D6.

### Colours

Product options. Free text, remembered, ranked by usage **per category** (Necklaces → Gold/Silver; Rings → Red/White/Green). Owner request, 15 September 2026: newly created drafts use separate option SKUs and matching Shopify Barcode values, e.g. `AK011-C-GOLD` and `AK011-C-SILVER`. Existing drafts keep the shared parent SKU under their `legacy` scheme; do not bulk rewrite printed stock. See D123 and `docs/BARCODE-LABELS.md`.

The console renders these names as **visual swatches**: category-ranked remembered colours
first, followed by the stable jewellery palette. Gold, Silver and Rose Gold use distinct
metallic treatments; split names such as `Red / White` use a split swatch. Keep the normalised
name as the accessibility and audit label—never replace it with an opaque hex code. Unknown
custom vocabulary must look custom rather than being assigned a plausible but false colour.

Publish the option with Shopify's exact native name **`Color`**. Link every value to the
`shopify.color-pattern` category metafield and the `shopify--color-pattern` metaobject Shopify
materialises when a merchant selects one of the Color menu's **Default entries**. Reuse an
existing merchant entry before creating one. Loupe may create only known solid palette colours
because flattening a split, patterned, or unknown colour would silently misrepresent the product.
The app therefore requires `read_metaobjects` and `write_metaobjects` in addition to its product
and inventory scopes. **Watches are the exception (D147):** Shopify's Watches category has no
`shopify.color-pattern`, so the same `Color` option links to `shopify.dial-color` there, with the
same saved colour entries (`colourMetafieldFor` in `src/lib/shopify/colour-options.ts`). Hair Bands
(`aa-2-14-13`) has no plain Color field either, so the `HJ` category (Hair Jewellery, prefix `HA` until D155 on 2026-10-17; the tag stays `HA`) sits on its parent Hair
Accessories (`aa-2-14`), which has it (D153). Shopify exposes no public standard-definition template for this category
type, so a new store must activate it once in Admin: on any categorized draft product, add Color,
select one Default entry, and save. Each category must carry its official Shopify taxonomy id.

Each selected product image may optionally be assigned to one colour. A colour can own at most
one image because Shopify variants have one featured media reference, while unassigned images
remain shared product media. Assigning a second image to the same colour moves that assignment.

Stock may be set independently for every colour. `product_draft_variants.stock`
is authoritative; the old parent `product_drafts.stock` value is only a
compatibility mirror when options exist. Publish blocks when the **sum** of the
option rows is zero unless the operator explicitly allows zero stock.

Normalise on save (trim, collapse spaces, Title Case) and fuzzy-match on entry, or the vocabulary rots into `Rose Gold` / `rose gold` / `Rosegold` within a month. An admin merge tool is required, not optional.

### Numbered tray choices

Some photographs show a tray/box of separately numbered pieces (often 30 rings).
The customer chooses the visible number, so these publish as one Shopify option
named exactly **`Number`**, with values `1` through the operator-selected count
and independent stock per number. New-policy numbered variants use `<parent>-N-<number>`; existing legacy drafts retain shared parent SKUs. A product uses one option mode at a time: no option,
`Color`, `Number`, or `Size`; a tray number already identifies the exact visible piece,
so Loupe does not multiply it by a second colour dimension. The console supports
up to 100 numbered choices on one product.

### Every series in ascending order (D234)

Owner's rule, 2026-12-23, for all of Qimati (`operations/rule.md` in the company memory, `qdb get operations/rule`):
sizes, numbers, S/M/L and initials are always shown ascending (6 7 8, never 8 6 7), however they were picked.
`src/lib/publish/variant-order.ts` is the one place that decides the order; use it wherever options are written
to Shopify. Colours keep the operator's order. Do not sort inside the draft save: the editor compares what it
typed with what was saved, and a different order would autosave forever.

### Ring sizes

Ring sizes publish as one Shopify option named exactly **`Size`**, with independent stock
per selected size. New-policy variants use `<parent>-S-<size>` with the same value in Barcode; existing legacy drafts retain shared parent SKUs. The console offers numeric sizes
4 through 30 as quick choices but also accepts trimmed custom values such as `4.5`, `US 7`,
or `Adjustable`; it must not force one country's sizing system. Size labels are compared
case-insensitively after collapsing whitespace so the same size cannot appear twice.

### Known damage in the live data

- `Rings 221` and `Rings 222 (Adjustable)` **both carry SKU `RS221`** — the hand-maintained counter collided. `RS218`, `RS220` and `RS222` are missing from the sequence.
- Handles like `rings-224set-of-10-different-rings-for-750-copy` — products are created by duplicating old ones, and Shopify's `-copy` suffix survives in the public URL.
- Variant weight is `0` on every product. Qimati uses fixed shipping rates, so this is the
  correct value and does not affect fulfilment.

---

## Hard rules

These are the things that break the business if they're wrong.

**1. SKU numbers come from an atomic Postgres counter — never from querying Shopify's max.**
*(Amended by D101: a drafted, never-published product may release its number into the
`freed_skus` pool when its category is corrected; `reserve_draft_identity()` drains the pool
before minting. The counter itself still only moves forward.)*
Shopify enforces no uniqueness on SKU; it accepts collisions silently. Drafts, deletions and in-flight writes make any "current max" query lie. The counter is the source of truth. The console may *display* a predicted SKU, but the authoritative number is allocated server-side inside the publish transaction. This is not a theoretical concern — see `RS221` above.

*As built (Phase 1):* `public.next_sku(p_prefix text) returns integer`. One `UPDATE … RETURNING`, which takes the row lock; concurrent callers serialise automatically. Raises SQLSTATE `22023` on an unknown prefix rather than inventing a sequence. `EXECUTE` is revoked from `anon` and `authenticated` so nobody can burn numbers from a browser. **Never rewrite it as a SELECT followed by an UPDATE** — measured, that returns 13 distinct numbers for 100 concurrent products. `tests/next-sku.concurrency.test.ts` asserts the shape of the *deployed* function, not just the migration file. `product_drafts.reserved_sku` and `reserved_handle` are additionally UNIQUE as a database-level backstop.

**2. Publishing is idempotent by handle.**
Reserve SKU + handle → record `publishing` → call `productSet` identified by handle → mark published. A retry reuses the **same** handle so `productSet` updates rather than creating a second product.

**3. The database says what is true, never the storage.**
Insert the DB row **before** any work is attempted. An object's presence in R2 never means "unprocessed" — the DB says what's true. `drive_file_id` (a synthetic `manual:<id>` / `upload:<id>` / `agent` identity since D144) is UNIQUE, so a repeated upload is always safe.

**4. Retries are bounded, then a human looks.**
One initial attempt plus exactly three retries after 1m, 2m and 5m; a failed fourth total attempt becomes `failed` and shows its error for a human. Never infinite — one corrupt file would retry forever and burn credit. Classify errors as *retryable* (429, 5xx, timeout, network) or *permanent* (corrupt file, unsupported format, too large, model refusal). Permanent errors skip retries entirely. A response that exceeds a configured cost ceiling is not retried; the completed paid result follows its stage-specific review/fallback rule.

**5. Alert on age, not status.**
300 images is not 300 products. A file that is `enhanced` but ungrouped is normal — it's waiting for an operator. The same file ungrouped after 24 hours is a problem. Status-based alerting cries wolf and people stop reading it.

**6. Crashed workers self-heal via leases.**
A worker claiming a row sets `lease_expires_at` **and receives a UUID `lease_token`**.
Every completion compares that token before changing state, so a worker that wakes after
expiry cannot overwrite the replacement worker's claim. A sweeper clears both ownership
fields and returns expired leases to the queue. Without the deadline, one crash strands a
file forever; without the token, a stale worker can corrupt the worker that recovered it.

**7. Secrets never reach the browser.**
All Shopify, Drive, image-model and R2 calls are server-side. This tool publishes to a live store.

**Shopify auth is the OAuth `client_credentials` grant, not a static `shpat_` token.** The app is a Shopify-managed install; `SHOPIFY_CLIENT_ID` + `SHOPIFY_CLIENT_SECRET` are exchanged at `POST https://{shop}/admin/oauth/access_token` for an offline access token that **expires in 24 hours** (`expires_in: 86399`). Consequences that are easy to get wrong:

- There is no long-lived token to paste anywhere. Anything that fetches a token once at boot works today and silently stops publishing tomorrow.
- The token must be cached with its expiry, refreshed **proactively** (Loupe refreshes 4 h before expiry, so ~20 h into a 24 h token), and a `401` must mean *invalidate, refresh, retry once* — not fail.
- Concurrent publishes must share **one** in-flight token fetch, or twenty parallel publishes make twenty token calls.
- The client id and secret are **not** the token. Never log or persist the minted token.

*As built (Phase 2):* `src/lib/shopify/token.ts`. Clock and `fetch` are injectable so the refresh path is provable without waiting a day — `tests/shopify-token.test.ts`.

*As built (Phase 1):* every table has RLS **enabled with zero policies**, which in Postgres is a default deny — the publishable key can read and write nothing, and that is enforced by the database rather than by remembering to be careful. `service_role` bypasses RLS and is reachable only through `src/lib/supabase/server.ts`, which starts with `import 'server-only'`; a client component importing it fails the build. `npm run verify:isolation` proves the Supabase service-role key *and* the Shopify client secret are both absent from the client bundle.

**Console sign-in is Google sign-in against the `app_users` table.** `ALLOWED_EMAIL_DOMAIN` is deliberately unset and `SEED_ADMIN_EMAIL` is deliberately a gmail.com address — **this is by design, not a bug.** Membership of `app_users` is the authorisation rule. A strict `qimati.in` domain check would lock out the only admin. Do not "fix" this.

**8. Never block publish silently.**
Block on empty/zero price, and on zero stock unless explicitly ticked. Show the resolved `SKU · title · handle` as a read-only preview before publish, so a wrong category is visible.

*As built (Phase 2):* `src/lib/publish/validate.ts` returns **every** reason at once, each naming the field it is about, and a blocked publish reserves nothing — it burns no SKU number. Five blocks: empty/zero price, zero stock (unless ticked), missing material, unknown weight, unconfirmed category tag. The same invariants are raised again inside `reserve_draft_identity()`, so nothing that reaches the database another way can route around them.

**NULL and 0 are different values and always will be.** `default_weight_g` NULL means
*nobody has said* and blocks; 0 means *someone said zero* and publishes as 0 g. Use `??`,
never `||` — `||` discards a deliberate 0 for being falsy. Every category's default is 0
because Qimati uses fixed shipping rates; weight is not part of its shipping calculation,
so 0 g is the correct settled value and not a cutover item. See D19.

---

## Image enhancement

**Loupe does not enhance images (D144, 2026-10-10).** The describer/image-model pipeline, its
OpenRouter route, prompt versions, the art director, redo jobs and the `/prompts` and `/models`
screens were retired. Every product image is rendered outside Loupe by Claude (the `enhance`
skill: per-piece prompt, restock match, live stock read, review against the owner's taste) and
delivered through D142/D143. Nothing in Loupe uses OpenRouter any more: the Home assistant's chat
model is called on the Claude API with `HOME_CLAUDE_API_KEY` (D149).

**Redo (D242, was Re-enhance D145):** every picture in the editor has **Redo**, before and after the product is saved. It asks what is wrong, in any words, and queues a `redo` Enhance job that is taken before waiting batches. The job carries his words, the phone photograph and `current`, the version on his screen (`agent_jobs.redo_version_id`). Claude compares the two and corrects the picture by an edit (`~/.claude/skills/enhance/redo.py`, runbook "Redo jobs"), delivers with `replaces=<intake id>`, and `replace_intake_image_from_agent` appends the new version, selects it and repoints every draft that showed the old one. His answer under the picture starts "Understood:". The re-push after a swap leaves Shopify's stock alone. A published product is refused.

What stays true:

- `image_versions` still records `model` and `prompt_text` on every generated row, so any
  published image from the pipeline era traces back to what produced it (D5). The `prompts`,
  `app_config` and `image_redo_jobs` tables are kept as history and are not read by the app.
- An agent delivery is an ordinary ready upload: `source='manual'`, `status='enhanced'`, the
  original selected, `ai_bypassed: true` in its event, plus the six `agent_*` columns (D142).
- A photograph that reaches the console without a render carries a "Not enhanced" note
  (`select_original_as_enhanced`); Tracking lists it under **Not enhanced** until it is grouped.
- `register_published_originals` still excludes `source='manual'`: products published from agent
  deliveries add no reference to the restock matcher (D142 consequences; follow-up pending).

**Production cron:** Supabase `pg_cron` + `pg_net` against the `loupe_cron_base_url` /
`loupe_cron_secret` vault secrets — *not* a platform scheduler. The remaining jobs are
`loupe-shopify-reconcile` (03:00 IST), `loupe-retention` (03:30 IST) and `loupe-match-register`
(Sunday 02:00 IST). `npm run cron:configure` on the server upserts those and unschedules the
retired `loupe-drive-watch`, `loupe-drive-reconcile`, `loupe-intake-sweep` and
`loupe-image-enhance`; run it once after the D144 deploy or the old jobs keep hitting 404s
every minute.

---

## Storage

- **D205: explicit server storage option.** `IMAGE_STORAGE_DRIVER=local` selects private atomic envelope files on
  the existing Singapore server; unset/`r2` retains R2. All callers share one factory, including colour export.
  Signed GET/HEAD/PUT links on the configured HTTPS Loupe host keep browser uploads, Shopify and runners working;
  there is no unsigned object directory or R2 fallback. Read `docs/IMAGE-STORAGE.md` for configuration, envelope
  format, capacity/backup gates, upload expiry before final copy, and rollback after local writes. Installing the
  code does not perform or authorize cutover. Keep authoritative files outside releases, public files and cache.
- **Cloudflare R2** bucket **`loupe-image`** — singular, private, the durable store. The Console's pictures are served by Loupe itself at stable authenticated URLs, `/api/images/<id>?size=thumb|preview|full` (D165, on main since D175): `<id>` is an `image_versions` row, or with `&kind=phone` an `agent_job_photos` row (the phone photograph behind a render: `orig` in the editor, a photo's detail in Enhance). The route checks the operator's session, fills a disk cache on the VPS (`IMAGE_CACHE_DIR`, default 2 GB / 30 days, least recently read first, swept by the nightly retention run, which touches only its own `<id>.<size>` files) from R2 on the first request and sends `Cache-Control: private, immutable`, so the browser keeps every picture. `preview` (long edge 1280 px, WebP) is rendered on demand and lives only in that cache; the big-picture view opens on it and loads the exact stored bytes only behind **Full size**. Presigned URLs remain for Shopify's fetch at publish (`src/lib/console/publish.ts`), Restock, Identify, Tracking and the Enhance grid's thumbnails, and the machine APIs that download photographs; Find has its own route (D173).
  *Confirmed 2026-07-28 against the Cloudflare dashboard: the live bucket is named `loupe-image`, location **APAC**, created 28 Jul.* `.env` was right; earlier drafts of this file and D4 said `loupe-images` and were wrong. The Phase 0 note about an `ENAM` bucket needing recreation is also resolved — the surviving bucket is APAC.
- **Supabase is the database only.** Do not use Supabase Storage; a `loupe-images` bucket there was created and abandoned early on.
- Paths: `manual/{upload_id}/original.{ext}` + `thumb.webp` (ready uploads and agent deliveries),
  `intake/{job_id}/{photo_id}.{ext}` (phone photographs for an Enhance job, D143),
  `parcels/{yyyy-mm-dd}/{id}.{ext}` + `.thumb.jpg` (photographs of packed parcels, D173; kept, no retention yet),
  and the retired worker's `originals/{intake_file_id}.{ext}` / `versions/{intake_file_id}/v{n}.png` for history.
- Generate a ~50 KB thumbnail beside every image. The queue grid uses thumbnails, never full images.
- **Retention:** delete *generated* versions ~7 days after publish. Shopify serves the published image from its own CDN thereafter. **Originals are never deleted** — not by retention, not by discard (D109, 2026-08-21); they are the SKU matcher's references.

---

## Conventions

- TypeScript strict. No `any` in domain logic.
- Server-side secrets only; no service keys in client bundles.
- Every state transition writes a row to `events` — every listing must trace back to its source photo, prompt and version.
- Money in **paise** (integer), never floats.
- Timestamps `timestamptz`, UTC. Display in Asia/Kolkata.
- Migrations in `supabase/migrations/`, never hand-edited schema. Apply with `npm run db:push`.
  During the server-3 move (D203), do not apply migrations while a rehearsal or final copy is running.
  After cutover, run them on server 3 from `~/loupe/current`, whose `LOUPE_DB_URL` names the local database.
  The old Mac/server-1 Supabase settings are rollback material. The migration writes
  `~/.local/state/loupe/server3` on those two machines, making implicit direct-Postgres calls refuse.
  Explicit source comparison/cron-unschedule commands still read Supabase. Never remove the marker to run an old
  writer; only the completed rollback removes it. Server-3 timed jobs use `bash scripts/cron-install.sh`,
  not Supabase's `npm run cron:configure`.
- One commit per meaningful unit of work, with a message that explains *why*.

## Environment

The working credentials file is **`.env` in the repo root** — gitignored, live production
values. `.env.local` also works and overrides it. `.env.local.example` is the committed
template and must never contain real values; keep it in sync when you add a variable.

There is a second file at `../.env.local.example`, one level **above** this repo, which
despite its name holds real values. It is outside the repo and is not the source of truth.

**Multi-line values must be base64 or quoted.** dotenv terminates an unquoted value at
the first newline, so raw multi-line JSON silently becomes `{` — every presence check
passes and the failure surfaces much later, somewhere unhelpful.
(`GOOGLE_SERVICE_ACCOUNT_JSON`, the Drive folder ids and every enhancement variable left with D144;
`GOOGLE_OAUTH_*` is sign-in and stays.)

**The active Shopify environment is LIVE.** The 5 September progress record and
this task's environment inspection identify `961b9d-2.myshopify.com` as the live
qimati.in store. `qimti.myshopify.com` was the historical test store; do not assume
`.env` still targets it. Inspect the configured host without printing credentials
before any store or database test. Existing concurrency tests reset counters and
must not be run against production. Use an isolated local database for counter
proofs. The confirmed malformed SKUs `NK7801`, `BK3367` and `AK0834` remain excluded
from sequence maxima (D69).

`SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_DB_PASSWORD` are different credentials. The
service-role key is a JWT for the PostgREST API; it cannot authenticate a Postgres wire
connection, which is what `db:push` and the direct-connection tests need.

Home needs `HOME_CLAUDE_API_KEY` (plus `HOME_CLAUDE_WORKSPACE_ID` when the key is not tied to
one workspace), `N8N_URL`, `N8N_API_KEY`, `HOME_N8N_WORKFLOWS` (JSON label → id) and optionally
`HOME_CHAT_MODEL` (a Claude API model id, default `claude-haiku-5-5`, run at maximum effort); the bot actions need `BOT_REPORT_WEBHOOK_URL`, `BOT_STAFF_TEXT_WEBHOOK_URL`,
`BOT_WEBHOOK_SECRET` and stay hidden without them. `FACE_DEV` is dev-only. Find's parcel reader (D173) uses the same
`HOME_CLAUDE_API_KEY` / `HOME_CLAUDE_WORKSPACE_ID`; without the key every parcel photograph waits for a person.
Design labels (D177) use the same key too; `DESIGN_LABELS=off` turns them off. Their vocabulary is a generated copy of the
search project's: refresh it with `node scripts/design-tags-sync.mjs <search>/config/taxonomy.json <search>/scripts/label.py`.

**Club QC (D168):** the same customer's open paid orders (the Print slips rules, `clubsOf` in `src/lib/qc/club.ts`) open on
one Order QC screen with one scan field; each order keeps its own checklist, a scan counts in the oldest unfinished order
that needs the piece, an order already passed shows ticked. A held order whose slip rides in the parcel is packed with it, and an order
checked earlier must be brought: its slip's order barcode is scanned before the club passes (D228). When a checklist passes with missing pieces Loupe posts the
order number and pieces to `BOT_MISSING_WEBHOOK_URL` (bearer `BOT_WEBHOOK_SECRET`); the bot offers staff Create / Cancel.

## UI

`docs/DESIGN.md` holds the design tokens and component rules. `design/console-mockup.html` and `design/tracking-mockup.html` are the visual reference — open them before building any screen. Build with **shadcn/ui + Tailwind**, themed to those tokens.

Authenticated screens stay current through the shared event-cursor heartbeat in
`src/components/live/LiveActivity.tsx`: one server-authorised, image-free check every four seconds
while visible, plus an immediate catch-up on focus. Do not replace it with current-total comparison
(a complete start→finish cycle can occur between polls), full queue polling (it re-signs and
re-downloads every thumbnail), browser-side Supabase access (RLS deliberately denies it), or a
blanket `router.refresh()` that can overwrite client editor state. The global capsule shows queued
and enhancing work; ready/failure notifications link to Console or Tracking. See D83.

## Verifying

Don't report a phase done on "it ran". Each phase has explicit success criteria in `docs/phases/`. Meet those, and paste the evidence into `docs/PROGRESS.md`. For anything touching SKU allocation, prove it **under concurrency** — parallel publishes must never collide — not just on a single happy-path call.
