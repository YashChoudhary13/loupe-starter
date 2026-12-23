-- Loupe · D237 — a sub-category that sends a tag and leaves the title alone.
--
-- Men's Jewellery asks what a piece is (ring, necklace, chain bracelet, kada, earrings). The shop needs the
-- tag; the name stays "Men's Jewellery 152". So title_label may be NULL while shopify_tag is not.
-- D236's "the sizes picked decide" stays: that row has neither, and it is now shopify_tag alone that says so.
--
-- Rollout: the D237 app, then this file (`npm run db:push`), then the data (scripts/mens-types.sql).
-- The D236 app reads a NULL title_label as "sold in sizes", so before rolling back past D237 set the men's
-- rows active = false.

-- Staff are listing while this runs: give up rather than queue every console read behind a
-- lock that does not come (run it again).
set local lock_timeout = '5s';

alter table public.category_subcategories
  drop constraint category_subcategories_label_with_tag,
  add constraint category_subcategories_label_with_tag check (title_label is null or shopify_tag is not null);

comment on column public.category_subcategories.title_label is
  'D183. Singular; picking the sub-category fills the title ending with it. D237: NULL leaves the title alone.';
