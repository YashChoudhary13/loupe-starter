-- Jaipur Bags: the category, its counter and six sub-categories (D183). DATA, not schema.
--
-- Needs migration 20261202090000_category_subcategories.sql first. Safe to run twice.
-- The local twin runs it after ./up.sh:
--   psql -h ~/Desktop/Qimati/loupe-twin/run -p 55432 -U postgres -d loupe -f scripts/jaipur-bags-category.sql
-- Production only on the owner's word, and only once these are answered:
--   * SKU prefix and category tag JBG are a working choice (JB is the Jewellery Box, BG the old coin pouches);
--   * the six sub-category tags below are Loupe's proposal; the theme's six smart collections must read the same;
--   * the Shopify taxonomy id is NOT verified: read the right one with the console's category search first;
--   * product type, the description lines and the default material are placeholders for his wording.

begin;

-- The same function the console's "+ New category" calls: category, counter at 0 (first SKU JBG001), audit event.
select public.create_console_category(
  'Jaipur Bags',
  'JBG',
  'Jaipur Bags {n}',
  'JBG',
  'gid://shopify/TaxonomyCategory/aa-5-4', -- UNVERIFIED (meant: Handbags); see above
  'script:jaipur-bags-category'
)
where not exists (select 1 from public.categories where sku_prefix = 'JBG');

update public.categories
   set product_type        = 'Bags',
       default_material    = '250 GSM cotton, quilted',
       default_description = E'Soft and padded, light to carry\n'
                          || E'Colour and print placement may vary slightly from piece to piece\n'
                          || E'Spot clean, or hand wash gently in cold water and dry in shade'
 where sku_prefix = 'JBG';

-- name = the chip; title_label = the title ending "(Tote Bag)" and the SEO noun; shopify_tag = its collection.
insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order)
select c.id, s.name, s.title_label, s.shopify_tag, s.sort_order
  from public.categories c
 cross join (values
   ('Totes',          'Tote Bag',         'JBG-Tote',      10),
   ('Pouches',        'Pouch',            'JBG-Pouch',     20),
   ('Shoulder Bags',  'Shoulder Bag',     'JBG-Shoulder',  30),
   ('Duffles',        'Duffle Bag',       'JBG-Duffle',    40),
   ('Sets of 3',      'Set of 3 Pouches', 'JBG-Set-of-3',  50),
   ('Hair Tool Bags', 'Hair Tool Bag',    'JBG-Hair-Tool', 60)
 ) as s(name, title_label, shopify_tag, sort_order)
 where c.sku_prefix = 'JBG'
on conflict (shopify_tag) do update
   set name = excluded.name, title_label = excluded.title_label, sort_order = excluded.sort_order, active = true;

select c.name, c.sku_prefix, c.shopify_tag, c.product_type, c.default_material,
       (select count(*) from public.category_subcategories s where s.category_id = c.id and s.active) as subcategories
  from public.categories c
 where c.sku_prefix = 'JBG';

commit;
