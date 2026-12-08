-- Exact-order FIRST printing. Keep slip_claim_due unchanged for bulk/older releases.
-- Filter before row locks and UPDATE: an exact request never claims another order's due page.
create function public.slip_claim_one(p_shop text, p_token uuid, p_order_id text)
returns setof public.slip_pages
language sql volatile security invoker set search_path = public, pg_temp
as $$
  update public.slip_pages p
     set state = 'working', claim_token = p_token, claimed_at = now(), tries = p.tries + 1,
         takeovers = p.takeovers + (p.state = 'working')::integer
   where p.shop_domain = p_shop and p.order_id = p_order_id and p.kind = 'slip'
     and p.id in (
       select d.id from public.slip_pages d
        where d.shop_domain = p_shop and d.order_id = p_order_id and d.kind = 'slip'
          and (d.state = 'queued'
            or (d.state = 'red' and d.next_try_at <= now() and d.red_since > now() - interval '2 days')
            or (d.state = 'working' and d.claimed_at < now() - interval '5 minutes' and d.takeovers < 20))
          and not exists (select 1 from public.slip_pages other
            where other.shop_domain = p_shop and other.order_id = p_order_id
              and (other.state = 'printed' or (other.kind <> 'slip' and other.state in ('queued', 'red', 'working', 'question'))))
        order by d.created_at limit 1 for update skip locked)
  returning p.*;
$$;
revoke all on function public.slip_claim_one(text, uuid, text) from public, anon, authenticated;
grant execute on function public.slip_claim_one(text, uuid, text) to service_role;
