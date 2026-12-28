-- D241: sizes read from the ruler in a stock photograph.
--
-- A design comes as two photographs (plain, and with an L-shaped ruler) or as the ruler one alone. The runner pairs
-- the two on its first pass, measures the piece, and posts the size and its picture here. The console shows them, and
-- the picture goes to Shopify behind the product's own pictures.
--
-- Additive. The app and the runner of before keep working: no existing function or column changes.

set local lock_timeout = '5s';

-- The ruler photograph of a pair points at the plain one. It is 'done' from that moment: nothing renders it, and
-- claim, close, cancel and retry leave it alone.
alter table public.agent_job_photos
  add column ruler_of uuid references public.agent_job_photos (id) on delete set null;
comment on column public.agent_job_photos.ruler_of is
  'D241: this photograph only shows the ruler beside the piece in that one. It is measured, never rendered.';

alter table public.agent_jobs add column rulers_checked_at timestamptz;
comment on column public.agent_jobs.rulers_checked_at is
  'D241: when the runner had looked through this batch for ruler pairs. Null: its next pass does that first.';

-- Keyed by the phone photograph's stored object, not by its row: a redo and a restock's new render each get a row
-- of their own for the same object, and all of them must find the same size.
create table public.photo_sizes (
  storage_key  text primary key,
  -- What was measured, numbers only; Loupe writes the words. Null when a ruler was there and could not be read.
  size         jsonb check (size is null or jsonb_typeof(size) = 'object'),
  -- The size picture, and its file on the product once it was sent there (null again when the picture changes).
  image_key         text,
  shopify_media_id  text,
  -- Why there is no size, in the operator's words.
  problem      text check (length(problem) <= 300),
  -- A person's own words instead of the measured ones; '' means show no size. Either way the size picture stays off the product.
  edited_text  text check (length(edited_text) <= 160),
  edited_by    text,
  edited_at    timestamptz,
  measured_at  timestamptz not null default now(),
  check ((size is null) <> (problem is null))
);
alter table public.photo_sizes enable row level security;
revoke all on public.photo_sizes from public, anon, authenticated;
grant select, insert, update, delete on public.photo_sizes to service_role;
comment on table public.photo_sizes is 'D241: the size of the piece in a phone photograph, read from the ruler beside it.';

-- The runner has looked through its batch, on the first pass over it: p_pairs is [{"ruler": uuid, "photo": uuid}], or
-- empty. Both photographs must still be undone; a photograph is in one pair at most.
create function public.agent_job_pair_rulers(p_job_id uuid, p_pairs jsonb, p_runner text)
returns integer
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_job  public.agent_jobs%rowtype;
  v_pair record;
  v_n    integer := 0;
begin
  select * into v_job from public.agent_jobs where id = p_job_id for update;
  if not found then
    raise exception 'agent_job_pair_rulers: no job %', p_job_id using errcode = 'P0002';
  end if;
  if v_job.status <> 'running' or v_job.runner is distinct from btrim(p_runner) then
    raise exception 'agent_job_pair_rulers: job % is not running under %', p_job_id, p_runner using errcode = '55000';
  end if;
  for v_pair in select * from jsonb_to_recordset(p_pairs) as x(ruler uuid, photo uuid) loop
    update public.agent_job_photos r
       set ruler_of = v_pair.photo, work_state = 'done', worked_at = now(), last_error = null
     where r.id = v_pair.ruler and r.job_id = p_job_id and r.status = 'uploaded' and r.work_state in ('waiting', 'working')
       and r.id <> v_pair.photo and r.ruler_of is null
       and not exists (select 1 from public.agent_job_photos o where o.ruler_of in (v_pair.photo, r.id))
       and exists (select 1 from public.agent_job_photos p
                    where p.id = v_pair.photo and p.job_id = p_job_id and p.status = 'uploaded'
                      and p.work_state in ('waiting', 'working') and p.ruler_of is null);
    if found then
      v_n := v_n + 1;
    end if;
  end loop;
  update public.agent_jobs set rulers_checked_at = now() where id = p_job_id;
  if v_n > 0 then
    insert into public.events (entity_type, entity_id, event, detail, actor)
    values ('agent_job', p_job_id, 'agent_job.rulers_paired', jsonb_build_object('label', v_job.label, 'pairs', v_n), btrim(p_runner));
  end if;
  return v_n;
end;
$$;

-- Not the same piece after all: the ruler photograph goes back to the queue as a product of its own.
create function public.agent_job_unpair_ruler(p_photo_id uuid, p_actor text)
returns boolean
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_photo  public.agent_job_photos%rowtype;
  v_status text;
  v_state  text;
begin
  select * into v_photo from public.agent_job_photos where id = p_photo_id;
  if not found then
    raise exception 'agent_job_unpair_ruler: no photograph %', p_photo_id using errcode = 'P0002';
  end if;
  -- The job first, then its photographs: the order every other function takes them in.
  select status into v_status from public.agent_jobs where id = v_photo.job_id for update;
  update public.agent_job_photos
     set ruler_of = null, attempts = 0, worked_at = null, last_error = null,
         -- The owner cancelled the batch meanwhile: this one stays out of the queue with the others.
         work_state = case when exists (select 1 from public.agent_job_photos o where o.job_id = v_photo.job_id and o.work_state = 'cancelled')
                           then 'cancelled' else 'waiting' end
   where id = p_photo_id and ruler_of is not null
  returning work_state into v_state;
  if not found then
    return false;
  end if;
  -- During a run the pass that ends puts the batch back by itself. A finished one has nobody left to do it.
  if v_state = 'waiting' and v_status in ('done', 'failed') then
    update public.agent_jobs set status = 'queued', queued_at = now(), finished_at = null, not_before = null where id = v_photo.job_id;
  end if;
  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('agent_job', v_photo.job_id, 'agent_job.ruler_unpaired', jsonb_build_object('photo_id', p_photo_id, 'filename', v_photo.filename), btrim(p_actor));
  return true;
end;
$$;

revoke all on function public.agent_job_pair_rulers(uuid, jsonb, text),
  public.agent_job_unpair_ruler(uuid, text) from public, anon, authenticated;
grant execute on function public.agent_job_pair_rulers(uuid, jsonb, text),
  public.agent_job_unpair_ruler(uuid, text) to service_role;
