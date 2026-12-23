-- Kada Bracelets: the required Small / Regular / sizes choice, and the same choice filled in on the
-- kadas already published (D236). DATA, not schema. Needs the D236 app live and migration
-- 20261223110000_sizes_subcategory.sql first. Safe to run twice. Production only on the owner's word.
--
-- The owner's rule for the old ones: "(Small)" in the title ending is Small; "(Regular)" or nothing is
-- Regular; a kada with sizes takes them. An unfinished draft without sizes stays empty: the
-- console asks. The tags must stay Small and Regular: the shop's Size filter reads exactly those.
--
-- To undo: update public.category_subcategories set active = false where category_id =
--   (select id from public.categories where sku_prefix = 'BK');

begin;
set local lock_timeout = '5s';

insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order)
select c.id, chip.name, chip.title_label, chip.shopify_tag, chip.sort_order
  from public.categories c
 cross join (values
   ('Small',            'Small',   'Small',   10),
   ('Regular',          'Regular', 'Regular', 20),
   ('Size 2.2 to 2.6',  null,      null,      30)
 ) chip (name, title_label, shopify_tag, sort_order)
 where c.sku_prefix = 'BK'
on conflict (category_id, name) do update
  set title_label = excluded.title_label, shopify_tag = excluded.shopify_tag, sort_order = excluded.sort_order, active = true;

update public.product_drafts d
   set subcategory_id = s.id
  from public.categories c
  join public.category_subcategories s on s.category_id = c.id
 where c.sku_prefix = 'BK'
   and d.category_id = c.id
   and d.subcategory_id is null
   and (d.status = 'published' or d.variant_kind in ('size', 'colour_size'))
   and coalesce(d.reserved_sku, '') not in ('BK410', 'BK411', 'BK416') -- since moved to Chain Bracelets and Earrings in Shopify
   and s.shopify_tag is not distinct from (case
         when d.variant_kind in ('size', 'colour_size') then null
         -- Renamed in Shopify since: the shop's name counts (read 2026-12-23).
         when d.reserved_sku in (
             'BK392', 'BK396', 'BK414', 'BK421', 'BK422', 'BK538', 'BK546', 'BK570', 'BK578',
             'BK579', 'BK580', 'BK581', 'BK582', 'BK583', 'BK584', 'BK585', 'BK586', 'BK587',
             'BK588', 'BK589', 'BK590', 'BK591', 'BK592', 'BK593', 'BK595', 'BK597', 'BK598',
             'BK601', 'BK602', 'BK609', 'BK612', 'BK614', 'BK615', 'BK616', 'BK618', 'BK619',
             'BK620', 'BK623', 'BK631', 'BK634', 'BK635') then 'Small'
         when d.reserved_sku in ('BK515', 'BK648') then 'Regular'
         when d.title_suffix ~* '\msmall\M' then 'Small'
         else 'Regular'
       end);

select coalesce(s.name, 'not chosen yet') as size, d.status, count(*)
  from public.product_drafts d
  join public.categories c on c.id = d.category_id
  left join public.category_subcategories s on s.id = d.subcategory_id
 where c.sku_prefix = 'BK'
 group by 1, 2 order by 1, 2;

commit;
