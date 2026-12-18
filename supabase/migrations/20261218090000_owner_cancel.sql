-- D222. db-push owns the transaction. Keep the old RPCs and their grants intact.
set local lock_timeout = '2s';

alter table public.number_cancels
  add column note text,
  add column separate integer[] not null default '{}',
  add column cancel_confirmed boolean not null default false,
  add column had_parcel boolean not null default false,
  add column reversed_at timestamptz,
  drop constraint number_cancels_reason_check,
  add constraint number_cancels_reason_check check (
    reason in ('club','hold','address','cancelled','courier','rebook','stale')
    or (reason = 'owner' and courier = 'DTDC' and number ~ '^X[0-9A-Z]+$'
        and note is not null and note = btrim(note)
        and note collate "C" ~ '^[A-Za-z ''.,-]{1,40}$')
  ) not valid;

-- No FK to staging: a clear, discard, regroup or takeover cannot erase a send.
create table public.dispatch_send_attempts (
  request_id uuid primary key,
  shop_domain text not null,
  order_id text not null,
  members text[] not null,
  number text,
  started_at timestamptz not null default clock_timestamp(),
  outcome text check (outcome in ('fulfilled','refused','unfulfilled')),
  closed_at timestamptz,
  check ((outcome is null) = (closed_at is null))
);
alter table public.dispatch_send_attempts enable row level security;
revoke all on public.dispatch_send_attempts from public, anon, authenticated, service_role;
grant select, insert, update (outcome, closed_at) on public.dispatch_send_attempts to service_role;

-- A retry can ask again long after the original page was created.
alter table public.slip_pages add column booking_asked_at timestamptz;

alter table public.flow_alerts drop constraint flow_alerts_kind_check,
  add constraint flow_alerts_kind_check check (kind in ('courier_down', 'wallet_low', 'cancel_failed',
  'picked_up_while_cancelling', 'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
  'left_without_scan', 'fulfilled_still_here', 'no_pickup', 'not_on_paper', 'owner_cancel_late')) not valid;

create function public.flow_request_cancel(p_shop text, p_order_id text, p_order_number integer,
  p_courier text, p_number text, p_reason text, p_by text, p_note text,
  p_resolved boolean default false, p_read_at timestamptz default null, p_checks jsonb default '{}',
  p_separate integer[] default '{}')
returns text language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_strip jsonb;
  v_cancel uuid;
  v_partners text;
  v_page record;
  v_refs text[] := '{}';
  v_attempt record;
  v_verify jsonb := '{}';
  v_checked uuid[] := '{}';
  v_at timestamptz;
