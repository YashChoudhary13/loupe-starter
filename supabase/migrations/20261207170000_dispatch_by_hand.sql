-- D196: By hand (R6.5). An order handed over at the office (the customer collects, or a nearby delivery by hand) is
-- fulfilled with company "By hand" and no number; Loupe records it as a Dispatch parcel with that carrier, so who and when
-- are kept and the day summary counts it. Runs after D194's 20261207160000_dispatch_delhivery.sql and keeps every value
-- it allows (design 2.4 point 25). No `if exists`: a constraint under another name fails loudly here.
alter table public.dispatch_parcels drop constraint dispatch_parcels_carrier_check;
alter table public.dispatch_parcels add constraint dispatch_parcels_carrier_check
  check (carrier in ('DTDC','India Post','Tirupati Courier','Delhivery','By hand'));
-- A hand-over has no number: a number typed against it later must name its courier instead.
alter table public.dispatch_parcels add constraint dispatch_parcels_by_hand_no_number
  check (carrier is distinct from 'By hand' or tracking_number is null);
