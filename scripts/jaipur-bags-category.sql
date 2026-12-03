-- Jaipur Bags: the category, its counter, its sub-categories (D183; the owner's re-cut of 2026-12-03),
-- the print choice and one standard description per sub-category (D185). DATA, not schema.
--
-- Needs migrations 20261202090000_category_subcategories.sql and
-- 20261203090000_category_choice_templates.sql first. Before or after the D185 app: the app before D185
-- ignores the choices and the sub-category texts and still fills the cotton default for a bag (D185.7).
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

-- D185: the operator picks the print where jewellery picks its metal. The cotton line moved into the
-- descriptions below; the cotton default stays for the app before D185 (the D185 app ignores a default
-- once choices exist, so the print is never prefilled). The category text is only the fallback before a
-- sub-category is picked (every bag needs one), so it has no {print} line: the print goes first.
update public.categories
   set product_type        = 'Bags',
       default_material    = '250 GSM cotton, quilted', -- kept (review 2026-12-03): the app before D185 fills it for a bag instead of a remembered metal; the D185 app ignores it once choices exist
       material_choices    = array['Block Print', 'Screen Print', 'Digital Print'],
       material_label      = 'Print',
       default_description = E'Quilted cotton bag\n'
                          || E'250 GSM cotton, soft and padded\n'
                          || E'Zip closure\n'
                          || E'Spot clean or gentle hand wash'
 where sku_prefix = 'JBG';

-- THE CHIPS, the one place to rename them. sort | chip (plural) | title ending and SEO noun (singular) | Shopify tag.
-- The tag is the key: the store's collections read it (recut_subcategories.mjs uses the same six), so rename the
-- chip or the title ending freely but never change a tag here. A row of an earlier list whose tag is not below is
-- retired (active = false), never deleted.
create temporary table jbg_chips (sort_order int, name text, title_label text, shopify_tag text) on commit drop;
insert into jbg_chips values
  (10, 'Pouch Sets of 3',  'Set of 3 Pouches', 'JBG-Set-of-3'),
  (20, 'Cosmetic Pouches', 'Cosmetic Pouch',   'JBG-Pouch'),       -- the quilted pouch, not the coin pouch
  (30, 'Coin Pouches',     'Coin Pouch',       'JBG-Coin-Pouch'),
  (40, 'Frill Sling Bags', 'Frill Sling Bag',  'JBG-Frill-Sling'),
  (50, 'Tote Bags',        'Tote Bag',         'JBG-Tote'),
  (60, 'Hair Tool Bags',   'Hair Tool Bag',    'JBG-Hair-Tool');

-- Each chip's standard bullets, one per line, the print where {print} stands. By tag.
insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order, default_description)
select c.id, chip.name, chip.title_label, chip.shopify_tag, chip.sort_order, t.body
  from public.categories c
 cross join jbg_chips chip
  left join (values
   -- The owner's wording.
   ('JBG-Set-of-3',
      E'Set of 3 quilted cotton pouches, sold as a set\n'
   || E'Small 5 x 6 inches, Medium 6 x 8 inches, Large 8 x 10 inches\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip top, white lining, 4 inner pockets\n'
   || E'Spot clean or gentle hand wash'),
   ('JBG-Coin-Pouch',
      E'Printed canvas coin pouch, 4 x 3 inches\n'
   || E'{print}\n'
   || E'Cotton canvas, sturdy and light\n'
   || E'Printed front, plain colour back\n'
   || E'Zip closure on top\n'
   || E'Fits coins, notes, cards, keys and earphones\n'
   || E'Slips into a pocket or handbag\n'
   || E'Spot clean or gentle hand wash'),
   ('JBG-Tote',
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
   -- Cosmetic Pouches, Frill Sling Bags and Hair Tool Bags: placeholders, AWAITING THE OWNER'S WORDING.
   ('JBG-Pouch',
      E'Quilted cotton cosmetic pouch\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip top, white lining\n'
   || E'Spot clean or gentle hand wash'),
   ('JBG-Frill-Sling',
      E'Quilted cotton frill sling bag, 11 x 6.5 x 3 inches\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip closure\n'
   || E'Spot clean or gentle hand wash'),
   ('JBG-Hair-Tool',
      E'Quilted cotton hair tool bag, 11.5 x 7.5 x 5 inches\n'
   || E'{print}\n'
   || E'250 GSM cotton, soft and padded\n'
   || E'Zip closure, short wrist loop\n'
   || E'Spot clean or gentle hand wash')
  ) as t(shopify_tag, body) on t.shopify_tag = chip.shopify_tag
 where c.sku_prefix = 'JBG'
on conflict (shopify_tag) do update
   set name = excluded.name, title_label = excluded.title_label, sort_order = excluded.sort_order,
       default_description = excluded.default_description, active = true;

-- Retired 2026-12-03: JBG-Shoulder (Shoulder Bags) and JBG-Duffle (Duffles), and any later row left off the list.
-- A draft still pointing at one opens with no chip picked and is blocked on Draft and Publish ("No sub-category.
-- Every Jaipur Bags product needs one (...)") until a current chip is picked; its title ending "(Shoulder Bag)" /
-- "(Duffle Bag)" stays until cleared by hand, because a chip rewrites only an ending a current chip wrote.
update public.category_subcategories s
   set active = false
  from public.categories c
 where s.category_id = c.id and c.sku_prefix = 'JBG' and s.active
   and s.shopify_tag not in (select shopify_tag from jbg_chips);

select c.name, c.sku_prefix, c.shopify_tag, c.product_type, c.default_material, c.material_label, c.material_choices,
       (select count(*) from public.category_subcategories s where s.category_id = c.id and s.active) as subcategories,
       (select count(*) from public.category_subcategories s
         where s.category_id = c.id and s.active and s.default_description like '%{print}%') as with_print_line
  from public.categories c
 where c.sku_prefix = 'JBG';

select s.sort_order, s.name, s.title_label, s.shopify_tag, s.active, s.default_description like '%{print}%' as print_line
  from public.category_subcategories s join public.categories c on c.id = s.category_id
 where c.sku_prefix = 'JBG'
 order by s.active desc, s.sort_order;

commit;