begin
  if p_reason is distinct from 'owner' then return 'unknown'; end if;
  select strip into v_strip from public.slip_prints
   where shop_domain = p_shop and order_id = p_order_id and order_number = p_order_number
     and settled_at is null and strip->>'ridesOn' is null and not (strip ? 'ownerCancel')
     and strip->>'roll' is distinct from 'true' and strip->>'dTracking' is distinct from 'true'
     and strip->'tracking'->>'number' = p_number
     and coalesce(strip->'tracking'->>'courier', strip->>'carrier', 'DTDC') = p_courier
     and not (coalesce(strip->'tracking'->'cancelled', '[]'::jsonb) ? p_number)
     and coalesce(strip->'tracking'->'boxes', '[]'::jsonb) = '[]'::jsonb
   for update;
  if not found then return 'unknown'; end if;

  -- Lock even queued pages: a concurrent claim must either win first or read the stopped slip.
  for v_page in select state, booking_ref, booked_number, coalesce(booking_asked_at, claimed_at, created_at) as asked
    from public.slip_pages where shop_domain = p_shop and order_id = p_order_id
      and (state in ('queued','working','red','question') or (booking_ref is not null and booked_number is null))
    order by id for update
  loop
    if v_page.state = 'working' then return 'printing'; end if;
    if v_page.booking_ref is not null and v_page.booked_number is null then
      if v_page.asked > clock_timestamp() - interval '30 minutes' then return 'printing'; end if;
      v_refs := array_append(v_refs, v_page.booking_ref);
    end if;
  end loop;
  if cardinality(v_refs) > 0 and p_resolved is not true then return 'reference:' || array_to_string(v_refs, ', '); end if;

  -- Guarded sends already have an attempt. Also protect a push in progress at activation.
  -- Legacy rows can lack a request token. Use the row UUID only for those orphaned pushes.
  insert into public.dispatch_send_attempts (request_id, shop_domain, order_id, members, number, started_at)
    select coalesce(d.request_id, d.id), p_shop, d.order_id, array[d.order_id], p.tracking_number,
      coalesce(d.push_started_at, clock_timestamp())
    from public.dispatch_parcel_orders d join public.dispatch_parcels p on p.id = d.parcel_id
    where d.shop_domain = p_shop and d.status = 'pushing' and (d.order_id = p_order_id or p.tracking_number = p_number)
  on conflict (request_id) do nothing;

  -- A finished send reserves no former partners. A read of B cannot settle A's uncertain send.
  for v_attempt in select * from public.dispatch_send_attempts
    where shop_domain = p_shop and (order_id = p_order_id or number = p_number or p_order_id = any(members))
      and (outcome is null or (outcome = 'fulfilled' and
        ((order_id = p_order_id and closed_at >= p_read_at) or (number = p_number and order_id <> p_order_id))))
    order by request_id for update
  loop
    if v_attempt.outcome = 'fulfilled' then return 'sent'; end if;
    if v_attempt.started_at > clock_timestamp() - interval '10 minutes' then return 'busy'; end if;
    if (p_checks->>v_attempt.request_id::text in ('unfulfilled','fulfilled')) is not true then
      v_verify := v_verify || jsonb_build_object(v_attempt.request_id, v_attempt.order_id);
    elsif p_checks->>v_attempt.request_id::text = 'fulfilled'
      and (v_attempt.order_id = p_order_id or v_attempt.number = p_number) then return 'sent';
    else
      v_checked := array_append(v_checked, v_attempt.request_id);
    end if;
  end loop;
  if v_verify <> '{}' then return 'verify:' || v_verify::text; end if;

  -- As in scan-plan.separateStop, a real ride or an explicit packing decision wins.
  -- Lock the partner rows before deciding. Missing, duplicate or unreadable evidence stays blocked.
  with listed as (
    select n, bool_or(held) as held from (
      select (w->>'number')::integer n, w->>'status' = 'HOLD' held from jsonb_array_elements(v_strip->'with') w
      union all select h::integer, true from jsonb_array_elements_text(v_strip->'heldWith') h
    ) names where n <> p_order_number group by n
  ), locked as materialized (
    select order_number n, strip s, settled_at from public.slip_prints
      where shop_domain = p_shop and order_id <> p_order_id and (order_number in (select n from listed)
        or strip->'ridesOn'->>'order' = p_order_number::text or strip->'ridesOn'->>'number' = p_number)
      order by order_id for update
  ), partners as (
    select n, held, s, settled_at, s->'ridesOn' ride, s->'tracking' t, count(s) over (partition by n) copies
      from listed full join locked using (n)
  )
  select array_to_string(array_agg(distinct n order by n), ',') into v_partners from partners
  where (case
    when copies <> 1 then false
    when ride is not null and ride <> 'null'::jsonb then
      jsonb_typeof(ride->'order') = 'number' and ride->>'order' ~ '^[1-9][0-9]*$'
      and jsonb_typeof(ride->'number') = 'string' and ride->>'number' <> ''
      and ride->>'order' <> p_order_number::text and ride->>'number' <> p_number
    when s->>'parcelOf' = p_order_number::text or t->>'number' = p_number then false
    else settled_at is not null or (jsonb_typeof(t->'number') = 'string' and nullif(t->>'number','') <> p_number)
      or (s->'ownerCancel'->>'number' <> p_number and t->'cancelled' ? (s->'ownerCancel'->>'number'))
      or (held and (n > p_order_number or s->'apart' @> jsonb_build_array(p_order_number)
        or s->>'parcelOf' = n::text))
      -- Only a historical listing with no packing decision can be resolved by the owner.
      or (n = any(p_separate) and s->>'parcelOf' is null and v_strip->>'parcelOf' is null)
    end) is not true;
  if v_partners is not null then return 'club:' || v_partners; end if;

  -- Use the time after lock waits for both the list window and the late alert.
  v_at := clock_timestamp();
  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by, note, created_at, separate, had_parcel)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by, p_note, v_at, coalesce(p_separate, '{}'),
    exists (select 1 from public.order_flow_state where shop_domain = p_shop and key = 'tracked:picked'
      and value->'parcels' ? (p_order_number::text || ':' || p_number)))
  on conflict (shop_domain, courier, number) do nothing returning id into v_cancel;
  if not found then return 'already'; end if;

  -- An owner-confirmed exception must never commit without its audit.
  if cardinality(p_separate) > 0 then
    insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
      values ('number_cancel', v_cancel, 'cancel.requested', jsonb_build_object('order', p_order_number,
        'courier', p_courier, 'number', p_number, 'reason', p_reason, 'separate', p_separate), p_by, v_at);
  end if;
  if cardinality(v_refs) > 0 then
    insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
      select 'slip_page', id, 'cancel.reference_resolved',
        jsonb_build_object('order', p_order_number, 'number', p_number, 'reference', booking_ref), p_by, v_at
      from public.slip_pages where shop_domain = p_shop and order_id = p_order_id
        and booking_ref = any(v_refs) and booked_number is null;
    update public.slip_pages set booking_ref = null, booking_asked_at = null
      where shop_domain = p_shop and order_id = p_order_id and booking_ref = any(v_refs) and booked_number is null;
  end if;
  if cardinality(v_checked) > 0 then
    update public.dispatch_send_attempts set outcome = p_checks->>request_id::text, closed_at = v_at
      where request_id = any(v_checked);
    update public.dispatch_parcel_orders set status = 'failed', finished_at = v_at, error = 'Interrupted push checked in Shopify. Reload Dispatch.'
      where shop_domain = p_shop and coalesce(request_id, id) = any(v_checked) and status = 'pushing';
  end if;
  if public.flow_set_tracking(p_shop, p_order_id,
    jsonb_build_object('number', '', 'cancelled', jsonb_build_array(p_number)),
    jsonb_build_object('ownerCancel', jsonb_build_object('number', p_number, 'note', p_note, 'at', v_at))) is null then
    raise exception 'The slip could not be updated';
  end if;
  return case when cardinality(v_checked) > 0 then 'reconciled' else 'requested' end;
