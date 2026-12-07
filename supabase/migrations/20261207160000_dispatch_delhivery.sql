-- D194: Delhivery parcels are booked when the slip prints (R1.5) and leave through the scan or the hand list, so a
-- Dispatch parcel may carry Delhivery. The check is replaced, not loosened: any other carrier is still refused.
-- No `if exists`: if the constraint ever had another name this fails loudly instead of leaving the old check in place.
alter table public.dispatch_parcels drop constraint dispatch_parcels_carrier_check;
alter table public.dispatch_parcels add constraint dispatch_parcels_carrier_check
  check (carrier in ('DTDC','India Post','Tirupati Courier','Delhivery'));
