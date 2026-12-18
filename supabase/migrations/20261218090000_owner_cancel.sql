-- D222. db-push owns the transaction. Keep the old RPCs and their grants intact.
set local lock_timeout = '2s';

alter table public.number_cancels
  add column note text,
  add column members integer[],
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

-- A missing window of owner labels is retried independently of the ordinary snapshot.
alter table public.hold_lists add column owner_unread boolean not null default false,
  add column warning_printed_at timestamptz;

-- A retry can ask again long after the original page was created.
alter table public.slip_pages add column booking_asked_at timestamptz;

alter table public.flow_alerts drop constraint flow_alerts_kind_check,
  add constraint flow_alerts_kind_check check (kind in ('courier_down', 'wallet_low', 'cancel_failed',
  'picked_up_while_cancelling', 'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
  'left_without_scan', 'fulfilled_still_here', 'no_pickup', 'not_on_paper', 'owner_cancel_late')) not valid;

-- A previous booking or a waiting first page defeats an old packing list. A real ride wins.
create function public.flow_own_booking(p_shop text, p_id text, p_strip jsonb)
returns boolean language sql stable security invoker set search_path = public, pg_temp
as $$
  select coalesce(p_strip->'tracking'->>'number','') <> ''
    or jsonb_array_length(coalesce(p_strip->'tracking'->'cancelled','[]')) > 0
    or exists (select 1 from public.slip_pages where shop_domain = p_shop and order_id = p_id
      and kind in ('slip','released','address','club','courier') and state in ('queued','working','red','question'));
$$;

-- One definition for the route's Shopify reads and the locked recheck. A missing listed slip
-- remains visible (null id), so it cannot silently disappear from the cancellation.
create function public.flow_owner_unit(p_shop text, p_number text)
returns table(order_id text, order_number integer, carrying boolean, settled boolean)
language sql stable security invoker set search_path = public, pg_temp
as $$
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
  p_resolved boolean default false, p_read_at timestamptz default null, p_checks jsonb default '{}', p_members jsonb default null, p_facts jsonb default null)
returns text language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_strip jsonb; v_cancel uuid; v_at timestamptz;
  v_ids text[]; v_members integer[]; v_member integer; v_unit jsonb;
  v_page record; v_ref_order integer; v_refs text[] := '{}';
  v_attempt record; v_verify jsonb := '{}'; v_checked uuid[] := '{}';
begin
  if p_reason is distinct from 'owner' then return 'unknown'; end if;
  p_members := coalesce(p_members, jsonb_build_object(p_order_id, p_order_number));
  -- Lock the entire proposed set in the same order as joins and claims, then take a fresh
  -- snapshot. A join that won the carrier lock requires a new Shopify read of the unit.
  perform 1 from public.slip_prints where shop_domain = p_shop and p_members ? order_id
    order by order_id for update;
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
  for v_page in select order_number, state, booking_ref, booked_number, coalesce(booking_asked_at, claimed_at, created_at) as asked
    from public.slip_pages where shop_domain = p_shop and order_id = any(v_ids)
      and (state in ('queued','working','red','question') or (booking_ref is not null and booked_number is null))
    order by id for update
  loop
    if v_page.state = 'working' then return 'printing:' || v_page.order_number; end if;
    if v_page.booking_ref is not null and v_page.booked_number is null then
      if v_page.asked > clock_timestamp() - interval '30 minutes' then return 'printing:' || v_page.order_number; end if;
      v_ref_order := coalesce(v_ref_order, v_page.order_number);
      v_refs := array_append(v_refs, v_page.booking_ref);
    end if;
  end loop;
  if cardinality(v_refs) > 0 and p_resolved is not true then return 'reference:' || v_ref_order || ':' || array_to_string(v_refs, ', '); end if;

  -- Guarded sends already have an attempt. Also protect a push in progress at activation.
  -- Legacy rows can lack a request token. Use the row UUID only for those orphaned pushes.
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

  if (p_facts ?& v_ids) is not true or exists (select 1 from unnest(v_ids) u(id)
    where (p_facts->u.id ?& array['address','open','unfulfilled','paid','held','holds']) is not true) then return 'unknown'; end if;
  -- Use the time after lock waits for both the list window and the late alert.
  v_at := clock_timestamp();
  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by, note, created_at, members, had_parcel)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by, p_note, v_at, v_members,
    exists (select 1 from public.order_flow_state where shop_domain = p_shop and key = 'tracked:picked'
      and value->'parcels' ? (p_order_number::text || ':' || p_number)))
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
  if public.flow_set_tracking(p_shop, p_order_id,
    jsonb_build_object('number', '', 'cancelled', jsonb_build_array(p_number))) is null then
    raise exception 'The slip could not be updated';
  end if;
  update public.slip_prints set strip = strip || jsonb_build_object('ownerMembers', v_members, 'ownerCancel',
    jsonb_build_object('number',p_number,'note',p_note,'at',v_at,
      'facts',(p_facts->order_id) || jsonb_build_object('marked',held_at is not null,'takenOut',strip->'takenOut')) ||
    case when order_id = p_order_id then '{}'::jsonb else jsonb_build_object('parcel',p_order_number) end)
    where shop_domain = p_shop and order_id = any(v_ids);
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
  p_number text, p_courier text, p_by text, p_facts jsonb, p_acknowledged text default null)
