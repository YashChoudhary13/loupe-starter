-- D242 (2026-12-28): Redo on every picture. The job remembers which version the operator was looking at,
-- so Claude gets the wrong picture beside the phone photograph; a redo is taken before a waiting batch;
-- and a redo that gives up says so on the picture instead of only dropping its mark.
-- Additive for the running app: request_reenhance still answers to the four arguments of D145.

alter table public.agent_jobs
  add column redo_version_id uuid references public.image_versions (id) on delete set null;
comment on column public.agent_jobs.redo_version_id is
  'D242: the picture that was on the operator''s screen when he pressed Redo.';

-- As in D145, plus p_version_id. Dropped first: with the default, two signatures would be ambiguous.
drop function public.request_reenhance(uuid, text, text, text);
create function public.request_reenhance(
  p_intake_file_id uuid, p_note text, p_actor text, p_label text, p_version_id uuid default null
)
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_file   public.intake_files%rowtype;
  v_photo  public.agent_job_photos%rowtype;
  v_key    text;
  v_name   text;
  v_bytes  integer;
  v_label  text := left(btrim(coalesce(p_label, '')), 80);
  v_note   text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_job    uuid;
  v_seen   uuid;
  v_n      integer := 1;
begin
  if v_note is null then
    raise exception 'request_reenhance: say what should change' using errcode = '22023';
  end if;
  if length(v_label) < 3 then
    raise exception 'request_reenhance: label is required' using errcode = '22023';
  end if;
  select * into v_file from public.intake_files where id = p_intake_file_id for update;
  if not found then
    raise exception 'request_reenhance: no intake_file %', p_intake_file_id using errcode = 'P0002';
  end if;
  -- D145 allowed 'enhanced' alone, so every picture of a saved product ('grouped') was refused.
  if v_file.status not in ('enhanced', 'grouped') then
    raise exception 'request_reenhance: % is %, not in the console', v_file.filename, v_file.status using errcode = '55000';
  end if;
  if v_file.reenhance_job_id is not null then
    raise exception 'request_reenhance: % is already being re-enhanced', v_file.filename using errcode = '55000',
      hint = 'Wait for the current redo to finish.';
  end if;
  if exists (select 1 from public.product_drafts d where d.id = v_file.product_draft_id and d.status = 'published') then
    raise exception 'request_reenhance: % is already listed', v_file.filename using errcode = '55000';
  end if;
  -- D242: the picture that is wrong is the one on his screen, which need not be the newest.
  select id into v_seen from public.image_versions
   where intake_file_id = p_intake_file_id and (id = p_version_id or (p_version_id is null and is_selected))
   order by version_no desc limit 1;
  if v_seen is null then
    raise exception 'request_reenhance: that picture is not one of %', v_file.filename using errcode = '22023';
  end if;

  -- The reference: the supplier photograph when known, else the image as it is now.
  if v_file.agent_source_photo_id is not null then
    select * into v_photo from public.agent_job_photos where id = v_file.agent_source_photo_id;
  end if;
  if v_photo.id is not null then
    v_key := v_photo.storage_key; v_name := v_photo.filename; v_bytes := v_photo.bytes;
  else
    select storage_key into v_key from public.image_versions where id = v_seen;
    v_name := v_file.filename; v_bytes := v_file.bytes::integer;
  end if;
  if v_key is null then
    raise exception 'request_reenhance: % has no stored image to work from', v_file.filename using errcode = '55000';
  end if;

  while exists (select 1 from public.agent_jobs where label = v_label) loop
    v_n := v_n + 1;
    v_label := left(btrim(coalesce(p_label, '')), 76) || ' ' || v_n::text;
  end loop;

  insert into public.agent_jobs (label, kind, instructions, redo_of_intake_id, redo_version_id, status, created_by, queued_at, photo_count)
  values (v_label, 'redo', v_note, p_intake_file_id, v_seen, 'queued', btrim(p_actor), now(), 1)
  returning id into v_job;
  insert into public.agent_job_photos (job_id, storage_key, filename, bytes, status)
  values (v_job, v_key, v_name, v_bytes, 'uploaded');
  update public.intake_files set reenhance_job_id = v_job, reenhance_note = v_note where id = p_intake_file_id;

  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('intake_file', p_intake_file_id, 'intake.reenhance_requested',
          jsonb_build_object('job_id', v_job, 'label', v_label, 'note', v_note, 'reference', v_key, 'version_id', v_seen), btrim(p_actor));
  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('agent_job', v_job, 'agent_job.queued', jsonb_build_object('label', v_label, 'photo_count', 1, 'kind', 'redo'), btrim(p_actor));
  return jsonb_build_object('job_id', v_job, 'label', v_label);
end;
$$;

-- As in D170, except the order.
create or replace function public.agent_job_claim(p_runner text, p_lease_seconds integer, p_max_photos integer default null)
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_job   public.agent_jobs%rowtype;
  v_lease integer := least(greatest(coalesce(p_lease_seconds, 1800), 60), 14400);
  v_max   integer := least(greatest(coalesce(p_max_photos, 1000), 1), 1000);
  v_taken integer;
  v_retaken boolean;
