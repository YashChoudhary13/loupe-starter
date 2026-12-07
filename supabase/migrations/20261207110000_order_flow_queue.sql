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
comment on column public.slip_prints.held_at is 'Set in the statement that records a HOLD or CLUB + HOLD row (D192, design 2.4 point 15), or by the watcher when it notices a hold (E); cleared by the print queue in the write that records a printed released page.';
comment on column public.slip_prints.address_key is 'sha256 of the address the last printed page carried; the watcher compares it with the order now (R5.1).';
comment on column public.slip_prints.lines is 'The items as last printed: [{key, title, sku, quantity}], key = sku, title and variant (R5.3). No prices, no customer.';
comment on column public.slip_prints.settled_at is 'Set by the watcher when nothing about the order is pending any more (fulfilled, or cancelled with its numbers cancelled).';

-- Design 2.4 point 37: a batch is marked printed before its document leaves the server, so the page acknowledges that it
-- handed the document to the browser's print. Unacknowledged two minutes after it was made, it is "not on paper": the
-- office PC's page prints it by itself. The default stamps every batch made before this build, and any batch an older
-- Loupe makes between this migration and the deploy, as on paper; this build inserts null itself (`createBatch`).
alter table public.slip_batches add column acked_at timestamptz default now();
-- review-b round 4: a batch is "not on paper" only once its request has finished (finished_at, two minutes on) or, after
-- a restart that never finished it, once it is 10 minutes old; the office PC never acknowledges part of a batch.
alter table public.slip_batches add column finished_at timestamptz;
comment on column public.slip_batches.finished_at is 'When the print request that made this batch finished (D192). Null: still printing, or stopped by a restart.';
comment on column public.slip_batches.acked_at is 'When the Print slips page handed this batch''s document to the browser''s print (D192, point 37). Null two minutes after printed_at = not on paper. Defaults to now() for a batch made by a Loupe before D192; D192 inserts null.';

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
  -- answer_lost: a booking was sent and no answer came back; DTDC waits for a person (design §5, risk 3), Delhivery is
  -- asked again with the same reference (design 2.4 point 22) · wait: the order rides in a parcel whose carrying order is
  -- red (one parcel, one fate; it is decided again when its carrying order books).
  red_kind       text check (red_kind in ('account','check','answer_lost','wait')),
  red_reason     text,
  red_code       text,
  tries          integer not null default 0 check (tries >= 0),
  -- Claims taken back from a request that died (review-b N1): at most 20, then the page waits for Retry. Red retries are
  -- counted in tries only, so a page red for hours is still taken back when its request dies.
  takeovers      integer not null default 0 check (takeovers >= 0),
  next_try_at    timestamptz,
  red_since      timestamptz,
  -- The reference of a booking sent for this page. Written before the courier is called; a claimed page that has one
  -- and no number on its row with that reference may already be booked, so it is never booked blindly again.
  booking_ref    text,
  -- The number this page booked (a first slip, a re-booking, a box, a re-send): the audit trail and what a reprint of a
  -- box or re-send page prints.
  booked_number  text,
  -- The mark the page printed with: R3.6's printedAt counts from the first page that could leave, never a HOLD slip
  -- (design 2.4 point 2).
  printed_mark   text check (printed_mark in ('PACK','HOLD','CLUB','CLUB + HOLD')),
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
  -- stale: a number a booking got after its page's claim was taken over (hard rule 6); it never reached the slip.
  reason       text not null check (reason in ('club','hold','address','cancelled','courier','rebook','stale')),
  -- due → working (leased by one run) → done | picked_up (the courier has the parcel, R4.3) | gave_up (2 hours of refusals).
  -- tracking: cancelled at the courier, its tracking read still owed (design 2.4 point 23; three reads in all).
  state        text not null default 'due' check (state in ('due','working','tracking','done','picked_up','gave_up')),
  tries        integer not null default 0 check (tries >= 0),
  track_tries  integer not null default 0 check (track_tries >= 0),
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
create index number_cancels_due_idx on public.number_cancels (shop_domain, next_try_at) where state in ('due','working','tracking');

