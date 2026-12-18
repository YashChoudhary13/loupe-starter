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

create function pg_temp.facts(variadic members integer[]) returns jsonb language sql as $$
  select jsonb_object_agg('gid://shopify/Order/' || n,
    '{"address":"same","open":true,"unfulfilled":true,"paid":true,"held":false,"holds":[]}'::jsonb)
    from unnest(members) n;
$$;
with batch as (
  insert into public.slip_batches (shop_domain, printed_by) values ('d222-r5', 'test') returning id
)
insert into public.slip_prints (batch_id, shop_domain, order_id, order_name, order_number, mark, strip)
select batch.id, 'd222-r5', 'gid://shopify/Order/' || n, 'Qimati' || n, n, 'PACK', s::jsonb
from batch cross join (values
  (1, '{"ridesOn":{"order":2,"number":"X111111"}}'),
  (2, '{"tracking":{"number":"X123456"},"with":[{"number":3},{"number":6},{"number":6}],"heldWith":[7]}'),
  (3, '{"tracking":{"number":"X123458"}}'),
  (4, '{"tracking":{"number":"X123459"}}'),
  (5, '{"ridesOn":{"order":9,"number":"X123456"}}'),
  (6, '{}'), (7, '{}')
) slips(n,s);

insert into public.order_flow_state (shop_domain,key,value)
values ('d222-r5','tracked:picked','{"parcels":["2:X123456","3:X111111","4:X123458"]}');

-- Both kinds of reverse link, with and heldWith, but never the separately booked 3.
select array_agg(order_number order by carrying desc, order_number) = array[2,1,5,6,7] as unit
  from public.flow_owner_unit('d222-r5','X123456');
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

-- Use consistent rides for the successful reversal. The lookup above also covers historical links by X alone.
update public.slip_prints set strip = '{"ridesOn":{"order":2,"number":"X123456"}}'
  where shop_domain = 'd222-r5' and order_number in (1,5);

select public.flow_request_cancel('d222-r5','gid://shopify/Order/2',2,'DTDC','X123456','owner','agent','Pickup',
  p_members => '{"gid://shopify/Order/2":2,"gid://shopify/Order/1":1,"gid://shopify/Order/5":5,"gid://shopify/Order/6":6,"gid://shopify/Order/7":7}',
  p_facts => pg_temp.facts(2,1,5,6,7)) = 'requested' as stopped;
select count(*) = 1 and bool_and(order_number = 2 and members = array[2,1,5,6,7]) as one_cancel
  from public.number_cancels where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(e.actor = 'agent' and e.created_at = c.created_at and
  e.detail = jsonb_build_object('order',2,'courier','DTDC','number','X123456','reason','owner','members',c.members)) as requested_once
from public.events e join public.number_cancels c on c.id = e.entity_id
where c.shop_domain = 'd222-r5' and e.event = 'cancel.requested';
select count(*) = 5 and count(distinct strip->'ownerCancel'->>'at') = 1
  and bool_and(strip->'ownerMembers' = '[2,1,5,6,7]' and strip->'ownerCancel' @> '{"number":"X123456","note":"Pickup"}'
    and strip->'ownerCancel'->'facts' = (pg_temp.facts(order_number)->order_id || '{"marked":false,"takenOut":null}'::jsonb)
    and case when order_number = 2 then not (strip->'ownerCancel' ? 'parcel') and strip->'tracking'->>'number' = ''
      and strip->'tracking'->'cancelled' ? 'X123456' else strip->'ownerCancel'->>'parcel' = '2' end) as all_stopped
  from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
select strip = '{"tracking":{"number":"X123458"}}' as own_booking_untouched
  from public.slip_prints where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking('d222-r5',gen_random_uuid(),gen_random_uuid(),now(),order_id,null,'D123456','DTDC','{}',array[order_id])
  = 'stop:2:4:Pickup' as each_hand_refused from public.slip_prints where shop_domain = 'd222-r5' and strip ? 'ownerCancel';
do $$
begin
  perform public.flow_owner_change('d222-r5','gid://shopify/Order/1',1,'X123456','DTDC','test',pg_temp.facts(1),'X123456');
  raise exception 'unexpected rider change';
