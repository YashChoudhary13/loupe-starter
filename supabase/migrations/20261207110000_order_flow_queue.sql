-- D192: the print queue of the order flow (package B; rules in Qimati SHIPPING/order-flow-2026-12-07/RULES.md, design
-- docs/superpowers/specs/2026-12-07-order-flow-system-design.md §2.3 and §2.9).
--
-- Everything that must reach paper is a row of slip_pages: an order's first slip, a released hold, a changed address,
-- added items, a courier change, a second box, a re-send, a club re-booking. Couriers are booked only while a print
-- request holds a page's claim, so a failed booking waits red and is tried again instead of printing without a number.
-- A number that must no longer travel moves to strip.tracking.cancelled in the same statement that queues its cancel.
-- No customer information is stored: lines carry titles, SKUs and counts; address_key is a hash.

alter table public.slip_prints
  add column window_day  date,
  add column held_at     timestamptz,
  add column address_key text,
  add column lines       jsonb,
  add column settled_at  timestamptz;
comment on column public.slip_prints.window_day is 'R8.3: the print day of the order''s window (placed 16:31 IST one day to 16:30 the next = the second day). Null on rows before D192.';
comment on column public.slip_prints.held_at is 'Set when a HOLD slip printed (D192) or when the watcher noticed a hold (E); cleared by the watcher when the hold is lifted.';
comment on column public.slip_prints.address_key is 'sha256 of the address the last printed page carried; the watcher compares it with the order now (R5.1).';
comment on column public.slip_prints.lines is 'The items as last printed: [{key, title, sku, quantity}], key = sku, title and variant (R5.3). No prices, no customer.';
comment on column public.slip_prints.settled_at is 'Set by the watcher when nothing about the order is pending any more (fulfilled, or cancelled with its numbers cancelled).';

create table public.slip_pages (
  id             uuid primary key default gen_random_uuid(),
  shop_domain    text not null,
  order_id       text not null check (order_id ~ '^gid://shopify/Order/[0-9]+$'),
  order_number   integer not null check (order_number >= 0),
  kind           text not null check (kind in ('slip','released','address','added','courier','box','resend','club')),
  -- What the page needs besides the order: added and removed lines, a chosen courier, the older order of a question,
  -- its answer, roll (R2.4: print with a roll sticker, no number).
  detail         jsonb not null default '{}'::jsonb,
  -- queued → working (claimed by one print request) → printed | red | question | dropped. red waits for next_try_at;
  -- question waits for a person's answer (R3.6); a claim older than 5 minutes is taken back by the next request.
  state          text not null default 'queued' check (state in ('queued','working','printed','red','question','dropped')),
  -- account: the courier's account or system (R2.1, R2.3) · check: the courier check got no answer (R1.9) ·
  -- answer_lost: a booking was sent and no answer came back; never tried again by itself (design §5, risk 3) ·
  -- wait: the order rides in a parcel whose carrying order is red (one parcel, one fate).
  red_kind       text check (red_kind in ('account','check','answer_lost','wait')),
  red_reason     text,
  red_code       text,
  tries          integer not null default 0 check (tries >= 0),
  next_try_at    timestamptz,
  red_since      timestamptz,
  -- The reference of a booking sent for this page. Written before the courier is called; a claimed page that has one
  -- and no number on its row with that reference may already be booked, so it is never booked blindly again.
  booking_ref    text,
  -- The number this page booked (a first slip, a re-booking, a box, a re-send): the audit trail and what a reprint of a
  -- box or re-send page prints.
  booked_number  text,
  claim_token    uuid,
  claimed_at     timestamptz,
  batch_id       uuid references public.slip_batches(id) on delete restrict,
  created_by     text not null,
  created_at     timestamptz not null default now(),
  printed_by     text,
  printed_at     timestamptz,
  dropped_reason text,
  check ((state = 'printed') = (printed_at is not null)),
  check (state <> 'red' or red_kind is not null),
  foreign key (shop_domain, order_id) references public.slip_prints (shop_domain, order_id) on delete restrict
);
-- One waiting page per order and kind: a second request for the same page is answered 'already'.
create unique index slip_pages_waiting_idx on public.slip_pages (shop_domain, order_id, kind) where state in ('queued','working','red','question');
create index slip_pages_due_idx on public.slip_pages (shop_domain, state, next_try_at) where state in ('queued','working','red','question');
create index slip_pages_order_idx on public.slip_pages (shop_domain, order_id);
create index slip_pages_batch_idx on public.slip_pages (batch_id) where batch_id is not null;