returns uuid language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare v_page uuid; v_state text; v_confirmed boolean; v_cancel uuid; v_members integer[]; v_count integer;
  s record; carrier jsonb; was jsonb; fresh jsonb; why text;
begin
  perform 1 from public.slip_prints where shop_domain = p_shop and strip->'ownerCancel'->>'number' = p_number
    order by order_id for update;
  update public.number_cancels set reversed_at = clock_timestamp()
   where shop_domain = p_shop and order_id = p_order_id and order_number = p_order_number
     and number = p_number and reason = 'owner' and reversed_at is null
   returning state, cancel_confirmed, id, members into v_state, v_confirmed, v_cancel, v_members;
  if not found or v_members[1] is distinct from p_order_number then raise exception 'The cancellation changed'; end if;
  if (p_courier in ('DTDC','Delhivery')) is not true then raise exception 'Qimati%: the courier needs a number by hand', p_order_number; end if;
  -- The parent locks exclude new page inserts. A print that won its page lock may have frozen it.
  perform 1 from public.slip_pages where shop_domain = p_shop and order_number = any(v_members)
    and state in ('queued','working','red','question') order by id for update;
  for s in select * from public.slip_prints where shop_domain = p_shop and order_number = any(v_members)
    order by array_position(v_members,order_number)
  loop
    if s.order_id = p_order_id then carrier := s.strip; end if;
    was := s.strip->'ownerCancel'->'facts';
    fresh := p_facts->s.order_id;
    why := case
      when s.settled_at is not null or (fresh->>'open') is distinct from 'true' then 'closed in Shopify'
      when fresh->>'unfulfilled' is distinct from 'true' then 'fulfilled in Shopify'
      when fresh->>'address' is null or fresh->>'address' is distinct from was->>'address'
        or fresh->>'address' is distinct from p_facts->p_order_id->>'address'
        or s.address_key <> fresh->>'address' then 'address changed'
      when fresh->>'paid' is distinct from 'true' then 'not fully paid'
      when was->>'paid' is distinct from 'true' then 'paid now'
      when fresh->>'held' is distinct from was->>'held' then case when fresh->>'held' = 'true' then 'on hold now' else 'hold lifted' end
      when fresh->>'held' = 'true' and (s.order_number >= p_order_number or not exists
        (select 1 from jsonb_array_elements(carrier->'with') w where w->>'number' = s.order_number::text
          and (w->>'status' = 'HOLD' or carrier->'heldWith' @> jsonb_build_array(s.order_number)))
        or exists (select 1 from jsonb_array_elements_text(fresh->'holds') h where h !~ '^OTHER(,OTHER)*$')) then 'on hold now'
      when s.strip->>'takenOut' is not null or was->>'takenOut' is not null then 'pieces taken out'
      when fresh is distinct from (was - 'marked' - 'takenOut') or was->'marked' is distinct from to_jsonb(s.held_at is not null) then 'hold changed'
      when s.strip->'ownerMembers' is distinct from to_jsonb(v_members) or coalesce(s.strip->'tracking'->>'number','') <> ''
        or (s.strip->>'ridesOn' is not null and s.strip->'ridesOn'->>'order' is distinct from p_order_number::text) then 'the parcel changed'
      when (s.held_at is not null and fresh->>'held' = 'false') or exists (select 1 from public.slip_pages p
        where p.shop_domain = p_shop and p.order_id = s.order_id and (p.state in ('queued','working','red','question')
          or p.detail->>'frozen' = p_number)) then 'a page is waiting' end;
    if why is not null then raise exception 'Qimati%: %', s.order_number, why; end if;
  end loop;
  -- Give listing-only members the same link as late joins until the booking repoints them.
  update public.slip_prints set strip = (strip - 'ownerCancel' - 'ownerMembers') ||
    case when order_id <> p_order_id and strip->>'ridesOn' is null and settled_at is null
      then jsonb_build_object('ridesOn',jsonb_build_object('order',p_order_number,'number',p_number,'courier','DTDC'))
      else '{}'::jsonb end
    where shop_domain = p_shop and order_number = any(v_members) and strip->'ownerCancel'->>'number' = p_number
      and coalesce(strip->'ownerCancel'->>'parcel',order_number::text) = p_order_number::text;
  get diagnostics v_count = row_count;
  if v_count <> cardinality(v_members) then raise exception 'The cancellation changed'; end if;
  if p_acknowledged is distinct from p_number and
    (v_state <> 'done' or not v_confirmed or public.flow_owner_pickup(p_shop, p_order_id, p_number))
  then raise exception 'Confirm pickup before booking again'; end if;
  -- Retire even a leased retry. The correction has one identity, due on the ordinary alert cron.
  with retired as (
    update public.flow_alerts set next_try_at = null, resolved_at = clock_timestamp(), resolved_by = p_by, resolution = 'resolved'
      where shop_domain = p_shop and kind = 'owner_cancel_late' and key = 'owner_cancel_late:' || p_number
        and resolved_at is null returning id
  )
  insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
    select p_shop,'owner_cancel_late','owner_cancel_reversed:' || p_number,'Qimati' || p_order_number ||
      ': old label ' || p_number || ' is cancelled; take it off. Follow the current slip and the hold list.',
      array[p_order_number],array['team'],clock_timestamp() where exists (select 1 from retired)
    on conflict (shop_domain,kind,key) do nothing;

  insert into public.slip_pages (shop_domain, order_id, order_number, kind, detail, created_by)
    values (p_shop, p_order_id, p_order_number, 'courier', jsonb_build_object('courier',p_courier), p_by)
    returning id into v_page;
  insert into public.events (entity_type, entity_id, event, detail, actor)
    values ('slip_page',v_page,'page.queued',jsonb_build_object('order',p_order_number,'kind','courier',
      'detail',jsonb_build_object('courier',p_courier,'acknowledged',p_acknowledged)),p_by),
    ('number_cancel', v_cancel, 'cancel.reversed', jsonb_build_object('number',p_number,
      'members',v_members,'courier',p_courier,'acknowledged',p_acknowledged,'page',v_page), p_by);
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
  v_source integer;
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
      return (case when p_source is not null and s.strip->'ownerCancel'->>'number' = p_number then 'label:' else 'stop:' end)
        || coalesce(s.strip->'ownerCancel'->>'parcel',s.order_number::text) || ':'
        || (jsonb_array_length(s.strip->'ownerMembers') - 1) || ':' || (s.strip->'ownerCancel'->>'note');
    end if;
    if s.strip->'tracking'->'cancelled' ?| v_numbers then return 'blocked'; end if;
    if p_source is null and s.order_id = any(p_members) and s.strip->>'ridesOn' is not null
      and s.strip->'ridesOn'->>'number' is distinct from p_number then return 'blocked'; end if;
    if s.order_id = p_source then
      if p_row is not null and s.strip->>'ridesOn' is not null then return 'blocked'; end if;
      v_source := s.order_number;
      if p_row is null then
        v_live := (s.strip->'tracking'->'resent'->(-1))->>'number' = p_number;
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

