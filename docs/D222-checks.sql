-- PostgreSQL 17, synthetic shops on a fresh test copy after 20261218090000_owner_cancel.sql.
-- Each block rolls back. Use psql -X -v ON_ERROR_STOP=1 with the lead's local test database.
-- Review 19, section 4. Expect four true results and no permission, overload or row-type error.
begin;
set local role service_role;
select count(*) = 0 from public.slip_claim_due('d222-empty', gen_random_uuid());
select count(*) = 0 from public.slip_claim_one('d222-empty', gen_random_uuid(), 'gid://shopify/Order/1');
select count(*) = 0 from public.slip_claim_waiting('d222-empty', gen_random_uuid(), array['gid://shopify/Order/1']);
select count(*) = 0 from public.flow_claim_cancels('d222-empty', gen_random_uuid());
rollback;
-- All statements below use an empty synthetic shop. Every boolean result should be true.
begin;
set local role service_role;
with batch as (insert into public.slip_batches (shop_domain, printed_by) values ('d222-r5', 'test') returning id)
insert into public.slip_prints (batch_id, shop_domain, order_id, order_name, order_number, mark, strip)
select batch.id, 'd222-r5', 'gid://shopify/Order/' || n, 'Qimati' || n, n, 'PACK', s::jsonb
from batch cross join (values
  (1, '{"ridesOn":{"order":2,"number":"X111111"}}'),
  (2, '{"tracking":{"number":"X123456"},"with":[{"number":3},{"number":6},{"number":6}],"heldWith":[7]}'),
  (3, '{"tracking":{"number":"X123458"}}'),
  (4, '{"tracking":{"number":"X123459"}}'),
  (5, '{"ridesOn":{"order":9,"number":"X123456"}}'),
  (6, '{}'), (7, '{}'), (8, '{"tracking":{"number":"","cancelled":["X888888"]}}')
) slips(n,s);
-- Both kinds of reverse link, with and heldWith, but never the separately booked 3.
select array_agg(order_number order by carrying desc, order_number) = array[2,1,5,6,7] as unit
  from public.flow_owner_unit('d222-r5','X123456');
savepoint rider;
insert into public.order_flow_state(shop_domain,key,value) values ('d222-r5','tracked:picked','{"parcels":["5:X123456"]}');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'requested' as rider_stop;
select count(*) = 5 and bool_and(strip->'ownerCancel' @> '{"pickedUp":true}') as rider_before from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
rollback to rider;
-- A stale preflight is refused under the locks. No partial stop.
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup') = 'unknown' as changed;
savepoint club;
update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number = 6;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'changed:6' as settled;
update public.slip_prints set settled_at = null where shop_domain = 'd222-r5' and order_number = 6;
insert into public.slip_pages (shop_domain,order_id,order_number,kind,state,booking_ref,created_by)
values ('d222-r5','gid://shopify/Order/1',1,'added','working','Qimati1-2','test');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'printing:1' as printing;
update public.slip_pages set state = 'dropped' where shop_domain = 'd222-r5';
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'printing:1' as recent_reference;
update public.slip_pages set booking_asked_at = now() - interval '31 minutes' where shop_domain = 'd222-r5';
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'reference:1:Qimati1-2' as unresolved;
update public.slip_pages set booking_ref = null where shop_domain = 'd222-r5';
savepoint recent;
insert into public.dispatch_send_attempts(request_id,shop_domain,order_id,members,number)
values ('00000000-0000-0000-0000-000000000003','d222-r5','gid://shopify/Order/7',array['gid://shopify/Order/7'],'X999999');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'busy:7' as busy;
rollback to recent;
insert into public.dispatch_send_attempts(request_id,shop_domain,order_id,members,number,started_at)
values ('00000000-0000-0000-0000-000000000003','d222-r5','gid://shopify/Order/7',array['gid://shopify/Order/7'],'X999999',now() - interval '11 minutes');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') like 'verify:%' as verify;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}', p_checks => '{"00000000-0000-0000-0000-000000000003":"fulfilled"}') = 'sent:7' as sent;
select count(*) = 0 as no_stop from public.number_cancels where shop_domain = 'd222-r5';
select count(*) = 0 as unchanged from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
rollback to club;
-- Printed but still finalising, including a quiet release. Expired reservations cannot block a stop.
savepoint finishing;
insert into public.slip_pages(shop_domain,order_id,order_number,kind,state,printed_at,claim_token,created_by)
values ('d222-r5','gid://shopify/Order/3',3,'released','printed',now(),gen_random_uuid(),'test');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'printing:3' as finishing;
update public.slip_pages set printed_at = now() - interval '6 minutes' where shop_domain = 'd222-r5';
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as expired;
rollback to finishing;
-- Open, retryable instructions before the unit stop, including an unrelated label on the same line.
insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines,next_try_at)
select 'd222-r5',k,ky,'Original instruction',ns,array['owner'],words::jsonb,now() from (values
 ('still_in_office','still_in_office:2',array[2],'["Send it, hold it or cancel it"]'),
 ('left_without_scan','left_without_scan:1',array[1,3],'["Context","Fulfil it by hand in Dispatch"]'),
 ('left_without_scan','left_without_scan:morning:d:2',array[2,5,3,10],'["DTDC: Qimati2 + Qimati5 X123456, Qimati3 X123458, Qimati10 X10","Type each number"]'),
 -- The former riders alone can be listed if morning already told the carrier.
 ('left_without_scan','left_without_scan:morning:d:3',array[3,8,4],'["DTDC: Qimati3 + Qimati8 X123456, Qimati4 X123459","Type each number"]'),
 ('fulfilled_still_here','fulfilled_still_here:morning:d:6',array[6,4],'["DTDC: 2 parcels not picked up","Hand them over"]'),
 ('picked_up_while_cancelling','picked_up_while_cancelling:DTDC:7:not_sent',array[7],'["Fulfil Qimati7 in Shopify with X123456."]'),
 ('left_without_scan','left_without_scan:auto:3:X123456:failed',array[3],'["Why: Scan it again."]'),
 ('mismatch','mismatch:keep',array[1],'["Check the mismatch"]')
) a(k,ky,ns,words);
select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}') = 'requested' as stopped;
select count(*) = 2 and bool_and(resolution = 'resolved' and resolved_at is not null and next_try_at is null) as retired_dispatch
  from public.flow_alerts where shop_domain = 'd222-r5' and key in ('still_in_office:2','left_without_scan:1');
