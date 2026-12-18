-- D222. db-push owns the transaction. Keep the old RPCs and their grants intact.
set local lock_timeout = '2s';
alter table public.number_cancels
  add column note text, add column members integer[], add column owner_pickup boolean not null default false,
  drop constraint number_cancels_reason_check,
  add constraint number_cancels_reason_check check (
    reason in ('club','hold','address','cancelled','courier','rebook','stale')
    or (reason = 'owner' and courier = 'DTDC' and number ~ '^X[0-9A-Z]+$'
        and note is not null and note = btrim(note)
        and note collate "C" ~ '^[A-Za-z ''.,-]{1,40}$')
  ) not valid;
-- No FK to staging: a clear, discard, regroup or takeover cannot erase a send.
create table public.dispatch_send_attempts (
  request_id uuid primary key, shop_domain text not null, order_id text not null,
  members text[] not null, number text, started_at timestamptz not null default clock_timestamp(),
  outcome text check (outcome in ('fulfilled','refused','unfulfilled')),
  closed_at timestamptz, check ((outcome is null) = (closed_at is null))
);
alter table public.dispatch_send_attempts enable row level security;
revoke all on public.dispatch_send_attempts from public, anon, authenticated, service_role;
grant select, insert, update (outcome, closed_at) on public.dispatch_send_attempts to service_role;
-- A missing window of owner labels is retried independently of the ordinary snapshot.
alter table public.hold_lists add column owner_unread boolean not null default false, add column warning_printed_at timestamptz;
-- A retry can ask again long after the original page was created.
alter table public.slip_pages add column booking_asked_at timestamptz;
alter table public.flow_alerts drop constraint flow_alerts_kind_check,
  add constraint flow_alerts_kind_check check (kind in ('courier_down', 'wallet_low', 'cancel_failed',
  'picked_up_while_cancelling', 'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
  'left_without_scan', 'fulfilled_still_here', 'no_pickup', 'not_on_paper', 'owner_cancel_late')) not valid;
-- A previous booking or a waiting first page defeats an old packing list. A real ride wins.
create function public.flow_own_booking(p_shop text, p_id text, p_strip jsonb)
returns boolean language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(p_strip->'tracking'->>'number','') <> ''
    or jsonb_array_length(coalesce(p_strip->'tracking'->'cancelled','[]')) > 0
    or exists (select 1 from public.slip_pages where shop_domain = p_shop and order_id = p_id
      and kind in ('slip','released','address','club','courier') and state in ('queued','working','red','question'));
$$;
-- Same roster for Shopify reads and the locked recheck. A missing listed slip keeps its null id.
create function public.flow_owner_unit(p_shop text, p_number text)
returns table(order_id text, order_number integer, carrying boolean, settled boolean)
language sql stable security invoker set search_path = public, pg_temp as $$
  with carrier as (
    select s.order_id, s.order_number, s.strip from public.slip_prints s
    where s.shop_domain = p_shop and s.strip->'tracking'->>'number' = p_number
  ), named as (
    select c.order_id, c.order_number, c.order_number as n from carrier c
    union select c.order_id, c.order_number, (w->>'number')::integer from carrier c, jsonb_array_elements(c.strip->'with') w
    union select c.order_id, c.order_number, h::integer from carrier c, jsonb_array_elements_text(c.strip->'heldWith') h
    union select c.order_id, c.order_number, r.order_number from carrier c join public.slip_prints r
      on r.shop_domain = p_shop and (r.strip->'ridesOn'->>'order' = c.order_number::text or r.strip->'ridesOn'->>'number' = p_number)
  )
  select s.order_id, n.n, n.order_id = s.order_id, s.settled_at is not null
  from named n left join public.slip_prints s on s.shop_domain = p_shop and s.order_number = n.n
  where s.order_id is null or n.order_id = s.order_id
    or (coalesce(s.strip->'tracking'->>'number','') = '' and
      (s.strip->'ridesOn'->>'order' = n.order_number::text or s.strip->'ridesOn'->>'number' = p_number
       or (s.strip->>'ridesOn' is null and not public.flow_own_booking(p_shop,s.order_id,s.strip))))
  order by 3 desc nulls last, 2;
