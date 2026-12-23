-- Men's Jewellery: the required type, and the type of the 149 pieces already in the shop (D237).
-- DATA, not schema. Needs the D237 app live and migration 20261223150000_tag_only_subcategory.sql first.
-- Safe to run twice. Production only on the owner's word.
--
-- The tags carry MJ- on purpose: the shop's Necklaces page collects the tag Necklace, Rings the tag rings and
-- Earrings the tag earrings, so a plain tag would put a men's piece on those pages too. The shop's Type
-- filter and the label on the photograph (theme: qm-filters, product-badge) read exactly these five.
-- Types read from the photographs on 2026-12-23, each checked against the photograph's own description.
--
-- To undo: update public.category_subcategories set active = false where category_id =
--   (select id from public.categories where sku_prefix = 'MJ');

begin;
set local lock_timeout = '5s';

insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order)
select c.id, chip.name, null, chip.shopify_tag, chip.sort_order
  from public.categories c
 cross join (values
   ('Necklaces',       'MJ-Necklace',       10),
   ('Chain Bracelets', 'MJ-Chain-Bracelet', 20),
   ('Rings',           'MJ-Ring',           30),
   ('Kada Bracelets',  'MJ-Kada-Bracelet',  40),
   ('Earrings',        'MJ-Earrings',       50)
 ) chip (name, shopify_tag, sort_order)
 where c.sku_prefix = 'MJ'
on conflict (category_id, name) do update
  set title_label = excluded.title_label, shopify_tag = excluded.shopify_tag, sort_order = excluded.sort_order, active = true;

update public.product_drafts d
   set subcategory_id = s.id
  from public.categories c
  join public.category_subcategories s on s.category_id = c.id
 where c.sku_prefix = 'MJ'
   and d.category_id = c.id
   and d.subcategory_id is null
   and s.shopify_tag = (case
         when d.reserved_sku in (
           'MJ001', 'MJ002', 'MJ003', 'MJ004', 'MJ005', 'MJ006', 'MJ007', 'MJ058', 'MJ059', 'MJ060', 'MJ061', 'MJ062',
           'MJ063', 'MJ064', 'MJ065', 'MJ066', 'MJ067', 'MJ068', 'MJ079', 'MJ083') then 'MJ-Ring'
         when d.reserved_sku in (
           'MJ141', 'MJ142', 'MJ143', 'MJ144', 'MJ145', 'MJ146', 'MJ147', 'MJ148', 'MJ149') then 'MJ-Kada-Bracelet'
         when d.reserved_sku in (
           'MJ012', 'MJ013', 'MJ015', 'MJ016', 'MJ019', 'MJ022', 'MJ023', 'MJ024', 'MJ025', 'MJ026', 'MJ032', 'MJ034',
           'MJ035', 'MJ050', 'MJ051', 'MJ052', 'MJ077', 'MJ078', 'MJ086', 'MJ087', 'MJ089', 'MJ090', 'MJ091', 'MJ092',
           'MJ093', 'MJ095', 'MJ098', 'MJ101', 'MJ102', 'MJ103', 'MJ106', 'MJ107', 'MJ109', 'MJ111', 'MJ112', 'MJ113',
           'MJ114', 'MJ115', 'MJ116', 'MJ117', 'MJ118') then 'MJ-Chain-Bracelet'
         when d.reserved_sku in (
           'MJ008', 'MJ009', 'MJ010', 'MJ011', 'MJ014', 'MJ017', 'MJ018', 'MJ021', 'MJ027', 'MJ028', 'MJ029', 'MJ030',
           'MJ031', 'MJ033', 'MJ036', 'MJ037', 'MJ038', 'MJ039', 'MJ040', 'MJ041', 'MJ042', 'MJ043', 'MJ044', 'MJ045',
           'MJ046', 'MJ047', 'MJ048', 'MJ049', 'MJ053', 'MJ054', 'MJ055', 'MJ056', 'MJ057', 'MJ069', 'MJ070', 'MJ071',
           'MJ072', 'MJ073', 'MJ074', 'MJ075', 'MJ076', 'MJ080', 'MJ081', 'MJ082', 'MJ084', 'MJ088', 'MJ094', 'MJ096',
           'MJ097', 'MJ099', 'MJ100', 'MJ104', 'MJ105', 'MJ108', 'MJ110', 'MJ119', 'MJ120', 'MJ121', 'MJ122', 'MJ123',
           'MJ124', 'MJ125', 'MJ126', 'MJ127', 'MJ128', 'MJ129', 'MJ130', 'MJ131', 'MJ132', 'MJ133', 'MJ134', 'MJ135',
           'MJ136', 'MJ137', 'MJ138', 'MJ139', 'MJ140', 'MJ150', 'MJ151') then 'MJ-Necklace'
       end);

select coalesce(s.name, 'not chosen yet') as type, d.status, count(*)
  from public.product_drafts d
  join public.categories c on c.id = d.category_id
  left join public.category_subcategories s on s.id = d.subcategory_id
 where c.sku_prefix = 'MJ'
 group by 1, 2 order by 1, 2;

commit;
