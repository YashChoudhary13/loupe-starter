-- PostgreSQL 17, synthetic shops on a fresh test copy after 20261218090000_owner_cancel.sql.
-- Each block rolls back. Use psql -X -v ON_ERROR_STOP=1 with the lead's local test database.
-- Review 19, section 4. Expect four true results and no permission, overload or row-type error.
begin;
set local role service_role;

select count(*) = 0 from public.slip_claim_due(
  'd222-empty', gen_random_uuid()
);

select count(*) = 0 from public.slip_claim_one(
  'd222-empty', gen_random_uuid(), 'gid://shopify/Order/1'
);

select count(*) = 0 from public.slip_claim_waiting(
  'd222-empty', gen_random_uuid(),
  array['gid://shopify/Order/1']
);

select count(*) = 0 from public.flow_claim_cancels(
  'd222-empty', gen_random_uuid()
);

rollback;

-- Review 19, section 4. Expect true for the exact morning key, even on a direct insert.
begin;
set local role service_role;

insert into public.order_flow_state
  (shop_domain, key, value)
values
  ('d222-test', 'tracked:picked',
   '{"parcels":["1:X123456"]}'::jsonb);

insert into public.number_cancels
  (shop_domain, order_id, order_number, courier,
   number, reason, created_by, note)
values
  ('d222-test', 'gid://shopify/Order/1', 1,
   'DTDC', 'X123456', 'owner', 'agent', 'Pickup');

select public.flow_owner_pickup(
  'd222-test', 'gid://shopify/Order/1', 'X123456'
);

rollback;

-- All statements below use an empty synthetic shop. Every boolean result should be true.
begin;
set local role service_role;

with batch as (
  insert into public.slip_batches (shop_domain, printed_by) values ('d222-r5', 'test') returning id
)
insert into public.slip_prints (batch_id, shop_domain, order_id, order_name, order_number, mark, strip)
select batch.id, 'd222-r5', 'gid://shopify/Order/' || n, 'Qimati' || n, n, 'PACK', s::jsonb
from batch cross join (values
  (1, '{"tracking":{"number":"X123457"},"ridesOn":{"order":2,"number":"X123456"}}'),
  (2, '{"tracking":{"number":"X123456"},"with":[{"number":1,"status":"HOLD"}],"heldWith":[1]}'),
  (3, '{"tracking":{"number":"X123458"}}'),
  (4, '{"tracking":{"number":"X123459"}}')
) slips(n,s);

insert into public.order_flow_state (shop_domain,key,value)
values ('d222-r5','tracked:picked','{"parcels":["2:X123456","3:X111111","4:X123458"]}');

-- B1 and B2: neither an old listing nor the ordinary snapshot can lead to a stopped carrier.
savepoint club;
update public.slip_prints set strip = '{}' where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1' as older_hold_blocks;
insert into public.hold_lists (shop_domain,day,rows,made_by)
values ('d222-r5',current_date,'[{"section":"window","orderName":"Qimati1","parcel":2}]','test');
update public.slip_prints set strip = strip - 'with' where shop_domain = 'd222-r5' and order_number = 2;
update public.slip_prints set strip = '{"apart":[2],"tracking":{"number":"X123457"}}', settled_at = now()
  where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1' as held_list_alone_blocks;
update public.slip_prints set strip = (strip - 'heldWith') || '{"with":[{"number":9},{"number":1},{"number":2},{"number":1}]}'
  where shop_domain = 'd222-r5' and order_number = 2;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1,9' as listed_even_if_missing;
select count(*) = 0 as no_stop from public.number_cancels where shop_domain = 'd222-r5';
select not (strip ? 'ownerCancel') and strip->'tracking'->>'number' = 'X123456' as unchanged
  from public.slip_prints where shop_domain = 'd222-r5' and order_number = 2;
rollback to club;

-- Reverse links alone suffice, even when the rider has a live number of its own.
update public.slip_prints set strip = strip - 'with' - 'heldWith' where shop_domain = 'd222-r5' and order_number = 2;
update public.slip_prints set strip = '{"ridesOn":{"order":9,"number":"X123456"}}' where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1' as ride_number_blocks;
update public.slip_prints set strip = '{"ridesOn":{"order":2,"number":"X111111"}}' where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1' as ride_order_blocks;
update public.slip_prints set strip = '{"parcelOf":2,"tracking":{"number":"X123457"}}' where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'club:1' as parcel_blocks;
update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number = 1;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'requested' as alone;
update public.slip_prints set settled_at = null, strip = '{"with":[{"number":3}],"tracking":{"number":"X123457"}}'
  where shop_domain = 'd222-r5' and order_number = 1;
