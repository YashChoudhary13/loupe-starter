-- D243 (owner, 2026-12-31): "remove the old sold out product's raw images and if it comes back it will have a raw image
-- automatically". Find keeps the raw photograph of a product only while the product can be sold; every restock is
-- photographed again. This ends D109 for photographs of sold-out products only. The rows stay: only the files go.

-- 'removed': the file is gone on purpose. Everything that shows or sends a photograph asks for 'uploaded'.
alter table public.agent_job_photos drop constraint agent_job_photos_status_check;
alter table public.agent_job_photos add constraint agent_job_photos_status_check check (status in ('pending', 'uploaded', 'removed'));

-- Every stored raw photograph that belongs only to published products, with those products' Shopify ids. The caller asks
-- Shopify which of them are sold out. One entry per stored FILE: a restock decision copies the row, not the file.
-- Left out: a file still in work or waiting for a restock decision, or behind any picture or draft not published yet.
-- One jsonb value, not rows: PostgREST cuts a row reply at 1,000 without a word.
create function public.raw_photo_products()
returns jsonb
language sql stable
set search_path = ''
as $$
  with photo as (
    select id, storage_key, thumb_key, coalesce(ruler_of, id) as piece,
           restock_state is not distinct from 'pending' or work_state in ('waiting', 'working') as busy
      from public.agent_job_photos where status = 'uploaded'
  ), file as (
    select storage_key, array_agg(id) as photo_ids, array_remove(array_agg(distinct thumb_key), null) as thumbs, bool_or(busy) as busy
      from photo group by storage_key
  ), source as (  -- every row a delivery may point at: the file's own rows, and for a ruler photograph those of its piece
    select distinct p.storage_key, same.id
      from photo p
      join public.agent_job_photos piece on piece.id = p.piece
      join public.agent_job_photos same on same.storage_key = piece.storage_key
  ), phone as (
    select s.storage_key, f.status = 'published' as out, d.id as draft_id, d.status::text as draft_status, d.shopify_product_id
      from source s
      join public.intake_files f on f.agent_source_photo_id = s.id
      left join public.image_versions v on v.intake_file_id = f.id
      left join public.product_draft_images i on i.image_version_id = v.id
      left join public.product_drafts d on d.id = i.product_draft_id
  ), original as (
    select o.id, o.storage_key, o.thumb_key, f.status = 'published' as out, d.id as draft_id, d.status::text as draft_status, d.shopify_product_id
      from public.image_versions o
      join public.intake_files f on f.id = o.intake_file_id and f.source = 'drive'
      left join public.image_versions v on v.intake_file_id = f.id
      left join public.product_draft_images i on i.image_version_id = v.id
      left join public.product_drafts d on d.id = i.product_draft_id
     where o.kind = 'original' and o.purged_at is null
  ), found as (
    select file.storage_key as key, file.thumbs, file.photo_ids, null::uuid as version_id, array_agg(distinct p.shopify_product_id) filter (where p.draft_id is not null) as products
      from file join phone p using (storage_key)
     where not file.busy
     group by file.storage_key, file.thumbs, file.photo_ids
    having bool_and(p.out) and count(p.draft_id) > 0 and bool_and(p.draft_id is null or (p.draft_status = 'published' and p.shopify_product_id is not null))
    union all
    select o.storage_key, array_remove(array[o.thumb_key], null), '{}', o.id, array_agg(distinct o.shopify_product_id) filter (where o.draft_id is not null)
      from original o
     group by o.id, o.storage_key, o.thumb_key
    having bool_and(o.out) and count(o.draft_id) > 0 and bool_and(o.draft_id is null or (o.draft_status = 'published' and o.shopify_product_id is not null))
  )
  select coalesce(jsonb_agg(to_jsonb(found) order by found.key), '[]'::jsonb) from found
$$;

create function public.mark_raw_photos_removed(p_photo_ids uuid[], p_version_ids uuid[], p_actor text)
returns integer
language plpgsql volatile
set search_path = ''
as $$
declare v_photos integer; v_originals integer;
begin
  update public.agent_job_photos set status = 'removed', thumb_key = null where id = any (p_photo_ids) and status = 'uploaded';
  get diagnostics v_photos = row_count;
  update public.image_versions set purged_at = now() where id = any (p_version_ids) and kind = 'original' and purged_at is null;
  get diagnostics v_originals = row_count;
  if v_photos + v_originals > 0 then
    insert into public.events (entity_type, entity_id, event, detail, actor)
    values ('system', null, 'retention.raw_photos_removed', jsonb_build_object('photos', v_photos, 'originals', v_originals), p_actor);
  end if;
  return v_photos + v_originals;
end;
$$;

-- As in D173, except that an original whose file is gone is no longer offered (158 of them opened to an error).
create or replace function public.find_raw_photos(p_prefix text, p_limit integer default 30)
returns table (code text, kind text, photo_id uuid, thumb_key text, taken_at timestamptz)
language sql stable
set search_path = ''
as $$
  with files as (
    select distinct d.reserved_sku, f.id as intake_id, f.source, f.agent_source_photo_id
      from public.product_drafts d
      join public.product_draft_images i on i.product_draft_id = d.id
      join public.image_versions v on v.id = i.image_version_id
      join public.intake_files f on f.id = v.intake_file_id
     where p_prefix ~ '^[A-Z]{1,4}[0-9]{0,8}$'
       and d.reserved_sku like p_prefix || '%'
  ), photos as (
    select f.reserved_sku as code, 'phone' as kind, p.id as photo_id, p.thumb_key, p.created_at as taken_at
      from files f
      join public.agent_job_photos p on p.id = f.agent_source_photo_id and p.status = 'uploaded'
    union
    select f.reserved_sku, 'original', o.id, o.thumb_key, o.created_at
      from files f
      join public.image_versions o on o.intake_file_id = f.intake_id and o.kind = 'original' and o.purged_at is null
     where f.source in ('drive', 'upload')
  )
  select p.code, p.kind, p.photo_id, p.thumb_key, p.taken_at
    from photos p
   order by (p.code = p_prefix) desc, p.code, p.taken_at
   limit least(greatest(coalesce(p_limit, 30), 1), 60)
$$;

revoke all on function public.raw_photo_products(), public.mark_raw_photos_removed(uuid[], uuid[], text) from public, anon, authenticated;
grant execute on function public.raw_photo_products(), public.mark_raw_photos_removed(uuid[], uuid[], text) to service_role;
