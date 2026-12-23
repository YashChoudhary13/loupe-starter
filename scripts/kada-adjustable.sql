-- Kada Bracelets: Adjustable, the fourth size choice, and the kadas already published that are
-- adjustable (D238). DATA, not schema. Needs the D238 app live (it sends custom.fit_type) and
-- scripts/kada-sizes.sql before it. Safe to run twice. Production only on the owner's word.
--
-- Adjustable stands instead of Small, Regular and the sizes, never beside them. The tag must stay
-- Adjustable: fitType() in src/lib/shopify/product-set.ts reads exactly that.
-- The list: open-ended cuffs and wire coils, read from the photographs on 2026-12-23. The shop's own
-- side (name, tags, fit) is Qimati SEO/implementation/kada-adjustable-2026-12-23/kada_fit.py.
--
-- To take the choice away: update public.category_subcategories set active = false where shopify_tag = 'Adjustable';

begin;
set local lock_timeout = '5s';

insert into public.category_subcategories (category_id, name, title_label, shopify_tag, sort_order)
select c.id, 'Adjustable', 'Adjustable', 'Adjustable', 40
  from public.categories c
 where c.sku_prefix = 'BK'
on conflict (category_id, name) do update
  set title_label = excluded.title_label, shopify_tag = excluded.shopify_tag, sort_order = excluded.sort_order, active = true;

create temp table adjustable on commit drop as
select d.id, d.title_suffix as old, regexp_replace(d.title_suffix, '\((regular|small)\)\s*$', '(Adjustable)', 'i') as new, s.name as was, a.id as chip
  from public.product_drafts d
  join public.categories c on c.id = d.category_id and c.sku_prefix = 'BK'
  join public.category_subcategories a on a.category_id = c.id and a.shopify_tag = 'Adjustable'
  join public.category_subcategories s on s.id = d.subcategory_id and s.shopify_tag in ('Small', 'Regular')
 where d.status = 'published'
   and d.reserved_sku in (
       'BK078', 'BK079', 'BK082', 'BK083', 'BK084', 'BK085', 'BK086', 'BK087', 'BK096', 'BK098', 'BK099', 'BK100',
       'BK101', 'BK102', 'BK103', 'BK123', 'BK136', 'BK164', 'BK165', 'BK166', 'BK168', 'BK169', 'BK170', 'BK171',
       'BK172', 'BK173', 'BK174', 'BK175', 'BK176', 'BK215', 'BK216', 'BK256', 'BK257', 'BK258', 'BK259', 'BK260',
       'BK261', 'BK262', 'BK263', 'BK264', 'BK265', 'BK280', 'BK285', 'BK315', 'BK352', 'BK353', 'BK354', 'BK355',
       'BK356', 'BK357', 'BK358', 'BK359', 'BK360', 'BK361', 'BK362', 'BK365', 'BK367', 'BK368', 'BK390', 'BK391',
       'BK397', 'BK407', 'BK408', 'BK450', 'BK451', 'BK452', 'BK453', 'BK454', 'BK455', 'BK517', 'BK533', 'BK536',
       'BK537', 'BK539', 'BK541', 'BK542', 'BK543', 'BK544', 'BK547', 'BK553', 'BK554', 'BK569', 'BK596', 'BK599',
       'BK600', 'BK646', 'BK652', 'BK661', 'BK664', 'BK665', 'BK666', 'BK669', 'BK671', 'BK672', 'BK703', 'BK704',
       'BK709', 'BK710', 'BK711', 'BK712', 'BK713', 'BK714', 'BK715', 'BK720', 'BK723', 'BK724', 'BK725', 'BK726',
       'BK727', 'BK728', 'BK729', 'BK801', 'BK802', 'BK805', 'BK810', 'BK825');

insert into public.events (entity_type, entity_id, event, detail, actor)
select 'product_draft', id, 'draft.title_suffix_changed',
       jsonb_build_object('from', old, 'to', new, 'size_was', was, 'reason', 'adjustable kada, owner 2026-12-23'), 'script:kada-adjustable'
  from adjustable;

update public.product_drafts d set subcategory_id = w.chip, title_suffix = w.new from adjustable w where d.id = w.id;

select coalesce(s.name, 'not chosen yet') as size, d.status, count(*), count(*) filter (where d.title_suffix ~ '\(Adjustable\)$') as named_adjustable
  from public.product_drafts d
  join public.categories c on c.id = d.category_id
  left join public.category_subcategories s on s.id = d.subcategory_id
 where c.sku_prefix = 'BK'
 group by 1, 2 order by 1, 2;

commit;