exception when raise_exception then
  if sqlerrm <> 'The cancellation changed' then raise; end if;
end $$;
-- A later join cannot make a stopped order host another parcel.
do $$
begin
  perform public.flow_owner_patch('d222-r5','gid://shopify/Order/4','{"parcelOf":2}',null);
  raise exception 'unexpected join';
exception when raise_exception then
  if sqlerrm <> 'Owner cancelled this booking' then raise; end if;
end $$;
select not (strip ? 'parcelOf') as no_join from public.slip_prints where shop_domain = 'd222-r5' and order_number = 4;
-- An old list on another carrier is not itself a ride.
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123458','owner','agent','Pickup', p_facts => pg_temp.facts(3)) = 'requested' as queued;
select not public.flow_owner_pickup('d222-r5','gid://shopify/Order/3','X123458') as no_cross_match;

-- Make these two pre-cutoff, independent of the clock of the test run.
update public.number_cancels set created_at = (current_date + time '10:00') at time zone 'Asia/Kolkata'
  where shop_domain = 'd222-r5';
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
      perform public.flow_owner_change('d222-r5','gid://shopify/Order/3',3,'X123458','DTDC','test',pg_temp.facts(3),'X123456');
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
insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123456','Stop active',array[2],array['team'],now());
-- B4–B7, including a fresh edit before the watcher, an already frozen instruction and an in-flight print.
-- Each inner exception rolls back the test edit as well as the rejected change.
do $$
declare t record; facts jsonb; member_id text;
begin
  for t in select * from (values
    (6,'address','address changed'), (2,'address','address changed'), (6,'open','closed in Shopify'),
    (1,'unfulfilled','fulfilled in Shopify'), (1,'held','on hold now'), (1,'paid','not fully paid'),
    (1,'paid now','paid now'), (1,'taken','pieces taken out'), (2,'mark','hold changed'),
    (6,'settled','closed in Shopify'), (5,'ride','the parcel changed'),
    (2,'Speed Post','the courier needs a number by hand'), (2,'Tirupati','the courier needs a number by hand'),
    (2,'International','the courier needs a number by hand'),
    (6,'queued','a page is waiting'), (1,'working','a page is waiting'), (7,'red','a page is waiting'),
    (2,'question','a page is waiting'), (6,'printed','a page is waiting')
  ) as cases(n,change,reason) loop
    facts := pg_temp.facts(2,1,5,6,7);
    member_id := 'gid://shopify/Order/' || t.n;
    begin
      if t.change in ('address','open','unfulfilled','held','paid') then
        facts := jsonb_set(facts,array[member_id,t.change],case t.change when 'address' then '"new"'::jsonb
          when 'held' then 'true'::jsonb else 'false'::jsonb end);
      elsif t.change = 'paid now' then
        update public.slip_prints set strip = jsonb_set(strip,'{ownerCancel,facts,paid}','false')
          where shop_domain = 'd222-r5' and order_id = member_id;
      elsif t.change in ('taken','mark','settled','ride') then
        update public.slip_prints set held_at = case when t.change = 'mark' then now() end,
          settled_at = case when t.change = 'settled' then now() end,
          strip = strip || case t.change when 'taken' then '{"takenOut":{"order":2,"number":"X123456"}}'::jsonb
            when 'ride' then '{"ridesOn":{"order":9,"number":"X123456"}}'::jsonb else '{}'::jsonb end
          where shop_domain = 'd222-r5' and order_number = t.n;
      elsif t.change in ('queued','working','red','question','printed') then
        insert into public.slip_pages (shop_domain,order_id,order_number,kind,state,red_kind,detail,created_by,printed_at)
        values ('d222-r5',member_id,t.n,'address',t.change,case when t.change = 'red' then 'check' end,
          case when t.change = 'printed' then '{"frozen":"X123456"}'::jsonb else '{}'::jsonb end,
          'test',case when t.change = 'printed' then now() end);
      end if;
      perform public.flow_owner_change('d222-r5','gid://shopify/Order/2',2,'X123456',
        case when t.change in ('Speed Post','Tirupati','International') then t.change else 'DTDC' end,'test',facts,'X123456');
      raise exception 'unexpected reversal for %', t.change;
    exception when raise_exception then
      if sqlerrm <> format('Qimati%s: %s',t.n,t.reason) then raise; end if;
    end;
  end loop;