-- A later join cannot make a stopped order host another parcel.
do $$
begin
  perform public.flow_owner_patch('d222-r5','gid://shopify/Order/1','{"parcelOf":2}',null);
  raise exception 'unexpected join';
exception when raise_exception then
  if sqlerrm <> 'Owner cancelled this booking' then raise; end if;
end $$;
select not (strip ? 'parcelOf') as no_join from public.slip_prints where shop_domain = 'd222-r5' and order_number = 1;
-- An old list on another carrier is not itself a ride.
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as queued;
select not public.flow_owner_pickup('d222-r5','gid://shopify/Order/3','X123458') as no_cross_match;

-- Remove the rolling cache. A non-pickup settlement must not erase an earlier positive.
update public.order_flow_state set value = '{"parcels":[]}' where shop_domain = 'd222-r5' and key = 'tracked:picked';
update public.number_cancels set state = 'done', done_at = now() where shop_domain = 'd222-r5' and order_number = 2;
select had_parcel and public.flow_owner_pickup(shop_domain,order_id,number) as retained
from public.number_cancels where shop_domain = 'd222-r5' and order_number = 2;

-- Each rejected change must roll back its stop removal and page. Expect DO with no error.
do $$
declare phase text;
begin
  foreach phase in array array['due','working','tracking','gave_up','done','pickup'] loop
    update public.number_cancels set state = case when phase = 'pickup' then 'done' else phase end,
      had_parcel = (phase = 'pickup'), cancel_confirmed = (phase = 'pickup')
      where shop_domain = 'd222-r5' and order_number = 3;
    begin
      perform public.flow_owner_change('d222-r5','gid://shopify/Order/3',3,'X123458','DTDC','test','X123456');
      raise exception 'unexpected change in %', phase;
    exception when raise_exception then
      if sqlerrm <> 'Confirm pickup before booking again' then raise; end if;
    end;
  end loop;
end $$;
select public.flow_owner_pickup('d222-r5','gid://shopify/Order/3','X123458') as durable_without_event;
select count(*) = 0 as no_pages from public.slip_pages where shop_domain = 'd222-r5';

-- The same stop was on two printed lists. A third list was stored but never printed.
insert into public.hold_lists (shop_domain,day,rows,made_by,printed_at,printed_by)
select 'd222-r5', current_date - d, '[{"section":"owner","orderName":"Qimati2","number":"X123456"}]',
  'test', now(), 'test' from generate_series(1,2) d;
insert into public.hold_lists (shop_domain,day,rows,made_by)
values ('d222-r5',current_date,'[{"section":"owner","orderName":"Qimati3","number":"X123458"}]','test');
insert into public.flow_alerts (shop_domain,kind,key,headline,channels)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123456','Stop active',array['team']);
select public.flow_owner_change('d222-r5','gid://shopify/Order/2',2,'X123456','DTDC','test','X123456') is not null as acknowledged;
select public.flow_owner_change('d222-r5','gid://shopify/Order/3',3,'X123458','DTDC','test','X123458') is not null as unprinted_change;
select headline = 'Qimati2: old label X123456 is cancelled; take it off. Follow the current slip and the hold list.' as retry_safe from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(number = 'X123456') as one_printed_correction
from public.flow_missing_owner_alerts('d222-r5') where correction;
savepoint paper_only;
update public.flow_alerts set key = 'owner_cancel_late:X000000' where shop_domain = 'd222-r5' and key = 'owner_cancel_late:X123456';
select count(*) = 1 and bool_and(number = 'X123456') as paper_alone
from public.flow_missing_owner_alerts('d222-r5') where correction;
rollback to paper_only;
insert into public.flow_alerts (shop_domain,kind,key,headline,channels)
values ('d222-r5','owner_cancel_late','owner_cancel_reversed:X123456','Corrected',array['team']);
select count(*) = 0 as no_repeat from public.flow_missing_owner_alerts('d222-r5') where correction;

-- No matching printed X. The team may already have received the pull instruction, or it may still be waiting.
savepoint late_stop;
insert into public.hold_lists (shop_domain,day,rows,made_by,printed_at,printed_by)
values ('d222-r5',current_date - 3,'[{"section":"window","orderName":"Qimati1"}]','test',
  (current_date - 3 + time '16:31') at time zone 'Asia/Kolkata','test');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/4',4,'DTDC','X123459','owner','agent','Pickup') = 'requested' as late_stop;
update public.number_cancels set state = 'done', cancel_confirmed = true, done_at = now(),
  created_at = (current_date - 3 + time '16:40') at time zone 'Asia/Kolkata'
  where shop_domain = 'd222-r5' and order_number = 4;