-- Small facts the flow keeps between requests: courier:<id> health (R2.3), person:<hash> claims (design 2.4 point 7), the
-- watcher's cursor and last run (E), pickup:<day> (J).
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
    insert into public.slip_prints (batch_id, shop_domain, order_id, order_name, order_number, mark, strip, window_day, held_at)
    select p_batch, p_shop, r.order_id, r.order_name, r.order_number, r.mark, coalesce(r.strip, '{}'::jsonb), r.window_day,
           case when r.mark in ('HOLD', 'CLUB + HOLD') then now() end -- point 15: a HOLD row is never readable without held_at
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
-- (then it waits for Retry, hard rule 4); a claim older than 5 minutes (its request died; taken back at most 20 times).
create function public.slip_claim_due(p_shop text, p_token uuid, p_limit integer default 200)
returns setof public.slip_pages
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_pages p
     set state = 'working', claim_token = p_token, claimed_at = now(), tries = p.tries + 1, takeovers = p.takeovers + (p.state = 'working')::integer
   where p.id in (
     select d.id from public.slip_pages d
      where d.shop_domain = p_shop
        and (d.state = 'queued'
          or (d.state = 'red' and d.next_try_at <= now() and d.red_since > now() - interval '2 days')
          or (d.state = 'working' and d.claimed_at < now() - interval '5 minutes' and d.takeovers < 20))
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
     set strip = (strip || (p_patch - 'tracking')) - coalesce((select array_agg(k) from jsonb_each(p_patch) e(k, v) where v = 'null'::jsonb and k <> 'tracking'), '{}'::text[])
   where shop_domain = p_shop and order_id = p_order_id
  returning strip;
$$;

-- strip.tracking takes the given keys (a key given as null is removed: a stale label, D184's error); the numbers
-- cancelled before stay cancelled (the union of both lists). p_patch sets top-level keys in the same statement, so a
-- booked order is never read with its new number and a ridesOn at once (design 2.4 points 6 and 12).
create function public.flow_set_tracking(p_shop text, p_order_id text, p_tracking jsonb, p_patch jsonb default '{}'::jsonb)
returns jsonb
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_prints s
     set strip = (jsonb_set(s.strip, '{tracking}', t.merged - (case when t.cancelled = '[]'::jsonb then 'cancelled' else '' end)
                                                   || (case when t.cancelled = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('cancelled', t.cancelled) end))
                  || (p_patch - 'tracking')) - coalesce((select array_agg(k) from jsonb_each(p_patch) e(k, v) where v = 'null'::jsonb and k <> 'tracking'), '{}'::text[])
    from (select (coalesce(x.strip->'tracking', '{}'::jsonb) || p_tracking) - coalesce((select array_agg(k) from jsonb_each(p_tracking) e(k, v) where v = 'null'::jsonb), '{}'::text[]) as merged,
                 (select coalesce(jsonb_agg(n order by n), '[]'::jsonb) from (select distinct n from jsonb_array_elements_text(coalesce(x.strip->'tracking'->'cancelled', '[]'::jsonb) || coalesce(p_tracking->'cancelled', '[]'::jsonb)) n) u) as cancelled
            from public.slip_prints x where x.shop_domain = p_shop and x.order_id = p_order_id) t
   where s.shop_domain = p_shop and s.order_id = p_order_id
     -- review-b N2: another live number is never overwritten here; a booking is recorded by flow_book
     and (coalesce(p_tracking->>'number', '') = '' or coalesce(s.strip->'tracking'->>'number', '') in ('', p_tracking->>'number'))
  returning s.strip;
$$;

-- Hard rule 6 (review-b B2) and point 4 (review-b N4): a booking is recorded only while its page's claim is this request's,
-- in one transaction: the order's tracking (p_patch clears its own ridesOn and roll for a parcel), the page's booked
-- number, and its travellers pointed at the parcel (p_riders: rows other than the order, not settled, with no live number
-- of their own; the owner's courier change passes the same customer's riders, point 6). A claim taken over meanwhile, or
-- another live number on the row: the number is not recorded as the order's; it goes straight to the row's cancelled
-- list with its cancel queued ('stale'), so a number Loupe got too late never stays live. null then.
create function public.flow_book(p_shop text, p_page uuid, p_token uuid, p_order_id text, p_order_number integer, p_courier text, p_number text,
                                 p_tracking jsonb, p_patch jsonb default '{}'::jsonb, p_riders text[] default '{}', p_rides jsonb default null, p_by text default 'loupe')
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  v_live text;
  v_strip jsonb;
begin
  select coalesce(strip->'tracking'->>'number', '') into v_live from public.slip_prints where shop_domain = p_shop and order_id = p_order_id for update;
  perform 1 from public.slip_pages where id = p_page and shop_domain = p_shop and claim_token = p_token and state = 'working' for update;
  if not found or v_live is null or (p_tracking ? 'number' and v_live not in ('', p_number)) then
    -- review-b round 4: the claim holder already adopted and recorded this very number (Delhivery, found under the
    -- page's reference): it is the row's live number, never cancelled here.
    if v_live = p_number then return null; end if;
    insert into public.number_cancels (shop_domain, order_id, order_number, courier, number, reason, created_by)
    values (p_shop, p_order_id, p_order_number, p_courier, p_number, 'stale', p_by)
    on conflict (shop_domain, courier, number) do nothing;
    update public.slip_prints
       set strip = jsonb_set(strip, '{tracking}', coalesce(strip->'tracking', jsonb_build_object('number', ''))
             || jsonb_build_object('cancelled', (select coalesce(jsonb_agg(n order by n), '[]'::jsonb) from (select distinct n from jsonb_array_elements_text(coalesce(strip->'tracking'->'cancelled', '[]'::jsonb) || to_jsonb(array[p_number])) n) u)))
     where shop_domain = p_shop and order_id = p_order_id;
    return null;
  end if;
  v_strip := public.flow_set_tracking(p_shop, p_order_id, p_tracking, p_patch);
  update public.slip_pages set booked_number = p_number where id = p_page;
  if p_rides is not null and cardinality(p_riders) > 0 then
    update public.slip_prints
       set strip = jsonb_set(strip, '{ridesOn}', p_rides)
     where shop_domain = p_shop and order_id = any(p_riders) and order_id <> p_order_id and settled_at is null
       and coalesce(strip->'tracking'->>'number', '') = '';
  end if;
  return v_strip;
end;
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
  -- review-b N2: only a number the row holds (its number, a box, a re-send) or cancelled already; 'unknown' otherwise.
  perform 1 from public.slip_prints
   where shop_domain = p_shop and order_id = p_order_id
     and (strip->'tracking'->>'number' = p_number
       or exists (select 1 from jsonb_array_elements(coalesce(strip->'tracking'->'boxes', '[]'::jsonb)) b where b->>'number' = p_number)
       or exists (select 1 from jsonb_array_elements(coalesce(strip->'tracking'->'resent', '[]'::jsonb)) r where r->>'number' = p_number)
       or coalesce(strip->'tracking'->'cancelled', '[]'::jsonb) ? p_number)
   for update;
  if not found then return 'unknown'; end if;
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
     and (strip->'tracking'->>'number' = p_number
       or exists (select 1 from jsonb_array_elements(coalesce(strip->'tracking'->'boxes', '[]'::jsonb)) b where b->>'number' = p_number)
       or exists (select 1 from jsonb_array_elements(coalesce(strip->'tracking'->'resent', '[]'::jsonb)) r where r->>'number' = p_number));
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
      where d.shop_domain = p_shop and ((d.state in ('due', 'tracking') and d.next_try_at <= now()) or (d.state = 'working' and d.lease_until < now()))
      order by d.next_try_at
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
      for update skip locked)
  returning c.*;
$$;

-- Design 2.4 point 7: one person's pages are decided by one request at a time. A request takes person:<hash> for five
-- minutes (renewable by the same token); a second request finds it taken and leaves that person's pages to a later one.
create function public.flow_lock(p_shop text, p_key text, p_token uuid, p_seconds integer default 300)
returns boolean
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
begin
  insert into public.order_flow_state as s (shop_domain, key, value, updated_at)
  values (p_shop, p_key, jsonb_build_object('token', p_token, 'until', now() + make_interval(secs => least(greatest(coalesce(p_seconds, 300), 30), 900))), now())
  on conflict (shop_domain, key) do update set value = excluded.value, updated_at = now()
   where (s.value->>'until')::timestamptz < now() or s.value->>'token' = p_token::text;
  return found;
end;
$$;
create function public.flow_unlock(p_shop text, p_key text, p_token uuid)
returns void
language sql volatile security invoker set search_path = public, pg_temp
as $$
  delete from public.order_flow_state where shop_domain = p_shop and key = p_key and value->>'token' = p_token::text;
$$;
-- Pages a request claimed but leaves (their person is another request's): back as they were, the try not counted.
create function public.slip_unclaim(p_shop text, p_token uuid, p_ids uuid[])
returns integer
language sql volatile security invoker set search_path = public, pg_temp
as $$
  with back as (
    update public.slip_pages
       set state = case when red_kind is null then 'queued' else 'red' end, claim_token = null, claimed_at = null, tries = greatest(tries - 1, 0)
     where shop_domain = p_shop and claim_token = p_token and state = 'working' and id = any(p_ids)
    returning 1
  )
  select count(*)::integer from back;
$$;
-- Design 2.4 point 8: a page waiting on its carrying order (red, wait) is decided again in the request that books that
-- order, before its own next try: the request holding the person's claim takes it too.
create function public.slip_claim_waiting(p_shop text, p_token uuid, p_order_ids text[])
returns setof public.slip_pages
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_pages p
     set state = 'working', claim_token = p_token, claimed_at = now(), tries = p.tries + 1
   where p.id in (select d.id from public.slip_pages d
                   where d.shop_domain = p_shop and d.order_id = any(p_order_ids) and d.state = 'red' and d.red_kind = 'wait'
                   for update skip locked)
  returning p.*;
$$;

-- review-b round 3: a batch counts its printed pages as each settles, so a restart between the settles and the end of the
-- request never leaves a batch of printed pages that reads as empty (never "Not on paper", never in the printed list).
create function public.slip_pages_count_printed()
returns trigger
language plpgsql security invoker set search_path = public, pg_temp
as $$
begin
  update public.slip_batches set order_count = order_count + 1 where id = new.batch_id;
  return new;
end;
$$;
create trigger slip_pages_count_printed after update of state on public.slip_pages
  for each row when (new.state = 'printed' and old.state is distinct from 'printed' and new.batch_id is not null)
  execute function public.slip_pages_count_printed();

revoke all on function public.slip_claim(text, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.slip_claim_due(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.flow_patch_strip(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.flow_set_tracking(text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.flow_lock(text, text, uuid, integer) from public, anon, authenticated;
revoke all on function public.flow_unlock(text, text, uuid) from public, anon, authenticated;
revoke all on function public.slip_unclaim(text, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.slip_claim_waiting(text, uuid, text[]) from public, anon, authenticated;
revoke all on function public.flow_book(text, uuid, uuid, text, integer, text, text, jsonb, jsonb, text[], jsonb, text) from public, anon, authenticated;
revoke all on function public.slip_pages_count_printed() from public, anon, authenticated;
revoke all on function public.flow_request_cancel(text, text, integer, text, text, text, text) from public, anon, authenticated;
revoke all on function public.flow_claim_cancels(text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.slip_claim(text, uuid, jsonb, text) to service_role;
grant execute on function public.slip_claim_due(text, uuid, integer) to service_role;
grant execute on function public.flow_patch_strip(text, text, jsonb) to service_role;
grant execute on function public.flow_set_tracking(text, text, jsonb, jsonb) to service_role;
grant execute on function public.flow_lock(text, text, uuid, integer) to service_role;
grant execute on function public.flow_unlock(text, text, uuid) to service_role;
grant execute on function public.slip_unclaim(text, uuid, uuid[]) to service_role;
grant execute on function public.slip_claim_waiting(text, uuid, text[]) to service_role;
grant execute on function public.flow_book(text, uuid, uuid, text, integer, text, text, jsonb, jsonb, text[], jsonb, text) to service_role;
grant execute on function public.flow_request_cancel(text, text, integer, text, text, text, text) to service_role;
grant execute on function public.flow_claim_cancels(text, uuid, integer, integer) to service_role;