end;
$$;

create function public.flow_owner_pickup(p_shop text, p_order_id text, p_number text)
returns boolean language sql stable security invoker set search_path = public, pg_temp
as $$
  select exists (select 1 from public.number_cancels c
    where c.shop_domain = p_shop and c.order_id = p_order_id and c.number = p_number and c.reason = 'owner'
      and (c.had_parcel or c.state = 'picked_up' or exists (select 1 from public.order_flow_state f
        where f.shop_domain = c.shop_domain and f.key = 'tracked:picked'
          and f.value->'parcels' ? (c.order_number::text || ':' || c.number))));
$$;

-- Only the admin Change courier action calls this. A failed insert rolls back the reversal.
create function public.flow_owner_change(p_shop text, p_order_id text, p_order_number integer,
  p_number text, p_courier text, p_by text, p_acknowledged text default null)
returns uuid language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare v_page uuid; v_state text; v_confirmed boolean;
begin
  update public.slip_prints set strip = strip - 'ownerCancel'
   where shop_domain = p_shop and order_id = p_order_id and order_number = p_order_number
     and strip->'ownerCancel'->>'number' = p_number;
  if not found then raise exception 'The cancellation changed'; end if;
  update public.number_cancels set reversed_at = clock_timestamp()
   where shop_domain = p_shop and order_id = p_order_id and number = p_number and reason = 'owner'
   returning state, cancel_confirmed into v_state, v_confirmed;
  if not found then raise exception 'The cancellation changed'; end if;
  if p_acknowledged is distinct from p_number and
    (v_state <> 'done' or not v_confirmed or public.flow_owner_pickup(p_shop, p_order_id, p_number))
  then raise exception 'Confirm pickup before booking again'; end if;
  -- Retry and the open-alert list must no longer tell staff to pull the replacement.
  update public.flow_alerts set headline = 'Qimati' || p_order_number || ': cancelled DTDC label ' ||
      p_number || ' superseded. Take off that label only. Check the new slip.'
    where shop_domain = p_shop and kind = 'owner_cancel_late' and key = 'owner_cancel_late:' || p_number
      and resolved_at is null;
  insert into public.slip_pages (shop_domain, order_id, order_number, kind, detail, created_by)
    values (p_shop, p_order_id, p_order_number, 'courier', jsonb_build_object('courier', p_courier), p_by)
    returning id into v_page;
  return v_page;
end;
$$;