insert into public.flow_alerts (shop_domain,kind,key,headline,channels,sent,sent_at)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123459','Stop active',array['team'],'{"team":{"state":"sent"}}',now());
select public.flow_owner_change('d222-r5','gid://shopify/Order/4',4,'X123459','DTDC','test') is not null as confirmed_no_ack;
select count(*) = 1 and bool_and(number = 'X123459') as delivered_correction
from public.flow_missing_owner_alerts('d222-r5') where correction;
update public.flow_alerts set sent = '{}', sent_at = null
  where shop_domain = 'd222-r5' and key = 'owner_cancel_late:X123459';
update public.hold_lists set rows = rows || '[{"section":"keep","orderName":"Qimati4"}]'::jsonb
  where shop_domain = 'd222-r5' and day = current_date - 3;
select count(*) = 1 and bool_and(number = 'X123459') as waiting_with_hold
from public.flow_missing_owner_alerts('d222-r5') where correction;
insert into public.flow_alerts (shop_domain,kind,key,headline,channels)
values ('d222-r5','owner_cancel_late','owner_cancel_reversed:X123459','Corrected',array['team']);
select count(*) = 0 as late_no_repeat from public.flow_missing_owner_alerts('d222-r5') where correction;
rollback to late_stop;

-- A failed owner read can be stored and retried without replacing an ordinary row.
savepoint unread;
update public.hold_lists set owner_unread = true where shop_domain = 'd222-r5' and day = current_date;
update public.hold_lists set owner_unread = false, rows = rows || '[{"section":"owner","number":"X123459"}]'::jsonb
  where shop_domain = 'd222-r5' and day = current_date and owner_unread;
select not owner_unread and jsonb_array_length(rows) = 2 and auto_printed_at is null as retryable
  from public.hold_lists where shop_domain = 'd222-r5' and day = current_date;
rollback to unread;

-- Aged interrupted push and a different target that once included this order. Audit only closed requests.
savepoint attempts;
with parcel as (
  insert into public.dispatch_parcels (shop_domain,tracking_number,carrier,staged_by)
  values ('d222-r5','X123459','DTDC','test') returning id
)
insert into public.dispatch_parcel_orders (parcel_id,shop_domain,order_id,order_name,status,request_id,push_started_at)
select id,'d222-r5','gid://shopify/Order/4','Qimati4','pushing','00000000-0000-0000-0000-000000000001',now() - interval '11 minutes' from parcel;
insert into public.dispatch_send_attempts (request_id,shop_domain,order_id,members,number,started_at)
values ('00000000-0000-0000-0000-000000000002','d222-r5','gid://shopify/Order/5',
  array['gid://shopify/Order/5','gid://shopify/Order/4'],'X999999',now() - interval '12 minutes');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/4',4,'DTDC','X123459','owner','agent','Pickup') like 'verify:%' as needs_check;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/4',4,'DTDC','X123459','owner','agent','Pickup',
  p_read_at => now(), p_checks => '{"00000000-0000-0000-0000-000000000001":"unfulfilled","00000000-0000-0000-0000-000000000002":"fulfilled","extra":"fulfilled"}') = 'reconciled' as reconciled;
select count(*) = 1 and bool_and(e.detail->'outcomes' =
  '{"00000000-0000-0000-0000-000000000001":"unfulfilled","00000000-0000-0000-0000-000000000002":"fulfilled"}'::jsonb) as audited
from public.events e join public.number_cancels c on c.id = e.entity_id where c.shop_domain = 'd222-r5'
  and c.order_number = 4 and e.actor = 'agent' and e.event = 'cancel.attempts_reconciled';
select count(*) = 1 and bool_and(status = 'failed') as interrupted_closed from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
rollback to attempts;

-- Unrelated staged work stays protected. No attempt until membership matches.
with parcel as (
  insert into public.dispatch_parcels (shop_domain,tracking_number,carrier,staged_by)
  values ('d222-r5','X123459','DTDC','test') returning id
)
insert into public.dispatch_parcel_orders (parcel_id,shop_domain,order_id,order_name,position)
select id,'d222-r5','gid://shopify/Order/' || n,'Qimati' || n,n - 4 from parcel cross join generate_series(4,5) n;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',array[order_id]) = 'blocked'
  as stale_group_blocked from public.dispatch_parcel_orders where shop_domain = 'd222-r5' and position = 0;
select count(*) = 0 as no_attempt from public.dispatch_send_attempts where shop_domain = 'd222-r5';
delete from public.dispatch_parcel_orders where shop_domain = 'd222-r5' and position = 1;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',array[order_id]) = 'claimed'
  as ungrouped_claim from public.dispatch_parcel_orders where shop_domain = 'd222-r5' and position = 0;
rollback;
