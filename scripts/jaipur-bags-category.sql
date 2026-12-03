-- Jaipur Bags: the category, its counter, six sub-categories (D183), the print choice and
-- one standard description per sub-category (D185). DATA, not schema.
--
-- Needs migrations 20261202090000_category_subcategories.sql and
-- 20261203090000_category_choice_templates.sql first, and the D185 app deployed before it runs:
-- the older app would offer 304 / 316L / Brass for a bag once default_material is gone.
-- Safe to run twice. The local twin runs it after ./up.sh:
--   psql -h ~/Desktop/Qimati/loupe-twin/run -p 55432 -U postgres -d loupe -f scripts/jaipur-bags-category.sql
-- Production only on the owner's word.

begin;

-- The same function the console's "+ New category" calls: category, counter at 0 (first SKU JBG001), audit event.
select public.create_console_category(
  'Jaipur Bags',
  'JBG',
  'Jaipur Bags {n}',
  'JBG',
  'gid://shopify/TaxonomyCategory/lb', -- Luggage & Bags: read from Shopify's taxonomy 2026-12-02; the one node that covers totes, pouches and duffles
  'script:jaipur-bags-category'
)
where not exists (select 1 from public.categories where sku_prefix = 'JBG');

-- D185: the operator picks the print where jewellery picks its metal; no default, so it is never forgotten.
-- The cotton line moved into the descriptions below. The category text is only the fallback before a
-- sub-category is picked (every bag needs one), so it has no {print} line: the print goes first.
update public.categories
   set product_type        = 'Bags',
       default_material    = null,
       material_choices    = array['Block Print', 'Screen Print', 'Digital Print'],
       material_label      = 'Print',
       default_description = E'Quilted cotton bag\n'
                          || E'250 GSM cotton, soft and padded\n'
                          || E'Zip closure\n'
                          || E'Spot clean or gentle hand wash'
 where sku_prefix = 'JBG';

-- name = the chip; title_label = the title ending "(Tote Bag)" and the SEO noun; shopify_tag = its collection;
-- default_description = its standard bullets, one per line, the print where {print} stands (the owner's wording).
insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order, default_description)
select c.id, s.name, s.title_label, s.shopify_tag, s.sort_order, s.default_description
  from public.categories c
 cross join (values
   ('Totes', 'Tote Bag', 'JBG-Tote', 10,
      E'Quilted cotton tote bag, 12 x 12 inches\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Two quilted shoulder handles\n'
   || E'Striped piping on handles and edges\n'
   || E'Zip top keeps things secure\n'
   || E'White quilted lining\n'
   || E'1 inner pocket for phone or keys\n'
   || E'Roomy for daily use, shopping and travel\n'
   || E'Light to carry, folds flat\n'
   || E'Spot clean or gentle hand wash'),
   ('Pouches', 'Pouch', 'JBG-Pouch', 20, -- the coin pouch
      E'Printed canvas coin pouch, 4 x 3 inches\n'
   || E'{print}\n'
   || E'Cotton canvas, sturdy and light\n'
   || E'Printed front, plain colour back\n'
   || E'Zip closure on top\n'
   || E'Fits coins, notes, cards, keys and earphones\n'
   || E'Slips into a pocket or handbag\n'
   || E'Spot clean or gentle hand wash'),
   -- Shoulder Bags, Duffles and Hair Tool Bags: generic text, AWAITING THE OWNER'S WORDING (size, handles, lining, pockets).
   ('Shoulder Bags', 'Shoulder Bag', 'JBG-Shoulder', 30,
      E'Quilted cotton shoulder bag\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip closure\n'
   || E'Spot clean or gentle hand wash'),
   ('Duffles', 'Duffle Bag', 'JBG-Duffle', 40,
      E'Quilted cotton duffle bag\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip closure\n'
   || E'Spot clean or gentle hand wash'),
   ('Sets of 3', 'Set of 3 Pouches', 'JBG-Set-of-3', 50,
      E'Set of 3 quilted cotton pouches, sold as a set\n'
   || E'Small 5 x 6 inches, Medium 6 x 8 inches, Large 8 x 10 inches\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip top, white lining, 4 inner pockets\n'
   || E'Spot clean or gentle hand wash'),
   ('Hair Tool Bags', 'Hair Tool Bag', 'JBG-Hair-Tool', 60,
      E'Quilted cotton hair tool bag\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip closure\n'
   || E'Spot clean or gentle hand wash')
 ) as s(name, title_label, shopify_tag, sort_order, default_description)
 where c.sku_prefix = 'JBG'
on conflict (shopify_tag) do update
   set name = excluded.name, title_label = excluded.title_label, sort_order = excluded.sort_order,
       default_description = excluded.default_description, active = true;

select c.name, c.sku_prefix, c.shopify_tag, c.product_type, c.default_material, c.material_label, c.material_choices,
       (select count(*) from public.category_subcategories s where s.category_id = c.id and s.active) as subcategories,
       (select count(*) from public.category_subcategories s
         where s.category_id = c.id and s.active and s.default_description like '%{print}%') as with_print_line
  from public.categories c
 where c.sku_prefix = 'JBG';

commit;
