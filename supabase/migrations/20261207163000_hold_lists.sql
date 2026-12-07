-- The 4:30 pm hold list (D197; order-flow rules R4.6 to R4.8). One list per shop and day, made once after the dispatch
-- cutoff and kept as printed, so a second print the same day reprints it. `rows` holds order names, couriers, a fixed
-- reason word and the section: no customer information. Printed and checked keep the first print and the first press.
create table public.hold_lists (
  id uuid primary key default gen_random_uuid(),
  shop_domain text not null,
  day date not null,
  rows jsonb not null default '[]'::jsonb check (jsonb_typeof(rows) = 'array'),
  made_at timestamptz not null default now(),
  made_by text not null,
  printed_at timestamptz,
  printed_by text,
  -- The office PC's own copy (Print slips ?auto): set once, only by the request that prints it, so two tabs or two PCs
  -- never print two, and a Dispatch print (its dialog may be cancelled) does not stop the PC printing.
  auto_printed_at timestamptz,
  checked_at timestamptz,
  checked_by text,
  unique (shop_domain, day),
  check ((printed_at is null) = (printed_by is null)),
  check ((checked_at is null) = (checked_by is null))
);
alter table public.hold_lists enable row level security;
revoke all on public.hold_lists from public, anon, authenticated;
grant select, insert, update on public.hold_lists to service_role;
comment on table public.hold_lists is 'The day''s list of held orders printed after 4:30 pm (D197): rows as printed, who printed it, who pressed Hold list checked. No customer information.';
