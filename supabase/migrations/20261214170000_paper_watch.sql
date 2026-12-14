-- D212: the paper watch. On 14 Dec 2026 a batch of 16 slips was marked printed when the page handed it to the browser's
-- print, and no paper came out. With PAPER_WATCH=on, "printed" (acked_at) means the printer confirmed the job: the office
-- PC's watcher reports each Windows print job to the office print relay, and Loupe reads it there. The page's hand-off is
-- recorded here instead. Additive only: a Loupe before D212 never reads these columns, its inserts take their defaults,
-- and it keeps setting acked_at at the hand-off as before.
alter table public.slip_batches
  add column handed_at    timestamptz,
  add column handed_count integer not null default 0 check (handed_count >= 0),
  add column paper        jsonb,
  add column left_out     text[] not null default '{}';
comment on column public.slip_batches.handed_at is 'D212: when the Print slips page last handed this batch''s document to the browser''s print (paper watch on). Not paper: acked_at is.';
comment on column public.slip_batches.handed_count is 'D212: how many times the batch was handed to the print (paper watch on); the office PC prints it again by itself at most 3 times.';
comment on column public.slip_batches.paper is 'D212: what the printer said of the last hand-off: {state, note, job, pages, by, key, jobs, before, office, blind, alerted, aged}. jobs: every Windows job seen for the batch; before: the jobs of earlier hand-offs; office: handed by the office PC''s page; blind: the watcher was off at or after the hand-off. state closed (with acked_at): nothing of it could print again, no paper.';
comment on column public.slip_batches.left_out is 'D212: the orders (Shopify ids) some reprint document of this batch left out. A confirmation never marks them In progress: they have, or will get, their own newer page.';

-- One hand-off of a batch not on paper: the jobs seen so far belong to earlier hand-offs from now on, so an old job's
-- failure is never read as this hand-off's. p_office: handed by the office PC's own page (the one before the watched
-- printer); p_blind: the watcher was not alive at the hand-off, so this hand-off is never called missing. Null when the
-- batch is on paper already (a reprint) or unknown.
create function public.slip_hand(p_shop text, p_batch uuid, p_office boolean, p_blind boolean)
returns integer
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_batches
     set handed_at = now(), handed_count = handed_count + 1,
         paper = jsonb_build_object('before', coalesce(paper -> 'jobs', paper -> 'before', '[]'::jsonb), 'office', p_office, 'blind', p_blind)
   where shop_domain = p_shop and id = p_batch and acked_at is null
  returning handed_count;
$$;
revoke all on function public.slip_hand(text, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.slip_hand(text, uuid, boolean, boolean) to service_role;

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
