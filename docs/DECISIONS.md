# Decisions

Settled architectural choices and the reasoning behind them. **Read before changing anything structural.** If you believe a decision is wrong, say so and ask — do not silently reverse it.

Append new decisions as you make them. Format: what was decided, why, and what was rejected.

---

### D1 — The operator picks the category; nothing guesses it

Automatic classification was considered and rejected. An anklet and a chain bracelet are the same object at different lengths and cannot be told apart from a photograph. Folder-per-category and printed QR cards were also rejected — the first invites misfiling, the second adds work at the shoot.

Category is a single click from someone already looking at the image. Because each category owns its own SKU sequence, a misclassification produces a wrong SKU *and* corrupts the sequence for everything after it, so the cost of a wrong guess is high.

**Consequence:** the Drive folder needs no structure at all. One flat folder.

---

### D2 — SKU numbers come from an atomic counter, never from Shopify

`SELECT max(sku)` then `+1` is exactly what produced the live duplicate `RS221` on two different products. Shopify enforces no SKU uniqueness and will accept a collision silently. Drafts, deletions and in-flight writes all make a "current max" query lie.

**Implementation:** `sku_counters` table, one row per prefix, incremented with a single `UPDATE … RETURNING` inside the publish transaction. The console displays a *predicted* SKU; the authoritative one is allocated server-side at publish.

**Seed from the true max per prefix, not a row count** — the existing sequences have gaps (`RS218`, `RS220`, `RS222` are missing).

#### What D2 forbids, precisely — read this before "fixing" `seed:counters`

D2 forbids reading Shopify's max **at publish time**. It does not forbid reading Shopify at all.

`npm run seed:counters` (Phase 2) reads every product from the Admin API, takes the max number
per prefix, and raises `sku_counters.last_number` to it. That is a **deliberate one-time
seeding operation, run with the store quiet**, and it is the only way to establish the starting
point for a counter that has to continue a sequence a human maintained by hand for 1,600
products. Without it the first publish reissues `NK001`.

The two are different in every way that matters:

|  | `seed:counters` | the thing D2 forbids |
|---|---|---|
| when | once, at setup and at cutover | on every publish |
| store activity | quiet, by arrangement | concurrent publishes in flight |
| effect of a stale read | none — it only ever raises | a duplicate SKU on a live product |

The safety properties are enforced, not merely intended: the write goes through
`public.raise_sku_counter(prefix, to)`, a single `UPDATE … SET last_number =
greatest(last_number, p_to)`. It is **monotone** — it can never lower a counter — and therefore
idempotent and safe to re-run, including against a store that has been published to since.
`--dry-run` changes nothing. Prefixes found in Shopify but absent from `categories` are
reported and **not** created (an invented prefix starts a sequence nobody can reconcile).

**So:** if a future session finds `seed:counters` and thinks it contradicts D2 — it does not.
Do not delete it. Publish still allocates from the counter and never from Shopify.

---

### D3 — The database is not optional

Considered dropping it to simplify. Rejected: it holds the SKU counters (D2), the work queue so a half-built listing survives a closed laptop, the colour vocabulary, prompt and version history, and the audit trail from product back to source photograph. Errors are perhaps a tenth of what it stores.

At ~300 products/month the row data is a few MB a year and runs on Supabase's free tier indefinitely.

---

### D4 — Cloudflare R2 for images, Supabase for data only

Supabase Storage free tier is 1 GB with 5 GB egress; R2 is 10 GB with **free unlimited egress**. On Supabase the 1 GB ceiling breaks in week one without a retention job. R2 gives roughly five weeks of slack even with no retention at all, which matters for a system nobody watches closely at first.

Bucket is **private**; access via presigned URLs only, because images sit in the bucket before they're published — including rejected versions and unreleased pieces.

**The bucket is named `loupe-image` — singular.** Confirmed 2026-07-28 against the Cloudflare
dashboard: name `loupe-image`, location **APAC**, created 28 Jul. Earlier revisions of this
decision and of CLAUDE.md said `loupe-images` (plural); they were wrong, and `.env` was right.
This also closes the Phase 0 note about an `ENAM`-located bucket needing to be recreated —
the surviving bucket is APAC, which is what Jaipur operators and a Mumbai Vercel region want.

**Superseded:** a Supabase Storage bucket named `images` was created first and abandoned. Delete it.

---

### D5 — `gpt-image-2` **via OpenRouter**, no dated pin, with explicit image controls

*Revised 2026-07-28 (Phase 2). The original text specified a direct OpenAI call pinned to a
dated snapshot. Both halves of that changed; the reasoning for each is below.*

**Model family: still `gpt-image-2`.** Unchanged, and for the original reason — the existing
prompt was developed in ChatGPT, so staying in the same family means enhanced images keep
looking like the ones the team already approves. Switching provider outright would mean
re-tuning the prompt and a visible seam in the catalogue between old and new products.

**Route: OpenRouter, not the OpenAI API directly.** `.env` carries `OPENROUTER_API_KEY` and
`OPENROUTER_OPENAI_IMAGE_MODEL=openai/gpt-image-2`, and deliberately no `OPENAI_API_KEY`. One
key and one billing account cover both `openai/gpt-image-2` and the Gemini model already being
compared against it, so a swap — or a fallback when one provider is down — is a config change
rather than a second SDK, a second key and a second invoice. `GEMINI_API_KEY` /
`GEMINI_IMAGE_MODEL` stay as the direct-to-Google escape hatch if OpenRouter itself is
unavailable.

**No dated pin.** The original decision pinned `gpt-image-2-2026-04-21` to stop the catalogue's
look drifting as the underlying model moved. Rejected, for two reasons:

1. A pin is not available to pin. Which snapshots OpenRouter exposes behind
   `openai/gpt-image-2`, and for how long, is not something this project controls. A pin that
   silently stops resolving is worse than no pin: it fails at 3 a.m. in a worker, not at
   review time.
2. **The real mitigation is the record, not the pin.** `image_versions` stores `model` and
   `prompt_text` on **every single row**. Any published image can be traced to the exact model
   string and the exact prompt text that produced it. That makes drift *diagnosable* — "these
   forty products look different, and here is the model string they were generated under" —
   which is what is actually needed. A pin only promises drift won't happen, and quietly
   breaks that promise the moment anyone changes a config value.

So the enhancement worker **must** write `model` and `prompt_text` on every `image_versions`
row, with the resolved model string exactly as sent, never a friendly alias. That is now a
correctness requirement of D5 and not an audit nicety.

Every call sends size and quality explicitly. The production defaults are configuration,
not worker constants: `IMAGE_SIZE=1280x1280`, `IMAGE_QUALITY=medium`, and
`MAX_COST_USD_PER_IMAGE=0.20`. The input copy is downscaled to a 1024 px long edge before
upload because input pixels are billed while output rendering is controlled separately.
Actual response cost is persisted; it is never reconstructed from a price table.

**Known trade-off (unchanged):** a generative model redraws the whole frame, so fine chain
links and stone facets are reinterpreted rather than photographed. Mask-and-composite (keeping
the photographer's original pixels for the product and replacing only the background) is
sharper and cheaper, and remains the fallback if zoom quality proves unacceptable. Keep the
enhancer behind one interface so this can be swapped without touching anything else.

---

### D6 — The description lives in the theme, not on the product

Only the material varies across the six description bullets. Storing the material in a **metafield** and rendering the bullets in the theme means a wording change is one edit instead of a bulk update across 1,600+ products — and it stops reproducing the WhatsApp CSS classes currently embedded in the live catalogue.

---

### D7 — The console is the approval step; publish goes straight live

> **Superseded in part by D60 (2026-07-31).** "No Shopify draft stage" is no longer true:
> Save Draft now creates a real Shopify product with status DRAFT. The rest of D7 stands —
> Publish is still the approval, and it still goes straight live.

No Shopify draft stage. The operator sees the image, the resolved SKU and the price before pressing Publish, which is the approval. A "Save as draft" button remains as an escape hatch for uncertain pieces.

---

### D8 — Duplicate detection uses perceptual hashing, not a model

A learned similarity checker was rejected as insufficiently trustworthy. A perceptual hash is a fixed algorithm — the same image always produces the same fingerprint — and it only ever raises a *warning* before publish, never blocks or decides.

---

### D9 — Monochrome UI with exactly one accent colour

The interface is black / white / grey because the content is gold and silver jewellery: a neutral UI makes the product photographs the only colour on screen.

**One** accent (amber) marks "needs attention", and nothing else. A second accent would erode the first. Density is deliberately higher than the visual reference the design came from — the reference is a portfolio piece showing eight data points; this tool shows twenty-plus thumbnails and is driven by keyboard.

Product-option swatches are semantic catalogue data, not interface accents. D71 allows them
inside the colour picker and product preview while all surrounding console chrome remains
neutral.

---

### D10 — Closed vocabularies are Postgres enums, not text + CHECK

`intake_status`, `error_class`, `draft_status`, `image_kind` and `app_role` are all fully
enumerated in the phase spec, so they are enum types. They generate real TypeScript union
types from `supabase gen types`, and widening one later is a single `ALTER TYPE … ADD VALUE`.

**Rejected:** `text` + `CHECK`. Easier to narrow, but it produces `string` in TypeScript,
which defeats the "no `any` in domain logic" rule at exactly the points where a typo in a
status string would be most expensive.

---

### D11 — RLS is enabled on every table with zero policies

Not "RLS off because everything is server-side anyway". Every table has row level security
enabled and no policies at all, which in Postgres is a default deny: `anon` and
`authenticated` can read and write nothing. `service_role` bypasses RLS, so the server-only
client keeps full access.

That makes hard rule 7 structural rather than a habit — the browser client is harmless
because the database refuses it, not because we remembered to be careful. Table privileges
are additionally revoked so that a future migration adding one narrow policy cannot
accidentally expose a whole table.

`tests/rls.test.ts` asserts it, table by table, using the real publishable key.

**Consequence:** any screen that later needs direct browser reads must add a policy in its
own phase's migration and justify it. That is deliberate friction.

---

### D12 — Migrations are applied by a small script, not the Supabase CLI

`npm run db:push` reads `supabase/migrations/*.sql` in filename order and applies each in its
own transaction, recording versions in `supabase_migrations.schema_migrations` — the same
table the CLI uses, so the two stay interchangeable.

**Rejected:** the Supabase CLI. It is not on the path, installing it pulls in a Docker-based
local stack, and `supabase link` wants a personal access token this project does not have.
For fourteen files that is more machinery than the problem deserves.

**Note:** `db:push` needs `SUPABASE_DB_PASSWORD`, which was stale during Phase 1 — see the
Phase 1 entry in PROGRESS.md. The Phase 1 migrations were applied through the Supabase
Management API instead. `db:push` itself is therefore written but not yet exercised.

---

### D13 — Domain data is seeded by a migration; people are seeded by a script

Categories, SKU counters and materials are domain facts, identical in every environment, and
live in `supabase/migrations/20260728121100_seed_domain_data.sql`.

Who may sign in is not a domain fact. `app_users` is seeded by `npm run seed:admin`, which
reads `SEED_ADMIN_EMAIL`. Baking a person's address into a migration would grant them access
to staging and production the moment those exist.

Both are idempotent.

---

### D14 — `reserved_sku` and `reserved_handle` are UNIQUE in the database

Beyond the atomic counter. The counter prevents two allocations returning the same number;
these indexes prevent a wrong number ever being stored, whatever produced it — a manual
correction, a bad backfill, a bug in a future phase.

`RS221` exists on two live products. Had this index existed, the second write would have
failed loudly instead of succeeding quietly. The unique `reserved_handle` is what makes
retry-by-handle (hard rule 2) safe.

---

### D15 — Two service-role-only introspection functions exist for the tests

`_loupe_function_source(name)` and `_loupe_schema_report()` let the test suite assert against
the **deployed** database rather than the migration files on disk. Those drift the moment
somebody edits something in the Supabase SQL editor, and the drift that matters most —
`next_sku` "simplified" into a SELECT then an UPDATE, an index dropped, RLS switched off to
debug something — is invisible in the repository.

They grant nothing: `service_role` can already read `pg_catalog`. `anon` and `authenticated`
are revoked.

---

### D16 — The concurrency test is proved against a known-broken control

A test that passes is only evidence if it would fail on a broken implementation.
`tests/fixtures/naive-counter.sql` is the SELECT-then-UPDATE counter that produced `RS221`,
and `npm run verify:sku-control` runs the identical 100-way load against both.

Measured: the shipped function returned 100 distinct numbers; the naive one returned **13**
distinct numbers for 100 products. Without the control, "100 distinct integers" is just a
number.

The fixture is never left loaded — `tests/schema.test.ts` fails if it is present.

---

### D17 — Colour names are normalised by a database trigger, not by the application

CLAUDE.md requires trim / collapse-spaces / Title Case on save. That runs in a `BEFORE INSERT
OR UPDATE` trigger calling `normalise_colour_name()`, so `UNIQUE (name)` genuinely means
"unique after normalisation".

Enforcing it in application code would hold only for writes that went through the
application. A backfill, a fix applied in the SQL editor, or a second phase's worker would
each reintroduce `rose gold`.

---

### D18 — The publish transaction lives in Postgres functions, not in TypeScript

"Reserve SKU + handle inside one transaction" is not achievable over PostgREST: every
supabase-js call is its own transaction. A crash between `next_sku()` returning 225 and
the UPDATE that stores `RS225` would burn the number *and* leave the draft unreserved,
and the next publish would produce a product whose SKU is one ahead of the sequence with
no record of why.

So `reserve_draft_identity()`, `mark_draft_published()` and `mark_draft_failed()` are
plpgsql. Inside a function it is one transaction: either the counter moved and the draft
carries the identity, or neither happened. Each also writes its own `events` row, so no
caller can move a draft without leaving a trace.

**Rejected:** doing it in TypeScript with a compensating "give the number back" path.
There is no correct way to give a number back — another publish may already have taken
the next one, and lowering a counter is the thing that produces a second `RS221`.

**Consequence:** the same invariants are checked twice — in
`src/lib/publish/validate.ts` for the operator, with all reasons at once and readable
wording, and again as `raise` statements in SQL for anything that reaches the database
another way. That is deliberate, not duplication to be tidied away.

---

### D19 — Fixed-rate shipping makes 0 g correct; **NULL and 0 remain different**

*Revised 2026-07-29. The original blocked on any weight that was not a positive number.
The first revision allowed a deliberate 0 but treated it as a temporary test-store value.
The business has now confirmed Qimati uses fixed shipping rates: weight does not participate
in shipping, so 0 g is the correct final value. The unknown-value guard remains.*

Hard rule 8 names price and stock. Two more are blocked, both for the same reason: the
alternative is not "publish anyway", it is "publish something silently wrong".

**Material.** The six description bullets render from the material metafield (D6), so a
product without one publishes with no description at all. Material is a three-way choice
the operator is already making.

**Weight — and the distinction that carries it:**

| value | meaning | publish |
|---|---|---|
| `NULL` | nobody has said | **BLOCKED** |
| `0` | someone said zero | proceeds, writes 0 g |

Every `categories.default_weight_g` is **0**. That is the correct Qimati catalogue value,
not a placeholder: fixed shipping rates are selected independently of variant weight.
There is no per-category weight collection task and no weight-related cutover blocker.

The mechanics that keep the distinction real, all of which are load-bearing:

- The CHECKs were relaxed from `> 0` to `>= 0`, **not dropped**. A negative weight is
  still nonsense, and NULL must stay expressible or the unknown state disappears.
- `resolveWeightG` uses `??`, never `||`. With `||` a draft deliberately set to 0 g
  would silently publish at the category's weight instead — the operator's decision
  discarded for being falsy.
- `tests/schema.test.ts` asserts the column can still hold NULL. If a future migration
  adds `NOT NULL DEFAULT 0`, the unknown state vanishes and the guard in
  `validate.ts` silently stops being reachable — which is worse than deleting it,
  because the code would still look like it was protecting something.

**Rejected:** deleting the weight block entirely. NULL still means the configuration has
no answer, which is different from the confirmed answer 0. Silently coercing unknown to
zero would erase that distinction even though Qimati's current settled default is zero.

---

### D20 — SKU **and** title numbers are zero-padded to a minimum of three digits

*Revised 2026-07-29. The original padded the SKU and left the title unpadded. Confirmed
against live data — the title is padded too.*

```
   4 → NP004 · "Nose Pin 004"        87 → AK087 · "Anklets 087 (Single Piece)"
 221 → RS221 · "Rings 221"          970 → NK970 · "Necklace 970"
```

`%03d` — a **minimum** of three digits, never a fixed width. Numbers past 999 get wider;
`reserved_sku` is checked against `^[A-Z]{2,4}[0-9]{3,}$`, which allows that.

This changes the derived **handle** for numbers under 100: `anklets-87-single-piece`
becomes `anklets-087-single-piece`. Only for NEW reservations — handles already in
`product_drafts.reserved_handle` are reused verbatim, never re-derived, because the
handle is the idempotency key for `productSet` (hard rule 2). Re-deriving one would
create a second product.

#### The bug this uncovered — read before touching either implementation

**Postgres `lpad(text, 3, '0')` pads *or truncates* to exactly three characters.**

```
lpad('87',   3, '0')  →  '087'    ✓
lpad('1000', 3, '0')  →  '100'    ✗ silently loses a digit
```

The first cut of `reserve_draft_identity()` used it directly, so the 1000th necklace
would have been issued SKU **NK100** — colliding with a necklace that already exists,
silently, in the one project that exists because two products ended up on `RS221`. The
UNIQUE index on `reserved_sku` would have caught it eventually, which is not the same as
not doing it.

JavaScript's `String.padStart` has never truncated, so the two implementations also
disagreed above 999 and nothing noticed: the test comparing them only ever ran
two-digit counters through the database.

Both sides are now one named concept — `public.pad_sku_number()` wrapping the length in
`greatest(3, length(n))`, and `padSkuNumber()` in `src/lib/publish/identity.ts` — and
`tests/publish-identity.test.ts` compares them directly across `1, 4, 87, 99, 100, 221,
970, 999, 1000, 1234, 12345`, plus an end-to-end reservation that crosses 999.

**Never write bare `lpad(n, 3, '0')` for a SKU number.**

---

### D21 — The material metafield is `custom.material` — a **defined interface**, not an assumption

*Reclassified 2026-07-29. Previously recorded as "unverified, confirm against the live
theme". It is not something to discover; it is something being defined.*

`namespace: "custom"`, `key: "material"`, `type: "single_line_text_field"` — read by a
theme as `product.metafields.custom.material`.

**The live store has no material metafield today.** Descriptions are body HTML, pasted in
by hand, WhatsApp CSS classes and all. So there is no existing convention to match and
nothing to verify against: Loupe is defining this field, and `custom` is Shopify's own
namespace for admin-defined custom data.

That makes the contract one-directional and simple: **the theme template must later read
the same `namespace.key`.** Nothing else depends on the choice. Verified end to end on
the test store — `gid://shopify/Product/8032332283987` carries
`custom.material = "316L"`, read back from Shopify rather than assumed.

**Consequence for D6:** when the six description bullets are moved into the theme, they
read `product.metafields.custom.material`. If a future session finds the theme reading a
different namespace, the theme is wrong, not this.

---

### D22 — `src/lib/shopify/*` does not carry `import 'server-only'`

`src/lib/env.ts` and `src/lib/supabase/server.ts` do. The Shopify modules cannot: they
are imported by `scripts/` and by vitest, both of which run in plain Node where the
`server-only` shim throws. Phase 1 sidestepped this by having scripts declare their own
`required()`; that does not work for a module the application and the scripts genuinely
share.

Hard rule 7 is kept structural instead of by convention:

1. Next.js never inlines a non-`NEXT_PUBLIC_` variable into a client bundle — in a
   client component `process.env.SHOPIFY_CLIENT_SECRET` is `undefined`, not the value.
2. `npm run verify:isolation` now scans the built client assets for
   `SHOPIFY_CLIENT_SECRET` as well as the Supabase service-role key, against the same
   control that proves the scan can see values which really do ship.

**Rejected:** aliasing `server-only` to a stub in vitest *and* registering a loader hook
for tsx. Two pieces of test-harness machinery to keep one import line, and the machinery
would itself become the thing that silently stops working.

---

### D23 — `categories.shopify_tag` is nullable, and NULL blocks publish

Phase 2 added Nose Pins (`NP`, `Nose Pin {n}`). The prefix and title pattern are
confirmed; the tag is not — nobody has read one off a live Nose Pin.

Collections are tag-driven, so an invented tag (`nose-pin`? `Nose Pins`? `nosepin`?)
would publish the product **successfully** and drop it out of its collection with no
error anywhere. That is this project's worst failure mode, because it looks like success.

So `NOT NULL` was dropped from `shopify_tag`, NULL means "not confirmed", and
`reserve_draft_identity()` raises rather than reserving. The existing
`CHECK (length(btrim(shopify_tag)) > 0)` still rejects `''` — a CHECK only fails on
FALSE, and it evaluates to NULL here. So NULL is "unknown" and empty is still invalid.

Filling the tag in makes the category work with no code change and no migration.

---

### D24 — The Shopify API version is pinned in code, overridable by env

`DEFAULT_SHOPIFY_API_VERSION = '2026-07'` in `src/lib/shopify/config.ts`, overridable
with `SHOPIFY_API_VERSION`. `.env` does not set it.

Shopify supports each version for twelve months and changes input types between them —
`ProductSetInput` in particular. Reading the version from an unset environment variable
and falling back to "latest" would mean the shape of our writes could change without a
commit. Bumping it is a deliberate act, and `npm run shopify:introspect` prints the input
types Loupe depends on so the bump can be checked in a few seconds.

---

### D25 — `productSet` always sends `productOptions`, even for a colourless product

Shopify rejects a `productSet` that supplies `variants` without `productOptions`:

```
input.productOptions: Product options input is required when updating variants
```

The first cut omitted the field when a draft had no colours and passed
`optionValues: []`. Every colourless publish failed — which is most of them, since
colours are optional. Caught by `npm run verify:publish` at criterion 3, where all 20
concurrent publishes failed identically; it did not appear at criterion 1 because that
draft has Gold and Silver.

A colourless product now declares the same pair Shopify creates internally for a
single-variant product:

```
productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }]
variants:       [{ optionValues: [{ optionName: 'Title', name: 'Default Title' }], … }]
```

**Rejected:** inventing a one-value option of our own (`Style: Standard`, or a
single-value `Colour`). Both render as a visible dropdown on the storefront for a
product that has no choice to make. `Title`/`Default Title` is what Shopify's own admin
produces and what themes already special-case into invisibility.

**Note for whoever adds colours to an already-published colourless product:** that is a
genuine product-options change, not a metadata edit, and `productSet` may or may not
accept it in place. Nothing depends on it today; check before relying on it.

---

### D26 — `GOOGLE_SERVICE_ACCOUNT_JSON` is validated, not merely read

Truthiness is not validity, and this variable proved it. It was pasted into `.env` as
raw, unquoted, multi-line JSON:

```
GOOGLE_SERVICE_ACCOUNT_JSON={
  "type": "service_account",
  …
```

dotenv terminates an unquoted value at the newline, so the variable's value was the
single character `{`. A `required()`-style presence check passed. `source .env` in a
shell fails outright on the same input, which is how it was found at all.

Left alone, Phase 3 would have discovered it as a JSON parse error inside a Drive
worker — or, worse, as a worker that started, claimed a lease and then died on every
single file, which reads as a Drive outage for an hour before anyone opens `.env`.

`src/lib/google/service-account.ts` therefore refuses to return a credential it has not
looked inside. It accepts **base64 on one line** (recommended — cannot be broken by a
newline, a quote or a `#`) or intact JSON, and each rejection names *which* mistake was
made rather than reporting a generic failure:

| reason | what it caught |
|---|---|
| `truncated` | the actual bug — dotenv cut it at the first newline |
| `missing` | unset, empty, whitespace |
| `not_json` | a file path, a base64 blob that decodes to junk, truncated JSON |
| `not_an_object` | valid JSON that is an array or a string |
| `missing_fields` | valid JSON, wrong file — an OAuth client secret is the likely one |
| `malformed_private_key` | PEM newlines flattened; parses fine, then fails to sign |

Two surfaces, on purpose: `googleServiceAccount()` **throws**, and Phase 3 must call it
once at worker start-up rather than lazily on the first file. `checkGoogleServiceAccount()`
reports instead of throwing, and `/health` renders it — a broken credential must be
*visible* rather than take the diagnostics page down with it. Only the service-account
address is ever rendered; the private key is never put in a message that might be logged,
which `tests/google-service-account.test.ts` asserts.

---

### D27 — A reserved identity pins its category

`reserve_draft_identity()` freezes `reserved_sku` and `reserved_handle` on the first
attempt and reuses them verbatim on every retry — that is hard rule 2, and it is what
makes `productSet` update the half-made product instead of creating a second one.

But the **title and tag are re-read from the draft's current category on every call**,
deliberately, so that correcting a `title_suffix` between a failed attempt and its retry
publishes the correction. Those two facts combine badly if the *category itself* changes
in between:

```
1. reserved as Necklaces  →  NK005 · "Necklace 005" · necklace-005
2. publish fails
3. operator realises it is a ring, switches the category
4. retry →  SKU NK005 · title "Rings 005" · tag Rings · handle necklace-005
```

A product that reads as a ring, sits in the Rings collection, lives at
`/products/necklace-005`, and carries a number from the **necklace** sequence — while
`RS005` stays unissued and goes to a genuine ring later. Nothing errors. This is exactly
the damage hard rule 1 exists to prevent, and D1 already names misclassification as
high-cost because a wrong category corrupts a *sequence*, not just a row.

**So the identity stays frozen and the category becomes the thing that cannot move.** The
retry path compares the reserved SKU's prefix against the category's and raises if they
disagree, naming both.

**Rejected — re-deriving the SKU:** allocates a second number for one product and orphans
the first.
**Rejected — re-deriving the handle:** breaks hard rule 2 outright; `productSet` would
create a second Shopify product on the next attempt.

The operator's route is a **new draft**, which gets a clean identity from the right
sequence. The abandoned number becomes a gap, and gaps are explicitly harmless here —
`RS218`, `RS220` and `RS222` are already missing from the live store and nothing depends
on them. A product whose SKU prefix disagrees with its category is not harmless.

Phase 2 cannot itself reach this state; nothing in it edits `category_id`. The guard is
here now because the function that must enforce it is being written now, and because the
console that *will* let an operator change a category is Phase 4/5 — by which time this
file is not the one anybody is reading. `tests/publish-identity.test.ts` covers both
directions: the category change is refused, and a corrected `title_suffix` still gets
through on the same frozen handle.

---

### D28 — Drive change cursors use a leased compare-and-swap bootstrap

The watcher stores one opaque Drive `newStartPageToken` in `sync_state`. It never persists
an intermediate `nextPageToken`, and it never uses `files.list` plus modified time.

The first run is deliberately ordered:

1. obtain start token **T0**;
2. reconcile the complete Raw folder;
3. replay the change log from T0;
4. persist only the replay's final `newStartPageToken`.

Taking T0 before the full list closes the only bootstrap gap: a file arriving during that
list is present either in the list or in the replay. The row is leased with a UUID and the
cursor advances only when the same, unexpired lease completes, so overlapping or stale
watchers cannot rewind it. Reconcile remains the independent 15-minute safety net.

**Rejected:** storing each `nextPageToken`. It is a navigation cursor inside one replay,
not the durable checkpoint after that replay.

---

### D29 — Intake attempts count completed work; UUID tokens own claims

`attempts = 0` means no attempt has completed. A newly discovered row is due immediately,
which is the zero-delay first attempt. Claiming it changes the status and leases it but does
not increment the counter. A retryable failure increments the counter and schedules the
next attempt after 1m, 5m, 20m or 1h; completed attempt 5 is terminal.

Every claim returns a fresh UUID `lease_token`. Failure completion requires that token and
an unexpired deadline. Sweep clears both. This is stricter than a deadline alone: after A
expires and B reclaims, late worker A cannot clear B's lease or record B's failure.

**Rejected:** incrementing at claim time. A process crash is not a completed model attempt
and must not consume the photographer's bounded retry budget.

---

### D30 — pg_cron configuration is runtime provisioning, not migration data

Migrations install `pg_cron` in `pg_catalog` and `pg_net` in Supabase's `extensions`
schema. They do not contain the production URL or bearer secret.

`npm run cron:configure` writes those two values to Supabase Vault through a
certificate-and-hostname-verified Postgres connection, then upserts four named jobs:

- `loupe-drive-watch` — every minute
- `loupe-drive-reconcile` — every 15 minutes
- `loupe-intake-sweep` — every 5 minutes
- `loupe-image-enhance` — every minute

The cron command reads Vault at execution time and sends the secret as a bearer header.
`CRON_SECRET` is exactly 32 random bytes encoded as 64 hex characters; runtime and
provisioning enforce the same format. Named `cron.schedule` calls are repeatable, while
direct writes to `cron.job` are not used.

`cron.job_run_details = succeeded` proves pg_cron queued the request; a 2xx row in
`net._http_response` proves the deployed endpoint answered it. Both are checked.

---

### D31 — Phase 3A accepts JPEG, PNG and WebP, with a 50 MB ceiling

Drive metadata is recorded first for every direct, non-folder Raw child. JPEG, PNG and
WebP enter the queue. A missing or different MIME type, or size above 50,000,000 bytes
(the phase's literal 50 MB ceiling), is then
classified as a permanent validation failure with `attempts = 1`, a readable reason and
separate raw detail.

This list is intentionally narrow because HEIC/TIFF decoding and format conversion belong
to the enhancement implementation, not intake guessing. Widening it later is a deliberate
capability change.

---

### D32 — The live acceptance harness supports user-owned Drive uploads

The production service account reads the shared Raw folder, which is all Phase 3A needs.
Google does not grant service accounts personal Drive storage quota, so it cannot create
the 12 acceptance files inside a My Drive folder even when the folder is shared with it.

`npm run verify:intake` therefore has two equivalent fixture paths:

- default: API upload, suitable for a Shared Drive;
- `PHASE3A_EXTERNAL_PREFIX=…`: pause schedules and wait for staged files uploaded through
  an authorised user Drive session.

Discovery, metadata checks and watcher/reconcile/sweep calls still run through the real
service account and production endpoints. In external mode the uploader also owns fixture
cleanup: schedules stay paused until the service account verifies those exact Drive IDs
are gone, then the harness deletes their queue rows and restores the schedules. If owner
cleanup times out, the rows are deliberately retained before scheduling resumes. Test
files are trashed, never moved to Processed, and the fixture path does not change the
application's authentication model.

---

### D33 — The default enhancement prompt matches the existing ivory-satin catalogue

The live default was derived by inspecting approximately 100 existing Qimati product
images. The catalogue is overwhelmingly ivory satin, so the team's original marble
background would make new products look foreign beside the existing 1,600.

Further deliberate edits:

- resolution and aspect ratio were removed from the body and remain API parameters;
- “diamond sparkle highlights” was removed because it instructs the model to add sparkle,
  while roughly a third of the catalogue is plain gold with no stones;
- explicit, repeatable framing was added: centred, 75-80% frame occupancy, even margins,
  and no rotation or restaging;
- fidelity was strengthened so unclear details are reproduced as-is rather than invented,
  and chain links, stones, engraving, clasps, settings and plating colour must match.

The worker reads the live default row at run time and copies its exact `body` to
`image_versions.prompt_text`. It never embeds this text in application code. Changing the
prompt means inserting a new version, retiring the old default and promoting the new one;
historical image rows retain the exact text that produced them.

---

### D34 — Phase 3B uses OpenRouter's dedicated Images API; Step 0 proved the input path

Before any worker code, one real Qimati necklace photograph and the live default prompt were
sent to `openai/gpt-image-2` through `POST /api/v1/images`, with the photograph supplied as
one `input_references` image URL. The call succeeded and the returned scene retained the
specific necklace, proving this route supports image-to-image editing rather than only
text-to-image generation.

The request sent `size: "2048x2048"` and `quality: "high"`. OpenRouter returned a
2048×2048 PNG. Round-trip latency was 222.242 seconds. The response exposed
`usage.cost = 0.44116` USD directly, including prompt/completion cost detail, so the worker
must persist the returned cost rather than estimating it from a price table.

OpenRouter's live model/endpoint metadata advertises `input_references` from 0 through 16.
Only one reference was used in this probe; multi-reference composition was not separately
tested. The same metadata does not advertise mask input, so mask support must not be assumed
for this route.

The saved proof is under `.artifacts/phase3b-step0/` (ignored by Git): the 2000×2000 source,
the 2048×2048 result and `evidence.json`. The throwaway probe was removed after the one call.
No enhancement worker was started in this session.

---

### D35 — Production image calls use 1280×1280 medium with a $0.20 hard ceiling

The business replaced the initial 1024×1024 proposal and the 1536×1536 gate with
`IMAGE_SIZE=1280x1280`. `IMAGE_QUALITY=medium` and
`MAX_COST_USD_PER_IMAGE=0.20` remain the production settings. These values are environment
configuration and must be sent explicitly on every request; provider defaults are never
relied upon. A copy of the source is reduced to a 1024 px long edge before upload.

The one-call gate used the live ivory-champagne satin prompt and a 1024×1024 copy of the
real Qimati necklace. OpenRouter accepted both explicit parameters and returned an actual
1280×1280 PNG:

```text
prompt tokens      1,312
completion tokens  2,096
total tokens       3,408
cost               $0.073376 (response usage.cost, not derived)
round trip          65.358 s
```

This is below the $0.20 ceiling. The first historical call did **not** use an `auto`
default: it explicitly used high quality at 2048×2048, which explains why its
$0.44116 result is not the production baseline.

For the worker, a generation above the configured ceiling is still stored with its actual
cost, then the intake fails permanently with that cost in the readable reason and receives
no retry. The completed worker path is recorded in D36–D39.

---

### D36 — Product descriptions are cached on intake rows and prompt resolution is auditable

Enhancement has two model stages with separate live default prompt rows:
`prompts.kind = 'describe'` and `prompts.kind = 'image'`. The describer sees only the
1024 px-long-edge source copy and the describe prompt. Its factual result, resolved model,
timestamp and actual cost are stored once on `intake_files`; retries and redos reuse it.
Descriptions belong to the source jewellery, not to any particular generated render.

The image prompt uses one literal `{{PRODUCT_DESCRIPTION}}` token. With injection enabled,
plain string replacement inserts the cached text. With injection disabled, an empty cache,
or an exhausted describe path, the PRODUCT heading, placeholder line and following blank
line are removed as one block. `image_versions.prompt_text` stores the exact resolved bytes,
never the template, and the row records `description_injected` and
`description_missing`.

**Rejected:** storing descriptions per generated version. That repeats a paid call for a
fact that does not change and makes the alt-text source depend on which render happens to
be selected.

---

### D37 — Deterministic R2 keys make every enhancement crash point replay-safe

The worker uses the Phase 3A UUID lease token; there is no second claim system. Before every
external write it confirms the same token is still current and unexpired. Database
completion is fenced again inside `complete_intake_enhancement()`, so a worker that finishes
after expiry cannot overwrite its replacement.

Objects use deterministic keys:

```text
originals/{intake_file_id}.{source_ext}
versions/{intake_file_id}/v1.png
versions/{intake_file_id}/v1_thumb.webp
```

Immutable puts compare the expected content/metadata. A retry after an upload recovers the
stored generation only when the source hash, resolved prompt hash, model, size, quality,
cost and description flags match. A conflicting overwrite fails loudly. This closes the
crash window between R2 upload and the database transaction without orphaning a second
version.

Phase 3B never moves a Drive file to Processed. Queue state remains in Postgres; Drive
housekeeping waits for the phase that first produces `published`.

---

### D38 — OpenRouter image references use typed objects, not bare strings

The live OpenRouter `/images` endpoint rejected a bare data URL in
`input_references` even though the earlier probe shape had worked. The current accepted
contract is:

```json
{
  "input_references": [
    {
      "type": "image_url",
      "image_url": { "url": "data:image/png;base64,..." }
    }
  ]
}
```

The client and contract test now use that shape. This is a provider wire-format correction,
not a change to Loupe's editing architecture.

---

### D39 — Description failures degrade; image and description spend fail independently

Describe errors are always retryable under the existing 1m, 5m, 20m and 1h backoff. On
completed attempt five the row records `description_missing_at` and the current worker
continues to image generation without a PRODUCT block. The image model still sees the
source photograph, so a describer outage cannot stop catalogue throughput.

`MAX_COST_USD_PER_DESCRIPTION=0.02` guards the first call. The separate
`MAX_COST_USD_PER_IMAGE=0.20` ceiling applies only to the image call. When an image exceeds
that ceiling, its complete version row and actual provider cost remain queryable, the
version is unselected, and the intake fails permanently at that attempt.

A describe response above its ceiling is not retried: the provider already completed the
call, so the same configuration would repeat the overage. It records
`description_missing_at` on attempt 1 and continues to the image call without a PRODUCT
block. Transient describe failures still receive the full bounded retry schedule.

---

### D40 — Keep description injection enabled after the five-product A/B

The production A/B used the same five real Qimati source photographs at 1280×1280 medium.
Image costs were nearly identical:

```text
injected       5 images · $0.390280 total · $0.078056 mean
not injected   5 images · $0.385960 total · $0.077192 mean
describe once  5 calls  · $0.075500 total
```

Single-piece necklace/anklet results were visually similar. The two ring-tray sources were
decisive: without the description the image model collapsed each tray to one invented ring;
with the description it retained the photographed collection as a collection. The cached
description also supplies product alt text regardless of this decision.

`INJECT_DESCRIPTION=true` therefore remains the production default. The one-time describe
cost is accepted for the materially better multi-item fidelity, and a redo still makes zero
describe calls.

---

### D41 — Category-aware composition is a closed enum; application code owns the prose

The Phase 3C describe call returns exactly two JSON fields: a factual paragraph and one of
six presentation classes. The presentation vocabulary is a Postgres enum and an exact
TypeScript tuple:

```text
pair-upright
flat-curve
standing-three-quarter
angled-band
flat-arc
tray-grid
```

This is a staging/composition vocabulary, not a Shopify category classifier. It cannot
choose category, SKU, title, tag or collection. Application code owns one exact composition
paragraph per enum member and replaces the single `{{COMPOSITION_DETAIL}}` token. Model
composition prose is never accepted, stored or sent to the image model.

Strict JSON parsing rejects extra fields, missing fields, non-string values, paragraphs
outside 60–100 words, line breaks and invented presentation values. Bounded retries are
unchanged. On the exhausted malformed/invented path, or for a legacy cached description
without a class, Loupe uses only `flat-curve` and records
`presentation_fallback=true` plus a queryable reason. It does not make a third model call.

**Rejected:** free-form composition text, using the describer as the business category
classifier, and silently accepting a near-match such as `ring`.

---

### D42 — Phase 3C remains incomplete until description cost passes a fresh comparable run

The current-model acceptance used `openai/gpt-5.6-sol` for all five products and
`openai/gpt-image-2` for all five images. It passed the bounded JSON, prompt-resolution,
fallback and visual gates across four presentation classes, but description calls cost
$0.014816–$0.016851 each. The criterion is strictly less than $0.006, so criterion 17 is
failed and Phase 3C is **implemented and visually verified, not complete**.

An isolated description-only comparison tested GPT-5.4 Mini, GPT-5.4 Nano, Gemini 3.1
Flash Lite Preview, Gemini 3 Flash Preview and Claude Haiku 4.5 on the same five sources.
Gemini 3 Flash Preview is the only candidate that passed strict JSON, all five expected
classes, the per-call cost target and manual factual review. Its flat-chain terminology
matches the level of specificity already accepted from the current model, but remains an
explicit fidelity risk for the image gate. The other candidates had a factual or contract
failure: truncation, a wrong class, Markdown-fenced JSON, guessed stones/fittings, or a
rigid-chain misdescription.

Gemini 3 Flash Preview is a **description-only shortlist, not an approved production
change**. Production remains on `openai/gpt-5.6-sol`. A model/provider change requires:

1. an explicit business decision naming the candidate;
2. an updated configuration and evidence record;
3. a fresh comparable five-product acceptance run;
4. strict JSON, acceptable factual descriptions, correct classes and `< $0.006` actual
   provider cost on every item; and
5. visual proof that jewellery fidelity and the 87-item tray count do not degrade.

Description-only evaluation never authorises a silent production swap.

---

### D43 — Description-model selection is deferred past Phase 4; Phase 4 proceeds anyway

*Business decision, 2026-07-30, recorded before any Phase 4 code was written.*

D42 leaves Phase 3C **implemented, deployed and visually verified, but not complete**:
criterion 17 requires every description call below `$0.006` and the accepted
`openai/gpt-5.6-sol` run cost `$0.014816–$0.016851`. That remains true and is not
reinterpreted here.

What the business has decided is *when* that gets resolved: **not now.** Description-model
selection and description-cost optimisation move to a later final optimisation stage,
after the operator console exists. The reasoning is that the console is what converts
enhanced photographs into revenue, and roughly $0.016 per product at ~300 products/month
is about ₹400 a month against a ₹5,000 budget — real, but not worth blocking the one
remaining piece of the pipeline that nobody can work around.

What that decision does and does not authorise:

| | |
|---|---|
| Phase 3C status | still **not complete**; criterion 17 still failed |
| implementation | stays deployed and unchanged |
| `DESCRIBE_MODEL` | stays `gpt-5.6-sol` — unchanged |
| `DESCRIBE_REASONING_EFFORT`, `IMAGE_MODEL`, `IMAGE_SIZE`, `IMAGE_QUALITY` | unchanged |
| prompt architecture, presentation classes, provider configuration | unchanged |
| the Gemini 3 Flash Preview shortlist | **evidence only** — still not authorised for production |
| Phase 4 | allowed to proceed with the cost criterion unresolved |
| model/provider selection | **out of scope for Phase 4** |

The five conditions in D42 for a production model change are untouched and still all
required. Nothing in Phase 4 may change a describe/image model, ceiling or prompt, and no
Phase 4 work may re-run the paid Phase 3C acceptance set.

**Rejected:** marking Phase 3C complete because the business is content to live with the
cost. Deciding to defer a criterion is not the same as meeting it, and a phase marked
complete on a failed criterion makes every other "complete" in PROGRESS.md worth less.

---

### D44 — Google sign-in is a direct OAuth client, not Supabase Auth

Phase 4 needed Google sign-in. Two routes were available and the choice is not
obvious, so here is why it went the way it did.

**Supabase Auth's Google provider** would have handled the redirect dance. What it
would also have done is hand the browser an `authenticated` JWT — and every table
in this schema has RLS enabled with **zero policies** (D11), so that token can
read exactly nothing. It would be a credential whose only purpose is to be
ignored. Meanwhile the Google client secret would have to live in the Supabase
dashboard, which is a second place to keep a secret and a second place to look
when sign-in breaks.

**A direct OAuth client** keeps the whole flow inside this repository:
`/api/auth/google/start` mints `state` + a PKCE verifier into a short-lived
httpOnly cookie, `/api/auth/google/callback` exchanges the code server-to-server,
and the result is a session cookie signed with `AUTH_SESSION_SECRET`. The client
secret is read through `serverEnv`, which starts with `import 'server-only'`, and
`npm run verify:isolation` now scans the built client assets for it and for the
session secret.

`.env.local.example` has reserved `GOOGLE_OAUTH_CLIENT_ID` /
`GOOGLE_OAUTH_CLIENT_SECRET` "Phase 4" since Phase 1 — the same conclusion,
reached earlier. This decision records the reasoning rather than inventing it.

Consequences worth knowing:

- **The cookie is a claim, not a grant.** It carries an `app_users.id`, and every
  protected surface re-reads that row and requires `active = true`. Deactivating
  an operator takes effect on their next request, not when their token happens to
  expire. The `role` in the cookie is for display and for the audit actor; nothing
  authorises on it.
- **`AUTH_BASE_URL` is configured, never derived from the `Host` header.** The
  redirect URI must match the OAuth client's registration exactly, so deriving it
  breaks behind a proxy *and* lets a forged Host move where Google sends people.
- **`prompt=select_account` is always sent.** Without it a signed-out operator is
  bounced straight back in on whichever Google account the browser last used —
  which also makes "prove an unauthorised account is refused" impossible to
  demonstrate.
- **The ID token's signature is not re-verified locally.** It is read from the
  response of a TLS request Loupe itself made to Google's token endpoint, with no
  untrusted party in between; that is Google's own documented guidance. Issuer,
  audience, expiry and `email_verified` are all still checked. A token arriving by
  any other route would need JWKS verification — and no such route exists.

**Rejected:** adding an RLS policy so the browser could read the queue directly.
D11 makes browser-side harmlessness structural rather than remembered, and
"it would simplify the UI" is precisely the reason that decision anticipated.

---

### D45 — The image requirement is enforced in TypeScript, not in the SQL

Every other publish invariant is checked twice — readably in
`src/lib/publish/validate.ts` for the operator, and again as a `raise` inside
`reserve_draft_identity()` so nothing that reaches the database another way can
route around it (D18). "At least one image" is deliberately **not** in the SQL
half, and the asymmetry is worth explaining rather than discovering.

`npm run verify:publish` — the Phase 2 harness that proves SKU allocation, handle
idempotency and blocking behaviour — publishes bare drafts. There is no Drive
file, no R2 object and no photograph behind them, and there should not be: it is
testing the counter, not the catalogue. A SQL-side image requirement would have
made that harness impossible to run without inventing fixtures for it.

The two are also not equally dangerous. A missing tag drops a product out of its
collection silently and a wrong SKU corrupts a *sequence*; a missing image is
visible on the product page the moment anyone looks. So the guard lives where the
operator is, and `requireImages` defaults to **true** — opt-out, not opt-in, so a
future caller that never thinks about images fails closed. `verify:publish` opts
out in one place, with a comment saying why.

---

### D46 — Publishing takes a lease on the draft

Two rapid Publish clicks were already safe in the ways that matter most:
`reserve_draft_identity()` takes `FOR UPDATE`, so one identity; `productSet` is
addressed by handle, so one product. What was **not** safe was media. Two
publishes racing past each other could both read "this product has no images yet"
and both upload the same files, and Shopify would accept it — the presigned URLs
differ every time, so nothing on its side can tell the two uploads apart.

So `begin_draft_publish()` / `end_draft_publish()` wrap the console's publish with
the same UUID compare-and-swap the intake worker uses (hard rule 6). A second
Publish while one is in flight is refused with a sentence the operator can read;
an **expired** lease is reclaimable, so a publish that crashed mid-flight is
retryable and self-heals rather than stranding the draft forever.

The release is fenced by the token: a publish that overran its lease cannot
unlock the attempt that replaced it. Client-side double-submit prevention exists
too, but only for usability — correctness is the database's.

---

### D47 — A draft image remembers which Shopify media it became

`product_draft_images.shopify_media_id` is recorded after every successful
publish, read back from Shopify rather than assumed from the mutation's reply.

It exists because `productSet`'s `files` is declarative: passing `id` keeps a file
Shopify already holds, and passing `originalSource` uploads a new one. Without a
recorded id there is no way to tell those apart, because the presigned URL is
different on every publish — so a retry, or a re-publish after a reorder, would
upload the same photographs again and the product would grow duplicate media.

With the id, a **reorder** simply lists the same media in a new order, and the
picture moves instead of being uploaded beside itself.

One case has no recorded id and still must not duplicate: a publish interrupted
after Shopify accepted the files but before Loupe wrote them down. There, the
media list is read back before publishing and, when the product already carries
exactly as many media as we are about to send, they are treated as ours in order
and repaired. That is a narrow, deliberate assumption — it only fires when the
counts match exactly and no draft image already claims an id.

---

### D48 — Alt text is the cached description, trimmed but never invented

Each selected image's Shopify alt text is `intake_files.product_description` for
**that** source photograph — the factual paragraph the describer already produced
and Loupe already paid for (D36). The console makes no model call of any kind.

Two deterministic departures, both recorded rather than silent:

| case | what happens |
|---|---|
| longer than Shopify's 512-character limit | trimmed at the last sentence that fits, else the last word. No ellipsis — alt text is read aloud and "…" is noise in a screen reader. Nothing is added, only dropped from the end. |
| no cached description (the describer degraded, D39) | the product's own title: `"Necklace 005 — product photograph"`. |

A 60–100 word description lands close to 512 characters, so the trim is a real
path and not a theoretical one; `buildAltText()` is pure and tested at the
boundary.

The fallback deliberately invents no jewellery detail. Qimati's buyers are
retailers who zoom in to judge build quality before staking their own reputation
(docs/CONTEXT.md) — a fabricated "gold-plated" in alt text is a claim they would
be entitled to rely on. The presentation class is not used either: it is a
staging vocabulary, not a description of the piece (D41).

---

### D49 — Shopify store currency is authoritative

*Business decision, 2026-07-30.*

Loupe continues to write a currency-less decimal price. Shopify interprets it in the
currency configured on the target store. Loupe does not convert, label or override
currency.

The test store may therefore remain USD. Phase 7 must confirm the live store currency
before cutover; the live store's configured currency is the intended production currency.

**Rejected:** adding a Loupe currency selector or converting rupees into the test store's
USD. Either would create two sources of truth and could silently publish a converted price
as a nominal price.

---

### D50 — Product descriptions are written per product, with a safe default and a rare override

*Business decision, 2026-07-30. This supersedes D6.*

The theme change anticipated by D6 was never made, so a metafield-only Loupe product has
no visible description. The owner has chosen self-contained product descriptions instead:

- Loupe still writes the selected material to `custom.material` (D21);
- Loupe also writes clean `descriptionHtml` built from Qimati's six standard bullets;
- the selected material is inserted into the first bullet;
- the operator may choose one of the controlled materials or enter a one-off custom
  material;
- the operator may rarely edit the default six-bullet text for one product, or reset it to
  the default.

Custom material is stored on the product draft, not inserted into the global `materials`
vocabulary. This keeps a one-off entry from becoming a permanent suggestion while still
allowing it to carry as a browser-local sticky value during a batch.

The override is stored as plain text and escaped before Loupe produces HTML. Operators
never edit raw HTML, and WhatsApp CSS/classes cannot be reintroduced through this field.

**Rejected:** theme-only rendering (the description is absent until a separate theme
deployment), free-form HTML, and adding every one-off custom material to the global list.

---

### D51 — Phase 5 offers ten curated models per enhancement stage

*Business decision, 2026-07-30. This supersedes D43 only for model selection after
Phase 4; D43 remains the reason no model changed during Phase 4.*

The Prompt screen has two independent model selectors:

- ten image-capable text models for the descriptor, ordered from lowest cost to premium;
- ten image-edit models for generation, also ordered from lowest cost to premium.

The lists are curated against OpenRouter's official model and image-model endpoints, not
loaded as an unbounded provider catalogue. Each option has a stable provider-qualified
slug, a cost tier and a concise use note. Prices shown in the interface are hints;
OpenRouter billing and Loupe's recorded `usage.cost` remain authoritative.

Changing a model creates a new immutable prompt row with the same body and the new model,
archives the prior default and records `prompt.model_selected`. The worker reads the model
from the same current prompt row as the body, so prompt and model cannot drift into two
configuration histories. A switch is refused while an enhancement lease is active.

The current accepted defaults remain selected:

```text
descriptor        openai/gpt-5.6-sol
image generation  openai/gpt-image-2
```

OpenAI image models keep explicit size and quality parameters. Other curated image models
use OpenRouter's common 1:1 edit contract; Loupe converts a square result to the configured
1280×1280 PNG and refuses a wrong aspect ratio. Size, quality, reasoning effort and
provider credentials are not user-selectable.

**Rejected:** listing every OpenRouter model, accepting an arbitrary slug, changing the
provider key, silently changing the current default as part of deployment, or treating a
model selection as acceptance evidence. A newly selected model still has to prove
structured description output, jewellery fidelity and cost before Phase 3C can complete.

---

### D52 — Image redo is a durable, image-only job with a conservative paid-call fence

*Implementation decision, 2026-07-30.*

A redo is not performed as an untracked browser request. Loupe first creates an
`image_redo_jobs` row that captures the current image prompt, selected model, cached
description flags, original source version and a reserved next version number. The worker
then writes the generated image to a deterministic R2 key before completing the database
job. A crash after the R2 write recovers that object and makes no second model call.

The job records `generation_started_at` immediately before dispatching the paid request.
If the worker later finds that marker but no durable R2 result, it refuses to
automatically call the provider again: the first request's billing outcome is unknowable.
The operator may deliberately start a new redo, which gets a new job and version number,
but one job never makes two potentially paid calls.

Redo always reuses `intake_files.product_description` and `presentation_class`; it never
invokes the descriptor. The resulting version is appended and remains unselected until
the operator reviews and chooses it.

**Rejected:** doing the generation only inside a server action (a timeout loses its
state), overwriting version 1, automatically selecting an unseen redo, and retrying an
ambiguous paid request.

---

### D53 — Duplicate warnings use a 64-bit source pHash with an explicit review pair

*Implementation decision, 2026-07-31.*

Loupe computes a deterministic 64-bit perceptual hash from the decoded source photograph:
32×32 greyscale pixels, a two-dimensional DCT, and the median-thresholded 8×8 low-frequency
block. Two photographs at Hamming distance 8 or less are possible duplicates.

The threshold is deliberately a warning threshold, not a correctness boundary. A
`duplicate_reviews` row stores the canonical ordered pair and the operator’s decision,
preventing the same dismissed pair from returning while preserving who decided and why.
Only an ungrouped photograph may be marked duplicate; grouping or publishing wins over a
late duplicate action. Dismissal never changes either photograph.

**Rejected:** exact checksums (miss resized/recompressed copies), a learned similarity
model (non-deterministic and paid), silently deleting one file, or blocking publish on a
distance threshold.

---

### D54 — Shopify reconciliation is read-only, durable and single-run leased

*Implementation decision, 2026-07-31.*

The daily reconciliation reads every `published` Loupe draft from Shopify in bounded
batches and compares identity plus catalogue fields that Loupe owns: product existence,
status, handle, title, product type, required tags, description, material, variants and
recorded media. Each run and mismatch is stored immutably and audited.

One database lease admits a single active run. Overlapping cron or manual requests return
the active run instead of issuing the same full-store read twice. A failed run remains
visible with its readable error; a later daily run is a new record.

Reconciliation never edits Shopify and never rewrites a draft to match observed drift.
Repair requires a separate deliberate operator workflow after the mismatch is understood.

**Rejected:** automatic “healing” (could overwrite an intentional Shopify edit), comparing
only row counts, keeping only the latest result, and running one unbounded request per
product.

---

### D55 — Reasoning-effort suppression applies to every reasoning-capable curated describer, not only OpenAI

*Business decision, 2026-07-31: the owner selected `google/gemini-3.1-pro-preview` as the
describe model from the Phase 5 selector (D51) and its very first live call failed.*

`supportsReasoningControl()` sent OpenRouter's unified `reasoning: {effort, exclude}`
control only when `model.startsWith('openai/')`. That predates D51's multi-provider
describe selector — it was written when `gpt-5.6-sol` was the only describe model that
existed — and nobody revisited it when D51 exposed nine more. OpenRouter's own
documentation states the parameter is normalised across OpenAI, Anthropic, Google Gemini
"thinking" models and Qwen, not OpenAI alone.

The consequence was live and immediate: `google/gemini-3.1-pro-preview` received no
effort/exclude control, spent its completion budget on unsuppressed reasoning (billed even
with `exclude: true` — the docs are explicit that excluded reasoning is still generated and
charged, just not returned), and returned `` ```json\n{"description": `` — fenced *and* cut
off before any content. `parseStructuredDescription()` correctly rejected it
(`invalid_json`); that parser stays exactly as strict as D41 requires — rejecting fenced or
prose-wrapped JSON is deliberate and tested (`tests/presentation.test.ts`), and this
decision does not touch it. The fix belongs upstream, in making the request itself produce
bare JSON regardless of which curated model is selected.

`REASONING_CAPABLE_PREFIXES` in `src/lib/enhance/openrouter.ts` now covers
`openai/`, `google/`, `anthropic/` and `qwen/` — every family OpenRouter documents as
supported, which is also every family in the ten curated describe models
(`src/lib/prompts/models.ts`). `max_completion_tokens` also moved 256 → 512 as a margin for
suppressed-but-billed reasoning tokens; `MAX_COST_USD_PER_DESCRIPTION` still bounds actual
spend independently, so this does not weaken that ceiling. `MAX_COST_USD_PER_IMAGE` (D35,
$0.20) is untouched and was already fully model-agnostic — it checks the provider's actual
reported `usage.cost`, never a token estimate, regardless of which curated image model is
selected.

**Rejected:** loosening `parseStructuredDescription()` to strip a markdown fence before
parsing. That would weaken a deliberate, tested strictness boundary (D41) to paper over a
symptom instead of the cause, and would not have fixed this specific failure anyway — the
captured response was truncated mid-value, not merely fenced; stripping the fence alone
still leaves incomplete JSON. **Rejected:** sending `reasoning` unconditionally to every
model string. The curated list is bounded (D51) and OpenRouter does not document behaviour
for a reasoning-incapable model receiving the parameter, so scoping to the four confirmed
families is the evidence-grounded choice rather than an assumption.

---

### D56 — The Gemini describe failure was the markdown fence, not reasoning tokens; the prompt was fixed directly, not guessed at again

*Correction, 2026-07-31, same day as D55. A second live failure on
`google/gemini-3.1-pro-preview` after D55 shipped — same symptom, fenced/truncated JSON —
forced an actual empirical test instead of a second theory.*

Two real calls were made to `google/gemini-3.1-pro-preview` through the live
`OPENROUTER_API_KEY`, same prompt, same image, `reasoning: {effort: 'minimal', exclude:
true}`, `max_completion_tokens: 3000`:

```text
A: current prompt body            → completion_tokens 121, reasoning_tokens 0, finish_reason
                                     "stop" (NOT truncated) — but wrapped in ```json anyway
B: prompt + explicit "no markdown, → completion_tokens 122, reasoning_tokens 0, finish_reason
   raw JSON only" instruction         "stop" — clean bare JSON
```

This overturns D55's working theory. Reasoning tokens were not the dominant cost in either
call (`reasoning_tokens: 0` both times, well under the old 256/512 ceiling) — the model
simply defaults to wrapping JSON in a markdown fence regardless of reasoning settings, and
`parseStructuredDescription()` correctly, deliberately rejects that (D41). D55's earlier
live failure that looked like pure truncation was most likely an unlucky call landing on
the opaque, provider-controlled reasoning spend OpenRouter's own docs warn about for Gemini
3 (`thinkingLevel` — "the actual number of reasoning tokens consumed is determined
internally by Google... no publicly documented token limit breakpoints") — real, but not
the dominant failure mode.

Two changes, evidence-scoped to what was actually measured:

1. The live `describe` prompt was updated through the proper Phase 5 mechanism —
   `create_prompt_version()` then `promote_prompt_version()`, actor
   `script:describe-prompt-fence-fix`, fully audited — appending: *"Output raw JSON only. Do
   not wrap it in markdown, code fences, or triple backticks. The response must start with {
   and end with } and contain nothing else."* Not a raw `UPDATE` — prompts are immutable,
   versioned, audited data (D51), and a direct write would have bypassed that contract even
   though the effect was correct. Because D51 already carries a prompt's body forward
   verbatim when the model changes, this instruction now benefits every future model
   selection automatically, not only Gemini.
2. `max_completion_tokens` raised again, 512 → 1500 (src/lib/enhance/openrouter.ts). Not
   because 1500 was measured as necessary — 121-122 tokens sufficed in both real calls — but
   because Gemini's own reasoning spend is documented as opaque and non-deterministic, so a
   generous margin absorbs an occasional heavy call without the request-level ceiling being
   the thing that turns it into truncated garbage. `MAX_COST_USD_PER_DESCRIPTION` still
   bounds actual spend from the real reported cost regardless of this number (D39) — a call
   that genuinely runs long is still caught there, just by the ceiling that was designed to
   catch it, not by an undersized request parameter.

**Rejected:** trusting the first fix without a real call. D55 was reasoned correctly from
OpenRouter's documentation but was not empirically verified against the specific model in
production, and it shipped anyway — the second failure is the direct cost of that. **Not
repeated here**: both changes in this decision were checked against real OpenRouter
responses before being promoted to the live prompt.

---

### D57 — Intake accepts GIF and TIFF; HEIC/HEIF stays rejected until decoding is verified

*Implementation decision, 2026-07-31, prompted by the owner asking for broader format
support alongside the describe-model fix.*

`sharp`/libvips in the deployed environment (checked directly via `sharp.format` and
`sharp.versions` at runtime, not assumed) reports working `gif` and `tiff` codecs. Both were
added to `discover_intake_file()`'s MIME allowlist and to `originalExtension()` in the
enhancement worker (`supabase/migrations/20260731120000_widen_intake_image_formats.sql`),
per D31's own anticipation that widening the intake format list would be "a deliberate
capability change" made later, on evidence.

HEIC/HEIF — the default iPhone camera format — was deliberately left out. The same runtime
check shows `sharp.format.heif.input.fileSuffix` lists only `.avif`: libheif is present, but
without the licensed HEVC decoder that real `.heic` files are encoded with. Accepting the
MIME type at intake without being able to decode it later would trade a clear, immediate
"unsupported format" rejection for a confusing failure deeper in the enhancement worker.

**Rejected:** accepting `image/heic` on the assumption that "the HEIF library is present, so
it probably works" — the fileSuffix list is direct evidence it does not, and this project's
standard is verifying provider/library contracts, not inferring them. Real HEIC support
needs either a differently-built image library or an explicit conversion step, and is future
work if the photographer's camera actually produces `.heic` files — nothing observed in
production so far has.

---

### D58 — Serverless functions run in Mumbai (`bom1`), beside the database

*Performance decision, 2026-07-31, measured rather than assumed.*

There was no `vercel.json`, so functions defaulted to `iad1` (Washington DC) while Supabase
is `ap-south-1` (Mumbai), the R2 bucket is APAC (D4) and the operators are in Jaipur. Every
database round trip crossed the Pacific twice. Confirmed from the response header rather
than inferred — `x-vercel-id: bom1::iad1::…` means the Mumbai edge accepted the request and
a Washington DC function served it.

This is not one slow query, it is a latency multiplier on every wave of them. `/console`
issues several dependent waves — authorise, then queue, then the grouped photographs of
those drafts, then their versions — and each wave paid the full intercontinental round trip.

Measured against `/health`, which is a fixed set of counts and therefore a fair before/after:

```text
iad1 functions   0.738s · 1.101s · 1.289s
bom1 functions   min 0.331s · median 0.369s · mean 0.455s   (6 warm runs)
```

Roughly a 3× improvement at the median, and it compounds on the console, which does far
more database work than `/health`. `regions: ["bom1"]` in `vercel.json` is now the pinned
choice. Note the first request after any deploy is a cold start (4.18s was measured
immediately post-deploy) — that is the function booting, not the region, and it does not
recur while warm.

**Rejected:** moving the database to `iad1` instead. The bucket is already APAC and the
operators are in Jaipur, so the database is in the correct place and the compute was not.
**Rejected:** leaving it and caching harder. These screens re-check authorisation and
re-sign image URLs on every render by design (D11, D4); the correct fix is to make the
round trip short, not to cache the things that must not be cached.

---

### D59 — Every protected screen has a `loading.tsx` boundary

*Implementation decision, 2026-07-31.*

`/console`, `/tracking` and `/prompts` are all `force-dynamic`. Without a `loading.tsx`,
Next.js App Router holds the PREVIOUS page on screen for the entire server round trip, so
clicking Tracking produced no visible change until the new page was fully ready — which
reads as a dead control and invites the second and third click the owner reported.

Each route now renders `ScreenSkeleton` in its own Suspense boundary: the sidebar column,
header and card geometry of the real screen, so navigation acknowledges the click instantly
and the layout does not jump when real content arrives. This is presentation only — no
authorisation decision is made in a skeleton, and the real screen still re-runs
`requireOperator()` before reading any data.

**Rejected:** a centred spinner (loses the layout, causes a visible jump) and making the
screens static or cached (they are dynamic for authorisation and presigned-URL reasons that
D11 and D4 make structural).

---

### First fix that shipped without being checked — read before repeating the mistake

D55 was deployed on documentation and reasoning alone. It was directed at a real, correctly
diagnosed class of problem (reasoning-capable models restricted to `openai/` only) and the
change itself was not wrong — but it was not the actual cause of the failure it was meant to
fix, and a second live failure on the owner's real upload was the cost of finding that out
in production instead of before shipping. D56 corrected it with two real API calls that
cost a few cents and took under thirty seconds. The project's own standard already says
this — "Provider contracts must be verified against real requests," docs/CONTEXT.md — the
gap here was applying it to a fix, not only to original implementation work.


---

### D60 — Save Draft creates a real Shopify product with status DRAFT

*Business decision, 2026-07-31. Supersedes D7's "no Shopify draft stage"; the rest of D7
stands.*

D7 kept drafts inside Loupe so that Publish was the single approval step. The owner wants an
unfinished product visible in Shopify, where the rest of the team already works, rather than
only inside Loupe. That is a reasonable reason to reverse the decision, and it was taken
explicitly rather than drifted into.

**The consequence that had to be accepted first.** A Shopify product needs a SKU and a
handle, and the handle is the idempotency key for `productSet` (hard rule 2). So drafting to
Shopify allocates the SKU at DRAFT time instead of at publish, and a draft that is abandoned
burns that number permanently. Gaps are survivable here — `RS218`, `RS220` and `RS222` are
already missing from the live store and nothing depends on contiguity (D27) — but this is a
real, irreversible cost per abandoned draft, and the owner accepted it knowingly.

What changed, and what deliberately did not:

| | |
|---|---|
| `reserve_draft_identity` | gains `p_require_publishable boolean default true` |
| that flag relaxes | **the price guard only** |
| still enforced for a draft | category present, confirmed Shopify tag (D23), D27 category pin |
| still enforced for publish | every block in hard rule 8, unchanged — the default is `true` |
| Loupe draft status | returns to `assembling`; a Shopify draft is not "published" |
| Drive housekeeping | does **not** run for a draft — /Processed means the photograph is done |
| images | not required for a draft; still required to publish (D45) |

The old two-argument function is **dropped** rather than left beside the new one. Adding a
parameter in Postgres creates an overload, and two live versions of the function that
allocates SKU numbers is exactly the ambiguity this project cannot afford.

`record_draft_shopify_product()` is separate from `mark_draft_published()` on purpose. The
latter means "this is in the live catalogue" and also publishes the intake rows and counts
colour usage; a Shopify draft is none of those things. It also resets the draft from
`publishing` back to `assembling` — the first cut did not, and the deployed-SQL check caught
a draft left permanently mid-publish, uneditable in the console and reported as stalled by
Tracking within the hour.

A Shopify draft with no price yet is sent at `0.00` because Shopify requires a number. It can
never be *published* at that figure: hard rule 8 still blocks an empty or zero price on the
ACTIVE path, so the placeholder cannot escape into the live catalogue.

Saving is **not** failed when Shopify is unreachable. The operator's typing is already in
Postgres by that point, and losing it because a third-party API blinked is a worse outcome
than a draft that has not reached Shopify yet. The failure is reported to the operator, and
the next save retries against the same reserved handle.

**Rejected:** relaxing the price guard globally instead of behind a flag — that is hard rule
8, and the whole point of D18 is that the database enforces it independently of the UI.
**Rejected:** a second "Send to Shopify" button (offered and declined; the owner wants Save
Draft itself to do this). **Rejected:** reusing `mark_draft_published` for drafts, which
would have published the intake rows and counted colour usage for a product nobody has
approved.

---

### D61 — Client navigation is cached for 30 seconds; the auth lookup is memoised per request

*Performance decision, 2026-07-31.*

Two caches, both deliberately narrow, added after D58/D59 left switching sections still
paying a full round trip each way.

`experimental.staleTimes.dynamic = 30` lets the App Router reuse an already-fetched section
for 30 seconds. Every screen is `force-dynamic`, so without it the router re-fetched the
whole payload on every navigation, including bouncing straight back to a section the operator
had just left. Thirty seconds is matched to how the tool is used: new work arrives from Drive
on a cron measured in minutes, and the console separately polls its own counters every five
seconds and refreshes when work completes, so a cached shell cannot hide finished work.

`currentOperator()` is wrapped in React's `cache()`, which memoises **per request**. One
render can authorise several times across the page and the components and actions it fans out
to, and each of those was a separate round trip to a database in another region.

Neither is a security boundary, and this is the part worth being explicit about: the memo
dies with the request, and authorisation is still re-read from `app_users` on the operator's
very next request and inside every server action (D44). Deactivating someone still takes
effect immediately. A cached navigation payload cannot authorise anything — every mutation
re-checks server-side before it touches the database.

**Rejected:** caching the queue or draft data itself. Those must stay live — a stale queue
is how two operators group the same photograph — and D11 makes the browser structurally
unable to read the database directly anyway.


---

### D62 — R2 objects are deleted 7 days after a product reaches Shopify; the rows are kept forever

*Business decision, 2026-08-01.*

Nothing deleted anything from R2 before this, so every original (up to 50 MB) and every
generated version accumulated indefinitely. Retention now runs daily and purges a
photograph's objects seven days after its product reached Shopify — by EITHER route:
published, or saved there as a draft (D60).

The bytes are genuinely redundant at that point, from two independent directions: Shopify
serves the published image from its own CDN, and Google Drive `/Processed` still holds the
untouched original. The owner chose to purge everything for the photograph — original,
generated versions and thumbnails — rather than versions alone, because the original is the
largest file and keeping it saves little.

**What is deleted and what is emphatically not.** The `image_versions` ROW is never deleted.
It carries the exact model and exact `prompt_text` behind every published image, and that
record is the entire mitigation for silent style drift (D5) — it is what makes "these forty
products look different, and here is the model string that produced them" answerable months
later. A new `purged_at` column marks that the bytes are gone; the audit trail outlives them.

Two mechanics worth knowing:

- `shopify_first_sent_at` is stamped by a **trigger** on the null → non-null transition of
  `shopify_product_id`, not by editing `mark_draft_published` and
  `record_draft_shopify_product`. The trigger catches every route into Shopify including any
  future one, and cannot drift out of step with them. Re-publishing does not restart the
  clock.
- A version is marked purged only when **every** one of its objects actually deleted. Marking
  it after a partial failure would strand the survivor: nothing would ever look at that key
  again and it would sit in the bucket permanently, invisible and still billed.

**Rejected:** deleting the `image_versions` rows to reclaim a few hundred bytes, which would
trade the drift audit trail for nothing. **Rejected:** running retention continuously —
deleting bytes is the least urgent thing Loupe does and the least reversible, so it runs once
daily in the quiet window after reconciliation.

---

### D63 — A redo shows its prompt before it is paid for, and may be edited for that product only

*Business decision, 2026-08-01.*

"Redo image" spent roughly $0.07 immediately, on a prompt the operator could not see. It now
opens the exact resolved text — description injected, composition paragraph substituted —
and lets the operator edit it before pressing Continue.

An edit applies to **that redo only**. It is deliberately not a new prompt version: prompts
are immutable, versioned and audited (D51), and a tweak for one awkward photograph must never
quietly become the catalogue-wide default. `image_redo_jobs.prompt_override` records that a
human edited it; `image_versions.prompt_text` still stores the exact bytes sent, so a redo
from an edited prompt stays exactly as traceable as any other.

The operator edits the RESOLVED prompt, so no `{{TOKEN}}` should survive. One is refused
rather than sent — the image model would receive it as literal text and quietly degrade the
result. Resolution is shared with the queueing path so the preview cannot drift from what is
actually sent.

---

### D64 — Skipped work is "on hold": resumable, or discarded out of RAW

*Business decision, 2026-08-01.*

Skipping was terminal and invisible — the row sat in Tracking's All list reading "Skipped"
while the file stayed in RAW, rescanned every fifteen minutes forever. Held work is now
first-class:

- it is classified as **On hold** in the in-progress group, where an operator will look for
  it, rather than filed under complete;
- **Resume** returns it to the queue with a **fresh retry budget**. A hold is a human
  decision, not a failure; inheriting spent attempts would leave resumed work one error from
  terminal (hard rule 4);
- **Discard** removes it for good.

Discard's ORDER is the whole design, and both alternatives are wrong. Drive file out of RAW
first, then the R2 objects, then the database row. Deleting the row first strands a file in
RAW that Loupe no longer knows about — the watcher rediscovers it within a minute and it
reappears in the queue, which is precisely the confusion this feature exists to end. Every
step before the last is idempotent, so a failure part-way leaves the row intact and the
operator simply presses Discard again.

The Drive file is **moved to a `/Discarded` folder, not trashed**. Phase 4 proved the service
account cannot trash a file owned by the operator's own Drive; moving it out of RAW is what
actually matters. `DRIVE_DISCARDED_FOLDER_ID` is optional and falls back to the Processed
folder, so the feature works before that folder exists.

**Rejected:** leaving the Drive file in RAW and only removing the Loupe row — the watcher
would simply rediscover it. **Rejected:** allowing discard of grouped or published work;
both are refused in SQL as well as in the UI.

---

### D65 — A style preset is a PAIR of prompts, and the pair moves together

*Reported from the live console, 2026-08-01.*

Two defects, both from the same root cause: presets were built as image prompts only.

**"Add or remove the composition token so it appears once."** `validate_prompt_body()`
predates `uses_composition` and demanded exactly one `{{COMPOSITION_DETAIL}}` token from
*every* image prompt. The hand-chain and bag presets deliberately carry none, so they could
be saved but never promoted — D51's "create, then deliberately promote" flow was broken for
exactly the presets that most needed it. Validation now takes the staging flag and requires
one token or zero accordingly, refusing **both** directions.

**Half a preset was a reachable state.** Promoting the image half alone left the accepted
describer — written for jewellery lying on a surface, forbidding any mention of a hand,
speaking in stones and clasps and prongs — feeding the hand-chain and bag prompts. Every
preset now has a describe half joined by `preset_slug`, and `promote_prompt_preset()`
promotes both inside one transaction. Marble and yellow reuse the accepted describer
byte-for-byte: a described piece must not change because the surface under it did.

**`uses_composition` is DERIVED from the body, never asked for.** One token means the
describer composes; zero means the prompt stages the product itself; two or more is refused
with its own message. The flag and the tokens therefore cannot disagree, and editing a
preset body needs no second control that could be set wrongly. The cost is that deleting the
token silently *changes* a prompt's meaning instead of erroring, so `/prompts` states which
of the two was saved in the confirmation line.

**The bug this class of change exists to catch:** `promote_prompt_version()`'s
reactivation branch copied name, body, kind and model — but not `uses_composition` or
`preset_slug`. Since every preset ships archived, that copy is the *only* path a preset can
be promoted through. It would have produced a live prompt flagged describer-composed with no
token in its body, and `resolveImagePrompt()` would have thrown on every enhancement from
that moment. It is now covered by a test that asserts the promoted copy's flag *and* its
token count.

**Rejected:** letting the describer keep choosing a composition class for the self-staging
presets and ignoring it in code — the class would still be recorded against the photograph
and read as meaningful later. It is recorded and explicitly documented as unused instead.
**Rejected:** a `uses_composition` checkbox on the create form. See D51 — one more control
that can contradict the text next to it.

---

### D66 — The accepted prompt is a preset too, and feedback is dismissible

*Reported from the live console, 2026-08-01.*

Two follow-ups to D65, both found by the owner using the picker rather than reading it.

**The picker offered four alternatives and no way back.** The live pair carried no
`preset_slug`, so nothing read as "in use" and an operator who tried marble had no button
that returned them to the prompt the catalogue was actually built on. The accepted pair is
now the `satin` preset — and it is genuinely not marble: the accepted background is
ivory-champagne satin with soft folds.

The two live rows are **tagged, not copied**. A copy would have to be kept byte-identical to
the accepted body forever, and the first time the two drifted the preset would quietly stop
being the thing it claims to be.

**"Add or remove the composition token so it appears once." would not go away.** The string
no longer existed anywhere in the deployed database — every action on `/prompts` returns its
outcome in the query string, so the failed attempt had pinned its message to the address bar
and every reload re-rendered it. A stale error is indistinguishable from a live one, which
is worse than no message: it makes a fixed thing look broken.

Every banner now carries **Dismiss**, a plain link to the clean URL. No client JavaScript, so
it cannot fail to clear. **Rejected:** stripping the parameter with `history.replaceState`
after mount — a real error would vanish before it was read.

---

### D67 — Tracking shows a thumbnail for drafts and Shopify mismatches too

*Reported from the live console, 2026-08-01.*

Only intake rows had a picture. `thumb: null` was hardcoded on draft rows, on Shopify
mismatch rows and on the failed-run row, so Tracking rendered an empty grey square for every
product — the rows an operator is most likely to be triaging, since a draft is the unit of
work they actually recognise.

A draft's cover is **image position 1** — the operator's own order, and the one Shopify shows
first. Mismatch rows resolve through the same map; their drafts are *published*, so they are
not in the draft query and their ids are collected separately.

**Purged versions never produce a URL.** Retention deletes the R2 object seven days after
publish and deliberately keeps the row for the audit trail (D5), so `thumb_key` still reads
fine and still presigns fine — and then 404s in the browser. That would surface a week after
the work, on published products only. A blank square is honest; a broken image looks like a
bug in the console. The rule now also covers intake rows, which had the same latent hole.

The two selection rules were pulled into `src/lib/tracking/thumbs.ts` purely so they could be
tested — the read model is `server-only` and cannot be imported from vitest.

**Rejected:** falling through to image 2 when the cover is purged. Two different products
would then show the same photograph and look like a duplicate.

---

### D68 — Four photographs per tick, in parallel; finished failures leave /Raw

*Business decision, 2026-08-01, after the owner asked why concurrency would cost more.*

**It does not, and the earlier claim was wrong.** A photograph costs $0.0756 (measured:
$0.005992 describe + $0.069611 image). Four hundred of them cost ~$30 whether that takes
twenty minutes or three hours. Concurrency changes the rate at which a fixed cost is paid,
not the price. The only thing it genuinely changes is how much an *unnoticed* mistake
accumulates before a human looks: ~$9/hour becomes ~$36/hour. That is an argument for an
aggregate spend cap, which is still **not built**, and it was not a reason to withhold the
throughput the business asked for.

**Parallel, not a bigger sequential batch.** Four sequential calls at ~65 s overrun the
240 s budget and the 300 s Vercel limit, so the fourth would never run. Parallel finishes in
`max(4)` rather than `sum(4)`, which also makes it *less* likely to be killed mid-call than
raising the sequential batch — and a kill after the paid request is the one path that can pay
twice.

Claims are still taken one at a time: each is a single atomic `UPDATE … RETURNING` that takes
the row lock, so concurrent claims would serialise on the database anyway. Only the slow part
runs in parallel.

`Promise.allSettled`, not `all`. `processClaim` rethrows when *this* worker has lost its lease
to a replacement — a fact about one photograph. Rejecting the batch would discard three
siblings' finished work from the result while their rows sit correctly written in the
database. The count surfaces as `stale`.

The cost: a killed tick now strands four leases instead of one. The 900 s lease and the
five-minute sweeper already handle that; it is fifteen minutes of delay, not lost work.

**Discovery nudges enhancement.** Both jobs already run every minute, so this only removes the
gap between them — up to a minute of dead time on the first photograph, which is the entire
wait when someone drops in a single test image. Fire-and-forget, two-second abort, exactly the
pg_net pattern. `CRON_BASE_URL` was **missing from Vercel production**, so the first version
of this would have silently done nothing for ever while every test passed; the variable is now
set and the nudge returns its reason instead of a bare boolean.

**Terminal failures leave /Raw for /Discarded.** Only `failed` and `cost_ceiling_failed` move.
`retry_scheduled` must not: the photograph is coming back, and a file in /Discarded would tell
whoever is watching the folder that Loupe had given up on queued work. Drive file ids are
stable across moves and the worker downloads by id, so Retry from Tracking still works.

**This is not a spending guard, and must not be sold as one.** Re-scanning /Raw has never
re-enqueued anything — `drive_file_id` is UNIQUE, so a file left in place is read and skipped
(hard rule 3). It keeps the folder honest for the human looking at it, which is a smaller and
different claim than preventing runaway spend.

---

### D69 — Three confirmed malformed live SKUs are excluded from counter seeding

*Business decision, 2026-08-01, confirmed for the live-store cutover.*

The live catalogue contains three numeric-looking SKU typos whose product titles prove the
intended sequence numbers:

- `NK7801` is Necklace 801 and means `NK801`;
- `BK3367` is Bracelet Kada 337 and means `BK337`;
- `AK0834` is Anklets 084 and means `AK084`.

They are valid under the generic `<letters><digits>` parser, so merely taking the largest
parsed number would permanently raise the monotone counters to 7801, 3367 and 834. They are
therefore excluded **before** maxima are calculated. The dry-run report and the audit event
still list every excluded row and its confirmed correction; discarding them from the counter
calculation does not mean hiding them or deleting the products from Shopify.

The exclusion is an exact allowlist of these three SKU strings, never a numeric heuristic.
A future unusually large SKU may be genuine, and silently treating it as a typo would be the
same class of irreversible catalogue error in the other direction. Adding another exclusion
requires the product title or another business-owned source proving the intended number.

---

### D70 — Stock belongs to the customer choice; trays use a `Number` option

*Business request, 2026-08-03.*

The old draft had one `stock` integer and copied it onto every colour variant. That cannot
represent either of the two real catalogue cases: Gold and Silver having different
quantities, or one tray photograph containing thirty labelled rings with different
quantities. `product_draft_variants` now stores the customer-facing option value and its
own non-negative stock.

A product has exactly one option mode:

| mode | Shopify option | inventory source |
|---|---|---|
| `none` | `Title / Default Title` | `product_drafts.stock` |
| `colour` | `Colour` | one row per normalised colour |
| `number` | `Number` | canonical values `1..N`, one row per photographed label |
| `size` | `Size` | one row per trimmed ring-size label |

Colour, Number, and Size are alternatives, not a cross-product. A tray number identifies the exact
piece visible in the photograph; adding a second colour dimension would invent combinations
that are not physically present. If the business later photographs genuine colour × number
combinations, that is a separate two-option design rather than something this schema should
guess today. Numbered trays are capped at 100 choices in Loupe (the reported case is 30).

Every option variant keeps the parent SKU. That preserves the verified live-store convention
(`AK011` on Gold and Silver) and extends it to numbered and size choices; Shopify permits shared SKUs.
Publishing and the zero-stock guard sum the authoritative option rows, while the actual
Shopify mutation sends each row's exact stock to the primary location. Reconciliation still
does not compare live inventory because sales legitimately change it (D54).

`product_drafts.stock` deliberately remains for simple products and for rolling-deploy
compatibility with the old console. When options exist it mirrors the largest row, not the
sum: the old screen interprets that field as “stock per colour,” so storing the sum would
double it on every save. A trigger keeps the mirror stable; new code never uses it to publish
option inventory.

The migration keeps one defaulted `p_colours` compatibility input on
`save_product_draft()` rather than leaving a second overload. The old deployed bundle can
continue saving during rollout, but new saves send `variant_kind` plus structured rows.
Colour usage ranking ignores every non-colour row because numbers and sizes are not colour
vocabulary to suggest on the next product.

---

### D71 — Catalogue-ready manual uploads bypass both AI calls

*Business request, 2026-08-03.*

A photographer may already have a finished JPEG, PNG or WebP that should enter the normal
Pending/product-draft flow without first going through Drive `/RAW`, description generation,
or image enhancement. The browser uploads that file directly to one private R2 object using a
15-minute signed PUT URL. A durable `manual_uploads` row ties the URL to its authenticated
operator and lets completion be safely retried.

Completion does not trust the browser's metadata. The server reads the private object back,
checks its exact byte count, decodes it, verifies the declared format, reads its oriented
dimensions, and derives only a thumbnail and perceptual hash. One transaction then creates an
`intake_files` row with `source = 'manual'` and status `enhanced`, plus one selected
`image_versions` row whose storage key is the untouched uploaded original. No prompt, model,
or AI cost is involved. Manual rows are excluded from Drive housekeeping. D74 later permits a
deliberate image-only AI redo from the immutable R2 original; its synthetic `manual:<uuid>`
identity is never sent to Drive.

Direct browser upload is deliberate: sending a full-resolution photograph through a server
action would be subject to the deployment platform's request-body ceiling. The R2 bucket stays
private. Its CORS configuration allows only `PUT`/`HEAD` from the exact console origin and
still requires the signed URL; it is not public read or public write access.

---

### D72 — Deleting a Shopify draft retires its SKU; it never reallocates it

*Business clarification, 2026-08-03; reinforces D2 and D60.*

> **Superseded by D81 (2026-08-04).** The SKU still remains retired, but full and daily
> reconciliation now delete the Loupe draft instead of allowing Save draft to recreate it.

Once Save draft reserves an SKU and handle from the draft's category sequence, both remain
frozen on that Loupe draft. If somebody deletes the corresponding Shopify DRAFT product,
the next Save draft addresses `productSet` by the same handle, recreates the product with the
same retired SKU, and replaces Loupe's stale Shopify product id with the newly returned id.
The number is not put back into the category sequence. A gap is harmless; reusing a number can
create two physical products with one SKU when requests overlap or a deleted item is restored.

Loupe therefore does not query Shopify for `max(SKU) + 1` during Save draft or Publish.
Shopify permits duplicate SKUs, multiple publishes can be in flight, and deleted/draft products
make a catalogue maximum an unsafe allocator. Per-category accuracy comes from the category's
confirmed prefix plus the atomic Postgres counter. If products are created outside Loupe, the
explicit `seed:counters` reconciliation may raise each counter to Shopify's verified maximum
during a quiet operational window; it never lowers a counter and is not part of the publish
transaction.

---

### D71 — Colour choices are selected and previewed as swatches

*Business request, 2026-08-03.*

The customer choice remains a normalised human name (`Gold`, `Silver`, `Rose Gold`) because
that is the stable Shopify option value and the only useful audit label. The console no
longer presents those names as its primary visual control: it merges category-ranked
remembered colours with a fixed jewellery palette and renders circular swatches in both the
picker and the image preview. Each selected swatch keeps its independent stock input.

Metal finishes use deliberately distinct treatments rather than flat yellow/grey/pink.
Simple combined names such as `Red / White` render as split swatches. Unknown remembered
vocabulary uses a neutral custom marker; hashing an unknown name into a random hue was
rejected because it would look authoritative while potentially showing the wrong colour.

The name is still exposed through labels and hover text for accessibility. D75 supersedes the
original publish boundary by adding Shopify-native saved colours and explicit permissions.

---

### D73 — Ring size is a fourth single-option stock mode

*Business request, 2026-08-03.*

Some rings are one design sold in multiple sizes, and inventory belongs to the exact size.
Loupe therefore adds `size` beside `none`, `colour`, and `number`. It publishes one Shopify
option named exactly `Size`; every option value is a separate tracked Shopify variant with
its own stock at the primary location and the same parent SKU.

The console offers numeric sizes 4 through 30 for quick entry, but storage is deliberately
not a numeric-only column. Ring sizing systems differ, half sizes are real, and the catalogue
may use labels such as `US 7` or `Adjustable`. Values are trimmed, internal whitespace is
collapsed, and duplicates are refused case-insensitively. A product still chooses exactly
one option dimension: this change does not create colour × size combinations.

The deployed save RPC keeps its existing signature for rolling compatibility. The database
check and guarded function definition now accept/persist size rows; the legacy parent stock
continues mirroring the largest option row, while publishing and validation use the
authoritative per-size rows.

---

### D74 — Every selected image is reviewable; manual AI is opt-in; console deletion stops at Shopify

*Business request, 2026-08-03; extends D52, D64 and D71.*

The product editor renders every selected photograph at review size in Shopify publish order,
one below the next in its existing vertical scroll. The compact image list still controls
selection, version choice and ordering; it is no longer the only way to inspect images beyond
the first one.

A catalogue-ready manual upload still bypasses both AI calls on intake. The operator may later
choose **Run AI enhancement**, which uses the existing durable image-only redo, including prompt
review and an unselected generated version that must be accepted deliberately. It does not call
the descriptor retroactively: missing description is settled and the existing flat-curve
presentation fallback is recorded so the image job can run from the immutable R2 original.
Re-queuing the ordinary intake worker was rejected because that worker downloads by Drive id and
manual uploads deliberately have only a synthetic `manual:<uuid>` identity.

Delete is available only while a photograph is ungrouped in the Pending console. A database claim
atomically moves it to hold before external cleanup, so grouping and deletion cannot both win. A
Drive source moves to `/Discarded`, then its R2 objects and database row are removed; a manual
source skips Drive and removes R2 before its database row. Current product members, published
rows, and any photograph ever attached to a draft already sent to Shopify are refused in the
database, even if a stale browser tries to call the action. From that point onward, deletion is a
Shopify catalogue operation. A completed manual-upload handshake cascades only when its intake is
intentionally deleted; the durable event audit remains.

---

### D75 — Colour variants use Shopify Color default entries and may own one image

*Business request, 2026-08-03; supersedes the Shopify publishing boundary in D71.*

Loupe publishes the option with Shopify's exact native name `Color`, not the British `Colour`
label used internally. Each selected value links through the standard `shopify.color-pattern`
category metafield to the `shopify--color-pattern` metaobject Shopify materialises when a merchant
selects a Color **Default entry** in Admin. Existing merchant entries win; Loupe creates a missing
record only for a known solid palette colour with a deterministic handle, hex swatch, and standard
taxonomy colour id. It refuses to invent a native record for an unknown, split, patterned, or
multi-colour label because that would turn a visual guess into durable store-wide data. The app
must have `read_metaobjects` and `write_metaobjects` as well as its existing product and inventory
scopes. Shopify does not expose this category-owned definition through
`standardMetaobjectDefinitionEnable`; a new store activates it once by adding Color to any
categorized draft product, selecting one value under Default entries, and saving. Loupe reports
that exact one-time setup instead of trying an unrelated standard-definition mutation.

Every selected image remains ordinary product media unless the operator optionally assigns it to
a colour. The draft stores that relationship, publishing includes the same file in product media
and as the matching variant's featured file, and at most one image may target each colour because
Shopify exposes one featured media reference per variant. Moving the assignment is preferable to
silently accepting two competing featured images. Switching the draft away from colour mode or
removing a selected colour clears the now-invalid image relationship.

---

### D76 — Shopify Color retries repeat the linked metafield and never reuse failed media

*Production acceptance finding, 2026-08-03; operational detail for D47 and D75.*

Shopify accepts a new `productSet` with a native Color option, but its update path returns a
`CAPABILITY_VIOLATION` when the same request also writes another product metafield unless the
`shopify.color-pattern` list is repeated in `input.metafields`. Loupe therefore sends the same
ordered metaobject ids both in the option's `linkedMetafield.values` and as a
`list.metaobject_reference` product metafield. Each variant still selects one id through
`linkedMetafieldValue`. This duplication mirrors Shopify's current Admin API contract; removing
it makes the first Save-draft retry fail even though product creation works.

Shopify also retains a MediaImage id when fetching `originalSource` ends in HTTP 404. That id is
queryable but cannot be associated with a product again. Crash recovery may reuse media in
`PROCESSING`, `UPLOADED`, or `READY`, but must treat `FAILED` as absent and send a fresh source.
The post-write readback similarly records only non-failed ids. This preserves D47's no-duplicate
retry behavior without trapping a draft on an unusable Shopify file.

---

### D77 — Manual full reconciliation may raise future SKU counters, never renumber history

*Business request, 2026-08-04; extends D2, D54 and D72.*

Tracking exposes one prominent, authenticated **Full reconciliation** control. After an explicit
confirmation it performs the operational checks an owner expects from a manual full run:

1. Shopify-backed Loupe drafts are checked by their reserved handle. A Shopify `ACTIVE` product
   promotes the Loupe draft through the normal publish transaction. A missing Shopify draft is
   reported, but the Loupe draft and its SKU remain reserved; saving that draft recreates the same
   handle and identity.
2. Every published Loupe product is compared with Shopify through the existing durable,
   single-leased reconciliation. Catalogue drift—including SKU differences and deleted published
   products—is reported and never silently overwritten.
3. Every Shopify variant SKU is scanned for known category prefixes. The three confirmed malformed
   live SKUs from D69 are excluded exactly, unknown prefixes and unparseable values are reported,
   and `raise_sku_counter()` is called only where Shopify's maximum exceeds Loupe's counter.

The third step corrects **future allocation**, not existing product history. The database write is
`greatest(current, observed_max)`, so overlapping runs are safe and a deleted product, stale scan,
or lower Shopify maximum can never move a counter backward or make an old SKU reusable. Existing
wrong SKUs remain visible reconciliation issues requiring a deliberate product-specific repair.
The control states this boundary before it runs and records the counter scan in the event audit.

---

### D78 — Native Color product updates omit `productSet.metafields`

*Production failure and acceptance, 2026-08-04; supersedes the linked-metafield workaround in
D76 while preserving its failed-media rule.*

Shopify owns `shopify.color-pattern` once that metafield is connected to the product's native
`Color` option. The option must be changed through `productOptions.linkedMetafield.values`, and
each variant selects its entry through `linkedMetafieldValue`.

`productSet.metafields` is a declarative list, which creates two distinct failures on a native
Color product:

- including only `custom.material` asks Shopify to remove the omitted connected colour metafield
  and returns `CAPABILITY_VIOLATION`;
- repeating the connected colour metafield lets an unchanged retry pass, but adding or removing a
  colour asks Shopify to edit the option-owned metafield directly and returns "To make changes,
  edit the option."

Loupe therefore omits `productSet.metafields` entirely whenever the option is native Color. After
the product/options/variants mutation succeeds, it synchronises the unrelated `custom.material`
metafield with `metafieldsSet`, or removes it with `metafieldsDelete` when an unfinished draft has
no material. This is intentionally a two-call write. If the second call fails, the draft is marked
failed while retaining its handle; the normal retry converges on the same Shopify product and does
not create a duplicate.

---

### D79 — Native saved-colour matching normalises British and Shopify spellings

*Production failure and acceptance, 2026-08-04; narrows D75's existing-entry rule.*

Loupe may display British jewellery vocabulary such as `Multi Colour`, while Shopify's taxonomy
owns the American label `Multicolor`. Saved native Color entries are matched through a canonical
comparison that treats `colour` and `color` as equivalent and ignores spacing and punctuation.
The product variant still receives Shopify's native display label because the linked metaobject is
the source of truth.

This is identity matching, not swatch generation. Loupe reuses the merchant's existing metaobject,
including its richer image/pattern data, and continues to refuse an unknown multi-colour value
rather than manufacture a misleading solid swatch.

### D80 — Enhancement gets exactly three short retries, then shows the error

*Operator decision, 2026-08-04; supersedes the retry counts/delays in D29 and D39.*

An initial description or image attempt receives exactly three automatic retries: after 1 minute,
2 minutes and 5 minutes. If the fourth total attempt fails, the intake row becomes `failed`, its
lease is released, and the last provider/validation error remains visible in Tracking for a human
decision. Manual image-redo jobs use the same retry budget. Permanent errors still fail on their
first attempt, and a redo whose paid generation may already have started still fails rather than
risk charging for a duplicate request.

Description exhaustion no longer silently assigns `flat-curve` and proceeds to image generation.
That behavior hid the real outage and made queued work look inexplicable. A completed description
response that exceeds its configured cost ceiling remains the narrow exception: it already
incurred the cost, so Loupe records the deliberate no-description fallback and moves to the image
stage instead of paying for the same over-budget call again.

When this policy was deployed, existing queued attempt-2 and attempt-3 deadlines were shortened to
their new failure-relative deadlines. Waiting rows at attempt 4 or later were made visibly failed.
No deadline was extended, and every automatic reschedule/failure was written to the event audit.

---

### D81 — Shopify deletion removes the corresponding Loupe draft

*Business direction, 2026-08-04; supersedes D72's recreation behavior and D77 point 1's
missing-draft warning.*

Once a Loupe draft has been saved to Shopify, Shopify is authoritative for whether that product
draft still exists. The daily and manual full reconciliation read the reserved handle. If Shopify
returns no product, Loupe deletes the matching unpublished `product_drafts` row instead of keeping
an editor that can recreate it. Its grouped source photographs are preserved and returned to
Pending; deleting a Shopify product is not permission to destroy the source files or generated
versions.

The SKU remains permanently retired. Deleting the row never lowers the per-category counter, so a
new product receives the next number rather than reusing the deleted identity.

Deletion is a fenced database operation. It compares the exact recorded Shopify product id and
refuses a draft with a live Save/Publish lease, a changed id, or `published` status. This prevents
a stale reconciliation read from deleting a draft that was concurrently recreated or from
orphaning an in-flight Shopify write. Published products continue through normal catalogue drift
reporting and are never silently deleted from Loupe.

---

### D82 — Prompt drafts preserve edits; model copies preserve preset identity

*Operator-reported prompt failure, 2026-08-04; extends D51, D65 and D66.*

Creating an image-prompt version remains structurally guarded because an unusable live template
would stop every enhancement. The form no longer redirects after submission: validation feedback
stays beside the editor and the operator's name, prompt body and model remain intact. A normal
pasted image prompt with no `{{PRODUCT_DESCRIPTION}}` token is not refused; Loupe prepends its
canonical PRODUCT block and says that it did so. Duplicate or ambiguous template tokens are still
rejected rather than silently rewritten.

Model selection is an immutable prompt copy, so it must carry all behavior-defining fields—not
only name/body/kind. `select_prompt_model()` now copies `uses_composition` and `preset_slug`.
Without the former, changing the model of the hand-chain or bag preset makes the live body and
composition flag contradict each other; without the latter, the picker says “Use this preset” for
the preset that is already active. The production pair lost its D66 `satin` tags through the old
copy path; the migration restores them only because both live bodies match the same complete
preset.

---

### D83 — Authenticated screens follow the event audit for live updates

*Operator experience decision, 2026-08-04; supersedes D61's assumption that a Console-only
counter poll is sufficient to keep cached screens current.*

Every authenticated screen mounts one compact server-authorised heartbeat. It reads the latest
monotonic `events.id` plus queued and actively enhancing counts every four seconds while the tab is
visible, and immediately when a hidden tab becomes visible again. The per-tab cursor is retained
across Loupe navigation, so Console, Drafts, Tracking and Prompts share the same stream rather than
each creating an unrelated poll.

The event cursor is the change signal. Current totals alone are not: a photograph can be claimed
and enhanced between two polls and leave the same total at both ends. A meaningful audit event
refreshes the affected screen; intermediate description/image-storage events do not trigger a
costly image-signed read. Existing valid thumbnail URLs are preserved across those state refreshes
to avoid a download storm.

Queued or enhancing work stays visible in a global activity capsule below the shared navigation.
New arrivals, ready photographs and failures produce short global notifications; only failures use
amber because amber still means a human is needed. Tracking now refreshes its rows automatically,
and Console refreshes its grid when a transition can add, remove or change a tile.

The browser does not subscribe to Supabase directly. RLS intentionally gives it zero table access
(D11), and weakening that boundary for convenience would make the publishable key a second data
API. The heartbeat is a server action that re-authorises every call and returns counts plus safe
event names/ids only—no event detail, image keys or secrets.

---

### D84 — Enhancement is a source-authoritative edit, never an aspirational redesign

*Six-product failure review and production probe, 2026-08-04; supersedes D56's 60–100-word
descriptor contract and D51's accepted prompt/model pair.*

The default descriptor is `openai/gpt-5.6-sol`; the default image editor is
`openai/gpt-image-2`. GPT Image 2 is the production default recommended by OpenAI for
identity-sensitive edits and workflows where fewer retries matter. The image prompt follows its
surgical-edit pattern: say exactly what may change, enumerate what must remain invariant, and make
the supplied reference the final authority if text and pixels ever disagree.

Product identity is not adequately represented by generic catalogue prose. The descriptor must
record exact visible counts for discrete design elements, strands and fittings; chain topology;
side-specific component order; attachment and setting type; hardware count; silhouette, relief,
spacing and asymmetry. Ordinary chain links and continuous pavé are not fabricated counts. An
unclear detail stays explicitly unclear. This replaces the old instruction that prohibited exact
component counts—the instruction directly responsible for losing information before generation.

Catalogue styling is subordinate. Satin, marble, yellow, hand-chain and bag prompts may change the
surroundings, permitted pose, lighting and light cleanup, but may not "upgrade" the product. A loose
jump-ring charm cannot become a prong-set stone; a solid motif cannot become a gem or disappear;
chains cannot thicken or change construction; extenders cannot duplicate; asymmetric spacing cannot
be regularised; engraved or sculptural pendants cannot be simplified. The PRODUCT record aids
inspection; the source image wins every conflict.

The common 1200×1600 raw photo is no longer downscaled to 768×1024 before either model sees it.
Model inputs retain their original resolution up to a 2048px long edge and use high-quality 4:4:4
JPEG encoding. GPT Image 2 already applies high input fidelity by default, so Loupe sends no obsolete
`input_fidelity` parameter. Output remains 1280×1280 at medium quality under the independent $0.20
image ceiling.

Six live descriptor probes cost $0.0300–$0.0366 each and recovered all six reported products'
counts and topology. `MAX_COST_USD_PER_DESCRIPTION` is therefore $0.05; leaving it at $0.02 would
discard the good Sol response and silently send the image stage no PRODUCT record. All five saved
presets use the same model pair and maintained identity contract, and preset promotion selects the
newest reviewed revision rather than the oldest historical body.

---

### D85 — Console category creation establishes a complete, immutable SKU sequence

*Business request, 2026-08-04; extends D1, D2, D23 and D75.*

An authenticated console operator may create a new product category from the category picker. The
flow requires the customer-facing name, 2–4 permanent SKU letters, title wording, exact Shopify
collection tag and a leaf Shopify product-taxonomy category. Taxonomy choices come from Shopify's
live taxonomy search and the chosen id is read back from Shopify on the server before it is stored.
Loupe may suggest initials and singular title wording for convenience, but the operator explicitly
confirms every naming field; the database never guesses or silently creates a tag.

`create_console_category()` inserts the active category, a zeroed `sku_counters` row and the audit
event in one database transaction. Creating a category allocates no product number. The first Save
draft or Publish still calls the existing atomic counter and receives 001; an existing category
name or prefix is refused because an SKU sequence cannot be repurposed.

Waist Chains is the first business-established category with no historical Shopify products or
collection to reconcile: prefix `WC`, title pattern `Waist Chain {n}`, exact tag `Waist Chain`, and
Shopify taxonomy `Body Jewelry`. Its counter starts at 0, so the first product preview is `WC001 ·
Waist Chain 001`. Reading Shopify's maximum at publish time, automatically accepting the first
taxonomy search result, and creating category/counter rows in separate requests were rejected.

---

### D86 — A provider quota refusal pauses the queue; it never fails a photograph

*Discovered live on 2026-08-05 while running paid prompt evaluations.*

OpenRouter answers HTTP `402` when the account balance falls below the reserve it holds *before*
starting a request — not only when the balance reaches zero. Measured against `openai/gpt-image-2`:
$0.739737 was accepted, $0.662771 was refused, and neither a 12-word prompt nor `quality: low`
lowered the floor. Chat completions kept succeeding at the same balance, so the describer stays
healthy while every image call fails, and the dashboard still shows positive credit.

Loupe classified `402` as permanent, because `retryable` was true only for `408`, `429` and `5xx`.
A permanent error skips the retry budget and fails immediately (hard rule 4), so a queue running
out of credit would drain into `failed` at up to four photographs per tick, each showing the
operator **"The image model rejected this photograph."** Nothing pointed at billing, and recovery
meant a manual retry sweep across every drained row.

A quota refusal is a fact about the *account*, not the photograph: the same file succeeds unchanged
once credit is restored. So the worker now **abandons its claim** rather than recording an attempt.
`claim_next_intake_file` deliberately does not increment `attempts`, so an abandoned lease expires
and `sweep_expired_intake_leases` returns the row to `discovered` exactly as it was. No `failed`
rows, no retry budget spent, no Drive housekeeping — `terminalFailures` is an allowlist of `failed`
and `cost_ceiling_failed`, so paused work correctly stays in `/Raw`.

`EnhancementError` carries a `quota` flag rather than a matched code string, and the batch reports
`providerQuotaPaused` with one `enhancement.paused_provider_quota` system event per tick — not per
photograph, because the condition belongs to the account.

Rejected: keeping it retryable on the normal 1m/2m/5m schedule (it still fails the file permanently
after ~8 minutes, for a condition a top-up fixes); and a per-tick circuit breaker strong enough to
stop siblings mid-flight (claims run concurrently under `Promise.allSettled`, so a breaker only
spares a claim that has not yet reached its provider call — acceptable, because a `402` is refused
before generation and bills nothing).

**Still open:** `/tracking` does not yet surface the pause. The event is durable and queryable, but
an operator currently sees only work quietly not progressing.

---

### D87 — Kimi K3 is the describer, and reasoning effort is a tunable again

*Isolated candidate evaluation and a live end-to-end call, 2026-08-05. Supersedes D84's
`openai/gpt-5.6-sol` describer default and the hard `minimal` reasoning lock.*

`scripts/evaluate-description-models.ts` over the five Phase 3C acceptance sources, zero
production writes:

```
candidate                      strict JSON  class  cost/image
qwen/qwen3.7-flash                    0/5      —   $0.00025          (empty result every time)
google/gemini-3.5-flash-lite          4/5    5/5   $0.001
moonshotai/kimi-k2.6                  0/5      —   $0.0065-0.0091    (empty result every time)
moonshotai/kimi-k3                    5/5    5/5   $0.0108-0.0217
```

`kimi-k3` was the only candidate that returned strict valid JSON on every source. The two
cheapest options are not cheap in practice: Qwen Flash returns nothing at all, and K2.6 also
returns nothing while still billing more than Gemini, because it spends the budget reasoning
and never emits. Against Sol's observed production range of $0.021612–$0.053134, K3 is roughly
half the cost — and Sol had just breached the live $0.05 ceiling on a real photograph,
discarding a paid description and leaving that product with no identity record.

A live call through the production path afterwards: `$0.014358`, 18.0 s, `necklace-station`,
170 words, and factually correct on a seven-station necklace — "four being solid polished
gold-tone flat rectangles and three being clear faceted rectangular baguette-cut stones",
which matches the source exactly.

The harness's expected class for `phase3b-01.png` was corrected in the same change. It said
`flat-curve`, written before 20260804193000 added the four `necklace-*` classes; K3 and Gemini
independently answered `necklace-station`, which is what the live describer prompt actually
defines. Both models were right and the fixture was stale.

**Reasoning effort is no longer hard-locked.** `DESCRIBE_REASONING_EFFORT` accepts `minimal`,
`low`, `medium` and `high`; an unrecognised value still fails loudly. The lock existed only to
cap reasoning spend at Sol's $5/$30 per 1M, and `MAX_COST_USD_PER_DESCRIPTION` was always the
real guard — it fails safe by refusing the result rather than overspending. The **default stays
`minimal`**, so raising it is a deliberate experiment and never happens by upgrading.
`max_completion_tokens` now scales with effort (1.5k/3k/6k/12k): reasoning tokens are excluded
from the response but still counted against that budget, so a fixed 1,500 would have truncated
the JSON mid-object the moment effort rose.

The curated allow-list is enforced twice on purpose — `src/lib/prompts/models.ts` for the
console selector and `prompts_model_is_curated` in Postgres so nothing reaches the table another
way. Both moved together in `20260805150000`.

**Not yet proven:** the comparable five-product *image* run CLAUDE.md requires before a
describer change counts as accepted. The owner selected this model explicitly and is running
that acceptance themselves. Phase 3C's `< $0.006` cost gate is still not met — $0.0108–$0.0217
is above it — but the owner's stated target is $0.02–$0.03, which K3 meets.

---

### D88 — Long chains get their own self-staging presets, because scale is not recoverable from an isolated square

Reported 2026-08-08: necklaces and waist chains enhanced through the satin and marble presets
come out looking like bracelets or anklets. Those presets remain good for rings, earrings and
everything else, so the fix is a new preset per long-chain category rather than an edit to the
shared art direction.

D1 already recorded the underlying fact from the other side: *"an anklet and a chain bracelet are
the same object at different lengths and cannot be told apart from a photograph."* The generation
stage has exactly that problem in reverse. A closed gold loop on satin, cropped to fill a square,
carries no scale reference at all; a 45 cm necklace and an 18 cm bracelet posed that way are the
same picture. The shared prompt then pushes actively toward the shorter reading in four places:

* `CAMERA AND CROP` — "Arrange flexible length compactly so the focal design is large" plus
  "Fill roughly 82-92% of the useful square". Compact-plus-fill is scale-blind.
* `ART DIRECTION` — rules out a "stretched display of length", penalising the one cue that says
  the piece is long.
* `necklace-pendant` asks for a "compact, graceful oval … rather than a long narrow measuring
  loop"; `necklace-station` asks for a "broad closed oval".
* Nothing states the real worn length anywhere.

Waist chains have a fifth and sharper problem: there is no waist-chain presentation class, and the
nearest by wording is `flat-arc` — *"Lay the same flexible bracelet or anklet in a relaxed compact
arc."* A waist chain classified `flat-arc` is being instructed to pose as an anklet.

**Decided:** two new presets, `necklace` and `waist-chain`, in `20260808120000`. Every block
already visually accepted (SOURCE AUTHORITY, FORM AND SCALE LOCK, LIGHTING, COMMERCIAL RETOUCHING,
OUTPUT) is copied byte for byte from the accepted satin hero so the look does not drift. Four
blocks are new or rewritten: a `TRUE LENGTH` scale contract naming the real worn length and the
proportions that carry it; an inverted crop rule putting the negative space *inside* the loop
rather than around it; an explicit POSE block; and a background chosen not to compete with a piece
that crosses the whole frame.

The scale contract is the load-bearing part, and it is written as proportions rather than as a
measurement, because the model cannot render centimetres but can render *many fine links around a
wide open centre*. Coarsening the chain — fewer, fatter links to fill the frame — is named
explicitly as the single change that shortens a piece.

**Both are `uses_composition = false`**, joining hand-chain and bag. The audited composition
classes stage a piece lying compactly on a surface, which is precisely the instruction these
presets exist to overrule; injecting one would send the image model two contradictory poses. The
consequence is that the POSE block must cover pendant, station, multistrand and lariat itself, and
that is most of why these bodies run ~1270 and ~1350 words against the house 774-830.

**Rejected — editing the shared composition classes in `presentation.ts`.** That would change
satin, marble and yellow for every necklace at once, including the ones the owner is happy with,
and it cannot express a waist chain at all without a new enum value and a migration on
`presentation_class`.

**Rejected for now — staging the piece on a neck form or a worn model.** It is the surest fix,
because it supplies the absolute scale reference a flat-lay cannot, and hand-chain is the existing
precedent for a worn preset. It was not taken because the rest of the catalogue is flat-lay and a
bust changes the storefront's visual language. Revisit if the flat-lay scale contract proves
insufficient in the acceptance run.

**Not yet proven:** no image has been generated from either preset. Both are inserted non-current
and archived; nothing is promoted. Acceptance is a five-source image run per preset, checking that
the output cannot pass for a bracelet or anklet, that component counts and chain construction
still match the source, and — for waist chain specifically — that a doubled drape never renders
as two separate chains.

---

### D89 — Publish sets the sales channels itself, on every publish, to every active APP catalog

Reported 2026-08-08: every product published from the console lands on **no** sales channel, and
somebody has to open Shopify admin and tick Online Store, Point of Sale and Google & YouTube by
hand, one product at a time.

**Cause, introspected against the live store on API 2026-07:** `ProductSetInput` has no
publications field. Its full input list is `descriptionHtml handle seo productType tags
templateSuffix giftCardTemplateSuffix title vendor category giftCard redirectNewHandle status
collections metafields files productOptions variants requiresSellingPlan claimOwnership
combinedListingRole`. `productSet` therefore *cannot* publish to a channel, whatever it is passed.
Nothing was auto-covering the gap either: `autoPublish` is `false` on all four publications on
`qimti`, and all 2,816 products confirm the pattern — every ACTIVE product is on 4/4 channels
because a person put it there, and the only products below 4/4 are ARCHIVED.

**Decided:** `src/lib/shopify/publications.ts`. After `productSet` returns, `publishProduct` calls
`publishablePublish(id, [PublicationInput!])` with every publication whose catalog is an **APP**
catalog with status ACTIVE.

*Every* APP catalog, with no allowlist of channel names. A channel Qimati installs later is a
channel they want their products on; an allowlist would silently omit it and reintroduce the manual
step this removes. MARKET and COMPANY_LOCATION catalogs are excluded — those are Markets and B2B
price lists, and publishing to them is a different commercial decision.

**It runs on the Shopify DRAFT path too** (D60). Shopify's DRAFT status hides a product from buyers
regardless of publication, so setting channels early is invisible, and it means the later Publish
makes the product live everywhere at once with nothing left to remember.

**A failure here is fatal, not best-effort.** It throws, and the existing catch marks the draft
`failed` while keeping its handle — the same trade the media-id write already makes. That is safe
because both halves of the retry are idempotent: `productSet` updates the same product by handle,
and `publishablePublish` is a no-op for a publication the resource already has. Swallowing the
error would produce a draft that reports "published" while reaching no buyer, which is the exact
failure being fixed.

**An empty channel list is not an error.** A store with no active sales channel is one nobody has
finished setting up; blocking a publish over it would stop the operator for a reason they cannot
act on from the console. The console shows an attention notice instead.

**Rejected — `Publication.autoPublish`.** Turning it on in Shopify would cover products created by
any source, but it is store configuration rather than something Loupe controls or can assert, it
is per-publication and easy to miss on a newly installed channel, and it leaves no audit trail. The
explicit call records exactly which channels each product reached.

**Rejected — a `Publication.name` lookup.** That field is deprecated. Channel names come from
`catalog { ... on AppCatalog { apps(first: 1) { nodes { title } } } }`, falling back to the
publication id so a nameless channel is still published to rather than dropped for cosmetics.

**Scopes:** none needed. `read_publications` and `write_publications` are already granted —
confirmed via `currentAppInstallation { accessScopes { handle } }`.

**Not covered:** the daily Shopify reconciliation (D54) does not yet treat a product falling off a
channel as drift. If someone unpublishes a product in admin, Loupe will not notice.

---

### D90 — Reconciliation compares what Loupe owns, not what the business edits

**The workflow this was built on was wrong.** D54 assumed Loupe publishes a product and therefore
owns it afterwards, so it diffed every field nightly. Stated by the owner on 2026-08-08:

> we will never publish products from console, our main use case of console is to draft products
> together efficiently using auto AI enhancement loop in backend, and draft products in shopify and
> publish them together during launch

So Loupe's job ends when the product exists in Shopify **as a draft**. The business then finishes
the listing in admin — correcting the material bullet, setting price, appending a title suffix like
"(ball back)", swapping photographs — and publishes the batch on launch day.

Under that workflow a field diff reports the business doing its job. The first run with real data
proved it: 53 products checked, **45 issues across 23 of them**, every one a deliberate edit, and
the same 45 would have reappeared every morning until somebody stopped reading Tracking. Hard rule
5 already says alerting that cries wolf is worse than none.

**Decided:** split by **ownership**, not by importance.

| Loupe's — still checked | The business's — no longer checked |
|---|---|
| product exists (`product_missing`) | Shopify `status` |
| Loupe recorded a product id | `title` |
| `handle` | `productType`, `tags` |
| variant SKU | `descriptionHtml`, material metafield |
| variant count and option values | price, weight |
| | media set and order |

`handle` stays because it is `productSet`'s idempotency key (hard rule 2): edited in admin, the next
save creates a second product with a duplicate SKU — the D2 failure by another road. Renaming a
product does not change its handle, so this stays quiet through ordinary launch edits.

**Variant structure stays** at the owner's explicit request — SKUs, deleted products, and changes to
colours must still be tracked. It is also where a repurposed listing surfaces: `AK089` was published
as "Anklets 089 (Single Piece)" and is now titled "Rings 229" carrying SKU `RS229`. The title is the
business's to change; an anklet number attached to a ring is not.

**Inventory quantity is still not compared.** D54 settled that and it holds harder now — it is the
one field guaranteed to move on its own once the store sells. If Qimati wants pre-launch stock
drift specifically, that is a separate, narrower decision.

**Dry run against live data before deploying:** 53 drafts, **45 issues → 5**. The five are the
AK089 SKU mismatch (3, one per variant) and a Gold colour added to Earrings 464 in admin that
Loupe's draft does not have (2). Both are real.

**Also fixed here: "Draft stalled" would have flooded next.** `record_draft_shopify_product`
deliberately returns a draft to `assembling` so the console can keep editing it, and `classifyDraft`
flagged any `assembling` draft untouched for 24 hours. Under this workflow that is *every*
correctly-drafted product, permanently. The rule now requires `shopify_product_id is null` — never
sent to Shopify, so probably forgotten. A draft that has reached Shopify reads "In Shopify" in the
`draft` group and needs nothing until launch.

**Rejected — demoting reconciliation issues to an informational group.** It would have hidden the
noise without deciding what is actually worth knowing, and the two real problems above would have
been hidden with it.

---

### D91 — Material never goes through `productSet.metafields`

`productSet` treats its metafield list as declarative, so sending only `custom.material` tries to
delete every other metafield on the product. When one of those is connected to an option, Shopify
rejects the entire mutation.

Native Color was the known case and the original fix exempted Color products only. **That was too
narrow.** Shopify links a category metafield *by itself* whenever an option name matches one the
product's taxonomy category defines — a ring published with `Size` options gets `shopify.ring-size`
linked with nothing in Loupe asking for it. Every such publish failed:

```
productSet rejected the product "rings-228": input: This metafield is connected to an option.
To make changes, edit the option. Metafield Namespace: shopify, Metafield Key: ring-size
```

**Decided:** `buildInput` never emits `metafields`, and `productSet()` always calls
`syncMaterialMetafield` afterwards.

**Rejected — an allowlist of affected option names** (`Color`, `Size`, …). There is no published
list of which category defines which option metafield and it grows as Shopify extends the taxonomy,
so the allowlist would be wrong again on the next category. Keeping material out unconditionally
removes the class rather than the instance.

The cost is one extra mutation on products that were previously exempt — which is exactly what
Color products already paid.

---

### D92 — Drive tidy-up is a sweep over state, not a step in the publish path

`tidyDriveForDraft` was only ever called from the console's publish path. Qimati does not publish
from the console (D90): reconciliation notices drafts published in Shopify admin and calls
`mark_draft_published()`, which publishes the intake rows correctly and never tidies Drive, because
nothing on that path ever did. `promote.ts` even documents the consequence in a comment and does not
act on it.

Measured 2026-08-08: **49 drive-sourced photographs at `published` with `drive_processed_at` null,
and zero `drive.housekeeping` events ever recorded.** RAW only ever grew.

**Decided:** `src/lib/console/drive-backlog.ts` — `tidyPublishedDriveBacklog()`, keyed on database
state (`status='published' and source='drive' and drive_processed_at is null`) rather than on an
event. It runs on the daily reconciliation job and on the Tracking "Full reconciliation" button,
after promotion so anything published in that same run leaves RAW immediately.

**Rejected — calling `tidyDriveForDraft` inside `promotePublishedInShopify`.** It fixes new products
and strands the existing 49 forever, because nothing revisits a draft once it is published. A sweep
is self-healing: it clears the backlog on first run, covers the promotion path, and also covers a
console publish whose own tidy-up failed. Hard rule 3 again — the DB says what is true, and
"published but never moved" is a fact readable at any time.

Bounded at 100 per run so a large backlog cannot hold a cron request open past its limit, and the
result reports `more: true` rather than implying the folder is clear. Still `published` only: a
grouped-but-unpublished photograph belongs to a draft that may still change.

---

### D93 — A dismissed reconciliation finding is a judgement, not a deleted row

Requested 2026-08-08: *"There should be option to delete some need attention task since I think they
are correct already."*

**It cannot be a delete.** `shopify_reconciliation_issues` rows are derived — every run recreates
them from scratch — so deleting one clears Tracking until 03:00 IST and then the same finding
reappears. That is worse than not offering the button.

**Decided:** `shopify_reconciliation_dismissals`, a durable record of the operator's judgement, keyed
on the finding rather than on the row that reported it:

```
(product_draft_id, code, field, actual)
```

`actual` is in the key, and that is the load-bearing part. "I accept that AK089 now carries RS229" is
a different statement from "never tell me about AK089's SKU again". If the value changes again — a
third SKU, a different colour — that is new drift and it returns. **A dismissal silences a fact,
never a subject.**

`expected` is deliberately **not** in the key: it is derived from the Loupe draft, so editing the
draft would otherwise silently revive a dismissal already made about the Shopify side.

`restore_reconciliation_dismissal()` undoes one. Both write to `events`, so a silenced finding is
still traceable to who silenced it and why. The unique index coalesces `actual` to `'null'::jsonb`
because NULL never equals NULL in a plain UNIQUE constraint and two dismissals of the same
null-valued finding would both be accepted.

A **failed reconciliation run** is not dismissible. It does not mean "this difference is fine", it
means Loupe never looked.

---

### D94 — `enqueue_image_redo` must validate a prompt against its own staging flag

20260801170000 added `uses_composition` to `validate_prompt_body` and updated
`create_prompt_version` and `promote_prompt_version` to pass it. **`enqueue_image_redo` was missed**
and kept the two-argument call, so `p_uses_composition` defaulted to `true` and every redo demanded
a `{{COMPOSITION_DETAIL}}` token from prompts that must not have one.

The gap stayed invisible for a week because the live prompt had always been satin, marble or yellow
— all composed. It became real on 2026-08-08 the moment `waist-chain` was promoted, and would have
done the same for `necklace`, `hand-chain` or `bag`. Proved against the live database:

```
BEFORE fix: REJECTED — validate_prompt_body: image prompt needs exactly one {{COMPOSITION_DETAIL}} token
AFTER fix : OK — job 34d1dce2…  (prompt=waist-chain, uses_composition=false)
```

**Decided:** `validate_current_image_prompt(prompts)` — one function that takes the whole row and
reads the flag off it. `enqueue_image_redo` calls that instead. A future caller cannot reintroduce
the mistake by copying a two-argument call, because the correct call no longer takes the flag
separately.

The migration rewrites the deployed function body with `pg_get_functiondef` + `replace`, and raises
if the string it expects to replace is absent — so a hand-edited or already-fixed function is a
loud failure rather than a silent no-op.

---

### D95 — The necklace hero is a top-cropped worn V, not the full length

D88 solved "necklaces render at bracelet scale" by showing the whole piece: a broad closed oval
filling the square with the neck opening as the largest area. It works, and it is not what Qimati
sells on.

Six reference images (`Sample-Necklace/`, reviewed 2026-08-08) all use a different shot, and the
owner asked for that one. All six share four properties:

1. the piece **hangs** under gravity — it is not lying on a surface;
2. both chain arms fall from the **top edge** and are cut off by it; clasp, extender and the top of
   the loop are out of frame in every one;
3. the arms converge into a V or shallow U with the focal element at the single lowest point,
   centred;
4. the V's depth tracks the piece — wide and shallow for a bar or cluster centrepiece, deep and
   narrow for a long station necklace.

It serves the original problem *better* than full length did: a V cut off by the top edge is
unmistakably neck-worn, where a closed loop on a surface is not. The link-gauge lock from D88 is
kept for the same reason it existed — a coarsened chain still reads as a bracelet, V or no V.

**Four decisions, taken by the owner:**

| | |
|---|---|
| Background | Clean warm ivory sweep, **no props**. The samples use ceramic sculptures, a dish rim, blurred flowers and window light; at ~300 products/month a model picking a different prop each time stops the catalogue looking like one shoot. Soft directional light and a real cast shadow do that work instead. |
| Clasp and extender | **Cropped out**, knowingly. The adjuster is information a wholesale buyer looks for and it now lives only in the description bullets. |
| Scope | **Replaces** the full-length image half. The full-length version stays in prompt history, one promote away. |
| Waist chains | Unchanged. |

Only the **image** half is replaced. The describer produces a factual identity record of the object,
which does not change with the pose, and the length-aware inspector already reports the centrepiece
and the link-to-component ratio the V needs.

**Consequence worth knowing: `promote_prompt_preset` cannot activate this.** It leaves a half that
is already live alone by design, so promoting `necklace` while `necklace` is live is a no-op and
never picks up a newer revision of the same preset. Activate it in `/prompts` with **"Promote this
version"** on the image prompt instead. Proved against the live database:

```
LIVE after "Promote this version":
  describe  Necklaces — length-aware inspector
  image     Necklaces — worn V hero   uses_composition=false, contains THE WORN V
```

---

### D96 — Selecting a preset must pick up a newer revision of that preset

`promote_prompt_preset` treated "a half of this preset is already live" as "nothing to do". That is
right when the live prompt IS the newest revision, and wrong the moment a new revision of the same
preset is added — which is exactly what editing a preset means.

**Cost of the bug, 2026-08-08:** two worn-V necklace revisions sat in the table as `ready` while the
full-length prompt stayed live and kept producing the flat closed oval it asks for. The reasonable
reading of that was "the new prompt does not work", and two rounds went into re-engineering a prompt
that had never been switched on. A control that silently does nothing is worse than one that errors.

**Decided:** compare **identity**, not existence — promote unless the live prompt is already the
newest revision of that preset. Promotion still copies rather than flipping in place, so the copy
becomes the newest revision and an immediate second call is correctly a no-op. Proved in a
rolled-back transaction: `promote('marble')` then `promote('necklace')` both return `changed: true`
and land on `Necklaces — worn V hero, hanging with ceramic backdrop`.

One trap found while writing it: `kind` is a `RETURNS TABLE` output parameter, so an **unqualified**
`kind` inside the function's `EXISTS` checks raises `column reference "kind" is ambiguous` at
runtime, not at create time. Every table reference in the function is aliased.

**Also added:** `npm run prompt:promote [slug]`. With no argument it prints every preset, its newest
revision and what is actually live, flagging `!` where the live prompt is an older revision — the
state that was invisible. With a slug it promotes, then **reads the live pair back** and exits
non-zero if a half is still stale, which catches the case where the deployed function is still the
old one. It calls the same audited SQL as the console, so the promotion is recorded in `events`
identically; it is a convenience, not a second code path.

---

### D97 — Loupe steps past hand-made Shopify numbers, and never writes over a product it did not create

Qimati lists products directly in Shopify admin, often, without the console. Loupe's counter only
learned about those during reconciliation — nightly at 03:00 IST or on a Full reconciliation click —
so anything listed by hand between scans was invisible to it.

**What happened on 2026-08-08.** `necklace-1007` was created by hand at 08:01:39. The console draft
at 08:42:42 was issued `NK1007` from a counter that still said 1006, and `productSet` — which
addresses BY HANDLE — collided with the manual product. No reconciliation ran in that 41-minute
window; by the time one did (08:46) Loupe had already taken 1007 itself, so the scan correctly found
nothing to raise. The mechanism was working; the clocks were not aligned.

Two guards, because either alone is insufficient.

**1. Step the counter past occupied numbers, before reserving.**
`src/lib/publish/shopify-numbering.ts`. Probe the candidate number in Shopify; if it is taken, raise
the counter and try the next. Runs on every publish where the draft has no reservation yet.

*Hard rule 1 is intact.* It forbids deriving a SKU from Shopify's max, because Shopify accepts
duplicate SKUs silently and any max query lies under concurrency. This does something narrower and
monotone: the counter remains the sole allocator, and Shopify is consulted only to rule candidates
out. `raise_sku_counter` cannot walk a sequence backwards.

*Probe, not scan.* `sync-sku-counters` pages every variant SKU in the store — right for a nightly
audit, far too heavy per publish. A probe is two indexed lookups in one request. Measured live: 412 ms
and one probe on the clean path; 1,503 ms and two probes stepping over the real NK1007.

*Both a SKU probe and a handle probe.* SKU alone misses a hand-made product listed with a blank SKU,
which is common, and its handle would still collide. Handle alone misses a product whose title was
edited after creation, since Shopify keeps the original handle while the SKU stays ours. Verified
that `sku:` search is exact rather than a prefix match — `sku:NK100` returns NK100, not NK1007 — so a
probe cannot skip a number by matching a longer one.

*Raise to `nextFree - 1`, not to `nextFree`.* `next_sku()` increments before returning, so the counter
must sit one below the number it should hand out. Raising to the free number itself would burn one
every time this ran.

**2. Refuse to write over a product Loupe did not create.**
`src/lib/publish/handle-ownership.ts`. Prevention that depends on a lookup a moment earlier cannot
cover somebody creating a product in the seconds in between — this makes the residual collision
harmless rather than merely rare.

Telling ours from theirs is easy when `shopify_product_id` matches. The hard case is the crash
window: `productSet` succeeded, the process died before the id was recorded, and recovering from
exactly that is a documented requirement, so this cannot simply refuse whenever the id is missing.

**The discriminator is time.** A product Loupe created FOR THIS DRAFT cannot predate the draft row —
Loupe did not know the number before then. A matching SKU is required as well but is *not* sufficient
on its own: the hand-made Necklace 1007 carried `NK1007` too, because whoever made it followed the
same convention. SKU-alone would have adopted and overwritten it. Verified against live data:

```
ownership of necklace-1007: foreign —
  "Necklace 1007" was created in Shopify before this draft existed, so Loupe did not create it
```

**Rejected — a Loupe-owned marker tag or metafield on every product.** It would identify our
products directly, but only from the moment it shipped; the 53 already published carry no marker, so
the timestamp rule would still be needed for them. Two mechanisms where one suffices.

**Rejected — checking Shopify's max inside `reserve_draft_identity`.** That SQL function cannot make
HTTP calls, and moving the reservation into TypeScript would give up the atomicity that makes
concurrent publishes safe (hard rule 1).

**Note on the existing failure.** The guards prevent the next collision; they do not repair the
`NK1007` draft, whose identity is frozen by design. That draft still needs a fresh one.

---

### D98 — Chain bracelets get their own category preset; the satin scene stays baked in

Reported 2026-08-10 against the live batch: chain bracelets out of the satin default posed as wide
open ovals that read as necklaces. Intakes `a5aed1e5` and `43794a1d` both show it, and both add the
same two aggravations: the short extender swelled into a heavy feature chain at roughly three times
its true gauge, and the shared describer hedged the category — "bracelet or anklet", "anklet or
bracelet" — so the image stage never received the word *bracelet* at all. One hedge ("a disc with a
slightly curved or heart-like silhouette") came back as an invented literal heart charm.

This is 20260808120000's diagnosis arriving from the opposite direction — compact-plus-fill is
scale-blind in both directions — so the fix follows the same proven pattern rather than a new one:
`20260810120000_chain_bracelet_preset.sql` inserts a `chain-bracelet` preset pair, self-staging
(`uses_composition = false`), with three deliberate differences from the long-chain presets:

1. **TRUE SIZE inverts the necklace scale contract.** Links are *dozens, not hundreds* and must stay
   countable; components sit LARGE against the loop; and the extender is pinned to its real
   proportion — a quarter to a third of the main chain, links one readable step larger — because the
   swollen extender was the most visible corruption in both failures.
2. **The whole piece stays inside the frame.** The necklace V crops the clasp out; on a bracelet the
   clasp and extender are scale evidence and are never cropped.
3. **The describer is category-committed.** It must call the piece a chain bracelet, never hedge,
   and returns a fixed `flat-arc` class as audit metadata.

The scene block is the live satin hero's, byte for byte. The operator's proposal of splitting
prompts into a category axis and a background axis was considered and deliberately not built into
the schema now: every category preset so far couples its scene to its pose (the necklace's ceramic
backdrop only makes sense behind a hanging piece, satin folds only under a flat lay), and a
compose-at-generation background token would reintroduce exactly the contradictory-instruction
problem the presets exist to remove. If a real need for per-category background switching arrives,
the `{{COMPOSITION_DETAIL}}` resolver pattern is the template for a `{{SCENE_DETAIL}}` token —
nothing done here blocks it. Until then, category presets own their scene.

---

### D99 — A worn hand-chain source is fit evidence, and fit means encirclement

The hand-chain preset's image half (revision "protected hero, source pose ignored") produced three
bad fits in the 2026-08-10 afternoon batch, including one whose source was photographed already
worn on a real hand — the best fit evidence an operator can supply — which the prompt then ordered
the model to discard: SOURCE POSE IS NOT THE PRODUCT was unconditional. The second cause was
subtler: "fit the real wrist section at the wrist" names a location, not a fastening, and the model
satisfied it by laying chain on top of skin — a wrist band up the forearm, a clasp displayed on the
back of the hand, a tassel glued flat along the skin.

`20260810130000_hand_chain_anchored_fit.sql` inserts the corrected image half:

1. **SOURCE POSE is scoped to loose sources.** A new WORN SOURCE block keeps an already-correct
   fit — same attachment points, same branch routing, same finger per loop — replacing only the
   hand, scene and polish. This is the necklace preset's IF-THE-SOURCE-IS-ALREADY-HANGING rule
   (D95 lineage) applied to the worn category that needed it most.
2. **WEARING AND FIT is four anchor rules, all stated as encirclement.** The wrist section
   encircles the wrist at the crease and disappears behind it; crossing branches route
   one-for-one; each finger loop encircles the base of its finger; a tassel or drop hangs under
   gravity. "Never lies across", "never crosses the knuckles", "never flat along the skin" ban the
   observed failures by name.
3. **One canonical hand pose** (back of hand to camera, wrist from an upper corner, fingertips to
   the opposite lower corner), for the same reason the necklace hero fixed one scene: at ~300
   products/month, per-image pose invention stops the catalogue looking like one shoot.

The describer half is deliberately untouched — its connection ledgers on all three failures were
accurate. The fit was lost in the image stage, not the record.

---

### D100 — Anklets guard scale in both directions, and one anklet is never a pair

The anklet preset (`20260810140000`) reuses the chain-bracelet skeleton (D98) but is not a copy
with new numbers. Three anklet-specific judgements, made ahead of the first anklet batch rather
than after its failures:

1. **Both drift directions are banned by name.** A bracelet only ever drifts up toward necklace
   scale; an anklet (22–27 cm) sits between the two and can be corrupted either way — coarsened
   links shrink it into a bracelet, refined and multiplied links stretch it into a necklace. TRUE
   SIZE states both bans; the link gauge is named as the scale witness.
2. **Dangles are the design, and their distribution is data.** Drops, bells, coins and tassels
   stay on their real attachments, fall outward from the fastened circle under their own weight,
   and keep the source's distribution — a decorated front run with plain chain behind must never
   be "tidied" into even spacing or extended further than the source carries it.
3. **The pair prior is refused in both stages.** Anklets are traditionally worn in pairs and the
   model knows it; Qimati sells `(Single Piece)`. The image prompt's HOW MANY bans adding a second
   anklet, mirroring, or background echoes; the describer must state the quantity plainly and
   never assume an unseen partner. An invented pair is invented stock, which is worse than a bad
   pose.

---

### D101 — A drafted product's category can be corrected; the freed number returns through a pool, never through the counter

*2026-08-13, owner request: "in case I chose wrong category it frees the SKU for next draft in this category and gives it the latest+1 SKU of the new category."*

The category was frozen the moment a SKU was reserved (D27), and the only remedy was a new
draft plus a burnt number. Now `release_draft_identity()` frees an UNPUBLISHED draft's number
into `freed_skus (sku_prefix, sku_number)`, and `reserve_draft_identity()` drains that pool
lowest-first — one `delete … returning` under `for update skip locked`, so two concurrent
reservations can never take the same freed number — before falling back to `next_sku()`.

Hard rule 1 is untouched: the counter still only moves forward, and `next_sku()` is still the
only mint. Release is guarded like the destructive operation it is: refused for published
drafts, refused under a live publish lease, and — when the draft ever reached Shopify —
refused unless the caller passes the exact product id it just deleted. The console flow
deletes Loupe's own DRAFT product first (ownership verified by recorded id; a product someone
activated in admin is live retail and is never deleted).

**Rejected:** decrementing the counter (out-of-order frees re-issue only the newest and
collide when the counter catches up), and reusing numbers from published-then-deleted
products (a spent retail number stays spent — the pool holds only numbers whose product
provably never went live).

**Known window, accepted:** a pooled number skips the D97 publish-time Shopify probe (which
scans from the counter upward). The handle-ownership check still refuses to overwrite a
foreign product at publish, and the D102 webhook raises counters/alerts on hand-made
products within seconds, which closes most of what the probe covered.

---

### D102 — Shopify pushes changes to Loupe; the nightly reconciliation becomes the backstop

*2026-08-13, owner request: "something changes in shopify triggers update here in backend automatically."*

An HMAC-verified webhook route (`/api/webhooks/shopify`, app client secret, timing-safe
compare) subscribes to `products/create|update|delete`, registered idempotently from the
nightly reconcile cron.

- `products/create` and `products/update` raise the per-prefix SKU counters immediately via
  the monotone `raise_sku_counter` — the NK1007 class of hand-made collision now closes in
  seconds instead of at 03:00.
- An update to a Loupe-PUBLISHED product runs a one-product comparison with exactly the D90
  comparator and keeps ONE live alert per finding in `shopify_webhook_alerts` (unique
  partial index on unresolved (product, code)); a clean read-back auto-resolves. Edits to
  DRAFT-stage products stay silent — that is the business finishing its listings.
- A deleted DRAFT-stage product releases its Loupe draft through the existing
  `delete_shopify_missing_draft` path, returning photographs to Pending immediately.
  Deleting a PUBLISHED product raises an alert a human must resolve.

A verified payload always gets a 200 even when a handler fails: Shopify's retry storm cannot
fix a Loupe-side bug, and the nightly run remains the backstop for exactly the case where
webhooks are broken.

---

### D103 — Raw uploads enter the pipeline directly, and a photograph can carry its own prompts

*2026-08-13, owner request: an Upload section that bypasses Drive, choosing "which prompts to run through, category then setting" per image.*

`intake_files` gains `source_storage_key` (the browser-uploaded source in R2 — the worker
reads it instead of Drive; everything downstream is unchanged) and `preset_slug` (the prompt
pair for THIS photograph; null means the live default, exactly today's behaviour).
`finalize_raw_image_upload` lands a verified upload in `discovered` using the manual-upload
synthetic `drive_file_id` precedent (`upload:{id}`), so every existing query shape survives.

The worker and the redo path resolve a bound pair by newest-revision-per-kind — the same D96
rule promotion uses — and fall back to the default pair WHOLE when either half is missing.
A mixed pair (bound describe, default image) is never assembled: its halves were not written
together.

**Known gap, accepted:** discarding an upload-sourced photograph before enhancement leaves
its source object under `manual/{id}/` until retention; the discard path cleans version
rows, which such a photograph does not yet have.

---

### D104 — Prompts are a category × setting matrix in code; rows materialise on first use

*2026-08-13, owner request: prompts organised as category prompts and setting/background prompts, "prompt for each category", from the reference boards in SAMPLE/.*

`src/lib/prompts/matrix.ts` holds 13 category cores and 10 scene settings. Six cores are
extracted byte-faithful from the shipped preset migrations (necklace, waist-chain,
chain-bracelet, anklet, hand-chain, bag) with exactly one surgical change: the baked scene
paragraph becomes a `{{SETTING_DETAIL}}` slot, plus the lighting/prop clauses that would
contradict a chosen scene now defer to it. Seven new cores (earrings, rings, kada-bracelet,
nose-pin, watch, indian-jewellery, hair-accessory) follow the same protection skeleton.
Settings are pure environment paragraphs authored from the owner's reference boards — never
pose, never product claims.

A combination becomes prompt ROWS (slug `category--setting`) only when first used, through
`create_prompt_version` — so validation, audit events and immutability are identical to a
hand-written revision — then both halves promote in one transaction. Re-using a combination
after the matrix improved writes a new revision, which D96 semantics pick up automatically
for both promoted defaults and bound photographs.

`tests/prompt-matrix.test.ts` runs all 130 combinations through the worker's own
`resolveImagePrompt` gate, injected and description-less. No selectable combination can die
at claim time.

**Rejected:** a third `{{SETTING}}` token resolved at enhancement time (would have touched
the certified five-place validation contract), and pre-inserting 130 pairs as migrations
(the matrix in code is the source of truth; unused combinations cost nothing).

---

### D105 — Save draft answers instantly; the Shopify push happens after the response

*2026-08-13, owner request: drafting must not lag the console.*

D60 put a full `productSet` round trip inside the Save-draft click, freezing the console for
seconds per product. The local save (the operator's typing, into Postgres) is the only part
the click now waits for; `publishDraftForOperator(…, DRAFT)` runs in `after()` — the same
pattern D52 established for redo — and reports through `draft.shopify_synced` /
`draft.shopify_push_failed` events plus the draft row's `error` column. Failure surfaces as
an amber live notice, in the draft editor, and as "Shopify draft failed" under Needs
attention; the next Draft or Publish retries by the same reserved handle (hard rule 2).
`begin_draft_publish` serialises a background push against a concurrent Publish, and a push
that loses that race yields silently — the winner reports.

The single global `busy` slot went with it: saves, deletes and uploads each carry their own
scoped in-flight state, deletes run four-wide and optimistically, and uploads run three-wide
with per-file progress. Publish remains the one deliberately exclusive act.

---

### D106 — The console re-reads the counters; a server action that cannot be reached is a visible failure

*2026-08-17, from a live report: "second listing shows same SKU as previous, third one is not
drafting and shows it's done."*

Three separate defects, none of them in `next_sku()`. The database was correct throughout —
BK392 and BK393 were reserved 2m14s apart and the counter stood at 393.

**1. The preview froze at page load.** `ConsoleScreen` seeded `categories` — which carries
`sku_counters.last_number` — once from the server render and never re-read it, while
`refreshQueueAction()` returned only the queue. `predictIdentity` is `lastNumber + 1`, so
every draft of a session predicted the same SKU. Two things move that counter without the
browser doing anything: the D105 push reserves after the response, and D102 webhooks raise it
whenever somebody creates a product in Shopify admin (six `webhook.sku_counter_raised` events
on 2026-08-17 alone, NK/ER/CB). `refreshQueueAction` now returns `{ queue, categories }` and
the console applies both. Three unsigned reads next to a snapshot that already presigns every
thumbnail.

**2. A rejected server action was silent.** Every action returns `{ ok: false }` with an
operator sentence, but a POST that never completes REJECTS instead — offline, timed out, or a
redeploy invalidating the generated action id. That threw past `handleResult`, so no error
appeared and the saving state never cleared, while `ensureDraft` had already grouped the
photographs and moved them out of Pending. `settled()` converts a rejection into the same
`ActionResult` shape the server produces, vague about the cause and specific about the
consequence: nothing was saved.

**3. An unpushed draft looked finished.** Draft `1458d9b5` held only a `draft.created` event:
no `reserved_sku`, no `shopify_product_id`, no `error`. The tile renders
`reservedSku ?? categoryName`, so it read "Kada Bracelets" — identical to a completed draft —
and Tracking ignored it because `error` was null. `isUnpushedDraft` now raises the existing
`attention` line after `UNPUSHED_DRAFT_MINUTES`. Age, not status (hard rule 5): assembling
with no Shopify product is the normal state for the seconds the background push takes, so
flagging on status alone would mark every healthy draft the moment it was saved.

**Rejected:** removing the predicted SKU entirely. Hard rule 8 requires the operator to see a
resolved `SKU · title · handle` before publishing so a wrong category is visible; the fix is
to keep the prediction honest, not to delete it.

---

### D107 — The saved SKU is reserved in the click; an empty image list means ignorance, not removal; activation in Shopify admin is a publish

*2026-08-18, from the first high-volume day (55 drafts on 2026-08-17): "images not going to
Shopify, images slow to load, SKU always showing +1, RAW keeps getting crowded, some images
not picked up."*

Five findings, five decisions. The database was correct throughout, again.

**1. Save draft reserves the identity synchronously.** D105 moved the whole Shopify push —
including `reserve_draft_identity` — behind `after()`, so the save response carried
`reservedSku: null` while the queue refresh (D106) delivered a `lastNumber` that already
included the just-issued number. `predictIdentity` therefore showed reserved + 1 on every
draft, and the operator writes these numbers on physical tags. `saveDraftAction` now runs
`reserveIdentityForSave` — the D97 counter probe followed by `reserve_draft_identity`,
extracted so publish and save run the identical guard — inside the click, and the response
carries the SKU `next_sku()` actually issued. Cost is one Shopify probe round trip (~450 ms)
on first save only; the productSet stays in `after()`. A reservation failure reports and
loses nothing: the typing was already saved.

**2. `save_product_draft` keeps the images when `p_images` is empty.** CB402 and CB406
reached Shopify with no pictures: the editor fills its image list from a preview round trip,
a fast enough Save sends `[]`, and the delete-what-was-not-sent step wiped the correct
group-time defaults `create_product_draft` had written. There is no console path that removes
every image through save — removal goes through `detach_intake_file` — so an empty list can
only be client ignorance and now leaves the rows untouched (migration
`20260818090000`). The client also adopts the bundle's server-side image list whenever its
own is still empty, so the editor never shows a grouped product as imageless. The
`draft.saved` event records the images the draft holds after the save, not the length of
what the client sent.

**3. The lightbox shows the cached thumbnail while the full file downloads.** The full-size
review is a ~2 MB PNG (measured 1.97–2.16 MB) behind a presigned URL that differs on every
snapshot, so the browser almost never has it cached and every open was seconds of black. The
~50 KB grid thumbnail — already on screen, already cached — now fills the frame, slightly
blurred, until the full image's `onLoad` swaps it out. Rejected: a mid-size derivative per
version. It fixes the same seconds for new images only after a worker change, a backfill and
more R2 objects per version; the thumbnail swap is one component and covers every existing
image today. Revisit if retailer-zoom quality checks still feel slow.

**4. A product activated in Shopify admin publishes its Loupe draft.** The business finishes
DRAFT-stage listings in admin (D90) and activates them there, so Loupe's `published` status —
which gates the Drive tidy — was unreachable for the real workflow, and /RAW held 64 files
with nothing ever moving them. The `products/update` webhook now treats `status: "active"` on
a not-yet-published Loupe draft as the publish signal: `mark_draft_published` (idempotent,
any prior status — pinned by test) followed by the same Drive housekeeping a Loupe publish
runs. A tidy failure logs and never bounces the webhook; the product is published either way.

**5. Drive reconcile runs every 5 minutes.** All 74 uploads on 2026-08-17 were picked up —
"not getting picked up" was the latency tail: three files of one batch appeared in the change
log 13.7 minutes late and waited for the 15-minute reconcile net (median upload-to-visible
139 s, p90 204 s, max 958 s). The sweep is one page of a ~60-file folder, so its cadence is
the cheap knob that bounds the worst case; Google's propagation delay itself is not ours to
fix.

**Rejected:** refetching the open bundle when the sync event lands (finding 1) — it shrinks
the wrong-SKU window instead of closing it, and merges server state into a form the operator
may be typing in. Also rejected: a client-side guard alone for finding 2 — the database rule
protects every past and future caller, including the deployed clients still running during
the rollout.

---

### D108 — Measurements are a third prompt axis, and the figures travel inside the description

The prompt matrix becomes **category × setting × measurement**. The third choice has two
values: `plain` (what every pair has always been) and `measured`.

`measured` is a contract with the photographer as much as with the model: the raw upload must
show a ruler or printed scale bar lying beside the piece, flat, in the same plane and at the
same distance from the camera. The describer is then told to read the printed unit off the
numerals, derive the millimetres-per-division ratio and measure the two or three dimensions a
buyer asks for on that kind of piece. The image stage draws those figures as flat dimension
callouts and removes the ruler itself from the frame.

**The figures ride inside the description paragraph, not in a new JSON field.** The describer
ends its paragraph with one fixed sentence, `Measured against the scale: <part> <number> mm;
…`. That is the whole reason this is a prompt change and not a pipeline change:
`parseStructuredDescription` accepts exactly two keys (`description`, `presentation`) and
nothing else, and the description already reaches the image prompt through the PRODUCT block.
A third JSON key would have meant a parser change, an `intake_files` column, a worker change,
a redo-path change and a migration — for data whose only consumer is the next prompt.

**A measurement that cannot be made is stated, not guessed.** An illegible, tilted or
out-of-plane scale makes the describer write `Measured against the scale: not legible.` and
the image rule then draws no lines, no figures and no text at all. The image prompt may print
only the digits the PRODUCT block contains — never round, convert, recompute or invent one.
A wrong number printed on the photograph a customer buys from is worse than an unmeasured
photograph.

**`plain` keeps the two-part slug** `category--setting`. Only a measured pair takes a third
part, `category--setting--measured`. Every pair already stored therefore stays the same row
and nothing is re-materialised; the existing `preset_slug` check constraint already admits
the longer form, so no migration was needed.

**Rejected:** a fourth "dimension shot" alongside the hero — one raw photograph produces one
enhanced version, and a second output would need its own version row, its own cost ceiling
and its own place in the console's image list. **Also rejected for now:** drawing the callouts
deterministically (server-side overlay on the returned PNG) rather than asking the image model
to render them. That is the accurate way to do it and is the upgrade path if the model's
rendered digits drift; it is a worker change, not a prompt change, and it was not what was
asked for.

**Ceiling to watch:** two error sources compound — the describer reading the ruler (expect a
few per cent, worse on very small pieces and any out-of-plane scale) and the image model
rendering the digits. Check the first measured batch figure by figure against the raw
photographs before trusting it at volume.

---

### D109 — Originals are never purged; retention keeps only to generated versions

*Owner decision, 2026-08-21, on the findings in `AI-Python/docs/LOUPE-INTEGRATION-PLAN.md` §1.*

D62 purged a photograph's original together with its generated versions seven days after the
product reached Shopify, because "Google Drive `/Processed` still holds the untouched original".
Measured on 2026-08-21 that backstop had failed: the database recorded 238 drive files moved to
`/Processed`, 156 were there, 80 returned 404 and 2 were trashed; 175 of 271 originals had already
been deleted from R2, and 63 more were due on the night of 24→25 August. Upload-sourced photographs
(D103) never had a Drive copy at all. The original is the only real photograph of the piece and the
reference the SKU matcher is built on, so it is now excluded at three independent points:

- `retention_candidates()` never returns a row with `kind = 'original'`;
- `mark_versions_purged()` refuses to mark one, so a stale deploy of the purge job cannot record an
  original as gone;
- `isProtectedKey()` (`src/lib/retention/protected-keys.ts`) makes `purge.ts` and the D64 discard
  path skip any key under `originals/`, `manual/`, `references/` or `identify/`, whatever the
  database says.

Generated versions and thumbnails keep purging exactly as before. `runRetentionPurge()` takes its
database and object store by injection and is no longer `server-only`, for the same reason the
Drive housekeeping is built that way: the refusal has to be provable without a real bucket
(`tests/retention-purge.test.ts`; the SQL side is `tests/retention.sql.test.ts`).

Cost of keeping originals: ~4.3 GB a month at 300 products × 1.5 photographs × 9.6 MB, under
$1/month on R2 after the free 10 GB. **Rejected:** purging originals after copying a resized
reference elsewhere — cheaper still, but a second moving part in the one path that must not fail,
for a saving that does not matter.

Applied to production 2026-08-21 16:30 IST. Verified afterwards: `retention_candidates(-365)`
returns 80 generated versions and no originals; 96 originals remain in R2.

---

### D110 — Every photograph is identified against the catalogue before any paid stage, and a human always decides

*Owner decision, 2026-08-21, on `AI-Python/docs/LOUPE-INTEGRATION-PLAN.md`.*

Drive discoveries and raw uploads now land in `identifying`, not `discovered`. `claim_intake_file()`
only claims `discovered`, so the enhancement worker is untouched; nothing is spent on a photograph
until an operator has said what it is. `request_identification()` creates one `match_events` row
and one `identify` job per photograph; the **Identify** screen shows the ten candidates the matcher
returned — in rank order, all styled alike, no score — and offers New product, Restock of <SKU>, or
Can't tell. `decide_identification()` records that once: new product and can't tell go to
`discovered` (enhancement starts, nudged immediately), restock parks the row in `restock` with a
`restock_decisions` row. Ready-image uploads are not gated: they are finished catalogue images, not
photographs of stock.

The same screen takes a photograph from the warehouse floor (`manual_uploads.target = 'identify'`,
`finalize_identify_upload()`): a match event with no intake row. **A confirmed identification
becomes a reference for that SKU** (`confirm_identification()` → `match_references`, source
`identify_confirmed`, pending sync); an unconfirmed match teaches the system nothing. This is the
self-improving loop, and it is gated on the human click by construction.

**Why no automatic decision, ever:** the score cannot separate a right top-1 from a wrong one
(raw AUC 0.63), and on phone photographs of render-referenced SKUs rank 1 is right 11 % of the time
(NIGHT3 §4a). Ten candidates and a person is the only honest interface.

**Rejected:** gating uploads only and badging Drive photographs — the owner chose all sources, for
the labelled pairs and the spend saved on restocks. **Cost of the gate:** enhancement of a Drive
drop now starts when someone clicks, not within a minute; the Identify page polls while a photograph
is queued and says plainly when the matcher is offline, and the operator can continue without
candidates.

---

### D111 — The vision work runs on the owner's laptop behind a bearer API; Loupe owns every write; search lives in Postgres

*Owner decision, 2026-08-21.*

The SigLIP2-so400m/512 + u2net pipeline needs ~3 GB resident and a GPU to be pleasant (2.9 s per
query on an M1, 10.8 s on a 2.2 GHz Xeon pair, measured). The owner's Windows laptop (RTX 3050)
runs it as `worker/` (`loupe-worker`), which talks only to `/api/worker/{heartbeat,claim,complete,
source}` with one shared `WORKER_SECRET`. It never holds a database, R2 or Drive credential: R2
keys become presigned URLs in the claim, a Drive photograph is streamed through
`/api/worker/source` with the lease token, and every completion is fenced by that UUID token
(hard rule 6), so a crashed or stale worker is harmless and a lease expires back into the queue.

Three job kinds: `sync` (the original to `LOUPE_LOCAL_ROOT/originals/<SKU>/` with a JSON sidecar
and a SQLite index — the owner's own copy of every photograph), `embed` (two views per reference,
nightly), `identify` (a query vector within seconds, daytime). Embeddings live in Postgres
(`match_embeddings`, pgvector 0.8.2, `extensions.vector(1152)`) and `match_search()` is an exact
cosine scan, max over views per SKU — milliseconds at this size, and it will stay so at a hundred
times the catalogue. The legacy catalogue (3,665 images, 2,939 SKUs) was embedded once on a T4 and
imported as index version `bakeoff-v9`; from here the index only ever grows, incrementally.

Every published product's original becomes a reference (`register_reference()`, called after every
publish and weekly by `loupe-match-register`); `scripts/backfill-match-references.ts` copied the
originals that retention purged before D109 from Drive into `references/`.

**Rejected:** a Python service on a VPS embedding queries on CPU — 10 s a query for €8.49/month is
a fallback, not the design; the `Dockerfile` builds the same worker for that role if the laptop is
too often offline. **Rejected:** the worker writing to the database directly — the route layer is
where a result becomes a decision (ten candidates from a vector), and that is Loupe's.

---

### D112 — A restock is confirmed twice, then resolved one of two ways; a superseded product is archived and zeroed

*Owner decision, 2026-08-21.*

The **Restock** section lists photographs an operator marked as a restock in Identify, with the
chosen SKU, the other candidates, and the product's live stock from Shopify. The operator confirms
once more (or sends it back to Identify), then chooses:

- **Restock existing** — types the new stock totals per variant; Loupe calls
  `inventorySetQuantities` (absolute, `ignoreCompareQuantity`, reference
  `loupe://restock/<decision>`), marks the row `restocked`, and registers the photograph as a
  reference (source `restock`) — a real photograph of that exact piece taken here, the best
  reference there is.
- **New SKU, archive the old** — the photograph re-enters the pipeline, with a new generated image
  (the operator picks a prompt pair from the existing matrix; the row goes to `discovered` carrying
  the `preset_slug`, D103) or as it is (`enhanced`, the original selected — the ready-image shape).
  At publish, `pending_supersession()` finds the decision; the old product is archived
  (`productUpdate status: ARCHIVED`) and its stock set to 0, and `record_supersession()` stamps
  `product_drafts.supersedes_sku`. Two active listings never carry the same piece.

Loupe otherwise still never touches inventory (D54). Shopify writes sit between `begin_*` and
`complete_*`; a failure is recorded on the decision (`fail_restock`) and the operator retries from
the screen. **Deferred:** attaching a newly generated image to the *existing* product on the
restock-existing path — it needs a media mutation on a live product and was not part of the first
build; the decision carries `wants_new_image` so nothing is lost.

---

### D113 — The raw-upload path never worked in production: two source constraints, one stale

*Found 2026-08-21 while testing D112.* D103 replaced the `intake_files.source` check by dropping
`intake_files_source_check`, but the original constraint (20260803120000) is named
`intake_files_source_is_known`. Both existed; the older one still refused `'upload'`, so
`finalize_raw_image_upload()` could never insert a row — zero upload-sourced photographs ever, which
PROGRESS had read as "not used yet". Fixed by `20260821176500_intake_source_admits_upload.sql`.
Lesson recorded: a migration that replaces a constraint must name the constraint it replaces, and a
test that exercises the new value would have caught this on 13 August.

---

### D114 — The necklace core stages a close draped macro, not a mid-air V

*2026-08-23.* The hanging-V brief produced images where the pendant was a small object in an
empty field and the fine chain was effectively invisible — the owner's words: "not visible at
all". The owner's reference set (CaitlynMinimalist-style editorial shots) all share one staging:
pendant large and pin-sharp, chain draped on a real surface with a soft contact shadow, both arms
leaving the top of the frame, warm window light. The necklace `imageBody` now asks for exactly
that, and the scene paragraph's surface is what the chain lies on rather than a backdrop behind a
floating piece. "Chain exits the top edge" is kept as the cue that this is neck-length, since the
close crop no longer shows true length. Other cores are unchanged; the anklet, bracelet and
waist-chain briefs were never the complaint.

---

### D115 — Necklace pose is an operator choice: two cores, not a pose axis

*2026-08-24.* One pose cannot serve all necklaces: a solid pendant sells in the close draped
macro (D114), but drops, dangle rows, both-ends connectors and layered strands need gravity — a
flat-lay scatters them at random angles. Rather than adding a fourth matrix axis (which would
reverse D104's "cores are self-staging" and touch the pair-slug format), the pose ships as a
second category core, `necklace-hanging`. The operator picks it exactly where they pick every
core — before the setting — and pairs materialise as `necklace-hanging--<setting>` through the
unchanged D104 path. The two cores share one describeBody: inspection is pose-independent.
Ceiling: if a third necklace pose ever appears, reconsider a real pose axis instead of a third core.

---

### D116 — Worn views are a category core plus a backfill script, not a pipeline change

*2026-08-24.* Worn-on-foot anklet images serve two paths with one prompt. Future uploads: a new
`anklet-worn` core (operator picks it like any core; rows materialise per D104). Existing
listings: `scripts/anklet-worn-batch.ts` reads the anklets collection best-sellers straight from
Shopify, enhances the first image with the same composed core, and appends the result via
stagedUploadsCreate → productCreateMedia with alt "Worn view (AI-styled)" — the alt doubles as
the idempotency marker. No schema, no queue, no worker involvement: a backfill of ~50 images is a
script, not a pipeline feature. The core permits skin (one lower leg and foot only), which the
other anklet core still bans; if worn views spread to more categories, lift the worn-view OUTPUT
language into a shared fragment then.

---

### D117 — Material truth is one shared block spliced into every core, not fifteen copies

*2026-08-27.* Stone rendering, metal colour, chain construction, outline fidelity and per-strand
counting are the same promise whatever the product is, and every one of them had failed in
production on some category that never received the fix. Fifteen hand-maintained copies would
have drifted within a month — the audit that prompted this found the clear-stone rule present on
exactly two of fifteen cores. So `MATERIAL_TRUTH` lives once and `withMaterialTruth()` splices it
into each composed image body immediately before OUTPUT, keeping OUTPUT last so a measurement
rule appended after it can still override its no-text clause. Cores keep only what is genuinely
category-specific: pose, scale contract, count rules, final check. The block is image-stage only;
the describer equivalent (per-strand inspection) went to the five describers where strands can
occur, not to rings or watches where it is noise. Ceiling: the block is appended verbatim to every
category, so anything added to it must be true of bags and watches as well as chains.

---

### D118 — Loupe writes the SEO title and meta description on publish

*2026-08-28.* Shopify's fallback for an empty SEO title is the bare product title ("Earrings 548"),
which is what the 28 products published on 27 Aug went live with. The catalogue-wide generator of
26 Aug (Qimati SEO changelog) established one pattern for all 3,000+ products —
`Wholesale <material> <Category> — <n> | Qimati` and a ≤160-character meta description naming
material, finish, design number, the per-unit note (earrings sold as a pair, anklets singly) and
the ₹1,000 prepaid minimum. `src/lib/publish/seo.ts` renders that pattern from the category
prefix, the padded SKU number and the selected material, and `productSet` receives it as `seo`.

Two rules baked in: title and description are always sent together (Shopify's `SEOInput` replaces
the whole object — a description-only update nulls the title), and a custom material gets no
finish or rust claim because Loupe cannot know what it is coated with.


### D119 — Production moved from Railway to the Qimati VPS, deployed by push to `main`

*2026-09-01.* Loupe now runs on the same box as the packaging and LinkedIn apps
(`loupe.qimati-eng.site`, Cloudflare → nginx → Next.js on `127.0.0.1:3000`, `systemd` unit
`loupe`), replacing `loupe-starter-production.up.railway.app`. A deploy is triggered by a crontab
poller on the server (`scripts/autodeploy.sh`, every minute: fetch, and if `origin/main` moved,
reset and run `scripts/deploy.sh`) — chosen over GitHub Actions because the GitHub account turned
out to be billing-locked (the first workflow run reported "The job was not started because your
account is locked due to a billing issue") and a poller needs nothing from GitHub but a public
clone. The Actions job (`.github/workflows/deploy.yml`) stays as a status check for when billing
is fixed; it SSHes in with a key whose `authorized_keys` entry is a forced command — pull `main`,
run `deploy.sh` — so the CI secret can do exactly one thing, and `deploy.sh` locks and skips a
sha that is already live so the two paths cannot collide. `deploy.sh` builds each push into
its own `~/loupe/releases/<stamp>-<sha>` and swaps a `current` symlink, so a failed `next build`
never touches the running release, and a release that does not answer on :3000 within 60 s is
rolled back automatically.

Choices worth knowing: the build runs on the server rather than in Actions because `next start`
loads `~/loupe/shared/.env` itself, which keeps one copy of the 32 runtime secrets (Railway's
variables exported to the gitignored `.env.railway`, mirrored to the server) instead of a second
copy in GitHub. A 2 GB swapfile was added because `next build` needs more than the ~2 GB the box
has free. Tests are not a deploy gate — 7 fail on env drift (PROGRESS 2026-08-13) and a red gate
would have blocked every push. Logs go to journald (`journalctl -u loupe`) rather than the
append-only files the sibling services use, so they rotate. Server access details stay in the
gitignored `.env.server`, never in tracked files, because the repository is public.

Everything that must know Loupe's public URL was repointed at cutover: `AUTH_BASE_URL` /
`CRON_BASE_URL` in the server `.env`, the `loupe_cron_base_url` vault secret (`npm run
cron:configure`), the Shopify webhook callbacks (re-registered by shopify-reconcile), the R2 CORS
origin (`npm run r2:cors`), the Google OAuth redirect URI (Google Cloud console) and
`LOUPE_BASE_URL` in `worker/.env` on the GPU laptop.

---

### D120 — Model refresh, render checker and art director (owner-directed, 2026-09-03)

The owner asked for the pipeline to reach the quality of the manual ChatGPT prompt sessions
with minimal human input, within roughly $0.10 per image. Two research passes (verified against
OpenRouter pricing, the Roboflow Vision Evals, the Photoroom product-fidelity benchmark and the
LMArena / Artificial Analysis editing arenas, all fetched 2026-09-03) drove four changes:

1. **Matrix pair defaults moved to `google/gemini-3.5-flash` (describe) and
   `google/gemini-3.1-flash-image` (image).** Gemini 3.5 Flash ranks #1 of 36 on Roboflow
   Vision Evals with 80.6% counting — kimi-k3, the previous default, counts at 46% — at
   roughly half Sol's real cost. Nano Banana 2 scored the best exact-product accuracy on the
   only real SKU-fidelity benchmark (Photoroom: 29.0% vs GPT Image 2's 27.2%) at about half
   the observed render cost and ~5x faster. The curated lists were refreshed to match
   (dropped qwen3.7-flash, gpt-5.4-mini, gpt-image-1-mini, seedream-4.5, flux.2-max; added
   qwen3.8-flash, gemini-3.5-flash, seedream-5-0-lite, seedream-5-0-pro); every previously
   accepted production model stays selectable.

2. **A render checker after every fresh generation** (`src/lib/enhance/check.ts`, worker
   integration). Even the best editor preserves the exact product in under a third of renders
   (Photoroom), so a vision model (`CHECK_MODEL`, default `google/gemini-3.6-flash` — 80.2%
   counting, ~$0.006/call) compares render to source and returns a strict-JSON verdict over a
   nine-code failure vocabulary distilled from docs/PROMPT-DIRECTIONS.md §8. A failed verdict
   earns ONE bounded regeneration with deterministic correction lines appended
   (`MAX_RENDER_ATTEMPTS`, default 2); the second render completes either way with the verdict
   recorded in R2 metadata and an `enhancement.render_check` event. The checker is fail-open:
   its own errors are recorded and the render accepted unchecked — a checker outage must never
   stop the queue. The render is held in memory until its verdict is known, so the immutable
   v1 key only ever holds the accepted render; `prompt-sha256` metadata deliberately stays the
   BASE prompt's hash (the job's identity) and `render-attempt` + `check-codes` let recovery
   reconstruct the exact retry bytes. Rejected: recording the verdict in new DB columns (an
   events row and R2 metadata carry it without a migration), and blocking a photograph on a
   failing verdict (the operator's redo flow already exists for that).

3. **An "Auto — art director picks" setting choice on /upload**
   (`src/lib/prompts/art-director.ts`). D1 stands — the operator still picks the category —
   but the scene may be delegated to `ART_DIRECTOR_MODEL` (default
   `google/gemini-3.5-flash-lite`, ~$0.0007/call) applying an explicit priority-ordered rubric
   encoded from the manual sessions (dark pieces to pale grounds, clear-stone rings to black
   marble, bridal work to velvet, everything else to the house charcoal so the grid reads as
   one shoot). The model advises, code decides: any invalid answer or failure falls back to
   `charcoal-plaster` and never blocks an upload.

4. **The `charcoal-plaster` setting's scene became the house catalogue ground** — the
   charcoal clay plaster with a warm circular light pool and one hard diagonal window-light
   band that the manual sessions converged on. Re-ensuring a pair materialises the new
   revision through the normal create_prompt_version path.

Expected per-image cost on the default path: ~$0.075–0.09 all four stages included
(art director ~$0.001 + describe ~$0.010–0.016 + render $0.067 + check ~$0.006), versus
$0.10–0.11 for the previous two-stage Sol + GPT Image 2 pipeline. Acceptance per D43/D87
convention still requires a fresh five-product live run before Phase 3C-style claims are made;
nothing here is that evidence yet.

---

### D121 — Models section, triaged Tracking, and model-staleness pair refresh (2026-09-04)

Three changes after the owner found kimi-k3 still running post-D120 and asked for a usable
Tracking page plus a visual place to choose models.

1. **ensure-pair refreshes a pair when its MODEL is stale, not only its body.** The D120
   refresh changed nothing for existing category × setting pairs because `ensurePromptPair`
   compared bodies alone — the exact bug the owner observed as "tracking still shows kimi".
   A pair now re-materialises when body OR model differs from the newest stored revision.

2. **`/models` — the pipeline as a diagram, each stage a curated dropdown.** A new
   `app_config` key-value table (RLS enabled, zero policies) stores the four stage choices
   (`art_director_model`, `describe_model`, `image_model`, `check_model`), validated against
   the curated lists on write AND read, audited as `pipeline.model_changed` events, and read
   with code-default fallback so configuration can never stop the pipeline. Describe/image
   choices apply to pairs materialised after the change; checker and art director read
   per-call and apply immediately. Rejected: putting these in env (a deploy per model change)
   and free-text model input (an uncurated slug reaching a provider).

3. **Tracking triage.** Needs-attention renders as ordered sections (Provider paused →
   Failures → Possible duplicates → Stalled → On hold → Shopify drift) instead of one flat
   list; In-progress gets a stage-count strip and per-row pipeline dots (Queued → Describe →
   Render → Check). Rows now show which models actually ran (`description_model`, the
   visible version's `model`) and the D120 check verdict as a chip. Check events moved from
   the system stream onto the photograph's own audit trail (`recordSystemEvent` gained an
   optional entity binding) so the row's Details show its verification history.

---

### D122 — Store-wide checks are operator-pressed workflows with a live step timeline, not scheduled jobs (2026-09-05)

*Owner request, 2026-09-05.* The material-consistency repair (Qimati SEO,
`implementation/material-audit-2026-09-04/material_sync.py`) ran as a LaunchAgent on the owner's
Mac that turned out never to have been loaded; full reconciliation was a blocking button on
Tracking with a one-paragraph answer. Both drift problems come from occasional admin actions,
not from a daily rhythm, so the owner asked for one press per job with visible progress.

`/workflows` and `workflow_runs` (see `docs/superpowers/specs/2026-09-05-workflows-section-design.md`).
A press inserts a durable run row and executes the steps in `after()` in-process — the same
mechanism the console uses for background Shopify pushes — writing progress onto the row;
browsers poll while a run is live. One running row per workflow (partial unique index); different
workflows run concurrently. The material repair is the deliberate operator workflow D54 always
required for repairing Shopify; reconciliation itself stays read-only.

Four workflows ship: Material consistency (writes tags, metafield, SEO to follow the description),
Full reconciliation (the nightly job's five functions plus a duplicate-SKU / `-copy`-handle report),
Copy rules scan (report; fixes only the old boilerplate), Collection membership audit (report; the
"manually included" products that ignore collection rules). The nightly `pg_cron` reconciliation is
unchanged. The Tracking button became a link.

**Rejected:** running steps in the browser (a closed tab would abandon a half-written repair);
in-memory job state (lost on deploy, invisible to a second operator); a rollback button (before
and after values are recorded in the run; a repair is re-runnable and the description is the
source, so undo means editing the description).

## 2026-09-13 — Retired scratch-resistance boilerplate
Normalise only the exact legacy default fragment at description resolution, so saved overrides cannot restore the approved removed claim; preserve all other operator copy. This targeted correction does not deploy the earlier material-workflow redesign.


### D123 — Variant codes and pouch-label printing in Loupe (2026-09-15)

Owner request supersedes the shared-SKU convention for new listings. Keep the existing atomic parent-number allocator; derive an option code using the option kind and canonical value (`NK1333-C-WHITE`, `RS004-S-7`, `RS004-N-7`). Write that exact string to Shopify SKU, inventory-item SKU and Barcode. Codes survive reordering and retries; a semantic option rename requires relabeling. Refuse normalization collisions rather than silently inventing a second identity.

Persist an immutable `sku_scheme` on drafts: existing rows are `legacy`, new rows default to `variant-v1`. This preserves existing labels and interrupted retries, including unfinished drafts. Older catalogue migration must be a separate reviewed operation by Shopify variant ID with a stock-label changeover. It must not run the general publisher. Counter probes, webhook parsing and restock lookup recognize the parent family; reconciliation matches option identity and checks barcodes only for the new policy.

Reuse Loupe authentication and Shopify access for a `/labels` screen. Generate SVG using pinned `bwip-js@4.11.4` through its explicit Node export (the generic package's conditional exports do not resolve under TypeScript bundler resolution). Print only saved values reread by variant ID, verifying exact SKU/barcode collisions before generating a sheet. Bound request size, copies and pagination; no inventory or fulfillment writes. Check form origin against configured `AUTH_BASE_URL` because the server runs behind nginx.

The owner has small plastic jewellery pouches and no printer specification yet. Default to adjustable 40 × 25 mm QR labels with four-module clear margins, and offer Code 128 for wider stickers. Both carry identical barcode text. Render locally, without a label-app subscription or a public barcode-image API. Stock quantity is displayed but the operator chooses print copies. Physical printer/scanner acceptance and a live Shopify DRAFT readback are still release checks; the label feature is not an order-QC implementation.

### D124 — Sparse colour–size identities and durable order QC (2026-09-15)

The owner confirmed different sizes per colour and explicitly approved implementing and deploying the complete system. This supersedes D70's one-dimension restriction. Keep existing single modes and add `colour_size`: option_value is colour, size_value is the second dimension, stock belongs to each actual pair. The editor never manufactures unavailable cross-product rows. ProductSet sends native Color plus Size, deduplicates option values and keeps existing Shopify variant IDs by the full option identity. The old parent-stock trigger intentionally used max(stock); retain that legacy behavior for single modes and sum combination rows. New-draft codes activate in a separate migration after the compatible server is live.

Existing stock preparation is an operator-reviewed per-product SKU/Barcode mutation by variant ID, not a general republish. Preserve distinct existing barcodes; reject conflicting identities or stale previews; audit before and after. Legacy reconciliation accepts typed variant SKUs within the original parent family. No automated full-catalogue rename or physical relabeling is implied by deploying the feature.

QC covers the complete remaining shipping order, explicitly including other locations. Resolve exact codes globally to one variant ID, count by order line and require current fulfillable quantities. An invoker RPC locked on the order session serializes actions, deduplicates request UUIDs and fences scans by checklist generation after reset. Active operator checks, RLS with no browser grants, bounded routes and same-origin writes reuse Loupe's access model. All accepted/rejected/undo/reset events remain durable. Shopify edits invalidate progress; QC completion does not fulfill orders. No serial tracking: the checker must scan each pouch once and move it.

Camera is an optional deliberate one-package action, using lazy-loaded `@zxing/browser@0.1.5` with `@zxing/library@0.21.3`, compatible with the existing Node 22 runtime. Newer releases require Node 24. QR and Code 128 symbols also pass an independent ZXing decode test. Real hardware remains an operator acceptance step.

Release dependency audit found current production's Next/Sharp image path affected by [GHSA-2xp9-vwfh-vxw4](https://github.com/vercel/next.js/security/advisories/GHSA-2xp9-vwfh-vxw4) and [GHSA-rgj7-g3m4-5g8c](https://github.com/lovell/sharp/security/advisories/GHSA-rgj7-g3m4-5g8c). Update Next/eslint-config-next to 16.3.5 and Sharp to 0.35.4 and apply non-breaking transitive fixes; rerun build and focused regressions. The remaining moderate Vitest mocker development-only advisory requires a major test-runner upgrade and has no running production mock server; it is outside this release.


### D125 — Continuous camera QC with a clear-view gate (2026-09-15)

The owner wants to start the camera once and bring successive pouches into view. Supersede D124's one-click-per-pouch behavior. Keep the camera mounted through busy, pending, stale and correction states; pause submission while those states apply. Do not refocus or select the text field while camera mode is open, avoiding the phone keyboard interrupting scanning.

Use the installed ZXing continuous callback at explicit 100 ms attempt/success intervals. Require stable decoded text for 150 ms, then latch synchronously before sending. Rearm only after QC resumes and at least four no-decode frames span 900 ms; a detected/unreadable code resets this interval. A frame gap over 1500 ms resets timing, allowing slower phones without crediting a suspended tab as clear. Hidden views, muted/paused streams and corrections cannot submit. Stop tracks on exit and expose camera interruption errors. Existing request UUID, generation, count caps and retry behavior stay server-owned.

This is accidental-repeat protection, not physical serial tracking. ZXing's multi-format reader can return NotFound for a blurred label too; the operator must remove each accepted pouch and wait for Ready. The [ZXing browser API](https://github.com/zxing-js/browser) supports continued scanning until controls.stop(). No new dependency, access permission, database schema or Shopify mutation is required for this change.

### D126 — Extra and missing wrap-up with a removed tick (2026-09-15)

The owner wants continuous scanning of every pouch, including items that do not belong on the order, then a finish list of extras and missing units. An extra/wrong scan is recorded and the camera stays on. It does not increment ordered counts. Complete QC requires every ordered unit scanned and every extra ticked as physically removed. Missing lines stay listed until scanned. Shopify fulfillment is still a separate action.

Rejected: blocking the checker on “not in this order, remove it” with no durable extra list; client-only ticks that vanish on refresh.

### D127 — Print labels after Save draft; Cancel stays not printed (2026-09-15)

After the operator fills a product and presses Draft, Loupe waits until the Shopify DRAFT exists, then offers a print popup with each variant's saved SKU/barcode and copy counts from saved stock. Print opens the existing label sheet and then records `labels_printed`. Cancel, a failed print, or a blocked popup leaves `labels_printed` false. Autosave does not offer labels.

Rejected: marking printed when the dialog opens; printing on autosave.

---

### D128 — Scanner-first QC with tone and image feedback, accepted shortages, 30-day history and a WhatsApp `missing` command (2026-09-18)

After the first real QC run the owner reported: the count only ticked 4/7 → 5/7 with no sound and no picture of what was just checked; the camera stayed on although the team scans with a 2D scanner gun; the list showed payment-pending orders; past checks were invisible; and a unit the team does not have at all had no path except leaving the order unfinished.

Camera now starts closed and is a deliberate per-browser choice (`localStorage`), so the scanner gun is the default. Stray keystrokes are pulled back into the code field. Every accepted scan plays a synthesized rising tone (Web Audio, no assets, created on the first user gesture), vibrates on phones, and shows a feedback card with the line's Shopify CDN thumbnail, title, option and `n / required`; rejections, extras and wrong items play a low buzz; a pass plays a chime. Line thumbnails come from `LineItem.image` on every fresh order read and are display only: the fingerprint ignores them, so existing sessions are not invalidated and old snapshots without images render from the fresh read.

The open-order list is filtered to `financial_status:paid OR partially_paid OR partially_refunded` because Qimati is prepaid with no COD; a searched order number is always shown so a specific order can be opened. A "Checked in the last 30 days" list is derived from `qc_events.outcome='passed'` — the append-only audit — so it survives fulfillment and later edits; it opens a read-only record (`?view=history`) that never reads Shopify or calls the RPC, because the live checklist would otherwise mark a fulfilled order stale and clear its pass.

Accepted shortage: a new `short` action (reason required, line must be on the checklist, one open shortage per line per checklist) records the remaining units as short in a new `qc_shortages` table with a human-friendly `ref`. Completion passes when every line's `scanned + open short = required` and no extra is untreated; the pass event records `detail.short`. Scanning a unit that was marked short accepts it and closes the shortage as `found`; a fresh checklist cancels its predecessor's open shortages; any active operator can undo a shortage once with a reason. The RPC gains `p_line_id`, so the old 15-argument overload is dropped in the same migration — PostgREST cannot resolve two candidates with defaults. Open shortages are the refund/coupon checklist: resolved in Loupe at `/qc/shortages` (operator identity from the session) or from WhatsApp via `POST /api/qc/shortages` guarded by `QC_BOT_SECRET` (bearer, 64 hex, same shape as the other machine credentials). The bot's `missing`, `missing resolved` and `missing done <ref> refund|coupon|shipped|other [note]` commands live in the WhatsApp Bot workspace (`src/qc-missing/`, `scripts/deploy_qc_missing.py`).

Rejected: pushing a WhatsApp alert on every shortage (pull is enough for now); a shortage stored only in event history (needs a durable open/closed state with a resolver); silently allowing completion with missing units; auto-refunding in Shopify.

### D129 — The workspace frame collapses to a phone layout below `md` (2026-09-18)

Owner: "the whole loupe interface as soon as loaded in mobile distorts", and the QC team may check orders from a handset. The shell was a fixed 216 px sidebar grid at every width, and the console was a two-column grid whose editor column clamps at 400 px minimum.

Below `md` the shell is a column: a horizontally scrolling top bar with the same section pills (from one shared `ITEMS` list), sign-out, and the section in a single-cell grid wrapper that is `md:contents` on desktop — so desktop layout, the collapse cookie and the LiveActivity poller are unchanged. The desktop aside stays mounted but hidden on phones so the attention badge keeps updating. Console and its skeleton stack their two columns and scroll the whole page on phones. QC, labels, upload and tracking already wrap.

Rejected: a hamburger drawer (an extra tap before every section switch; the pill row is one thumb-scroll), a separate mobile app, and hiding the console on phones.

### D130 — Scan queue, ten-minute code memory and check-by-hand (2026-09-19)

Owner after a day on v2: "some items have QR cut, I want an option to enter sku manually, also the speed is a bit slow, while we scan we need to wait."

Per scan the server now does one Shopify order read (the header re-read after paging only runs when there was paging: a single page is one consistent response), one RPC, and the history and shortage reads in parallel. A successful global code→variant match is remembered per process for ten minutes (`resolveQcCode`); an order holds 12–60 units of the same variant, so only the first unit of each code pays the catalogue lookup. Rejections are never remembered and the RPC still checks the variant against the fresh order, so the D124 rule "resolve globally, count against the order" is unchanged; a relabel takes effect within ten minutes or on restart.

The screen no longer locks the field while a request is in flight: codes fired meanwhile join a short queue (max 20) and are sent one at a time, each with its own request UUID, after the previous response. Only the in-flight command is persisted for retry; a queued code is lost on reload and simply needs rescanning — the missing count makes that visible before completion. Every line has **Check 1 by hand** for a cut or unreadable QR; it submits the line's saved barcode/SKU through the ordinary scan path, so it counts, audits and caps exactly like a scan (the audit does not distinguish it). The typed field also accepts the SKU printed under the QR.

`scripts/add-operator.ts <env-file> <email> [role]` allowlists one more sign-in (idempotent upsert into `app_users`, `events` row), because membership of that table is the rule and there is no admin UI.

Rejected: skipping the Shopify order read on consecutive scans (would break the invalidation guarantee), caching rejections, a separate "manual" RPC action (would need another signature change for no behavioural difference).

### D131 — The QC screen is phone-first below `md`: short sticky card, camera as a band with overlaid controls (2026-09-19)

Owner on a phone: "very cramped… when I open camera and scroll I can't see the list properly… things optimised for mobile but very zoomed in." Measured at 390 × 844 with a static render: the sticky scan card (input, feedback card, status line, camera toggle, status pill, 4:3 preview) took ~55% of the viewport, so scrolling left a third of the screen for the list.

Below `md`: the sticky card keeps only the input row, a compact feedback card (64 px thumbnail, two-line message) and a one-line status; the camera is a 112 px full-width band with the ready/remove state and a Stop chip overlaid on the preview instead of stacked above it; the intro paragraph, the "Prepare labels" pill and the long camera explanation are desktop-only; the header puts the counter beside the order name; line cards use 56 px thumbnails and truncation. The sticky block is now ~40% of the viewport with three line cards visible above the fold. Desktop keeps every previous element and size through `md:` variants. Decoding is unaffected by the preview's CSS size: ZXing reads the video frames, not the rendered box.

Verified with headless Chromium screenshots of the server-rendered screen (feedback card derived from `initialView.event`, which also lets a future reload show the last outcome).

Rejected: hiding the preview while scrolling (mobile browsers may throttle a hidden video; aiming needs it), a picture-in-picture thumbnail (too small to aim), a separate mobile route.

### D132 — A tab left open across a deploy says so and offers one reload (2026-09-19)

After two same-day releases, uploads from a tab opened earlier failed every file with `Server Action "40d0c45…" was not found on the server` (Next.js `failed-to-find-server-action`). Each build assigns new server-action ids; the old tab keeps calling the old ones. Nothing was wrong with the files or the pipeline.

The 4-second heartbeat (`LiveActivity`) is the first server action such a tab calls, so it now catches this exact error, stops polling, and shows one fixed banner with a Reload button. The upload screen maps the same error to a plain sentence instead of the raw message. Route handlers (QC scans) use no action ids and are unaffected.

Rejected: reloading automatically (would discard an unsaved console edit), Vercel-style skew protection (not on this VPS), pinning a deployment id (Next only errors differently; it does not recover).

### D133 — One database round trip per scan; the Shopify snapshot is reused for a burst and refreshed behind the response (2026-09-19)

Measured from Jaipur against production: operator lookup ~250 ms, Shopify order read ~470 ms, RPC ~250 ms, history + shortage reads ~230 ms — about 1.2 s per scan, all network. The owner wants scans to feel instant and asked what takes the time.

Three changes, each keeping an invariant it touches:
- **Operator check moves into the RPC.** `qc_command` already refuses an inactive actor (`42501`), so QC routes take the operator id from the signed cookie (`requireOperatorIdForAction`) and skip the `app_users` read. Deactivation still bites on the very next request (D44).
- **The RPC returns the view.** `qc_view(session, generation)` appends the last 40 audit rows and the open shortages of the current checklist to every `qc_command` result (same signature; `create or replace`). The two follow-up reads are gone.
- **Snapshot reuse for a burst.** Scan, short, undo and clear-extra reuse a Shopify snapshot younger than 15 s; once it is older than 6 s the response goes out and the order is re-read afterwards (`after()`), with a `sync` call when the fingerprint changed, so an edit still flips the checklist stale within seconds. Completion, reset and page loads always read fresh. `p_checked_at` is the snapshot's time, which the RPC's 30-second window accepts. D124's "Shopify is the authority" stands: nothing is counted against a snapshot older than 15 s, and the pass is only ever granted on a fresh one.

The response carries `timings` (Shopify, database, snapshot age) and the status line shows "last check n s", so the next slowness report comes with its own numbers. Enhancement toasts are suppressed on `/qc` (heartbeat and badge unchanged). The sticky scan card became two columns from `md` (field and messages left, last-scan card and camera right; camera status/Stop overlaid on the preview at every width), so on a 10-inch screen the sticky block is about one card tall.

Rejected: caching the operator lookup (would delay revocation); skipping the Shopify read entirely (would let a cancelled order be packed); trusting the browser with counts.

### D134 — "Several variants" during QC is legacy shared codes, not new codes; archived copies no longer count (2026-09-19)

Owner: scanning products with variants shows "this SKU is used in several places". A read-only pass over all 5,632 variants found **no duplicated new-scheme code** (`-C-`, `-S-`, `-N-`). 382 codes are duplicated, 356 within one product — the legacy convention where every colour or size carried the parent SKU (`NK390` on eight colours). Only six of them sit on active stocked variants (9 products, 13 variants): RS229 and RS242 (sizes never relabelled; RS242's option is named "Ring size", which the relabel treated as unknown), BR038 (option "Designs" with values 1–5), RS235 (an archived copy carries the live code), CB459 and BK218 (a neighbouring product's variant carries the wrong number). Report: `output/qc-system/qc-v2-20260918/dup-codes.json`, `dup-stock.json`.

Two rule changes, no data change by Loupe: QC resolution now narrows a multi-match to variants of **ACTIVE** products and accepts a single survivor, because an archived or draft product cannot be on an open order (the publish-time collision check stays global). `Prepare codes` recognises `Ring size` as the size option and treats a lone option whose values are small integers as a numbered choice, so RS242 becomes `RS242-S-5…8` and BR038 `BR038-N-1…5` instead of `-N-<variant id>`. Wrong-number variants (CB458 Pink as `CB459`, Bracelet Kada 217 as `BK218/219/220`) must be corrected by hand in Shopify first; `Prepare codes` refuses a product whose number is shared with another product on purpose.

Rejected: resolving a duplicate code by "whichever variant is on this order" (for sizes it would count a wrong size as right, which is the very thing QC exists to catch).

### D135 — Dispatch: tracking numbers are staged in Loupe and pushed as Shopify fulfilments (2026-09-21)

Owner: a chat-and-Excel round trip cannot carry this job. `/dispatch` lists open paid orders that have a fulfilment order **In progress** (filtered on the returned fulfilment orders — Shopify rejects `fulfillment_status:in_progress` as a search term). A tracking number typed or scanned against an order is saved as a **parcel** (`dispatch_parcels` + `dispatch_parcel_orders`); `+` adds further orders that travel in the same parcel. Carrier is detected (`ER` India Post · `X`/`D` DTDC · digits Tirupati Courier) and always editable, because `D` is only sometimes DTDC. Push re-reads every order of a parcel first and fulfils none if one is refused; then one `fulfillmentCreate` per order (In-progress fulfilment orders only, `notifyCustomer: true`), sent once through a single-attempt client, and **only a re-read decides the outcome**. A partial unique index keeps an order in one open parcel; a `pushing` claim stops double pushes and is reclaimable after two minutes. The QC badge informs and never blocks. Loupe's own Shopify app gains the two merchant-managed fulfilment-order scopes rather than borrowing the bot's app. Supersedes the undeployed 11 September WhatsApp tracking-sheet flow.

Refinements from the task reviews the same day: store deletes are conditional on `staged`/`failed` rows and a parcel row is removed only once it is empty, so a push in flight can never be discarded; clearing a number, or absorbing a lone parcel while grouping, writes `dispatch.unstaged`; a failed Loupe write after a confirmed fulfilment is reported on the row, never thrown; the screen's push loop (`push-loop.ts`) stops at the first unanswered call and marks the remaining parcels not attempted; saving never locks a field (the scanner's Enter moves focus to the next row) and Push waits for saves in flight, so the confirm sheet always shows the number that will be sent. From the whole-branch review: **a pushed parcel is frozen** — once `pushed_at` is set the number and carrier can no longer be edited, only discarded (`stageTracking`'s parcel `update` is conditional on `pushed_at is null`), and `markPushed` re-asserts the carrier and number the push actually sent; the confirm sheet's carrier, number and order ids travel with the push and are checked against the row before anything is read from Shopify. Known ceiling: the parcel `update` in `stageTracking` is still read-then-act, so an edit racing a push can be accepted and is then superseded by the sent number at the end of that push — its `dispatch.staged` event is the trace (see the `ponytail:` comment in `store.ts`); the upgrade path is a `pushing_since` lock column on `dispatch_parcels`, if such an edit should be refused outright instead.

### D136 — One app, four faces by hostname; one sign-in on `.qimati-eng.site` (2026-09-23)

Owner: a home dashboard at `qimati-eng.site`, QC and Fulfilment as their own apps, Loupe trimmed to listing, more apps later. Built as **one codebase, one deploy, one login, one database, one Shopify app** wearing four faces. `src/lib/faces/faces.ts` maps `qimati-eng.site` → Home (`/home`), `loupe.` → Loupe (Console, Upload, Identify, Restock, Tracking, Prompts, Models, Workflows), `qc.` → Order QC (`/qc`, `/labels`), `ship.` → Fulfilment (`/dispatch`). `src/proxy.ts` (Next 16's name for middleware) sets `x-face` from the Host header and answers a screen that belongs to another face with a 307 to that face's host, same path and query; `/` goes to the face's first screen; `/api/*`, `/login`, `/health` and assets are served everywhere; an unknown host is Loupe in production, a dev machine is unrestricted unless `FACE_DEV` names a face. The shell reads the header for its menu (the face's own screens plus an Apps switcher to the other three hosts) and `<html data-face>` selects one of four token sets in `globals.css` on the same components — Loupe unchanged, Home warm white / orange / deep green, QC pink / cream, Fulfilment teal / sand. Sign-in: the session, handshake and denied cookies carry `domain=.qimati-eng.site` when `AUTH_BASE_URL` is https on that domain, which the Loupe base satisfies as well as the Home one; Google keeps one redirect URI, on whichever host `AUTH_BASE_URL` names; the start route records the face whose host began the sign-in and the callback returns there; sign-out clears the domain cookie and the pre-platform host-only one. Found while planning: the QC scan and both Labels routes accepted only the `AUTH_BASE_URL` origin and would have refused every scan on `qc.`, so they now accept every face origin (`isOwnOrigin`); `scripts/apply-migration.ts` accepts both the Loupe and the Home origin; R2's CORS origin stays `https://loupe.qimati-eng.site` (uploads happen on Loupe), which is also what `scripts/configure-r2-cors.ts` falls back to; to name it explicitly the flag has to pass through npm: `npm run r2:cors -- --origin https://loupe.qimati-eng.site`. Rejected: one deployment per app (nothing needs isolation yet); per-user app access (a later addition).

Refinements from the task reviews the same day: production redirects are always absolute — Next builds `request.url` from its bind address, so a relative redirect would point at `127.0.0.1`; `isFace` checks membership with `Object.hasOwn`, so a prototype key such as `constructor` is never read as a face; `FACE_DEV` only ever applies outside production, so it can never override production's Loupe fallback for an unmatched host; the domain cookie is also sent to every other `*.qimati-eng.site` host, today `packaging.`, `linkedin.`, `print.` and `demand.qimati-eng.site` (the Hub). Corrected by the final review: HttpOnly only stops page scripts from reading it; the session cookie is still a 12-hour bearer credential for an app that publishes to and fulfils orders in the live store, and any host under the domain receives it. The real control is that every name under the domain is served by the owner's own infrastructure, with no dangling or third-party records, checked by a DNS audit at rollout. A pre-platform host-only session on `loupe.` survives a sign-out issued from another host for up to 12 h; rotating `AUTH_SESSION_SECRET` at the cutover ends every such session, so the rotation is an explicit rollout step. It is safe before the deploy, because old code simply signs everyone out, and operators sign in once.

Sign-in base at rollout (final review, 2026-09-23): `AUTH_BASE_URL` stays `https://loupe.qimati-eng.site` for now, so every face signs in through the existing Loupe Google callback and no Google console change is needed. The new code works with either base: `cookieDomain()` gives `.qimati-eng.site` for the Loupe base too, `isOwnOrigin` accepts every face, and `apply-migration.ts` accepts both. This order deliberately differs from spec §9 step 4, which set the Home base before the deploy. Pre-platform code accepts QC scans and label prints only from the `AUTH_BASE_URL` origin and keeps its handshake cookie host-only on `loupe.`, so switching the base before the deploy breaks QC scans, label printing and sign-in whenever the old release restarts with the new env: a crash, a reboot, another push, a failed build, or `deploy.sh`'s own rollback. Moving it to the Home origin is a later step: add `https://qimati-eng.site/api/auth/google/callback` in the Google console first, then edit `~/loupe/shared/.env` (and `.env.railway`) and `sudo systemctl restart loupe`, then re-check sign-in and sign-out. After that switch, rolling back to any pre-platform release needs `AUTH_BASE_URL` reverted first.

### D137 — Home: probes with a change log, five cached numbers, a read-only assistant whose only actions are confirm-gated bot calls (2026-09-23)

Health lights are a table (`src/lib/home/probes.config.ts`; adding one is one entry): `http` (GET, one redirect followed by hand, 5 s; 2xx–3xx under 2 s green, slower or 4xx amber, 5xx / timeout / network red), `n8n` (active with no failed run in 24 h green, a failure in 24 h amber, inactive or unreachable red; ids from `HOME_N8N_WORKFLOWS`, never source), `supabase` (a head count on `app_users`: under 1 s green, under 3 s amber) and `shopify` (`shop { name }`: under 1.5 s with over 20 % throttle headroom green — read from the cost extension in the response body, because GraphQL carries no rate-limit headers). Probes run in parallel, cached 30 s per process; `home_probe_state` stores only the last change so a light can say "red since 03:12", and every change writes `home.probe_changed`. Numbers (60 s cache): orders today (IST day, `-status:cancelled`) and paid unfulfilled through `ordersCount`; awaiting QC is the open paid list (capped at 300, shown as "N+") minus passed QC sessions; awaiting tracking is `listParcels().open`; open shortages is `listShortages().open`. `/home` is `force-dynamic` like every authenticated screen; the in-process caches, not ISR, bound the cost. The assistant (`HOME_CHAT_MODEL`, default `anthropic/claude-haiku-4.5`, through OpenRouter with the existing key) has seven read tools whose queries are constants in `shopify-reads.ts`, reached only through `readOnlyShopify()`, which refuses any document containing `mutation`; no tool requests a customer, email, phone or address field, and no tool can write. Per turn: at most 6 tool calls, 4 000 output tokens, 20 turns / 24 000 characters of history from the tab; 60 turns per user per hour; one `home.chat_turn` event with model, tokens and cost. The model is called without streaming — status lines, confirm cards and the answer are streamed to the browser as NDJSON — which keeps tool-call handling trivial; token-by-token streaming can be added inside `runChatTurn` later. The three actions (`send_finance_report`, `send_staff_text`, `send_list_as_text`) stay hidden until `BOT_REPORT_WEBHOOK_URL` / `BOT_STAFF_TEXT_WEBHOOK_URL` and `BOT_WEBHOOK_SECRET` exist; the model can only propose one, which becomes a card carrying a token signed with `AUTH_SESSION_SECRET`, bound to the user, valid five minutes, spendable once (per-process nonce memory, one Node process); `POST /api/home/action` runs it, posts to n8n with `X-Loupe-Secret`, and writes `home.action`. Rejected: Jev (a typed-decision model, no text); server-side chat history; charts; any tool that writes.

Refinements from the task reviews the same day: every number in `computeNumbers` is bounded at 10 s (`NUMBERS_TIMEOUT_MS`) and every probe and probe-store call at 5 s (`PROBE_TIMEOUT_MS`); an unknown probe state — a failed `store.load()` — is treated as no previous state and never counted as a change, so a database blip cannot erase or falsify the "since" record; `ReadOnlyShopify` is a branded type (`readonly readOnly: true`) so a raw `ShopifyClient` cannot stand in for it by accident; `list_orders`'s `awaiting_qc` filter checks the newest 250 open orders and appends a note when that page is full, since the dashboard's own number covers 300; `dispatch_summary` counts a failed order once, from the open list only; a confirm token is only ever signed and read with the real 64-hex `AUTH_SESSION_SECRET`, never the bot's shared webhook secret; a calendar date is round-tripped through `Date` so an impossible date like 31 February is refused rather than silently normalised; an expired nonce is refused before it is ever checked against the used set, so it can never be spent; the webhook poster sends with `redirect: 'error'`, so `X-Loupe-Secret` can never follow a redirect to another host; a non-2xx webhook response is logged with `console.warn` on the server and never returned to the browser; the output budget is enforced for the whole turn, not per model call — up to 4 000 completion tokens across every call in one turn; a 200 response with no usable choice becomes a `type: 'error'` event, not an answer with a clean usage line; a turn that throws still writes its `home.chat_turn` row with `ok: false` and whatever usage the failed attempt had already accumulated; both chat and action routes read the request body through a byte-bounded reader before `JSON.parse` ever sees it; the red health light's `#b3261e` is the one place a third colour appears on a Loupe screen — the spec's own green/amber/red, an explicit exception to D9, with a `--red` token left as a later polish item; and the conversation lives in `ChatPanel`'s React state only, with no browser storage and nothing kept server-side between turns.

### D138 — Order QC lists and checks orders on hold; the hold is a badge, not a block (2026-09-28)

The team's practice is to QC an order first and then put it on hold in Shopify (waiting for the customer's next order to club, or for a shortage), so a held order still needs its checklist. Until now `listQcOrders` searched `fulfillment_status:unfulfilled OR partial`, which Shopify does not extend to `ON_HOLD` (48 open held orders were invisible on 2026-09-28), and `readQcOrder` refused a held order outright. Now the list query adds `fulfillment_status:on_hold`, `readQcOrder` blocks only `SCHEDULED`, and both the list row and the order screen show an amber **Hold** pill beside the order number. `orderFingerprint` never included the fulfilment status, and `blockedReason` is now null for a held order, so a checklist passed while on hold stays valid after the hold is released. Dispatch is unchanged: `plan.ts` still refuses to ship an order on hold. The Home assistant's `unfulfilled` and `awaiting_qc` filters keep their query; only QC's own list changed.

**Correction (2026-09-29).** Shopify reports `fulfillableQuantity` 0 on every line of an order on hold, so the first D138 release (`b5c8a5f`) listed held orders but opened each one as "There are no remaining shipping units to check." `readQcOrder` now counts `unfulfilledQuantity`. A read-only check of all 71 open orders that day found the two fields equal on all 37 orders not on hold and different on all 34 held ones; held lines read 0 fulfillable and the full ordered quantity unfulfilled, and a refunded line reads 0 for both. The `b5c8a5f` test mocked a held line with a fulfillable quantity Shopify never returns; the new test mocks 0 fulfillable and asserts the query asks for `unfulfilledQuantity`.

### D139 — The draft label popup reads the product directly, checks codes in one search and prints without a new tab (2026-10-02)

The owner reported three things about the popup that follows Save draft (D127): it takes long to appear, Print opens a new tab with a second Print button, and a product with variants offers only one of them, so the rest are printed from Labels.

One cause explains the first and third. The popup looked the new product up through `productVariants(query: "sku:…")`, and Shopify's variant search is eventually consistent for a product it has just created. The popup opened on the first poll that returned anything, so a partly indexed product showed a single variant. This is read from the code and the symptom; the index delay itself was not measured. `loadDraftLabelOffer` now reads `product(id).variants` by the recorded `shopify_product_id`, which is consistent the moment `productSet` returns. The console checks twice a second (one database read per check until the Shopify draft exists) instead of once a second.

`verifyLabelCodes` no longer requires search to list the variant being printed. Its values were read by id a moment earlier, so that clause proved nothing about the variant and only failed while the index was behind; with the direct read above it would have rejected every prompt Print. Any *different* variant holding the code still blocks, and two selected variants sharing a barcode block even when search lists neither. `findCodeMatches` takes a list and searches twenty codes per request, so the print check and the pre-publish `assertVariantCodesAvailable` cost one Shopify round trip for a product instead of one per variant.

Print renders the returned sheet in a hidden same-origin frame and calls `print()` on it, so the browser's print dialog opens on the click. `labels_printed` is still set only after the sheet was handed to the browser, and Cancel or a failed request still leaves it false. The `/labels` screen keeps its preview tab.

Not changed: the popup still waits for the Shopify draft to exist (D127). Measured on twelve drafts on 2026-10-02, `draft.saved` to `draft.sent_to_shopify` is 7.8–10.5 s, about five of them in the Shopify calls around `productSet`, and that is now the whole wait.

Rejected: opening the popup from local draft data before Shopify has the product (a label could be printed for a product whose push then fails on a code collision); recording `shopify_product_id` before the channel and media steps (changes crash recovery, hard rule 2).

### D140 — Order QC is a fixed scanner station beside a scrolling checklist on iPad (2026-10-02)

Packing staff need unchecked work and exceptions in view at arm's length. The order list separates saved passes from orders to check, keeping each group's existing sort order. A held pass says **HOLD box**, other passes say **Ready to ship**, and available pass records supply the short count. Hold remains an amber pill in both columns. Recent 30-day records are collapsed below the columns. No remaining-unit count is inferred from unrelated order fields.

From `md` upward the live checklist has a fixed control pane and an independently scrolling item pane. Needs attention comes first, then unsettled items, then dimmed settled items, then collapsed history. Missing-item correction controls expand from their count at the top, so the normal scan list is not duplicated in full. The last-scan image is 96px; item images are 72px. QC controls have 44px touch targets, iPad body text is at least 15px, and messages share one 16px amber/dark alert area. A rejection survives the background refresh until the next action. Passing replaces the scan input with a green destination panel, keeping shortages and the instruction to fulfil in Shopify. Below `md`, the existing shell contains a single scrolling column.

Before changing the UI, Chrome at 1180 × 820 reproduced By hand scrolling from 2290 to 0 and Tick removed from 3413 to 0. The scanner capture and queue remain intact; every programmatic input focus now uses `preventScroll`. View updates restore both scroll offsets before paint, with enough reserved item height to prevent browser clamping when rows move or shrink at the bottom. Reserved height applies only at `md` upward and is recalculated on the next view update. Native dialog/details elements handle corrections and collapsed sections. No scan rules, RPCs, API routes, migrations, writes or QC palette tokens changed.

The sole data change is list page size 30 → 250. A read-only check returned all 68 current open orders with requested Shopify cost 13, actual cost 5 and throttle headroom 1995/2000; the existing status lookup handled all 68 IDs and returned 37 saved sessions. Pagination remains, with counts explicitly labelled “on this page” when the page is incomplete. If saved statuses cannot be read, the error is shown without presenting orders as unchecked.

Evidence and reproducible fixture checks: `output/playwright/qc/README.md`. By hand and Tick removed both retained right-pane offset 2204; undo, short, reset, completion and the real 30-second timer also retained their offsets. Physical iPad/scanner validation remains for the owner. Branch `codex/qc-ipad` is review-only; no deployment.

Numbering: D139 is already used in the separate unpublished `claude/draft-label-print` branch, so this entry uses D140 to avoid a collision when both changes are merged.

### D141 — Workflows: the finance report is a dated card that asks the bot's existing range webhook (2026-10-03)

The owner wanted the accountant's Excel for any dates without a terminal. The WhatsApp bot already builds and sends it (`umDDGkN9kkpIisLR`, GET `/webhook/qimati-orders-range?start&end`, its own recipient allowlist, an automatic copy), so Loupe asks for it rather than rebuilding the sheet: no second copy of the GST, gateway and pagination rules. It is a Workflows run, so who sent which range is recorded like any other run, and the one-running-per-workflow index stops a double press. Loupe never passes `to`, so no recipient can be picked here. The URL is a constant in `finance-report.ts`, not an env value: it changes only if the n8n domain moves again (CLAUDE.md lists what to repoint). Dates are checked by the Home assistant's rule, now shared as `financeRange` (real dates, from ≤ to, not past today in IST, at most 92 days). The webhook reply is the accountant's Meta send result; a Cloudflare 524 after 100 s is reported amber "not confirmed", since n8n carries on. Rejected: a new env/secret-backed POST bot webhook (the D137 `BOT_REPORT_WEBHOOK_URL` contract has no n8n side yet), and reading the n8n execution back through the API (needs `N8N_API_KEY` on the server; add if the 524 case bites).

### D142 — Claude is the enhancer: agent intake endpoint, tags and restock suggestions (2026-10-10)

The Drive inbox and the in-app describer/image-model pipeline are being retired: since 2026-10-06 every product image is rendered by Claude through the Codex image tool outside Loupe (the `enhance` skill: per-piece prompt, restock match against the catalogue, live stock read, owner review), and the finals used to be dropped into a folder for the operator to upload by hand. Loupe now takes them directly. `POST /api/agent/images` (bearer `AGENT_SECRET`, same 64-hex shape and `isCronAuthorized` check as the QC bot route; no session, no origin) accepts one multipart image with `tag` (`needs_review`, `ready`, `restock`), `note`, `restock_sku`, a `suggest` JSON (price in paise, material, title suffix, variant kind, colours, the old handle/status/stock, `archive_old`) and `batch`. The server writes the bytes to R2 under the existing `manual/<upload>/original.<ext>` key, runs the same verification as a ready upload, and `finalize_agent_image_upload` calls `finalize_manual_image_upload` and then stores the annotations: the row stays `source='manual'`, `status='enhanced'`, original selected, AI bypassed, so the queue, the editor, publish and retention are untouched. A repeated file (SHA-256) returns the first row. `GET ?batch=` lists what a batch became. The console shows the tag as a chip on the tile and the photo row; a draft whose photograph Claude tagged as a restock gets a panel with the suggestion and one **Use suggestion** button that fills price, material (only one of the three fixed ones), title suffix and colours — never applied without the click. Archiving the old product reuses D112 unchanged: the click writes a `new_sku_archive_old` decision (`set_agent_supersession`; `restock_decisions.match_event_id` is now nullable because this restock has no Identify event) and `pending_supersession` / `record_supersession` archive it after publish; "Keep old listing" withdraws it while unpublished.

Consequences: R2 `manual/` keys are never purged, so every agent image is kept forever (about one per product, as ready uploads already are). `register_published_originals` still excludes `source='manual'`, so products published this way add no reference to the restock matcher; a follow-up decision should register the supplier's raw photograph beside the final (the agent has it). Removing the Drive watcher, the enhance worker, `/prompts` and `/models` is a separate decision with its own rollout (pg_cron unschedule, publish's Drive housekeeping, the tracking stages). Rejected: a new table for agent deliveries (the console reads `intake_files`; six columns keep one queue); a `source='agent'` value (every console branch keys on `manual`); auto-applying the suggestion (the operator owns price and category, CLAUDE.md).

Rollout: `npm run db:push` for `20261010090000_agent_intake.sql` first; `AGENT_SECRET=$(openssl rand -hex 32)` into `~/loupe/shared/.env` (mirror in `.env.railway`) and `sudo systemctl restart loupe`; then push `main`. Nothing runs until the enhance skill is given the secret.

### D143 — Enhance jobs: phone photographs in, the external enhancer polls a job queue, finals come back as a batch (2026-10-10)

Until now new stock reached Claude by hand: phone → WhatsApp → WhatsApp Web download → a zip path pasted into a chat. The owner wants to photograph a tray and be done. `/enhance` on the Loupe face is a phone-sized page: a batch label (defaults to the local date-time, the enhance skill's own naming), a file picker without a `capture` attribute so the phone offers camera and gallery, per-photo presigned PUTs to R2 under `intake/<job>/<photo>.<ext>` (the same pattern as the Upload section; the server HEADs the object before counting it), and one **Send for enhancement** button that queues the batch. `agent_jobs` / `agent_job_photos` hold the state (`collecting → queued → running → done | failed`); every transition writes an `events` row. The enhancer side is three bearer calls on `AGENT_SECRET` (D142's secret, same `isCronAuthorized` check): `POST /api/agent/jobs {action:'claim', runner, lease_seconds}` takes the oldest queued job — or a running one whose lease expired, so a dead runner's job is retaken — with 20-minute signed GET URLs for its photographs; `POST /api/agent/jobs/<id>` carries `heartbeat`, `done` (with `result_count`) or `failed` (with the error text); `GET /api/agent/jobs?status=` is for monitoring. The claim is one `FOR UPDATE SKIP LOCKED` row, so two runners never share a job. The finals arrive through D142 with the job label as `batch`, which is how a job's results are found again (`intake_files.agent_batch = agent_jobs.label`). `intake/` joins the protected prefixes: a supplier photograph is a real photograph and the matcher's future reference. The runner itself (a timer on the Canada VPS that claims, downloads, runs Claude Code with the enhance skill and reports) lives outside this repo's build; its install is a separate step. Rejected: reusing `manual_uploads` for job photos (they are not ready images and must not reach Pending); a WhatsApp-to-n8n intake (possible later: the bot already receives media, but the page needs no third system); decoding photographs on the server for width/height (the enhancer reads the file anyway).

Rollout: `npm run db:push` for `20261010100000_agent_jobs.sql` (after D142's); nothing else on the server changes until the runner is installed. Untested live: a phone upload end to end, a claim from the Canada VPS, HEIC from an iPhone (accepted by the page; the enhancer must convert it).

### D144 — Loupe stops enhancing: the Drive inbox and the in-app AI pipeline are retired (2026-10-10)

The owner gave a full go on 2026-10-10: since 2026-10-06 every product image is rendered by Claude outside Loupe, and D142/D143 made Loupe the delivery and job queue. Keeping the Drive watcher, the enhancement worker and the model/prompt screens alive meant three paths still parked photographs in `discovered` waiting for a worker nobody runs, every publish built a Google Drive client it did not need, and four pg_cron jobs fired every minute. So: photographs enter only through the console's Upload images, `POST /api/agent/images` and the `/enhance` page. Removed from the build: `src/lib/intake`, `src/lib/google`, the `watch`, `reconcile`, `sweep` and `enhance` cron routes, the post-publish Drive tidy (publish, webhook activation, the reconciliation workflow's "Tidy Drive RAW" step), `src/lib/enhance` except the R2 store and sharp helpers (now `src/lib/images/`), `src/lib/prompts`, `src/lib/config/models`, the art director, redo jobs and their dialog, `/prompts`, `/models`, the `/upload` section (its raw path needed the worker; the console's Upload images is the ready path and `/enhance` the phone path — **the page was removed, not converted**), the Drive and enhancement env getters and `.env.local.example` lines, `@googleapis/drive`, and the verification scripts that drove all of it. Kept unchanged: Shopify publish/reconcile/webhooks, Identify, Restock and the GPU worker routes (the worker source route now serves the R2 original), QC, Dispatch, Home, Labels, Workflows, retention and the protected prefixes, `OPENROUTER_API_KEY` for the Home assistant.

In SQL, `20261010110000_no_in_app_enhancer.sql` adds `select_original_as_enhanced(p_intake_file_id, p_actor, p_reason)` — the photograph goes to the console as it is: `image_versions` v0 original selected from `source_storage_key` (thumb beside it by the manual-upload convention), `status='enhanced'`, `last_error` = "Not enhanced: send it through /enhance or upload a finished image.", event `intake.original_selected`; a row with no stored copy (the old Drive inbox) becomes `failed` with `no_stored_source` instead of waiting for ever — and rewrites `decide_identification` (new product / skipped from `identifying`), `begin_new_sku_from_restock` (a new image can no longer be requested; the signature is kept so the deployed app keeps calling it) and `resume_intake_file` (back to the console, not to a queue) to use it. The migration's final block converts every row still in `discovered` or `enhancing` once. `finalize_raw_image_upload` never assigned `discovered` (it parked in `identifying`) and is left as is, unused. Nothing is deleted or dropped: `discovered`/`enhancing` stay in the enum, `prompts`, `app_config`, `image_redo_jobs` and `image_versions` are untouched, `source='drive'` rows keep their history.

Tracking keeps failures, duplicates, stalls, holds, publish problems and Shopify drift and gains **Not enhanced**; it loses the describer/image stages, the provider-credit pause, Retry and Resume-enhancement, the model chips, the verification verdict and the cost column (`tracking/cost.ts` removed). The live heartbeat no longer counts queued/enhancing and the console's pipeline counters are gone; the console tile shows the note as its amber attention text. The attention count mirrors the new rule (`status=enhanced and last_error like 'Not enhanced%'`). `scripts/configure-cron.ts` upserts the three remaining jobs and `cron.unschedule`s the four retired names on every run (the lease sweep went too: only the worker's claims used it; `claim_match_job` retakes its own expired leases). Rejected: converting `/upload` into a second ready-upload page (one door per purpose is enough); keeping `resume_intake_file` pointing at `discovered` (it would strand held work); a `source='agent'` value or a new enum state for the note (every console branch keys on `manual`/`enhanced`).

Rollout: `npm run db:push` (applies `20261010110000_no_in_app_enhancer.sql`; the conversion runs inside it), push `main` (the Drive-era routes disappear), then on the server `cd ~/loupe/repo && npm run cron:configure` once, then remove `GOOGLE_SERVICE_ACCOUNT_JSON`, `DRIVE_*`, `IMAGE_*`, `INJECT_DESCRIPTION`, `MAX_COST_*`, `DESCRIBE_REASONING_EFFORT` and `GEMINI_*` from `~/loupe/shared/.env` only after the deploy is healthy (`OPENROUTER_API_KEY` stays). Untested live: the migration against the real rows, Identify → new product on a real upload, Restock → new SKU, Resume on a held photograph, the Tracking "Not enhanced" section with data.

### D145 — Re-enhance: an operator sends a delivered image back to Claude with a note, and the new render replaces it in place (2026-10-10)

D144 removed the per-image "Rerun AI enhancement" with the in-app pipeline; the owner wants it back with Claude behind it: type what is wrong ("stones look dull", "pendant too big"), and a better image appears where the old one was, so the product draft keeps its place in the grid and its position in the draft. **Re-enhance** on a photograph row in the draft editor opens a two-line note; **Send to Claude** calls `request_reenhance(p_intake_file_id, p_note, p_actor, p_label)`, which makes one `agent_jobs` row of `kind='redo'` (D143's table gains `kind`, `instructions`, `redo_of_intake_id`), already `queued` (no collecting phase), with one `agent_job_photos` row pointing at the reference: the supplier photograph the delivery was rendered from when the delivery recorded it (`intake_files.agent_source_photo_id`, set when D142's upload names its `source_filename` inside the batch), else the image as it is now (the selected version's object). A redo therefore never copies an object; `agent_job_photos.storage_key` lost its `unique` for that. The label is built by the app, `redo <YYYY-MM-DD HH.MM> <filename stem>`, and the RPC appends a counter on a clash. While the job is queued or running the row carries `reenhance_job_id` and `reenhance_note`; the editor shows a violet "re-enhancing…" chip with the note and the button is gone; a second request on the same image is refused (55000). The runner sees the job through the ordinary claim, now with `kind`, `instructions`, `redo_of` and, on every photo, `replaces` (the intake id for a redo, null otherwise); its folder gets `job.json` with those fields and the single photo. Delivery is D142's endpoint with two new optional fields: `source_filename` (a batch delivery remembers its supplier photograph) and `replaces` (an intake id). With `replaces`, no intake row is made: the bytes go to `versions/<intake>/v<n>.png` with a `_thumb.webp` beside them and `replace_intake_image_from_agent(p_intake_file_id, p_storage_key, p_thumb_key, p_width, p_height, p_phash, p_actor, p_tag, p_note, p_job_id, p_sha256)` appends a `generated` version (`model='claude-agent'`, the note as its prompt text — the enum demands both), selects it, repoints every `product_draft_images` row that showed an older version of that photograph, refreshes the agent tag and note, clears the mark and any "Not enhanced" note, and writes `intake.agent_replaced`; the live heartbeat refreshes the console on it and on `intake.reenhance_requested`. The sha256 de-dupe still runs first: a repeated file answers with the existing row and replaces nothing. `agent_job_finish` keeps its signature and now releases the mark when a redo ends, done or failed, so a runner that could not deliver leaves the image usable. The `/enhance` list shows redo jobs with a "redo" badge and the note. Rejected: copying the reference object per redo (storage for nothing); a separate redo table (the queue, claim, lease and runner are the same); replacing by deleting the old version (D5: every version stays, the draft just points at the newest); a Pending-tile menu (none exists; the editor row is where the operator looks at the image).

Runner contract: the Canada runner writes `job.json` as claimed, downloads the one photo, runs the enhance skill with `instructions` folded into the prompt, and the push tool sends `replaces=<redo_of>` (and `source_filename` on every batch delivery). The runner script and `run-job.prompt.md` under `deploy/agent-runner/` carry that; they are installed on the server by hand.

Rollout: `npm run db:push` (`20261010120000_reenhance.sql`), push `main`, then update `/opt/qimati-agent/agent-runner.sh`, `/etc/qimati-agent/run-job.prompt.md` and the enhance skill's `loupe_push.py` on the Canada server. Untested live: a real redo end to end, the draft repoint on a published-and-reopened draft, HEIC references.


### D146 — Print slips: packing slips print from Loupe and the click marks the orders In progress (2026-10-10)

The owner's packing list ran on the Mac through Claude (`packing_list.py`: HOLD / CLUB / PACK by shared phone, phone in a note, email, name plus address, name plus pincode; one slip per order with the mark on top), produced a PDF in Downloads, and left "mark In progress in Shopify" as a separate human step that was regularly forgotten. The owner asked for a button in Loupe, and for the clubbing to stay as reliable as it is. It is: the rules were deterministic code all along, so they are ported line for line into `src/lib/slips/plan.ts` with the selftest cases as `tests/slips-plan.test.ts`, and checked against the Mac output on the live open orders the same day (45 of 45 rows identical). No model is involved; a model run can differ between runs, code cannot. `/dispatch/print` on the Fulfilment face lists the open paid orders without a slip yet; **Print** is a form POST to `/api/slips` (a route, so a page left open across a deploy still prints) that records one `slip_prints` row per order (`unique (shop_domain, order_id)` with `ignoreDuplicates`, so two operators clicking at once each get only what the other did not take), calls `fulfillmentOrderReportProgress` (Admin API 2026-04+, `write_merchant_managed_fulfillment_orders`, which the app already holds; checked by introspection on 2026-07) on every OPEN fulfilment order of every PACK and CLUB order, never on a held one, and answers `303` to `/api/slips/<batch>?auto=1`, the slip document (Shopify's own slip layout, the mark strip on top, `window.print()` after load). A failed Shopify write stays on the row and on the page by order number with **Retry marking**; **Reprint** renders a batch again without writing. **Print from Qimati<n>** records the older unprinted orders as `BASELINE` so the first click does not reprint the backlog. Redirects are relative Locations because behind nginx the request URL is the bind address. The rules' "customer account" key reads `customer { id defaultEmailAddress defaultPhoneNumber }`, which needs `read_customers`: the Loupe app lacked it (measured without it: 0 of 55 verdicts changed, only the "how matched" words), the owner added it the same day, and with it the live rows matched the Mac's 45 of 45 including "how matched". Least privilege note: the installation now also holds `write_customers`, which Loupe never uses. Rejected: a Claude job on the Canada runner (adds a two-minute timer, Chrome on the VPS, a file download and a model to a job with one right answer); an n8n workflow; a PDF library or server-side Chrome (the browser prints); storing customer data with the printed rows (the slip is rendered fresh every time).

Rollout: `npm run db:push` for `20261010130000_slip_prints.sql`, push `main`. On the first click, type the first order number not yet printed by hand into **Print from Qimati** so the older ones are recorded as printed. Untested live: the POST end to end (every piece under it was exercised read-only against the live store), the print dialog on the office printer, `fulfillmentOrderReportProgress` on a real order.


### D147 — A watch keeps the option named Color, linked to the colour field Shopify gives Watches (2026-10-10)

The first two watch drafts ever sent through the console, `watch-071` (twice) and `watch-072`, were refused on 2026-10-10 13:37 to 13:44 UTC: `productSet rejected the product "watch-071": input.productOptions: At least one value for the option linked to the 'shopify.color-pattern' metafield is invalid`. The message blames a value; the values were fine (White, Pink, Red and Green are ordinary saved entries, and a coloured kada drafted at 13:48). The cause is the category. The store's `shopify.color-pattern` definition is constrained to 10,897 taxonomy categories and Watches (`aa-6-11`) is not one of them; Watches and Smart Watches (`aa-6-12`) take `shopify.dial-color` and `shopify.case-color`, which hold the same `shopify--color-pattern` entries. All 69 watch products in the store agree: 43 Dial color, 2 Case color, none Color. `taxonomy.attributes` is no guide here, since it lists a plain "Color" for Watches.

The owner's requirement: nothing changes for the operator, and a watch shows a normal Color choice like a necklace. So the option name stays `Color` and only the linked metafield differs: `colourMetafieldFor(categoryId)` returns `shopify.dial-color` for the two watch categories and `shopify.color-pattern` otherwise, and `buildInput` uses it. Dial rather than Case because 43 of the 45 existing watches use it. Everything keyed on the option name (variant matching on retry, reconciliation, stock and demand consumers) is untouched.

**Rejected — naming the option "Dial color"**, as the hand-made watches do: the owner does not want a second colour vocabulary. **Rejected — an unlinked Color option on watches:** it would be accepted, but loses the native swatch that every other coloured product carries. **Rejected — asking Shopify per publish which colour field a category takes:** one more request on every coloured publish for a rule with a single known exception.

Known gap: Hair Bands (`aa-2-14-13`, prefix `HA`) is not in the `shopify.color-pattern` constraint list either. No hair product sits in that category and no hair draft has been made, so its key cannot be read from the store; the first coloured hairband draft will fail the same way and shows which key to add.

Rollout: push `main`; no migration, no variable. Then retry `watch-071` or `watch-072` in the console and discard the other (both are the same watch).


### D148 — Restocks wait for the owner: a Restock section with three choices, and `orig` shows the phone photograph (2026-10-12)

Since D142 Claude rendered every photograph, restocks included, and delivered the render to Pending tagged Restock. The owner's rule from 2026-10-12: a piece the shop already sells is not enhanced again and nothing about it reaches Pending without his choice. So a photograph Claude judges `old` (sure) or `unsure` is now only *posted as a candidate*: `POST /api/agent/restocks` marks the job photo (`agent_job_photos.restock`, `restock_state = 'pending'`) with the old listings read live by the push tool (SKU, handle, title, listing image, status, stock, price, creation date, and the D142 suggestion for each). `/restock` shows one card per candidate above the D112 list: the phone photograph beside each listing, stock above zero in amber, the latest SKU first and preselected when one design is sold under several. Three buttons: **Use old image** (the app fetches the chosen listing image from Shopify's CDN and ingests it through the D142 path as a Pending row tagged Restock, with the suggestion and the phone photograph linked), **Generate new image** (a queued `render` job with that photograph; the runner's delivery is tagged Restock with the same suggestion), **Wrong restock** (a `render` job with no old product: a new piece). The sidebar badge counts pending candidates from one head count at page load and then follows the `restock.candidate_posted` / `restock.candidate_decided` audit events on the live heartbeat, so the 4-second poll runs no extra query.

Same design, several SKUs: for a sure restock the other candidates that are ACTIVE and sold out ride along as `agentSuggest.alsoArchive`; when the draft's supersession runs at publish, `supersedeAfterPublish` archives them after the superseded product (re-read at that moment: only ACTIVE with no stock, never a DRAFT, best effort). A listing that still has stock is named at the front of the note and is never archived unless the operator switches the existing "Archive on publish" on. For an `unsure` photograph the other candidates are look-alikes and are never touched.

The old listing image is the same file every time a piece restocks, and D142 de-duplicates on the file's SHA-256, so the duplicate key of a "Use old image" row is the file plus the phone photograph it answers (`dedupeSalt`): a second click lands on the same row, a later restock of the same piece gets its own.

Photographs given to Claude outside Loupe (a zip in a chat) had no row here. `POST /api/agent/photos` registers one under its batch label (`agent_register_photo` creates a finished `agent_jobs` row of that label, owned by the agent, so nothing claims it), after which deliveries name their source, candidates have a photograph, and Re-enhance works for them like for a phone batch. `GET /api/agent/photos?batch=` lists what Loupe holds, so the push tool uploads only what is missing.

`orig`: for an image with `agent_source_photo_id` the version-0 chip reads `render` (it is Claude's image, not a photograph) and a new `orig` chip opens the phone photograph in the lightbox. The signed URL is made on the click (`phonePhotoUrlAction`); page loads read one more column and nothing else. No backfill and no change to stored versions: rows delivered since D145 already carry the link.

`GET /api/agent/images?batch=` now also reports `sku`, `handle` and `published` per row (from the draft), so the matcher outside Loupe can learn which product a phone photograph became once it is live.

**Rejected — storing the phone photograph as version 0 and the render as version 1:** the cleanest `orig`, but it changes what every reader of `image_versions` (publish, duplicates, reference registration) sees for agent rows; a chip that fetches on click touches none of them. **Rejected — rendering `unsure` pieces up front and holding the render:** saves minutes on a wrong guess and costs a render on every right one; the owner asked for no restock render without his word. **Rejected — a live Shopify stock read on every load of /restock:** the figures are the ones read when Claude posted, minutes earlier; sold-out stock cannot come back without this flow. **Rejected — a new table:** the candidate is a fact about one stored photograph, and four columns on `agent_job_photos` hold it.

Known limits: one render job per click, worked one after another (about 4 minutes each). A HEIC phone photograph gets no thumbnail and no browser preview outside Safari. Only the listing's first image is reused. Archiving the extra SKUs writes no audit event of its own (Shopify's product history has it). The Pending row of a reused image may show "possible duplicate" against the old listing's own row: that is true and harmless.

Rollout: `npm run db:push` (`20261012090000_restock_candidates.sql`), push `main`, then on the Canada server the enhance skill's `loupe_push.py` and, together with it, `/etc/qimati-agent/run-job.prompt.md` and `/opt/qimati-agent/agent-runner.sh` from `deploy/agent-runner/`. The push tool and the runbook must change together: the new runbook renders only `new` pieces and relies on the new push tool to send the rest to Restock. Untested live: the three choices end to end, the CDN fetch from the server, the multi-SKU archive at a real publish.

### D149 — The Home assistant calls the Claude API directly, with its own key (2026-10-13)

The owner bought Claude API access and issued one key per use (Loupe Home, the WhatsApp bot). The Home assistant already ran a Claude model, `anthropic/claude-haiku-4.5`, but through OpenRouter on the key the retired enhancer had used (D91, D137, D144). `src/lib/home/chat.ts` now talks to the Messages API through the official `@anthropic-ai/sdk`: the system prompt is a top-level field, tools are `{ name, description, input_schema }`, a tool call is a `tool_use` block answered by one user message of `tool_result` blocks, and tools run only when `stop_reason` is `tool_use` (a call cut off by the token limit is not run). The default model is the same one under its Claude API id, `claude-haiku-4-5`. Budgets, confirm cards, the read-only rule and the NDJSON stream are unchanged.

Env: `HOME_CLAUDE_API_KEY` replaces `OPENROUTER_API_KEY`, which nothing in Loupe reads any more. The owner's key is a personal key not tied to one workspace, and such a key must send `anthropic-workspace-id` on every call, so `HOME_CLAUDE_WORKSPACE_ID` is read too and sent when set; a single-workspace key needs neither the variable nor the header. The key is passed to the SDK explicitly and is deliberately not named `ANTHROPIC_API_KEY`: a shell that has that name set makes Claude Code bill the key instead of the owner's subscription.

Cost: the Claude API reports tokens, not money, so `home.chat_turn` works the cost out from a four-row list-price table (`PRICES`); a model missing from it logs a null cost rather than a wrong one. History: the Claude API refuses an empty message and a conversation that opens with the assistant, so `trimHistory` drops both. An API failure shows the API's own sentence ("Your credit balance is too low") rather than the SDK's status code and JSON. One retry, 60 s per attempt.

**Rejected — keeping OpenRouter and only swapping its key:** an Anthropic key does not authenticate there. **Rejected — raw `fetch` to the Messages API:** it is what the file did before, but the SDK carries the retry, the timeout and the typed errors, and a test still injects its own `fetch`. **Rejected — moving to `claude-haiku-5-5` in the same change:** a live turn with one tool call cost USD 0.0017 on Haiku 4.5 and USD 0.00014 on Haiku 5.5 with an equally correct answer, so it is likely the better model, but changing the key and the model together would hide which one caused a difference; it is a one-line `HOME_CHAT_MODEL` change for the owner to choose.

**Later the same day, the owner's decision: `claude-haiku-5-5` at maximum effort.** Shown the two costs above, the owner chose Haiku 5.5 over Sonnet and asked for effort `max` (`output_config.effort`, the constant `EFFORT`). This replaces the "same model as before" default and the rejection of changing model in this change. Thinking is paid as output tokens, so the turn's budget went from 4 000 to 16 000 tokens and no call gets fewer than 2 000 (`MIN_CALL_TOKENS`): a forced last answer with 256 tokens could be spent on thinking alone and come back empty. Measured live through this code with the owner's key: one tool call 3.5 s, 339 output tokens, USD 0.00029; two tool calls with a sum to work out 4.1 s, 655 output tokens, USD 0.00047, both answers correct. `HOME_CHAT_MODEL` must name a model that accepts effort `max`; Haiku 4.5 refuses it.

Rollout: the two variables are in `~/loupe/shared/.env` on the server since 2026-10-13 (copy of the file before: `.env.bak-20261013-before-claude`); `HOME_CHAT_MODEL` is not set there, so the default applies. Push `main`. `OPENROUTER_API_KEY` can leave that file after a healthy day. No migration.

### D150 — The enhancer sends an alt line with each image; Loupe publishes it as the Shopify image alt (2026-10-13)

Every product image Loupe publishes gets its alt text from `buildAltText(intake_files.product_description, title)` (product-set.ts). The retired describer used to fill `product_description`; the agent path (D142) never did, so every image that came through Claude went live with the fallback "Title — product photograph". Alt text is what Google Images and the AI answer engines read off a picture, and on 2026-10-13 the owner had the whole live catalogue (5,152 images) rewritten into one-line design descriptions by a vision model (Qimati SEO project, `implementation/alt-text-2026-10-13/`). New listings have to come out the same way.

Decision: the alt line is written where the image is already being looked at, by Claude on the Canada runner, as `alt` in `items.json` (enhance skill, "Writing `alt`"); `loupe_push.py` posts it as the `description` form field of `POST /api/agent/images`; `parseDescription` (suggest.ts) collapses whitespace and refuses anything over 512 characters (Shopify's cap, the same number `buildAltText` trims to); `ingestAgentImage` and `replaceAgentImage` write it to `intake_files.product_description` and clear `description_missing_at`. Publishing then needs no change. A redo (D145) replaces the line with the redo's; the Restock "use old image" path (D148) sends null and keeps the title fallback, since the old listing's alt would need a Shopify read there.

**Rejected — Loupe calling the Claude API at publish time with its own key (D149's key):** one more paid call per image and a second prompt to keep in step with the enhancer's; the enhancer already has the picture, the material and the copy rules in front of it. **Rejected — copying the enhancer's `desc`:** it is the render brief (sizes in mm, hidden parts, poses), far too long and written for an image model, not a reader.

Rollout: push `main`. Until then the old route ignores the extra field, so the synced push tool is safe to run now.

### D151 — Save draft and Publish create their draft inside the same request (2026-10-14)

On 2026-10-13 at 17:42 IST the owner drafted a necklace like nine others that hour and it never reached Shopify. `product_drafts` held an empty row (no SKU, no price, stock 0, `updated_at` equal to `created_at`) whose only event was `draft.created`; every sibling shows `draft.saved` about four seconds after `draft.created` and the Shopify DRAFT within ten. nginx logged the request that created the draft as `499` (closed by the browser, zero bytes) one second later, and a full `GET /console` page load from the same browser in that second. The same picture was recorded on 2026-08-17 (D106's attention mark on an unpushed draft and `tests/console-unpushed-draft.test.ts` are its trace): then it was flagged, not removed.

Cause: one click was two requests. `ensureDraft` called `groupPhotosAction`, and only its reply let the browser send `saveDraftAction` (or `publishDraftAction`) with what the operator had typed. Until that second request the typing lived only in the page, so a reload, a closed tab or a dropped connection in between left a draft that was grouped and never saved. The console itself never reloads the page; what reloaded it that day cannot be told from the server.

Decision: the browser sends one request. `SaveDraftRequest.draftId` is null while the product is still a selection and the request carries `photoIds`; `withRequestedDraft` in `src/app/(shell)/console/actions.ts` creates the draft first and then runs the unchanged save, reservation (D107) and background push (D60), or the unchanged publish. `groupPhotosAction` and `ensureDraft` are gone, so the two-request shape cannot come back without adding a server action. The reply of a creating save carries the queue, so the grouped photographs leave Pending without a second request. A failure after the draft was created returns `createdDraftId` and the browser opens that draft with the typing as it is (`keepCreatedDraft`), so the next click saves it instead of trying to create a second draft from photographs that have already left Pending. Autosave refuses a request without a draft: a selection becomes a product only on Save draft or Publish. While a save or publish is in flight the page asks before it is left (`beforeunload`), because the reply (the reserved SKU, the label offer) would be lost with it, and a click on another photograph starts the next product instead of joining the one being saved.

What does not change: `create_product_draft`, `save_product_draft`, `reserve_draft_identity` and `next_sku()` are called exactly as before, once per draft, in the same order. No migration, no new variable. The number is still minted inside `reserve_draft_identity`'s transaction (hard rule 1) and a retry still reuses the reserved handle (hard rule 2).

What it does not promise: the three database calls are still three calls inside one request, so a server crash between them can leave a draft without a SKU. That draft is the one D106 marks as needing attention, and opening it and pressing Save draft finishes it. A lost reply (the request ran, the browser never heard) still reads "could not reach the server, so nothing was saved"; the grid is re-read after such a failure so it shows what the server holds.

Measured on Next 16.3.5 with a scratch app (one server action: log, wait 1.5 s, log, `after()`): a client that gave up after 0.4 s did not stop the action (second log at 1.5 s) or `after()` (1.8 s). So once the request has reached the server, the draft is created, saved, numbered and pushed whatever the browser does.

**Rejected — one SQL function for create, save and reserve:** the reservation is preceded by the Shopify numbering probe (D97), a network call that cannot sit inside a transaction, and it would need a migration for a failure that is the browser's. **Rejected — keep two requests and send the typing with the first:** the typing would survive, but the product would still sit unsent in Loupe after a reload, which is what the owner reported. **Rejected — a draft id made by the browser, to make a retry idempotent:** needs a new `create_product_draft` signature for a case the queue re-read already covers. **Not added — a committed click-through test:** the repository has no DOM test dependency; the click path was driven once on the real `ConsoleScreen` with stubbed actions (see PROGRESS) and the server contract is covered by `tests/console-save-draft-one-request.test.ts`.

Rollout: push `main`. A tab opened before the deploy still calls the removed `groupPhotosAction`; it gets the stale-deployment banner (`isStaleDeploymentError`) and nothing is created until it reloads.


### D152 — Print slips opens the print dialog on the page itself, and marks orders in Shopify eight at a time (2026-10-16)

The first week of live use (D146) showed two problems the owner named on 2026-10-16: the click took a long time, and it left the page for the slip document, so a tab left open and returned to later showed a print dialog with no way to tell whether the slips had already gone to the printer. The time went three places: the click read every open order from Shopify, then told Shopify about the PACK and CLUB orders one after another (about half a second each, so half a minute for a normal batch), then the redirect read every printed order from Shopify a second time before the document could load, and the dialog waited for the product photos on top.

Now **Print** is a fetch of the same `POST /api/slips` (still a route, not a server action, so a page left open across a deploy still prints), and the route answers with the slip document itself, rendered from the orders it has just read (`PrintOutcome.rows` and `orders`), instead of a `303` to a second read. The page loads that document into a hidden frame and calls the frame's `print()`, the D139 pattern: the dialog opens over the Print slips page, nothing navigates, and once it closes the list refreshes, so the printed orders have left the list and the batch sits below with the time and the operator's name. The photos are still waited for, with the 15-second cap of D146. **Reprint** prints the same way from `GET /api/slips/<batch>`, which lost its `?auto=1`. A click that prints nothing (only baseline rows, or nothing new) answers `409` with the note, and a problem answers `400`; the page shows either in place. `fulfillmentOrderReportProgress` is sent for eight orders at a time (`MARK_AT_ONCE`): a mutation costs 10 points of a 1,000-point bucket that refills at 50 a second, and the client already retries a throttle with backoff. Each row's progress is still written as soon as its answer arrives, so a crash mid-way leaves the rows truthful. The audit event now carries `ms.read` and `ms.mark`, so the next click records where the remaining time goes.

**Rejected — caching the open-order read between the page load and the click:** it would halve the Shopify reads of a click, but the rules club an order with every other open order, so a stale list can print a wrong mark; the two reads stay. **Rejected — keeping the form navigation as a fallback without JavaScript:** the page is a React screen and never renders without it. **Rejected — all orders at once:** a batch of eighty would burn the whole bucket in one go and turn the retries into the slow path.

Rollout: push `main`; no migration, no variable. The first click on the office machine is the test of the frame on that printer; the per-step times are in the `slips.printed` event.


### D153 — Hair accessories draft under the parent category Hair Accessories, so their Color option has a metafield to link to (2026-10-16)

D147 left a known gap: Hair Bands (`aa-2-14-13`, prefix `HA`) is also outside the `shopify.color-pattern` constraint list, so the first coloured hairband draft would be refused the way the first watch was. The owner is about to list hair accessories, so the gap was closed before the first draft. Read from the live definitions on 2026-10-16: `shopify.color-pattern` is constrained to 10,897 categories; Hair Bands is absent while its parent Hair Accessories (`aa-2-14`) and the siblings Hair Combs, Hair Forks & Sticks and Hair Beads & Cuffs are present; `shopify.dial-color` and `shopify.case-color` constrain only watches; the store has no other colour definition. Shopify's taxonomy shows the same `Color` attribute on Hair Bands as on Bracelets and Watches, so the attribute list does not say which categories a definition takes — only the definition's constraints do.

Decision: the HA category's taxonomy id becomes the parent, Hair Accessories (`aa-2-14`), by migration `20261016150000_hair_accessories_taxonomy.sql`. Nothing in the publish path changes: `colourMetafieldFor` already links `Color` to `shopify.color-pattern` outside watches, and a product may carry a non-leaf taxonomy category. The parent also names what the category sells — the storefront menu says Hair Accessories and the owner's words are hairbands and clutchers — where Hair Bands named one kind. Proved live with `scripts/verify-hair-colour-live.ts`: one zero-stock DRAFT under `aa-2-14` with Color (White, Red) was accepted with the option linked to `shopify.color-pattern` and both swatches present, then deleted and its absence verified.

**Rejected — a second exception in `colourMetafieldFor`, as for watches:** there is no metafield to point at; no colour definition in the store includes Hair Bands. **Rejected — an unlinked Color option for categories outside every definition:** the publish path refuses a `Color` option without native entries by design (no swatches, no Shopify colour filter), and it would take code for a case the category change removes. **Rejected — asking Shopify to add Hair Bands to the definition:** the constraints are Shopify's standard template, not the merchant's to edit.

Rollout: `npm run db:push`, then push `main` (docs and the proof script only). The first real HA draft in the console is the live proof; if Shopify refuses it, the error names the metafield.

### D154 — A restock can be deleted; Clear all empties the section (2026-10-17)

Every card in the Restock section led somewhere: **Use old image** put the old listing image into Pending, **Generate new image** and **Wrong restock** each queued a render job for the runner (D148), and an Identify restock (D112) could only be applied, re-identified or saved as a reference. A photograph the owner wanted gone, a repeat of a piece already handled by hand, or a whole batch posted before the look was settled, had no way out, and the section held 21 Claude candidates and 11 Identify restocks on 2026-10-17, some from 22 August. The owner asked for the section cleared and for a delete.

Now every card has **Delete**, and the section has **Clear all · N** with an inline confirmation (Delete all N / Keep; no browser dialog). Nothing is sent to Pending, to Claude or to Shopify. A Claude candidate keeps its row: `agent_job_photos.restock_state` moves to `deleted` (`delete_restock_candidates(uuid[], actor)`, one `restock.candidate_decided` event with `choice: deleted` per card, so the badge arithmetic of the live feed still holds; a card decided meanwhile in another tab is skipped, not an error; a later post from the enhancer does not reopen it). An Identify restock is deleted the way the console discards a photograph: `delete_restock_decision(uuid, actor)` writes `restock.deleted` first, then deletes the intake row, and its decision, image versions and match rows follow by cascade; a restock already applied (decision `completed` or `draft_created`, or a draft attached) is refused and kept. Clear all passes the ids the operator saw, so a candidate posted after the page loaded survives.

**Rejected — reusing `wrong` for a delete:** it queues a render job, which is the opposite of what the owner wants. **Rejected — deleting the `agent_job_photos` row:** the photograph belongs to its batch and to `GET /api/agent/images?batch=`, which `restock.py learn` reads. **Rejected — a server-side "delete everything pending":** what the operator sees is what is cleared.

Rollout: `npm run db:push` (migration `20261017090000_restock_delete.sql`), push `main`; no variable. Then open `/restock` and press Clear all.


### D155 — The hair category is Hair Jewellery, prefix HJ; the Shopify tag stays HA (2026-10-17)

Owner, 2026-10-17: "Make Hair Bands or SKU HA (Hair accessories) from HA to HJ, Hand Bands to Hand jewellery" — read as the hair category (titles `Hairband {n}`, SKU `HA`) becoming **Hair Jewellery** with prefix **HJ**; "Hand" is taken as a slip for "Hair", since the store has no hand bands and the 17 drafts of 2026-10-16 are the owner's own back-of-head shots.

Decision: migration `20261017100000_hair_jewellery_prefix.sql` renames the category row (name, `sku_prefix`, `title_pattern`), which cascades to `sku_counters`, and in the same transaction rewrites every SKU text Loupe holds under the old prefix: the 17 `assembling` drafts HA013–HA029 (`reserved_sku`, `reserved_handle` → `hair-jewellery-0nn`), `intake_files.restock_sku` and the waiting Restock cards (HA012), `match_references`. Shopify is renamed straight after by `scripts/rename-hair-jewellery.ts` (title, handle, SKU, barcode and SEO from the same `renderTitle` / `buildSeo` the publish path uses); it refuses `--apply` until the migration has applied, because `promotePublishedInShopify()` reads each draft by its Loupe handle and deletes the draft when nothing answers, so both sides change in the same sitting (that job runs daily at 21:30 server time). `NOUN_BY_PREFIX` gains `HJ: 'Hair Jewellery'`.

**Kept — the Shopify tag `HA`:** the storefront collection Hair Claw Clips (`hair-accessories`) is `TAG = HA AND inventory > 0`, and the Clutchers CR002–CR011 carry the tag too; a tidier tag empties the collection (D23). **Kept — the handles of the two legacy products** HA001 (`hair-accessory-001`) and HA012 (`hairband-012`): both ACTIVE at zero stock with no Loupe draft, so nothing in Loupe keys on them, and a handle change would need redirects for live URLs. **Kept — the taxonomy id** Hair Accessories `aa-2-14` (D153; Shopify's taxonomy has no Hair Jewelry node). **Rejected — a new HJ category beside a retired HA:** the 17 drafts already hold HA numbers and would have had to be re-reserved; the counter (29) simply continues as HJ030.

Rollout: `npm run db:push` in this worktree (applies D153's taxonomy move and this migration), then `npx tsx scripts/rename-hair-jewellery.ts --apply` in the same sitting, then push `main`. The script writes a receipt under `~/Downloads/hair-jewellery-2026-10-17/`; `--undo <receipt>` restores Shopify, and the migration is undone by the inverse updates.

### D156 — Print slips can print by itself: `?auto` re-reads every 3 minutes and prints until 4:30 PM IST (2026-10-20)

The office PC opens `/dispatch/print?auto` at logon in a kiosk-printing browser, so a new order's slip prints within three minutes of arriving, from the moment the PC is on until the dispatch cutoff, and after the cutoff the page keeps reading but prints nothing until the next morning. The server's clock in Asia/Kolkata decides whether a read is due (the office PC's clock is not trusted), and the print is the same request as the button, so the batch record and the In-progress marking are unchanged. **Rejected — a server-side printer job:** the printer is on the office PC, and a browser in kiosk-printing mode is the only silent print path that reuses the slip document as it is. **Rejected — a lighter change-detection endpoint:** the page's read is the cost the button already pays; add it only if 150 reads a day show in Shopify's limits. **Added with it — sign-in returns to the screen that asked for it** (`requireOperator(next)`, a same-site path kept in the signed OAuth handshake cookie): the session lasts 12 hours, so the office PC signs in every morning and must come back to the auto page without anyone retyping the address. Only a bare path (leading slash, printable ASCII, no `//`, no backslash) passes, so `next` cannot leave the platform.

### D157 — Labels print on the office label printer through the print relay, as TSPL, from any laptop (2026-10-20)

The office print relay (`print.qimati-eng.site`) gains a system door: Loupe posts a finished file with a bearer token, the desktop agent on the office PC validates and prints it. Labels go as **TSPL2 text**, the TSC TE244's own command language, not as a PDF: the printer draws the QR and text itself at 203 dpi, there is no driver, paper size, scaling or browser dialog in between, the payload is a few hundred bytes, and copies ride on `PRINT 1,n`. **Rejected — a PDF through SumatraPDF and the TSC Windows driver:** every one of those steps has a size or scaling setting that can silently shrink a 38 x 25 mm label. **Rejected — printing from the browser on the office PC:** the listing laptop would still need the printer. The console's D139 popup now sends to the office first and falls back to the browser only when the server has no relay configured (501), so a laptop without the setup still prints as before. Copies, barcode checks and the `labels_printed` flag are unchanged.


### D168 — Club QC: the same customer's open orders are checked on one screen; missing pieces go to the bot at Confirm (2026-11-12)

The owner: club orders are checked one by one today; show a combined list, keep an order that was already checked ticked when a new order joins the club, and at the end mark what is missing and confirm, with the bot sending the coupon and the apology link "like the missing command". **A club is the same customer's open paid orders by the Print slips rules** (`customers` and `paid` in `slips/plan.ts`, through `clubsOf`), so the Club pill in Order QC and the CLUB mark on the slip cannot disagree; the identity read is its own light query (`shopify/club-orders.ts`, 250 orders a request, no lines) because Print slips' read carries every line. **Each order keeps its own checklist**: no schema change, `qc_command` untouched, history, Shortages, Home's numbers and Dispatch read what they read before. The club screen (`ClubQcScreen`) is a view over the members' `QcView`s; `/qc/<order>` opens it when the order is clubbed and `?solo=1` opens one order alone (recount and reset stay there). **A scan goes to `/api/qc/club/<order>` and the server picks the order** (`pickScanTarget`): the oldest unfinished member that still needs the variant, else an unfinished member (its checklist records the extra), a passed member only when none is unfinished; a passed order is never scanned into while another is open. A retried request is sent back to the member whose checklist already holds its request id, because `qc_events` dedupes per checklist, not per club. Club membership for scans is cached five minutes in the process; a page load reads fresh. **Confirm QC** passes every unfinished member in turn through the existing `complete`. **Bot:** when a `complete` passes just now with open shortages, the QC route posts `{order, by, items:[{code: "<SKU> <option>", qty}]}` to `BOT_MISSING_WEBHOOK_URL` with `Authorization: Bearer BOT_WEBHOOK_SECRET` and puts what happened on the view; the same for a single order. Owner's choices: the bot **offers Create / Cancel first** (no coupon without a press) and sends it to **one fixed staff number**; Loupe sends no money and no customer. The send is inline (8 s cap) so the operator reads its result; a failure never blocks the pass, and Shortages has **Send <order> to WhatsApp** to send again. Unset variables = nothing is sent. **Rejected — one merged checklist row for the club:** a member that passed must stay valid when another order joins, and Dispatch and history are per order. **Rejected — the browser choosing the order by matching the code to a line:** the catalogue lookup (`resolveQcCode`) is the authority on which variant a code is. **Rejected — making the coupon in Loupe:** the bot already owns the price rule, the duplicate check and the apology text.

### D169 — A scan Shopify does not know is counted when it is one line of the order with a repeated character dropped (2026-11-13)

From 2026-11-12 11:18 IST the office tab's scanner delivers `…-C-GREN` for labels that carry `…-C-GREEN` (119 refused scans in two days, none from 1 Oct to 6 Nov; labels, Shopify and Loupe unchanged, cause on the device not found). `droppedRepeatVariant` (`src/lib/qc/summary.ts`) runs only after the catalogue lookup finds nothing: when exactly one variant on the order's own lines (the club's lines, for routing) has a longer SKU or barcode that equals the scan once repeated characters are collapsed, the scan is counted for it. The event keeps the code as scanned, so the audit shows which scans were rescued. **Rejected — searching the catalogue for near codes:** `NK210` and `NK2100` are different products; only the open order's lines are a safe set. **Rejected — fixing only "GREEN":** the device drops any repeat.

### D170 — Enhance tracks every photograph, works a batch in passes, and shows the Canada server on the page (2026-11-14)

The owner: "I upload 20 images, I do not know which image is enhanced and which is not; half get done and half not when a limit runs out; of 100 photos 5 or 6 are always missing and I cannot keep track." A batch was one row that ended `done` or `failed`. On 2026-11-14 two batches failed whole because the server's Claude sign-in had lost its refresh token, and the only fix was a terminal.

**Each photograph has its own state** (`agent_job_photos.work_state`: waiting, working, done, restock, failed) and **the database decides it from what landed**, never from what the runner says: done when an intake row points at the photograph (`intake_files.agent_source_photo_id`), restock when a Restock card exists, done for a redo when its replacement cleared `reenhance_job_id` (`agent_job_sync_photos`).

**A batch is worked in passes.** A claim takes at most `max_photos` waiting photographs (the runner asks for 15, 5 when the Codex seats are nearly used up). The pass ends with one of four outcomes (`agent_job_pass`): `ok` and `error` count a try for every photograph that did not land and send it back to the queue after a minute, three tries, then `failed` with its reason for a person; `limit` and `login` count no try, and the job waits until the reset time or the sign-in. A lease that lapses is a failed try. The old `done`/`failed` actions still work and map to `ok`/`error`. The job is `done` when nothing is waiting, even if some photographs failed: the page says "17 of 20 done, 3 left" and offers Retry.

**The server reports itself.** A small service on the Canada server (`deploy/agent-runner/agent-control.py`) posts every ten seconds to `POST /api/agent/runner` (bearer `AGENT_SECRET`): Claude and Codex limits with reset times, the runner's state, the tail of its log. The answer carries commands from the page. **The commands are a fixed list** (pause, resume, try now, start a Claude or Codex sign-in, the Claude sign-in code, cancel); the database refuses any other kind and nothing from Loupe is ever run as text. There is no terminal on the page, by the owner's choice. A sign-in code is single-use, goes only to the waiting `claude auth login`, and is wiped from the command row when the server answers.

**The page polls states, never images**: thumbnails are made in the browser at upload (320 px) and signed once when a batch is opened.

Known limits: a photograph used only as a second angle of another piece gets no delivery of its own and ends `failed` after three tries (the push tool does not report "merged into" yet); photographs of batches from before this change with no delivery on record are backfilled as `failed`; the 15 / 5 pass sizes are a guess to tune against real batches.

**D170 amendment (2026-11-14, same day):** the delivery link is written by itself and its failure fails the delivery, because the whole feature rests on it; the alt line is a second write that fills all four description columns (the describer-era check wants them together) and is only logged when it fails. Photographs of old batches that delivered anything are taken as done: the link was not being saved for deliveries with an alt line, so "no link" proved nothing for them.

**D170 amendment 2 (2026-11-14): Cancel batch.** The owner asked for it on a batch held until a limit reset. `agent_job_cancel` turns photographs not yet done into a sixth state, `cancelled` (grey, not amber: nobody is needed), and takes a queued job out of the queue; a running job ends at its pass. A photograph that lands after the cancel is still done. The button asks once inline ("Cancel the 8 photos not done yet?"), no browser dialog. There is no undo: a cancelled photograph is uploaded again in a new batch.

**D170 amendment (2026-11-14, limit hold ends early).** A limit hold was a clock: set to the reset time known when the seats ran out. When the owner reset a Codex seat by hand, the queue still waited for that time. Now the control service drops a limit hold as soon as Claude is signed in and one Codex seat is under 90% (the runner holds at 98%, so it does not flap), and Loupe clears `not_before` on jobs held for a limit once the server reports `idle` or `working`. The one-minute wait after a failed try has no `hold_reason` and is untouched.

---

### D171 — A click shows the next screen at once, and independent reads go out together (2026-11-16)

The owner: a click on Order QC, Fulfilment or another face took 1 to 2 seconds with nothing on screen, "a website of the 2000s". Measured before anything changed (PROGRESS, 2026-11-16): one Shopify order-list request costs about a second however short the list; the Order QC list made two of them and two database reads one after another (2.4 s); seven screens had no `loading.tsx`, so the old screen stayed up for the whole wait; the Apps links pointed at a bare host that answers with a redirect.

**Decided:**
- Every screen under the shell has a loading boundary. A new screen gets its `loading.tsx` with it (D59 said this for the first three and it was not kept up).
- Reads that do not depend on each other are started together (`Promise.allSettled`, so one failing read still shows its own message as before). The Order QC list: 2.4 s to 1.0 s.
- An order opened within 30 seconds of a club read reuses that read. The list still reads fresh on every load, so the usual path (back to the list, click the next order) sees clubs at most 30 seconds old, and a scan already accepted five minutes (D168). Cost of the rare miss: an order that joined a club in those seconds opens alone until the list is loaded again; its own checklist is still right.
- The Apps links carry the face's first screen, so a switch is one request, not a redirect and then a request.
- The Tracking and Restock counts are read only where their badges are shown (the listing face).

**Rejected for now, in the order they should be tried if it is still not fast enough:**
1. Keeping Shopify's order list in the server's memory for a few seconds with a refresh in the background (as a scan does since D133). It would take the list from about a second to almost nothing on a repeat visit. Not built: on Dispatch and Print slips a remembered list must be dropped after every push or print, or an order just shipped shows again; that needs its own care and its own proof.
2. Letting the browser load the other faces ahead of the click (Speculation Rules). Chrome only; the iPad would gain nothing.
3. Serving every screen on every host so a face switch is no page load at all. That undoes D136 (one address per face) and is the owner's call.

---

### D172 — A switch between faces happens inside the app; a full page load still goes to the screen's own address (2026-11-16)

The owner, after D171: make the switch between Loupe, Order QC, Fulfilment and Home "also very quick". Under D136 each face is its own host and the Apps links were plain links to the other hosts, so every switch was a full page load on another origin: new connection, the whole page built again, the app started again in the browser. The owner was shown two ways (switch inside the app; let Chrome preload the other three hosts) and chose the first, knowing its side effect.

**Decided (amends D136, does not remove it):**
- The Apps links are router links to each face's first screen (`/home`, `/console`, `/qc`, `/dispatch`). No page load, the loading screen of D171 on the click, the router's 30-second memory on the way back.
- `src/proxy.ts` serves another face's screen in place when the request comes from a page already open, and sets `x-face` to the face that owns the screen. A full page load (typed address, bookmark, reload) of a screen on another face's host is still answered with the 307 to its own host, exactly as D136 says.
- How the proxy tells the two apart: `Sec-Fetch-Mode` (`navigate` for a page load, anything else for a fetch), a `next-action` header, or a method other than GET. **Not Next's `rsc` header:** Next removes it before the proxy runs (found in the production build, where the first version redirected every router fetch). The page cannot set `Sec-Fetch-Mode`; a browser that does not send it gets the redirect and the router falls back to loading the page on its own host, which is the behaviour before this decision.
- The screen on show decides the face. `Sidebar` takes the face from the path (`owningFace(pathname)`), so the menu, the name, the Apps list and `<html data-face>` (the palette) follow a switch; the tab title follows because the root layout's metadata is resolved again with the new `x-face`.
- Consequence the owner accepted: after a switch the address bar keeps the host the page was opened on (`qc.qimati-eng.site/dispatch`) until the next full page load.
- The shell layout reads the Tracking and Restock counts on every face again (D171 had limited them to the listing face): the layout renders once per page load and the listing screens are now one click from any face.

**Which face a screen wears is presentation, not permission.** Every operator may open every face (D136), every API route already accepts all four origins (`isOwnOrigin`), and the session cookie is on the whole domain, so serving `/dispatch` on the QC host opens nothing that was closed.

**The one thing that was bound to an origin: browser uploads to R2.** The bucket's CORS rule allowed `https://loupe.qimati-eng.site` only (checked 2026-11-16 with a preflight: Loupe 204, the other three 403). Console, Enhance and Identify upload straight from the browser, and after a switch they can run on any of the four origins. So the bucket must allow all four **before** this is live; `scripts/configure-r2-cors.ts` now defaults to the four face origins, and the owner can make the same change in the Cloudflare dashboard as on 1 September. Showing images needs no CORS (plain `<img>`).

**Rejected:** preloading the other hosts with Speculation Rules (Chrome only, three extra page loads per page load, data minutes old on arrival); keeping Loupe out of the in-app switch to avoid the R2 change (the switch into Loupe would stay slow, and a rule with an exception is harder to keep right than a storage setting).

---

### D173 — Find: an order number shows its parcel photograph with the tracking number, a product code shows its raw photograph (2026-11-16)

The owner: buyers keep asking support for the raw photograph of a product, and for proof of their parcel. On 16 November the day's orders were fulfilled from photographs of the packed parcels (slip and courier sticker in one picture); the owner wants that picture, with the tracking number on top, when an order is searched. "Easy to use and fast": support has many chats open at once and must not wait. The owner saw a local draft, approved it, and chose: a screen inside Loupe, the packing desk uploads the day's photographs there, and nothing is fulfilled from them at first.

**Decided:**
- **One screen, one field** (`/find`, Loupe face). Digits are an order number (`8613`, `Qimati8613`, `#8613`); letters then digits are a product code (`RS514`). The answer follows the typing after a 140 ms pause. The screen fetches a route handler (`/api/find`) and cancels a request it no longer wants; server actions were not used because one waits for the one before it. Answers are remembered in the tab for a minute and shown again at once; the last eight look-ups are one tap away (kept in the browser only).
- **Order → parcel photograph with a strip on top:** the order number on the left, courier and tracking number on the right. **The tracking number is asked of Shopify at the look-up, never taken from the photograph** (a parcel can be booked again with another courier). Copy picture (or Enter) puts a 1600 px picture with the strip burnt in on the clipboard; if it is pressed before Shopify has answered, the copy waits for the answer (8 seconds at most). Also: copy tracking number, copy tracking link, open tracking; notes for a cancelled order, an order packed inside another order's parcel, a parcel holding several orders, several tracking numbers, no photograph.
- **Product code → raw photograph:** `find_raw_photos` walks product → its pictures → the delivery each came from → the phone photograph that delivery was rendered from (`intake_files.agent_source_photo_id`, D145/D170), or the stored original of an image the old in-app pipeline made. Copy picture and Download.
- **A buyer's address is on every parcel photograph, so:** an order's card is drawn only for the whole number typed (the one order matching the first digits is a row to pick, never a card Enter would copy); while the next answer is on its way the last list may stay on screen dimmed, the last card never; full photographs come from `/api/find/photo?kind=&id=` by row id to a signed-in operator with `Cache-Control: private` (a day), never by storage key, and a photograph that is not finished is not served.
- **Why a route of Loupe's own for the full photograph, not a signed storage link:** a signed link is a new address every time, so the browser would download the same photograph again on every look-up and could not draw it on a canvas for Copy picture. The small picture in lists still uses a signed link.
- **Parcel photographs come in on `/find/parcels`.** The browser shrinks each to 2576 px (under 1 MB) and makes a small picture, three uploads at a time. The same file name and size again is "already here". A try after a broken upload finishes the same row. A file over 15 MB is refused; one over 3.5 MB is not read and waits for a person.
- **Each photograph is read by Claude Haiku 5.5 (low effort) on the Home key** (`src/lib/find/reader.ts`): order number(s) on the slip, the PIN code in the address, the courier sticker. `judgeRead` then decides. A photograph is shown under an order without a person only when (1) the order number read is an order in Shopify, (2) the PIN code read is that order's PIN code, (3) if that order already has a tracking number, the sticker read is not clearly another number (more than two characters different), and (4) every further order named on the slip goes to the same PIN code. Anything else goes to **To check** with the reason and the reading as a suggestion; a person types the number, and each number typed must be a Shopify order. "Not a parcel" sets a photograph aside. Every reading, confirmation and setting aside writes an `events` row (`parcel_photo`).
- **Measured on the 45 real parcel photographs of 16 November** (numbers only, the photographs stayed on the Mac): Haiku 5.5 at low effort read 39 to 40 order numbers right, 1 to 2 wrong and 3 not at all, in about 2.5 seconds each. Opus 5.5, medium effort and 4096 px did no better: the limit is the small light "Order Qimati8558" under shiny tape, not the model. Both wrong readings failed the PIN code check. So about 41 of 45 file themselves and the rest take a person a few seconds each.
- **What leaves Loupe:** the parcel photograph goes to the Claude API, and it shows the buyer's name, address and phone number. The prompt asks for the three values only and tells the model not to report names, phones or addresses. The owner is told this in the hand-over.
- **Find writes nothing to Shopify.** `parcel_photos` stores no buyer text: order numbers, the sticker as read, who uploaded and who confirmed.
- **D144 amended:** "Loupe never calls an image or text model" becomes "never an image model"; the text-model calls are the Home assistant (D149) and this reader.

**Raw photographs exist only where the link exists.** A product listed before Loupe, or from a finished image uploaded by hand, has none, and Find says so ("Send the listing picture instead"). Of the 1,101 deliveries counted on 14 November, 708 had lost the link (D170's repair could not rebuild it). `scripts/backfill-raw-photo-links.ts` rebuilds what the enhancer's receipts allow (`loupe-push.json` names the phone file and the delivery): owner-run, dry by default, writes only where no link exists and exactly one photograph of the delivery's own batch has that file name. How many products have a raw photograph in production is not known yet; the dry run prints it.

**Rejected:** a separate portal (a second sign-in, a second copy of the storage keys); fulfilling the order from the photograph (the sticker is a model's reading and doubled a digit on 3 of 44; decode the barcode first); a bigger model (no gain, measured); showing a photograph on the order number alone (a misread digit is another buyer's order and address).

**Known limits, and what to do first if they bite:**
1. The reader misses the small order number under tape about one time in ten. Print the order number larger on the slip (Print slips, D146); that is the cheap fix.
2. The sticker is read, not decoded. Decode the barcode before anything trusts it as a tracking number.
3. `find_parcels` reads the whole table (about 45 rows a day). Past roughly 200,000 rows give order numbers their own indexed table.
4. Parcel photographs are kept for good (about 30 MB a day). Add retention when storage matters.
5. Shopify lists only the last 60 days of orders to an app without `read_all_orders`; whether Loupe's app has it is not checked. If it does not, an older order shows its photograph with "Not in Shopify" and no tracking number.
6. A raw photograph stored as iPhone HEIC cannot be drawn by Chrome: the small picture stays, Copy picture says to use Download.

**Local twin:** its pretend world answers a parcel-reading request with a canned reading when `fakeworld/parcel-reads.json` lists one (otherwise 503, as for every Claude call), and `/find` is on its Loupe face. Its network guard had a fault that this work found and fixed: it changed the caller's connection options in place, so Node's connection pool lost track of every closed socket and, after 50, every storage read made by the server waited for ever. Loupe was never affected; only server-side storage reads in the twin.

---

### D174 — One Shopify token for the process, the sign-in check alongside a screen's reads, and a menu link that reads ahead on intent (2026-11-16)

The owner, with D171 and D172 live: make every tab load faster. Measured first, read-only against live data from the Mac (a throwaway script that calls each screen's own loader and logs every request it makes: host, table, start, duration; nothing written). What the browser downloads was checked too and is not the wait: script and style files are compressed, cached for a year and served from Cloudflare's edge (234 KB for the sign-in page), an empty page answers in 0.15 s.

**What the measurement showed**

| Screen | Before | After | Where the time was |
|---|---|---|---|
| Order QC list | 1.1 s | 0.6 s | token mint 0.44 s, then the two Shopify reads |
| Dispatch | 1.1 s | 0.5 s | token mint 0.44 s, then one Shopify read |
| Print slips | 1.7 s | 1.1 s | token mint 0.44 s, then one Shopify read of 0.85 to 1.3 s |
| Label search | 1.0 s | 0.45 s | token mint 0.44 s, then one Shopify read |
| Draft editor | 0.9 s | 0.5 s | sign-in check, then the draft, then the queue: three steps in a row |
| Console | 0.65 s | 0.5 s | sign-in check, then four database waves |
| Enhance | 0.25 s | 0.13 s | sign-in check, then two waves |
| Restock, Shortages | 0.2 s | 0.1 s | sign-in check, then one wave |

Before = sign-in check (0.09 to 0.14 s) plus the reads, one after the other, as the pages ran them. After = the same reads with the changes below. Add about 0.15 s of network for a click from Jaipur. These are the Mac's round trips; the server's own could not be timed (no login from here), and `/health`, which counts 29 tables at once, takes 0.35 to 0.47 s there.

**1. Every Shopify read minted its own access token.** `ShopifyTokenManager` caches the token and refreshes it early, but it lived inside each `ShopifyClient`, and all 36 call sites build a client per request. So every page view and every action did `POST /admin/oauth/access_token` (0.44 s) before its query, against an endpoint the same file calls rate-limited. `sharedTokenManager(config)` in `src/lib/shopify/token.ts` is now the default: one manager per store, app and secret for the process. A 401 on any client invalidates it for all. A client given its own `fetchImpl` (the tests) keeps its own manager.

**2. The sign-in check and the reads go out together.** Every page did `await requireOperator()` and only then started reading: one database round trip in front of every click. `requireOperatorWith(load, next?)` in `src/lib/auth/authorize.ts` checks the signed cookie first, with no network: without a good one it redirects and `load` never runs. With one, the `app_users` row check and `load` run side by side, and the row check's answer comes first whatever `load` returned or threw. D44 holds as written: the row is read on every request and a deactivated operator is redirected on that request and sees nothing. **What is new and accepted:** a person whose row was deactivated but whose cookie is still inside its 12 hours can make the server start a screen's reads (database selects, Shopify list queries of 3 to 68 cost points against a budget of 2,000 refilled at 100 a second). They answer to nobody. For that reason it is used only where the loader does nothing but read: Console, the draft editor, Enhance, Restock, Order QC, Shortages, Labels, Dispatch, Print slips, and the shell layout's two counts. **Home and Workflows keep the old order** (their loaders also write: probe results, stale runs). The QC order screen keeps it too (its reads take the operator). The draft editor now also reads its draft, queue, catalogue and publish blocks together instead of draft first; Print slips reads its orders and its printed batches together.

**3. A menu link reads its screen when a pointer or finger lands on it.** A link to a live screen prefetches only its loading frame, so the data is asked for at the click. `IntentLink` in `Sidebar.tsx` sets `prefetch` to `true` while the pointer is on the link or a finger is down, and back to the default when it leaves. In the local twin with the server held back 0.6 s: a click with no hover took 661 ms, a click after the hover's read had finished 14 to 28 ms, a click 200 ms into the hover 459 ms, a tap 90 ms after touch 563 ms. A pointer crossing three links at 30 ms each started one read. `unstable_dynamicOnHover` does the same inside Next but is missing from the `next/link` types, so the documented `prefetch` prop is used.
`staleTimes.static` goes from 180 to 30 with it: the router keeps a screen read in full ahead of the click for the `static` time, and at 180 a screen hovered and opened 40 s later was shown from the hover with no request (seen in the twin). At 30 the rule stays the one D59 set: nothing is older than half a minute when it appears.

**Left alone, on purpose**
- **Tracking (1.0 s) and Identify (0.3 s):** the clean-up branch removes both screens (D163). Their pages are untouched so that branch meets no edit to a file it deletes.
- **The Console's four database waves:** `claude/loupe-cleanup` rewrites `src/lib/console/queue.ts` and `images.ts`. Two of the waves are independent and can be merged there.
- **Print slips' Shopify read (0.85 to 1.3 s, one request for every open order with its lines):** the page needs all of it to mark HOLD, CLUB and PACK.

**If it is still slow, in this order:** (1) a short server memory of the open-order read with a refresh behind the response (D171 item 1), which now mostly helps Print slips and the Order QC list's club read; (2) the Console's waves, with the clean-up; (3) the distance between the server and the database, which costs one round trip per wave on every screen and is the owner's call.

---

### D175 — The Console's pictures come from Loupe's own route on main now (D165 lands ahead of the clean-up), and the phone photograph joins it (2026-11-18)

*Owner, 2026-11-18:* "When I click on images like the orig and the enhanced, it takes a long time to load full image."

The owner said the same on 1 November. The answer then was D165, built and reviewed on `claude/loupe-cleanup`, which has not been deployed. So the live site still did what D165 describes as the cause, and the `orig` chip (which the clean-up removes, D163, but main still has and the owner uses) did one thing more.

**Measured 2026-11-18, read-only, against the live bucket:**

| Picture | Stored file | What the big view downloaded | With the preview |
|---|---|---|---|
| A render (1254 x 1254 PNG), six newest | 1.5 to 2.4 MB | all of it, every time | 43 to 191 KB at the same 1254 px (12 to 36 times smaller) |
| A phone photograph, 1723 in all, every one a JPEG | mostly 0.15 to 0.3 MB (1200 x 1600); 41 are over 3 MB | all of it, after a server round trip | 60 to 190 KB; a 2 MB one becomes 121 KB |

Three things made every open slow, in this order:
1. **Nothing was ever kept by the browser.** Every picture was a presigned R2 link that is a different address on every read of the queue, so the second look at the same picture downloaded it again.
2. **The big view asked for the stored file**, about 2 MB of PNG for a render.
3. **`orig` waited for the server first**: a server action (sign-in check, two database reads one after the other, a signature) and only then the download, with a black viewer in between because it had no small picture to show.

From the owner's Mac the 2 MB download itself took about 0.3 s; on a slower line or a phone it is seconds. The fix does not depend on the line: 12 to 36 times fewer bytes on the first open, none on the next.

**Decided:**
- **D165 goes to main now, on its own**, as the six commits it was built from (`175871d`, `ba7ae98`, `b729acc`, `6207169`, `c14b02b`, `f521e17`), cherry-picked unchanged: the route `GET /api/images/<image_version id>?size=thumb|preview|full` behind the operator's session, the disk cache on the VPS (`IMAGE_CACHE_DIR`, 2 GB, 30 days), the 1280 px WebP preview rendered on first request, `Cache-Control: private, max-age=31536000, immutable` with an ETag, stable URLs in the Console's read model, the big view opening on the preview with **Full size** for the exact bytes, and the ten-minute queue refresh. D165's full text, its rejected alternatives and its amendments are on the clean-up branch and arrive with it; nothing here changes them. The rest of the clean-up (D163, D164, D166) stays where it is.
- **New: a phone photograph is served by the same route**, `?kind=phone`, by its own `agent_job_photos` row (only one whose upload finished). Same cache, same sizes; `thumb` is the stored thumbnail when the row has one. The cache file is still `<row id>.<size>`, so the sweep needs no change.
- **`orig` opens at once.** The Console's read model carries `phonePhotoId` (it replaces `hasPhonePhoto`), and the chip builds the three addresses itself: no server action, the stored thumbnail blurred while the preview arrives, the stored file behind Full size. `phonePhotoUrlAction` and `phonePhotoUrl()` are deleted.
- **Enhance's photo box uses it too.** The box is 96 px wide and used to wait for a server action and then download the whole phone photograph. It now shows the thumbnail directly; "Full photo" is the stable address of the stored file. `photoUrlAction` and `jobPhotoUrl()` are deleted.

**What a person sees:** the picture in the big view is the preview: the same 1254 px for a render, WebP instead of PNG. A phone photograph taller or wider than 1280 px is shown at 1280 until **Full size**.

**Not changed:** Restock and Identify still open presigned stored files in the same viewer (the viewer shows `url` directly when it is given no preview); Tracking still signs its thumbnails; the Enhance grid still signs its thumbnails once per opened batch. The owner named the Console's pictures; these are the next places if they feel slow.

**Server step (owner-run, after the push; the site works without it):** without the setting the cache lives in the service's temporary folder and is rebuilt after a restart of the machine.

```bash
mkdir -p /home/ubuntu/loupe/shared/image-cache
printf '%s\n' 'IMAGE_CACHE_DIR=/home/ubuntu/loupe/shared/image-cache' 'IMAGE_CACHE_MAX_MB=2048' 'IMAGE_CACHE_DAYS=30' >> ~/loupe/shared/.env
sudo systemctl restart loupe
```

**For the clean-up branch, when it is merged with main:** the six commits are already here, so they drop out; D163 there removes the `orig` chip, which the owner was using on 18 November. Ask before it goes.

### D176 — A Console delete of several photographs is one request (2026-11-19)

The owner deleted 20 photographs, reloaded, and they were back. Tiles leave the screen at the click (optimistic), but the browser sent one server action per photograph, and a browser sends server actions one after another, so the "four at a time" in the client never happened and a reload cancelled every delete not yet started. Same shape as D151 (Save draft): what one click means must reach the server in one request. `deleteUngroupedPhotosAction(ids)` carries the whole click; the four-at-a-time bound moved to the server; a refusal is reported per photograph and does not stop the rest. While the request runs, a queue re-read keeps those tiles hidden (the delete events themselves trigger a re-read), and the page asks before it is left. Not chosen: a background job table for deletes (a second queue to watch for what is a few seconds of work).

### D177 — Loupe labels each new product's design for the store search: Claude Opus once, written to `qimati.design_labels` (2026-11-19)

*Owner, 2026-11-19:* "Labelling system needs to be deployed in our loupe too so all the products go on website labelled, secondly labelling needs to be accurate." And: "Implement opus from new designs, leave the old ones which already happened."

The store's design search (the separate project `~/Desktop/Qimati/search`) finds products by labels Claude gave their photos: type, motifs, colours, materials, metal colour, chain, features. Its `scripts/label.py` labelled the whole catalogue once (Haiku 5.5, 11 Nov). New products must arrive labelled, by Opus 5.5; products labelled before stay as they are.

**Decided:**
- **Where:** `labelDraftDesign(draftId)` (`src/lib/design-tags/server.ts`) runs after a draft reaches Shopify, from two places only: the success branch of `pushDraftToShopifyInBackground` (Save draft, and the agent's picture replacement, D158), not awaited; and `publishDraftAction`, through `after(() => { void labelDraftDesign(draftId) })`. The promise is deliberately not handed to `after()`: Next waits for what `after()` was given before a SIGTERM lets the process exit (`next start` closes the listener, then awaits `createInternalWaitUntil`'s awaiter), so a deploy's restart would hold the old process, no longer listening, for up to an Opus call or systemd's 90 s, and every face would answer 502 meanwhile. It is never part of either: it never throws, never touches `product_drafts` (no `error`, no `mark_draft_failed`), and its outcome is an `events` row, `draft.design_labelled` (model, kind, fingerprint, tokens, US$) or `draft.design_label_failed` (the message). A Shopify push or publish is identical with or without it.
- **What:** the product's title, options and current `qimati.design_labels` are read from Shopify in one query; the first four photos in publish order, one at a time, as the 1280 px WebP preview the picture route serves (D175's disk cache under the same `<version id>.preview` name, filled from R2 on a miss); one Opus 5.5 call at effort `high`; the answer is cleaned; one `metafieldsSet` writes `qimati.design_labels` (type `json`): `{ "v": 1, "model", "at", "images": <fingerprint>, "labels": { "kind", ...label.py's row without id and handle } }`.
- **Never through `productSet`, never as tags, never by re-pushing the product.** `productSet` input carries no metafields (D91), so a later Save draft or Publish leaves the labels alone (proved on the twin); tags are declarative and drive collections; a re-push resends stock (it has overwritten live stock before).
- **The same request as label.py**, so a row from Loupe and a row from the search project are interchangeable: `src/lib/design-tags/labeller.ts` ports `system_prompt`, `schema`, `product_text`, `kind_of`, `types_for` and `clean`, with the system prompt cached and the json_schema output. `tests/design-tags.test.ts` holds the port to strings label.py itself produced (`tests/fixtures/design-tags-label-py.json`). Differences on purpose: photos as WebP previews instead of Shopify CDN addresses (Claude sees about the same pixels), one retry instead of five, 180 s per try as label.py.
- **The vocabulary is a generated copy:** `src/lib/design-tags/vocabulary.ts` holds GUIDE, the kinds' title patterns, every label with its definition and which kinds a type belongs to; `node scripts/design-tags-sync.mjs <search>/config/taxonomy.json <search>/scripts/label.py` rewrites it and the parity fixture. The customers' search words and misspellings stay in the search project (this repository is public).
- **The kind** comes from the category's SKU prefix (NK necklace, ER earrings, BK kada, CB chain-bracelet, RS ring, AK anklet, NP nose-pin, WH watch, HC hand-chain, HJ/HA hair, WC waist-chain). INJ is the taxonomy's `mixed` kind (any piece, decided from the photos), which its titles also reach; a men's jewellery title reaches `mixed` through the title. A prefix made later in the console falls back to label.py's `kind_of(title)`.
- **Never twice for the same photos, no migration:** the fingerprint is a SHA-256 of the image version ids sent (in order), the SKU prefix and the vocabulary's version. Before calling Claude the stored value's fingerprint is compared; equal means stop, with no event. In the process, a draft already being labelled is not labelled beside itself: a second call waits and runs once after it (then finds the fingerprint equal), and at most two labellings run at once (`src/lib/design-tags/queue.ts`; ponytail: lost on restart, and the search project's labeller picks up any product left without the metafield).
- **Key:** the Home key, `HOME_CLAUDE_API_KEY` with `HOME_CLAUDE_WORKSPACE_ID` (D149, as Find's reader, D173). `DESIGN_LABELS=off` turns the step off; unset or anything else is on. A missing key also turns it off (no work, no event, one console warning per process); the key is read before any photograph is fetched.
- **D150 answered:** D150 rejected Loupe calling the Claude API at publish time for *alt text*, because the enhancer already has the picture and the copy rules. Design labels are different: they need the grouped product (which photos are one product), its category and its options, and those exist only once an operator has grouped the photos and saved them in Loupe; the enhancer sees one photograph before any of that. D144's "never an image model" stands: this is a text answer about photos.

**Measured 2026-11-19:** one real call through this code on a live product's two photos (Necklace 1415): 3.1 s, 4,293 input + 6,216 cache-write + 204 output tokens, US$ 0.052 (about US$ 0.02 once the system prompt is cached, label.py's Opus sample averaged US$ 0.019 a product). The labels equalled label.py's earlier Opus row for the same product except one judgement (`styles: minimal` there, none here). About 300 new products a month: about US$ 6 to 15.

**Rejected:** a migration with a labels table (Shopify is where the search reads products, and the fingerprint lives with the labels); tags (they drive collections); writing through `productSet` (declarative: it would delete metafields Loupe does not send); a re-push to carry the labels (stock); a queue table with leases (a lost labelling costs nothing: the search project's own run catches it); relabelling old products (the owner's word).

**Known limits:**
1. The fingerprint does not include the title or options: a colour added after the first labelling does not relabel. Add the option values to the fingerprint if that happens.
2. A failure (Claude down, a refusal, a cut-off answer) is a `draft.design_label_failed` event with one retry at most inside the call; nothing is stored, so the draft's next Save draft or Publish tries again, and the search project's run catches the rest.
3. The search project must read `qimati.design_labels` and skip products that carry it, or it labels them a second time. Its `scripts/snapshot.py` reads the metafield since 2026-11-19 (read in its source, not run from here).
4. No metafield definition is created; the Admin API reads the value without one. Storefront/Liquid access would need a definition.
5. A write that keeps failing after Claude answered (for example a metafield definition of another type created later) pays for an Opus call on every Save draft and Publish of that product: nothing remembers the answer. The `draft.design_label_failed` events show it.
6. The R2 read and the Shopify calls have no timeout of their own; a hung socket holds one of the two slots until a restart.

### D178 — A photograph that is in no product now can be deleted, even if its old product reached Shopify (2026-11-20)

*Owner, 2026-11-20: "No matter what I do first 13 images in pending is not going away." Supersedes the last refusal in D74.*

A read of the live records showed all 13 had once been part of a listed product (ER1001, ER1058 to ER1061, ER1077, ER1079, ER1080, WH093) and had been taken out of it; `prepare_console_photo_delete` refused them forever because their old draft carried `shopify_first_sent_at`. D74's reason was that deletion after Shopify is a Shopify catalogue operation. That holds for a photograph still in the product. One that has left it is only clutter in Pending, and nothing in Loupe could remove it. Shopify serves its own copy of every picture it was sent, so removing Loupe's copy changes nothing on the store. What is lost is that photograph's `image_versions` rows (D62 kept them as the record of model and prompt); the `intake.discarded` event keeps the filename. Migration `20261120090000_console_delete_after_shopify.sql` drops that one check; a current draft member or a published row is still refused. This also corrects D176's entry: the photographs that "came back" for the owner included these 13 refusals, not only cancelled requests.

### D162 — The packing slip names the courier from the destination; DTDC when DTDC serves plainly, and never a guess (2026-10-29)

Each slip's mark strip carries the courier in the middle when the parcel leaves the DTDC default: **TIRUPATI** for every Gujarat parcel (state GJ or a 36 to 39 pin, no check); **DELHIVERY** when DTDC's pincode checker does not serve the destination, or flags it as a special destination or remote area, and Delhivery's pin-code API serves it (Delhivery serves those better, owner); **SPEED POST** when neither serves it; nothing when DTDC serves it plainly, or flags it but Delhivery does not serve it, and nothing on a slip that still asks for its address. Delhivery is named because those orders are kept on a list (owner). The owner's words (2026-10-29): parcels DTDC can carry are not to go by Delhivery casually, and the check must be fail-proof. So nothing is inferred: a "not served" or a flag from DTDC is asked twice and must agree, an unexpected or missing answer prints **CHECK COURIER** and names the order on the document, only "DTDC serves" is remembered (a day, in process), and every pin that does not go by DTDC is written into the print event with both checkers' words. The verdict is stored on the printed row, so a reprint says what was printed. **Rejected — the Dispatch carrier list** (`DTDC`, `India Post`, `Tirupati Courier`, from tracking numbers): a different question, what a parcel went by, not what it should go by. **Rejected — a pincode table**: a day's in-process memory of DTDC answers is enough at a few dozen pins a day; a table if the first print after a restart feels slow. **Amended 2026-11-25 — the Delhivery customer list:** the owner named a customer whose every order goes by Delhivery. A phone number listed in `DELHIVERY_PHONES` (server env, comma-separated, never in the code since it is customer data) prints DELHIVERY on every slip of an order carrying that number (order, shipping, billing, customer account or note), whatever the destination, Gujarat included, with no pincode check; a Need Address slip still carries no courier.

### D179 — The Enhance uploader leaves the screen: one decode in a worker, a route instead of Server Actions, and the batch sends itself only when every photograph is up (2026-11-25)

*Owner, 2026-11-25, after a 64-photograph pick stopped at 26: the batch should go to Claude by itself once uploading ends, but only when every photograph is up ("how would we track which went, which failed"); uploads stop when he leaves the page; uploading is slow; 60 at once do not go; the page lags and tears while scrolling.*

What the records showed (batch `2026-11-25 11.53`): 26 photographs of about 2 MB landed, then every later one failed within a second at about 4.7 MB, its original size. The phone could no longer open the files: the shrink fell back to the original and the PUT failed too. Batch `2026-11-24 18.17` stopped the same way at 22. The server, R2 and the runner were healthy.

1. **The uploader is a module (`src/components/enhance/uploader.ts`), not screen state.** It keeps uploading while the operator is in any other section of the same face; the screen only draws it (`useSyncExternalStore`). A reload or a closed tab still stops it, so the browser asks first (`beforeunload`), and the screen is kept awake while it runs (Wake Lock, where the browser has it).
2. **`POST /api/enhance/upload`, not Server Actions,** for create / begin / finish / send / names. Next sends a page's actions one at a time and ties them to the open screen. Same functions, same result shape, the operator's session, `isOwnOrigin`, JSON only.
3. **One decode, in a worker** (`preparePhoto` in `shrink-photo.ts`): the upload file and a 320 px thumbnail from one bitmap. The tile shows that thumbnail, never the full file (sixty full-size previews were the memory). The worker is text handed to a blob URL, so no bundler knows about it; without `OffscreenCanvas` the page does the work as before. Measured in Chrome 158 on the Mac with 4,000 x 3,000 photographs of 4.1 MB: a canvas encode takes 0.1 s in a worker and 1.1 s on a page that draws nothing (two encodes a photograph), so 60 photographs with the screen left took 122 s on the page and 9.4 s in the worker, byte-identical output.
4. **Four uploads side by side** (was three), the thumbnail PUT beside the photograph's, progress in steps of ten, tiles memoised.
5. **The batch sends itself** when every photograph picked is in storage (`uploadVerdict`). A failed one gets two more tries by itself, and again when the page comes back to the front or the network returns. If it still fails, **nothing is sent**: the notice says how many and why, with "Retry N failed photos" and, as the operator's own choice, "Send without them".
6. **A batch picked up again knows its filenames** (`names`): picking the same sixty again uploads only the missing ones, then sends. A pick waits for that list.

Not done, on purpose: no change to the 4,096 px / 0.9 upload size (the enhancer's detail; halving the bytes is the next lever on speed and is the owner's call); no upload while the browser itself is closed or the phone is locked (a web page cannot promise that); Find's parcel upload still prepares on the page.

### D180 — The packing slip carries the order as a barcode; scanning it on any Order QC screen opens that order (2026-11-26)

*Owner, 2026-11-26: the QC desk should scan a barcode on the print slip with the gun to open the order, finish QC, then scan the next slip, "instead of having to go back, type the order then go to order".*

1. **The barcode is the order's own name** (`Qimati8796`) in Code 128, 0.33 mm a bar, 10 mm tall, above "Order Qimati8796" on every slip, reprints included (`orderBarcode` in `src/lib/slips/render.ts`, the `bwip-js` already used for labels). No new identifier, nothing stored: the slip of a typed order and of a scanned one are the same order. Code 128 and not a QR so that nobody takes it for a pouch code.
2. **A scan of that shape is an order, anything else a pouch** (`orderScan` in `src/lib/qc/order-scan.ts`: `qimati` + 3 to 8 digits, any case, optional `#`). No product barcode or SKU has that shape.
3. **Every QC screen answers it.** The order screen and the club screen send it to `/qc?q=<name>` from the scan field (after pouches still being sent, so none is lost); a slip of the order or club already open only says so. The list pulls stray keystrokes into its search field, as the order screens do.
4. **The list opens the order by itself** when the search has that shape and Shopify returns exactly that one open order: one Shopify read, then the redirect (the clubs and past checks are not read for it). Anything else (fulfilled, cancelled, unknown) shows the list as before, which says nothing was found. The same holds for the name typed by hand.
5. `fmtWhen` moved to `plan.ts` so that the Print slips screen (a browser component) no longer imports the slip renderer and its barcode library.

Not done, on purpose: the unfinished order is not blocked when the next slip is scanned (counts are saved per scan; the list shows it as In progress); a screen whose scan field is locked (recount needed, an order that cannot be checked, an unconfirmed request) does not take a slip scan, the operator goes back once; slips printed before this have no barcode.


### D181 — One order's slip can be printed again; a Need Address slip picks up the address and its courier (2026-11-26)

*Owner, 2026-11-26: order Qimati9058 was made by hand without an address, marked paid at 13:55 and printed by Loupe at 13:57 as Need Address; the address came at 14:04. "Print it and solve the issue."*

1. **Print slips has "Reprint one order"** (order number, beside Printed batches): `GET /api/slips/order/<number>` renders that one slip fresh from Shopify. Until now only a whole batch could be reprinted.
2. **A slip printed as Need Address is brought up to date on that reprint** (`reprintOne` in `src/lib/slips/print.ts`): when the order has an address by now, the Need Address word goes, the courier is settled by the same rules as a first print (`setCouriers`, taken out of `printSlips`: Delhivery list, Gujarat, pincode check), and the stored strip is updated, so every later reprint, the batch reprint included, says the same. Any other slip prints exactly as stored (D162: a reprint says what was printed).
3. **Nothing else moves**: no new batch, no second In progress mark in Shopify, the mark (PACK, CLUB, HOLD) stays as first printed. The reprint is written to the batch's audit record as `slips.reprinted_one`.
4. **Not built:** printing the corrected slip by itself when an address arrives. The packer asks for it by order number.

### D182 — Parcel photos can come in over WhatsApp: a TRACKING window, read by Claude Code on the Canada server (2026-12-01)

*Owner, 2026-12-01: "TRACKING and END like how we did for PRINT and END ... send it to canada server for our loupe's find section and for Canada claude to check if all orders are fulfilled ... I do not want API or some low model doing it ... Fable 5.2 medium only."*

1. **The bot is the uploader.** A staff number types TRACKING on the Qimati bot, sends the parcel photos, types END. The bot posts each photo to `POST /api/find/window` (bearer `QC_BOT_SECRET`, the secret it already holds) and END to the same door. A photo lands in `parcel_photos` as `review` with the problem "Waiting for Claude to read it." and its `window_id`, so a reader that never runs still leaves every photo under To check for a person.
2. **The reader is Claude Code on the Canada server, not the API.** `deploy/agent-runner/parcel-runner.py` (timer, once a minute) claims a finished window on `POST /api/agent/parcels` (bearer `AGENT_SECRET`), runs `claude -p --model claude-fable-5-2 --effort medium` on ten photos at a time with one tool (Read, the window folder only), and posts each reading. A session whose `modelUsage` does not name that model is thrown away. The Haiku reader of `/find/parcels` (D173) is untouched.
3. **A reading is still checked, never trusted**: `fileWindowReading` runs the same `judgeRead` as D173 (order exists in Shopify, PIN code matches, sticker is not another order's).
4. **The report is built by code** (`windowReport`): each filed order is asked of Shopify (`orderLive`) and sorted into fulfilled with tracking, not fulfilled, fulfilled without tracking, cancelled, or no answer; photos for a person are counted with their reasons. Loupe posts it to the bot (`tracking-report` beside the D168 door, same `BOT_WEBHOOK_SECRET`), which sends it to the staff number. Loupe fulfils nothing and writes nothing to Shopify.
5. **A window is read 150 seconds after END** (the bot takes late photos for 120), or 62 minutes after it opened when nobody typed END. A claimed window that is not finished is offered again after 20 minutes; after six tries the sender is told that the photos wait for a person.
6. **Not built:** the reverse check (orders fulfilled today that have no photo); decoding the slip barcode (D180) instead of reading the printed number; a screen for past windows (the report text is kept in `parcel_windows.report`).


### D183 — A category can require a sub-category; Jaipur Bags, the first category that is not jewellery (2026-12-02)

*Owner, 2026-12-02: Jaipur Bags inside qimati.in like Indian Jewellery and Men's Jewellery, with sub-category chips (Totes, Pouches, Shoulder Bags, Duffles, Sets of 3, Hair Tool Bags), each its own page; "in Loupe the sub-category is mandatory when Jaipur Bags is chosen".*

1. **`category_subcategories`** (name = the chip, `title_label` = the title ending and the SEO noun, `shopify_tag` unique, `sort_order`, `active`; RLS on, no policy). `product_drafts.subcategory_id` has a composite key to `(category_id, id)`, so a draft can only carry a sub-category of its own category; NULL is not checked, so nothing existing changed.
2. **Required wherever a product leaves Loupe.** `subcategory_missing` in `validateDraftForPublish` (Publish, the editor's server blocks), `assertDraftPushable` before Save draft reserves a SKU and before the background push, mirrored in the editor's local blocks, and `reserve_draft_identity` refuses as the backstop. Reason: `productSet` replaces every tag on each push, so the tag the sub-category's collection reads can only come from Loupe; a product without it is silently in no sub-category page. A blocked Save draft keeps the typing (local save) and reserves nothing, so the handle is never frozen without the sub-category's word in it.
3. **The editor:** chips right under the category picker, never collapsed; a chip fills the title ending `(<title_label>)` unless the operator typed their own. Changing the category clears the sub-category, the chip's title ending and the old category's default material, and fills the new one's (`categories.default_material`), so a necklace after a bag does not keep "250 GSM cotton, quilted" and a bag does not keep a sticky 316L.
4. **Not jewellery:** nullable `categories.product_type` (NULL writes Jewellery) and `categories.default_description` (the material as the first bullet, then the category's lines; no jewellery bullet, no magnet line). The SEO title of a product with a sub-category is `Wholesale <title_label> — <category> <n> | Qimati`, the material moving to the meta description: a free-text material does not read inside a title and a bag gets no finish claim. JBG maps to the store search's `bag` kind.
5. **Rollout without an outage:** `save_product_draft` gained `p_subcategory_id DEFAULT NULL` (the 15-argument version is dropped: PostgREST cannot choose between two candidates for the old app's named arguments). NULL keeps the saved sub-category while the category is unchanged and clears it when the category changes, so the app deployed before the schema keeps saving. No category has sub-categories until its data is created.
6. **Data apart from schema:** `scripts/jaipur-bags-category.sql` (create_console_category + the three new columns + six sub-categories) ran on the twin only. JBG, the six tags, the taxonomy id (`aa-5-4`, not verified), product type `Bags`, the description lines and the default material are working choices for the owner to confirm.
7. **Not changed:** one taxonomy category per category (bags span handbags, cosmetic and duffel bags), every product goes to every sales channel, NEWEST on every product, the stock re-push on Save draft, the enhance runner's title prefixes and the agent suggestion's three materials.

### D184 — A DTDC parcel is booked when its slip prints, and the slip carries the tracking number (2026-12-02)

The owner, after the first API booking (Qimati9453, X1011849275): "print all orders with their tracking IDs except those which are non serviceable"; when a customer orders again the old order's tracking is cancelled and the new order's applies; an address or pincode change must reach the tracking.

1. **Where:** inside the Print slips click (and so the auto print), after the rows are stored and before Shopify is marked: `bookTracking` in `src/lib/slips/print.ts`. Booking after the insert means a click that lost the race books nothing. Only a slip whose courier check said DTDC, whose mark is PACK or CLUB and which is not asking for its address is booked; Delhivery, Tirupati, India Post, CHECK COURIER, HOLD and Need Address slips print as before.
2. **Club:** the customer's newest order carries the parcel. Among club orders printed together only the newest is booked; a live number on an older order of the customer (read from its stored strip) is cancelled at DTDC first and kept on that strip under `cancelled`. A cancel DTDC refuses is reported by order and number and the new order is booked all the same: two live numbers a person can cancel beat a parcel with none.
3. **Address change:** DTDC has no edit we have proven, so the number is replaced. `strip.tracking.addressKey` is what the number was booked for; Reprint one order (D181) compares it with the order as it stands, cancels the old number, re-runs the courier check for the new pincode and books again when DTDC still carries it. If the cancel is refused the old number stays on the slip and nothing new is booked.
4. **Storage:** the number lives in the slip row's `strip` JSON (`tracking: { number, addressKey, cancelled?, error? }`), so every reprint shows what was booked and no migration is needed. The numbers booked on a click are also in the `slips.printed` event.
5. **Failure is never silent and never stops a print:** a refused booking leaves the slip without a number and the document names the order; the packer uses a sticker from the roll, and Reprint one order tries the booking again.
6. **Weight and box are guessed from the piece count** (100 g + 25 g a piece, at least 250 g; three box sizes): nothing is weighed at the slip printer and DTDC weighs at the counter.
7. **Not changed:** Shopify fulfilment (Dispatch, the tracking window) still writes the number to the order; a slip printed HOLD and released later is not booked by Loupe; slips printed before D184 are never booked on reprint. `DTDC_API_KEY`, `DTDC_CUSTOMER_CODE`, `DTDC_SERVICE_TYPE`, `DTDC_SENDER_PHONE` in the server env; any one empty turns booking off.
8. **Courier rule changed the same evening (owner, 2026-12-02), replacing D162's special-destination rule:** every parcel DTDC serves goes by DTDC and carries its number, special destinations and remote areas included (`chooseCarrier`); Delhivery is asked only for a pin DTDC does not serve, then India Post. Gujarat stays Tirupati even where DTDC serves. A parcel DTDC *refuses to book* ("DTDC did not book…") is treated as not DTDC's: Delhivery when it serves the pincode, India Post when not, CHECK COURIER when Delhivery cannot be asked (`courierAfterRefusal`); a booking that failed because DTDC did not answer stays DTDC and Reprint one order tries again. The owner's Delhivery customer list (`DELHIVERY_PHONES`) is unchanged.
9. **Delhi, Delhi NCR and Rajasthan are booked as `GROUND EXPRESS`, the D-series numbers (owner, 2026-12-02):** `near()` in `dtdc.ts` is state DL or RJ, or a pin starting 110, 121, 122, 201 or 30 to 34; everything else stays the account default (`DTDC_SERVICE_TYPE`, PRIORITY, the X series). The name was found by dummy bookings the owner allowed: the names on DTDC's own pincode list (B2C SMART EXPRESS, GROUND_EXPRESS, …) are refused on this account, `GROUND EXPRESS` with a space returned D1017550053, `EXPRESS` a W number. A near parcel `GROUND EXPRESS` refuses is booked by the default service instead. Shopify history since 1 Nov shows Noida, Gurugram and Faridabad parcels went out on X stickers; the owner's word puts them on D. **Cancel is proven** the same evening (both dummies cancelled), with one catch: a cancel in the first minutes after booking is refused as `BOOKING_NOT_SYNCED`, which `readCancel` reports like any refusal.


### D185 — Jaipur Bags: the print is picked where jewellery picks its metal, and each sub-category has its own standard description (2026-12-03)

*Owner, 2026-12-03: "Make a general template of description like Qimati for every sub category in Jaipur Bags, and under each category like the material point, one point needs to be interchangeable which is instead of 316L, 304 and Brass, we would keep Block Print, Screen Print, Digital Print."*

1. **A category's own choice list replaces the three metals:** `categories.material_choices text[]` and `material_label` (NULL = jewellery: the `materials` chips and the free custom field). Jaipur Bags: Block Print, Screen Print, Digital Print, label "Print". Its `default_material` stays '250 GSM cotton, quilted' (review 2026-12-03) for the app before D185; the D185 app ignores a default once choices exist, so the print is never prefilled. The pick is stored where a custom material already is (`product_drafts.custom_material`), so `save_product_draft` and `reserve_draft_identity` are unchanged and the deployed app keeps saving through the migration.
2. **Required on Draft and on Publish.** `choiceBlock` (validate.ts, also the editor's local blocks) reports `material_missing` "No print. Pick …" when the material is not exactly one of the list: no pick, a metal, a typed material, or a 2 Dec draft's "250 GSM cotton, quilted". It runs in `validateDraftForPublish` and, unlike a jewellery metal (D60 lets a Shopify DRAFT go without one), in `assertDraftPushable`, so a bag without its print reserves no SKU and reaches no Shopify draft. App level only, like the jewellery material: the database does not check it.
3. **Per-sub-category text:** `category_subcategories.default_description` (NULL falls back to the category's, D183). Every `{print}` in a line becomes the plain choice name, so a text may say "Print: {print}"; a text without the token gets the print first (D183's order); while nothing is picked a line holding the token is left out, and so is any line that would still hold it after filling (the operator's own text included): the token never reaches Shopify. A typed description that names another choice than the one picked is blocked like a metal conflict (`material_conflict`, server side, as for the metals). The operator's own description still replaces the whole text and survives chip and print changes. The editor's preview follows the chip and the print.
4. **What goes to Shopify for a bag:** description from the sub-category text; tags unchanged (`JBG`, the sub-category tag, `NEWEST`; a print is never a tag, no new tags; **superseded by D187: the print is a tag**); **`custom.material` is not written (cleared)**: it feeds the product page's Specifications row and the schema.org `material`, where "Block Print" would be false, and the fabric differs by sub-category (quilted cotton, canvas) so no one category value is true either; it also keeps the D122 material workflow from listing every bag as "needs a human". SEO: `Wholesale Block Print Tote Bag — Jaipur Bags 001 | Qimati` and `Wholesale block print tote bag. Design 001. Minimum order ₹1,000, prepaid.` (the print reads as part of the name; D183's "in <material>" stays for a free-text material). Design labels (D177) read only photographs, title and options: unchanged.
5. **Category switch (reviewer's D183 finding):** the material stays when the new category can take it: one of its choices; for a category without a list, anything but the old category's own default or choice, and not a picked metal when the new category has a default (D183: a bag never keeps a remembered 316L). A default fills an empty field and replaces a picked metal, never typed text. So a metal or a typed material is cleared on the way to Jaipur Bags, a print or the cotton default is cleared on the way to a necklace, the batch's sticky print stays for the next bag. The locked-draft category change (D101, `changeDraftCategoryAction`) clears `custom_material` the same way when it is the old category's default or one of its choices.
6. **Jewellery unchanged:** 216-row matrix (12 categories × 6 materials × 3 overrides: description HTML, SEO, tags) byte-identical before and after; a necklace published on the twin before the change (NK976) and after it (NK977) read back identical from the pretend store apart from the number.
7. **Rollout order: schema first, then app and data in either order.** The new app selects the three new columns, so it needs the schema first (without it the console's catalogue read fails). With the cotton default kept, the data is safe under the older app (it ignores the choices and the sub-category texts and still fills cotton for a bag). The new app without the data behaves as D183 except that a typed material is no longer overwritten by the cotton default. (The first draft of this point said "exactly as D183" and set the default to NULL; the review of 2026-12-03 found that a remembered 316L then survived the switch to Jaipur Bags, fixed in point 5.)
8. **Wording and the re-cut (owner, 2026-12-03):** six chips in one `jbg_chips` table in the script (Pouch Sets of 3 `JBG-Set-of-3`, Cosmetic Pouches `JBG-Pouch`, Coin Pouches `JBG-Coin-Pouch`, Frill Sling Bags `JBG-Frill-Sling`, Tote Bags `JBG-Tote`, Hair Tool Bags `JBG-Hair-Tool`); Shoulder Bags and Duffles retired (`active = false`, never deleted). Texts for Pouch Sets of 3, Coin Pouches and Tote Bags are the owner's; Cosmetic Pouches, Frill Sling Bags and Hair Tool Bags are placeholders that went live on his word ("set all the description, we will discuss and keep changing later"). The category's own text is only the fallback before a chip is picked and has no `{print}` line.

### D187 — A bag's print is a tag, the way a metal is on jewellery (2026-12-04)

The owner, the morning the bags opened: "put the tags on the live products of bags showing screen print, block print,
digital print", then "its like how in jewellery we show 316L 304". D185.4 had kept the print out of the tags on purpose.
Now `buildProductTags` writes the picked material when it is one of the category's `material_choices` (Jaipur Bags:
Block Print / Screen Print / Digital Print), after `NEWEST`, exactly where `304` / `316L` / `Brass` go. A free-typed
material that is not one of the choices is still never a tag, and a category without choices (jewellery) is unchanged
(`jewellery-output-unchanged` matrix still passes). Why in Loupe and not only by hand: `productSet` sends the whole tag
list on every Save draft and Publish, so a bag tagged by hand loses the tag the next time anyone saves it, and new bags
would come without one. The 37 bags live on 2026-12-04 were tagged by hand the same morning (SEO app `tagsAdd`,
`Qimati SEO/implementation/jaipur-bags-print-tags-2026-12-04/`); this keeps them and every later bag tagged.
Reconciliation (`expectedProduct`) still requires only the category tag and `NEWEST`, so the print tag never shows as drift.

### D188 — Demand: a gallery of what customers asked for on sold-out products, read from the account service (2026-12-04)

The owner, after the Jaipur Bags opening: sold-out bags get a "Want this?" button on qimati.in (number when not signed
in, quantity), and "a section in loupe where I can see in gallery view the demand on each product, just the product and
the quantity below each product". The requests live in the account service (`wants` table, its `POST /v1/wants`); Loupe
only reads them.

1. **Read, never stored.** `/demand` (Loupe face, sidebar "Demand" under Workspace) asks
   `GET ${ACCOUNT_WANTS_URL}/loupe/wants` with `Authorization: Bearer ${ACCOUNT_WANTS_SECRET}` on every page load
   (`cache: 'no-store'`, 8 s, `redirect: 'error'` so the bearer never follows a redirect), in `src/lib/demand/wants.ts`
   (`import 'server-only'`). No table, no copy in Supabase: the account service is the one record, so the page cannot
   disagree with it. The answer has no phone numbers by contract, and Loupe would not show one if it had.
2. **The answer is never trusted.** A row needs a non-empty string `product_id`, a non-empty `title` and a whole
   `quantity` of at least 1, else it is dropped and counted ("N more products … could not be read"); a repeated product
   keeps its first row; `image_url` is used only when it is https (Shopify's CDN, `width=400` added), else "No picture".
   A non-empty list of which no row can be read is a bad answer, not "No requests yet", so a changed shape on the
   service never looks like zero demand.
3. **Never a crash.** The reader returns `not_configured` (either variable empty, or a URL that is not https; plain
   http only for localhost), `unreachable` (network failure or the 8 s limit) or `bad_response` (non-200, not JSON, no
   `products` list) and the page explains each in operator words with the raw detail behind Details. The account
   service's two refusals are named in that detail: 401 = the secrets differ, 404 = `WANTS` off or its secret unset.
4. **Shown as sent:** the account service sorts (quantity, then latest request); Loupe keeps that order. Only the
   picture, "N wanted" and the title: the `people` and `last_at` fields are read past, as the owner asked for "just the
   product and the quantity".
5. **Not built:** marking a request done (rows stay `open` on the service), a link to the product or the store page,
   telling a customer the product is back. Env: `ACCOUNT_WANTS_URL` (base, e.g. `https://account.qimati-eng.site`) and
   `ACCOUNT_WANTS_SECRET` (= the service's `LOUPE_WANTS_SECRET`), server env only.

### D191 — Scan to fulfil: one scan of the slip's tracking barcode fulfils the parcel, found by the number Loupe booked (2026-12-07)

The owner approved Loupe's own scan at the fulfilment station on 7 Dec 2026 ("I do not want any mistakes arising in our
fulfilment process"); staff had fulfilled order by order in the Shopify app. The rules are section 7 of the order-flow
rules he finalised the same day. Spec: `docs/superpowers/specs/2026-12-07-scan-to-fulfil-design.md`.

1. **The number finds the order.** A scan is looked up in `slip_prints` by live number (`strip->tracking->>number`); the
   carrying order is that row's, the partners exactly the orders its `strip.with` recorded (each by its own slip row)
   plus the riders, slip rows whose `strip.ridesOn.number` is the scan (R3.3: a newer order joining a printed parcel,
   which `with` never names; `src/lib/dispatch/scan-slips.ts`). Nothing is guessed in. Only a live X-series number is fulfilled and the carrier comes from the number, never from
   `strip.carrier`; a D-series number on a slip is amber, nothing written ("Not fulfilled here. Send it as usual; its
   number goes in the hand list tomorrow."), because that parcel is meant to leave. A cancelled number stops and
   names the parcel the order now travels with. Two slips with one live number stop.
2. **One hold is lifted by the scan** (owner, R4.4 and R7.8, corrected 7 Dec evening after his first live scans; the
   first build stopped the parcel until staff lifted it, which was the lead's reading, not his rule). "Held" is
   `holdReason` from `src/lib/slips/plan.ts` applied to a fresh read (Shopify hold on any part, a hold word in the note,
   a hold tag, scheduled): one definition. A held carrying order stops. An older partner the slip recorded as held goes
   out with the parcel: the confirm sheet shows "Was on hold. Goes with this parcel." and counts it on the Send button;
   at the tap, once the carrying order is fulfilled, its Shopify hold is released (`fulfillmentOrderReleaseHold` on each
   held fulfilment, only its OTHER holds by id (`holdIds`, present in the pinned 2026-07 with `FulfillmentHold.id`), so
   a hold of another reason placed in the seconds before is never freed; `write_merchant_managed_fulfillment_orders`,
   which the app holds) and it is fulfilled although not In
   progress; one already lifted by staff goes the same way. It is never released or sent when it is no longer fully
   paid, at another address, archived, cancelled or carries its own number. Only a hold whose Shopify reason is OTHER,
   the one staff use, is released (lead, 7 Dec evening; all 23 holds on open orders that day were OTHER): one with any
   other reason (fraud risk, incorrect address, awaiting payment, out of stock, or a reason the read did not carry) is
   red, "take its items out of the parcel; ask the owner", checked in the plan and again on the order the tap sends.
   Accepted as built: a hold that is only a note word or a tag needs no release and the order goes; a Shopify hold added
   later to such an order cannot be told apart from the hold at print and is released with it when its reason is OTHER.
   A partner no longer fully paid is red, its items out (R7.7, R7.9: by R1.3 it counts as held, and it became so after
   its slip printed); a different address stays amber. This is the only hold Loupe lifts and the
   only exception to "fulfil only In progress", from the confirm tap only, and only when Shopify lists the
   create-fulfilment action. A partner held now but not at print is red ("take its items out"); a held partner newer than
   the carrying order is amber and does not stop it.
3. **Fresh reads decide, in one pure module** (`src/lib/dispatch/scan-plan.ts`): cancelled, archived, unpaid, fulfilled
   with another number, an address changed since booking (`tracking.error`, or D184 `addressKey` differing) stop the
   carrying order; `packedStatuses` is the one place the owner's pending rule for manually created orders will change.
   A partner at another address (same person = same name, address, pincode and phone) or no longer paid is amber.
   "Already fulfilled with this number" is checked before "archived", so a rescan of a sent parcel never reads as a stop.
4. **A number typed by hand is never pushed over.** If the carrying order or a partner has a number typed in the list
   below (an open row in another parcel), or the scanned number is typed against any other order, the scan stops:
   "Clear it there first, then scan again." The hand list itself
   is unchanged and keeps refusing anything not In progress (R7.12); `planPush` defaults to In progress.
5. **The Dispatch machinery, not a parallel path.** `pushRow` (the loop body of `pushParcel`, extracted) claims the row,
   sends `fulfillmentCreate` once through the single-attempt client and lets a re-read decide. The carrying order goes
   first (an already-fulfilled one too, so its row is settled); partners only once it is fulfilled. A row Loupe marked
   fulfilled is re-checked in Shopify before it counts. The parcel is the carrying order's own `dispatch_parcels` row for this
   number (`dispatch.staged` / `dispatch.grouped` with origin scan), and `markPushed` puts it in the 30-day history. At
   most one fulfilment per order per number rests on the unique open row, the claim, and `sendPlan` treating a
   fulfilment with this number as done. No schema change.
6. **Plain parcels go on the scan; anything else takes one tap**, which sends back every order's verdict; the server
   classifies again and refuses any difference. Every scan is in `events` (`dispatch.scanned` with its outcome for
   anything that sends nothing; `dispatch.pushed` / `dispatch.failed` with `origin: 'scan'` otherwise).
7. **No waiting at the table.** Scans go to `POST /api/dispatch/scan`, a route (server actions queue per page), taking
   the page's own origin and JSON only. Each scan is its own row at once and settles to green, amber or red with a word,
   a sound and a vibration. Row states (`scan-rows.ts`), behaviour (`useScanRows`) and markup (`ScanPanel`) are separate
   so the fulfilment screen design can restyle it.

Rejected: Loupe releasing a held partner's hold (built first, removed on the owner's word: staff lift holds by hand); a
partner guessed by customer match at scan time; a schema change; a modal confirm sheet (it blocked the next scan). Not
built: the fulfilment-mismatch check and alert (R6.3), Delhivery booking, the new club booking rule (R3.3), cancelling a
number when an order goes on hold (R4.1), the Dispatch day summary (R8).

### D194 — Delhivery booked at print: the adapter, its label on the slip and the wallet alert (2026-12-07)

Order-flow package D (design `docs/superpowers/specs/2026-12-07-order-flow-system-design.md` §2.2, §3 D). Owner's rules
R1.5 (Delhivery parcels booked when the slip prints, the slip carrying Delhivery's label content and barcode, as DTDC's
since D190), R1.10 (never a pickup) and R2.5 (wallet below Rs 1,000: the owner's bot and the two team numbers). First half
only: the adapter, the label block, the wallet route and the migration; wiring into `couriers/index.ts`, Dispatch's
`CARRIERS`, `detectCarrier` and the scan follows after packages B and A.

1. **The calls are the Mac's** (`delhivery_book.py`, `delhivery_mcp.py`, the `d1-mcp-mint` proxy), read never run, with
   answer shapes from the saved `delhivery-bookings` and Delhivery's public API pages: book `POST /api/cmu/create.json`
   (form `format=json&data=`, Express, `pickup_location: Qimati`, reference as `order`), label `GET /api/p/packing_slip?wbns=`
   as JSON, cancel `POST /api/p/edit {waybill, cancellation: "true"}`, track `GET /api/v1/packages/json/?waybill=` (50 a
   call) and `?ref_ids=` for `findByReference`, all with `DELHIVERY_API_KEY` as `Token`. `/fm/request/new/` is never called.
2. **Failures are classified for R2.1** (`CourierError.kind`): the wallet crash ("Prepaid client manifest charge … insufficient
   balance"), 401/403/500/503, no connection and a whole-request refusal (client not active, waybills used up) are
   `account`; only `serviceable: false` or a refusal naming the pin or the address is `order` (design 2.4 point 32),
   unless it names our side (pickup, return, seller, client, warehouse, origin) or the person (phone, mobile, name,
   email), which stays `account` (review rounds 1 and 2);
   our own data missing (no name or address, no ten-digit phone, no pincode) is `account` `OUR_DATA` (B's code) before any call
   and never moves courier (point 34); a timeout, a reset connection, HTTP 502 or 504 (point 33), an answer without JSON
   or a success without a waybill is `unknown`, and so is "Duplicate order
   id" (`REFERENCE_TAKEN`), which may be our own lost booking. **Default (confirmed by the lead, design 2.4 point 10):** any
   other package refusal is `account`, so an unknown reason waits in red with an alert instead of moving the parcel to India Post by itself.
3. **Delhivery refuses a second booking under one reference**, so an `unknown` can never become two parcels: the caller
   asks `findByReference`, which returns a waybill only while Delhivery reports it booked and not picked up (Manifested
   or Not Picked); a failed look-up throws rather than answering "not found". It makes no claim about cancellation:
   a cancelled booking keeps its reference (vault 8405) and reads "Not Picked" like a live one (vault 7234). Loupe books
   under its own references (`Qimati9801-L`, `-L2`, `-LB2`, `-LR1`), apart from the Mac's bare order names, and B
   decides what to adopt (lead, design 2.4 point 22). Delhivery's order id takes letters, digits and hyphens (Qimati's
   `-B`, `-C`, `-E` bookings; its documented samples run to 30 characters) and refuses only `& # % ; \`.
   Track words: seen in Qimati's reads Manifested, Not Picked, In Transit, Delivered; from Delhivery's lifecycle page
   Pending, Scheduled, Dispatched, Cancelled, RTO, DTO, Collected and the types RT, PU, CN (`trackedState`).
4. **The label** keeps only `sort_code`, `pt`, `weight` and `cd` from the packing slip; nothing about the customer is
   stored, the slip reads that from the order. `delhiveryLabelBlock` draws it in D190's boxes: receiver and big
   pincode, the waybill as Code 128 and in type, SORT, Pre-paid / Don't collect money (only when the label says prepaid),
   Express, pieces, weight, the return address, ship and invoice lines, and the D180 order barcode with the reference.
   Without a sort code `label()` throws and the block is `''`: the slip prints its plain header and the number stays.
5. **The wallet** is read through the Delhivery One MCP gateway: a client_credentials token, then `tools/call
   get-wallet-details` with the proxy's headers, SSE or JSON. The answer's fields were never recorded, so the balance is
   a number labelled balance and not threshold, minimum, limit, hold, alert or low, an available, current or wallet
   balance first (`ponytail`: pin it to the field after the first server read). `D1_*` in the server env (six values plus an optional `D1_USER_EMAIL`, both URLs on
   https) or `balance` is absent. `POST /api/cron/delhivery-wallet` (pg_cron `loupe-delhivery-wallet`, every 30 minutes
   08:30 to 17:00 IST) raises `wallet_low` keyed `wallet_low:<IST day>`, so one alert a day. Until package H is on the
   branch the route's alert is a server-log stand-in.
6. Review round 1 also: the state goes by name (Shopify's old and new Indian codes), as the Mac books; a cancel resolves
   only on "has been cancelled" for the same waybill or "already cancelled"; phone-like digit runs in Delhivery's words
   are masked before they become a reason (R9); one track call that finds nothing keeps the others.
   `dispatch_parcels.carrier` accepts `Delhivery` (`20261207160000_dispatch_delhivery.sql`, the check replaced, not
   dropped). `pickupToday()` answers null until a read of Delhivery's pickups is found (design risk 4).
7. **Wired (second half, on B's contracts at 3ff40f0 and A at 72c7dd4):** `couriers(env)` holds Delhivery whenever
   `DELHIVERY_API_KEY` is set, with the wallet read when the D1 settings are there, so numbers already booked are always
   cancelled, tracked and labelled. Only booking is switched: `canBook(courier, env)` is true for DTDC, and for Delhivery
   only when `DELHIVERY_BOOKING` is exactly `on` (lead, design 2.4 points 19 and 31: the key is on the server for the
   pin check already, so without the switch the deploy alone would start paid bookings). B asks it before every booking;
   off, new Delhivery slips print naming the courier with no number, as before. The wallet cron reads either way. Dispatch's `CARRIERS` gains `Delhivery` (sent to Shopify as company "Delhivery", as
   `fulfil_one.py` does); `detectCarrier` preselects exactly 14 digits as Delhivery for a typed number (all 130 of
   Qimati's waybills; Tirupati's are 12; design risk 16). The scan fulfils a number under the courier its slip recorded
   (`tracking.courier`, a row without it is DTDC), a Delhivery waybill of any length, and stops when that courier and a
   shape Loupe knows disagree (lead, design 2.4 point 26); its card names the courier. The wallet route raises
   `wallet_low` through H's `raiseAlert` (D198).
8. **Owner's steps for D:** the migration (`npm run db:push`) before the code deploys, because a hand-list or scan push
   with carrier Delhivery fails the old check (Delhivery numbers booked on the Mac and typed by hand too); the six `D1_*`
   values in `~/loupe/shared/.env` and `.env.railway`, then `sudo systemctl restart loupe`; `npm run cron:configure`;
   then, for the first booking, `DELHIVERY_BOOKING=on` in the same files and a restart, watching that first Delhivery
   slip against Delhivery's own label. To stop new Delhivery bookings, remove the line and restart; cancels of numbers
   already booked keep working.

Not proven without a live call: the packing slip JSON for this account (its fields and the weight unit), the wallet
answer's field, the token flow from the server, and whether `DELHIVERY_API_KEY` books.
### D197 — The 4:30 pm hold list: one stored list a day, printed once, ticked on paper (2026-12-07)

Order-flow rules R4.6 to R4.8, package G of `docs/superpowers/specs/2026-12-07-order-flow-system-design.md`.

1. **One list per day, fixed when first made.** From 16:31 IST (so an order placed at 16:30:59 is on it) the first of
   the 16:31 cron, the office PC's print or Dispatch's print makes it from fresh reads and stores it in `hold_lists`
   (unique shop and day, `on conflict do nothing`). Every later request reads the stored rows back: a second print the
   same day reprints, never re-makes. Before 16:31 the print is refused. No held orders: an empty list is stored, nothing
   prints, and the 16:31 cron says "Hold list: none today".
2. **Who is on it** (`src/lib/flow/hold-list.ts`, pure) comes from one read of every open Shopify order plus their slip
   rows: window = every order of the day's window held now by the one hold rule (`holdReason`); older = an order placed
   before the window, held now or no longer fully paid (R0: an order edited after print shows PARTIALLY_PAID), whose slip
   row's `held_at` (package B's column) falls since the window opened (16:31 IST the day before, less 15 minutes: E
   stamps `held_at` with its tick's start and writes it after, so a hold seen just before 16:31 could otherwise miss both
   days' lists; one inside the margin is on both), so a printed parcel is still in the office; unpaid = an order of the window not PAID or
   PARTIALLY_REFUNDED (owner's question 4, default yes). An older order held on an earlier day, or never printed, is not
   on it.
3. **R3.4 left out**: a held order whose number is in `heldWith` of a newer slip of the same person (R0, `personKey`) that
   carries a live number and is open, paid and not held. A held newer partner, a different-address group member, a
   carrying slip without a live number or itself held: listed. A listed order whose items sit in another parcel (R7.9)
   names it, "in 102's parcel: lift the hold or take it out" under the courier, and takes that parcel's courier: the
   order it rides on (`ridesOn`, read before `roll`), or a newer open CLUB slip whose paper said "bring from hold"
   (`heldWith`).
   **Brought (lead, design 2.4 point 24)**: a held order of any day that the CLUB slip of a newer order placed in
   today's window, open and not held, tells the desk to bring along (its `heldWith`, the packing-list group: the slip
   prints "→ 100 HOLD" whatever the address, so the person is not checked), where that parcel goes by
   D-series, Tirupati, India Post, International or a roll sticker, is listed in its own section, first, marked with the
   newer order. No scan stops a parcel without a number, so the sheet is the only check; for DTDC X and Delhivery the
   scan stops it and R3.4's exception stands. It counts in "N held" and in the 5:00 pm alert.
4. **Order**: sections brought, window, older, unpaid; in each, couriers without a number Loupe could cancel first (D tracking -
   DTDC, TIRUPATI, INDIA POST, INTERNATIONAL, then Roll sticker, which has none either), then DTDC, DELHIVERY, then Need
   Address, No slip, Courier not set; then by number. "CHECK COURIER" never appears.
5. **Paper** (`hold-list-render.ts`): the HOLD strip with the date and "N held", section headings with counts, a tick box,
   the order number at 32 px and the courier beside it, one closing line ("press Hold list checked in Dispatch"). No
   customer name, phone, address, note or reason. The stored `reason` is a fixed word for the screens; the hold rule's own
   text quotes the note, which can hold a phone number, so it is never stored.
6. **Print door**: `POST /api/slips/hold-list` from Loupe's own origin (a GET could be triggered from elsewhere and mark
   the list printed, which would stop the office PC printing it). The first print records `printed_at/by`, when the
   document is served: a print from Dispatch whose dialog is cancelled still counts, so the office PC will not print it
   again; the 17:00 alert then says when it was printed (not who: alert text drops email addresses, D198); the
   list keeps who in `printed_by`.
7. **Hold list checked** (`markHoldListCheckedAction(day)`): only a stored, printed list with orders; the first press is
   kept with who and when; a second answers "Already checked by …".
8. **Cron**: one route, `loupe-hold-list` (16:31) and `loupe-hold-list-check` (17:00). From 17:00 a list with orders and
   no check, or no list at all (it could not be made), raises `hold_list_unchecked`, saying whether it was printed.
   Alert keys `hold_list_none:<day>` and `hold_list_unchecked:<day>`. Until package H merges the route's alert is a
   logged stand-in (one line to swap for `raiseAlert`).
9. Events: `hold_list.made`, `hold_list.printed`, `hold_list.reprinted`, `hold_list.checked` (entity `hold_list`).

`holdListFor(day)` answers the stored list or null (the design's signature had no null: a list that was never made is
not guessed from today's orders). Not built yet: the Dispatch screens (package F).

10. **The office PC prints it by itself** (second half). The Print slips auto page asks `holdListDueToday()` on each
    read (after 16:31, list not made or made with orders and the PC's copy not out; never throws, reads nothing before
    16:31) and `useHoldListPrint` (`src/components/hold-list/`) posts `/api/slips/hold-list` with `auto=1` at most once
    per read and never while the page prints something else; a try that did not print is made on the next read. It
    waits a second first: the page's own auto print (B's unacknowledged batches, at any hour) starts in the same
    commit and sees the same idle stage, and two prints at once lose one frame; within the wait the page turns busy and
    the pending print is dropped until the page is idle again (otherwise the hold list could lose that race after
    claiming the PC's copy, and never be retried).
    Package B's files carry only the two calls. **One PC copy a day** (review of the second half): `auto_printed_at` is
    set only by the request that claims it, so a second tab or PC is answered "already printed", and the PC's "due" keys
    on it alone, so a Dispatch print (a phone whose dialog was cancelled) never stops the PC; a Dispatch print is at
    most an extra copy. `printed_at` stays "first sent to a printer anywhere", for Hold list checked and the 17:00 line
    ("Sent to the printer at 4:31 pm IST": served, not proven on paper). The PC switched on late still prints the same
    evening, until midnight; paper that goes out after 5:00 pm of its day says "PRINTED LATE" beside the date, and by
    then the 17:00 alert has gone. The next morning the PC does not print yesterday's list; Dispatch can post `day=` for
    an earlier day, printed only from its stored list (a list is never made for a past day). Not proven: a cancelled
    dialog cannot be seen from the page (kiosk printing shows none), and a PC copy whose answer is lost on the way is
    not retried; the 17:00 alert is the net, and Dispatch can print another copy.

### D198 — Order-flow alerts: a row first, then the owner's Telegram and the WhatsApp bot's door (2026-12-07)

Package H of the order-flow design (`docs/superpowers/specs/2026-12-07-order-flow-system-design.md` §2.8): the channels
for R2.1, R2.3, R2.5, R4.3, R4.8, R6.3 and R6.6 to R6.8. Every other package is handed `raiseAlert` as `deps.alert`.

1. **One module, one table.** `src/lib/flow/alerts.ts`: `raiseAlert(input: AlertInput)` inserts into `flow_alerts`
   under `(shop_domain, kind, key)` with `ignoreDuplicates` (a repeat is a no-op, answered `'already'`; one key under
   two kinds is two alerts, so `cancel_failed` and `picked_up_while_cancelling` on one number both go) and sends at once;
   `openAlerts(kinds)` and `resolveAlert` serve Dispatch's red lists. It never throws: `'failed'` means the row could not
   be stored (bad input or the database), and nothing was sent. Every attempt and every resolve writes `events`
   (`flow.alert_raised`, `flow.alert_attempt`, `flow.alert_resolved`, entity `flow_alert`).
2. **Bounded resends (hard rule 4).** The first try at once, then after 1, 2 and 5 minutes (`/api/cron/alerts`, pg_cron
   `loupe-alerts` every 5 minutes, so in practice at the next tick); after the fourth try what still waits is `failed`
   and shown. 408, 429, 5xx and no answer are tried again; any other refusal fails at once. Only the channels still
   waiting are tried again. `next_try_at` is also the lease of the attempt in flight; the cron's claim is a
   compare-and-set on `tries`, so two cron calls try an alert once, a sender that died is taken over when its lease
   passes, and a fourth try that died is failed without a fifth. Waits: 8 s for Telegram, 20 s for the door (lead). The
   lease is 5 minutes from each alert's own claim (the clock is read per alert), longer than a whole run at full waits (10 alerts × (8 + 20) s = 280 s), so a slow door never lets
   a second run take the same alert; the first try's lease is its 1-minute resend time.
3. **A channel not set up is off and says so** (`sent.<channel> = { state: 'off', note }`), the row is stored and shown,
   and an off channel is not tried later for that alert (turning a channel on does not send old alerts).
4. **Telegram (owner)**: `sendMessage` with `ALERT_TELEGRAM_BOT_TOKEN` to `ALERT_TELEGRAM_CHAT_ID`, `parse_mode: HTML`,
   the house note of `ceo-bot/fmt.mjs` (bold headline, `•` bullets, a bold label before "Label: rest", a bold Orders
   bullet), every piece of data escaped, cut on a line under Telegram's 4,096 characters. The token is only in the
   request URL: stored notes and logs use fixed sentences and Telegram's own description.
5. **WhatsApp (team, wallet)**: only `POST` to the bot's `loupe-alert` door (`BOT_ALERT_WEBHOOK_URL`, or beside
   `BOT_MISSING_WEBHOOK_URL` as `tracking-report` is), `Authorization: Bearer BOT_WEBHOOK_SECRET`, body exactly
   `{ list, text, key }`: the key is `<kind>:<the alert's key as stored>` (cleaned; at most 200 characters together,
   refused at raise rather than cut). The door remembers (list, key) and answers a repeat 200 `duplicate: true` without
   sending; the kind in it keeps two kinds on one list with the same key two messages, since Loupe's row is unique on
   (kind, key). `text` is the
   headline and lines joined with `; `, one line with no control character and no run of
   spaces, at most 400 characters (the door takes 500). Loupe never calls WhatsApp; the bot keeps the numbers and sends
   the approved template. The door's address is `BOT_ALERT_WEBHOOK_URL`, or the missing-pieces door's with
   `loupe-missing` replaced by `loupe-alert`. Its answers, as the lead fixed them: 200 sent (the count, and `failed: k`,
   go in the note) and 200 `held: true` (its limit of one message per list a minute; the next message names it) are
   delivered and never resent, held recorded as its own state so Dispatch shows it apart from sent; 200 `duplicate`
   is delivered too (an earlier try went, its answer was lost), state sent with a "Duplicate" note; 400 (its error in
   the note) and 403 (the secret) fail for good; 502, 503, no answer and a timeout are resent on the schedule above.
   Beyond the contract: any gateway answer (504, Cloudflare's 52x) and a 408 or 429 (the tunnel's, before the door) are
   resent like a timeout; a 500 (the door ran and
   broke, perhaps after sending) and a 404 (the door is not there) fail for good and are shown, never a duplicate.
6. **No customer data.** Callers write order numbers, tracking numbers and couriers only. As a backstop, the text, the
   key and a resolve note lose their control characters, then their whitespace runs (a non-breaking space too), then
   anything shaped like an Indian mobile number (10 digits from 6 to 9, with `+91`, `91` or `0`, spaces, dots or dashes
   allowed, not glued to a letter or digit) or an email, before the row is stored, so it reaches no channel, row, event
   or log. A refused input is logged without its key. Kept (tested): X and D numbers even when their digits start 6 to 9
   (`D9876543210`), Tirupati's 12 digits, Delhivery's 14, an order number then a pincode. Lost, by design: a bare
   10-digit number from 6 to 9 cannot be told from a phone, a Delhivery waybill that short included. A lone surrogate
   in the input is dropped and a cut never leaves half an emoji (the door refuses one with a 400); a headline with no
   letter or digit (only invisible characters) is refused, as the door would refuse it; and the door's text cuts a long headline first so the numbers in the lines still fit.
   A channel that is off or failed is also said in the server log (channel and fixed note, never a value).
7. **Resolving (R6.6)**: `resolveAlertAction(alertId, resolved, note?)` in `src/app/(shell)/dispatch/alert-actions.ts`,
   actor from the session. A `still_in_office` alert is the owner's (admin) to mark, as R6.6 says; any operator marks
   the others. Resolved or not resolved both close it and stop its resends.

Rejected: a send left running after `raiseAlert` returns (an un-awaited promise loses its errors; the 8-second timeout
per channel bounds the wait); sending an off channel later; a kind-by-kind WhatsApp sentence (the contract carries a
headline and lines, not structured numbers). Not built: the twin's `fakeworld/alerts.mjs` (the twin was not handed over;
fakes in the tests stand in).

### D193 — Club rules: which order's slip carries the parcel's tracking number (2026-12-07)

The owner changed the club rule on 7 Dec 2026 (order-flow RULES.md section 3): a printed slip with a live number keeps it
and a newer order rides on it (R3.3); before, D184 booked the newest order and cancelled the older numbers. Package C of
the order-flow design (section 2.4). `decideParcel` in `src/lib/slips/club.ts` is pure; the print pipeline (B) reads,
books, cancels and prints what it answers.

1. **Same person only (R0).** Members are filtered by `personKey` (name, address, pincode, phone); another address is
   never ridden or carried. The packing-list group still decides the mark on paper (`plan.ts` untouched).
2. **Held orders are never carried on and never cancelled here.** A held new order is never asked about (R3.1: the call
   throws). A held member is left out of every choice: it travels in whichever parcel is booked (R3.4), and its own
   number is the watcher's to cancel (R4.1, R3.8). A member the desk said has left counts as gone (R3.2).
3. **Order of checks:** ask (R3.6: any member not held and not riding, printed strictly more than 3 days ago,
   unanswered; the oldest first; a rider shares its carrying order's answer; R3.10 (lead, 7 Dec): a roll-sticker order
   is asked about whatever its age, since its parcel has most likely left; "here" counts it as printed without a number)
   → ride (any not-held member with a live
   number, older or newer, since R4.5 rides on a newer carrier booked under R3.4; the oldest number is kept and the others
   go in `cancel`, R3.7) → otherwise the oldest not-held order with no slip that could leave carries: this order →
   `book`; another → `wait` on it (R3.5, and one parcel, one fate when that order is red). None (a released order whose
   slip printed before) → `book` (R4.5).
4. **`rebook` (R3.9, lead) is one constant**, `REBOOK_DELHIVERY`: true when the kept number is Delhivery and pieces join
   that its booking did not count (the cancelled orders', or this order's when it is newer than a carrier printed before
   this request). It is read from order numbers and print times, so it is wrong both ways in rare cases (a `ponytail:`
   note names them); the exact fix is the list of orders each booking counted, on `live`, a contract change worth making
   only if the owner keeps R3.9's re-booking (question 2). **Set false by the lead on 7 Dec** until the owner answers: a
   re-book is a cancel, a new number and a second first page on the desk, more room for a wrong label than a declared
   weight a little low, and couriers bill on the weight they measure. Delhivery keeps its number like DTDC. The path
   stays built and tested with it on (`decideWith(true)`); turning it on is the constant plus that contract change.
5. **What the caller must give** (told to B and the lead): one person's pages decided and booked one at a time in
   ascending order number, each member as it stands then; `printedAt` = the first slip that could leave, printed in an
   earlier request (a HOLD slip never counts: a held order is not packed, R4.2), `slip_prints.printed_at` for rows printed
   before this build, null while none; `group` holds the orders on the same bookable courier as the order decided, plus
   orders with no courier yet, and a held order only when its own courier is that same courier (never D-series,
   Tirupati, India Post or International, section 3; the lead, 7 Dec, narrowed after review round 2); riders follow a carrying order only while they are the same person as it; `printingNow` is not read.
6. **`travellers(self, group, answers, decision)`** (review C, round 1) lists who else travels in the parcel a decision
   settles, so B points their `ridesOn` at its carrying order and counts their pieces: after `ride`, the cancelled orders
   and every order riding on this one or on them; after `book`, the older orders without a live number, held ones too
   (R3.4), and newer orders riding on a dead number (a held one is pointed but not sent, R7.9). Without it a rider was
   left on a cancelled number when its carrier itself became a rider. A fuzz of 2000 office days (holds, releases, a
   courier down, scans) keeps one live number per person and settles every order with it.

Rejected: asking only about older orders (a released order may ride on a newer one, R4.5); a HOLD slip counting as
paper (the order was asked about though it never left, and a released order waited instead of carrying); `move` in the
answer (a contract change; `travellers` gives the same list).

### D196 — Dispatch read side and By hand: the day summary, the hand list, the red lists (2026-12-07)

Package F of the order-flow design (`docs/superpowers/specs/2026-12-07-order-flow-system-design.md` §2.10, "F" in §3),
first half: the server answers the Dispatch screens will ask, and fulfilling by hand. No screen yet. Rules R5.7, R6.4,
R6.5, R6.6 (the list), R7.12, R8.1 to R8.3.

1. **Files.** `src/lib/flow/summary.ts` (pure: `daySummaryOf`, `placeOf`, `handRows`, `paperTravellers`, `redRows`, the
   types `DaySummary`, `HandRow`, `RedRow`, and `BY_HAND`); `src/lib/flow/dispatch-views.ts` (server: `daySummary(day)`,
   `handList(now?)`, `redLists()`, `windowBounds(day)`); `src/lib/dispatch/by-hand.ts` (`fulfilByHand` with deps, and its
   Supabase and Shopify wiring); `src/app/(shell)/dispatch/by-hand-actions.ts` (`fulfilByHandAction`); migration
   `20261207170000_dispatch_by_hand.sql`; in A's `shopify/dispatch-orders.ts` only `createFulfillment`'s input, which
   may now be `{ company: 'By hand', number: null }`.
2. **Every order of a window day is in exactly one place** (the owner's aim: nothing leaves unaccounted; design 2.10,
   amended for F). First match wins: cancelled (refunded and voided too, R5.2) → By hand (Loupe's own By hand row, or Shopify's company "By hand") →
   held (a hold, or not fully paid: R1.3 counts unpaid as held, so there is no separate unpaid count) → Need Address (no
   address now) → red booking (a first page red, a question, or a claim older than 5 minutes) → red address (an
   `address` page waiting, R5.1 "red until the new page is out") → waiting (nothing printed to pack from yet, a HOLD slip
   not counting) → the slip's courier → `noCourier`. Fulfilled is a split inside each courier's place, not a place: a
   fulfilled order goes straight to its courier (never under held, red or waiting), the slip's, or its fulfilment's
   tracking company when the slip names none. `DaySummary` gains what the places need: `orders` (the total the places add up to, tested),
   `waiting`, `cancelled`, `noCourier`, `red.address`, `delhivery.notBooked` (a Delhivery slip printed with no booking
   while the switch is off, design 2.4 points 19 and 31), `watchStale`, `complete`. Within DTDC `x + d + roll` is the
   place; `booked + notBooked` and `fulfilled + notFulfilled` count the same orders again.
3. **Where a row could count twice or not at all:** counts are orders, never parcels, so a second box changes nothing;
   a rider counts under its parcel's courier as booked (X); a held order travelling in another parcel counts as held
   until it is fulfilled; a cancelled order counts as cancelled whatever number it had; a re-sent order keeps its place
   (fulfilled) and `resent` counts re-send pages printed in the window, a figure beside the places; `red.mark` (R5.7, a
   printed slip whose In progress mark failed and that is still not In progress now) is a highlight inside its courier,
   not a place. A D number booked before D186 counts as DTDC D, booked.
4. **The window.** The Shopify read asks `created_at` from 16:31 IST the day before to 16:31 IST on the day
   (`windowBounds`, from `CUTOFF_IST`), at most 3 calls of 50; `windowDay` (day.ts) still decides each order, and a test
   checks the two agree at both edges. The read asks only what the places need (no lines, no customer), so 50 orders
   stay a cheap query. More than 150 orders: `complete: false`, so the screen can say the counts are short.
5. **The watcher.** `watchLastRun` is `order_flow_state` `watch:cursor` `value.at`; `watchStale` when it is older than
   10 minutes or missing (lead, 7 Dec; design §2.6 said 15). `pickedUp` and `pickupToday` are null until D and J.
6. **The hand list (R6.4)** reads every open order fresh (the read Print slips makes) with its slip row and pages: a
   parcel printed to pack from, no first page waiting, not held, and no number the scan takes (a live X or Delhivery
   number, its own or ridden on). Couriers `D tracking` (D186's flag, or a D number booked before D186), Tirupati, India
   Post, International, Roll sticker, Delhivery (printed with no booking), and `DTDC` (a DTDC slip printed without a
   number before the print queue). Not listed: a DTDC X or Delhivery slip whose number was cancelled before its new slip
   printed (that paper must not leave). Oldest window first, then by courier, then order number; `ageDays` from the
   window day, never below 0; `inProgress` so the screen can say why By hand or a typed number will be refused (R7.12).
   More than 1,000 open orders: the hand list and the red lists refuse with a sentence instead of dropping orders.
7. **Who travels in a parcel without a number** (design 2.4 point 24, R3.4; Loupe does not club these, rules section 3,
   so the paper is the truth): an order carries a parcel when its slip is not a hold and every other not-held order its
   slip names is newer; it carries the orders its own slip names (held ones too) that have no number of their own, ride
   on nothing, are on the same courier (DTDC D, a roll sticker and an old unbooked DTDC slip are one), and are the same
   person now (R0's `personKey`, package C). That decides only whose traveller an order is: every hand-list order is a
   row of its own unless it travels in another row, so none can vanish. Held now → `HandRow.held`, never fulfilled by
   hand; In progress → `travelsWith`; not held and not In progress yet (a lifted hold before its "Hold -> In progress"
   page printed) → `HandRow.waiting`: the row goes without it and it gets the same number later as a row of its own
   (R7.12 strictly; R7.8's exception is the scan's alone), and so does one with a new page waiting to print. An order
   printed later whose slip says "put in 100 parcel" while 100's slip never named it is nobody's traveller and stays its
   own row: 100 may have left the day before. An order another slip of its courier named as held (point 24) carries no
   one, even after its released page re-planned its paper to name that newer order; and carrying rows are kept oldest
   first, each taking only orders not already placed, so every order is in one place (review round 1: two orders that
   named each other both vanished; a random model of the paper as `plan.ts` prints it, 6,000 cases, is a test).
8. **The red lists** gather: red, question and stuck pages (`openPages`) and `address` pages queued (R5.1); cancels the
   courier refused that are still tried (state due or working with an error; a cancel that gave up or found the parcel
   picked up is carried by its own alert, so it is not shown twice); every open alert but `hold_list_none` (good news),
   each with every channel's state and note, so an alert that never reached the owner is seen; failed In progress marks
   still open, not held and not In progress now; and the same customer by the packing list's rule split by a different
   address (R0) or, for one person, different couriers (design 2.4 points 13, 27). Longest waiting first.
9. **By hand (R6.5).** Only on D-series rows (the owner: a hand-over happens only for nearby orders, which are
   D-series; lead 7 Dec): `HandRow.byHand` offers it on those alone, and every other row (roll sticker, Tirupati, India
   Post, International, Delhivery or DTDC printed without a number) is refused "By hand is only for nearby D parcels.
   Type its number instead."; a traveller that is not a D parcel stays with the same words and, once its carrying row is
   fulfilled, is a row of its own whose number is typed. Refused too, with what to do next, when the order is cancelled or refunded, already fulfilled with a
   number, partly fulfilled without one, archived, held, not fully paid, has no slip from Loupe, rides on another order's
   number or has its own live X or Delhivery number (scan it), had its number cancelled before its new slip printed,
   has a new page waiting to print, has a number typed in the Dispatch list, is not In progress (R7.12), or has items
   outside its In progress part (an edit after print). A legacy D number
   is not a reason: the order is a hand-list order. Its travellers (point 7) go after it only when In progress (R7.12);
   held ones stay (R4.4, Loupe never lifts a hold); a lifted one waits for its page and is fulfilled by hand later on its
   own row; another person (`personKey`) never goes. By hand never lifts a hold (since design 2.4 point 39 the scan
   releases an older order held at print at a club's confirm tap; By hand and the hand list stay strict, R7.12). The
   screen must pass the `travelsWith` it showed ([] for none); if the parcel changed, nothing is sent. By hand decides the
   travellers from the slips of the named orders still open, as the hand list does, so an older carrier that already
   left never makes the two disagree (review round 2: such a parcel could never be fulfilled by hand). Recorded as a Dispatch parcel
   with carrier "By hand" and no number (`pushed_by`, `pushed_at` = who and when) and a `dispatch.by_hand` event on every
   click, refusals too. One fulfilment per order: the row claim, one single-attempt mutation, a re-read decides; a second
   click is "already fulfilled without a tracking number (By hand), nothing changed" and settles a row a lost answer
   left failed, without calling Shopify. The By hand parcel's creation writes `dispatch.staged`. The customer is notified (the shipped message carries the GST bill).
10. **Rows through the scan's store.** By hand opens its own By hand parcel (carrier "By hand", no number, its first
    row at position 0); every other row goes through one small function, `rowIn` in `by-hand.ts`, the only place By hand
    calls the scan's `addScanRow` (since e2e54b1 it returns the order's row in the parcel or adds it after the parcel's
    real last row, and answers null when the order is open in another parcel), so a change to it follows there alone.
    A second click settles the order's own open By hand row directly.
11. **Migration.** `dispatch_parcels_carrier_check` is rewritten with every value D194 allows plus `By hand`, and
    `dispatch_parcels_by_hand_no_number`: a By hand parcel never carries a number (a number typed into one later moves
    it to that number's courier, since its source is `auto`). `By hand` is not added to `CARRIERS`: it is never typed.

Not proven: what Shopify stores for a fulfilment with a company and no number (the re-read looks for a fulfilment with
no number, and the summary counts Loupe's own By hand row first, so neither depends on it); the `created_at` range
search; both on the twin or one dummy order on the owner's word.
### D196 (second half) — The Dispatch tabs: Scan, Hand list, Hold list, Day on one page (2026-12-08)

Package F's screens, built from the screen draft the owner approved on 8 Dec (`Qimati SHIPPING/order-flow-2026-12-07/
fulfilment-ux/`, notes sections 1 and 3 to 5), on the read side above (D196), G's hold list (D197) and H's alerts (D198).

1. **One page, four tabs** (`DispatchTabs.tsx`): a bottom bar on a phone, a segmented control on a laptop, same order.
   Every tab is mounted once, so the camera never reopens; Scan (D191, unchanged) only stops reading while another tab
   shows (`ScanPanel`'s new `active`), and a scanner's keys are not routed into its hidden field. A phone opens on Scan,
   a laptop (860 px and wider, Scan's own breakpoint) on Day; before the browser answers, CSS shows the right one.
2. **One read route**, `GET /api/dispatch/view?part=hand|hold|day[&day=]`, one tab per request: the scan route's sign-in
   check, `no-store`, and the owner's buttons decided on the server (`forRole`: role admin keeps `resolve`, staff get
   none). Each tab reads when opened; the hand list and the hold list also at page open, for their badges.
3. **Typed number in one press** (`typed.ts`, lead ruling 1): the order's own slip, the number's checks, then the
   existing `stageTracking`, `groupOrder` per traveller the screen showed, `pushParcel`. The staged number is taken back
   only when nothing was claimed for Shopify; after a fulfilment, a timeout, a lost answer or a busy row it stays, so it is
   never typed and sent twice. A traveller the screen showed that is no longer of the parcel refuses the press; an order
   that became In progress since is not grouped (it gets the same number later, on its own row).
4. **Number shapes warn, never block** (`hand-number.ts`, ruling 5): D is D and 10 digits, Tirupati 12 digits, India Post
   2 letters 9 digits IN, Delhivery 14 digits. Stops: an X number on a parcel that has none, the order barcode, a number
   on another parcel (named), characters no number has. A scanner's Enter in the field presses nothing.
5. **International** is typed like Tirupati with a carrier chosen from `CARRIERS`, preset India Post (ruling 3). A
   default the owner can change; no new carrier, no migration.
6. **Hold list checked** has no undo; who pressed comes from the session (ruling 6). The tab mirrors the paper's sections
   and repeats no tick; Print posts to G's `/api/slips/hold-list`.
7. **Day** reads package J's `order_flow_state` rows (ruling 7): `pickup:delhivery:<day>` (booked / not booked) and
   `morning:<day>` (`pickedOf`: picked and waiting orders per courier; a dash until it ran, "checked tomorrow at 9:00" for
   today). The day picker stops at today's IST date; red items show for today only.
8. **The old list** (D135) stays unchanged, closed under "All In progress orders" at the foot of the Hand list
   (`DispatchScreen`'s new `foot` drops only its heading and its Scan).

### D186 — Delhi, NCR and Rajasthan parcels are not booked; the slip says D tracking - DTDC (2026-12-03; carried into D192 on 2026-12-07)

Owner, 3 Dec 2026, after the first day of D-series bookings: "all the D tracking bookings do not book them and just print them and on top write D tracking - DTDC". The five D numbers booked that day were cancelled at DTDC. Built on `claude/slips-d-no-booking` (`c20c3dc`), never merged; D192 rebuilds it in the print queue rather than cherry-picking it, because the code it changed (`bookTracking`, the reprint's booking) is gone.

1. A near parcel (`near()` in `dtdc.ts`: state DL or RJ, pins 110, 121, 122, 201, 30 to 34) going by DTDC is never booked. The slip prints without a number and the strip's middle cell reads `D tracking - DTDC`; the desk gives the parcel its D-series number by hand.
2. The strip keeps this as `dTracking`, so a reprint says the same.
3. **Not changed:** every other DTDC parcel is booked (PRIORITY, the X series). The GROUND EXPRESS path in `dtdcClient.book` stays in `slips/dtdc.ts`, unused, in case D bookings come back.

### D192 — The print queue: a slip prints only once its courier has booked it; a failed booking waits red and is tried again (2026-12-07)

The owner's order-flow rules of 7 Dec (`Qimati SHIPPING/order-flow-2026-12-07/RULES.md`, R1 and R2, and the execution of R3);
design `docs/superpowers/specs/2026-12-07-order-flow-system-design.md` §2.2, §2.3, §2.9, package B. The day DTDC's X series
ran out, D184 printed parcels as DELHIVERY because it read DTDC's `NO_SERIES_AVAILABLE` as a refusal of the parcel.

1. **Everything that reaches paper is a page** (`slip_pages`): an order's first slip, a released hold, a changed address,
   added items, a courier change, a second box, a re-send, a club re-booking. A print request (the button, or the office
   PC's page every 3 minutes) creates the slip rows of new orders with their first pages in one SQL call (`slip_claim`),
   claims every due page (`slip_claim_due`: queued; red whose next try has come and red under 2 days; a claim older than
   5 minutes, at most 20 times), works each from the fresh read, and prints only the pages it settled `printed` under its
   own claim token. Couriers are booked only there. The office PC's page also prints when pages are due (`due` prop), so
   a released hold or a changed address is on paper about one watcher tick and one page tick after the change.
2. **Courier choice (§2.2), first match wins:** no address → Need Address, no courier (R1.4 is the owner's rule, so it is
   checked first, not fifth as the design lists it) · tag `india-post` (`India Post`, `indiapost`) → INDIA POST (the D189
   tag rule of the second Mac, rebuilt) · a shipping country other than India (`countryCodeV2`, read since D192) →
   INTERNATIONAL · the Delhivery phone list → Delhivery · Gujarat → TIRUPATI · the pincode check: DTDC, with D186's zone
   as `D tracking - DTDC`; Delhivery; India Post. No answer, or no six-digit pincode: the page waits red (R1.9). The words
   CHECK COURIER no longer appear anywhere, also not on reprints of older slips.
3. **R2.1, classified in `couriers/dtdc.ts`** from the answers saved on the Mac: `NO_SERIES_AVAILABLE` (it arrives with
   reason `WRONG_INPUT`), HTTP 401/403/500/503, any other HTTP error, an error object and no connection are the account:
   the page waits red at the same courier and an alert goes to the owner (key `courier_down:<courier>:<code>:<IST day>`).
   Only a refusal on a short list moves the parcel (design 2.4 point 32): `SERVICE TYPE … NOT APPLICABLE`, `TAT data not
   found`, `Special destination not enabled`, or a refusal naming the destination's pincode: DTDC X → Delhivery where it
   serves the pincode → India Post; Delhivery → India Post; Delhivery not askable → red. Any other refusal is `REFUSED`:
   red "check" at the same courier with DTDC's own words, one alert per courier, message and IST day (the key carries a
   hash of the message), never a move. A timeout, HTTP 502 or 504 (point 33) or a broken connection after sending is
   unknown: answer-lost. One booking call waits at most 20 s (point 35). Loupe's own missing data (no name or street, no
   ten-digit phone, no six-digit pincode) is checked before any courier is called: red "check" with what to correct in
   Shopify, no alert, never another courier (point 34).
4. **R2.2 and R2.3:** an account failure is tried once more after 10 seconds, other customers' pages going on meanwhile
   (not a `REFUSED` or `OUR_DATA`: those are answers, not an outage). Three failed orders in a row with the same code mark
   the courier down (three unknown answers count as `NO_ANSWER`, point 35; three unknown refusals as `REFUSED`, point 32) (`order_flow_state`, `courier:<id>`): its other
   pages wait red without a call, other couriers print. The next request asks one probe first (the oldest page); the
   other pages of that courier wait for its answer and book in the same request when it books. Red pages are tried every
   5 minutes by print requests, in office time only; a page red for 2 days waits for Retry (hard rule 4). R2.4: the owner
   (`admin`) sends a red page with a roll sticker; it prints ROLL STICKER in the courier cell and no number.
5. **Never booked blindly twice.** A booking's reference (Qimati9801, then -2, -3; -B2 for a box, -R1 for a re-send;
   Delhivery's own space -L, -L2, -LB2, -LR1, point 22) is
   written on the page before the courier is called and the number on the row after. A page claimed with a reference and
   no number of that reference: Delhivery is asked by reference; DTDC, which has no proven look-up, waits red as "answer
   lost" for a person, never retried by itself (design §5, risk 3), and the reference is kept so the next booking takes a
   new one.
6. **Every club decision is carried out** (`decideParcel`, package C): `ride` books nothing and writes `ridesOn`
   (R3.3; with R3.7 the other older numbers are cancelled and their orders ride too; with R3.9 a "Club, new number" page
   is queued for the carrying order), `ask` keeps the page as a question on Print slips (R3.6), `wait` keeps a rider red
   with its carrier, `book` books with the pieces of every order travelling in the parcel, held ones too (R3.4, R3.5).
   Each customer's pages are worked one by one in order number under the customer's claim (`flow_lock`, point 7), three
   customers at a time, so the decision sees the number an older order got a moment before; after every book or ride C's
   `travellers` are pointed at the parcel (point 4). A page that replaces the parcel's number (released, address, courier, club)
   cancels a live one first; a re-booked carrying order moves its riders to the new number (`flow_move_riders`).
7. **Numbers that must not travel leave the slip at once.** `requestCancel` (`flow_request_cancel`) moves the number from
   `tracking.number` or a box to `tracking.cancelled` in the same SQL call that queues its cancel; `/api/cron/number-cancels`
   (every 3 minutes, lease per row) cancels it at the courier, retries a refusal every 5 minutes for 2 hours with the
   picked-up check, then alerts once (R4.3).
8. **What the watcher and the day summary read**, filled at print: `slip_prints.window_day`, `held_at` (HOLD slips),
   `address_key` (sha256 of the address printed), `lines` (titles, SKUs, counts). Strip changes after the first insert are
   single SQL statements (`flow_patch_strip`, `flow_set_tracking`), so the pipeline, the watcher and an owner action never
   overwrite each other. Courier abstraction `couriers/{types,dtdc,fake,index}.ts`; `fakeCourier` serves every package's tests.
9. **Reprint never books.** Reprint one order renders the slip as stored; a slip whose address arrived or changed since it
   printed is not reprinted: its old number is cancelled and an "Address changed, new slip" page is queued. A batch
   reprint renders the pages that batch printed. Neither prints an order with a new slip waiting (a first slip, release,
   address, club or courier page queued, red or a question) nor a slip whose number is gone; the toolbar names what was left
   out (point 37).
10. **Pages that drop** (with the reason, in `events`): the order is cancelled, fulfilled, no longer open, held again (any
    page but a first slip, which prints HOLD), or not fully paid (R1.3; the watcher queues its release when it is paid).

Defaults where the rules and design were silent: a courier not set up in Loupe prints its name without a number, as before
D184 (Delhivery until package D); a HOLD slip whose courier check got no answer prints without a courier name rather than
wait; a second box DTDC refuses waits red rather than move courier; a slip page's In-progress mark is as before, Need
Address included. `PageDetail` (P0) has no `roll`: the owner's choice is stored as `detail.roll` on the page and recorded
as `strip.roll`. Not handled: a carrying order whose own address changes leaves its riders on the cancelled number (the
scan stops them; the owner decides). Rejected: a PDF on the server (D146); re-classifying with Delhivery's pin API on
every account failure; retries by cron at night (nothing can print then).

**Amended by design 2.4 points 1 to 37 (7 Dec, `ca4867f` and the commit after it).** One claim per customer
(`person:<sha256>` in `order_flow_state`, 5 minutes; a second request leaves that customer's pages queued). `printedAt` for
C is the first page that could leave (`printed_mark`), never a HOLD slip. The group a page is decided with: the same
customer on the same bookable courier or none yet, a held order only by its own courier. `held_at` is written in
`slip_claim`'s own insert for HOLD rows and cleared in the write that records a printed release; a second release drops.
One first page per order (the others drop when one prints). An "added" page is worked out at print from the stored lines
(E's `slipLines`/`lineChanges` in `flow/numbers.ts`, word for word); nothing added or removed, nothing prints. A dropped
club page passes to the next rider of the same cancelled number. A cancel is followed by one tracking read (three tries).
The paper names only the same customer's orders as a club. Delhivery books only with `DELHIVERY_BOOKING=on`
(`canBook`, D's shape); with it off a Delhivery parcel prints named and unbooked. Alerts go through H's `raiseAlert`,
never awaited in a print. Point 36: a request works at most 60 s from its start; customers not started stay queued and
the answer's `X-Loupe-Left` makes the page post again (at most 20 rounds); a customer once started is finished, never
split, since the club rules decide a customer's orders together. Point 37: `slip_batches.acked_at`, posted by the page as
it hands a document to the print (before the dialog, so a slow dialog never prints twice); a batch with slips not
acknowledged 2 minutes after it was made is "Not on paper", printed by the office PC at its next read at any hour and
shown with a Print now button; a batch reprint that may print nothing acknowledges it so the PC stops trying. Every batch
before this build is acknowledged by the migration.
Two choices B made and the lead accepted, with their reasons: the red kind `wait` (a rider whose carrier is not booked
yet is decided again the moment the carrier books, by `slip_claim_waiting`, not on the 5-minute schedule) and `booking_ref`
on the page (written before the courier is called, so a crash or a lost answer is settled by reference and never booked
twice). Need Address is checked first (confirmed). Readings where the amended design was open: "a refusal that names the
pincode" means the destination's six digits (the word alone could be the shop's pickup pincode, an account matter); an
added, box or re-send page does not stop a reprint (the slip it adds to stays right); a slip printed before the queue
(no tracking, or a failed D184 booking) reprints as it did, with the roll-sticker note.

**Review fixes (review-b rounds 1 to 3; design 2.4 points 38 and 39; the lead's rulings of 7 Dec evening).** Hard rule 6:
a booking is recorded by one SQL call, `flow_book`, only while the page's claim is the request's, with the page's booked
number and its travellers' `ridesOn` in the same transaction (point 4); a request whose claim was taken over gets null and
its number goes straight to the row's cancelled list with a cancel queued (reason `stale`), so a number got too late never
stays live. The customer's claim is renewed before each page. A page found with a booked number that is no longer the
row's live one is decided again; a HOLD slip never prints over a number (it is cancelled, reason hold) and keeps an
unanswered reference on the row. `flow_set_tracking` never overwrites another live number; `flow_request_cancel` queues
only a number the row holds or held (`unknown` otherwise); `flow_move_riders` is gone: the owner's courier change passes
the same customer's riders to `flow_book`, never another customer's, a settled one or one with its own number. Claims
taken back from a dead request are counted apart from red retries (`takeovers`, at most 20). A trigger counts a batch's
printed pages as each settles, so a restart before the request ends never hides a batch from "Not on paper" or the list.
Retry and the roll sticker take a stuck page only once its claim is 5 minutes old; the roll sticker keeps the reference
for the row and tells the owner a booking may exist. A booking reference is settled before the Delhivery switch is read.
Point 38: a taken reference is looked up first, the page's own booking adopted, otherwise the page waits red on the same
reference; the next one is never booked by itself. Point 39: an "Order edited, added items" page marks the order's open,
not held fulfilment orders In progress (a new one or the same one: both shapes; which one live Shopify makes is a
live-only proof). The cancel worker claims one row at a time inside 40 s; a refusal of a number the courier reads as
cancelled is done. Point 32's added line: a DTDC refusal naming a phone or a name (or the shop's side) waits red; runs of
ten or more digits in courier text are hidden before anything is stored. The page's printing moved to
`components/slips/printer.ts`: one print at a time across every caller (a ref, not the rendered stage), the
acknowledgement awaited with three tries, never sent for a frame replaced before it printed, and Cloudflare's 524 page
said in one sentence.

**After review-b's last round (merged at 9bed252; follow-up on 7 Dec).** A stale request whose late Delhivery answer is the
waybill the claim holder already adopted and printed cancels nothing: that waybill is the row's live number. A batch is
"not on paper" only once its request has finished (`slip_batches.finished_at`, two minutes on) or, when a restart stopped
the request, once it is 10 minutes old, so the office PC never acknowledges part of a batch while its pages still settle.
After Loupe cancelled the waybill under a reference, the page says it asks again with the same reference until a person
presses Retry (which books the next one). A HOLD slip whose booking was sent without an answer waits on the Waiting list
for a person to look the reference up; Retry prints it. A DTDC number (X or D and digits) stays readable in stored
courier texts; phone numbers are still hidden.
The recovery print (the office PC printing a batch that was not on paper) also marks In progress the orders its request
did not get to, by the first print's rules: first slips, releases and added items only, never a held or unpaid order
(read at that moment), a fulfilment order already In progress left alone, the result in the `slips.reprinted` event and a
failed mark on the batch's Retry as at the first print (the lead, after the twin's restart proof: a slip on paper whose
order is not In progress is refused at the scan). A reprint of a batch that was on paper still marks nothing.
The office PC's automatic printing never stops by itself (the lead's final rule; the office PC is unattended and an hour
of network outage must not need a click): every scheduled read tries each item once, a batch not on paper and the new
work alike, a failure never stopping the rest of that read, the last answer staying on screen. When something printed or
was recorded the list is read again to show it, and that read, caused by the page itself, prints nothing (flow-g found
515 refused posts in 97 s on the twin when a refusal was answered by a read at once). The
page retries the acknowledgement, never the paper (the lead's ruling after review-b): a batch whose paper came out on the
page and whose acknowledgement failed after its three tries is kept for as long as the page is open, never printed again
by itself, its acknowledgement tried once at each scheduled read, and shown as "Printed here, not recorded. Press Print
now only if the paper did not come out."; Print now still prints, and a print that never ran (its frame gone) is offered
again at the next read. Known ceiling: a reload of the page forgets the batch, so it prints once more by itself after a
reload while its acknowledgement still fails.
Every call of the page runs under a time limit (the lead's named commit after review-b's last round), the body read
included: 110 s for a print and a batch reprint, 15 s for each acknowledgement try. A call that runs out is a failure
like any other: "Loupe did not answer in time. Nothing is lost: the print is tried again by itself at the next read.",
the page's guard released, the next scheduled read trying again; a print that ran out but finished on the server shows
as Not on paper, and an acknowledgement that ran out keeps its batch as printed here and not recorded. Without the limits
a connection that stalls without a reset held the guard, and with it every read and click, until a reload.

### D195 — The order watcher: what Loupe does when an order changes after its slip printed (2026-12-07)

Package E of the order-flow design (`docs/superpowers/specs/2026-12-07-order-flow-system-design.md` §2.5), for R4.1,
R4.3 (through B's cancel queue), R4.5, R4.8, R5.1 to R5.3, R6.3 and R3.8. Built on B's contracts at 3ff40f0, proven with
fakes; the twin and the live proofs are still to come.

1. **State, not events.** `react(row, fresh, now, ctx)` (`src/lib/flow/react.ts`) reads the slip row as stored (with its
   riders and their orders as Shopify has them now) and the order as Shopify has it now, and answers actions: cancel a
   number, drop pages, queue a `released`, `address`, `added` or a rider's `club` page, raise an alert, write `held_at`
   or `settled_at`. Run again on the state its own answer leaves, it answers nothing new, so a missed, failed or doubled
   tick heals. Numbers come from B's `liveNumbers` and `assignedNumber`. The order inside an answer is fixed: numbers are
   cancelled first, the row's own mark last, and the loop stops a row at the first action that fails.
2. **First match wins.**
   - *Left:* fulfilled, or a fulfilment made since the slip printed (a part fulfilment from before print is not this
     parcel), or a rider fulfilled with this parcel's number: never cancel. Compare the numbers used since print and since
     the first tick with the one Loupe assigned (R6.3: another number, one cancelled on this slip or on the slip it rides
     on, or none when one was assigned alerts the team, keyed per fulfilment); settle when fully fulfilled. A cancelled
     order whose parcel left with a rider drops its pages and settles, with no cancel.
   - *Cancelled, refunded or voided* (R5.2): cancel, drop, and hand the parcel to the oldest rider still going (not
     cancelled, held or sent in Shopify) with a `club` page; settle once no such rider rides on it, so a rider cancelled
     before its page printed passes it on (lead's rule).
   - *Held:* cancel its own numbers, a carrying order's too (R3.8); the first time, `held_at`, and the owner's alert while
     the office is closed (R4.8, below). A row held at print has `held_at` already (B, or the one pass below), so a null
     one here is a hold placed since, a released D-series slip without a number included.
   - *`held_at` set, not held* (R4.5): queue `released`, nothing else; `held_at` stays until that page prints and B clears
     it with `address_key` and `lines` (lead). A hold, an address edit and a release print one first page.
   - *Otherwise:* an address hash different from the printed one cancels, queues `address` and hands riders a `club` page
     (another address is another person, lead); lines changed while In progress queue `added`, which B works out at print.
3. **Held is one definition**: `heldReason` = `holdReason` (`slips/plan.ts`) or not fully paid (RULES §0, R1.3).
4. **One function each for what B stores at print**: `addressHash` (sha256 of D184's `addressKey`), `slipLines` and
   `lineChanges`, for B's `flow/numbers.ts` (lead's decision; in `react.ts` until B places them). A null `address_key` or
   `lines` (a row printed before B went live) is not comparable: no `address` or `added` page ever comes from a null.
5. **R4.8's window** is from 4:30 pm until the office PC prints by itself again (`officeClosed`: no print before 4:30 pm
   IST since the last cutoff; an evening print by the button does not end it), keyed by order and window day, so a hold
   seen after midnight or an alert retried then goes once.
6. **The loop** (`src/lib/flow/watch.ts`): one tick at a time (a 10-minute lease in `order_flow_state`, freed at the end;
   a tick stops taking batches 2 minutes before it runs out, so ticks never overlap and the next goes on from state);
   orders updated since the cursor minus 10 minutes, and every 30 minutes the rows with a live number, an unsettled rider
   a window day of the last two, or a page printed in the last two days (a hold on a parcel without a number, R4.8:
   a released or new-address page of an older window too); the sweep runs even when the read of
   changed orders failed. Each batch of 25 is read fresh with its riders and acted on at once. The cursor moves only when every order of
   the tick went through, the sweep's stamp only when every swept row did; `watch:cursor` is what Dispatch shows as the
   watcher's last run. Fulfilments older than the first tick (`watch:since`) are not compared. Once (`watch:holds`), rows
   printed as HOLD before B went live that are still held get their print time as `held_at`, with no cancel and no alert,
   so their release prints; ones already released are left alone (lead).
7. **Wiring.** `src/lib/shopify/flow-orders.ts` finds changed orders by id alone (`updated_at:>=`, all statuses, 250 a
   page, at most 25,000, more than Shopify's 60 days of orders, else the tick is recorded as failed) and reads only the ones with an unsettled slip row whole, with B's `ORDER`
   plus `closed` and `fulfillments(first: 10)`. The writes are B's `queuePage`, `dropPages` and `requestCancel`; alerts go
   to B's `noAlert` until H's `raiseAlert` merges (an answer of 'already' is no change). `/api/cron/order-watch` runs it
   every 3 minutes (`loupe-order-watch`); each order's changes are one `order_flow.watched` event on its slip row, a tick
   with a failed order, or one that failed outright, writes `order_flow.watch_failed` with the error.

Defaults where the rules are silent: an order edit that only removes pieces also queues the edited-items page (B prints
"Order edited, removed items"); baseline rows are left alone. Not handled: a settled row is never read again, so a
fulfilment cancelled later in Shopify is not seen.
### D201 — Order QC shows holds and cancels before a piece is packed (2026-12-07)

The owner's R4.2 and R5.2 (order-flow RULES.md, 7 Dec 2026): a held order shows as on hold in Order QC and does not go
to the packing station; a cancelled or refunded order shows "Cancelled, do not send". Until now QC showed only
Shopify's own hold, so an order held by a note word, a tag or an unpaid balance was checked and packed like any other.

1. **One hold rule.** `qcHold` (`src/lib/shopify/qc-orders.ts`) reads `holdReason` from `slips/plan.ts` and adds "not
   fully paid" (RULES section 0: Shopify hold, a hold word in the note, a hold tag, scheduled, or not fully paid). The
   order read (`readQcOrder`) asks Shopify for the note, tags, financial status and fulfilment orders. The QC list asks
   for the note and tags on its 250 rows, and reads the shop's held fulfilment orders beside them in parallel
   (`fulfillmentOrders(query: "status:on_hold")`, each node's status checked again): an order's display status reads
   ON_HOLD only when all of it is held, so this is what gives a hold on part of an order its badge. Fulfilment orders
   cannot ride on the 250 rows (query cost over 1,000). This query is checked against Shopify's reference only, not the
   live store: if the live store refuses it (or it needs more than 4 pages), every row reads "Hold not checked" and a
   checked row "QC done"; nothing reads clear. Only the first 10 fulfilment orders of one order are read, as Print slips
   and the club read do; more is not reached on a one-location store.
2. **Fixed words, never the note.** The reasons are "on hold in Shopify", "scheduled in Shopify", "hold word in note",
   "hold tag" (the same words as the hold list's paper, G) and "not fully paid". `holdReason`'s own text quotes the note,
   which can carry a phone number, and the order read is stored as the checklist's snapshot. The words are matched on
   the rule's text without the note, and the note is asked on its own, so a note cannot add a word it does not mean.
3. **Cancelled = cancelled or fully refunded**; a part refund is not. Cancelled locks the checklist through
   `blockedReason` ("Cancelled, do not send."), which `qc_command` already refuses on. **A hold does not lock it** (lead's
   default, flagged for the owner): staff check a held order's pieces and put them in the HOLD box, as D138 decided; what
   must be impossible is missing that it is held. The hold rides in its own field, `QcOrder.hold`, outside the
   fingerprint, so a hold placed or lifted never turns a passed checklist stale.
4. **Never clear without an answer.** `QcOrder.hold` absent means "not checked": a read that lost the note, the tags or the
   fulfilment orders, a list whose held-parts read failed, or a refresh that failed after the order read clear. Such an
   order shows "Could not check the hold state. Do not pack it yet." (the list: "Hold not checked", and a checked row
   "QC done", never "Ready to ship"). A known cancel still reads cancelled, and a known hold or cancel stays on screen.
   **An unchecked state wins over a pass**: neither screen shows green beside it. The state is read when the screen opens
   and on the screen's existing refresh (30 s, focus, the Refresh button); no new polling.
5. **Club QC:** each order carries its own state on its own checklist, and the held or cancelled one is also named in
   the left column, above the scan field. The others stay normal. **An order that was on the club screen never leaves
   it** (lead, after review-k): the server's club read drops a cancelled, refunded or part-paid order (a club of two
   ends: 409), so the screen keeps every order it showed (`mergeClub`), reads a missing one alone through
   `/api/qc/<order>`, and shows it apart in its own words: red "Cancelled, do not send", amber "On hold. Do not pack." with
   the reason, or "Not in this club now. Open it alone." It says how many of its pieces were checked into the box ("Take
   its 2 checked pieces out of the parcel."), and it is counted nowhere. While such an order, or a cancelled member, has
   pieces in the box, the green "QC passed · Pack them in one parcel" does not show: a red "Take these pieces out first"
   names each order and its count, then "Then pack the others in one parcel." A scan refused because its order was
   cancelled reads in red "Cancelled, do not send. Take its pieces out. Scan this piece again for the other orders." on
   the club screen (also on that order's own section), and without the last sentence on the single-order screen, where
   there is no other order (lead's wording); never "order changed, recount". When the order
   the screen was opened from is the one that left, the club read answers 409; the screen asks again through the oldest
   remaining order (`readClub`) and takes the club as ended only when that answers 409 too, so two good orders are never
   told "Not in this club now"; scans then follow the club that is left. The club is read once more at the end of Confirm
   QC, so a member cancelled after its own pass does not keep a green "Pack them". The line under the scan field drops
   "QC passed for the whole club." when a club read shows the pass no longer holds as said (an order left, was cancelled,
   went on hold or is no longer passed; `passStillHolds`), so the only verdict on screen is the current one (lead, after
   the twin screenshot).
6. The look follows the fulfilment screens: amber with the word ON HOLD, red (`#b3261e`) with the word CANCELLED; colour
   is never alone.
7. **Club scans fill the order that ships today first** (lead, 7 Dec): `pickScanTarget` counts a piece in the oldest
   unfinished order that is not held and still needs it, then in a held one (still checked into the HOLD box), never in a
   cancelled one: a piece only a cancelled order needs goes where a piece no order needs goes (recorded "not on this
   order"). Held comes from the club read by the one rule; cancelled from the checklist's own snapshot, which is safe
   because a cancel never reverses. **The club read is at most about a minute old:** a scan never uses one older than
   60 seconds (`SCAN_REUSE_MS`, five minutes before), and the screen's refresh re-reads one older than 30 seconds. **The
   scans wait for a club refresh** (lead, after review-k round 3: a refresh that gave way to scans almost never landed
   once a club read took a second). The club screen has one lane (`clubLane`): a scan, a button or Confirm, and a club
   refresh never overlap. A code that arrives while the lane is busy waits in order and is sent once; the field's line says
   "Checking…" or "N waiting · keep scanning"; a 21st waiting code is refused aloud ("20 codes are waiting. Wait for them,
   then scan this piece again.") and the field empties, so the next code cannot glue onto it. A refresh asked while the
   lane is busy runs as soon as it is free, before the waiting codes, which run after it, also when it failed. A scan
   without an answer holds the waiting codes until its retry is answered. The cost: a scan can wait up to one club read
   (about a second) once every 30 seconds. **A scan or Confirm answer may only make a member's hold worse** (clear, not
   checked, held, cancelled; `answerMember`), never better: a scan can be answered from the server's snapshot of up to 15
   seconds, taken before a cancel the screen already shows, or from an older read that overwrote the cache, and the lane
   cannot see that. **Only a club read makes a member better**, and it is always fresh: `loadQcView` with no command never
   reuses a snapshot (the D133 reuse is for scans only). A hold staff lifted therefore shows at the next club read, the
   safe direction. **Green, or the red take-out box, shows only on a club read that started after the last Confirm answer
   landed** (`readyToPack`); until then the screen says "Checking the club with Shopify…". A failed club read is always
   reported. All tested with a controlled clock. **Pieces
   can still be counted into a cancelled order** for up to 15 seconds after that order's last read: a scan reuses the
   order's read (D133), kept on the lead's word because the fulfilment scan, which reads fresh, is the gate that sends.
   What protects the desk is point 5: the order's red panel with the count of its pieces to take out. A hold on only
   part of an order is not in the club read, so routing may prefer such an order like a clear one: fairness only, the
   order's own panel still says it is on hold.
8. **A retried club scan counts once, wherever the first try counted** (D168's known gap, fixed here on the lead's word):
   `clubScan` looks the request id up across the shop's checklists, before the club, and answers from the checklist that
   holds it, with that event's generation, so the RPC replays it. The lookup used to cover only the current club, so a lost
   answer followed by the order leaving the club (cancelled, refunded, part paid, address changed) counted the piece a
   second time in another member; in an order that left for an address change, the doubled piece would hide a missing one.
   Every club scan makes this lookup, so `qc_events` gains an index on `request_id`
   (`20261207180000_qc_events_request_id.sql`); until the owner runs `npm run db:push`, the lookup reads the whole table
   on every club scan and grows slower as scans pile up.

`QcHold` and `QcOrder.hold` live in `src/lib/qc/types.ts` (optional: older stored snapshots lack it, and an absent hold
reads "not checked", never clear). Loupe writes nothing to Shopify here and never lifts a hold (R4.4).

### D200 — Courier status checks: shown and alerted on, never acted on (2026-12-08)

R6.6 (the alert), R6.7, R6.8 and R1.10, package J of the order flow. `src/lib/flow/morning.ts` holds the rules as pure
functions; `src/lib/flow/morning-store.ts` the reads and writes; two cron routes run them.

- **09:00 IST, `loupe-morning-check` (`30 3 * * *`).** Every slip row with a number Loupe booked (its own, a box, a
  re-send, or the number of the parcel it rides in), unsettled or settled in the last 8 days, newest first, at most 400
  orders a morning, is compared with Shopify and the courier. Picked up (DTDC `pickup_completed` or later) while the order
  is unfulfilled → one owner message "left without the fulfilment scan"; fulfilled on an earlier IST day and not picked
  up → one owner message "fulfilled but still here"; each message keyed `<kind>:morning:<day>:<first order>`, each order
  told once ever (also not when Print slips' "left" answer already told it). Booked 2 IST days after the page that booked
  the number printed, not held, not left → `still_in_office:<order>`, once per order; it stays open until the owner marks
  it or the order leaves or is cancelled (closed by the next morning as "Gone"). A held order's own number is still
  checked for leaving; a held rider stayed out of the box and is not.
- **A read that failed is no finding.** DTDC is read two numbers at a time, what it refused once more one by one, three
  passes at most, within 60 seconds; a courier that answers nothing in the first pass is not asked again that morning.
  `unknown` never alerts and is read again the next morning. Numbers seen picked up are kept in `tracked:picked` and not
  read again.
- **`morning:<window day>`** (`order_flow_state`, read by Dispatch's Day tab): `{ at, couriers: { DTDC?, Delhivery? :
  { picked, waiting } } }`, counting orders (riders under their parcel's courier); a failed read is in neither count; a
  courier not set up or with no read that worked is absent. Yesterday's window is always written; an older one (7 days
  at most) when a read about it changed; the open window never. A later run overwrites.
- **12:00 IST, `loupe-pickup-check` (`30 6 * * *`).** With `DELHIVERY_BOOKING` on, Delhivery numbers booked by pages
  printed this IST day and no `pickup:delhivery:<day>` mark → one `no_pickup:<day>` owner alert. No Delhivery read of
  pickups is known (design risk 4), so the mark is a person's: "Delhivery pickup booked today" on Print slips
  (`markPickupBookedAction`, signed in, who and when, kept once). Loupe never creates a pickup (R1.10).
- **DTDC's track answer** has no `data` key: `status` and `events` (newest first, `event_time` epoch ms) sit at the top
  (read live by the lead, 8 Dec 2026). `assigned_to_hub`, `pickup_accepted`, `pickup_arrival`, `not_picked_up`,
  `pickup_scheduled`, `pickup_awaited` and `softdata_upload` are booked, not picked up.

Not trusted yet (design risk 7): the owner checks a week of morning reports against what left before anyone relies on
them, and nothing is fulfilled or cancelled from a courier's status until then.
### D199 — The owner's parcel actions: Change courier, Add box, Send again (2026-12-08)

R5.4 to R5.6 (lead). Owner only (`role === 'admin'`), on a card pinned under Print slips (`ParcelActions`), never on the
office PC's `?auto` page. Each action asks the pure checks of `flow/parcel-actions.ts` again from fresh reads and queues
one page (`courier`, `box`, `resend`) with the owner as `by`; the page books and prints with the next print, as every page
(design 2.1 rule 1). Choices made where the rules and the design were silent:

1. **Change courier cancels at the click** (lead, 8 Dec): every live number of the parcel (its own and its boxes) goes to
   `requestCancel` with reason `courier`, then the page is queued, as the watcher does. A queue that fails after a cancel
   is said in the answer, and the card shows "X is cancelled and no new slip is waiting" until a page waits; the second
   press queues it (no live number is left). Only on the carrying order: a rider is told its carrier; never after the
   parcel left (fulfilled, or a fulfilment made after the slip printed); not while held or while a first page waits.
2. **Add box** only on a parcel with a live DTDC X or Delhivery number from Loupe, in the office, its courier booking now.
   At the scan either number fulfils the order once: a number that is no slip's own and not cancelled is looked up as a
   box or a re-send (`extraSlips`, two jsonb containments as `cancelledSlips` uses); a box scan goes on as the scan of the
   parcel's number. Every order of the parcel is fulfilled with `trackingInfo.numbers` (Shopify takes `number` or
   `numbers`, never both: FulfillmentTrackingInput, Admin API 2026-07); `confirmsPush` and `pushRow` take the further
   boxes as one optional last argument, so a parcel of one box makes the same calls as before (counted by a test).
3. **Send again** only on an order that left whole, in one fulfilment, with a number Loupe booked; it books with the
   courier the parcel went with. The confirm names the other orders that left in the parcel (its slip's `with` and its
   riders, those Shopify shows with one of its numbers), and the action refuses if they changed. A re-send's number never
   scanned is cancelled first (reason `rebook`). At the scan, only the latest re-send sends: each order's fulfilment that
   carries one of the parcel's earlier numbers takes the new one through `fulfillmentTrackingInfoUpdate`
   (`notifyCustomer: true`, so the customer gets the new number), the carrying order first, a re-read decides. Nothing is
   written to the Dispatch list (the orders are fulfilled already). Each such scan writes one `dispatch.sent_again`
   event (entity `dispatch_parcel`, entity id null, `detail.tracking`, `detail.was`, `detail.orders` with each status):
   that is what a "Sent again" count of parcels that left can read; the day summary's `resent` today counts printed
   `resend` pages.
4. **Known limit:** a box or a re-send whose booking answer is lost is booked under the same reference after Retry (B's
   `recover`); the owner sees a red "answer lost" page on Print slips naming the reference to look up first. Two phones
   scanning one re-send at the same second both send the update: the customer may get the new number twice.

### D202 — A released hold that rides on a booked number prints no page (2026-12-08)

R4.5, changed by the owner on 8 Dec 2026 ("no need to print it again since it was already printed before ... the new booked
order shows CLUB on top"); it replaces the lead's line that such an order prints one page. In `book.ts` the `ride` decision
of a `released` page returns `quiet` when the carrying slip, printed while this older order was held, names it as coming
from hold, no paper took it out of a parcel, and its words ask nothing of the desk (`PLAIN_RIDE`). Any other release still
prints: a carrying slip that said "Stays out", or words that take out, put back or move pieces, have no other paper
(review, same day). `print.ts` settles a quiet page as `printed` with no batch and `detail.quiet`, off the document, so the
club rules (`firstPrinted`), the scan and the watcher's sweep read it as the order's page; the row is written and the order
marked In progress as for a printed release. A dropped page would have left `firstPrinted` null and the parcel waiting red
once its carrier was held (review).


### D203 — Loupe on its own Postgres on server 3: LOUPE_DB_URL, crontab timed jobs, a read-only compare (2026-12-08)

The move off Supabase (loupe-move job, 8 Dec 2026). This is the repo side only; the server kit (bootstrap, copy,
PostgREST, door, backups) lives outside the repo in `Qimati/loupe-move-2026-12-08/kit-db/`.

1. **Connection.** `scripts/lib/pg.ts` uses `LOUPE_DB_URL` when it is set (a plain connection string, no pooler, CA or
   project ref), otherwise Supabase exactly as before. `supabaseConfig()` stays callable on its own so `db-compare.ts`
   can read Supabase as the source while `LOUPE_DB_URL` names the copy.
2. **Timed jobs.** The job table moved to `scripts/lib/cron-jobs.ts`; `configure-cron.ts` (pg_cron on Supabase) imports
   it and is otherwise unchanged. On server 3 user ubuntu's crontab runs `scripts/cron-call.sh <route> <seconds>`
   against `http://127.0.0.1:3000` with pg_net's method, headers, body shape and timeout, plus `Host` and
   `X-Forwarded-Proto` so the face proxy routes it; the secret goes to curl on stdin, never in argv; each failure
   appends one line to `~/loupe/shared/cron.log`. `scripts/cron-crontab.ts` prints the block and
   `scripts/cron-install.sh` installs it between markers, keeps every other line, and refuses unless the clock zone is
   UTC (the schedules are UTC, as on pg_cron). `--remove` takes it out.
3. **Compare.** `scripts/db-compare.ts` is read-only: per table a row count and a checksum, sequences, the migrations
   list and object counts; it prints names, counts and ok/DIFF only, never a row.
4. **The old database's jobs.** `scripts/cron-unschedule.ts` takes the same eleven jobs out of Supabase's pg_cron at the
   switch (always Supabase, even where `LOUPE_DB_URL` is set; `--check` changes nothing): once the public address points
   at server 3, Supabase's jobs would otherwise run every job a second time there. The way back is
   `npm run cron:configure` on server 1.
5. **deploy.sh without nginx.** Server 3 has no nginx (Caddy holds 80/443 for the Jaipur Bags store; a Cloudflare tunnel
   reaches Loupe on :3000), so `scripts/deploy.sh` installs and reloads the nginx site only where nginx is installed.
   The check runs through sudo, whose PATH has /usr/sbin: the cron poller's PATH does not, and a plain `command -v`
   would have skipped nginx on server 1. On server 1 the same sudo commands run in the same order as before.

6. **Review follow-up (8 Dec).** Compare PostgreSQL 17/18 NOT NULL columns through `pg_attribute` rather than counting
   the new PG18 constraint rows. Refuse unreadable crontabs and timezone overrides before installing UTC jobs.
   The migration marks the Mac and server 1 with `~/.local/state/loupe/server3`; implicit Supabase connections then
   fail, while explicit source reads for comparison and unscheduling remain available. This prevents old operational
   commands silently writing the frozen rollback copy. Migrations after cutover run on server 3.

Why: the smallest change that keeps every route handler, job and migration as it is; the app keeps talking PostgREST
through supabase-js (a small Node door on server 3 strips `/rest/v1`). Rollback: unset `LOUPE_DB_URL` and put the
Supabase `NEXT_PUBLIC_SUPABASE_URL` / service key back, then `cron-install.sh --remove`.


### D204 — Print one order alongside bulk printing (2026-12-08)

The owner wants a permanent exact-order button, not a one-off print script. The Print slips page now has a
separate order-number field and **Print one** button. The existing bulk form and reprint controls remain.

1. **First print.** POST `/api/slips` accepts `one` as one complete positive order number (plain, `Qimati`, or `#`
   prefix), never together with a nonempty `from`. The normal full open-order read and packing/courier rules still
   run. Only the target becomes a new slip row; no older order becomes a baseline. A pending first slip can be
   retried when due. Missing, unpaid, incomplete-read and linked first-print cases stop before new rows or claims.
2. **Scope.** New `slip_claim_one(shop, token, order_id)` filters the exact shop, order and first-page kind before
   row locks and UPDATE. It uses the existing retry/takeover limits and skips a printed order or an order with a
   waiting follow-up page. It never calls the global due claim. The pipeline also bounds order/page writes,
   booking parcel membership/piece count and Shopify progress to this target; it cannot pull waiting riders or
   create following pages. Reads retain full context. The old bulk SQL function is unchanged.
3. **Linked orders.** A first print with another customer/person-group member or stored club/hand-parcel link
   asks for Print all. This includes links in the target strip and historical reverse links. The existing club
   rules can move tracking, cancel numbers or make another order's slip; an exact request must not do that.
4. **Already printed.** The POST redirects to the existing one-order reprint GET. A target from a shared batch
   renders only that target, never acknowledges the shared batch and never books again. Existing address-change
   refusal/queue rules still apply. A dropped-only first page is not treated as printed; legacy rows without
   queue history retain existing reprint behavior.
5. **Browser.** One click sends one request, then uses the normal document/acknowledgement path. It never follows
   the bulk pages-left loop. Its own refresh cannot trigger bulk auto-printing; later scheduled auto reads
   continue their existing behavior.

Release gate: apply `20261208190000_single_order_print.sql` before exposing the feature, and refresh the
PostgREST schema cache through the normal migration tool. The function is executable only by service_role.
This change does not itself print any live order, apply a production migration, or authorize deployment.

### D205 — Private images on the existing Singapore server, selected explicitly (2026-12-08)

The owner wants images moved from R2 to the existing Singapore server without new spend. The app adds a
dependency-free local store; the migration, cost allowance, verified copy and release remain separate gates.
R2 stays the default until `IMAGE_STORAGE_DRIVER=local` is explicitly set. No read fallback or dual write:
either would hide an incomplete copy and could resurrect a retained/deleted generated image.

1. **One factory, same keys.** Console, manual/Identify uploads, agent intake, worker, Find, retention and colour
   export use the selected store. Database references remain keys; public Shopify catalogue URLs remain URLs.
   Original byte counts and flow maxima are bound into local upload tickets. R2 retains its existing signing behavior.
2. **One atomic envelope.** Local files use hash-derived names, a fixed bounded header and exact original bytes.
   Metadata and body publish together after fsync: link for immutable writes, rename for browser retries. Identical
   immutable retries reuse existing bytes; mismatches fail. No in-place changes invalidate hardlink snapshots.
   The root is private, service-owned, outside public/cache/releases, with symlink/path and streamed size guards.
   Active uploads are bounded to eight per process and five minutes; failed writes clean up and old scratch files
   are swept during storage operations and retention. There is no separate object daemon or added package.
3. **External fetch still works.** `/api/storage/object` accepts HMAC capabilities for GET/HEAD or PUT. Operation,
   key, expiry and upload MIME/limits are signed; the trusted canonical HTTPS origin comes from configuration,
   never Host. Four exact face origins get CORS, without credentials. No public listing or unsigned download.
   Replies are private/no-store, nosniff and sandboxed; active/unknown historical types become attachments.
   Authenticated console/Find routes remain, especially for parcel images containing customer addresses.
4. **Migration and rollback.** Preserve keys, bytes, MIME and metadata (adding the generated SHA256). Warm-copy,
   freeze writers/retention and drain already-issued R2 PUT URLs before final inventory reconciliation. Verify an
   off-server restore before cutover. Existing R2 GET links and the rollback copy remain private. After local writes,
   rollback requires a new freeze and reverse reconciliation of additions/changes/deletions; changing the driver
   alone would lose data. Image storage does not retire separate database backup buckets or credentials.

The operational contract and envelope layout are in `docs/IMAGE-STORAGE.md`. No claim of no additional cost is
made from code alone: existing server/backup capacity and allowed transfer/request charges must be established.

### D206 — Keep filenames in signed image download paths (2026-12-09)

The local-storage cutover made every source URL end in `/object`. Four subsequent draft/publish attempts
were rejected by Shopify with `input.files.0.filename: Provided filename extension must match original source`,
although their stored bytes, MIME types and declared filenames agreed. New signed GET/HEAD URLs include the
encoded storage-key basename and share the existing capability-checked handler. Verification binds the named
path to the signed key; old extensionless links and PUT tickets remain valid. No image copy or database change
is needed. The console's clean-form label is now `Saved in Loupe`, because that proves local persistence only;
the generic conflict title no longer blames another operator. Optimistic concurrency remains enforced.

Local evidence: three filename regressions failed before the fix; 84 focused tests, production build/typecheck,
changed-file lint, independent read-only review and built-app synthetic HTTP checks passed. No live Shopify
mutation or release was performed. The final Shopify acceptance check requires the separately authorized deploy
and retry of the affected drafts. Automatic active-editor version refresh remains outside this patch.


### D207 — A second address line with no letter or digit goes to DTDC empty (2026-12-10)

An order on 10 Dec 2026 stayed red after five tries: its buyer typed a lone "." as the second address line, and DTDC
answered "The remaining characters are insufficient after removing non-ASCII characters" for the whole parcel. The
consignment now sends `address_line_2` empty when it holds no letter or digit (any script), trimmed otherwise; an empty
line two is what every order without one already sends. The first line, name and city are unchanged. Rejected: editing
the order's address in Shopify each time (a live write per order, and the watcher reads it as an address change).


### D209 — Claude can look up any draft's pictures by SKU or handle (2026-12-12)

On 12 Dec 2026 Claude was asked to replace 27 pictures on twelve drafted bracelets and could replace only 15. The other
12 were pictures an operator had added in Loupe by hand: the agent could list pictures only by its own batch label
(`GET /api/agent/images?batch=`), so those pictures had no id it could name, although `replaces=<intake_id>` itself
works on any picture. `GET /api/agent/drafts?sku=<SKU>` (or `?handle=`) now returns the draft with every picture's
intake id, colour, position, version and Shopify media id, plus its variants and stock. A variant SKU such as
`BK820-C-BLACK` names its draft. Bearer AGENT_SECRET only, read only, no Shopify call. Rejected: a wider write
surface in the same change (stock, price, publish); each of those re-pushes to Shopify and needs its own rule.


### D210 — The draft lookup also hands Claude the phone photograph behind each picture (2026-12-13)

On 13 Dec 2026 a kada redo was drawn from the enhanced picture alone and came back as a finger ring: the enhanced
picture had lost the piece's true proportions, and the phone photograph could only be downloaded by the runner that
claimed its job. `GET /api/agent/drafts` now returns `raw_filename` and `raw_url` on each picture: a 20-minute signed
link to the photograph named by `intake_files.agent_source_photo_id`, or null when Loupe holds none (pictures uploaded
by hand). Read only. Rejected: re-claiming the old job to get its links (it changes the job's state).

### D211 — Shopify prices with GST, behind one shop switch `qimati.gst_inclusive` (2026-12-12)

Owner's decision, 12 Dec 2026: on a day he picks, Shopify prices include GST (3 %, 5 % on Jaipur Bags `JBG`) and the
checkout stops adding it. Staff still type the ex-GST price; `product_drafts.price_paise` stays ex-GST. The day is one
switch the storefront theme reads too: the shop metafield `qimati.gst_inclusive` (boolean), written by `switch.py`
(`metafieldsSet`, namespace `qimati`, key `gst_inclusive`, type boolean) in the Qimati SEO folder
`implementation/gst-inclusive-2026-12-12`, not by Loupe and not in Shopify admin. Not set or false = the behaviour before
D211, unchanged; true = `publishProduct` sends `inclusivePaise(price_paise, category prefix)` (`src/lib/publish/identity.ts`,
whole paise, rounded half up as `lift.py` does). Every price write goes through that one line: Publish, Save draft, the
D158 picture replace and the draft scripts. `src/lib/shopify/gst-switch.ts` reads the switch on every publish, never
cached, so this ships dormant. A read that fails, or a value other than true/false, throws a `GstSwitchError` inside the
publish: nothing goes to Shopify, a reserved draft is marked `failed` as for any Shopify failure, and the console says
"Could not read the GST switch (qimati.gst_inclusive); nothing was sent to Shopify. Try again." (a `ConsoleError`, from
`src/lib/console/publish.ts`). The two agent endpoints that receive a live Shopify price from the enhancer
(`/api/agent/restocks`, `/api/agent/images`) read the switch when a price came and store it ex-GST (`exclusivePaise`, the
SKU's prefix), so "Use suggestion" never adds GST twice. They never refuse an upload over the switch: unreadable, or a
suggested price with no restock SKU, stores the price empty (a missing price is not a guessed rule). Inclusive then
exclusive returns every price unchanged. Not set reads as off, and Loupe cannot tell that from a metafield its token
cannot see. Rejected: an env flag (a restart on the day, and it can disagree with the theme); caching the switch (a
running script would keep the old rule).

Rollout: lifting the prices already on Shopify is a separate script outside Loupe (`lift.py`); it must cover Shopify DRAFT
products too and be safe to run twice. On the day: freeze Loupe publishing (stop the Canada runner, no armed
`publish-category-at --apply`, no Publish, Save draft or enhance push), lift, `switch.py inclusive on`, change the checkout
tax, then one read of `readGstInclusive()` with Loupe's own token must return true, then unfreeze. A write in that window
strands a product at the ex-GST price or lifts it twice; a restock posted between lift and switch keeps Shopify's new
price as if it were ex-GST, and "Use suggestion" adds GST again. After the switch, run scripts only from a worktree that
contains D211 (`git merge-base --is-ancestor <D211 commit>
HEAD`): every older worktree publishes through its own old `publish-product.ts`, the bag scripts included (their D211
version is branch `claude/bag-draft-scripts-gst`). An armed `publish-category-at --apply` reads the switch at each
publish, but only once it runs this code.

### D212 — A slip batch is printed, and its orders In progress, only once the printer confirms it (2026-12-14)

On 14 Dec 2026 a batch of 16 slips (the second print job of one run on the office PC's kiosk Chrome) was marked printed
and its orders In progress when the page handed it to the browser's print, and no paper came out. Owner's rule that day:
"printed" and In progress mean the printer confirmed the job, not Chrome's hand-off. A watcher on the office PC reports
each Windows print job to the office print relay (`GET /system/printer?since=`, one line per job: `printing`, `stuck`,
`printed`, `failed`, `cancelled`, `unknown`; `watch_seen` its last post). Behind `PAPER_WATCH=on` (and the relay set);
off, every path is as before and the code reads none of the new columns, with two deliberate exceptions: the job name
(below), and a page whose acknowledgement fails and whose server cannot be reached waits up to 10 minutes retrying it
instead of handing the next job (an answer of `off`, or a server without the paper route, goes on at once as before).

The rule behind every case (lead, after the review of 14 Dec): Loupe prints a batch again by itself only when it
positively knows no paper exists; in every doubtful case a person decides, and the owner is told by the 15-minute alert.
A duplicate batch on paper is worse than a click.

- **Job name:** while a batch's document prints, the top page's title is `Qimati slips <batch id>` (kiosk Chrome names
  the Windows job after it, proven on the office PC); the page's title comes back 3 s after `print()` returns, on every
  path. Every other print of the page has its own name too, naming no batch: the hold list `Qimati hold list`, a one-order
  reprint (Reprint, or Print one of a printed order) `Qimati reprint <order number>`; so a queue job under the page's own tab
  title ("Fulfilment", the ship face's label, pinned by a test to the page's real title) can only be a Loupe print whose
  name did not take. The name is set with the switch off too, on purpose: the watcher's lines can be compared with the
  batches before the switch is turned on.
- **Hand-off is not paper:** `POST /api/slips/<batch>/ack` (same URL) records the hand-off (`slip_hand`), `slips.handed`,
  answers 202 and leaves `acked_at`. A hand-off is one thing however often its acknowledgement is sent or lands: the page
  makes one id per hand-off (`X-Loupe-Hand`) and says how long ago it happened (`X-Loupe-Hand-Age`); `slip_hand` is
  idempotent on the id and dates the hand-off at its own moment (Loupe's clock when the acknowledgement arrives, taken
  before the sign-in check and the relay read, less the age; at most a day, never before the batch was made), so the missing window, the unnamed-line cut-off and the 15-minute alert count from the real
  hand-off. Its first landing alone sets whether the office PC's own page sent it (`X-Loupe-Office`) and whether a relay
  read then (2 s at most) showed the watcher not alive; a read that fails is "not known yet", never blind. `acked_at` means settled:
  on paper by the printer's word (`slips.paper`) or a person's "Paper came out" (`slips.paper_by_hand`), or closed (below).
  An ack without `X-Loupe-Named` comes from a page opened before this build: on paper and marked now
  (`slips.paper_unwatched`), as before.
- **No In progress before paper:** the print request and the batch reprint mark nothing; the confirmation marks the
  batch's first slips, releases and added parts through `markRecovered` (one report per order, the print's note, a failure
  kept for Retry marking; Shopify unread = every one kept failed). The step that puts the batch on paper (`slip_confirm`)
  stores the orders it is about to mark as pending ("Not marked yet: … Press Retry marking."), so a restart before the
  marks leaves them under Retry marking, and two confirmations at once mark once. With the first slip no longer marking at
  the request, any page of the batch marks its order when that order is not In progress at all yet (an address, courier or
  club page whose first slip's batch was closed or left it out); a page that does not mark leaves an order already In
  progress as it is, so an edit's added part stays OPEN until its own page (point 39). Held is judged by the mark the page
  printed with (`slip_pages.printed_mark`): a page that printed HOLD never marks. An order Loupe still holds (`held_at` set:
  its release has not printed) is never marked through another page, so a release that waits for its carrying slip's
  paper keeps its order out of In progress even when its Order edited page prints. Never an order a reprint document of the batch left out
  (`slip_batches.left_out`, recorded when the document is served): which document came out cannot be told once there were
  two, and such an order has, or will get, its own newer page. A pending or failed mark shows in Dispatch's red list ("In
  progress mark failed", with its reason) whatever batch it belongs to, and on Print slips under Retry marking of the batch
  that made the order's slip row while that batch is among the twelve listed; past them, mark it In progress in Shopify by
  hand. A reprint that can print nothing closes the batch with no
  paper (`paper.state = closed`, `slips.closed`, shown as closed, nothing marked). A quiet release (R4.5) has no paper of
  its own and is marked at once only when the slip it rides on is on paper (its latest batch acknowledged and not closed,
  `onPaper`); otherwise it waits red `wait` ("Rides on Qimati…, whose slip is not on paper yet") and is decided again at a
  later print, by which time that batch is settled. Nothing else about it changes.
- **Settle (`src/lib/slips/paper-watch.ts`):** reads the relay's last 30 minutes and settles every batch with slips not
  on paper, handed or not. Any named job printed = on paper. A named job in the queue = printing or stuck, never printed
  again meanwhile. A named job of the office PC's own hand-off that failed or was cancelled with no page out may print
  again; any page out, `unknown`, or a hand-off from another computer = a person decides. No named job: `waiting` for 90 s
  plus 4 s a slip after the last hand-off (`MISSING_BASE_S`, `MISSING_PER_SLIP_S`, plus `CLOCK_MARGIN_S` = 30 s, since the
  relay's, the database's and Loupe's clocks are compared on the NTP assumption), then `missing` (may print again) only if
  the hand-off was the office PC's own, the watcher was alive at it and never quiet since (`blind` is sticky), it spoke
  the whole window after the hand-off, and no job Windows logged without a name (`log#…`), nor a queue job under the page's
  own tab title (a Loupe print whose job name did not take), came out since. A job belongs to the hand-off before the
  moment Loupe first saw it (`paper.first`), even when a settle saw it before that hand-off's acknowledgement landed; a job
  first seen up to 20 s before a hand-off's recorded moment still belongs to it (`HAND_SLACK_S`: the acknowledgement's own
  time makes the moment late, and wider errs safe: an earlier hand-off left without its job turns a failed job into a
  person's call, never a reprint). An
  unreadable relay is not a watcher that is off: nothing sticks, a word already given stays, the batch waits inside its
  window, and past it a person decides only for as long as the relay stays unreadable (its word goes once the relay reads;
  the owner hears at most once an hour). This rests on the watcher (lead, 14 Dec): it keeps the lines it could not post (the
  last 500, in memory) and sends them again once the relay answers, the first good post carrying both the lines and the sign
  of life; the relay keeps its lines across a restart; after a restart the watcher reads the Windows log ten minutes back.
  Its ceiling: a relay outage during which the watcher also restarts and more than ten minutes pass can lose a job's line,
  and that batch can then be called missing. A hand-off the
  watcher may have missed (blind, or the watcher off now) and one from another computer wait the same window on Loupe's
  own clock, so the page still never hands two jobs back to back, then a person decides, each with its own sentence. A hand-off whose job never showed
  makes a later failed job of the batch ambiguous: a person decides. A job the watcher tells again from the Windows log
  after a restart (`log#N@t`, lead, 15 Dec) belongs to the hand-off of the queue line it is proven to be: the same job
  number, and t between that line's submission and its last word (`at`), both on the office PC's clock, a second or two
  allowed for rounding; Windows gives a number out again only after a spooler restart, so a number alone proves nothing. A
  failed or cancelled `log#` line whose number another job of the batch carries, and not proven that job by a line in the
  read, is a person's call; a batch known only from a `log#` line settles as before. A hand-off older than the window: a job in the queue
  whose line left it was lost sight of, everything else is too old to check; both = a person decides. "Lost sight of" rests
  on the watcher telling every job still in the queue again at least every 5 minutes (lead, 14 Dec), well inside the
  30-minute window, so a job still queued always has a line in the read. A batch never
  handed is settled by a named line only (in the queue stops its automatic print, printed confirms it); with no line, 15
  minutes after it was made it reads "never reached the printer as far as Loupe knows" and the office PC still prints it
  at its next read, as before D212. Either way it gets the 15-minute alert once (`age:<batch>:0`), counted from when it was
  made, so a page that froze before its acknowledgement landed never leaves a batch without a clock. No line filter on
  time: the batch id is unique. The office PC prints a batch again by itself at most 3 times after the first hand-off,
  then the owner hears once. Hard rule 5: a batch still not on paper 15 minutes after its last hand-off
  (`NOT_ON_PAPER_ALERT_S`), whatever its state, raises one `not_on_paper` alert for that hand-off (key
  `age:<batch>:<hand-off count>`), none while the three-tries or the watcher-off alert covers it. The settle runs on every
  Print slips read (only for an operator: it waits for the app_users check, memoised per request, so no extra round
  trip), whenever a page waits on a batch, on each reprint request, and on the 3-minute order-watch timed job after the
  watch (at most 60 s, never past 110 s of the run; its failure only adds `paper.error` to the answer). The 5-minute alerts
  job was not chosen: a run may use most of its 285 s on slow doors.
- **Reprints:** the office PC's own reprint of a batch not on paper sends `X-Loupe-Auto`; the server settles that batch
  then and refuses (409, the batch's own sentence) unless it may print again by itself at that moment, so a read's list
  minutes old after the waits before it never prints a batch that came out meanwhile. A person's Print now and Reprint
  are refused, and their buttons off, while a job of the batch may be on its way (printing, stuck, waiting); a batch on
  paper reprints as before. A one-order reprint is refused while the order's own slip (its latest page that makes the
  slip, never an add-on such as a second box) is not confirmed on paper (its sentence points to Not on paper), or names the
  closed batch when that slip's batch was closed with no paper. The Not on paper list says how many more batches it does not show. Every read the watch
  depends on names its columns (`loadBatch` reads them too); tests run those reads on a stand-in that answers like PostgREST.
- **The page waits:** after a hand-off the page asks for the printer's word every 2 s (shown as it comes) until it is
  final for now or 10 minutes pass on the page's clock from the hand-off, however slow each answer; a failed acknowledgement
  is tried again inside that wait, with the same hand-off id. The next print of a run or read starts only then, so two jobs are never handed back to back.

An order edited while its first slip waits for the printer: the watcher sets the order's `edited` flag whenever its lines
differ from the slip's, whatever its fulfilment state, and the scan and By hand refuse an edited order at every door until
an Order edited page prints. That page is queued (R5.3) only once a fulfilment order is In progress, that is after the
confirmation marks the order; the confirmation marks the added items In progress with the rest (they are on the same OPEN
fulfilment order), but nothing of the order is fulfilled before its Order edited page prints.

Rollout order: migration `20261214170000_paper_watch.sql`, deploy, reload the office PC's Print slips page, then
`PAPER_WATCH=on` and restart. Turning it off, or rolling back past D212, with batches handed and not confirmed lists them
as not on paper again and the office PC prints them again: confirm them by hand first. Rejected: polling the relay from
the browser (the token stays on the server); counting the hand-off as paper with the watch as a check after (the 14 Dec
batch would have been In progress for minutes with no paper).

### D214 — The Demand page is removed (2026-12-15)

Owner, 15 Dec 2026: "Remove the sold out section of Jaipur Bags and demand section of loupe". The `/demand` page (D188),
its read of the account service's `GET /loupe/wants`, its sidebar entry and its two tests are deleted. The theme's
"Want this?" button and the Out of stock rows on the bags page go the same day, so nothing new is asked for. The account
service keeps its table and its two addresses; `ACCOUNT_WANTS_URL` and `ACCOUNT_WANTS_SECRET` in the server's env file are
no longer read and may stay.

### D215 — The released page is only the order and its label; a late hold keeps its number until 09:00 (2026-12-16)

Package P1 of the fulfilment-without-the-scan build (`fulfil-auto-2026-12-16/DESIGN.md`). Two switches, both off by default.

**`RELEASE_STRIP=on` (R4.5 as the owner changed it on 16 Dec: "just print order ID : XXXX hold -> in progress and the label,
not the whole packing slip").** `render.ts` `slip()`: a `released` page prints `Order ID: Qimati<n>   Hold -> In progress` on
top, the strip (its club words and courier) and the head: the courier's label block for DTDC X and Delhivery, else the old
header (order barcode, order, Ship to; a rider's "Travels with"). No items table, photos or notes. The switch is read once,
when the page settles (`print.ts`): the page records `detail.bare` (the existing JSON, no migration), and the page is drawn
bare, and `firstPrintedOf(…, paper)` skips it, from that record, so "N more lines on the slip printed <date>" never names a
page without items and a reprint shows what printed, whatever the switch says later (review, defect 4). `firstPrinted`, the
club rules' date (paper.ts), still counts it: the parcel exists and is labelled. It also records `detail.dead`: the order's
own number on its last label that reached paper (`paperNumberOf`: the latest slip, released, address, courier or club page in
a batch that booked one), when that number is cancelled now. Under the top line a page with a number of its own then says
"Paste this label over the old one."; a rider, D tracking, Tirupati, India Post, International or a roll sticker says "Take
the old label off." A number that never reached paper (a stale booking) gives no line (review, defect 3); nor does an order
printed before D192, which has no pages (known limit). The quiet release (D202), an `added` page printed with the release
and every other page are unchanged. Reprint one order still prints the order's full slip, as before.

**`AUTO_FULFIL=on` (partner review 2, risk 1).** `react.ts` `lateHold()`: a hold first seen (`held_at`, or now on the first
sighting) from 16:30 IST for a DTDC number or 11:30 IST for a Delhivery one (its pickups come from 11:55) until 09:00 the next
morning, on a number whose own slip printed before that time that day or earlier, is not cancelled before that 09:00. "Its
own slip": when the page that booked that number printed (`WatchRow.booked`, read by the watcher from `slip_pages` with the
switch on); a number whose page is not found never waits (review, defect 2). Any day is a possible pickup day, the print day
included, so every deferral ends before the next pickup. The first sighting raises `hold_after_cutoff` at once, office open
or not, under a key that names the numbers it holds back (`hold_after_cutoff:<n>:<window day>:<numbers>`), so a later hold
on a number booked since is told under R4.8's own key and not dropped as a repeat; its words: "Qimati<n> was put
on hold after 4:30 pm (11:30 am)." / "If the parcel is still in the office, take it out." / "Its DTDC number … is cancelled
tomorrow (this) morning if the courier never scans it." With the switch on that kind goes to the team's door too
(`ALERT_CHANNELS` getter; R4.8's own after-cutoff alerts as well): no new kind, as `flow_alerts.kind` is checked by the database;
the Day tab titles that kind "Late hold" (defect 5). From 09:00 the watcher's next read
of the row (the 30-minute sweep reads every row with a live number) cancels as R4.1. A hold before the pickup time, a row
printed at or after it, a parcel with no number of its own, the switch off or `shadow`: as before.

After the merge with P3 (review, defect 1): the switch is `serverEnv.autoFulfil === 'on'`, read by the watcher and passed to
`react` in its context (react stays pure; `alerts.ts` adds the team channel, as `flow/types.ts` is imported by a client
screen). When a late hold's wait has ended, `react` answers `ask` instead of a cancel, and the watcher reads P3's strict
proof (`pickedUp`, through `proofReader` in `couriers/index.ts`) first. Proven: not cancelled; the number stays live and is
kept as a `picked_up` row of `number_cancels` (R4.3's state, no migration), so later sweeps read nothing; the owner and the
team get `picked_up_while_cancelling` ("... but DTDC has the parcel (event, time). Its number ... is not cancelled. Ask the
owner."). Unknown: not cancelled, read again at the next sweep, and the owner gets `cancel_failed` "could not be read" once a
day. Unproven: cancelled as R4.1. A release of a number the guard kept (`book.ts` `keptLive`, before `REPLACES`) asks the
courier too, through `PrintDeps.pickedUp`, given by the print route only with the switch on: proven, no cancel, no booking
and no page, the page settled as a quiet release (D202's way) so the order goes In progress and P3 fulfils it; unknown, the
page waits red (`PROOF_UNREAD`) for the next print; unproven, as before, but only from the 09:00 that ends the hold's wait
(re-check 3: a parcel in the van reads unproven for up to 3.43 h), so before it the page waits red too (`PROOF_MORNING`).
After re-check 3: these pages are red kind `check` with plain words ("Waits for the courier's status. Loupe asks again by
itself." / "Waits for the courier's morning status (from 9:00 am)."; Print slips: "Waits for the courier"); the read passes
the print request's deadline and a 4 s limit per courier call; a release asks about every box and is quiet only when all are
proven; a number proven at release is kept like the watcher's, and with the switch on `requestCancel` answers `kept` for a
kept number (nothing cancelled or moved, one alert "<order>'s parcel is already with <courier> (<number>). Loupe changed
nothing. Ask the owner."), so a page that wanted it gone stops red rather than books a second number. While a kept number's
release has not settled (its row keeps `held_at` and the number), the club rules count that order as held (`keptBack` in
paper.ts: `clubMember`, `customerParcel`): nothing rides on it, R3.7 and the bag rule never cancel it. Rejected: a new alert kind (needs a migration);
deferring without an end (loses R4.1's net); checking proof in the cancel queue (by then the number is off the slip, and a
hold's cancel there cannot be told from a late hold's).

Seams (partner review 3), switch on only. A: a kept-back order's whole parcel is frozen (`frozen` in paper.ts, used by
`club` and `customerParcel`): an order riding on its number is never taken into a new parcel nor re-pointed. B: when a late
hold's wait ends, one `ask` names every live number of the order: all proven keep all; any not read waits; all unproven
cancel all; some proven and some not keep all, cancel nothing, and tell the owner and the team "one box is with the courier,
one is not. Ask the owner." C: `requestCancel` (cancels.ts) is the one place every automatic cancel passes; its
`lateChange` (with `lateCancel` beside `lateHold`) holds back a number whose page printed before a pickup it could have gone
with: in the night after it, no cancel and nothing moved ('morning', one `hold_after_cutoff` alert naming the reason); by day
after such a night, the courier first (proven: kept, 'kept'; not read: 'unread'; unproven: as before). Its page waits red
(`Waits` in book.ts: PROOF_MORNING "Changed after the pickup time. Waits for the courier's morning status (from 9:00 am)." /
PROOF_UNREAD), Reprint says so and queues nothing, and the watcher does not settle a cancelled order's row while its cancel
waits. The owner's Change courier and Send again pass `deliberate`. (`lateChange` decided per number then; since round 4,
item 3, it decides per order.) D: a hold first seen on a printed rider
tells the owner and the team at once, at any hour: "Qimati<B> was put on hold. Take its pieces out of Qimati<A>'s parcel
(<number>)."

After re-check 4: a pass whose carrier cancel waited or was kept queues no `club` page for its riders (`run` in watch.ts);
when the cancel goes later the riders' page follows from the watcher's next pass, or from the waiting address page that
cancels first at print (`cancelOwn` reads the rows riding on the number: after an address change they are another person's,
so not in the print's own orders). A kept number's alert names its riders ("Also in that parcel: ..."). `lateChange`'s
'unread' raises `cancel_failed:<courier>:<number>:unread:<day>` once a day ("...could not be read from <courier>; nothing
was cancelled." / "Loupe asks again by itself."); an alert may ask for the team too (`team`), as both unread alerts do,
while R4.3's give-up stays the owner's. Inside a print request the read stops at the request's deadline (`until`). P3's
d9e63a7 (no-batch pages are never late pages) is confirmed on P1's own next-morning quiet settle.

The departure window (partner round 4, the lead's one model): without the hand-over scan Loupe cannot know a parcel has left
until the courier's first scan (lag up to 3.4 h), so with AUTO_FULFIL on, from the first moment a parcel can have left until
the courier answers, it is frozen: nothing cancels, rebooks, joins or leaves by itself; every change alerts and waits for the
morning read or a person. The window is [`DTDC_WINDOW_FROM` 15:00 (pickup scans from 15:54) | `DELHIVERY_WINDOW_FROM` 11:30,
the next 09:00) and covers every number whose booking page printed before the change; no print time is protected, never a
bypass (`lateHold`, `lateCancel`). The cancel executor reads P3's proof once before any cancel goes to a courier (automatic,
queued earlier, or the owner's buttons): proven is never sent, kept, and told. `lateChange` decides on all of an order's live
numbers at once (rule B; all unproven cancels all from one answer). Inside the window `frozen` covers any parcel printed
before now whatever its marks, and a kept number at any hour: a new order of the same customer books its own number (R3.2
in place of R3.3 while the parcel may have left: R3.6's "has left = fulfilled" no longer holds once the scan is gone; the
owner's word is needed before the switch goes on), and no club rule takes a carrier or rider out. A frozen rider's own
address, release and club pages wait like its parcel's change (`rideWaits`: PROOF_MORNING, by day the courier first), and
tell the owner and the team once; a rider held in the window gets a second alert line ("If the parcel has already left,
tell the owner.") and keeps its hold mark until the morning read, so P3 leaves its parcel to a person.

After re-check 5: a parcel exposed to last night's window (`lateCancel` 'ask': printed before this morning's 09:00, not kept,
not fulfilled) stays frozen until a morning courier read says unproven; proven stays frozen (the job or a person fulfils it).
The read is the print request's own (`morningReads`, before any club rule): one call per courier at the request's deadline,
as the release's read, once per number per request (`Ctx.proofs`, shared with `rideWaits`); while it is not known, the new
order books its own number, as inside the window. The kept alert is keyed per order, and a mixed answer is told under it, so
one parcel makes one alert. The lead's ruling: an order booked alone only because the customer's other parcel on its courier is
frozen is its own parcel, so it prints PACK (never a CLUB mark with no partner) and, in the strip's existing `words` slot when
free, "Same customer as Qimati<A>. Pack this one separately; do not put it in Qimati<A>'s parcel." (`alone` in book.ts; re-check 6:
"may have left" read wrong while A is still on the table). The print's mark
counts and P3 (one order in its parcel) count it as PACK; the Day tab counts no marks. QC's club pill follows the printed slip
(the lead's ruling): the strip records `apart` (the frozen parcels' carriers), a later page that makes it ride removes it, and
with the switch on QC leaves such an order out of every club unless an order rides on it since. A rider's page riding on a
parcel this request booked is never held back (not on paper yet), as `frozen` and `morningReads` already did.
Known limits: the print screen's pre-print preview still groups a frozen-out order with its customer as CLUB (it is the
packing-list rules' guess before any courier read; the printed slip, the batch and QC say PACK). A cancel this request asks
of a number it booked moments ago (R3.7, the bag rule) is still judged as if on paper: by day one extra courier read, in the
window a wait until the morning (rare; `cancelOwn` could pass such a number as not on paper).

Partner round 5 (switch on only): every proof read that decides a parcel asks about the whole order, main and boxes
(`parcelOf().numbers`; `morningReads`, `frozen`, `rideWaits`): one box proven or not read keeps it shut, only all unproven
opens it; a rider of a kept parcel never books by its own page (red KEPT, a person decides), its carrier's row read for the
page when the rider is another customer now. The cancel executor decides per order (`orderCancels`: one proven or kept
number keeps every box, one alert per order) and obeys the window as a request does (`booked`: inside it nothing is sent and
no courier read, the row waits until 09:00 with one alert; from 09:00 after an exposure only an unproven read sends it,
not read waits with the daily "could not be read"). A quiet release saves its kept number before it settles, so a failed
save leaves the page red (KEEP_FAILED) and the hold mark on. No silent delay: a rider's page waiting with the courier
unread is told, and a printed rider cancelled before it left is told at once ("Take its pieces out of ...").
Known limits: a number the executor keeps was already moved off its slip by the request (`flow_request_cancel`), so the slip
reads it as cancelled and a replacement page may already have booked; moving it back needs a guarded SQL write (a
migration). Until then the executor's alert tells the owner what to do (re-check 7): "Qimati<N>'s parcel is already with
<courier> on <X> (the label that left)." / "Its cancel was not sent." / "Why it was to be cancelled: <reason>." / then, for an
address or courier change only, "Fulfil Qimati<N> in Shopify with <X>, and cancel the unused booking <Y>." (Y only when the
slip carries another live number, `liveOf`); for an order cancelled in Shopify, put on hold or moved by a club rule, "Ask
the owner." (final look). A parcel only partly with the courier is never told to be fulfilled (partner round 6): "One box of
Qimati<N> is with <courier> (<X1>), the other is not (<X2>)." / "Nothing was cancelled." / the reason / "Ask the owner.". After re-check 7 a cancel the window
held starts its 2 hours of refusals at the 09:00 that released it (`lastMorning`: every attempt inside a window is held,
so a row requested before the last 09:00 and still due after it was released then). The owner's own Change courier and
Send again cancels are still held by the executor's window like any other: the row carries no `deliberate` mark (the
reason column's check has no owner value, and the print's own cancels carry a person as created_by too), so telling them
apart needs a column or a reason value: a migration, to go with the slip write above. A rider page stopped KEPT is told
once; KEEP_FAILED once a day.

The last check on paper (lead's decision, 16 Dec, and the owner's answers of 16 Dec, 22:10; AUTO_FULFIL exactly on only, no
migration). `flow/last-check.ts`: every parcel Loupe booked (P3's `parcelsOf` over every unsettled slip row) goes through P3's
`dryScan` (the scan engine on reads only), and every order In progress whose only numbers are cancelled (`numberCancelled`, the
scan's own "This number was cancelled" stop: Qimati10200, scanned twice on 15 Dec) is read. Every packed parcel sits in one stack
and held parcels are kept apart (owner), so the paper carries only the parcels a person must pull out: each line the parcel's
order number, the tracking number on its label (a cancelled one for Qimati10200's case), the reason in fixed words ("<order>
<reason>" for another order of the parcel) and one action, "Take it out of the packed stack. Put it with the hold parcels.", in
two sections sorted by courier then order number: Keep back (the scan stops it; cancelled, on hold, unpaid, address changed,
edited, cancelled number, else "ask the owner"; or an order of it the scan would take out: the whole parcel comes out, no piece
is taken out at the stack) and Pages not printed yet (a page of an order of it still to print, by its top line, for pages whose
parcel is in the stack: not a release or a re-send, whose parcel is outside it). A parcel that may go is never on the paper (no
"Check first": an R7.8 partner, one the scan leaves out, one sent already). The orders are read ahead 25 a call
(`readDispatchOrders`, the scan's own fragment) and the engine's `readOrder` answers from them; a refused batch call ends batching
for the run. Every read is bounded by the check's time (70 s inside the 4:30 pm list, 240 s for a courier's check): a parcel not
reached, or whose read failed or hung, is counted, the paper says "The check could not be completed: <n> parcels not checked."
and one alert (`hold_list_unchecked`, `team`) goes; a check that read nothing says so. The 4:30 pm list gains the sections on top
(an order already on today's sections stays there, once); its gap is kept in `order_flow_state` (`last_check:all:<day>`) and
read back with the list, so a list with nothing but the gap still prints and sends no "Hold list: none today"; the office PC
prints only the list the 16:31 cron made. Each courier's own check (`DELHIVERY_CHECK_AT` 10:30, `DTDC_CHECK_AT` 15:15, IST, the
owner's times; none on Sunday; one route, `/api/cron/last-check`, made once a day, a missed minute still runs within the hour)
prints from the office PC's Print slips page ("DTDC · BEFORE THE PICKUP") only when it has a line or a gap, its one copy claimed
in `order_flow_state` (`last_check:<courier>:<day>:printed`); an empty check prints and sends nothing; after 4:30 pm the hold
list carries the lines. Switch not on: no check, no read, and the hold list and its paper byte for byte as before (fixture test).
Known limits: a change after the paper printed is the alerts' and the window's; a parcel already proven picked up still shows
when its order is held (its alert has gone already); a re-sent parcel is not checked; the gap alert reuses the kind "Hold list
not checked" (a new kind needs a migration); whether Shopify takes 25 dispatch orders in one call (its query cost cap) is not yet
seen on the real store: if it refuses, the run reads one by one and may run out of its time.

The owner's times (16 Dec): Delhivery picks up between 11:00 and 14:00, so its window opens at 10:45 (`DELHIVERY_WINDOW_FROM`;
P3's `LEAVES_FROM` follows the shared constant); the DTDC partner once came between 15:30 and 16:00, so DTDC's stays at 15:00.
There is never a pickup on Sunday: no window opens that day (`pickupDay`), and a parcel on paper before Saturday's window closed is
still asked about first on Sunday evening and Monday morning (`lateCancel` reads back to the last window that opened). Club rule
4a after the owner's answer: inside the window before 4:30 pm a printed parcel is no longer frozen outright; this request's own
courier read decides, as for a parcel exposed to last night's window (`readsAtPrint`): every number unproven opens it (the day's
club rules, R3.3; with a held carrier R3.4 moves its rider into the new parcel, as by day), proven or unknown keeps it shut (own
number, PACK, the line). From 4:30 pm inside the window it stays shut as built; kept numbers and kept-back orders at any hour.
Ruling 5 (the owner, 16 Dec 22:30; AUTO_FULFIL on): pieces are never taken out of a clubbed parcel; its newest order (the highest
order number among its carrier and riders) decides for the whole parcel. The watcher (`react`, a rider's parcel read as
`parcelOrders`): the newest held, rider or carrier, tells the owner and the team at once, at any hour, "Qimati<B> is on hold and
is packed in Qimati<A>'s parcel (<number>). Keep the whole parcel back." (a carrier: "Qimati<A> is on hold; Qimati<…> are packed
in its parcel (<number>)."), inside the window with "If the parcel has already left, tell the owner.", a carrier's number going
as before and its wait said in the same alert; an older order held (a hold, never one merely not fully paid: R1.3, it does not
ship and keeps the rules from before, lead 16 Dec) while the newest is In progress and not held is cancelled, told and marked in nothing (until now an older carrier's number was cancelled, R3.8, and the whole parcel
waited), so the parcel goes complete and P3's job releases the hold; an older order whose newest does not go says nothing, the
newest's own row speaks. A printed rider cancelled: "Qimati<B> was cancelled and is packed in Qimati<A>'s parcel (<number>).
Keep the whole parcel back. Ask the owner." The last check names a parcel for its newest held, for any order cancelled or not fully
paid, never for an older one held while the newest goes. Unchanged: the scan's own partner lines, By hand, QC and Find still say "take its
items out" (not this package's words); today's hold list may still list an older held order that now leaves complete.

### D217 — Fulfilment from the courier's scan (2026-12-16, package P3, dormant until AUTO_FULFIL)

Owner, 16 Dec 2026, for the 17 Dec launch: fulfilment without the staff scan, "as less human input needed as possible".
Design brief `Qimati SHIPPING/fulfil-auto-2026-12-16/DESIGN.md` (P3); it changes R6.1 and R6.7. New code decides WHEN a
parcel is fulfilled; the scan engine of D191 (`scanParcel`) fulfils it, with the actor `courier scan`. On any
doubt nothing is fulfilled and the owner gets an alert: a missed fulfilment costs a line, a wrong one tells a customer a lie.

- **Proof (`src/lib/couriers/proof.ts`, pure).** The courier's full trail, read by a new call beside `track` (which stays
  loose: it only shows and alerts). Exact lists built from the real trails of 8 to 16 Dec (352 DTDC X numbers fulfilled
  8 to 15 Dec, 67 more of the series, 20 Delhivery waybills, the live watch of 16 Dec); every type found is classified:
  - DTDC proof: `pickup_completed` (first proof of 336 of 349), `booked_at_hub` (the other 13, which never showed
    `pickup_completed`), `inscan_at_hub`, `intransittohub`, `reachedathub`, `accept`, `attempted`, `delivered`. Not proof:
    `softdata_upload`, `pickup_awaited`, `pickup_scheduled`, `assigned_to_hub`, `pickup_accepted`, `pickup_arrival`,
    `not_picked_up` (all seen on parcels still in the office), and `return_to_branch`, `rtb_manifested`, `Unable to Deliver
    Today` (the delivery branch after a failed try, always followed by another try; seen only after a proof). Never proof,
    whatever else the trail says: `cancelled`. `outfordelivery` is seen only as the top-level status and is allowed there.
  - Delhivery (`ScanType:StatusCode`) proof: `UD:X-PPOM` "Shipment picked up" (first proof of all 20) and every scan after
    it inside Delhivery: `X-PIOM X-DWS S-XIN X-DBL1F X-DLL2F X-OLL4F X-ILL2F X-ILL1F X-IBD3F CS-CSL X-OLL2F X-UNEX X-DDD3FD
    ST-114 DLYLH-104 DLYLH-105 DLYLH-126 DLYLH-133 DLYLH-136 DLYLH-152 DLYDC-101 S-MAR S-TAT2` (all UD) and `DL:EOD-38`. Not
    proof: the Manifested scans `X-UCI`, `FMPUR-101`, `FMEOD-152`, `DTUP-203`. Never proof: scan types `RT`, `PU`, `CN`.
  - A type on no list is unknown: never proof, flagged. A first proof older than the print of the page that booked the
    number (the slip row's print before the print queue) is never this parcel's.
- **The job (`src/lib/dispatch/auto.ts`, `autoFulfil`).** Every live number of a carrying slip that an unsettled slip row
  still waits on (so a partner that failed after its carrying order went is looked at again), booked in the last 8 days,
  newest first, 20 at a time: DTDC two calls at a time with the morning check's passes (`readStates`, now in
  `couriers/proof.ts`), Delhivery 50 a call, the longest unread first (never asked: the oldest booking first), so no parcel
  is starved. DTDC is read from 16:35 IST and at the 08:50 run only (its pickups came 15:54 to 20:45), never while the office
  books and prints on the same key (until 16:30): as the jobs fire, the first evening DTDC read is the 16:40 run, the 16:30
  run reads none. A run starts nothing after 270 s; what is left keeps its state for the next run.
- **Clubs and boxes (owner, 16 Dec, through the lead; `CLUBS_BY_JOB = true`).** No scanning at hand-over at all, not even
  for a club or two boxes ("it would increase the chances of errors, some might get missed"), so the job sends a parcel of
  several orders or boxes too, but only when every order in it passes every check; one order that fails stops the whole
  parcel, the carrying order too, with one alert that names the parcel, the order, the reason and what to do. A number is
  fulfilled only when (1) every number of the parcel, boxes too, is proven (one box proven, it waits); (2) the engine, run
  on reads only (every write held back, `dryScan`), would fulfil the carrying order at once, or confirm a parcel whose other
  orders are all In progress (`fulfil`), older and held at or after print (`release`, `lifted`) or already sent with this
  number; (3) the parcel's newest order is not on hold and carries no hold mark (`held_at`: on hold, or its release page has
  not printed yet, the partner's failure 1) and no hold noticed after its slip (owner, 16 Dec 22:30: the newest order
  decides; see below), and no number of the parcel was kept live by the late-hold guard (a `picked_up` cancel row); (4) no order about to be sent had a page printed
  in a later print than the page that booked the number and less than 2 hours before the courier's pickup scan
  (`pickup_completed`, `UD:X-PPOM`), or 4 hours before any later first proof (a hub inscan came up to 3.44 h after the
  hand-over), or after it: a rider joined, items added, a hold released into the box; a page settled quietly with no paper
  (no batch: P1's proven release) never counts. Then the engine runs live (the confirm handed back as the desk's tap
  would), with re-send changes refused outright and hold releases let through only for the fulfilment orders the job
  checked (an older order). Named first when several orders fail: the newest order's hold, then a kept
  number, then the other reasons in the engine's own words. `CLUBS_BY_JOB = false` would make every club or parcel of boxes
  an alert for the Type box.
- **The newest order decides (owner, 16 Dec 22:30, from how the floor works: pieces are never taken out of a clubbed
  parcel).** The newest order is the highest order number among the orders the engine puts in the parcel (the carrying
  order and every partner or rider; on a stop, the orders it read), never one the slip recorded as held at print that is
  newer than the carrying order and does not ride on it (it keeps its own slip). The order number decides, never a print
  time. Newest In progress and free: the whole parcel goes, no alert, though an older order is on hold. An older order held
  at print goes on its `release` line (the engine releases its Other holds at the send, after the carrying order, as at a
  person's confirm; the live engine refuses any other fulfilment order) or its `lifted` line; an older order's hold mark or
  hold notice stops nothing. Newest on hold, or with a hold mark or a hold noticed after its slip (at the check, or read
  again just before the send): nothing is fulfilled, and a club gets one alert to the owner and the team: "QimatiB is on
  hold and is packed in QimatiA's parcel (<number>). Keep the whole parcel back." (B carrying the number: "QimatiB is on
  hold, and QimatiC is packed in its parcel (<number>)."); one order alone keeps its words.
- **Held after print (owner, 16 Dec).** With the newest free, an older order goes even when it carries the number.
  Only the courier job asks for `releaseOlder`. The engine releases its named Other holds as for R7.8, reads it again
  and fulfils it with the parcel's number. A note or tag alone on an older order In progress needs no release.
  One failure alert names what went and what did not. Staff scans keep R7.8. Shadow records `send` and the orders
  it would release, and sends nothing.
- **Never automatic, an alert instead** (kind `left_without_scan`, the owner's bot, key
  `left_without_scan:auto:<order>:<number>:<reason>`, so one per parcel, number and reason): any stop of the engine; the
  newest order on hold, with a hold mark or a hold notice, or a number kept live; an older order on hold the engine cannot
  release; a partner out or skipped; a cancel or return leg in the trail; a proof older than the booking; the slip's courier against the number's
  shape; a late page;
  Shopify not confirming; a parcel whose checks failed on 3 runs in a row (its own key, `:errors`). Each alert's last line
  says what works: a late page, check the pieces are still here and hold the order first; a club's newest order held, keep
  the whole parcel back (the team told too); one order's hold, check whether its pieces went and ask the owner; a doubtful
  trail, the courier, a kept number, another partner, a failed send or the three-run errors, ask the owner; a stop, the
  engine's own sentence only. An event Loupe does not know, beside
  a proof or not: the parcel waits, one alert per type a day. A courier that answers none of 10 or more DTDC numbers in a
  run after 16:35 (3 or more Delhivery after 12:00): one alert a day (`left_without_scan:auto:unread:<courier>:<day>`).
  No new alert kind: the `flow_alerts` kind check would need a migration. The morning check counts the orders of
  `left_without_scan:auto:` alerts as told (`toldOrders`), so no order is alerted twice.
- **Partner round 4 (16 Dec evening, lead's rulings; AUTO stays shadow on 17 Dec).**
  - *Late page anchored on departure (failure 2).* The 2 h / 4 h window stays, and any page of any order of the parcel
    printed at or after the first moment the parcel could have left is late: DTDC from 15:00 IST, Delhivery from 11:30
    (`LEAVES_FROM`, `leftFrom`: that window start on the day the number's slip printed, or the print itself when later), P1's
    own window constants (`DTDC_WINDOW_FROM`, `DELHIVERY_WINDOW_FROM`, flow/react.ts). A page still waiting to print (queued,
    working, red, a question: a held release, a `PROOF_*` page) is late too. A page settled quietly (no batch) never counts:
    it is bookkeeping, not paper (lead's ruling after re-check 4; d9e63a7 stands; P1's test 881aed9). The two quiet settles
    are held otherwise: a proven release keeps its number, and `kept` is the check that answers (tested on P1's own parcel);
    an older order held at print released into the parcel (R4.5) is an R7.8 partner, a person's. The alert is the late
    page's.
  - *The checked parcel is the sent parcel (failure 6).* The read-only run reports the orders the engine put in the parcel
    (its row reads) and the carrying slip's boxes. Boxes other than those whose scans were read stop the parcel at the check
    and again at the send (`heldTo`: the live engine's first read, before any write), and every live send carries the parcel
    as checked, a direct send too, so the engine answers `Changed` and sends nothing when an order joined or left: one alert,
    reason `changed`. A partner already fulfilled with another number is not "already": the whole parcel is the owner's.
  - *The Type box only for an R7.8 partner (failure 6).* Typed and confirmed, the scan has none of the job's checks, so the
    alert names it only when an R7.8 partner is the one thing that fails (checked after the late-page rule too); every other
    alert ends "Ask the owner." (a partner, a failed send, a changed parcel, a club with the switch off, a silent courier),
    a late page keeps its own line (check the pieces, hold the order, then type), a stop its own sentence.
  - *Starvation (failure 7).* A number counts as asked only when the courier was really sent it, and its `askedAt` moves
    only when the courier answered for it. A parcel waiting on a box (one proven, one not) keeps those boxes (`boxes`) and has
    its own day-report line; 4 hours after the first box's scan, one alert to the owner and, once, the team's WhatsApp door
    ("One box of QimatiN is with DTDC, the other is not." / "Nothing is fulfilled." / "Ask the owner.", reason `box_waits`;
    re-check 3, defect 2).
  - *Re-check 3, defect 1 (the partner's failure 2)* is P1's freeze (bc66705): a test on the merged tree (probe F2) shows B
    staying on A's kept parcel and C's number sending C alone.
  - *Shadow is the trial beside the staff's scan.* In shadow a parcel whose row was settled today is still read; once its
    courier proves it, a parcel someone else fulfilled gets the job's own checks once (`auto.after_staff`: `send`, `held`,
    `kept`, `partner`, `late_page`), then is read no more. `send` needs every member fulfilled with this very number and none
    held when the slip printed (else `partner`, re-check 4). The trial counts a parcel judged so as sent by someone (Shopify
    admin leaves no Dispatch event), and "no courier scan read" counts only X and Delhivery numbers. The 21:05 note in shadow adds the trial (`trialOf`): would send and staff sent
    the same number (and with other orders), would send and staff did not, staff sent and the job would not (by reason), with
    the courier and sent by nobody, staff sent with no courier scan read. `scripts/auto-trial.ts <day>` prints the lists in
    full, read only. In shadow the 21:05 note goes to the owner's bot only (re-check 4: a trial note would confuse the desk);
    on, to the owner and the team. The day report lives in `auto-report.ts` now (auto.ts under 500 lines).
  - *Partner round 5.* Reads go by the last attempt, answered or not (`triedAt`; `askedAt` still on answers), so a number that
    timed out waits behind the rest; a number sent and not answered on 3 runs in a row raises the existing "could not be
    read" alert (per courier and day, naming the numbers); a box never read beside a proven main waits as a box and gets the
    4-hour alert. At the send, a partner checked as already sent must still be fulfilled with this very number when the
    engine reads it (`heldTo`), else `changed` and nothing sent; two R7.8 partners are both named. A number is booked when
    its latest booking page printed (`bookedTimes`, the store and the late-page rule), so a proof older than a new booking of
    a reused number is `early_proof`.
  - *Hold notices (partner item 2, lead's ruling after re-check 5).* A hold placed and lifted between two watcher reads
    leaves no mark and no page, so Shopify's hold webhooks (`fulfillment_holds/added`, one per hold, and
    `fulfillment_orders/placed_on_hold`) are received by the existing webhook route after its HMAC check and kept in `events`
    (entity `shopify_hold`, no migration): the fulfilment order, the order when named, the hold's id and reason, Shopify's
    trigger time; never the notes. A notice not recorded answers 500 so Shopify delivers it again. The job reads them once a
    run and again before each send; an order of the parcel with a hold after its last slip printed stops the parcel (`held`,
    "Check whether QimatiB's pieces went in the parcel. Ask the owner."); in shadow a parcel staff sent with one is `held`.
    The watcher's mark stays the backup. Registering the topic is the owner's step (add `FULFILLMENT_HOLDS_ADDED` to
    `TOPICS` in `shopify/webhooks.ts`; the 03:00 reconcile or Full reconciliation creates it; the app's
    `read_merchant_managed_fulfillment_orders` covers it). Residual: a notice that arrives after the parcel was sent, or
    never, cannot be seen. The "could not be read" alert names each stuck number, once a day per number.
  - *Partner round 6.* A hold notice counts up to the moment of each send: the notices are read again just before every
    send (and before "would fulfil" in shadow), with no cut-off from the run's start. A late-page alert names every late
    order and never offers the Type box ("Check whether these orders' pieces went in the parcel: ... Ask the owner."). A hold
    delivery Loupe cannot read is kept as `shopify.hold_unreadable` (topic, time, key names, ids; never a value) and told
    once a day ("A Shopify hold notice could not be read."). Loupe's own note and tag holds (`slips/plan.ts`, hold words in
    the note or a tag) make no Shopify hold, so no notice: they stay on the watcher alone. Each extra box keeps its own
    unread count (`unreadBoxes`, alerted per number at 3 runs), and a proven box beside an unread main warns after 4 hours.
    Re-check 6: the "could not be read" alert is one per run for the numbers newly stuck (first 10 named, then "... and N
    more"), each number named at most once a day (`unreadTold` in the state). Before the TOPICS line is merged, the app's
    scopes are confirmed with the read-only `currentAppInstallation { accessScopes { handle } }` query.
    Re-check 7: a number is marked as told only when an alert named it (the first 10) and that alert was raised (not
    `already` or `failed`), so the next run's alert names the rest. The unreadable-notice alert goes only with
    AUTO_FULFIL on; the notice is kept in every mode.
- **Events** (entity `order_flow`, actor `courier scan`): `auto.fulfilled` with the proof event and time, `auto.skipped`
  with the reason (when a number's decision changes), `auto.would_fulfil` in shadow, `auto.run` per run. `auto:last` in
  `order_flow_state` keeps each looked-at number's decision: `wait` (no proof yet; with a proof, the run had no time),
  `unread` (the courier did not answer), `error` (its checks failed, with the run count), `skipped`, `would_fulfil`,
  `fulfilled`, `done`. A DTDC answer whose `reference_number` names another number is not read.
- **AUTO_FULFIL**: off (default; both jobs do nothing), shadow (decides and records, fulfils and alerts nothing), on.
- **Timed jobs**: `loupe-auto-fulfil` `*/10 6-14 * * *` and `loupe-auto-fulfil-evening` `0-30/10 15 * * *` (every 10
  minutes 11:30 to 21:00 IST), `loupe-auto-fulfil-morning` `20 3 * * *` (08:50 IST, before the 09:00 morning check),
  `loupe-day-report` `35 15 * * *` (21:05 IST) and `loupe-day-report-retry` `50 15 * * *` (21:20 IST).
- **Day report** (`sendDayReport`, shadow or on): to the owner's bot and the team's WhatsApp door (`sendDoor`, now
  exported); `auto:report:<day>` keeps each channel's outcome after the send, and the 21:20 run sends again only to a
  channel that did not take it. By courier, orders fulfilled by the courier's scan, by photo (actor `partner photo`, P5),
  by hand or scan (from the day's `dispatch.pushed/failed/by_hand` events); numbers still waiting for their courier's scan,
  those picked up and due at the next run, those that could not be read (the courier) or fulfilled (an error), those over
  a day; held in the day's window (R8.1); the day's alerts still open.
- **For the order watcher (P1)**: `pickedUp(courier, numbers, read)` in `couriers/proof.ts` answers `proven` (event and
  time), `unproven` only for a trail of pre-pickup events under a pre-pickup status (DTDC's seven; Delhivery's Manifested
  scans under the status Manifested, read as `StatusType:Status`), else `unknown` (not read, empty or thin, a status that
  says it moved, a cancel or return, an unknown type, a proof older than `booked`), at the same pace; `read` is `dtdcTrails(key)` or
  `delhiveryTrailsOf(key)`. It imports nothing of the order flow, so the morning check and the print queue can call it.
- **Replay**: `tests/couriers-proof.test.ts` over `tests/fixtures/courier-trails-2026-12.json` (types and times only).
- Not automatic and left to people: re-sends (R5.6), D series, Tirupati, India Post (P5 photos), parcels booked more than 8
  days ago. Rejected: trusting `trackedState` (loose on purpose); a second claim scheme (R7.11 is the engine's); the brief's
  "Fulfil it on the hand list" (the hand list refuses X and Delhivery numbers: the alert says the scan in Dispatch).

### D216 — Delhivery at print: fixed size, bag contents, a label that does not depend on one read, Loupe's pickups (2026-12-16)

Package P2 of the fulfil-auto design (owner, 16 Dec 2026), with the fixes of its review and the lead's ruling on the
pickup times. With `DELHIVERY_PICKUP=on` it replaces R1.10 and the manual "Delhivery pickup booked today" button. No
migration.

- **Size.** Every Delhivery booking is 500 g in a 24x17x6 cm box (`PARCEL`), whatever the pieces; DTDC keeps
  `parcelGuess`. On 16 Dec the guessed 30x22x12 box was billed as 1.584 kg, Rs 402 instead of Rs 109.
- **Contents.** From the pieces still to send (a re-send: the order's pieces) of every order packed in the parcel: `carry()`
  returns the orders whose pieces it counts and they travel as `ParcelSpec.packed` (a courier change: its riders). By
  `isBag` (the bag rule's six sub-categories from the title's ending; a coin pouch weighs 0 points there but is a bag):
  none "Artificial jewellery" 7117, all "Bags" 4202, both "Bags and artificial jewellery" 4202. The declared value and the
  order names stay the carrying order's. The adapter keeps the booked words by waybill for the request and `label()` puts
  them in the label's fields (`desc`), so the slip and every reprint of it say what was booked.
- **Label.** The adapter also keeps the sort code its booking answer carried (every saved answer has one); `label()` reads
  the packing slip once (10 s at most) and falls back to that sort code. Only when neither source has it: up to three
  reads in all, 2 s apart; still nothing, the number is kept, the slip prints its plain header (number barcode, Ship to)
  and one alert goes per number: kind `courier_down` (owner), key `label:<waybill>`, "Delhivery label for <n> could not be
  read. Use Reprint one order." (a second box or re-send: without that sentence). `flow_alerts.kind` is a checked list; a
  new kind needs a migration, which P2 may not make. Reprint one order reads a missing label again; not saved on the row.
- **Pickup** (`ensurePickup`, run by the wallet cron beside the wallet read, which never stops it; lead's ruling):
  - from the 16:30 run (16:30, 17:00; 16:25 counts for a cron firing early): the next working day's (Sunday to Monday)
    14:00 pickup for every Delhivery parcel then in the office. Before 16:30 nothing is asked for tomorrow, so the count is
    the day's whole (Delhivery has no call to change a count).
  - the morning rescue, on a pickup day (not Sunday), runs 08:30 up to and including 13:00: earlier days' parcels still
    wait and today has no pickup id (the evening request was refused or never ran) → today's 14:00 pickup. The only time
    today is asked for. The 12:00 minutes (11:55 to 12:05) belong to the 12:00 check's own rescue; the wallet job's run then
    asks nothing, so the two never send today's request together.
  - in the office: Delhivery numbers booked by pages printed in the last 7 days that their slips still carry (the booking
    record), minus those Delhivery's track shows picked up, delivered, returned or cancelled; a number its answer leaves out
    still waits. A read that fails, or names none of them, counts nothing: no request, alert reason TRACK. Not Shopify's
    fulfilment: staff fulfil Delhivery in batches, up to 38 h from the pickup (pickup-data report, 8 to 15 Dec).
  - an id is stored `{ by: 'delhivery-pickup', at, id, count }` insert-once under `pickup:delhivery:<day>`, only when
    Delhivery's answer names the asked day (a new pickup's `pickup_date`, pr_exist's "for DD Mon"); another day alerts
    MOVED. Never asked again for a day that has an id.
  - failures: kind `no_pickup`, key `no_pickup:request:<today>:<asked day>:<reason>` (WALLET, HTTP_<n>, NO_ANSWER, REFUSED,
    MOVED, TRACK), so once a day per asked day and reason; the route's own `no_pickup:request:<today>:<asked day>:ERROR` when
    the step itself breaks. Asked again at the next run.
    Each alert says what comes next (5 pm and tomorrow's rescue, or every 30 minutes until 1 pm, then Delhivery One).
- **12:00 check, switch on:** never on a Sunday (Saturday's parcels wait for Monday); it runs the morning rescue itself
  first (so a pickup booked in the same minute is never alerted about); nothing when today then has a pickup id;
  else parcels of the 7 days before today still in the office → `no_pickup:<day>`, "No Delhivery pickup is booked for
  today. ... Book a pickup for today on Delhivery One before 2 pm."; a failed track read alerts the same headline.
- **Day tab, switch on:** the pickup shown for a day is the next working day's (the one that collects its parcels).
- Print slips shows no manual button with the switch on. Switch off: the button, its 12:00 check and the Day tab as before.

### D218 — Parcel photos fulfil D and Tirupati orders from an exact barcode pair (2026-12-16)

Owner, 16 Dec 2026 (fulfil-auto design, package P5): the TRACKING ... END command stays; the window must fulfil and cross
check, ask nothing, and send one report. `PHOTO_FULFIL`: `off` (default, today's behaviour and report), `shadow` (decides,
reports what it would fulfil, sends nothing to Shopify), `on`. No migration: decoded barcodes and decisions are `events`
rows (`parcel.decoded`, `parcel.photo`, `parcel.to_check`). Amended the same day after two independent reviews.

- **Decoder:** zxing-wasm 3.1.8 (ZXing-C++) with sharp, Code 128 only, four turns x two scales x plain and contrast, every
  barcode kept (`src/lib/find/decode.ts`), imported on the first photograph only, so with the switch off nothing depends on
  it loading. Its .wasm is read from `node_modules`; its default would fetch it from a CDN. Rejected: the installed
  @zxing/library, 10 of 22 barcodes on the partner's 11 photographs against 21.
- **When:** after the bot has its answer, one photograph at a time, read back from storage (20 s at most); the decoded
  barcodes are written first, then an exact pair is filed. `finishWindow` waits for the queue 30 s at most
  (`WINDOW_WAITS`); a photograph still queued, or whose read or decode failed, is named "not read in time" and goes to
  To check; nothing is fulfilled from it. One after its window was read is not decoded.
- **Exact pair:** exactly one distinct order barcode `Qimati<n>` and exactly one distinct sticker (D, X, V: a letter and
  10 digits; Tirupati: 12 digits; Delhivery: 14 digits). Filed under its order and the orders its strip sends: a HOLD entry
  is left out on a slip numbered by hand (it stays out) and kept on a booked slip (an older order brought from hold, R3.4),
  `confirmed_by` `barcode`, not given to Claude unless Claude read it first. Nothing a model read makes a pair; Claude's
  filing may stop a fulfilment, never make one.
- **D or Tirupati sticker** (`planPair`): sent to `fulfilTyped` with actor `partner photo` and the hand list row's
  travellers only when Shopify does not show the order cancelled or fulfilled; its slip says exactly D tracking or
  Tirupati (a slip printed with its own number travels on that number only); every photograph of the window that shows an
  order of the parcel (the row, its travelling and waiting orders) or the number shows exactly that parcel, its orders
  only and that one number; the order is a row of its own on the hand list and In progress; the row names no cancelled
  order (a person, in the hand list's words); no Dispatch parcel or live slip outside the parcel holds the number and no
  slip cancelled it. Stricter than the hand list: the owner's same-customer reuse of a D number (8 Dec) is never automatic.
  A held order the row names stays behind and is named; one not In progress yet gets "Type <number> for Qimati<n> on the
  hand list once it is In progress." The engine then checks everything again.
- **X or Delhivery sticker** equal to a number the slip travels on (its own, a box's, a re-send's, its carrier's): nothing
  is sent. Not fulfilled yet, it is "Waiting for the courier's scan" only with `AUTO_FULFIL` exactly `on` (D217), otherwise
  today's "Not fulfilled in Shopify". Another photograph of the parcel showing another number (a V sticker) is a line.
- **Everything else is a line:** V, a sticker that is not the slip's courier or booked number, two orders or two numbers
  in one photograph, no order barcode (Claude's reading shown as a guess beside the decoded sticker), no courier barcode
  on a parcel numbered by hand. A roll-sticker or DTDC slip without a number is typed, never automatic. Orders Claude filed
  get today's checks; a window with no photograph decoded opens with "The barcode reader did not run. Nothing was
  fulfilled from photos."
- **Report:** up to five WhatsApp messages, split only between lines: counts first, then the lines for a person (each
  saying what to do), then the rest of today's checks (no tracking number, cancelled but packed, Shopify did not answer,
  photographed twice, to check by hand), sent 2 s apart; the last ends "… and N more lines: open Find → To check." when
  lines remain.
  Every photograph a line for a person is about, unless it was a fulfilled pair, goes back to Find's To check with that
  line. A trial report says Loupe checks each order again on Shopify only when it sends: shadow makes the same choice of
  parcels as on, but cannot run the engine's own fresh checks.
- **One finish, one report:** rows first, two at a time, then the rest; a parcel photographed twice, or with its traveller
  on the same sticker, is one fulfilment. No fulfilment starts 60 s after `finishWindow` began (Shopify reads stop after
  20 s each). The runner's last try takes the window's lease before it finishes. The report is recorded before it is sent
  and only the finish that recorded it sends it; a crash between the two leaves it saved, unsent, never sent twice. If the
  decisions cannot run at all, the sender gets today's report and is told nothing was fulfilled.
- **The window's sentences** (every mode): "📦 Tracking window open." / "📦 Tracking window is open." / "📦 Tracking
  window closed. Report follows." / "📦 Only photos, then END." for any other message (an answer without words would reach
  the bot's normal chat routes).

Go-live: push; `PHOTO_FULFIL=shadow` in `~/loupe/shared/.env` (and `.env.railway`) before a window opens; restart; after
the shadow reports agree with the hand list, `on` and restart. No cron, no runner or bot change.

### D219 — Give new orders ten minutes before auto print (2026-12-16)

Owner, 16 Dec 2026. With `PRINT_BUFFER_MIN=10`, the office PC still reads every 3 minutes but waits ten full minutes
from Shopify’s `createdAt` before starting a first slip, so a hold, another order or an address fix can arrive. New orders
that would club wait together for the youngest. From 16:20 IST (the 16:30 cutoff less the buffer), every read takes
everything due. A person’s print and pages already in the queue go through as before. Print slips lists the waiting
order numbers. The switch takes whole minutes and defaults to off when unset, blank, zero or invalid.

### D222 — A stopped DTDC parcel leaves only outside Loupe (2026-12-18)

**The whole box stops together.** The cancelled X and every order in the box are permanently
blocked in Loupe. The owner decides how the box leaves. Neither a courier response nor a later
change to an order releases it.

#### Requesting a stop

With `OWNER_CANCEL=on`, read the slip and POST to `/api/agent/bookings/cancel` with any member’s
`order`, the carrier’s exact DTDC X as `number`, and the owner’s operational reason as `note`.
Use 1–40 ASCII letters, spaces, hyphens, apostrophes, commas or periods after trimming spaces.
Never include customer details. Retry with the same three values to read the saved queue state.

Loupe accepts a single live X booking of any age. The carrier comes first in `members`, followed
by the other order numbers in ascending order. Include rides pointing to the carrier or the X and
unbooked orders in its `with` or `heldWith`. A separate live booking takes precedence. A stale list
alone cannot reclaim an order with booking history, a pending placement page or a ride elsewhere.
`parcelOf` alone adds nobody.

Shopify must confirm every member is unfulfilled. At the query cap assume the answer is incomplete,
even without a next page. The request returns `unknown` at 10 fulfilment orders or 50 fulfilments.
The watcher defers settlement at 10 of either. A missing slip, a settled member, an unknown or
partial status, a standing fulfilment, an extra box or a working page blocks the stop. Loupe locks
the proposed slips in order ID order, checks the roster again and refuses any change. One transaction
queues the DTDC cancellation, records `cancel.requested` with actor and roster, retires the X and
writes the same stop and roster on all slips. Existing rides stay intact. The block starts immediately.

In that transaction retire open send, scan and handover instructions with the normal resolution
and `flow.alert_resolved` event. Match both the members and the exact stopped X, even when
a morning digest omits the carrier. In existing and late alerts, a former rider listed under the
retired X always gets “Qimati<n>: its parcel changed. Ask the owner.” Never substitute another
label. Pickup of X says nothing about its replacement. Keep unrelated parcels and their own
typing instructions intact. Omit the typing instruction when no such labels remain. Keep pickup warnings but replace
obsolete fulfilment directions with an owner check. After locking
the slips, pages and send attempts, the stop takes the shop’s exclusive `dispatch-alerts` advisory
lock before updating alert rows. Inserts of those instructions take the shared lock and read stops
and retired labels without taking row locks. First delivery and retries reread the stored words.
Day reads alerts after the slips. The next morning skips stopped members even if Shopify still shows them open.

An unanswered booking request blocks the stop for 30 minutes. After that, check the reference with
DTDC before retrying with `resolved: true`. Loupe audits the reference and page. Guarded sends have
a separate attempt ledger that survives staging changes and takeover. An uncertain send blocks the
stop for at least ten minutes. Loupe then rereads every member and actual send target in Shopify,
checks the same attempts under lock and records the reconciled outcomes. Ambiguous results stay open.

#### At the desk

Day, the Hand list and the hold list identify one stopped parcel with its original members. The
hold list gives cancelled DTDC bookings their own section with the X and the owner’s reason.
It keeps the window’s labels, then carries the box on later lists while a member remains open.
Paper, the hold-list tab and Day put the owner’s instruction first. On the same row they name
each member on hold, unpaid, partly fulfilled, already fulfilled or cancelled in Shopify. Take
cancelled members’ pieces out. These warnings and pickup status are part of the confirmation
fingerprint. A changed list is due for checking again. A stale confirmation is refused. The
ordinary snapshot and the PC’s one automatic copy stay unchanged. If a member cannot be read,
Day keeps the box and unrelated work visible and says “Qimati<n>: could not be read. Ask the owner.”
If the label read fails or is incomplete, ask the owner before handing anything to DTDC. The PC
prints one warning copy. Loupe preserves the ordinary holds and retries the missing labels. Print
the complete copy and check the current instructions on paper before confirming in Dispatch.

A scan of the X or a member barcode stops. Typed sends, By hand in Loupe, automatic fulfilment,
Change courier, Add box, Send again, booking and joining another parcel are blocked. A page that
prints shows only STOP and the reason. Its frozen receipt consumes no address, hold, take-out,
placement or item change. A printed page, including a quiet release, keeps its claim through
finalisation. A stop seeing that claim returns the printing refusal. Slip and progress writes
check the stop under the slip row lock, and a refused slip write skips Shopify progress.
Confirmation, recovery printing and Retry marking reread the slip before each Shopify In progress
mutation. A visible stop suppresses the mark and retry prompt. Reprints check every output row for a stop
immediately before rendering, including rows with no printable number.
With automatic fulfilment live, Loupe rereads the member’s stop immediately before releasing
its Shopify holds. A stopped or unreadable member gets no release.

From 16:31 IST or when a stop misses the day’s snapshot, `owner_cancel_late` tells the team to pull
the box from the packed stack. The cancellation job recovers missed alerts across days and checks
for pickup evidence even before cutoff. A DTDC refusal, pickup or later tracking status takes
precedence across the box, including queued alert retries. The instruction becomes
“Qimati<n>: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.”
For an owner cancel, count an explicit DTDC refusal for that X or a matching tracking answer
whose status or event is in `DTDC_PROOF`, including `booked_at_hub`. An accepted cancellation
can still have pickup evidence. A missing or different tracking reference proves nothing.
Rate limits, including HTTP 200 item errors such as `HTTP_429`, and ambiguous answers follow
the fault retry path. Ordinary cancels keep the original parser and tracking rules under every setting.

The stop inherits `tracked:picked` for any roster member paired with the exact X. Guarded morning
reads validate the DTDC reference and pickup status or event. The stop also checks `auto:last`
and the courier scan job’s `auto.would_fulfil`, `auto.fulfilled`, `auto.after_staff` and `auto.skipped`
events. A decision alone proves nothing. Require the X, carrier order, DTDC proof type and a scan
at or after the latest booking page for X, falling back to the original slip print. Reject early proof
and stale booking times. Guarded proof records identify the shop, carrier and booking. Older events
lack a shop, so exclude ambiguous labels across shops.

The stop takes the shop’s shared `tracked:picked` lock before locking slips. Morning and automatic
proof writes take it exclusively before checking for stops, then update the cancellation, slips and
team alert in that order. Whichever commits second sees the first. The first team delivery uses the
stored pickup words if already known. Later proof changes the pending message or queues one
correction for a delivered message, including in shadow. This reopens a resolved generic alert
only while a member is still unsettled. The correction shares the live cancellation
warning’s WhatsApp key. A late save of the generic message cannot close it.

#### Sending by hand

1. Keep the box together. Ask the owner to verify its contents and whereabouts. If DTDC may have
   it, check with DTDC before arranging another handover.
2. Remove the cancelled label. Arrange Delhivery, own pickup or Porter directly outside Loupe.
3. Record fulfilment for each order in Shopify with the actual delivery details. Day counts only
   fully fulfilled stopped members as sent. Partial fulfilment leaves the member stopped. The
   watcher compares each member’s own stopped X, including listing-only members after the
   carrier settles. Using that X raises the cancelled-number mismatch alert.

A Shopify cancellation follows the ordinary R5.2 ending. The watcher drops waiting work with
reason `cancelled` and writes `settled_at`. A full fulfilment settles with reason `fulfilled`.
Before acting on settlement the watcher rereads the stopped X and request time. A change defers
the member to the next tick. The settlement update checks the same identity under the slip lock.
The last settlement resolves the late alert and cancels its retries. If Shopify reverses fulfilment,
the permanent stop still excludes the order from QC clubs. The watcher checks changed settled
members for a later cancelled-X mismatch without reopening work. There is no undo.

#### Rollout and limits

Run [the rollback and two-session checks](D222-checks.sql) on a fresh database copy. Use one setting
across all workers. Unset preserves the original behaviour at `5d375c4`. `on` accepts new stops.
`guard` returns 404 for new requests and keeps the protections, displays and alert recovery.
**After the first real stop, never go below `guard`.**

Day still fails if Shopify fails its primary window or open-order query. Only supplemental
member reads can recover individually. A stopped order with ten or more fulfilments always
hits the watcher’s read cap and never settles automatically. Reconcile it manually.

Shopify can still release a hold if a stop commits between the last read and the release mutation.
A stop that commits between the fresh progress read and Shopify’s In progress mutation can
leave an In progress mark on the stopped order. The final send claim still blocks fulfilment.
A stop cannot recall paper already rendering or an alert in flight. Printed claims expire after five minutes
to allow recovery from a dead worker. The worker checks its time before each progress request.
Own pickup and Porter fulfilments without a recognised
courier name count under no courier on Day. Shopify reads and local locks are
separate, so outside changes can race a request. A guarded scan rechecks rides under the claim lock
and refuses either rider query at 50 rows. If a staged partner was excluded, ungroup it before
rescanning. An old listing can still block a separately booked order scanned first. The ordinary
address-cancellation gap with the switch unset remains. Guarded scan latency at volume is unmeasured.

### D224 — A missing piece closes with its coupon, and Identify leaves (2026-12-22)

Owner, 22 December 2026: a missing piece counts as resolved as soon as staff press Create on the
bot's message and the bot has sent the customer's message link. Nobody ever used the shortage
number: 31 rows were open and none had been resolved.

`POST /api/qc/shortages` takes a third action, `settle`: an order number, the coupon code and the
pieces (SKU, order line name, quantity). It closes that order's open rows as `coupon` with the code
in the note. A row closes only when the SKU is equal, the coupon covers its whole quantity and, when
the row has an option, the line name ends with that option, because older products share one SKU
between colours. Repeating it changes nothing. The bot calls it after its message has gone out, so
a message that failed leaves the row open.

With `AUTO_FULFIL=pilot`, a closed row also stops keeping its order out of the pilot
(`pilotReady` in `src/lib/dispatch/auto-store.ts`), as a row closed by hand always did.

The Identify screen (D110) is removed: the last photograph went through it on 3 September and the
restock candidates (D148) do its work. Its tables, functions, worker API and the protected
`identify/` pictures stay, and so does the Restock screen.

### D225 — A booked slip prints with its courier label or waits (2026-12-22)

**Why.** Qimati10715 printed with a DTDC number and no label. Loupe books the number first and asks DTDC for the label in a second
call. That call timed out once (30 s). For DTDC there was one try, a line in the server log and the plain header on paper: "a label
that cannot be read never costs the number". Delhivery had three tries, an alert and a repair on reprint since D216; DTDC did not.

**Now, for both couriers (`src/lib/slips/label.ts`).** Three reads, 2 s apart, 10 s each, none started after the request's deadline.
Still no label: the number stays, nothing prints, the page waits red (`LABEL`, "Waits for its label"), the owner gets one alert per
number, and the page asks again every 5 minutes. This replaces D216's plain header and its "Use Reprint one order".

- A page that only waits for its label skips the pickup checks: no label was printed, so no courier has the parcel.
- Held meanwhile: the number is cancelled and the HOLD slip prints. Roll sticker: the number is cancelled first.
- Address changed meanwhile: the number is cancelled and booked again (`recover`), never the new address on the old number. The same
  hole existed for a request that died between booking and paper.
- Any later page of the parcel (Order edited, a second box, a re-send) reads a missing label before it prints and keeps it on the row.
- Reprint one order reads a missing label again and refuses when it gets none. A batch reprint leaves that order out and names it; a
  batch never on paper waits whole, since an order left out of it would have no slip and no page to bring one.
- No label is right for: D tracking, a rider in a club parcel, India Post, Tirupati, International, a roll sticker, HOLD, Need Address.
  Rows from before the print queue (no `courier` on the number) reprint as they did.

### D226 — Mizoram, Assam and Nagaland go by Delhivery only (2026-12-22)

**Owner's rule**, "even if they're serviceable by DTDC". `northEast` (`carrier.ts`): state code MZ, AS or NL, or a pin in 781-788, 796,
797-798. Over 90 days code and pin agreed on all 85 orders of the three states. Where Delhivery does not serve the pin, cannot be asked, or refuses the
parcel, the page waits red for a person; Loupe never picks DTDC or India Post by itself there. On 22 Dec Delhivery served 25 of
the 27 pins used in 90 days, not 796091 and 797118. First match wins, before this rule: Change courier, the `india-post` order tag,
a courier saved on the customer (D227).

### D227 — Customer couriers: the exception list on a screen (2026-12-22)

`/dispatch/customers` lists the customers with a `Courier:` tag on their Shopify profile (the only store, as before), finds one by phone
number, order number, name or email, and saves, changes or removes the courier. Same accounts as Change a parcel. One writer
(`saveCourierTag`) serves this screen and Change a parcel; it touches the courier tag only and writes a `courier.customer_saved` event
(customer id, tags, who). The profile is read again before each write; a courier changed meanwhile writes nothing. Two courier tags on one profile
can be settled here. Shopify's search shows a new tag after some seconds, so the screen keeps what it saved itself.

### D228 — A club's boxes are brought before it passes, and CLUB prints with its orders (2026-12-22)

**Cause** (Qimati10182, fulfilled on 21 Dec inside 10601's parcel while its box stood on the hold shelf). The slip said "10182 (bring it from
hold)". The packing screen, since D201, said "On hold. Do not pack." and "Keep Qimati10182 out of it" for every held order, and passed the
club on 10182's scans of 14 Dec. The hand-over scan then lifted the hold and fulfilled it (R7.8). From 9 to 22 Dec 13 held orders were
fulfilled this way, 11 of them last scanned on an earlier day than their parcel's check.

**The packing screen follows the slip (`src/lib/qc/club-bring.ts`).**

- A held order goes in the parcel when its slip rides on the carrier's live number and the newest order of that parcel is not on hold (the
  owner's ruling of 16 Dec, as `last-check.ts` reads it). Its panel says "It goes in this parcel." Any other held order reads as before.
- An order checked before this check began (before the club's newest checklist was opened, or on an earlier day than the club's last piece
  scan) must be brought: a red box names it with its pieces, and neither Confirm nor green comes until the order barcode on its slip is
  scanned there. The scan is an `events` row, `qc.box_brought`, on the checklist; no migration. This covers orders not on hold too.
- "Open alone" still checks one order by itself, without its club.

**CLUB never prints without an order number beside it (owner).** 11 slips of 9 to 22 Dec did: the customer's other order had printed first,
as its own parcel, by a courier Loupe does not book, or was on hold. `strip.others` names them on the paper: on a HOLD slip every open order of
the customer; on a slip by hand those packed earlier under the same courier, with "If that parcel is still here, send both in one
parcel." A slip that names nobody prints PACK or HOLD. `with` and `parcelOf` keep their meaning: nothing travels, books or is fulfilled by
`others`.

### D229 — A parcel's photograph has the final say: it has been taken (2026-12-22)

**The owner, 22 Dec:** "Can we keep images as final say, since if there's a image then that parcel has been taken definitely". That evening six
photographed DTDC orders were still open: DTDC had scanned none of them, and D217 fulfils a booked number only on the courier's scan.

**A photograph proves a parcel left, as a pickup scan does.** The photo step already records an X or Delhivery parcel whose photograph shows
its booked number (`parcel.photo`, outcome `booked`). The courier-scan job (every 10 minutes, 11:30 to 21:00 and 08:50 IST) now takes that as
proof (`auto-before.ts`), before the courier is read and before 16:35 too, and fulfils it as "partner photo". No migration, no new setting:
`PHOTO_FULFIL=on` and `AUTO_FULFIL=on` are both needed, and only a photograph judged with `PHOTO_FULFIL=on` counts.

**Every other check of the job stays:** the newest order on hold or with a hold mark stops the parcel, a club goes whole, every box needs its own
photograph or scan, a page printed after the photograph is a person's, a number the courier shows cancelled or returned is a person's, and a
photograph older than the number's last booking page proves nothing.

**One readable barcode is enough where the other is certain** (`complete` in `find/photos.ts`; amends D218's "nothing a model read is ever
fulfilled from"). An X or Delhivery barcode names the one slip that carries it. A D or Tirupati barcode goes to the order Claude read, when
Shopify's PIN code confirmed it and that slip is by that courier. A D or Tirupati number that only Claude read stays a person's, with the number in the line: no booking
says it is right, and a number a customer was told never changes. Evidence, 301 photographs of 18 to 22 Dec: Claude's reading equalled the
barcode on all 102 stickers and all 47 orders that had both; replayed through the new rule, 242 parcels came out taken, each on its own booking.

**If a photographed parcel stays behind:** the 09:00 check still tells the owner of every fulfilled number its courier has not picked up.

### D230 — The first automatic day: photographs name their own parcel, a midnight report, special customers (2026-12-22)

**The owner, 22 Dec, on the first automatic day:** treat the photograph as the identifier and fulfil once it arrives, keep tracking pickups behind it and
tell the team in a midnight report of any parcel not picked up all day; a photograph whose order number cannot be read is matched by name,
address or phone number, not left on a page of 90 pictures; and save the customers with special cases so their next orders carry no mistake.

**A photograph names its parcel in three ways, in this order.** (1) Its barcodes. When the first passes give no exact pair, up to eight more
are tried: sharpened, and turned 6 and 12 degrees. (2) The order number Claude reads, confirmed by Shopify's PIN code. Both readers are now told that on a
slip with a DTDC label it is "Ref. No" at the bottom right. (3) The address (`find/address.ts`): two of the phone number, PIN code and name agree with
exactly one slip of the last 30 days that is open or was settled in the last two days, and the sticker is one that order's parcel can carry. Two orders
that fit, or none, stay a person's, with the numbers that fit in the line. The name and phone number are compared in memory and never stored,
logged or shown; the runner's `claude.log` no longer keeps the readings. D229's limit stays: a D or Tirupati number that only Claude read is not
sent to a customer.

**A window is not handed to the runner while its own barcodes are being read**, for 20 minutes at most. On 18 Dec the report went out with 28 of 130
photographs still in the queue (about 5.5 s each on server 3), and all 28 were left to a person.

**"To check" shows the last two days, the newest first;** older ones are behind a link. Every night `find/settle.ts` files each waiting photograph whose
number is the one Shopify sent that very order with. A cancelled order, a number no order was sent with, and a photograph that names another
order stay.

**The 10-minute job runs 09:30 to 23:50 IST** (it was 11:30 to 21:00), and at 08:50, so a photograph never waits for the next morning. DTDC is still
asked only from 16:35. The day report counts from the one before it, so an order fulfilled after 21:05 is in the next one.

**The midnight report (`flow/night.ts`), 23:55 IST, to the team's WhatsApp and the owner.** From the last week's slips: a parcel photographed or
fulfilled that its courier has not scanned ("ask the courier"), and one packed before that day's photographs, in none of them and not scanned
("still in the office, look for"). Delhivery is given until the working day after its booking. A courier that did not answer is named as such, never
as a missed pickup. No message when everything was picked up, and none on a Sunday. What it tells of a courier's parcels, the 09:00 check does not repeat.
Limit: DTDC's tracking answers nothing for a D number (three of 21 Dec asked a day later) and Loupe has no Tirupati tracking, so such a parcel is told only
while it is packed, not photographed and still open.

**Special customers** (the screen was Customer couriers): beside the courier (D227), the switch for the saved address (`Address:Saved`) and a packing
note printed above the order's own note on every slip. The note is the Shopify customer metafield `loupe.packing_note`; the tag `Slip:Note` is only how
the list finds it. No migration.

### D231 — Sign-in returns to the SEO team's page (2026-12-23)

**The owner, 23 Dec:** signing in from `seo.qimati-eng.site` left them on Loupe. That page (server 3, `~/Desktop/Qimati/seo-team`) trusts Loupe's session cookie but is no face of this
app, and a finished sign-in could only return to a face. Its button now opens `/api/auth/google/start?for=seo`; the name goes into the signed handshake cookie and
`faceReturnUrl` turns it into the one fixed address. A return address taken from the link was rejected: anyone could then send a signed-in operator to a page of their own.
A sign-in that fails still ends on Loupe's sign-in screen, and a second try from there ends on Loupe.

### D232 — The material check reads past the magnet line (2026-12-23, amends D122)

**The owner, 23 Dec:** the metal in the description is always right. Since 3 November a description names the metal twice, in its first line and in the magnet line. Someone who
corrects the metal in Shopify edits the first line only, so D122 saw two metals and skipped the product: 20 listings stood wrong that way. The two standard magnet lines now follow
like the tag does, and are read as the metal only when no other line names one. Two metals in the other lines still go to a person. The workflow still runs only on a click, and does
not change `product_drafts.material_id`.

### D233 — The material check also corrects the metal on Loupe's published drafts (2026-12-23, amends D122 and D232)

**The owner, 23 Dec:** yes to correcting the metal saved in Loupe as well. A fifth step compares every published draft with the metal its live, active product states, also when nothing
in the shop needs a change, and sets `material_id` with one `draft.material_changed` event each (from, to, who pressed). 184 drafts back to August had stayed behind, because every
earlier run corrected Shopify only. Only `published` drafts: the console refuses to save those, so a difference is never an operator's unsent choice. Custom materials stay. A product
whose Shopify write did not stick waits for the next run. `updated_at` guards each write. No migration: update and event are two calls, and a missing event is shown as a problem.

### D234 — Every series goes out in ascending order (2026-12-23)

**The owner, 23 Dec:** however the choices are picked, they are shown 6 7 8, never 8 6 7 9; a rule for all of Qimati (`operations/rule.md` in the company memory).
`publish/variant-order.ts` holds the order: by number, bangle sizes as sixteenths (2.10 after 2.8), size words, initials; a plain name such as Adjustable goes last. Colours have no
order and stay as chosen; with colour and size, the sizes ascend inside each colour. It is applied when a size is added in the editor and where publish reads the draft, the one road to
Shopify, so a draft saved earlier in any order also goes out right. Sorting in the draft save was rejected: the editor compares its form with the saved one, and a different order there
would autosave every 1.5 seconds without end. No migration. Products already in the shop: `scripts/sort-variants.ts`, a dry run unless `--apply`, with a receipt to undo it; it uses
`productOptionsReorder`, which changes the order only.

### D235 — Rings carry a Fit Type for the store's filter (2026-12-23)

**The owner, 23 Dec:** the Rings page gets a Fit Type filter; a ring sold in sizes is Non-adjustable, a ring without sizes is Adjustable. Shopify cannot filter on "has a Size
option", so the answer is stored in the product metafield `custom.fit_type` (choices Adjustable / Non-adjustable). `fitType()` in `shopify/product-set.ts` works it out from the option
names of a product tagged `Rings`, and it goes out in the same call as `custom.material`, so publish makes no extra request. A ring in colours only is Adjustable. No migration.
The 665 rings already in the shop were filled by `Qimati SEO/implementation/rings-filters-2026-12-23/fit_type.py`, which can be run again at any time and has `--undo`.

### D236 — A kada is Small, Regular, or sold in sizes, and Loupe asks (2026-12-23)

**The owner, 23 Dec:** Kada Bracelets gets a Size filter with Small (2.2 to 2.4) and Regular (2.4 to 2.6). In Loupe the category asks one required question: Small, Regular, or the
sizes 2.2 / 2.4 / 2.6; Loupe decides the tags. For the old ones the name decides: "(Small)" is Small, "(Regular)" or nothing is Regular.
- **Sub-categories (D183) already are a required choice with a tag and a title ending**, so Small and Regular are two rows. The third row has NULL `title_label` and `shopify_tag`
  (migration `20261223110000`): its tags come from the sizes picked. 2.2 gives Small, 2.6 gives Regular, 2.4 gives both, because the owner's two ranges share it.
- The third chip switches Stock method to By size (a colour kada to Colour + size, colours kept) and is not complete until one size is picked.
- A jewellery category's sub-category stays out of the SEO title: kadas keep "Wholesale 316L Stainless Steel Kada Bracelet — n". Only a category with its own `product_type` (bags) uses it.
- The filter reads tags, not a metafield, because the owner asked for tags; `productSet` replaces all tags, so a kada sent again without this choice would leave the filter.
- **Published kadas are filled in once** by `scripts/kada-sizes.sql`. 43 of them had been renamed in Shopify since Loupe published them; the shop's name counts, so they are listed by SKU.
  Three SKUs (BK410, BK411, BK416) are another category in the shop now and stay empty. Unfinished drafts stay empty too: the console asks.
- Order: app, migration, data. Before a rollback past D236, set the kada rows `active = false`: the older app cannot read a row without a label.

### D237 — Every Men's Jewellery piece says what it is, and Loupe asks (2026-12-23)

**The owner, 23 Dec:** Men's Jewellery gets sub-categories (rings, necklaces, earrings and so on), mandatory in Loupe; the piece carries the tag and shows it beside the material, can be filtered by it, and
stays out of the shop's Rings, Necklaces and other pages.
- **Five sub-categories (D183): Necklaces, Chain Bracelets, Rings, Kada Bracelets, Earrings**, tags `MJ-Necklace`, `MJ-Chain-Bracelet`, `MJ-Ring`, `MJ-Kada-Bracelet`, `MJ-Earrings`. The prefix is the rule, as for
  bags (`JBG-Tote`): the shop's pages collect the plain tags `Necklace`, `rings`, `earrings`, `kada` and `cb`, and compare them whole.
- **The name does not change** ("Men's Jewellery 152"): the owner asked for a tag, and 149 live pieces have no ending. So `title_label` may be NULL while `shopify_tag` is not (migration `20261223150000`).
  "Sold in several sizes" (D236) is now read from `shopify_tag` being NULL alone, in the editor as `bySizes`.
- The 149 pieces already in the shop were typed from their photographs, each checked against the photograph's own description, and are listed by SKU in `scripts/mens-types.sql`.
- Order: app, migration, data, then the shop's tags. Before a rollback past D237, set the men's rows `active = false`: the D236 app would ask a men's ring for its bangle sizes.

### D238 — A kada can be Adjustable instead of a size, and the shop filters on it (2026-12-23)

**The owner, 23 Dec:** the Kada Bracelets page gets one more filter, Adjustable or Non-adjustable; in Loupe, beside Small, Regular and the sizes, a fourth choice Adjustable, because an adjustable kada
does not belong in the other three.
- **The fourth choice is one more sub-category row** (label and tag `Adjustable`), so the editor, the block and the title ending needed no code and no migration. It sends no Small or Regular tag.
- **The filter is the Rings page's own Fit Type** (`custom.fit_type`, D235), already switched on in Search & Discovery. `fitType()` reads the `Adjustable` tag of a product tagged `kada`; every other kada is
  Non-adjustable. A men's kada (tag `MJ-Kada-Bracelet`) gets none: it is on another page.
- **What counts as adjustable among the kadas already in the shop:** open-ended cuffs and wire coils, 116 of 830, read from the photographs (`scripts/kada-adjustable.sql`; 57 of them are in Loupe). It is the meaning the
  word already has on open rings. Their "(Regular)" becomes "(Adjustable)", because Loupe writes the choice into the name. Elastic resin pieces and hinged bangles keep their size until the owner says otherwise.
- Order: app, `scripts/kada-adjustable.sql`, the shop's data, then the theme. A rollback to D237 is safe with the row in place: that app treats it as any sub-category and only leaves the fit out.

### D239 — New slips print through the office PC's print agent, not through a Chrome window (2026-12-24)

**The owner, 24 Dec:** replace the office PC's `?auto` window. It stops when somebody closes it, needs a reload after every release and signs out after 12 hours. The way is Loupe, PDF, print relay, the
office PC's print agent, the Brother, the paper watch (D212), and only then the marks. Built behind `AUTO_PRINT_VIA`, `chrome` until the owner says otherwise.
- **One switch, read in one place** (`agentPrintOn`): `agent` counts only with the relay and `PAPER_WATCH` on, because without the watch nothing could say what printed. On `agent` the `?auto` page has no work and the
  server refuses every door it prints through, so a window left open from before cannot print either. The buttons are unchanged.
- **A job every minute** (`/api/cron/agent-print`, `lib/slips/agent-print.ts`) does the page's work with the page's code: `printLive` and `reprintBatch` are the two routes' bodies, moved out so both callers share them. It
  looks for new work every 3 minutes as the page did, and reports to the relay every minute. The page's guard was in the browser, so the job has its own (`flow_lock`, key `agent_print:run`).
- **Two gates.** New work and a courier's check: the PC's word is at most 30 s old, on, printer ready, not paused, asked again right before a courier is booked. The hold list, and slips already made: the same without `on`,
  unless a person switched it off, because the switch goes off by itself at 4:30 pm, the moment the hold list is due. Loupe's own 4:30 pm stop is not asked: a click for late orders would do nothing.
- **The courier checks of 10:30 and 15:15 (D215) move too.** The `?auto` page printed them, and nothing else would.
- **PDF** (`lib/slips/pdf.ts`): headless Chrome on the server, then `pdftotext` reads it back. Each slip carries its order's name in white 6 px type, so the PDF itself says which orders it holds and where each begins: one
  missing and nothing is sent. Over 40 pages it is split between orders. PDF only: 5 mm stay white at the top and bottom of every page (a long slip's second page used to start at the paper's edge). Since 2 Jan 2027 its page is 201 x 288 mm, the part of an A4 sheet the Brother can reach, each word still where the browser prints it: the first slips came out with wider borders and smaller text (the owner), most likely because the PC's print program shrinks a full A4 page into that part.
- **Never twice.** Loupe chooses each relay job's id and stores it (`order_flow_state`, `agent_print:<batch>`, no migration) before it is sent; the relay keeps one job per id. A send with no answer is looked up by that id.
- **Printed is the printer's word on every PDF of the batch**, matched on the file name Windows gives the job (`documents\<job id>.pdf`). The agent's Failed with nothing at Windows is tried again by itself, three times,
  as a new hand-off of the same job, unless the printer said a word about it. Everything else (a power cut, another page count, a refused or expired PDF, no word from the printer) waits for a person: an agent batch is never `missing`.
- **Print now takes the batch back first** and waits, up to about 24 seconds, until the office PC itself has answered: the relay's "Cancelled" is only the relay's word, and the PC may have started. If it had, nothing prints. If it does not
  answer, the first press says so and the second prints. Orders whose PDF the printer said came out are left out. The same happens to a waiting batch when the switch goes back to `chrome`.
- **No new batch while slips already made cannot reach the office PC** (no PDF can be made, or the relay takes none): each new batch books couriers.
- The hold list and a courier's check count as printed only once Windows has them.
- Paper that comes out by the other way after all (a late browser print, or a late PDF) puts the batch on paper too.
- Way back: `AUTO_PRINT_VIA=chrome`, restart, reload the office window.

### D240 — An optional Matte chip writes "(Matte Finish)" into the name (2026-12-25)

**The owner, 25 Dec:** whoever lists a product can choose the finish; a matte piece gets the ending "(Matte Finish)". Not mandatory, because matte pieces are rare.
- **One chip, off by default, never asked for.** "Finish (optional): Matte" under the material. It blocks nothing and is not carried to the next product.
- **The title suffix is the record**, so there is no column and no migration: the chip is on when the suffix holds the words, also when somebody typed them. A finish the shop must filter on would need its own tag or metafield.
- **The finish stands last and belongs to the piece.** The size and sub-category chips rewrite only the part before it, and a change of category drops the size but keeps the finish.
- Not shown for a category with its own choices (Jaipur Bags). Two old earrings say "(Matte Polish)" and were left alone.
- The standard description is unchanged: its last bullet still says "added protection and shine".
- D239 is taken by the unreleased branch `claude/agent-print`.

### D241 — The size is read from a ruler in the stock photograph (2026-12-28)

**The owner, 28 Dec:** customers do not know how big a piece is. A photograph may now show it beside an L-shaped ruler, as a second photograph or as the only one. No extra step in Loupe. First agreed: hidden until about 30 real pieces, measured with a caliper, agree. The same evening he
dropped that: "Ignore the 30 images rule, if we find any inaccuracies we will report it, but until then turn it on and let loupe generate any image with scale to show measurements."
- **The size reaches the customer as a picture**, the product's last one: the measured part of the enhanced picture on millimetre paper, drawn to scale by a program beside a plain disc of 27 mm (a circle, not a coin: his choice), with height and width in mm and
  "Sizes are approximate" small at the bottom. An image model never draws it, because it cannot keep a scale. When the enhanced piece has other proportions than the measured one (more than 8%, or 15% on a long thin drop), or stands at an angle, the photograph itself with two lines is used.
- **Behind the product's own pictures** (`src/lib/sizes/publish.ts`), so the first picture, the colours' pictures and the recorded media ids stay as they were. One per kind of part: five colours of one pendant get one. Its Shopify id is kept on `photo_sizes`.
  A product with one picture shows it on its card when a mouse hovers there, because the theme shows the second picture then.
- **Changed on 29 Dec, after he saw the first ones ("I want a proper second image like the one I am attaching"; "Go ahead and make it live"):** a grey ground, a centimetre scale on the left and below, the piece alone in the corner at true size, a faint ₹10 coin,
  "Dimensions : 0.95 cm x 1.2 cm". It is the product's **second** picture. Millimetre paper, the disc and the cut-out from the enhanced picture are gone.
  - The piece is drawn by the image model on pure white from the phone photograph alone; given the listing picture as well it added two rings. The scale, the size and the words stay the program's, because an image model cannot keep a scale. Drawn on white it needs no cutting out.
  - A drawing is used only when its proportions are the measured ones (10%, 15% on a long thin piece; at 8% two right drawings were refused for 8.3% and 9.2%) and a session has compared it with the phone photograph. Otherwise the product has no size picture: the plain photograph with two lines showed the plastic and the pen marks.
  - It costs one picture a piece on the ChatGPT seats, three at most.
  - His example says "S925 Silver". Left out: the stock is 316L steel and brass.
  - In Shopify it stands behind the first picture, also when it is added to a draft later (`productReorderMedia`); one that is there already stays where somebody put it. In the code the list still has it last, so no index moves.
  - A chain or bracelet with only a length keeps the photograph with its line.
  - A redo leaves it alone, because it is not made from the enhanced picture. A size without a picture is measured and drawn again with the next job on that photograph.
- **A size that comes or goes later changes one picture, nothing else** (`src/lib/sizes/shopify.ts`). The first version sent the whole draft again, and an independent review showed what that does to a draft finished in Shopify admin (D90): Loupe's old price and title
  and its old pictures went over the new ones. Now the size picture alone is added to, or taken off, a product that is a DRAFT in Shopify. A live product is not touched; older products get no size picture by themselves. No metafield and no theme change.
- **Wrong size: "Leave it off" under the photograph.** One press, and "Put it back". A person cannot type another size: the picture would still say the old one. Redo measures nothing again; it only redraws the picture.
- **The scale on the necklace bust** (he drew centimetres on its shoulder): one column of marks gives the size and the camera's tilt, good to about 3%. The pendant hangs nearer to the camera than the shoulder, so its size is taken times 0.96, estimated from the bust's shape and not
  yet checked against a piece measured by hand (`NEARER` in `ruler_bust.py`).
- **A person names nothing, Claude names the parts, a program measures.** Claude is good at seeing which thing is the pendant and poor at millimetres. The program is the other way round, and refuses when box and outline disagree. No size is fine, a wrong one is not.
- **A necklace's size is its pendant's** (the owner, later on 28 Dec: "we do not need the length of chain but only mainly pendant"). One photograph with the ruler is enough for the enhanced picture and the size picture. A plain chain without a pendant, a bracelet and an anklet keep their length.
- **The scale must prove itself:** long marks on both arms, short marks between them, and a red band that measures 1 cm. A red bag, a ruler with a wrong step or a cut-off arm gives nothing.
- **Both sides of the ruler are read.** The first batch after the release lay on its inch side (half inches and eighths) and was refused, rightly: read as centimetres a bracelet would have come out 2.5 times too small. The band is 1 cm wide on both sides, which tells them apart.
- **Pairs are found by looking, over the whole batch, and only when sure.** Filename order alone would pair neighbours wrongly. Not sure leaves two products in Pending, which a person sees. The measuring session looks at each pair again; a pair it does not confirm is undone, because two products are seen and a lost one is not.
- **The size belongs to the photograph** (`photo_sizes`, keyed by the stored object), not to the draft: a redo and a restock render make their own rows for the same object, and a write to the draft would break the editor's save token.
- **The ruler is cut out before the photograph is enhanced.** Only when it cannot be read does the photograph go on as it is.
- **No size without a second look.** The session must look at what was measured and approve it; a session that is cut off leaves no size.
- **Sessions of their own.** The enhance runbook, skill and push tool are untouched, and a failure in the size work costs only the size.
- **The same review found six more faults, all fixed before release:**
  - When Shopify could not fetch a product's own picture, the size picture's id was recorded in its place and the real one was never uploaded again. Ids are now matched by position with nothing taken out first.
  - The numbers of the size work start at 1 in every pass, and an earlier pass's drawing could be kept for another piece. `prepare` clears them, and `keep` takes only what this pass has.
  - Save draft pressed while another send of the same draft was running was lost without a word (older than D241). It now waits its turn, and says so on the draft when it gives up.
  - One missing file stopped every size and every undone pair of a pass.
  - After a redo whose new size picture was not good enough, the old one stayed and could show the very stone that was corrected. It was taken off then; since 29 Dec the picture does not come from the enhanced one, so a redo leaves it.
  - After a first send that was cut off, a retry gave files to pictures by position, size pictures included. With a size picture in play everything is uploaded again.
- "Leave it off" is for the photograph under which it is pressed. With several colours measured, the next colour's size picture then takes the place.
- Never from a photograph: ring size, kada size (chosen from lists), and how deep an earring is. A piece held in a hand is nearer to the camera than the ruler and is refused.

### D242 — Redo on every picture: he says what is wrong in his own words, and Claude corrects that picture (2026-12-28)

**The owner, 28 Dec:** when a picture comes out wrong, whoever lists it copies it to ChatGPT and edits it badly. Each picture gets a Redo button that asks what the issue is; he explains in broken wording, and the enhancer works out what he
meant, looks at the raw and the enhanced picture, and makes the correction.
- **D145 had this and it was used once in eleven weeks, because it could not work.** The chip appeared only once the product was saved, and `request_reenhance` refused every picture of a saved product: it wanted status `enhanced`, saving makes
  it `grouped`. Found on 28 Dec by pressing it in the local copy; no test had. A redo that did get through drew a completely new picture without ever seeing the wrong one, so what had been right changed as well.
- **On every picture, from the first click on a Pending tile.** Solid button. One question, one box, any language. Until the answer comes the tile and the row say Fixing; the new picture then takes its place in the open form by itself, with what
  Claude understood and changed written under it.
- **The job carries the picture he was looking at** (`agent_jobs.redo_version_id`, `current` in the claim), not merely the newest, beside the phone photograph. `raw_known: false` tells Claude there is no phone photograph to compare with.
- **An edit, not a new render.** His words say where to look, the phone photograph says what is right; on light, size and background his words win. A new picture only when the design or the scene as a whole is wrong, or two edits did not do it.
  Other clear mistakes in the design are corrected in the same go. The rules live in the runbook ("Redo jobs"), the tool in the enhance skill (`redo.py`).
- **Before the batches.** `agent_job_claim` takes a redo first: one person is waiting for it. A batch that is already running is not interrupted, so it can take about 20 minutes.
- **It always ends with words.** After three failed tries the picture itself says "Not fixed", is marked needs review, and Redo is free again.
- **A picture swap no longer sends stock** for a size Shopify already has. The draft's re-push used to send Loupe's number over one corrected in Shopify (BK789 went from 12 to 24 on 13 Dec). Price and choices are still sent. Save draft is unchanged.
- Not for a published product: Loupe never re-pushes those. If somebody launches while the correction runs, the shop keeps the old picture.
- **An independent review found six faults before release, all fixed:**
  - Save draft or Publish could put the rejected picture back in the shop. With one picture and no recorded media id the push adopted whatever Shopify held. Once a product id is on record, a missing media id now means the picture was changed, so it is uploaded.
  - A corrected picture whose push met another push gave up silently. It now waits its turn (six tries, five seconds apart).
  - A DRAFT push is refused for a product that is already listed in Loupe or live in Shopify. It would have taken the product off the shop.
  - A save refused only because that push had moved the draft's `updated_at` is sent once more with the new time, so typing is not lost. Another person's edit, or a picture the form has not seen, still refuses it.
  - While a redo waits, the same file delivered again counts as an answer ("nothing came out better"). It used to be thrown away as a duplicate, and the job ran three times.
  - The stored name carries eight characters of the file's hash, so a second try never collides with a file left by a failed first one.
- D241 is taken by the unreleased branch `claude/ruler-sizes`.

### D243 — A raw photograph is kept only while its product can be sold (2026-12-31)

**The owner, 30 and 31 Dec:** no redundant data on the servers. "Just keep the find system saved for the products which are in stock, as soon as they stock out, remove them as well"; "remove the old sold out product's raw images and if it
comes back it will have a raw image automatically", because every piece that arrives is photographed, a restock too.
- **This ends D109 for photographs of sold-out products, and only for those.** `retention_candidates`, `mark_versions_purged` and `isProtectedKey` still refuse originals; the new rule has its own query, its own marker and its own code (`src/lib/retention/sold-out.ts`).
- **Seven days after the stock reaches 0**, or the product is archived, for a cancelled order that puts the piece back. Loupe keeps no live stock, so the nightly retention job asks Shopify. No history is needed: an order or a stock change moves
  `updatedAt`, so stock 0 on a product nothing touched for a week has been 0 all week. Any other edit only makes the photograph wait longer.
  Stock is the sum of the sizes above zero, not Shopify's `totalInventory`, which nets an oversold size against one in stock.
- **What goes:** the phone photograph with its thumbnail and ruler twin, and the Drive original. The rows stay: a photograph becomes `status = 'removed'`, an original gets `purged_at`. Everything that shows or sends a photograph already asks for `uploaded`, so Find stops offering it.
- **What stays:** a photograph any of whose products is in stock, sold out for less than a week, DRAFT, untracked or unknown to Shopify; one still in work or waiting for a restock decision; one behind a picture that is not published yet. If Shopify says nothing at all is in stock, nothing is deleted.
- One entry per stored file, not per row: a restock decision copies the row and keeps the file. The query answers with one JSON value because PostgREST cuts a row reply at 1,000 without saying so.
- `GET /api/agent/images` also gives `source_photo_id`. A restock's receipt names a photograph and no image, so the matcher could never learn a confirmed restock; now it does, every night.

### D244 — One door for Qimati Saathi: where a parcel is, and a product's raw photograph (2026-12-31)

**The owner, 31 Dec:** Saathi (the WhatsApp inbox with AI answers, on this server) should send a raw photograph when a customer asks, and tell where an order is and when it was delivered. Planned with Fable 5.2 and Astra 6.3, who agreed on this part.
- **A door, not keys.** Saathi reads messages of strangers. The courier keys can also book and cancel, and AGENT_SECRET opens every agent route, so it gets neither: `POST /api/agent/saathi` with `SAATHI_SECRET` answers two reads and nothing else.
- **Parcel state in eight fixed words**, the last scan's time, the delivery scan's time, the hub's name and Delhivery's expected day. The couriers' answers also name the receiver; that stays here. Whose parcel it is, Saathi checks in Shopify before it asks.
- `return_to_branch` and `rtb_manifested` are a failed try at the delivery branch, not a return to the shop: read here as `attempted`. `trackedState` calls them returned and stays as it is, for Loupe's own alerts.
- **DTDC is asked slowly.** It allows 30 calls in about 10 seconds on the key that books parcels. One call at a time, never more than 15 in ten seconds, an answer is kept 20 minutes, and nothing is asked while fewer than 15 calls are left. D numbers, roll stickers, Tirupati and India Post have no API: `unsupported`. Digits are Delhivery's only when the shop names Delhivery, because Tirupati's numbers are digits too.
- **Measured on 40 DTDC parcels of 15 to 25 Dec:** 30 delivered (half within 1.9 days of the pickup, 90% within 3.9), 10 with no scan at all after the Jaipur branch. The door gives the last scan's time so that Saathi never calls such a parcel "on the way".
- **The raw photograph by the exact code only** (`find_raw_photos` searches by the first letters), of a product that was published, as an upright JPEG of at most 2,048 pixels without metadata. Parcel photographs show addresses and have no way out here.

### D245 — Sign-in returns to Visits too (2027-01-02)

**The owner, 1 Jan:** after signing in to Loupe he must land back on Visits. That page (`visits.qimati-eng.site`, server 3, `~/Desktop/Qimati/visit-recorder`) also
trusts Loupe's session cookie without being a face of this app, so a finished sign-in left him on Loupe, as it did for the SEO page before D231. Its button is to open
`/api/auth/google/start?for=visits`. The one fixed address of D231 is now a table of two, `SIGN_IN_RETURNS` in `lib/faces/faces.ts`: the link gives only a name, the
address is always read from the table. Any other name, or more than one, counts for nothing, and the sign-in ends on the face it started from. `next` can still name a
path, on that same address only.
Accepted, as in D231: a sign-in that is cancelled, fails or takes over ten minutes ends on Loupe's sign-in screen, and a second try from there ends on Loupe. The part
of an address after `#` never reaches a server, so Visits itself has to remember the tab or the recording that was open.

### D246 — The owner hears within ten minutes when slips stop printing (2027-01-02)

**The owner, 2 Jan:** auto print kept stopping since 20 Oct; find every cause, and tell him within 10 minutes when it stops in working hours, with what stopped and what to do.
- **Why the Chrome window stopped, proven in real Chrome and in Cloudflare's log:** `dispatch/print/loading.tsx` (D171, 16 Nov) puts the page behind a Suspense boundary, and React shows such a page only on the next animation frame. A covered window has none. So when a release turned the 3-minute refresh into a full load while another window lay over it, the page never started its timer again until somebody looked at it. D239 has no window, so nothing was changed in the page.
- **D239 was tested before anything new was built:** `tests/agent-release.test.ts` stops Loupe at every single call of a run, the call's work done or not, in the timed job and inside the print request; every order is on paper once and booked once, and an order caught while the courier was being asked stays red for a person, never booked again by itself. A release cannot do this: Next finishes its requests, and systemd waits 12 minutes and never kills.
- **`GET /api/print-health`** says what stands still and what to do, one cause at a time, the one to fix first. It writes nothing. Its own token (`PRINT_HEALTH_TOKEN`) opens this page only; empty = closed.
- **The alarm is not in Loupe.** It runs every minute on the Canada server (`alarm/` in the office print relay's repository), so it also speaks when Loupe or server 3 is down. A cause Loupe names is told after 4 minutes, slips that did not come out 8 minutes after they were sent, an order that waits without a cause after 7; once per stop, again when the cause changes, and once when printing works again. Monday to Saturday 11:00 to 16:30 IST, until 16:40 for what stood still before; on a Sunday only once the office PC has been on.
- **What the office PC's own log added (2 Jan):** on each of the six late mornings it covers (19, 22, 23, 26, 29, 30 Dec) the PC itself was still off, so the print agent cannot print earlier either, and nothing on that PC starts before somebody signs in to Windows; the alarm says so. The spells without the relay were the PC on a phone hotspot with its fixed office address, where only IPv6 works. 1 Jan, 22 minutes: paper out.
- **Slips not on paper are a stop only while nothing made later came out.** Of 248 batches from 16 Dec to 1 Jan, 95% were out within 2 minutes and each one over 8 minutes was a real stop. One lost batch among printed ones stays the paper watch's alert (D212).
- **Rejected:** an alert raised by Loupe's own timed job (silent when Loupe is), and a time stamp from the ?auto page (the waiting order itself shows the stop, whichever way prints).