$$;
create function public.flow_request_cancel(p_shop text, p_order_id text, p_order_number integer,
  p_courier text, p_number text, p_reason text, p_by text, p_note text,
  p_resolved boolean default false, p_read_at timestamptz default null, p_checks jsonb default '{}', p_members jsonb default null)
returns text language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_strip jsonb; v_cancel uuid; v_at timestamptz; v_ids text[]; v_members integer[]; v_member integer; v_unit jsonb;
  v_page record; v_ref_order integer; v_refs text[] := '{}';
  v_attempt record; v_verify jsonb := '{}'; v_checked uuid[] := '{}';
begin
  if p_reason is distinct from 'owner' then return 'unknown'; end if;
  -- Morning and auto proof writers take this lock exclusively before checking for stops.
  perform pg_advisory_xact_lock_shared(hashtextextended(p_shop || ':tracked:picked', 0));
  p_members := coalesce(p_members, jsonb_build_object(p_order_id, p_order_number));
  -- Same order as joins and claims. Recheck membership on a fresh snapshot after waiting.
  perform 1 from public.slip_prints where shop_domain = p_shop and p_members ? order_id order by order_id for update;
  select jsonb_object_agg(coalesce(order_id,''), order_number),
    array_agg(order_id order by carrying desc, order_number), array_agg(order_number order by carrying desc, order_number)
    into v_unit, v_ids, v_members from public.flow_owner_unit(p_shop,p_number);
  if v_unit is distinct from p_members or v_ids[1] <> p_order_id or v_unit ? ''
    or cardinality(v_ids) <> (select count(*) from jsonb_object_keys(v_unit)) then return 'unknown'; end if;
  select order_number into v_member from public.slip_prints where shop_domain = p_shop and order_id = any(v_ids)
    and (settled_at is not null or strip ? 'ownerCancel' or (order_id <> p_order_id and
      (coalesce(strip->'tracking'->>'number','') <> '' or coalesce(strip->'tracking'->'boxes','[]') <> '[]')));
  if found then return 'changed:' || v_member; end if;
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
  for v_page in select order_number, state, claim_token, printed_at, booking_ref, booked_number, coalesce(booking_asked_at, claimed_at, created_at) as asked
    from public.slip_pages where shop_domain = p_shop and order_id = any(v_ids)
      and (state in ('queued','working','red','question') or (state = 'printed' and claim_token is not null) or (booking_ref is not null and booked_number is null))
    order by id for update
  loop
    if v_page.state = 'working' or (v_page.state = 'printed' and v_page.claim_token is not null
      and v_page.printed_at > clock_timestamp() - interval '5 minutes') then return 'printing:' || v_page.order_number; end if;
    if v_page.booking_ref is not null and v_page.booked_number is null then
      if v_page.asked > clock_timestamp() - interval '30 minutes' then return 'printing:' || v_page.order_number; end if;
      v_ref_order := coalesce(v_ref_order, v_page.order_number); v_refs := array_append(v_refs, v_page.booking_ref);
    end if;
  end loop;
  if cardinality(v_refs) > 0 and p_resolved is not true then return 'reference:' || v_ref_order || ':' || array_to_string(v_refs, ', '); end if;
  -- Protect pushes in progress at activation. Only legacy rows can lack a request token.
  insert into public.dispatch_send_attempts (request_id, shop_domain, order_id, members, number, started_at)
    select coalesce(d.request_id, d.id), p_shop, d.order_id, array[d.order_id], p.tracking_number,
      coalesce(d.push_started_at, clock_timestamp())
    from public.dispatch_parcel_orders d join public.dispatch_parcels p on p.id = d.parcel_id
    where d.shop_domain = p_shop and d.status = 'pushing' and (d.order_id = any(v_ids) or p.tracking_number = p_number)
  on conflict (request_id) do nothing;
  -- A finished send reserves no former partners. A read of B cannot settle A's uncertain send.
  for v_attempt in select * from public.dispatch_send_attempts
    where shop_domain = p_shop and (order_id = any(v_ids) or number = p_number or members && v_ids)
      and (outcome is null or (outcome = 'fulfilled' and
        ((order_id = any(v_ids) and closed_at >= p_read_at) or (number = p_number and not (order_id = any(v_ids))))))
    order by request_id for update
  loop
    select order_number into v_member from public.slip_prints where shop_domain = p_shop and order_id = any(v_ids)
      and (order_id = v_attempt.order_id or order_id = any(v_attempt.members))
      order by (order_id = v_attempt.order_id) desc, order_number limit 1;
    v_member := coalesce(v_member, p_order_number);
    if v_attempt.outcome = 'fulfilled' then return 'sent:' || v_member; end if;
    if v_attempt.started_at > clock_timestamp() - interval '10 minutes' then return 'busy:' || v_member; end if;
    if (p_checks->>v_attempt.request_id::text in ('unfulfilled','fulfilled')) is not true then
      v_verify := v_verify || jsonb_build_object(v_attempt.request_id, v_attempt.order_id);
    elsif p_checks->>v_attempt.request_id::text = 'fulfilled'
      and (v_attempt.order_id = any(v_ids) or v_attempt.number = p_number) then return 'sent:' || v_member;
    else
      v_checked := array_append(v_checked, v_attempt.request_id);
    end if;
  end loop;
  if v_verify <> '{}' then return 'verify:' || v_verify::text; end if;
  v_at := clock_timestamp(); -- Use the time after lock waits for the list and late alert.
  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by, note, created_at, members)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by, p_note, v_at, v_members)
  on conflict (shop_domain, courier, number) do nothing returning id into v_cancel;
  if not found then return 'already'; end if;
  insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
    values ('number_cancel', v_cancel, 'cancel.requested', jsonb_build_object('order',p_order_number,
      'courier',p_courier,'number',p_number,'reason',p_reason,'members',v_members), p_by, v_at);
  if cardinality(v_refs) > 0 then
    insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
      select 'slip_page', id, 'cancel.reference_resolved',
        jsonb_build_object('order', order_number, 'number', p_number, 'reference', booking_ref), p_by, v_at
      from public.slip_pages where shop_domain = p_shop and order_id = any(v_ids)
        and booking_ref = any(v_refs) and booked_number is null;
    update public.slip_pages set booking_ref = null, booking_asked_at = null
      where shop_domain = p_shop and order_id = any(v_ids) and booking_ref = any(v_refs) and booked_number is null;
  end if;
  if cardinality(v_checked) > 0 then
    update public.dispatch_send_attempts set outcome = p_checks->>request_id::text, closed_at = v_at
      where request_id = any(v_checked);
    update public.dispatch_parcel_orders set status = 'failed', finished_at = v_at, error = 'Interrupted push checked in Shopify. Reload Dispatch.'
      where shop_domain = p_shop and coalesce(request_id, id) = any(v_checked) and status = 'pushing';
    insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
      select 'number_cancel', v_cancel, 'cancel.attempts_reconciled',
        jsonb_build_object('order', p_order_number, 'number', p_number,
          'outcomes', jsonb_object_agg(request_id, outcome)), p_by, v_at
      from public.dispatch_send_attempts where request_id = any(v_checked);
  end if;
  if public.flow_set_tracking(p_shop, p_order_id, jsonb_build_object('number', '', 'cancelled', jsonb_build_array(p_number)))
    is null then raise exception 'The slip could not be updated'; end if;
  update public.slip_prints set strip = strip || jsonb_build_object('ownerMembers', v_members, 'ownerCancel',
    jsonb_build_object('number',p_number,'note',p_note,'at',v_at) ||
    case when order_id = p_order_id then '{}'::jsonb else jsonb_build_object('parcel',p_order_number) end)
    where shop_domain = p_shop and order_id = any(v_ids);
  -- Reapply the insert guard. Late inserts wait here, then read stops without locking slips.
  perform pg_advisory_xact_lock(hashtextextended(p_shop || ':dispatch-alerts', 0));
  with changed as (
    update public.flow_alerts set orders = orders where shop_domain = p_shop and resolved_at is null
      and (orders && v_members or p_number = any(regexp_split_to_array(key || ' ' || headline || ' ' || lines::text,'[^A-Za-z0-9]+')))
      and kind in ('still_in_office','left_without_scan','fulfilled_still_here','picked_up_while_cancelling')
    returning id, kind, key, resolution, resolved_by, resolved_at
  )
  insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
    select 'flow_alert', id, 'flow.alert_resolved', jsonb_build_object('kind',kind,'key',key,'resolution',resolution),
      resolved_by, resolved_at from changed where resolved_at is not null;
  update public.number_cancels c set owner_pickup = true where id = v_cancel and public.flow_recorded_pickup(c);
  return case when cardinality(v_checked) > 0 then 'reconciled' else 'requested' end;