-- A rider joining an existing parcel bypasses flow_book. Lock the carrier too, even for a paper-only club.
create function public.flow_owner_patch(p_shop text, p_order_id text, p_patch jsonb, p_tracking jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare s record;
begin
  for s in select order_id, order_number, strip from public.slip_prints
    where shop_domain = p_shop and (order_id = p_order_id
      or order_number = (p_patch->'ridesOn'->>'order')::integer
      or order_number = (p_patch->>'parcelOf')::integer
      or order_number in (select h::integer from jsonb_array_elements_text(p_patch->'heldWith') h)
      or order_number in (select (w->>'number')::integer from jsonb_array_elements(p_patch->'with') w))
    order by order_id for update
  loop
    if s.strip ? 'ownerCancel' then raise exception 'Owner cancelled this booking'; end if;
    if s.order_number = (p_patch->'ridesOn'->>'order')::integer
       and s.strip->'tracking'->>'number' is distinct from p_patch->'ridesOn'->>'number'
    then raise exception 'The carrying number changed'; end if;
  end loop;
  if p_tracking is not null then
    return public.flow_set_tracking(p_shop, p_order_id, p_tracking, p_patch);
  end if;
  return public.flow_patch_strip(p_shop, p_order_id, p_patch);
end;
$$;

-- A courier answer can arrive after the stop. A null claim cannot match a working page:
-- flow_book takes its existing stale-answer branch, including the compensating courier cancel.
create function public.flow_owner_book(p_shop text, p_page uuid, p_token uuid, p_order_id text,
  p_order_number integer, p_courier text, p_number text, p_tracking jsonb, p_patch jsonb,
  p_riders text[], p_rides jsonb, p_by text, p_packed integer[])
returns jsonb language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare s record;
begin
  for s in select strip from public.slip_prints where shop_domain = p_shop
    and (order_id = p_order_id or order_id = any(p_riders) or order_number = any(p_packed))
    order by order_id for update
  loop
    if s.strip ? 'ownerCancel' or s.strip->'tracking'->'cancelled' ? p_number then p_token := null; end if;
  end loop;
  return public.flow_book(p_shop, p_page, p_token, p_order_id, p_order_number, p_courier,
    p_number, p_tracking, p_patch, p_riders, p_rides, p_by);
end;
$$;

-- Scans supply the carrying slip (including when claiming a partner). Hand entries may be unbooked.
create function public.flow_claim_tracking(p_shop text, p_row uuid, p_request uuid, p_now timestamptz,
  p_order_id text, p_source text, p_number text, p_carrier text, p_boxes text[], p_members text[])
returns text language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  s record;
  v_live boolean := false;
  v_numbers text[] := array_remove(array_prepend(p_number, p_boxes), null);
  v_parcel uuid;
begin
  -- A scan adds riders only after sending the carrier. Protect those orders from its first claim.
  if (p_order_id = any(p_members)) is not true then return 'blocked'; end if;
  for s in select order_id, order_number, strip from public.slip_prints where shop_domain = p_shop
    and (order_id = any(p_members) or order_id = p_source or strip->'tracking'->>'number' = any(v_numbers))
    order by order_id for update
  loop
    if s.strip ? 'ownerCancel' then
      return (case when s.order_id = p_source and s.strip->'ownerCancel'->>'number' = p_number then 'label:' else 'stop:' end)
        || s.order_number || ':' || (s.strip->'ownerCancel'->>'note');
    end if;
    if s.strip->'tracking'->'cancelled' ?| v_numbers then return 'blocked'; end if;
    if s.order_id = p_source then
      if p_row is null then
        v_live := (s.strip->'tracking'->'resent'->(-1))->>'number' = p_number;
      else
        v_live := s.strip->'tracking'->>'number' = p_number
          and array(select b->>'number' from jsonb_array_elements(s.strip->'tracking'->'boxes') b) = p_boxes;
      end if;
    end if;
  end loop;
  if p_source is not null and v_live is not true then return 'blocked'; end if;
  if exists (select 1 from public.number_cancels where shop_domain = p_shop and number = any(v_numbers)
      and (reason = 'owner' or state <> 'picked_up')) then return 'blocked'; end if;

  -- A re-send updates existing Shopify fulfilments. It has no new dispatch row to claim.
  if p_row is null then return case when v_live then 'claimed' else 'blocked' end; end if;
  select p.id into v_parcel from public.dispatch_parcels p join public.dispatch_parcel_orders d on d.parcel_id = p.id
    where d.id = p_row and p.shop_domain = p_shop and p.tracking_number is not distinct from p_number
      and p.carrier = p_carrier for update of p;
  if not found or exists (select 1 from public.dispatch_parcel_orders where parcel_id = v_parcel
    and status <> 'fulfilled' and not (order_id = any(p_members))) then return 'blocked'; end if;

  update public.dispatch_parcel_orders d set status = 'pushing', request_id = p_request,
    push_started_at = p_now, error = null
    where d.id = p_row and d.shop_domain = p_shop and d.order_id = p_order_id and d.parcel_id = v_parcel
      and (d.status in ('staged','failed') or (d.status = 'pushing' and d.push_started_at < p_now - interval '120 seconds'));
  if not found then return 'busy'; end if;
  insert into public.dispatch_send_attempts (request_id, shop_domain, order_id, members, number)
    values (p_request, p_shop, p_order_id, p_members, p_number);
  return 'claimed';
end;
$$;

-- A lost claim response is a definite pre-send refusal. A lost Shopify response is not.
-- A late result closes only its own attempt, even if the editable row was taken over.
create function public.flow_finish_tracking(p_shop text, p_row uuid, p_request uuid, p_fulfillment text)
returns void language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
begin
  update public.dispatch_send_attempts
    set outcome = case when p_fulfillment is null then 'refused' else 'fulfilled' end, closed_at = clock_timestamp()
    where shop_domain = p_shop and request_id = p_request and outcome is null;
  update public.dispatch_parcel_orders
    set status = case when p_fulfillment is null then 'failed' else 'fulfilled' end,
        fulfillment_id = p_fulfillment, finished_at = clock_timestamp(),
        error = case when p_fulfillment is null then 'Claim not confirmed. Nothing sent.' end
    where shop_domain = p_shop and id = p_row and request_id = p_request and status = 'pushing';
end;
$$;

-- Reconcile by the request's IST date, even after midnight or courier settlement.
create function public.flow_missing_owner_alerts(p_shop text)
returns table(order_number integer, number text, note text, correction boolean, keep_back boolean)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select c.order_number, c.number, c.note, false, false from public.number_cancels c
  left join public.hold_lists h on h.shop_domain = c.shop_domain
    and h.day = (c.created_at at time zone 'Asia/Kolkata')::date
  where c.shop_domain = p_shop and c.reason = 'owner'
    and ((c.created_at at time zone 'Asia/Kolkata')::time >= time '16:31'
      or (h.id is not null and not (h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number)))
        and (h.made_at <= c.created_at or exists (select 1 from public.slip_prints s where s.shop_domain = p_shop
          and s.order_id = c.order_id and s.strip->'ownerCancel'->>'number' = c.number))))
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_late:' || c.number)
  union all
  -- A late alert is an instruction even if delivery is still pending. Keep the request day's other holds.
  select c.order_number, c.number, c.note, true, coalesce(paper.keep_back, false) from public.number_cancels c
  left join public.flow_alerts late on late.shop_domain = c.shop_domain
    and late.kind = 'owner_cancel_late' and late.key = 'owner_cancel_late:' || c.number
  left join lateral (
    select exists (select 1 from jsonb_array_elements(h.rows) r where r->>'orderName' = 'Qimati' || c.order_number
      and (r->>'section' <> 'owner' or r ? 'held')) as keep_back
    from public.hold_lists h where h.shop_domain = c.shop_domain
      and ((h.printed_at <= c.reversed_at and h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number)))
        or (late.id is not null and h.day = (c.created_at at time zone 'Asia/Kolkata')::date))
    order by h.printed_at desc nulls last, h.day desc limit 1
  ) paper on true
  where c.shop_domain = p_shop and c.reason = 'owner' and c.reversed_at is not null
    and (paper.keep_back is not null or late.id is not null)
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_reversed:' || c.number);
$$;

revoke all on function public.flow_missing_owner_alerts(text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,integer[]),
  public.flow_finish_tracking(text,uuid,uuid,text),
  public.flow_owner_pickup(text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) from public, anon, authenticated;
grant execute on function public.flow_missing_owner_alerts(text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,integer[]),
  public.flow_finish_tracking(text,uuid,uuid,text),
  public.flow_owner_pickup(text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) to service_role;