select count(*) = 2 and bool_and(e.actor = a.resolved_by and e.detail->>'key' = a.key and e.detail->>'resolution' = 'resolved') as dispatch_events
  from public.events e join public.flow_alerts a on a.id = e.entity_id where a.shop_domain = 'd222-r5' and e.event = 'flow.alert_resolved';
select count(*) = 1 and bool_and(orders = array[3,10] and headline = '2 orders left without the fulfilment scan.'
  and lines @> '["DTDC: Qimati3 X123458","DTDC: Qimati10 X10"]' and lines::text not like '%X123456%'
  and next_try_at is not null and resolved_at is null) as mixed_scan from public.flow_alerts where shop_domain = 'd222-r5' and key = 'left_without_scan:morning:d:2';
insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines,next_try_at)
values ('d222-r5','left_without_scan','left_without_scan:morning:late:2','Scan',array[2,3,8,4],array['owner'],
  '["DTDC: Qimati2 + Qimati3 + Qimati8 X123456, Qimati4 X123459","Type each number"]',now());
select count(*) = 2 and bool_and(orders = array[3,8,4] and headline = '3 orders left without the fulfilment scan.'
  and lines = '["Qimati3: its parcel changed. Ask the owner.","Qimati8: its parcel changed. Ask the owner.","DTDC: Qimati4 X123459","Type each listed tracking number at the scan in Dispatch."]'
  and next_try_at is not null and resolved_at is null) as former_riders
  from public.flow_alerts where shop_domain = 'd222-r5' and key in ('left_without_scan:morning:d:3','left_without_scan:morning:late:2');
with late as (
  insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines)
  values ('d222-r5','left_without_scan','left_without_scan:morning:late:8','Scan',array[3],array['owner'],'["DTDC: Qimati3 X123456"]') returning lines
) select count(*) = 1 and bool_and(lines = '["Qimati3: its parcel changed. Ask the owner."]') as no_scan from late;
select count(*) = 1 and bool_and(orders = array[4] and headline = 'Qimati4 is fulfilled but still here.' and resolved_at is null)
  as mixed_handover from public.flow_alerts where shop_domain = 'd222-r5' and kind = 'fulfilled_still_here';
select count(*) = 2 and bool_and(case when kind = 'left_without_scan' then lines = '["Qimati3: its parcel changed. Ask the owner."]'
  else lines::text not like '%Fulfil Qimati%' end) as safer_words
  from public.flow_alerts where shop_domain = 'd222-r5' and key in ('picked_up_while_cancelling:DTDC:7:not_sent','left_without_scan:auto:3:X123456:failed');
select count(*) = 1 and bool_and(resolved_at is null and lines = '["Check the mismatch"]') as mismatch_kept
  from public.flow_alerts where shop_domain = 'd222-r5' and kind = 'mismatch';
