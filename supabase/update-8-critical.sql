-- =====================================================================
-- Update 8: Critical products
--   * Each product can be marked "critical" from the Stock entry screen.
--   * Dashboard shows a "Critical products" card, and the low-stock card
--     shows how many critical products are low.
-- Run ONCE in Supabase -> SQL Editor. Safe to run again. Existing data is
-- not touched (every product starts as not critical).
-- =====================================================================

alter table public.items add column if not exists critical boolean not null default false;

-- Stock balance with the critical flag (same columns as before, critical added at the end)
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(sum(m.qty) filter (where m.type = 'in'), 0)  as total_in,
       coalesce(sum(m.qty) filter (where m.type = 'out'), 0) as total_out,
       coalesce(sum(case when m.type = 'in' then m.qty else -m.qty end), 0) as balance,
       i.critical
from public.items i
left join public.movements m on m.code = i.code
group by i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;

-- Staff can only edit items through this function, and only the critical flag
create or replace function public.set_item_critical(p_code text, p_critical boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  update public.items set critical = coalesce(p_critical, false) where code = p_code;
  if not found then
    raise exception 'Product % not found', p_code;
  end if;
end;
$$;

revoke all on function public.set_item_critical(text, boolean) from public, anon;
grant execute on function public.set_item_critical(text, boolean) to authenticated;