end $$;
select count(*) = 5 as still_stopped from public.slip_prints where shop_domain = 'd222-r5' and strip->'ownerCancel'->>'number' = 'X123456';
select count(*) = 0 as no_reversal from public.events e join public.number_cancels c on c.id = e.entity_id
  where c.shop_domain = 'd222-r5' and e.event = 'cancel.reversed';
select count(*) = 1 and bool_and(next_try_at is not null and resolved_at is null) as retry_intact
  from public.flow_alerts where shop_domain = 'd222-r5';
select count(*) = 0 as no_new_pages from public.slip_pages where shop_domain = 'd222-r5';
select public.flow_owner_change('d222-r5','gid://shopify/Order/2',2,'X123456','DTDC','test',pg_temp.facts(2,1,5,6,7),'X123456') is not null as acknowledged;
select count(*) = 1 and bool_and(order_number = 2 and kind = 'courier' and state = 'queued' and detail = '{"courier":"DTDC"}')
  as just_the_carrier from public.slip_pages where shop_domain = 'd222-r5';
select count(*) = 1 and bool_and(e.actor = 'test' and e.detail->>'kind' = p.kind) as page_audited
  from public.events e join public.slip_pages p on p.id = e.entity_id
  where p.shop_domain = 'd222-r5' and p.state = 'queued' and e.event = 'page.queued';
select count(*) = 2 and bool_and(strip->'ridesOn' = '{"order":2,"number":"X123456","courier":"DTDC"}') as listing_linked
  from public.slip_prints where shop_domain = 'd222-r5' and order_number in (6,7);
savepoint stale_listing;
update public.slip_prints set strip = strip || '{"with":[{"number":6}]}' where shop_domain = 'd222-r5' and order_number = 4;
select array_agg(order_number) = array[4] as other_carrier_excluded from public.flow_owner_unit('d222-r5','X123459');
rollback to stale_listing;
select count(*) = 5 and bool_and(not (strip ?| array['ownerCancel','ownerMembers'])) as cleared_together
  from public.slip_prints where shop_domain = 'd222-r5' and order_number in (2,1,5,6,7);
select strip->'ownerCancel'->>'number' = 'X123458' as separate_stop_remains
  from public.slip_prints where shop_domain = 'd222-r5' and order_number = 3;
select count(*) = 2 as rides_preserved from public.slip_prints where shop_domain = 'd222-r5'
  and order_number in (1,5) and strip->'ridesOn' = '{"order":2,"number":"X123456"}';
select count(*) = 1 and bool_and(e.actor = 'test' and e.detail = jsonb_build_object('number','X123456',
    'members',array[2,1,5,6,7],'courier','DTDC','acknowledged','X123456','page',p.id)) as reversal_event
  from public.events e join public.number_cancels c on c.id = e.entity_id
  join public.slip_pages p on p.shop_domain = c.shop_domain and p.order_id = c.order_id and p.kind = 'courier'
  where c.shop_domain = 'd222-r5' and c.order_number = 2 and e.event = 'cancel.reversed';
select public.flow_owner_change('d222-r5','gid://shopify/Order/3',3,'X123458','DTDC','test',pg_temp.facts(3),'X123458') is not null as unprinted_change;
-- The worker already read the active stop, but reversal won before its insert.
with stale as (
  insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
  values ('d222-r5','owner_cancel_late','owner_cancel_late:X123458','Stop active',array[3],array['team'],now())
  returning id
) select count(*) = 0 as stale_insert_refused from stale;
select count(*) = 1 and bool_and(next_try_at is null and resolved_at is not null and resolution = 'resolved') as retry_retired
from public.flow_alerts where shop_domain = 'd222-r5' and key = 'owner_cancel_late:X123456';
select count(*) = 1 and bool_and(tries = 0 and next_try_at is not null and resolved_at is null and channels = array['team']
  and headline = 'Qimati2: old label X123456 is cancelled; take it off. Follow the current slip and the hold list.') as one_correction
