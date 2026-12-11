-- =====================================================================
-- Update 11: Speed
--   * Each product's stock IN / OUT totals are kept up to date as entries
--     are saved, so the stock balance no longer adds up every entry ever
--     made each time a screen loads.
--   * Faster gate pass figures and stock value chart on the Dashboard.
--   * Extra search indexes.
-- Run ONCE in Supabase -> SQL Editor (after update 10). Safe to run again.
-- Existing data is not changed. Saving is paused for a second or two
-- while this runs, so run it when nobody is saving an entry.
-- =====================================================================

begin;

-- Hold new entries for the moment the totals are filled in, so none are missed
lock table public.movements in share row exclusive mode;

-- ---------- 1. Running totals per product ----------
create table if not exists public.item_totals (
  code        text primary key references public.items(code) on update cascade on delete cascade,
  total_in    numeric not null default 0,
  total_out   numeric not null default 0,
  opening_qty numeric,          -- empty when the product has no opening stock
  opening_at  timestamptz
);

-- Add up one product's totals from scratch (used for the first fill and rare corrections)
create or replace function public.item_totals_rebuild(p_code text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from public.items where code = p_code for update;   -- one change at a time per product
  if not found then return; end if;
  insert into public.item_totals (code, total_in, total_out, opening_qty, opening_at)
  select p_code,
         coalesce(sum(qty) filter (where type = 'in'), 0),
         coalesce(sum(qty) filter (where type = 'out'), 0),
         sum(qty) filter (where is_opening),
         max(created_at) filter (where is_opening)
  from public.movements where code = p_code
  on conflict (code) do update set
    total_in = excluded.total_in, total_out = excluded.total_out,
    opening_qty = excluded.opening_qty, opening_at = excluded.opening_at;
end $$;

-- Keep the totals in step with every entry saved or removed
create or replace function public.item_totals_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.item_totals as t (code, total_in, total_out, opening_qty, opening_at)
    values (new.code,
            case when new.type = 'in'  then new.qty else 0 end,
            case when new.type = 'out' then new.qty else 0 end,
            case when new.is_opening then new.qty end,
            case when new.is_opening then new.created_at end)
    on conflict (code) do update set
      total_in    = t.total_in  + excluded.total_in,
      total_out   = t.total_out + excluded.total_out,
      opening_qty = coalesce(excluded.opening_qty, t.opening_qty),
      opening_at  = coalesce(excluded.opening_at, t.opening_at);
  elsif tg_op = 'DELETE' then
    update public.item_totals set
      total_in    = total_in  - case when old.type = 'in'  then old.qty else 0 end,
      total_out   = total_out - case when old.type = 'out' then old.qty else 0 end,
      opening_qty = case when old.is_opening then null else opening_qty end,
      opening_at  = case when old.is_opening then null else opening_at end
    where code = old.code;
  else   -- an entry changed (e.g. a barcode was corrected): add both products up again
    perform public.item_totals_rebuild(new.code);
    if old.code is distinct from new.code then perform public.item_totals_rebuild(old.code); end if;
  end if;
  return null;
end $$;

drop trigger if exists movements_totals on public.movements;
create trigger movements_totals
  after insert or update or delete on public.movements
  for each row execute function public.item_totals_sync();

-- First fill from the entries already saved
insert into public.item_totals (code, total_in, total_out, opening_qty, opening_at)
select code,
       coalesce(sum(qty) filter (where type = 'in'), 0),
       coalesce(sum(qty) filter (where type = 'out'), 0),
       sum(qty) filter (where is_opening),
       max(created_at) filter (where is_opening)
from public.movements
group by code
on conflict (code) do update set
  total_in = excluded.total_in, total_out = excluded.total_out,
  opening_qty = excluded.opening_qty, opening_at = excluded.opening_at;

alter table public.item_totals enable row level security;
drop policy if exists "staff read item totals" on public.item_totals;
create policy "staff read item totals" on public.item_totals for select to authenticated using (true);
grant select on public.item_totals to authenticated;
revoke all on public.item_totals from anon;
revoke all on function public.item_totals_rebuild(text) from public, anon, authenticated;

-- Stock balance now reads the running totals (same columns as update 9)
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(t.total_in, 0)  as total_in,
       coalesce(t.total_out, 0) as total_out,
       coalesce(t.total_in, 0) - coalesce(t.total_out, 0) as balance,
       i.critical,
       t.opening_qty,
       t.opening_at
from public.items i
left join public.item_totals t on t.code = i.code;

-- ---------- 2. Gate pass figures: worked out in one pass, not once per row ----------
create or replace view public.gate_pass_lines with (security_invoker = true) as
with went_out as (
  select gi.gate_pass_id, m.code,
         sum(m.qty)                       as out_qty,
         sum(m.qty * coalesce(m.cost, 0)) as out_value
  from public.gate_pass_items gi
  join public.movements m on m.id = gi.movement_id
  group by gi.gate_pass_id, m.code
), came_back as (
  select gate_pass_id, code, sum(qty) as in_qty
  from public.movements
  where gate_pass_id is not null and type = 'in'
  group by gate_pass_id, code
)
select o.gate_pass_id, o.code, i.name, i.unit, o.out_qty, o.out_value,
       coalesce(b.in_qty, 0) as in_qty
from went_out o
join public.items i on i.code = o.code
left join came_back b on b.gate_pass_id = o.gate_pass_id and b.code = o.code;

create or replace view public.gate_pass_summary with (security_invoker = true) as
with lines as (
  select gate_pass_id, count(*) as item_count, sum(out_qty) as out_qty, sum(out_value) as out_value, sum(in_qty) as in_qty
  from public.gate_pass_lines
  group by gate_pass_id
), people as (
  select gi.gate_pass_id,
         string_agg(distinct m.party, ', ') as issued_to,
         string_agg(distinct m.plant, ', ') as plants,
         string_agg(distinct m.place, ', ') as places
  from public.gate_pass_items gi
  join public.movements m on m.id = gi.movement_id
  group by gi.gate_pass_id
), backs as (
  select gate_pass_id, count(*) as in_entries, max(created_at) as last_in_at
  from public.movements
  where gate_pass_id is not null and type = 'in'
  group by gate_pass_id
)
select g.id, g.gp_no, g.vehicle, g.note, g.created_at, g.created_by,
       p.full_name                    as created_by_name,
       coalesce(l.item_count, 0)      as item_count,
       coalesce(l.out_qty, 0)         as out_qty,
       coalesce(l.out_value, 0)       as out_value,
       coalesce(l.in_qty, 0)          as in_qty,
       pe.issued_to, pe.plants, pe.places,
       coalesce(b.in_entries, 0)      as in_entries,
       b.last_in_at
from public.gate_passes g
left join public.profiles p on p.id = g.created_by
left join lines  l  on l.gate_pass_id  = g.id
left join people pe on pe.gate_pass_id = g.id
left join backs  b  on b.gate_pass_id  = g.id;

-- ---------- 3. Dashboard stock value chart: one pass over the entries ----------
-- Same result as before (value at each product's latest cost per unit),
-- but no longer re-reads every entry for every day in the range.
create or replace function public.stock_value_series(d_from date, d_to date)
returns table (day date, value numeric)
language sql stable security invoker set search_path = public as $$
  with lim as (
    select least(d_to, d_from + 400) as d_end
  ), days as (
    select generate_series(d_from, (select d_end from lim), interval '1 day')::date as day
  ), delta as (
    select (m.created_at at time zone 'Asia/Kolkata')::date as d,
           sum(case when m.type = 'in' then m.qty else -m.qty end * coalesce(i.last_cost, 0)) as v
    from public.movements m
    join public.items i on i.code = m.code
    where m.created_at < (((select d_end from lim) + 1)::timestamp at time zone 'Asia/Kolkata')
    group by 1
  ), base as (
    select coalesce(sum(v), 0) as v from delta where d < d_from
  )
  select days.day, base.v + coalesce(sum(r.v) over (order by days.day), 0) as value
  from days
  cross join base
  left join delta r on r.d = days.day
  order by days.day;
$$;

-- ---------- 4. Search indexes ----------
create index if not exists movements_gp_code_idx on public.movements (gate_pass_id, code) where gate_pass_id is not null;
create index if not exists movements_code_type_idx on public.movements (code, type);
create index if not exists movements_day_ist_idx on public.movements (((created_at at time zone 'Asia/Kolkata')::date));
create index if not exists indents_code_idx on public.indents (code);

commit;

-- Refresh the database's statistics so it picks the fast way to search
analyze public.movements;
analyze public.items;
analyze public.item_totals;
analyze public.indents;
analyze public.gate_pass_items;
