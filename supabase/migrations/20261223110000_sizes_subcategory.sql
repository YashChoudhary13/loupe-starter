-- Loupe · D236 — a sub-category whose tags come from the sizes picked.
--
-- Kada Bracelets asks for Small, Regular, or the sizes 2.2 / 2.4 / 2.6. The first two are ordinary
-- sub-categories (D183). The third has no title ending and no tag of its own: a kada sold in 2.2 and
-- 2.6 is tagged Small and Regular. NULL in both columns says so; every existing row keeps both.
--
-- Rollout: the D236 app, then this file (`npm run db:push`), then the data (scripts/kada-sizes.sql).
-- The app before D236 must never meet a NULL here; before rolling back past it, set the kada rows
-- active = false.

-- Staff are listing while this runs: give up rather than queue every console read behind a
-- lock that does not come (run it again).
set local lock_timeout = '5s';

alter table public.category_subcategories
  alter column title_label drop not null,
  alter column shopify_tag drop not null,
  add constraint category_subcategories_label_with_tag check ((title_label is null) = (shopify_tag is null));

comment on column public.category_subcategories.shopify_tag is
  'D183. Exact Shopify tag sent beside the category tag. D236: NULL (with title_label NULL) means the sizes picked decide the tags (kadas: Small up to 2.4, Regular from 2.4).';