with late as (
  insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines)
  values ('d222-r5','still_in_office','still_in_office:7','Send',array[7],array['owner'],'[]'),
    ('d222-r5','still_in_office','still_in_office:3','Send',array[3],array['owner'],'["Number: DTDC X123456","Send it"]'),
    ('d222-r5','fulfilled_still_here','fulfilled_still_here:morning:d:1','Hand over',array[1,5],array['owner'],'[]'),
    ('d222-r5','left_without_scan','left_without_scan:morning:d:6','Scan',array[6,4],array['owner'],'["DTDC: Qimati6 X123456, Qimati4 X123459"]')
  returning orders,lines
) select count(*) = 2 and bool_and((orders = array[4] and lines->>0 = 'DTDC: Qimati4 X123459')
  or (orders = array[3] and lines = '["Qimati3: its parcel changed. Ask the owner."]')) as late_mixed_only from late;
with stale as (update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number = 6
  and strip->'ownerCancel' is null returning id) select count(*) = 0 as stale_settlement from stale;
with stale as (update public.slip_prints set address_key = 'stale' where shop_domain = 'd222-r5' and order_number = 6
  and strip->'ownerCancel' is null returning id) select count(*) = 0 as stale_print from stale;
-- The newer order was only context. Do not silence the older order's manual fulfilment.
with late as (
  insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines)
  values ('d222-r5','left_without_scan','left_without_scan:4','Qimati4 left',array[4,2],array['owner'],
    '["While clubbing Qimati2","Fulfil it by hand in Dispatch"]') returning orders,lines
) select count(*) = 1 and bool_and(orders = array[4] and lines = '["Fulfil it by hand in Dispatch"]') as older_only from late;
delete from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(order_number = 2 and members = array[2,1,5,6,7]) as one_cancel
  from public.number_cancels where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(e.actor = 'agent' and e.created_at = c.created_at and
  e.detail = jsonb_build_object('order',2,'courier','DTDC','number','X123456','reason','owner','members',c.members)) as requested_once
from public.events e join public.number_cancels c on c.id = e.entity_id
where c.shop_domain = 'd222-r5' and e.event = 'cancel.requested';
select count(*) = 5 and count(distinct strip->'ownerCancel'->>'at') = 1
  and bool_and(strip->'ownerMembers' = '[2,1,5,6,7]' and strip->'ownerCancel' @> '{"number":"X123456","note":"Pickup"}'
    and case when order_number = 2 then not (strip->'ownerCancel' ? 'parcel') and strip->'tracking'->>'number' = ''
      and strip->'tracking'->'cancelled' ? 'X123456' else strip->'ownerCancel'->>'parcel' = '2' end) as all_stopped
  from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
select strip = '{"tracking":{"number":"X123458"}}' as own_booking_untouched
  from public.slip_prints where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking('d222-r5',gen_random_uuid(),gen_random_uuid(),now(),order_id,null,'D123456','DTDC','{}',array[order_id])
  = 'stop:2:4:Pickup' as each_hand_refused from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
-- A later join cannot make a stopped order host another parcel.
do $$
begin
  perform public.flow_owner_patch('d222-r5','gid://shopify/Order/4','{"parcelOf":2}',null);
  raise exception 'unexpected join';
exception when raise_exception then
  if sqlerrm <> 'Owner cancelled this booking' then raise; end if;
end $$;
select not (strip ? 'parcelOf') as no_join from public.slip_prints where shop_domain = 'd222-r5' and order_number = 4;
-- Preserve both historical ride shapes. Listing alone never creates a ride.
select count(*) = 2 as rides_preserved from public.slip_prints where shop_domain = 'd222-r5'
  and ((order_number = 1 and strip->'ridesOn' = '{"order":2,"number":"X111111"}')
    or (order_number = 5 and strip->'ridesOn' = '{"order":9,"number":"X123456"}'));
select count(*) = 2 as listings_unchanged from public.slip_prints where shop_domain = 'd222-r5'
  and order_number in (6,7) and not (strip ? 'ridesOn');
select count(*) = 0 as no_pages from public.slip_pages where shop_domain = 'd222-r5';
select public.flow_claim_tracking('d222-r5',gen_random_uuid(),gen_random_uuid(),now(),
  'gid://shopify/Order/2','gid://shopify/Order/2','X123456','DTDC','{}',array['gid://shopify/Order/2'])
  = 'label:2:4:Pickup' as cancelled_label;
