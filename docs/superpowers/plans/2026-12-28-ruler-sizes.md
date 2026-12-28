# Sizes from ruler photographs (D241): design and plan

> For agentic workers: executed inline with superpowers:executing-plans. Steps are ticked here as they are done.

**Goal:** the owner puts an L-shaped ruler beside a piece when photographing it; its size reaches the listing with no further step in Loupe.

**Agreed with the owner, 2026-12-28:** a design comes as two photographs (plain, and with the ruler) or as the ruler one alone. Loupe pairs them itself.
A size that cannot be read is left blank, never guessed. **Later the same day he dropped the caliper check and ordered the release with a size picture on the product: see D241 in DECISIONS.md, which overrides what follows.**

**Shape:** the size belongs to the phone photograph (`agent_job_photos`). Every render, re-render and restock already points back to that row
(`intake_files.agent_source_photo_id`), so a draft finds its size through its pictures and neither Save nor Publish gets a new field.

## Rules
- The scale counts only when the red band (1 cm), the whole-centimetre marks and the half marks all agree (`ruler.py`). Doubled numbers cannot pass.
- Claude names the parts and draws a box; the outline is found by code; a number counts only when both agree (`ruler_measure.py`).
- No ring or kada diameter from a photograph, no earring depth. Rings and kadas keep their size choices.
- Pairing happens over the whole batch at the start of its first pass, by Claude looking at numbered contact sheets; the measuring session looks at each pair again. Not sure means not paired:
  two products in Pending, which a person joins or discards.
- A failure anywhere in this feature never holds a photograph, a render or a publish back.
- **Hidden by absence:** this stage contains no code that sends a size to Shopify. The product page (metafields, size picture, theme row, backfill) is stage 2, after the caliper check.
- The repository is public: no stock photographs in it. Tests draw their own ruler.

## Tasks
- [x] 1. `deploy/agent-runner/ruler.py`, `ruler_measure.py`, `test_ruler.py`: read the ruler, straighten, measure.
- [x] 2. Migration `20261228150000_ruler_sizes.sql`: table `photo_sizes` (keyed by the phone photograph's stored object, because a redo and a restock's new
      render each get their own row for the same object), `agent_job_photos.ruler_of`, `agent_jobs.rulers_checked_at`; functions
      `agent_job_pair_rulers`, `agent_job_unpair_ruler`.
- [x] 3. `src/lib/sizes/text.ts` (numbers to words, pure) and `server.ts` (store, read, edit); tests `tests/size-text.test.ts`.
- [x] 4. Routes `POST /api/agent/rulers` (photos, pairs, unpair) and `POST /api/agent/sizes`; the claim names each photograph's ruler twin.
- [x] 5. Console: a Size line in the editor with the size picture beside it, editable, marked "not shown to customers yet".
- [x] 6. Runner: `ruler_job.py` (gather, pairs, prepare, look, measure, send), `ruler_pair.prompt.md`, `ruler_measure.prompt.md`, `agent-runner.sh`. The size work is a session of its own beside
      the enhancing ones, so the runbook, the enhance skill and the push tool stay as they are. Built on the runner live on server 3, which is newer than the repo's.
- [x] 7. End to end on the local copy (loupe-twin) with the owner's two photographs; whole suite, tsc, eslint, build; review.
- [ ] 8. Ask the owner before anything goes live. Then the caliper sheet for 30 pieces, then stage 2.

## Interfaces
- Size JSON (runner to Loupe): `{"v":1,"parts":[{"name":"pendant","h":19.8,"w":12.8}],"length":{"name":"chain|bracelet|anklet","mm":387,"extender_mm":47},"error_mm":0.17,"marks":42}`
- `POST /api/agent/rulers` `{"action":"photos","job_id"}` → every undone photograph `{"id","filename","url"}`; `{"action":"pairs","job_id","pairs":[{"ruler","photo"}]}`; `{"action":"unpair","batch","filename"}`.
- `POST /api/agent/sizes` multipart: `batch`, `source_filename`, then `size` (JSON above) with `file` (the size picture), or `problem`.
- Claimed photographs gain `ruler: {"filename","url"} | null` and `sized: boolean`; the job gains `rulers_checked: boolean`.
