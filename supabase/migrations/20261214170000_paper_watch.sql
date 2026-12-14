-- D212: the paper watch. On 14 Dec 2026 a batch of 16 slips was marked printed when the page handed it to the browser's
-- print, and no paper came out. With PAPER_WATCH=on, "printed" (acked_at) means the printer confirmed the job: the office
-- PC's watcher reports each Windows print job to the office print relay, and Loupe reads it there. The page's hand-off is
-- recorded here instead. Additive only: a Loupe before D212 never reads these columns, its inserts take their defaults,
-- and it keeps setting acked_at at the hand-off as before.
alter table public.slip_batches
  add column handed_at    timestamptz,
  add column handed_count integer not null default 0 check (handed_count >= 0),
  add column hands        jsonb not null default '[]'::jsonb,
  add column paper        jsonb,
  add column left_out     text[] not null default '{}';
comment on column public.slip_batches.handed_at is 'D212: when the latest hand-off of this batch to the browser''s print happened (the page''s own moment, not when its acknowledgement got through). Not paper: acked_at is.';
comment on column public.slip_batches.handed_count is 'D212: how many hand-offs (one per hand-off id however often its acknowledgement landed); the office PC prints it again by itself at most 3 times.';
comment on column public.slip_batches.hands is 'D212: one entry per hand-off, set once by its first landed acknowledgement: {id, at, office, blind}. office: the office PC''s own page sent it; blind: a relay read at that moment showed the watcher not alive.';
comment on column public.slip_batches.paper is 'D212: what the printer said of the latest hand-off: {state, note, job, pages, by, key, first, blind, alerted, aged}. first: when Loupe first saw each Windows job of the batch (a job belongs to the hand-off before it); blind: the watcher was seen not alive since the hand-off. state closed (with acked_at): nothing of it could print again, no paper.';
comment on column public.slip_batches.left_out is 'D212: the orders (Shopify ids) some reprint document of this batch left out. A confirmation never marks them In progress: they have, or will get, their own newer page.';

-- One hand-off of a batch not on paper, idempotent on the page's hand-off id: a second landing of the same hand-off changes
-- nothing and answers the same count. p_at: the hand-off's own moment (Loupe's clock, the landing less the age the page
-- reported), never before the batch was made. The latest hand-off starts a new word; `first` (when Loupe saw each job)
-- and the three-tries mark stay. Null when the batch is on paper already (a reprint) or unknown.
create function public.slip_hand(p_shop text, p_batch uuid, p_hand text, p_at timestamptz, p_office boolean, p_blind boolean)
returns integer
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
declare
  b public.slip_batches%rowtype;
  v_at timestamptz;
begin
  select * into b from public.slip_batches where shop_domain = p_shop and id = p_batch and acked_at is null for update;
  if not found then return null; end if;
  if b.hands @> jsonb_build_array(jsonb_build_object('id', p_hand)) then return b.handed_count; end if;
  v_at := greatest(p_at, b.printed_at);
  update public.slip_batches
     set hands = b.hands || jsonb_build_array(jsonb_build_object('id', p_hand, 'at', v_at, 'office', p_office, 'blind', p_blind)),
         handed_count = b.handed_count + 1,
         handed_at = greatest(coalesce(b.handed_at, v_at), v_at),
         paper = case when b.handed_at is null or v_at >= b.handed_at
                      then coalesce(b.paper, '{}'::jsonb) - array['state', 'note', 'job', 'pages', 'by', 'key', 'blind', 'aged']
                      else b.paper end
   where id = p_batch;
  return b.handed_count + 1;
end;
$$;
revoke all on function public.slip_hand(text, uuid, text, timestamptz, boolean, boolean) from public, anon, authenticated;
grant execute on function public.slip_hand(text, uuid, text, timestamptz, boolean, boolean) to service_role;

-- On paper: the batch is acknowledged and, in the same statement, the orders its confirmation is about to mark are stored
-- as failed with p_reason, so a restart before the marks shows them under the batch's Retry marking. False (and nothing
-- written) when the batch was settled already: two confirmations at once mark once.
create function public.slip_confirm(p_shop text, p_batch uuid, p_orders text[], p_reason text)
returns boolean
language plpgsql volatile security invoker set search_path = public, pg_temp
as $$
begin
  update public.slip_batches set acked_at = now() where shop_domain = p_shop and id = p_batch and acked_at is null;
  if not found then return false; end if;
  update public.slip_prints set progress = 'failed', progress_error = p_reason
   where shop_domain = p_shop and order_id = any(p_orders) and progress not in ('marked', 'already');
  return true;
end;
$$;
revoke all on function public.slip_confirm(text, uuid, text[], text) from public, anon, authenticated;
grant execute on function public.slip_confirm(text, uuid, text[], text) to service_role;

-- A reprint document that leaves orders out records them, in one statement, so two documents at once both count.
create function public.slip_left_out(p_shop text, p_batch uuid, p_orders text[])
returns void
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_batches
     set left_out = array(select distinct o from unnest(left_out || p_orders) as o order by o)
   where shop_domain = p_shop and id = p_batch;
$$;
revoke all on function public.slip_left_out(text, uuid, text[]) from public, anon, authenticated;
grant execute on function public.slip_left_out(text, uuid, text[]) to service_role;

-- D212: the owner hears once when the watcher is off with slips waiting, or a batch stopped printing by itself.
alter table public.flow_alerts drop constraint flow_alerts_kind_check;
alter table public.flow_alerts add constraint flow_alerts_kind_check check (kind in ('courier_down', 'wallet_low', 'cancel_failed',
  'picked_up_while_cancelling', 'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
  'left_without_scan', 'fulfilled_still_here', 'no_pickup', 'not_on_paper'));