-- Courier settlement does not end the stop. Recover past midnight even if the carrier has left.
update public.number_cancels set state = 'done', done_at = now(),
  created_at = (current_date - 1 + time '16:31') at time zone 'Asia/Kolkata' where shop_domain = 'd222-r5';
update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number = 2;
select count(*) = 1 and bool_and(number = 'X123456' and order_number = 2 and not picked_up) as recover_after_carrier
  from public.flow_missing_owner_alerts('d222-r5');
insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123456','Stop active',array[2],array['team'],now());
-- Pickup after a queued alert changes its retry and every roster shape, including the settled carrier.
savepoint pickup;
insert into public.order_flow_state(shop_domain,key,value) values ('d222-r5','tracked:picked','{"parcels":["5:X123456"]}');
select count(*) = 1 and bool_and(owner_pickup) as rider_only from public.number_cancels where shop_domain = 'd222-r5';
rollback to pickup;
update public.number_cancels set state = 'picked_up' where shop_domain = 'd222-r5';
select count(*) = 5 and bool_and(strip->'ownerCancel' @> '{"pickedUp":true}') as whole_box_pickup
  from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
select count(*) = 1 and bool_and(headline =
  'Qimati2: DTDC shows this parcel picked up. It may already be with DTDC. Do not hand it over again: ask the owner.'
  and lines = '[]' and next_try_at is not null) as retry_words from public.flow_alerts where shop_domain = 'd222-r5';
select public.flow_claim_tracking(shop_domain,gen_random_uuid(),gen_random_uuid(),now(),order_id,order_id,
  'X123456','DTDC','{}',array[order_id]) = 'pickup:2:4:Pickup' as pickup_refusal
  from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
rollback to pickup;
update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number in (1,5,6);
select count(*) = 1 and bool_and(resolved_at is null and next_try_at is not null) as one_left
  from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 0 as no_duplicate from public.flow_missing_owner_alerts('d222-r5');
-- The watcher drops waiting pages as cancelled, then uses the ordinary settled_at write.
update public.slip_prints set settled_at = now() where shop_domain = 'd222-r5' and order_number = 7;
select count(*) = 0 as no_watcher_revisit from public.slip_prints
  where shop_domain = 'd222-r5' and settled_at is null and strip ? 'ownerCancel';
select public.flow_claim_tracking('d222-r5',gen_random_uuid(),gen_random_uuid(),now(),
  'gid://shopify/Order/7','gid://shopify/Order/2','X123456','DTDC','{}',array['gid://shopify/Order/7'])
  = 'label:2:4:Pickup' as still_refused_after_cancellation;
select count(*) = 1 and bool_and(resolution = 'resolved' and resolved_at is not null and next_try_at is null) as retired
  from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(e.actor = a.resolved_by and e.detail->>'key' = a.key) as retirement_event
  from public.events e join public.flow_alerts a on a.id = e.entity_id
  where a.shop_domain = 'd222-r5' and e.event = 'flow.alert_resolved';
select count(*) = 5 as permanent_stop from public.slip_prints
  where shop_domain = 'd222-r5' and strip->'ownerCancel'->>'number' = 'X123456';
delete from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 0 as no_late_recovery from public.flow_missing_owner_alerts('d222-r5');
with stale as (
  insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
  values ('d222-r5','owner_cancel_late','owner_cancel_late:X123456','Stop active',array[2],array['team'],now())
  returning id
) select count(*) = 0 as no_stale_alert from stale;
rollback to club;
-- An early snapshot can also miss a stop made before cutoff.
insert into public.hold_lists (shop_domain,day,rows,made_by)
values ('d222-r5',current_date,'[{"section":"window","orderName":"Qimati1"}]','test');
savepoint early;
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as queued;
update public.number_cancels set created_at = (current_date + time '10:00') at time zone 'Asia/Kolkata'
  where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(number = 'X123458') as missed_snapshot from public.flow_missing_owner_alerts('d222-r5');
update public.hold_lists set rows = rows || '[{"section":"owner","number":"X123458"}]'::jsonb where shop_domain = 'd222-r5';
select count(*) = 0 as already_listed from public.flow_missing_owner_alerts('d222-r5');
insert into public.order_flow_state (shop_domain,key,value)
values ('d222-r5','tracked:picked','{"parcels":["3:X111111","4:X123458"]}');
select count(*) = 0 as unrelated_pickup from public.flow_missing_owner_alerts('d222-r5');
savepoint morning;
update public.order_flow_state set value = '{"parcels":["3:X123458"]}' where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(picked_up) as early_pickup from public.flow_missing_owner_alerts('d222-r5');
delete from public.order_flow_state where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(picked_up) as remembered from public.flow_missing_owner_alerts('d222-r5');
rollback to morning;
insert into public.events (entity_type,entity_id,event,detail,actor)
  select 'number_cancel',id,'cancel.left','{}','loupe' from public.number_cancels where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(picked_up) as pickup_during_cancel from public.flow_missing_owner_alerts('d222-r5');