from public.flow_alerts where shop_domain = 'd222-r5' and key = 'owner_cancel_reversed:X123456';
select count(*) = 0 as no_repeat from public.flow_missing_owner_alerts('d222-r5') where correction;
savepoint paper_only;
delete from public.flow_alerts where shop_domain = 'd222-r5' and key like '%:X123456';
select count(*) = 1 and bool_and(number = 'X123456') as paper_alone
from public.flow_missing_owner_alerts('d222-r5') where correction;
rollback to paper_only;

-- No matching printed X. The team may already have received the pull instruction, or it may still be waiting.
savepoint late_stop;
insert into public.hold_lists (shop_domain,day,rows,made_by,printed_at,printed_by)
values ('d222-r5',current_date - 3,'[{"section":"window","orderName":"Qimati1"}]','test',
  (current_date - 3 + time '16:31') at time zone 'Asia/Kolkata','test');
select public.flow_request_cancel('d222-r5','gid://shopify/Order/4',4,'DTDC','X123459','owner','agent','Pickup', p_facts => pg_temp.facts(4)) = 'requested' as late_stop;
update public.number_cancels set state = 'done', cancel_confirmed = true, done_at = now(),
  created_at = (current_date - 3 + time '16:40') at time zone 'Asia/Kolkata'
  where shop_domain = 'd222-r5' and order_number = 4;
insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,sent,sent_at)
values ('d222-r5','owner_cancel_late','owner_cancel_late:X123459','Stop active',array[4],array['team'],'{"team":{"state":"sent"}}',now());
select public.flow_owner_change('d222-r5','gid://shopify/Order/4',4,'X123459','DTDC','test',pg_temp.facts(4)) is not null as confirmed_no_ack;
select count(*) = 1 and bool_and(next_try_at is not null) as delivered_correction
from public.flow_alerts where shop_domain = 'd222-r5' and key = 'owner_cancel_reversed:X123459';
update public.hold_lists set rows = rows || '[{"section":"keep","orderName":"Qimati4"}]'::jsonb
  where shop_domain = 'd222-r5' and day = current_date - 3;
select count(*) = 0 as late_no_repeat from public.flow_missing_owner_alerts('d222-r5') where correction;
-- The route never saved the late alert. Recovery sees an already reversed stop once.
delete from public.flow_alerts where shop_domain = 'd222-r5' and key like '%:X123459';
select count(*) = 1 and bool_and(correction) as recovered_as_correction from public.flow_missing_owner_alerts('d222-r5') where number = 'X123459';
insert into public.flow_alerts (shop_domain,kind,key,headline,channels)
values ('d222-r5','owner_cancel_late','owner_cancel_reversed:X123459','Corrected',array['team']);
select count(*) = 0 as recovered_once from public.flow_missing_owner_alerts('d222-r5') where number = 'X123459';
rollback to late_stop;

-- A failed owner read can be stored and retried without replacing an ordinary row.
savepoint unread;
update public.hold_lists set owner_unread = true where shop_domain = 'd222-r5' and day = current_date;
update public.hold_lists set warning_printed_at = now() where shop_domain = 'd222-r5' and day = current_date and warning_printed_at is null;
with second as (update public.hold_lists set warning_printed_at = now() where shop_domain = 'd222-r5'
  and day = current_date and warning_printed_at is null returning id)
select count(*) = 0 as one_warning from second;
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
  p_facts => pg_temp.facts(4), p_read_at => now(), p_checks => '{"00000000-0000-0000-0000-000000000001":"unfulfilled","00000000-0000-0000-0000-000000000002":"fulfilled","extra":"fulfilled"}') = 'reconciled' as reconciled;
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
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as ride_elsewhere from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,null,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as hand_ride_elsewhere from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_prints set strip = strip - 'ridesOn' - 'with' where shop_domain = 'd222-r5' and order_number in (4,6);
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/6']) = 'blocked' as removed_ride from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select count(*) = 0 as no_moved_send from public.dispatch_send_attempts where shop_domain = 'd222-r5';
rollback to moved;
-- 3 already has the queued replacement from the reversal above.
select array_agg(order_number) = array[4] as separate_while_queued from public.flow_owner_unit('d222-r5','X123459');
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as queued from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_pages set state = 'dropped' where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as history_alone from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
update public.slip_prints set strip = jsonb_set(strip,'{tracking,number}','"X123499"') where shop_domain = 'd222-r5' and order_number = 3;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'blocked' as rebooked from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select public.flow_request_cancel('d222-r5','gid://shopify/Order/3',3,'DTDC','X123499','owner','agent','Pickup', p_facts => pg_temp.facts(3)) = 'requested' as stopped_again;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123459','DTDC','{}',
  array[order_id,'gid://shopify/Order/3']) = 'stop:3:0:Pickup' as active_stop from public.dispatch_parcel_orders where shop_domain = 'd222-r5';
