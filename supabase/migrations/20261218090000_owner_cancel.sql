-- D222. Keep the seven-argument RPC and its grants intact.
begin;
set local lock_timeout = '2s';

alter table public.number_cancels
  add column note text,
  drop constraint number_cancels_reason_check,
  add constraint number_cancels_reason_check check (
    reason in ('club','hold','address','cancelled','courier','rebook','stale')
    or (reason = 'owner' and courier = 'DTDC' and number ~ '^X[0-9A-Z]+$'
        and note is not null and note = btrim(note)
        and note collate "C" ~ '^[ -~]{1,60}$'
        and note !~ '[0-9]{7}|[0-9]([ ().-]*[0-9]){9}')
  ) not valid;

create function public.flow_request_cancel(p_shop text, p_order_id text, p_order_number integer,
  p_courier text, p_number text, p_reason text, p_by text, p_note text)
returns text language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
begin
  if p_reason is distinct from 'owner' then return 'unknown'; end if;
  perform 1 from public.slip_prints
   where shop_domain = p_shop and order_id = p_order_id and order_number = p_order_number
     and settled_at is null and strip->>'ridesOn' is null
     and strip->>'roll' is distinct from 'true' and strip->>'dTracking' is distinct from 'true'
     and strip->'tracking'->>'number' = p_number
     and coalesce(strip->'tracking'->>'courier', 'DTDC') = p_courier
     and not (coalesce(strip->'tracking'->'cancelled', '[]'::jsonb) ? p_number)
     and coalesce(strip->'tracking'->'boxes', '[]'::jsonb) = '[]'::jsonb
   for update;
  if not found then return 'unknown'; end if;

  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by, note)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by, p_note)
  on conflict (shop_domain, courier, number) do nothing;
  if not found then return 'already'; end if;

  if public.flow_set_tracking(p_shop, p_order_id,
    jsonb_build_object('number', '', 'cancelled', jsonb_build_array(p_number))) is null then
    raise exception 'The slip could not be updated';
  end if;
  return 'requested';
end;
$$;

revoke all on function public.flow_request_cancel(text,text,integer,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.flow_request_cancel(text,text,integer,text,text,text,text,text) to service_role;
commit;