with stale as (
  insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
  values ('d222-r5','owner_cancel_late','owner_cancel_late:X123458','Old words',array[3],array['team'],now())
  returning headline
) select count(*) = 1 and bool_and(headline = public.flow_pickup_words(3)) as pickup_before_insert from stale;
rollback to morning;
update public.number_cancels set owner_pickup = true, state = 'due' where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(picked_up) as refused_before_retry from public.flow_missing_owner_alerts('d222-r5');
rollback to early;
insert into public.order_flow_state (shop_domain,key,value)
values ('d222-r5','tracked:picked','{"parcels":["3:X123458"]}');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as stop_after_pickup;
select count(*) = 1 and bool_and(strip->'ownerCancel' @> '{"pickedUp":true}') as prior_pickup
  from public.slip_prints where shop_domain = 'd222-r5' and order_number = 3;
rollback to early;

-- D217 proof on either side of a stop. The latest booking of this X wins.
insert into public.slip_pages(shop_domain,order_id,order_number,kind,state,booked_number,printed_at,created_by)
select 'd222-r5','gid://shopify/Order/3',3,'slip','printed','X123458',t::timestamptz,'test'
from (values ('2026-12-06 05:00Z'),('2026-12-07 05:00Z')) dates(t);
savepoint proof;
insert into public.order_flow_state(shop_domain,key,value) values ('d222-r5','auto:last',
  '{"mode":"shadow","numbers":{"X123458":{"decision":"would_fulfil","courier":"DTDC","orders":[3],"booked":"2026-12-07T05:00:00.000Z","proof":{"by":"pickup_completed","at":"2026-12-07T11:54:00.000Z"}}}}');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as after_shadow;
with first_team as (
  insert into public.flow_alerts(shop_domain,kind,key,orders,channels,headline)
  values ('d222-r5','owner_cancel_late','owner_cancel_late:X123458',array[3],array['team'],'Take it out of the packed stack.') returning headline
) select count(*) = 1 and bool_and(headline = public.flow_pickup_words(3)) as shadow_first_team from first_team;
rollback to proof;
insert into public.events(entity_type,event,actor,detail) values ('order_flow','auto.fulfilled','courier scan',
  '{"number":"X123458","courier":"DTDC","orders":[{"order":"Qimati3","tone":"green"}],"proof":{"by":"booked_at_hub","at":"2026-12-07T12:00:00.000Z"}}');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as after_live;
select count(*) = 1 and bool_and(owner_pickup) as live_event_only from public.number_cancels where shop_domain = 'd222-r5';
rollback to proof;
insert into public.events(entity_type,event,actor,detail)
select 'order_flow','auto.skipped','courier scan', '{"shop_domain":"d222-r5","number":"X123458","courier":"DTDC","orders":[3],"proof":{"by":"pickup_completed","at":"2026-12-07T11:54:00.000Z"}}'::jsonb || patch::jsonb
from (values ('{"reason":"early_proof"}'),('{"orders":[4]}'),('{"number":"X123459"}'),('{"shop_domain":"other"}'),('{"courier":"Delhivery"}'),
  ('{"proof":{"by":"pickup_completed","at":"2026-02-31T12:00:00.000Z"}}'),('{"proof":{"by":"pickup_completed","at":"2026-12-06T11:54:00.000Z"}}'),('{"proof":{"by":"pickup_awaited","at":"2026-12-07T11:54:00.000Z"}}')) bad(patch);
insert into public.order_flow_state(shop_domain,key,value) values ('d222-r5','auto:last',
  '{"mode":"shadow","numbers":{"X123458":{"decision":"would_fulfil","courier":"DTDC","orders":[3],"booked":"2026-12-06T05:00:00.000Z","proof":{"by":"pickup_completed","at":"2026-12-07T11:54:00.000Z"}}}}');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup') = 'requested' as before_proof;