-- Serialize the first alert lease with Change courier, even after a stale cron read.
create function public.flow_owner_alert() returns trigger language plpgsql security invoker set search_path = public, pg_temp
as $$
begin
  perform 1 from public.slip_prints where shop_domain = new.shop_domain and order_number = new.orders[1]
    and strip->'ownerCancel'->>'number' = split_part(new.key,':',2) for update;
  if found then return new; end if;
  return null;
end;
$$;
create trigger owner_alert_stop before insert on public.flow_alerts for each row
  when (new.kind = 'owner_cancel_late' and split_part(new.key,':',1) = 'owner_cancel_late') execute function public.flow_owner_alert();

-- Reconcile by the request's IST date, even after midnight or courier settlement.
create function public.flow_missing_owner_alerts(p_shop text)
returns table(order_number integer, number text, note text, correction boolean)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select c.order_number, c.number, c.note, c.reversed_at is not null from public.number_cancels c
  left join public.hold_lists h on h.shop_domain = c.shop_domain
    and h.day = (c.created_at at time zone 'Asia/Kolkata')::date
  where c.shop_domain = p_shop and c.reason = 'owner'
    and ((c.created_at at time zone 'Asia/Kolkata')::time >= time '16:31'
      or (h.id is not null and not (h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number)))
        and (h.made_at <= c.created_at or exists (select 1 from public.slip_prints s where s.shop_domain = p_shop
          and s.order_id = c.order_id and s.strip->'ownerCancel'->>'number' = c.number))))
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_late:' || c.number)
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop and a.key = 'owner_cancel_reversed:' || c.number)
  union
  -- A late alert is an instruction even if delivery is still pending.
  select c.order_number, c.number, c.note, true from public.number_cancels c
  where c.shop_domain = p_shop and c.reason = 'owner' and c.reversed_at is not null
    and (exists (select 1 from public.flow_alerts late where late.shop_domain = c.shop_domain
      and late.kind = 'owner_cancel_late' and late.key = 'owner_cancel_late:' || c.number)
      or exists (select 1 from public.hold_lists h where h.shop_domain = c.shop_domain
        and h.printed_at <= c.reversed_at and h.rows @> jsonb_build_array(jsonb_build_object('section','owner','number',c.number))))
    and not exists (select 1 from public.flow_alerts a where a.shop_domain = p_shop
      and a.kind = 'owner_cancel_late' and a.key = 'owner_cancel_reversed:' || c.number);
$$;

revoke all on function public.flow_missing_owner_alerts(text), public.flow_owner_alert(),
  public.flow_own_booking(text,text,jsonb), public.flow_owner_unit(text,text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,jsonb,jsonb),
  public.flow_finish_tracking(text,uuid,uuid,text),
  public.flow_owner_pickup(text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text,jsonb,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) from public, anon, authenticated;
grant execute on function public.flow_missing_owner_alerts(text), public.flow_owner_alert(),
  public.flow_own_booking(text,text,jsonb), public.flow_owner_unit(text,text),
  public.flow_request_cancel(text,text,integer,text,text,text,text,text,boolean,timestamptz,jsonb,jsonb,jsonb),
  public.flow_finish_tracking(text,uuid,uuid,text),
  public.flow_owner_pickup(text,text,text),
  public.flow_owner_change(text,text,integer,text,text,text,jsonb,text),
  public.flow_owner_patch(text,text,jsonb,jsonb),
  public.flow_owner_book(text,uuid,uuid,text,integer,text,text,jsonb,jsonb,text[],jsonb,text,integer[]),
  public.flow_claim_tracking(text,uuid,uuid,timestamptz,text,text,text,text,text[],text[]) to service_role;