select public.flow_owner_change('d222-r5','gid://shopify/Order/3',3,'X123499','DTDC','test',pg_temp.facts(3),'X123499') is not null as reversed_again;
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
A1 (commit only this synthetic setup, then hold the move open)
begin;
with batch as (
  insert into public.slip_batches (shop_domain,printed_by) values ('d222-lock','test') returning id
)
insert into public.slip_prints (batch_id,shop_domain,order_id,order_name,order_number,mark,strip)
select batch.id,'d222-lock','gid://shopify/Order/' || n,'Qimati' || n,n,'PACK',s::jsonb from batch cross join (values
  (1,'{"tracking":{"number":"X123456"},"with":[{"number":2}]}'),
  (2,'{"ridesOn":{"order":1,"number":"X123456"}}'), (3,'{"tracking":{"number":"X123457"}}')
) slips(n,s);
with parcel as (
  insert into public.dispatch_parcels (shop_domain,tracking_number,carrier,staged_by)
  values ('d222-lock','X123456','DTDC','test') returning id
)
insert into public.dispatch_parcel_orders (parcel_id,shop_domain,order_id,order_name)
select id,'d222-lock','gid://shopify/Order/1','Qimati1' from parcel;
commit;
begin;
update public.slip_prints set strip = '{"ridesOn":{"order":3,"number":"X123457"}}'
  where shop_domain = 'd222-lock' and order_number = 2;

B1 (must wait for A2)
begin isolation level read committed;
set local role service_role;
select public.flow_claim_tracking(shop_domain,id,gen_random_uuid(),now(),order_id,order_id,'X123456','DTDC','{}',
  array[order_id,'gid://shopify/Order/2']) = 'blocked' as moved_under_lock
from public.dispatch_parcel_orders where shop_domain = 'd222-lock';

A2
commit;

B2 (expect t for all three checks)
select count(*) = 1 and bool_and(status = 'staged') as unchanged from public.dispatch_parcel_orders where shop_domain = 'd222-lock';
select count(*) = 0 as no_attempt from public.dispatch_send_attempts where shop_domain = 'd222-lock';
rollback;

A3 (after the move, only order 1 remains on X123456)
begin;
select public.flow_request_cancel('d222-lock','gid://shopify/Order/1',1,'DTDC','X123456','owner','agent','Pickup',
  p_facts => '{"gid://shopify/Order/1":{"address":"same","open":true,"unfulfilled":true,"paid":true,"held":false,"holds":[]}}') = 'requested' as stopped;
commit;

B3 (the worker reads before reversal)
begin isolation level read committed;
set local role service_role;
select strip->'ownerCancel'->>'number' = 'X123456' as saw_stop from public.slip_prints where shop_domain = 'd222-lock' and order_number = 1;

A4 (leave open)
begin;
select public.flow_owner_change('d222-lock','gid://shopify/Order/1',1,'X123456','Delhivery','test',
  '{"gid://shopify/Order/1":{"address":"same","open":true,"unfulfilled":true,"paid":true,"held":false,"holds":[]}}','X123456') is not null as reversed;

B4 (waits for A5, then prints t)
with stale as (
  insert into public.flow_alerts (shop_domain,kind,key,headline,orders,channels,next_try_at)
  values ('d222-lock','owner_cancel_late','owner_cancel_late:X123456','Stop active',array[1],array['team'],now())
  returning id
) select count(*) = 0 as no_stale_alert from stale;

A5
commit;

B5 (discard the disposable copy after this)
rollback;
*/