select count(*) = 1 and bool_and(not owner_pickup) as rejects_unrelated from public.number_cancels where shop_domain = 'd222-r5';
insert into public.flow_alerts(shop_domain,kind,key,orders,channels,headline,tries,sent,sent_at)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123458',array[3],array['team'],'Take it out of the packed stack.',1,'{"team":{"state":"sent"}}',now());
savepoint late_proof;
update public.flow_alerts set resolution = 'resolved',resolved_at = now(),resolved_by = 'test' where shop_domain = 'd222-r5';
update public.order_flow_state set value = jsonb_set(value,'{numbers,X123458,booked}','"2026-12-07T05:00:00.000Z"') where shop_domain = 'd222-r5' and key = 'auto:last';
select count(*) = 1 and bool_and(resolved_at is null and next_try_at is not null and headline = public.flow_pickup_words(3)) as later_snapshot_corrects
  from public.flow_alerts where shop_domain = 'd222-r5';
rollback to late_proof;
insert into public.events(entity_type,event,actor,detail) values ('order_flow','auto.skipped','courier scan',
  '{"shop_domain":"d222-r5","mode":"shadow","number":"X123458","courier":"DTDC","orders":[3],"reason":"stop","proof":{"order":3,"booked":"2026-12-07T05:00:00.000Z","by":"pickup_completed","at":"2026-12-07T11:54:00.000Z"}}');
select count(*) = 1 and bool_and(headline = public.flow_pickup_words(3) and tries = 0 and sent = '{}' and next_try_at is not null and sent_at is null)
  as correction_due from public.flow_alerts where shop_domain = 'd222-r5';
update public.flow_alerts set tries = 1,sent = '{"team":{"state":"sent"}}',sent_at = now(),next_try_at = null where shop_domain = 'd222-r5';
update public.order_flow_state set value = jsonb_set(value,'{numbers,X123458,booked}','"2026-12-07T05:00:00.000Z"') where shop_domain = 'd222-r5' and key = 'auto:last';
select count(*) = 1 and bool_and(next_try_at is null and sent_at is not null) as no_second_correction from public.flow_alerts where shop_domain = 'd222-r5';
rollback to early;

-- A failed owner read can be stored and retried without replacing an ordinary row.
savepoint unread;
update public.hold_lists set owner_unread = true where shop_domain = 'd222-r5' and day = current_date;
update public.hold_lists set warning_printed_at = now() where shop_domain = 'd222-r5' and day = current_date and warning_printed_at is null;
with second as (update public.hold_lists set warning_printed_at = now() where shop_domain = 'd222-r5'
  and day = current_date and warning_printed_at is null returning id)
select count(*) = 0 as one_warning from second;
update public.hold_lists set owner_unread = false, rows = rows || '[{"section":"owner","number":"X123459"}]'::jsonb
  where shop_domain = 'd222-r5' and day = current_date and owner_unread;
select not owner_unread and jsonb_array_length(rows) = 2 and printed_at is null and auto_printed_at is null as retryable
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
select count(*) = 1 and bool_and(e.detail->'members' = '[4]') as reconciled_request
from public.events e join public.number_cancels c on c.id = e.entity_id where c.shop_domain = 'd222-r5'
  and c.order_number = 4 and e.actor = 'agent' and e.event = 'cancel.requested';
select count(*) = 1 and bool_and(e.detail->'outcomes' =
  '{"00000000-0000-0000-0000-000000000001":"unfulfilled","00000000-0000-0000-0000-000000000002":"fulfilled"}'::jsonb) as audited
from public.events e join public.number_cancels c on c.id = e.entity_id where c.shop_domain = 'd222-r5'
  and c.order_number = 4 and e.actor = 'agent' and e.event = 'cancel.attempts_reconciled';
select count(*) = 1 and bool_and(status = 'failed') as interrupted_closed from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
rollback to attempts;
-- B1. A's stale list must never authorize B, even with a stale classification at claim.
savepoint b1;
update public.slip_prints set strip = strip || '{"with":[{"number":3}]}' where shop_domain = 'd222-r5' and order_number = 4;
with parcel as (
  insert into public.dispatch_parcels (shop_domain,tracking_number,carrier,staged_by)
  values ('d222-r5','X123459','DTDC','test') returning id
)
insert into public.dispatch_parcel_orders (parcel_id,shop_domain,order_id,order_name)
select id,'d222-r5','gid://shopify/Order/4','Qimati4' from parcel;
-- No booking history and no waiting page. A concurrent move or a removed ride cannot authorize a stale claim.
savepoint moved;
update public.slip_prints set strip = strip || '{"with":[{"number":6}]}' where shop_domain = 'd222-r5' and order_number = 4;
update public.slip_prints set strip = '{"ridesOn":{"order":2,"number":"X123456"}}'
  where shop_domain = 'd222-r5' and order_number = 6;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as ride_elsewhere from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,null,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as hand_ride_elsewhere from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_prints set strip = strip - 'ridesOn' - 'with' where shop_domain = 'd222-r5' and order_number in (4,6);
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as removed_ride from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select count(*) = 0 as no_moved_send from public.dispatch_send_attempts where shop_domain = 'd222-r5';
rollback to moved;
-- Ordinary address cancellation. The page and the number history each exclude a stale listing.
update public.slip_prints set strip = '{"tracking":{"number":"","cancelled":["X123458"]}}'
  where shop_domain = 'd222-r5' and order_number = 3;
