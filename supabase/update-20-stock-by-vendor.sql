-- =====================================================================
-- Update 20: Stock value by vendor (lots)
--   * Every Stock IN is a lot: its barcode, vendor and cost per unit.
--   * Stock OUT uses up the lots of the barcode that was scanned,
--     oldest first; when those run out, the oldest other lots.
--   * Stock value = what is left in each lot x that lot's cost.
--   * A Stock OUT is valued at the cost of the lots it used.
--   * Goods back on a gate pass are valued at the cost they went out at.
--   * Entries made before this update count as the main barcode.
-- Run ONCE in Supabase -> SQL Editor (after update 19). Safe to run again.
-- Stock quantities are not changed. The value of past Stock OUT entries
-- and gate pass returns is worked out again from the lots.
-- =====================================================================

-- ---------- 1. Barcode scanned on each entry ----------
alter table public.movements add column if not exists scanned_barcode text;

-- ---------- 2. Which lots each Stock OUT used ----------
create table if not exists public.lot_use (
  out_id bigint not null references public.movements(id) on delete cascade,
  in_id  bigint not null references public.movements(id) on delete cascade,
  qty    numeric not null check (qty > 0),
  cost   numeric not null default 0,
  primary key (out_id, in_id)
);
create index if not exists lot_use_in_idx on public.lot_use (in_id);

alter table public.lot_use enable row level security;
drop policy if exists "staff read lot use" on public.lot_use;
create policy "staff read lot use" on public.lot_use for select to authenticated using (true);
grant select on public.lot_use to authenticated;
revoke all on public.lot_use from anon;

-- ---------- 3. Work out the lots of one product again, entry by entry ----------
create or replace function public.rebuild_lots(p_code text)
returns void language plpgsql security definer set search_path = public as $$
declare m record; l record; need numeric; take numeric; val numeric; used numeric; fallback numeric; c numeric;
begin
  perform set_config('app.lots_busy', 'on', true);
  perform 1 from public.items where code = p_code for update;   -- one rebuild at a time per product
  select last_cost into fallback from public.items where code = p_code;
  delete from public.lot_use u using public.movements o where u.out_id = o.id and o.code = p_code;

  for m in
    select id, type, qty, cost, gate_pass_id, created_at, coalesce(scanned_barcode, code) as bc
    from public.movements where code = p_code order by created_at, id
  loop
    if m.type = 'in' then
      -- Goods back on a gate pass: valued at the cost they went out at
      if m.gate_pass_id is not null then
        select sum(u.qty * u.cost) / nullif(sum(u.qty), 0) into c
          from public.gate_pass_items gi
          join public.movements o on o.id = gi.movement_id
          join public.lot_use u on u.out_id = o.id
          where gi.gate_pass_id = m.gate_pass_id and o.code = p_code and o.type = 'out';
        if c is not null and m.cost is distinct from round(c, 4) then
          update public.movements set cost = round(c, 4) where id = m.id;
        end if;
      end if;
      continue;
    end if;

    -- Stock OUT: lots received before it first, then same barcode, then oldest
    need := m.qty; val := 0; used := 0;
    for l in
      select i.id, coalesce(i.cost, fallback, 0) as cost,
             i.qty - coalesce((select sum(u.qty) from public.lot_use u where u.in_id = i.id), 0) as left_qty
      from public.movements i
      where i.code = p_code and i.type = 'in'
      order by ((i.created_at, i.id) < (m.created_at, m.id)) desc,
               (coalesce(i.scanned_barcode, i.code) = m.bc) desc,
               i.created_at, i.id
    loop
      exit when need <= 0;
      continue when l.left_qty <= 0;
      take := least(need, l.left_qty);
      insert into public.lot_use (out_id, in_id, qty, cost) values (m.id, l.id, take, l.cost);
      need := need - take; used := used + take; val := val + take * l.cost;
    end loop;
    if used > 0 and m.cost is distinct from round(val / used, 4) then
      update public.movements set cost = round(val / used, 4) where id = m.id;
    end if;
  end loop;

  perform set_config('app.lots_busy', 'off', true);
end $$;

revoke all on function public.rebuild_lots(text) from public, anon, authenticated;

-- ---------- 4. Rebuild after every new, edited or removed entry ----------
create or replace function public.movements_lots()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.lots_busy', true), 'off') = 'on' then
    return null;   -- a change made by the rebuild itself
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.rebuild_lots(old.code);
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.code <> old.code) then
    perform public.rebuild_lots(new.code);
  end if;
  return null;
end $$;

drop trigger if exists movements_lots on public.movements;
create trigger movements_lots
  after insert or update or delete on public.movements
  for each row execute function public.movements_lots();

-- ---------- 5. What is left in each lot ----------
create or replace view public.lot_balance with (security_invoker = true) as
select i.id, i.code, i.created_at, i.party as vendor, i.vendor_id,
       coalesce(i.scanned_barcode, i.code) as barcode,
       i.is_opening, i.gate_pass_id, i.doc_no, i.qty,
       coalesce(i.cost, it.last_cost) as cost,
       i.qty - coalesce(u.used, 0) as left_qty
from public.movements i
join public.items it on it.code = i.code
left join (select in_id, sum(qty) as used from public.lot_use group by in_id) u on u.in_id = i.id
where i.type = 'in';

grant select on public.lot_balance to authenticated;
revoke all on public.lot_balance from anon;

-- ---------- 6. Stock balance: same columns as before, stock value added at the end ----------
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(t.total_in, 0)  as total_in,
       coalesce(t.total_out, 0) as total_out,
       coalesce(t.total_in, 0) - coalesce(t.total_out, 0) as balance,
       i.critical,
       t.opening_qty,
       t.opening_at,
       i.product_code,
       coalesce(v.stock_value, 0) as stock_value
from public.items i
left join public.item_totals t on t.code = i.code
left join (
  select code, sum(left_qty * coalesce(cost, 0)) as stock_value
  from public.lot_balance where left_qty > 0 group by code
) v on v.code = i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;

-- ---------- 7. Dashboard stock value chart: by lot cost ----------
create or replace function public.stock_value_series(d_from date, d_to date)
returns table (day date, value numeric)
language sql stable security invoker set search_path = public as $$
  with lim as (
    select least(d_to, d_from + 400) as d_end
  ), days as (
    select generate_series(d_from, (select d_end from lim), interval '1 day')::date as day
  ), delta as (
    select (m.created_at at time zone 'Asia/Kolkata')::date as d,
           sum(case when m.type = 'in' then m.qty else -m.qty end * coalesce(m.cost, i.last_cost, 0)) as v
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

-- ---------- 8. Work out the lots for everything entered so far ----------
select public.rebuild_lots(code) from public.items;