create table public.number_cancels (
  id           uuid primary key default gen_random_uuid(),
  shop_domain  text not null,
  order_id     text not null check (order_id ~ '^gid://shopify/Order/[0-9]+$'),
  order_number integer not null check (order_number >= 0),
  courier      text not null check (courier in ('DTDC','Delhivery')),
  number       text not null check (number ~ '^[0-9A-Z]{6,30}$'),
  reason       text not null check (reason in ('club','hold','address','cancelled','courier','rebook')),
  -- due → working (leased by one run) → done | picked_up (the courier has the parcel, R4.3) | gave_up (2 hours of refusals)
  state        text not null default 'due' check (state in ('due','working','done','picked_up','gave_up')),
  tries        integer not null default 0 check (tries >= 0),
  next_try_at  timestamptz not null default now(),
  last_error   text,
  lease_token  uuid,
  lease_until  timestamptz,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  done_at      timestamptz,
  check ((lease_token is null) = (lease_until is null)),
  unique (shop_domain, courier, number)
);
create index number_cancels_due_idx on public.number_cancels (shop_domain, next_try_at) where state in ('due','working');

-- Small facts the flow keeps between requests: courier:<id> health (R2.3), the watcher's cursor and last run (E),
-- pickup:<day> (J).
create table public.order_flow_state (
  shop_domain text not null,
  key         text not null check (length(btrim(key)) > 0),
  value       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  primary key (shop_domain, key)
);

alter table public.slip_pages enable row level security;
alter table public.number_cancels enable row level security;
alter table public.order_flow_state enable row level security;
revoke all on public.slip_pages, public.number_cancels, public.order_flow_state from public, anon, authenticated;
grant select, insert, update, delete on public.slip_pages, public.number_cancels, public.order_flow_state to service_role;
comment on table public.slip_pages is 'D192: every page that must reach paper, from queued to printed (or red, a question, dropped). No customer information.';
comment on table public.number_cancels is 'D192: tracking numbers to cancel at the courier, retried by /api/cron/number-cancels. One row per number.';
comment on table public.order_flow_state is 'D192: courier health, the watcher cursor and other small order-flow facts, one value per key.';

-- New orders of a print request: their slip rows and their first pages, in one transaction, so a crash never leaves a
-- row without its page. The pages are queued; the caller's claim takes them with every other due page. Two requests at
-- once split the orders on the row's unique (shop_domain, order_id). Returns the order ids this call inserted.
create function public.slip_claim(p_shop text, p_batch uuid, p_rows jsonb, p_by text)
returns setof text
language sql volatile security invoker set search_path = public, pg_temp
as $$
  with inserted as (
    insert into public.slip_prints (batch_id, shop_domain, order_id, order_name, order_number, mark, strip, window_day)
    select p_batch, p_shop, r.order_id, r.order_name, r.order_number, r.mark, coalesce(r.strip, '{}'::jsonb), r.window_day
      from jsonb_to_recordset(p_rows) as r(order_id text, order_name text, order_number integer, mark text, strip jsonb, window_day date)
    on conflict (shop_domain, order_id) do nothing
    returning slip_prints.order_id, slip_prints.order_number, slip_prints.mark
  ), paged as (
    insert into public.slip_pages (shop_domain, order_id, order_number, kind, created_by)
    select p_shop, i.order_id, i.order_number, 'slip', p_by from inserted i where i.mark <> 'BASELINE'
    returning 1
  )
  select i.order_id from inserted i;
$$;

-- The pages a print request may work on now: queued; red whose next try has come and that has been red under 2 days
-- (then it waits for Retry, hard rule 4); a claim older than 5 minutes (its request died; at most 20 times).
create function public.slip_claim_due(p_shop text, p_token uuid, p_limit integer default 200)
returns setof public.slip_pages
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_pages p
     set state = 'working', claim_token = p_token, claimed_at = now(), tries = p.tries + 1
   where p.id in (
     select d.id from public.slip_pages d
      where d.shop_domain = p_shop
        and (d.state = 'queued'
          or (d.state = 'red' and d.next_try_at <= now() and d.red_since > now() - interval '2 days')
          or (d.state = 'working' and d.claimed_at < now() - interval '5 minutes' and d.tries < 20))
      order by d.order_number, d.created_at
      limit least(greatest(coalesce(p_limit, 200), 1), 500)
      for update skip locked)
  returning p.*;
$$;

-- Top-level strip keys in one statement: carrier, dTracking, ridesOn, roll, the plan's detail, flags and partners.
-- A key given as null is removed. tracking is never touched here (flow_set_tracking, flow_request_cancel).
create function public.flow_patch_strip(p_shop text, p_order_id text, p_patch jsonb)
returns jsonb
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_prints
     set strip = (strip || (p_patch - 'tracking')) - coalesce((select array_agg(k) from jsonb_each(p_patch) e(k, v) where v = 'null'::jsonb), '{}'::text[])
   where shop_domain = p_shop and order_id = p_order_id
  returning strip;
$$;