insert into public.slip_pages (shop_domain,order_id,order_number,kind,created_by)
values ('d222-r5','gid://shopify/Order/3',3,'address','test');
savepoint waiting;
select array_agg(order_number) = array[4] as separate_while_queued from public.flow_owner_unit('d222-r5','X123459');
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as queued from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_pages set state = 'dropped' where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as history_alone from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_prints set strip = jsonb_set(strip,'{tracking,number}','"X123499"') where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as rebooked from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123499','owner','agent','Pickup') = 'requested' as separate_stop;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'stop:3:0:Pickup' as active_stop from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
rollback to waiting;
update public.slip_prints set strip = '{}' where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as page_alone from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select count(*) = 0 as no_stale_send from public.dispatch_send_attempts where shop_domain = 'd222-r5';
update public.slip_prints set strip = '{"ridesOn":{"order":4,"number":"X123459"},"tracking":{"cancelled":["X123499"]}}'
  where shop_domain = 'd222-r5' and order_number = 3;
select array_agg(order_number order by carrying desc) = array[4,3] as joined_by_ride from public.flow_owner_unit('d222-r5','X123459');
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'claimed' as real_ride from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
rollback to b1;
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
/*
Two sessions, READ COMMITTED, separate disposable test copy. Run the labelled parts in order.
begin; -- A1 (commit only this synthetic setup, then hold the move open)
with batch as (insert into public.slip_batches (shop_domain,printed_by) values ('d222-lock','test') returning id)
insert into public.slip_prints (batch_id,shop_domain,order_id,order_name,order_number,mark,strip)
select batch.id,'d222-lock','gid://shopify/Order/' || n,'Qimati' || n,n,'PACK',s::jsonb from batch cross join (values
  (1,'{"tracking":{"number":"X123456"},"with":[{"number":2}]}'),
  (2,'{"ridesOn":{"order":1,"number":"X123456"}}'), (3,'{"tracking":{"number":"X123457"}}')
) slips(n,s);
with parcel as (insert into public.dispatch_parcels (shop_domain,tracking_number,carrier,staged_by)
  values ('d222-lock','X123456','DTDC','test') returning id)
insert into public.dispatch_parcel_orders (parcel_id,shop_domain,order_id,order_name)
select id,'d222-lock','gid://shopify/Order/1','Qimati1' from parcel;
commit; begin;
update public.slip_prints set strip = '{"ridesOn":{"order":3,"number":"X123457"}}' where shop_domain = 'd222-lock' and order_number = 2;
begin isolation level read committed; set local role service_role; -- B1 (must wait for A2)
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123456','DTDC','{}',
  array[order_id,'gid://shopify/Order/2']) = 'blocked' as moved_under_lock
from public.dispatch_parcel_orders where shop_domain = 'd222-lock';
commit; -- A2
B2 (expect t for all three checks)
select count(*) = 1 and bool_and(status = 'staged') as unchanged from public.dispatch_parcel_orders where shop_domain = 'd222-lock';
select count(*) = 0 as no_attempt from public.dispatch_send_attempts where shop_domain = 'd222-lock';
rollback;
begin; -- A3 (after the move, only order 1 remains on X123456)
select public.flow_request_cancel('d222-lock','gid://shopify/Order/1',1,'DTDC','X123456','owner','agent','Pickup') = 'requested' as stopped;
commit;
begin isolation level read committed; set local role service_role; -- B3 (the worker reads before outside fulfilment)
select strip->'ownerCancel'->>'number' = 'X123456' as saw_stop from public.slip_prints where shop_domain = 'd222-lock' and order_number = 1;
begin; -- A4 (leave open)
update public.slip_prints set settled_at = now() where shop_domain = 'd222-lock' and order_number = 1;
B4 (waits for A5, then prints t)
with stale as (insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
  values ('d222-lock','owner_cancel_late','owner_cancel_late:X123456','Stop active',array[1],array['team'],now())
  returning id) select count(*) = 0 as no_stale_alert from stale;
commit; -- A5
rollback; -- B5
begin; -- A6 (leave the new stop open while morning records pickup)
select public.flow_request_cancel('d222-lock','gid://shopify/Order/3',3,'DTDC','X123457','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/3":3,"gid://shopify/Order/2":2}') = 'requested' as stopped_during_morning;
begin isolation level read committed; set local role service_role; -- B6 (waits for A7)
insert into public.order_flow_state (shop_domain,key,value) values ('d222-lock','tracked:picked','{"parcels":["2:X123457"]}');
commit; -- A7
B7
select count(*) = 2 and bool_and(strip->'ownerCancel' @> '{"pickedUp":true}') as evidence_seen
  from public.slip_prints where shop_domain = 'd222-lock' and order_number in (2,3);
rollback;
Round 15. Repeat A1–B7 on fresh copies, replacing B6's insert with each statement below in turn.
The stop holds shared :tracked:picked before slips. The evidence writer takes it exclusively before cancel, slips and alert.
Reverse each race too. Run B6 first, start A6 (waits), commit B, then run only the B7 SELECT in A and commit A.
insert into public.order_flow_state(shop_domain,key,value)
select 'd222-lock','auto:last',jsonb_build_object('mode','shadow','numbers',jsonb_build_object('X123457',jsonb_build_object(
  'decision','would_fulfil','orders',array[2,3],'courier','DTDC','booked',to_char(printed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'proof',jsonb_build_object('by','pickup_completed','at',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))))
from public.slip_prints where shop_domain = 'd222-lock' and order_number = 3;
insert into public.events(entity_type,event,actor,detail) values ('order_flow','auto.skipped','courier scan',jsonb_build_object(
  'shop_domain','d222-lock','number','X123457','courier','DTDC','orders',array[2,3],'reason','stop',
  'proof',jsonb_build_object('by','booked_at_hub','at',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))));
Round 13, fresh disposable setup A1 through B2. Use READ COMMITTED, service_role.
begin; -- C1 in A, leave open (insertion takes the shared shop dispatch-alerts lock)
insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,next_try_at)
values ('d222-lock','still_in_office','still_in_office:1','Send it',array[1],array['owner'],now());
begin; -- C2 in B, waits for A to commit C1 (slips, pages, attempts, exclusive dispatch-alerts, alert rows)
select public.flow_request_cancel('d222-lock','gid://shopify/Order/1',1,'DTDC','X123456','owner','agent','Pickup') = 'requested' as stopped;
commit; -- C3 in A
C4 in B, expect t, then leave open
select count(*) = 1 and bool_and(resolved_at is not null and next_try_at is null) as retired from public.flow_alerts where shop_domain = 'd222-lock';
begin; -- C5 in A, waits for B to commit C4
with late as (insert into public.flow_alerts(shop_domain,kind,key,headline,orders,channels,lines)
  values ('d222-lock','left_without_scan','left_without_scan:morning:d:1','Scan',array[1,3],array['owner'],
    '["DTDC: Qimati1 X123456, Qimati3 X123457"]') returning orders,lines
) select count(*) = 1 and bool_and(orders = array[3] and lines->>0 = 'DTDC: Qimati3 X123457') as filtered from late;
commit; -- C6 in B
rollback; -- C7 in A
begin; -- C8 in B, run A6 and leave it open. Then in A, simulate a print worker and watcher holding stale reads.
with stale as (update public.slip_prints set address_key = 'old', progress = 'marked'
    where shop_domain = 'd222-lock' and order_number = 2 and strip->'ownerCancel' is null returning id
) select count(*) = 0 as print_refused from stale;
-- A waits for B to commit, then prints t.
with stale as (update public.slip_prints set settled_at = now()
    where shop_domain = 'd222-lock' and order_number = 3 and strip->'ownerCancel' is null returning id
) select count(*) = 0 as settlement_refused from stale;
rollback;
begin; -- C9 after C8, in A
insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
values ('d222-lock','owner_cancel_late','owner_cancel_late:X123457','Stop active',array[3],array['team'],now());
commit; begin;
update public.slip_prints set settled_at = now() where shop_domain = 'd222-lock' and order_number = 2;
begin; -- C10 in B, waits for A to commit
update public.slip_prints set settled_at = now() where shop_domain = 'd222-lock' and order_number = 3;
commit; -- C11 in A
C12 in B
select count(*) = 1 and bool_and(resolved_at is not null and next_try_at is null) as settled
  from public.flow_alerts where shop_domain = 'd222-lock' and key = 'owner_cancel_late:X123457';
select count(*) = 0 as no_recovery from public.flow_missing_owner_alerts('d222-lock') where number = 'X123457';
rollback;
Discard this copy. Reverse B6 and A6 for morning as for automatic proof above.
For B4 before A4 use count(*) = 1 as inserted, commit B, then check the alert is resolved after A5.
*/