end; $$;
-- A rider joining an existing parcel bypasses flow_book. Lock the carrier too, even for a paper-only club.
create function public.flow_owner_patch(p_shop text, p_order_id text, p_patch jsonb, p_tracking jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare s record; begin
  for s in select order_id, order_number, strip from public.slip_prints
    where shop_domain = p_shop and (order_id = p_order_id
      or order_number = (p_patch->'ridesOn'->>'order')::integer
      or strip->'tracking'->>'number' = p_patch->'ridesOn'->>'number'
      or strip->'ownerCancel'->>'number' = p_patch->'ridesOn'->>'number'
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
  if p_tracking is not null then return public.flow_set_tracking(p_shop, p_order_id, p_tracking, p_patch); end if;
  return public.flow_patch_strip(p_shop, p_order_id, p_patch);
end; $$;
-- A null claim forces flow_book's stale-answer branch, including the compensating courier cancel.
create function public.flow_owner_book(p_shop text, p_page uuid, p_token uuid, p_order_id text,
  p_order_number integer, p_courier text, p_number text, p_tracking jsonb, p_patch jsonb,
  p_riders text[], p_rides jsonb, p_by text, p_packed integer[])
returns jsonb language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare s record; begin
  for s in select strip from public.slip_prints where shop_domain = p_shop
    and (order_id = p_order_id or order_id = any(p_riders) or order_number = any(p_packed))
    order by order_id for update
  loop
    if s.strip ? 'ownerCancel' or s.strip->'tracking'->'cancelled' ? p_number then p_token := null; end if;
  end loop;
  return public.flow_book(p_shop, p_page, p_token, p_order_id, p_order_number, p_courier,
    p_number, p_tracking, p_patch, p_riders, p_rides, p_by);
end; $$;
-- Scans supply the carrying slip (including when claiming a partner). Hand entries may be unbooked.
create function public.flow_claim_tracking(p_shop text, p_row uuid, p_request uuid, p_now timestamptz,
  p_order_id text, p_source text, p_number text, p_carrier text, p_boxes text[], p_members text[])
returns text language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare s record; v_live boolean := false; v_source integer; v_parcel uuid;
  v_numbers text[] := array_remove(array_prepend(p_number, p_boxes), null);
begin
  -- A scan adds riders only after sending the carrier. Protect those orders from its first claim.
  if (p_order_id = any(p_members)) is not true then return 'blocked'; end if;
  for s in select order_id, order_number, strip from public.slip_prints where shop_domain = p_shop
    and (order_id = any(p_members) or order_id = p_source or strip->'tracking'->>'number' = any(v_numbers))
    order by order_id for update
  loop
    if s.strip ? 'ownerCancel' then
      return (case when s.strip->'ownerCancel'->>'pickedUp' = 'true' then 'pickup:'
        when p_source is not null and s.strip->'ownerCancel'->>'number' = p_number then 'label:' else 'stop:' end)
        || coalesce(s.strip->'ownerCancel'->>'parcel',s.order_number::text) || ':'
        || (jsonb_array_length(s.strip->'ownerMembers') - 1) || ':' || (s.strip->'ownerCancel'->>'note');
    end if;
    if s.strip->'tracking'->'cancelled' ?| v_numbers then return 'blocked'; end if;
    if p_source is null and s.order_id = any(p_members) and s.strip->>'ridesOn' is not null
      and s.strip->'ridesOn'->>'number' is distinct from p_number then return 'blocked'; end if;
    if s.order_id = p_source then
      if p_row is not null and s.strip->>'ridesOn' is not null then return 'blocked'; end if;
      v_source := s.order_number;
      if p_row is null then v_live := (s.strip->'tracking'->'resent'->(-1))->>'number' = p_number;
      else
        v_live := s.strip->'tracking'->>'number' = p_number
          and array(select b->>'number' from jsonb_array_elements(s.strip->'tracking'->'boxes') b) = p_boxes;
      end if;
    end if;
  end loop;
  if p_source is not null and v_live is not true then return 'blocked'; end if;
  -- Only scans infer new travellers from a packing list. Re-read after all slip locks.
  if p_row is not null and p_source is not null and exists (
    select 1 from unnest(p_members) u(id) join public.slip_prints c on c.shop_domain = p_shop and c.order_id = p_source
    left join public.slip_prints m on m.shop_domain = p_shop and m.order_id = u.id
    where u.id <> p_source and (m.order_id is null or coalesce(m.strip->'tracking'->>'number','') <> ''
      or case when m.strip->>'ridesOn' is not null then
        m.strip->'ridesOn'->>'order' is distinct from v_source::text or m.strip->'ridesOn'->>'number' is distinct from p_number
      else public.flow_own_booking(p_shop,m.order_id,m.strip)
        or not coalesce(c.strip->'with' @> jsonb_build_array(jsonb_build_object('number',m.order_number)),false) end)
  ) then return 'blocked'; end if;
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
end; $$;
-- A late result closes only its own attempt, even after takeover. A lost claim never sent.
create function public.flow_finish_tracking(p_shop text, p_row uuid, p_request uuid, p_fulfillment text)
returns void language plpgsql volatile security invoker set search_path = public, pg_temp as $$
begin
  update public.dispatch_send_attempts
    set outcome = case when p_fulfillment is null then 'refused' else 'fulfilled' end, closed_at = clock_timestamp()
    where shop_domain = p_shop and request_id = p_request and outcome is null;
  update public.dispatch_parcel_orders
    set status = case when p_fulfillment is null then 'failed' else 'fulfilled' end,
        fulfillment_id = p_fulfillment, finished_at = clock_timestamp(),
        error = case when p_fulfillment is null then 'Claim not confirmed. Nothing sent.' end
    where shop_domain = p_shop and id = p_row and request_id = p_request and status = 'pushing';
end; $$;
-- Permanent pickup evidence covers the whole box, even after the carrier settles.
create function public.flow_pickup_words(n integer) returns text language sql immutable security invoker set search_path = public, pg_temp as $$
  select 'Qimati' || n || ': DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.';
$$;
create function public.flow_owner_pickup() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  new.owner_pickup := true;
  update public.slip_prints set strip = jsonb_set(strip,'{ownerCancel,pickedUp}','true')
    where shop_domain = new.shop_domain and strip->'ownerCancel'->>'number' = new.number;
  -- Only the false-to-true transition rearms the team row. Preserve a pending sender's lease.
  update public.flow_alerts set headline = public.flow_pickup_words(new.order_number), lines = '[]',
    resolution = null, resolved_at = null, resolved_by = null, note = null,
    sent = '{}', sent_at = null, tries = case when next_try_at is null or tries = 4 then 0 else tries end,
    next_try_at = case when next_try_at is null or tries = 4 then clock_timestamp() else next_try_at end
    where shop_domain = new.shop_domain and kind = 'owner_cancel_late' and key = 'owner_cancel_late:' || new.number
      and exists (select 1 from public.slip_prints
        where shop_domain = new.shop_domain and strip->'ownerCancel'->>'number' = new.number and settled_at is null);
  return new;
end; $$;
create trigger owner_pickup before update of state, owner_pickup on public.number_cancels for each row
  when (new.reason = 'owner' and not old.owner_pickup and (new.owner_pickup or new.state = 'picked_up'))
  execute function public.flow_owner_pickup();
-- D217 records ISO milliseconds. Check the latest booking, including re-use of the same X.
create function public.flow_recorded_pickup(c public.number_cancels) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
  with booking as (
    select date_trunc('milliseconds',coalesce((select max(printed_at) from public.slip_pages
      where shop_domain = c.shop_domain and order_id = c.order_id and booked_number = c.number and state = 'printed'),s.printed_at)) as booked
    from public.slip_prints s where s.shop_domain = c.shop_domain and s.order_id = c.order_id
  ), observations as (
    select value->'numbers'->c.number as d, true as snapshot from public.order_flow_state
      where shop_domain = c.shop_domain and key = 'auto:last' and value->>'mode' in ('shadow','on')
    union all
    select detail,false from public.events where entity_type = 'order_flow' and entity_id is null and actor = 'courier scan'
      and event in ('auto.would_fulfil','auto.fulfilled','auto.after_staff','auto.skipped') and detail->>'number' = c.number
      and (detail->>'shop_domain' = c.shop_domain or (not (detail ? 'shop_domain') and not exists (
        select 1 from public.slip_prints where shop_domain <> c.shop_domain
          and (strip->'tracking'->>'number' = c.number or strip->'tracking'->'cancelled' ? c.number))))
  )
  select exists (select 1 from public.order_flow_state, unnest(c.members) n where shop_domain = c.shop_domain
    and key = 'tracked:picked' and value->'parcels' ? (n::text || ':' || c.number))
  or exists (select 1 from observations, booking where d->>'courier' = 'DTDC' and jsonb_typeof(d->'orders') = 'array'
    and (d->'orders' @> jsonb_build_array(c.order_number) or d->'orders' ? ('Qimati' || c.order_number)
      or d->'orders' @> jsonb_build_array(jsonb_build_object('order','Qimati' || c.order_number)))
    and (not (d->'proof' ? 'order') or d#>>'{proof,order}' = c.order_number::text)
    and (not snapshot or d->>'decision' in ('would_fulfil','fulfilled','skipped','done','wait','error'))
    and (not snapshot or d->>'booked' = to_char(booked at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    and (not (d->'proof' ? 'booked') or d#>>'{proof,booked}' = to_char(booked at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    and coalesce(d->>'reason','') not in ('early_proof','courier_mismatch','cancelled','returned')
    and d#>>'{proof,by}' in ('pickup_completed','booked_at_hub','inscan_at_hub','intransittohub','reachedathub','accept','attempted','delivered')
    and case when d#>>'{proof,at}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
      and pg_input_is_valid(d#>>'{proof,at}','timestamptz') then (d#>>'{proof,at}')::timestamptz >= booked end);
$$;
create function public.flow_owner_evidence() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare shop text; label text; numbers jsonb; begin
  if tg_table_name = 'events' then
    if new.entity_type = 'number_cancel' then
      update public.number_cancels set owner_pickup = true where id = new.entity_id and reason = 'owner' and not owner_pickup;
      return null;
    end if;
    shop := new.detail->>'shop_domain'; label := new.detail->>'number';
  else
    shop := new.shop_domain;
    if new.key = 'auto:last' then numbers := new.value->'numbers'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(shop || ':tracked:picked', 0));
  update public.number_cancels c set owner_pickup = true where c.shop_domain = shop and c.reason = 'owner'
    and not c.owner_pickup and (label is null or c.number = label)
    and (numbers is null or numbers ? c.number) and public.flow_recorded_pickup(c);
  return null;
end; $$;
create trigger owner_pickup_event after insert on public.events for each row
  when ((new.entity_type = 'number_cancel' and new.event in ('cancel.kept','cancel.picked_up','cancel.left'))
    or (new.entity_type = 'order_flow' and new.actor = 'courier scan' and new.detail ? 'shop_domain'
      and new.detail->>'courier' = 'DTDC' and new.detail->'proof' is not null))
  execute function public.flow_owner_evidence();
create trigger owner_pickup_state after insert or update of value on public.order_flow_state for each row
  when (new.key in ('tracked:picked','auto:last')) execute function public.flow_owner_evidence();
-- Rebuild each morning parcel by exact order number. A courier line can hold several labels.
create function public.flow_dispatch_alert() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare remaining integer[]; who text; retired text[]; mentions_stop boolean; has_labels boolean;
begin
  if tg_op = 'INSERT' then perform pg_advisory_xact_lock_shared(hashtextextended(new.shop_domain || ':dispatch-alerts', 0)); end if;
  remaining := array(select n from unnest(new.orders) with ordinality u(n,i) where not exists (
    select 1 from public.slip_prints s where s.shop_domain = new.shop_domain and s.order_number = n and s.strip ? 'ownerCancel') order by i);
  retired := array(select number from public.number_cancels where shop_domain = new.shop_domain and reason = 'owner');
  mentions_stop := retired && regexp_split_to_array(new.key || ' ' || new.headline || ' ' || new.lines::text,'[^A-Za-z0-9]+');
  if remaining = new.orders and not mentions_stop then return new; end if;
  if mentions_stop and cardinality(remaining) > 0 and new.key !~ '^left_without_scan:(morning|auto:unread):' then
    if remaining = new.orders then new.headline := 'Check the changed parcel with the owner.'; end if;
    select jsonb_agg('Qimati' || n || ': its parcel changed. Ask the owner.') into new.lines from unnest(remaining) n;
    return new;
  end if;
  if new.kind = 'picked_up_while_cancelling' or starts_with(new.key,'left_without_scan:auto:') then
    -- Keep pickup and hold warnings but remove obsolete fulfilment or scanner directions.
    if new.lines->> -1 like 'Fulfil Qimati%' then new.lines := jsonb_set(new.lines,'{-1}','"Ask the owner."'); end if;
    if new.lines::text ~* '(scan |fulfil |send |hand .*over|type |by hand)' then new.lines := '["Check the parcel with the owner."]'; end if;
    return new;
  end if;
  if new.key ~ '^left_without_scan:[0-9]+$' then
    -- Print slips names the newer order only as context. Only the older one is to be fulfilled.
    if new.orders[1] = any(remaining) and not mentions_stop then new.orders := remaining; new.lines := new.lines - 0; return new; end if;
    remaining := '{}';
  end if;
  if cardinality(remaining) = 0 then
    if tg_op = 'INSERT' then return null; end if;
    new.next_try_at := null; new.resolved_at := clock_timestamp(); new.resolved_by := 'owner-cancel'; new.resolution := 'resolved';
    return new;
  end if;
  new.orders := remaining;
  who := case when cardinality(remaining) = 1 then 'Qimati' || remaining[1] else cardinality(remaining) || ' orders' end;
  if new.kind = 'left_without_scan' then
    new.headline := who || ' left without the fulfilment scan.';
    -- No replacement label inherits a retired parcel's pickup.
    with listed as (
      select i,j,k,m[1] as n,split_part(line,': ',1) courier,
        case when not (retired && regexp_split_to_array(parcel,'[^A-Za-z0-9]+'))
          then regexp_replace(parcel,'^Qimati[0-9]+( [+] Qimati[0-9]+)* ','') end label
      from jsonb_array_elements_text(new.lines) with ordinality l(line,i),
        string_to_table(split_part(line,': ',2),', ') with ordinality p(parcel,j),
        regexp_matches(parcel,'Qimati([0-9]+)','g') with ordinality r(m,k) where line ~ '^(DTDC|Delhivery): '
    ), kept as (
      select i,j,min(k) pos,courier,label,string_agg('Qimati' || u.n,' + ' order by k) names
      from unnest(remaining) u(n) left join listed l on l.n = u.n::text
      group by i,j,courier,label,case when label is null then u.n end
    ) select jsonb_agg(coalesce(courier || ': ' || names || ' ' || label,names || ': its parcel changed. Ask the owner.') order by i,j,pos,names),
      bool_or(label is not null) into new.lines,has_labels from kept;
    if has_labels then new.lines := new.lines || '["Type each listed tracking number at the scan in Dispatch."]'::jsonb; end if;
  else
    new.headline := who || case when cardinality(remaining) = 1 then ' is' else ' are' end || ' fulfilled but still here.';
    new.lines := '["Look for the listed orders in the office and hand them over today."]';
  end if;
  return new;
end; $$;
create trigger dispatch_alert_stop before insert or update of orders on public.flow_alerts for each row
  when (new.kind in ('still_in_office','left_without_scan','fulfilled_still_here','picked_up_while_cancelling'))
  execute function public.flow_dispatch_alert();
-- Serialize per label. Settlement holds a slip and must never lock the cancel row in reverse.
create function public.flow_owner_alert() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_number text := split_part(new.key,':',2); v_pickup boolean;
begin
  select owner_pickup into v_pickup from public.number_cancels where shop_domain = new.shop_domain and reason = 'owner'
    and order_number = new.orders[1] and number = v_number for update;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.shop_domain || ':owner:' || v_number, 0));
  if exists (select 1 from public.slip_prints where shop_domain = new.shop_domain
    and strip->'ownerCancel'->>'number' = v_number and settled_at is null) then
    if v_pickup then new.headline := public.flow_pickup_words(new.orders[1]); new.lines := '[]'; end if;
    return new;
  end if;
  return null;
end; $$;
create trigger owner_alert_stop before insert on public.flow_alerts for each row
  when (new.kind = 'owner_cancel_late') execute function public.flow_owner_alert();
create function public.flow_owner_settled() returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_number text := new.strip->'ownerCancel'->>'number';
begin
  perform pg_advisory_xact_lock(hashtextextended(new.shop_domain || ':owner:' || v_number, 0));
  if exists (select 1 from public.slip_prints where shop_domain = new.shop_domain
    and strip->'ownerCancel'->>'number' = v_number and settled_at is null) then return null; end if;
  with retired as (
    update public.flow_alerts set next_try_at = null, resolved_at = clock_timestamp(),
      resolved_by = 'order-watch', resolution = 'resolved'
    where shop_domain = new.shop_domain and kind = 'owner_cancel_late'
      and key = 'owner_cancel_late:' || v_number and resolved_at is null
    returning id, kind, key, resolution, resolved_by, resolved_at
  )
  insert into public.events (entity_type, entity_id, event, detail, actor, created_at)
    select 'flow_alert', id, 'flow.alert_resolved', jsonb_build_object('kind',kind,'key',key,'resolution',resolution),
      resolved_by, resolved_at from retired;
  return null;
end; $$;
create trigger owner_stop_settled after update of settled_at on public.slip_prints for each row
  when (old.settled_at is null and new.settled_at is not null and new.strip ? 'ownerCancel')
  execute function public.flow_owner_settled();
-- Reconcile by the request's IST date, even after midnight or courier settlement.
create function public.flow_missing_owner_alerts(p_shop text)
returns table(order_number integer, number text, note text, picked_up boolean)
language sql stable security invoker set search_path = public, pg_temp as $$
  select c.order_number, c.number, c.note, c.owner_pickup from public.number_cancels c
  left join public.hold_lists h on h.shop_domain = c.shop_domain
    and h.day = (c.created_at at time zone 'Asia/Kolkata')::date
  where c.shop_domain = p_shop and c.reason = 'owner'
    and ((c.created_at at time zone 'Asia/Kolkata')::time >= time '16:31'
      or c.owner_pickup
      or (h.id is not null and not (h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number)))))
    and exists (select 1 from public.slip_prints s where s.shop_domain = p_shop
      and s.strip->'ownerCancel'->>'number' = c.number and s.settled_at is null)
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_late:' || c.number);
$$;
revoke all on function public.flow_recorded_pickup(public.number_cancels), public.flow_pickup_words(integer), public.flow_owner_pickup(), public.flow_owner_evidence(),
  public.flow_missing_owner_alerts(text), public.flow_owner_alert(), public.flow_owner_settled(), public.flow_dispatch_alert(),
  public.flow_own_booking(text,text,jsonb), public.flow_owner_unit(text,text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,jsonb),
  public.flow_finish_tracking(text,uuid,uuid,text), public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) from public, anon, authenticated;
grant execute on function public.flow_recorded_pickup(public.number_cancels), public.flow_pickup_words(integer), public.flow_owner_pickup(), public.flow_owner_evidence(),
  public.flow_missing_owner_alerts(text), public.flow_owner_alert(), public.flow_owner_settled(), public.flow_dispatch_alert(),
  public.flow_own_booking(text,text,jsonb), public.flow_owner_unit(text,text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,jsonb),
  public.flow_finish_tracking(text,uuid,uuid,text), public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) to service_role;