-- strip.tracking takes the given keys (a key given as null is removed: a stale label, D184's error); the numbers
-- cancelled before stay cancelled (the union of both lists).
create function public.flow_set_tracking(p_shop text, p_order_id text, p_tracking jsonb)
returns jsonb
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_prints s
     set strip = jsonb_set(s.strip, '{tracking}', t.merged - (case when t.cancelled = '[]'::jsonb then 'cancelled' else '' end)
                                                   || (case when t.cancelled = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('cancelled', t.cancelled) end))
    from (select (coalesce(x.strip->'tracking', '{}'::jsonb) || p_tracking) - coalesce((select array_agg(k) from jsonb_each(p_tracking) e(k, v) where v = 'null'::jsonb), '{}'::text[]) as merged,
                 (select coalesce(jsonb_agg(n order by n), '[]'::jsonb) from (select distinct n from jsonb_array_elements_text(coalesce(x.strip->'tracking'->'cancelled', '[]'::jsonb) || coalesce(p_tracking->'cancelled', '[]'::jsonb)) n) u) as cancelled
            from public.slip_prints x where x.shop_domain = p_shop and x.order_id = p_order_id) t
   where s.shop_domain = p_shop and s.order_id = p_order_id
  returning s.strip;
$$;

-- R3.3 and every re-booking of a carrying order: each row riding on this order now travels on its new number.
create function public.flow_move_riders(p_shop text, p_on integer, p_number text, p_courier text)
returns integer
language sql volatile security invoker set search_path = public, pg_temp
as $$
  with moved as (
    update public.slip_prints
       set strip = jsonb_set(strip, '{ridesOn}', jsonb_build_object('order', p_on, 'number', p_number, 'courier', p_courier))
     where shop_domain = p_shop and (strip->'ridesOn'->>'order')::integer = p_on
    returning 1
  )
  select count(*)::integer from moved;
$$;

-- Queues the cancel of one number and, in the same transaction, moves it off the row: out of tracking.number or
-- tracking.boxes into tracking.cancelled. From then on no scan can send on it. 'already' when it was queued before.
create function public.flow_request_cancel(p_shop text, p_order_id text, p_order_number integer, p_courier text, p_number text, p_reason text, p_by text)
returns text
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by)
  values (p_shop, p_order_id, p_order_number, p_courier, p_number, p_reason, p_by)
  on conflict (shop_domain, courier, number) do nothing
  returning id into v_id;
  update public.slip_prints
     set strip = jsonb_set(strip, '{tracking}',
           (strip->'tracking')
           || jsonb_build_object('number', case when strip->'tracking'->>'number' = p_number then '' else coalesce(strip->'tracking'->>'number', '') end)
           || case when strip->'tracking' ? 'boxes' then jsonb_build_object('boxes', coalesce((select jsonb_agg(b) from jsonb_array_elements(strip->'tracking'->'boxes') b where b->>'number' <> p_number), '[]'::jsonb)) else '{}'::jsonb end
           || jsonb_build_object('cancelled', (select coalesce(jsonb_agg(n order by n), '[]'::jsonb) from (select distinct n from jsonb_array_elements_text(coalesce(strip->'tracking'->'cancelled', '[]'::jsonb) || to_jsonb(array[p_number])) n) u)))
   where shop_domain = p_shop and order_id = p_order_id
     and (strip->'tracking'->>'number' = p_number or exists (select 1 from jsonb_array_elements(coalesce(strip->'tracking'->'boxes', '[]'::jsonb)) b where b->>'number' = p_number));
  return case when v_id is null then 'already' else 'requested' end;
end;
$$;

-- The cancels due now, each leased to one run (hard rule 6): due, or working with a lease that ran out.
create function public.flow_claim_cancels(p_shop text, p_token uuid, p_lease_seconds integer default 120, p_limit integer default 50)
returns setof public.number_cancels
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.number_cancels c
     set state = 'working', lease_token = p_token, lease_until = now() + make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 900)), tries = c.tries + 1
   where c.id in (
     select d.id from public.number_cancels d
      where d.shop_domain = p_shop and ((d.state = 'due' and d.next_try_at <= now()) or (d.state = 'working' and d.lease_until < now()))
      order by d.next_try_at
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
      for update skip locked)
  returning c.*;
$$;

revoke all on function public.slip_claim(text, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.slip_claim_due(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.flow_patch_strip(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.flow_set_tracking(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.flow_move_riders(text, integer, text, text) from public, anon, authenticated;
revoke all on function public.flow_request_cancel(text, text, integer, text, text, text, text) from public, anon, authenticated;
revoke all on function public.flow_claim_cancels(text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.slip_claim(text, uuid, jsonb, text) to service_role;
grant execute on function public.slip_claim_due(text, uuid, integer) to service_role;
grant execute on function public.flow_patch_strip(text, text, jsonb) to service_role;
grant execute on function public.flow_set_tracking(text, text, jsonb) to service_role;
grant execute on function public.flow_move_riders(text, integer, text, text) to service_role;
grant execute on function public.flow_request_cancel(text, text, integer, text, text, text, text) to service_role;
grant execute on function public.flow_claim_cancels(text, uuid, integer, integer) to service_role;
