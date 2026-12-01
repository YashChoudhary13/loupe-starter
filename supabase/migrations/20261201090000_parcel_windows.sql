-- D182: the WhatsApp TRACKING window. A staff number types TRACKING on the Qimati bot, sends the day's parcel
-- photographs and types END. The bot hands each photograph to Loupe; Claude Code on the Canada server (Fable 5.2,
-- medium effort, the server's own sign-in, no API key) reads them; Loupe checks every reading against Shopify as it
-- does for a photograph uploaded on /find/parcels, and sends the sender one report: filed, to check, not fulfilled.
--
-- One row per window. It is made by the first photograph or by END, whichever reaches Loupe first.
create table public.parcel_windows (
  -- "<sender's number>-<the moment TRACKING was typed, in ms>": made by the bot, the same on every photograph.
  id              text primary key check (id ~ '^[0-9]{8,15}-[0-9]{13}$'),
  reply_to        text not null check (reply_to ~ '^[0-9]{8,15}$'),
  phone_number_id text not null check (phone_number_id ~ '^[0-9]{6,20}$'),
  created_at      timestamptz not null default now(),
  -- END. Null while the window is open; a window nobody closed is read an hour after it opened.
  ended_at        timestamptz,
  -- The runner's lease: a window claimed and never finished is offered again after twenty minutes.
  claimed_at      timestamptz,
  claims          integer not null default 0,
  runner          text,
  reported_at     timestamptz,
  report          text,
  report_sent     boolean
);
create index parcel_windows_open_idx on public.parcel_windows (created_at) where reported_at is null;

alter table public.parcel_windows enable row level security;
revoke all on public.parcel_windows from public, anon, authenticated;
grant select, insert, update, delete on public.parcel_windows to service_role;
comment on table public.parcel_windows is
  'D182: one WhatsApp TRACKING window of parcel photographs, from first photograph to the report sent back.';

alter table public.parcel_photos add column window_id text references public.parcel_windows (id);
-- WhatsApp can deliver one message twice, at the same moment: the second copy of a photograph is refused here.
create unique index parcel_photos_window_file_idx on public.parcel_photos (window_id, filename) where window_id is not null;
