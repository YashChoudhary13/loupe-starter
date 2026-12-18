-- D222. db-push owns the transaction. Keep the old RPCs and their grants intact.
set local lock_timeout = '2s';

alter table public.number_cancels
  add column note text,
  drop constraint number_cancels_reason_check,
  add constraint number_cancels_reason_check check (
    reason in ('club','hold','address','cancelled','courier','rebook','stale')
    or (reason = 'owner' and courier = 'DTDC' and number ~ '^X[0-9A-Z]+$'
        and note is not null and note = btrim(note)
        and note collate "C" ~ '^[A-Za-z ''.,-]{1,40}$')
  ) not valid;

-- The parcel can be edited. Keep the actual number claimed on the order.
alter table public.dispatch_parcel_orders add column claimed_number text, add column claimed_members text[];

alter table public.flow_alerts drop constraint flow_alerts_kind_check,
  add constraint flow_alerts_kind_check check (kind in ('courier_down', 'wallet_low', 'cancel_failed',
  'picked_up_while_cancelling', 'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
  'left_without_scan', 'fulfilled_still_here', 'no_pickup', 'not_on_paper', 'owner_cancel_late')) not valid;

create function public.flow_request_cancel(p_shop text, p_order_id text, p_order_number integer,
  p_courier text, p_number text, p_reason text, p_by text, p_note text)
returns text language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_strip jsonb;
  v_partners text;
  v_page record;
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
  for v_page in select state, booking_ref, booked_number from public.slip_pages
    where shop_domain = p_shop and order_id = p_order_id
      and (state in ('queued','working','red','question') or (booking_ref is not null and booked_number is null))
    order by id for update
  loop
    if v_page.state = 'working' or (v_page.booking_ref is not null and v_page.booked_number is null)
    then return 'printing'; end if;
  end loop;

  if exists (select 1 from public.dispatch_parcel_orders d join public.dispatch_parcels p on p.id = d.parcel_id
      where d.shop_domain = p_shop and (d.status in ('pushing','fulfilled') or (d.status = 'failed' and d.push_started_at is not null))
        and (d.order_id = p_order_id or p_order_id = any(d.claimed_members) or coalesce(d.claimed_number, p.tracking_number) = p_number))
  then return 'busy'; end if;

  select string_agg(n::text, ',' order by n) into v_partners from (
    select order_number as n from public.slip_prints where shop_domain = p_shop
      and (strip->'ridesOn'->>'order' = p_order_number::text or strip->'ridesOn'->>'number' = p_number)
    union select (w->>'number')::integer from jsonb_array_elements(v_strip->'with') w
    union select h::integer from jsonb_array_elements_text(v_strip->'heldWith') h
  ) partners where n <> p_order_number;
  if v_partners is not null then return 'club:' || v_partners; end if;

  -- Use the time after lock waits for both the list window and the late alert.
  v_at := clock_timestamp();
  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by, note, created_at)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by, p_note, v_at)
  on conflict (shop_domain, courier, number) do nothing;
  if not found then return 'already'; end if;

  if public.flow_set_tracking(p_shop, p_order_id,
    jsonb_build_object('number', '', 'cancelled', jsonb_build_array(p_number)),
    jsonb_build_object('ownerCancel', jsonb_build_object('number', p_number, 'note', p_note, 'at', v_at))) is null then
    raise exception 'The slip could not be updated';
  end if;
  return 'requested';
end;
$$;

-- Only the admin Change courier action calls this. A failed insert rolls back the reversal.
create function public.flow_owner_change(p_shop text, p_order_id text, p_order_number integer,
  p_number text, p_courier text, p_by text)
returns uuid language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare v_page uuid;
begin
  update public.slip_prints set strip = strip - 'ownerCancel'
   where shop_domain = p_shop and order_id = p_order_id and order_number = p_order_number
     and strip->'ownerCancel'->>'number' = p_number;
  if not found then raise exception 'The cancellation changed'; end if;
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
    push_started_at = p_now, claimed_number = p_number, claimed_members = p_members, error = null
    where d.id = p_row and d.shop_domain = p_shop and d.order_id = p_order_id and d.parcel_id = v_parcel
      and (d.status in ('staged','failed') or (d.status = 'pushing' and d.push_started_at < p_now - interval '120 seconds'));
  return case when found then 'claimed' else 'busy' end;
end;
$$;

-- Reconcile by the request's IST date, even after midnight or courier settlement.
create function public.flow_missing_owner_alerts(p_shop text)
returns table(order_number integer, number text, note text)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select c.order_number, c.number, c.note from public.number_cancels c
  left join public.hold_lists h on h.shop_domain = c.shop_domain
    and h.day = (c.created_at at time zone 'Asia/Kolkata')::date
  where c.shop_domain = p_shop and c.reason = 'owner'
    and ((c.created_at at time zone 'Asia/Kolkata')::time >= time '16:31'
      or (h.id is not null and not (h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number)))
        and (h.made_at <= c.created_at or exists (select 1 from public.slip_prints s where s.shop_domain = p_shop
          and s.order_id = c.order_id and s.strip->'ownerCancel'->>'number' = c.number))))
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_late:' || c.number);
$$;

revoke all on function public.flow_missing_owner_alerts(text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) from public, anon, authenticated;
grant execute on function public.flow_missing_owner_alerts(text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) to service_role;
