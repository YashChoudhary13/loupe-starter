-- Order QC could not be completed on a long order (owner, 30 Nov 2026, Qimati9239: 52 units). The screen builds
-- its "Needs attention" list from the events this view returns, and the view returned only the last 40. An extra
-- scanned earlier than that was no longer listed, so it could not be ticked removed, while `complete` still
-- (rightly) counts every extra of the checklist. Now every extra or wrong scan of the current checklist, and
-- every removed tick, is returned whatever its age, beside the 40 most recent events. Nothing else changes:
-- same signature, same fields, same order, same grants; qc_command is untouched.
create or replace function public.qc_view(p_session_id uuid, p_generation integer) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id',x.id,'action',x.action,'outcome',x.outcome,'message',x.message,'code',x.code,'line_id',x.line_id,
        'variant_id',x.variant_id,'actor_id',x.actor_id,'actor_name',x.actor_name,'created_at',x.created_at,'generation',x.generation,'undo_of',x.undo_of)
        order by x.created_at desc, x.id desc)
      from (
        select * from public.qc_events e where e.session_id=p_session_id and (
          e.id in (select r.id from public.qc_events r where r.session_id=p_session_id order by r.created_at desc, r.id desc limit 40)
          or (e.generation=p_generation and (e.outcome in ('extra','wrong') or (e.action='clear_extra' and e.outcome='removed')))
        )
      ) x
    ), '[]'::jsonb),
    'shortages', coalesce((
      select jsonb_agg(jsonb_build_object('id',x.id,'ref',x.ref,'session_id',x.session_id,'event_id',x.event_id,'order_id',x.order_id,'order_name',x.order_name,
        'generation',x.generation,'line_id',x.line_id,'variant_id',x.variant_id,'sku',x.sku,'title',x.title,'variant_title',x.variant_title,'quantity',x.quantity,
        'reason',x.reason,'reported_by',x.reported_by,'reported_at',x.reported_at,'resolved_at',x.resolved_at,'resolved_by',x.resolved_by,'resolution',x.resolution,'resolution_note',x.resolution_note)
        order by x.ref)
      from public.qc_shortages x where x.session_id=p_session_id and x.generation=p_generation and x.resolved_at is null
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.qc_view(uuid,integer) from public, anon, authenticated;
grant execute on function public.qc_view(uuid,integer) to service_role;