begin
  select * into v_job from public.agent_jobs
   where (status = 'queued' and (not_before is null or not_before <= now()))
      or (status = 'running' and lease_until < now())
   -- D242: somebody is waiting in front of a redo, and it is one picture.
   order by (kind = 'redo') desc, queued_at nulls last
   limit 1
   for update skip locked;
  if not found then
    return null;
  end if;
  v_retaken := v_job.status = 'running';
  if v_retaken then
    -- A run whose lease lapsed counts as a failed try. Its photographs wait their minute like any other
    -- failed try, so a run that crashes at once cannot spin; the next claim takes them.
    perform public.agent_job_close_pass(v_job.id, 'error', null, null, 'The runner stopped in the middle of the run.', 0, p_runner);
    return null;
  else
    perform public.agent_job_sync_photos(v_job.id);
  end if;
  update public.agent_job_photos set work_state = 'working'
   where id in (select id from public.agent_job_photos
                 where job_id = v_job.id and status = 'uploaded' and work_state = 'waiting'
                 order by created_at, id limit v_max);
  get diagnostics v_taken = row_count;
  if v_taken = 0 then
    perform public.agent_job_close_pass(v_job.id, 'ok', null, null, null, 0, p_runner);
    return null;
  end if;
  update public.agent_jobs
     set status = 'running', runner = btrim(p_runner), lease_until = now() + make_interval(secs => v_lease),
         started_at = coalesce(started_at, now()), finished_at = null, error = null,
         not_before = null, hold_reason = null, passes = passes + 1
   where id = v_job.id;
  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('agent_job', v_job.id, 'agent_job.claimed',
          jsonb_build_object('label', v_job.label, 'kind', v_job.kind, 'lease_seconds', v_lease, 'retaken', v_retaken,
                             'photos', v_taken, 'pass', v_job.passes + 1), btrim(p_runner));
  return jsonb_build_object('id', v_job.id, 'label', v_job.label, 'photo_count', v_taken,
                            'kind', v_job.kind, 'instructions', v_job.instructions, 'redo_of', v_job.redo_of_intake_id,
                            'pass', v_job.passes + 1);
end;
$$;

-- As in D170, plus the word on the picture when a redo gives up.
create or replace function public.agent_job_close_pass(
  p_job_id uuid, p_outcome text, p_resume_at timestamptz, p_note text, p_error text, p_result_count integer, p_actor text
)
returns text
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_job     public.agent_jobs%rowtype;
  v_err     text := nullif(left(btrim(coalesce(p_error, '')), 2000), '');
  v_note    text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_waiting integer;
  v_done    integer;
  v_failed  integer;
  v_retried integer := 0;
  v_status  text;
begin
  if p_outcome not in ('ok', 'limit', 'login', 'error') then
    raise exception 'agent_job_close_pass: outcome must be ok, limit, login or error' using errcode = '22023';
  end if;
  select * into v_job from public.agent_jobs where id = p_job_id for update;
  if not found then
    raise exception 'agent_job_close_pass: no job %', p_job_id using errcode = 'P0002';
  end if;
  perform public.agent_job_sync_photos(p_job_id);
  if p_outcome in ('limit', 'login') then
    update public.agent_job_photos set work_state = 'waiting' where job_id = p_job_id and work_state = 'working';
  else
    update public.agent_job_photos
       set attempts = attempts + 1,
           work_state = case when attempts + 1 >= 3 then 'failed' else 'waiting' end,
           last_error = left(coalesce(v_err, 'The run ended without delivering this photograph.'), 500),
           worked_at = now()
     where job_id = p_job_id and work_state = 'working';
    get diagnostics v_retried = row_count;
  end if;
  select count(*) filter (where work_state = 'waiting'), count(*) filter (where work_state in ('done', 'restock')),
         count(*) filter (where work_state = 'failed')
    into v_waiting, v_done, v_failed
    from public.agent_job_photos where job_id = p_job_id and status = 'uploaded';

  if v_waiting > 0 then
    v_status := 'queued';
    update public.agent_jobs
       set status = 'queued', lease_until = null, finished_at = null,
           not_before = case when p_outcome = 'limit' then p_resume_at
                             -- A photograph that was tried and not delivered backs off a minute; a batch that
                             -- simply has more photographs than one pass takes goes on at once.
                             when p_outcome <> 'login' and v_retried > 0 then now() + interval '1 minute' end,
           hold_reason = case when p_outcome in ('limit', 'login') then p_outcome end,
           note = coalesce(v_note, note),
           error = case when p_outcome = 'ok' then null else v_err end,
           result_count = result_count + greatest(coalesce(p_result_count, 0), 0)
     where id = p_job_id;
  else
    v_status := case when v_done > 0 then 'done' else 'failed' end;
    update public.agent_jobs
       set status = v_status, lease_until = null, finished_at = now(), not_before = null, hold_reason = null,
           note = coalesce(v_note, note),
           error = case when v_failed > 0 then coalesce(v_err, error) else null end,
           result_count = result_count + greatest(coalesce(p_result_count, 0), 0)
     where id = p_job_id;
    if v_job.kind = 'redo' and v_job.redo_of_intake_id is not null then
      update public.intake_files
         set reenhance_job_id = null, reenhance_note = null,
             -- D242: a redo that gave up says so on the picture. A cancelled one has no failed photograph.
             agent_tag = case when v_failed > 0 then 'needs_review' else agent_tag end,
             agent_note = case when v_failed > 0 then 'Not fixed: Claude tried and could not finish. Press Redo to try again.' else agent_note end
       where id = v_job.redo_of_intake_id and reenhance_job_id = p_job_id;
    end if;
  end if;
  insert into public.events (entity_type, entity_id, event, detail, actor)
  values ('agent_job', p_job_id, case when v_status = 'queued' then 'agent_job.requeued' else 'agent_job.' || v_status end,
          jsonb_strip_nulls(jsonb_build_object('label', v_job.label, 'kind', v_job.kind, 'outcome', p_outcome,
                                               'waiting', v_waiting, 'done', v_done, 'failed', v_failed,
                                               'result_count', coalesce(p_result_count, 0), 'resume_at', p_resume_at, 'note', v_note)),
          btrim(p_actor));
  return v_status;
end;
$$;

revoke all on function public.request_reenhance(uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.request_reenhance(uuid, text, text, text, uuid) to service_role;
