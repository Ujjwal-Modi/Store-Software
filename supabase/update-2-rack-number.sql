-- =====================================================================
-- Update 2: Rack number
-- Run ONCE in Supabase → SQL Editor (only if you already ran schema.sql
-- before this update). Safe to run again.
-- =====================================================================

alter table public.items     add column if not exists rack_no text;
alter table public.movements add column if not exists rack_no text;

-- When stock comes IN with a rack number, remember it as the item's current rack
create or replace function public.sync_rack()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'in' and coalesce(trim(new.rack_no), '') <> '' then
    update public.items set rack_no = trim(new.rack_no) where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_sync_rack on public.movements;
create trigger movements_sync_rack
  after insert on public.movements
  for each row execute function public.sync_rack();

-- Stock view now includes rack number and the date the item was registered
drop view if exists public.stock_balance;
create view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.created_at,
       coalesce(sum(m.qty) filter (where m.type = 'in'), 0)  as total_in,
       coalesce(sum(m.qty) filter (where m.type = 'out'), 0) as total_out,
       coalesce(sum(case when m.type = 'in' then m.qty else -m.qty end), 0) as balance
from public.items i
left join public.movements m on m.code = i.code
group by i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;
