-- D198 (order flow, package H): every order-flow alert is a row first and a message second. Kind and key make a repeat
-- a no-op ("one alert per key, ever"; one key under two kinds is two alerts); the row is what Dispatch's red lists read, so an alert whose channel is off or
-- failed is still seen. Text carries order numbers, tracking numbers and couriers, never a customer's name, phone or
-- address (Loupe also removes anything shaped like a phone number or an email before it stores the row).
create table public.flow_alerts (
  id          uuid primary key default gen_random_uuid(),
  shop_domain text not null,
  kind        text not null check (kind in ('courier_down', 'wallet_low', 'cancel_failed', 'picked_up_while_cancelling',
                'hold_after_cutoff', 'hold_list_none', 'hold_list_unchecked', 'still_in_office', 'mismatch',
                'left_without_scan', 'fulfilled_still_here', 'no_pickup')),
  -- `mismatch:<fulfilment id>`, `courier_down:DTDC:NO_SERIES_AVAILABLE:2026-12-07`: made by the package that raises it.
  key         text not null check (length(btrim(key)) between 1 and 200),
  headline    text not null check (length(btrim(headline)) > 0),
  lines       jsonb not null default '[]'::jsonb,
  orders      integer[] not null default '{}',
  -- owner = the owner's Telegram bot; team, wallet = the WhatsApp bot's loupe-alert door, which keeps the numbers.
  channels    text[] not null check (channels <@ array['owner', 'team', 'wallet']::text[]),
  -- Per channel: {"state": "waiting" | "sent" | "held" | "off" | "failed", "at": ..., "note": ...}. held = the bot's door
  -- counted it under its one-a-minute limit and names it in its next message: delivered, never resent.
  sent        jsonb not null default '{}'::jsonb,
  -- Attempts made: the first at once, then after 1, 2 and 5 minutes (hard rule 4). next_try_at is also the lease of
  -- the attempt in flight: a sender that died is taken over once it passes. Null = nothing more will be sent.
  tries       integer not null default 0 check (tries between 0 and 4),
  next_try_at timestamptz,
  created_at  timestamptz not null default now(),
  -- Every channel that could send has sent.
  sent_at     timestamptz,
  resolved_at timestamptz,
  resolved_by text,
  resolution  text check (resolution in ('resolved', 'not_resolved')),
  note        text,
  unique (shop_domain, kind, key),
  check ((resolved_at is null) = (resolution is null))
);
create index flow_alerts_due_idx on public.flow_alerts (next_try_at) where next_try_at is not null and resolved_at is null;
create index flow_alerts_open_idx on public.flow_alerts (shop_domain, kind, created_at desc) where resolved_at is null;

alter table public.flow_alerts enable row level security;
revoke all on public.flow_alerts from public, anon, authenticated;
grant select, insert, update, delete on public.flow_alerts to service_role;
comment on table public.flow_alerts is
  'D198: order-flow alerts. One row per key; sent to the owner''s Telegram and the WhatsApp bot''s door, resent by /api/cron/alerts, resolved from Dispatch.';
