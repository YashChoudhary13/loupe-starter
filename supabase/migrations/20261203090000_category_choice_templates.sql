-- Loupe · D185 — a category's own choice list instead of 304 / 316L / Brass, and a standard
-- description per sub-category.
--
-- Jaipur Bags: the operator picks Block Print, Screen Print or Digital Print where jewellery
-- picks its metal, and the sub-category chip (Totes, Pouches, ...) fills that sub-category's
-- own bullets, with the print as the line marked {print}. The pick is stored where a custom
-- material already is (product_drafts.custom_material), so no function changes.
--
-- Rollout: this file first (`npm run db:push`), the app after, the data last
-- (scripts/jaipur-bags-category.sql). Three nullable columns that the deployed app never
-- reads; NULL everywhere means today's behaviour.

-- Staff are listing while this runs: give up rather than queue every console read behind a
-- lock that does not come (db:push rolls the file back; run it again).
set local lock_timeout = '5s';

alter table public.categories
  add column material_choices text[] check (
    material_choices is null
    or (cardinality(material_choices) between 1 and 20 and array_position(material_choices, null) is null)
  ),
  add column material_label text check (
    material_label is null or (material_label = btrim(material_label) and length(material_label) between 1 and 40)
  );

comment on column public.categories.material_choices is
  'D185. The only values the material field may take in this category, shown as chips in place of the jewellery materials (Jaipur Bags: Block Print, Screen Print, Digital Print). Stored on the draft as custom_material; never a Shopify tag, not written to custom.material. NULL keeps the jewellery materials.';
comment on column public.categories.material_label is
  'D185. What the console calls the material field in this category (Jaipur Bags: Print). NULL says Material.';

alter table public.category_subcategories
  add column default_description text check (
    default_description is null or length(btrim(default_description)) between 1 and 5000
  );

comment on column public.category_subcategories.default_description is
  'D185. The sub-category''s standard description, one bullet per line; a line {print} is replaced by the material field (the print), else it goes first. NULL uses categories.default_description.';
