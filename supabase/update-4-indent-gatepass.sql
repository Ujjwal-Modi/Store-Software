-- =====================================================================
-- Update 4: Indents, cost per unit, place, gate passes, dashboard
-- Run ONCE in Supabase -> SQL Editor. Safe to run again.
-- Existing items and movements are kept as they are.
-- =====================================================================

-- ---------- 1. New columns ----------
alter table public.items     add column if not exists last_cost numeric;   -- last purchase cost per unit
alter table public.movements add column if not exists cost numeric;        -- IN: purchase cost per unit; OUT: item's last cost at that time
alter table public.movements add column if not exists place text;          -- OUT: place

-- ---------- 2. Indents (one row = one product requirement) ----------
create table if not exists public.indents (
  id           bigint generated always as identity primary key,
  indent_no    text unique,                                   -- IND-00001, set automatically
  code         text references public.items(code) on update cascade,  -- null = new product, linked on first stock IN
  product_name text not null,
  unit         text not null default 'pcs',
  qty          numeric not null check (qty > 0),              -- quantity asked for
  received_qty numeric not null default 0,
  pending_qty  numeric not null default 0,
  last_cost    numeric,                                       -- last purchase cost per unit when the indent was made
  status       text not null default 'pending' check (status in ('pending', 'completed', 'error', 'cancelled')),
  note         text,
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid() references public.profiles(id),
  updated_at   timestamptz not null default now()
);
create index if not exists indents_status_idx on public.indents (status);

alter table public.movements add column if not exists indent_id bigint references public.indents(id);
create index if not exists movements_indent_idx on public.movements (indent_id);

-- New indents always start as pending with a fresh number
create or replace function public.indent_defaults()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.indent_no    := 'IND-' || lpad(new.id::text, 5, '0');
  new.status       := 'pending';
  new.received_qty := 0;
  new.pending_qty  := new.qty;
  new.product_name := trim(new.product_name);
  if new.code is not null then
    select coalesce(new.last_cost, last_cost) into new.last_cost from public.items where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists indents_defaults on public.indents;
create trigger indents_defaults
  before insert on public.indents
  for each row execute function public.indent_defaults();

-- ---------- 3. Checks before a movement is saved ----------
create or replace function public.movement_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
declare ind public.indents;
begin
  if new.type = 'out' then
    new.indent_id := null;
    select last_cost into new.cost from public.items where code = new.code;   -- value OUT at last purchase cost
  end if;

  if new.type = 'in' and new.indent_id is not null then
    select * into ind from public.indents where id = new.indent_id for update;   -- lock this indent
    if not found then
      raise exception 'Indent not found' using errcode = 'P0001';
    end if;
    if ind.status <> 'pending' then
      raise exception 'Indent % is already %', ind.indent_no, ind.status using errcode = 'P0001';
    end if;
    if ind.code is not null and ind.code <> new.code then
      raise exception 'Indent % is for a different product (%)', ind.indent_no, ind.product_name using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists movements_prepare on public.movements;
create trigger movements_prepare
  before insert on public.movements
  for each row execute function public.movement_prepare();

-- ---------- 4. After a movement: remember cost, update the indent ----------
create or replace function public.sync_cost()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'in' and new.cost is not null then
    update public.items set last_cost = new.cost where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_sync_cost on public.movements;
create trigger movements_sync_cost
  after insert on public.movements
  for each row execute function public.sync_cost();

-- Indent status is always worked out from the stock IN entries linked to it:
--   received = asked  -> completed
--   received < asked  -> pending (pending qty reduces)
--   received > asked  -> error
-- Removing a linked entry puts the indent back the way it was.
create or replace function public.indent_recalc()
returns trigger language plpgsql security definer set search_path = public as $$
declare iid bigint; scanned text; rec numeric;
begin
  if tg_op = 'DELETE' then iid := old.indent_id; scanned := null;
  else iid := new.indent_id; scanned := new.code; end if;
  if iid is null then return null; end if;

  select coalesce(sum(qty), 0) into rec from public.movements where indent_id = iid and type = 'in';
  update public.indents set
    code         = coalesce(code, scanned),
    received_qty = rec,
    pending_qty  = greatest(qty - rec, 0),
    status       = case when status = 'cancelled' then status
                        when rec > qty then 'error'
                        when rec = qty then 'completed'
                        else 'pending' end,
    updated_at   = now()
  where id = iid;
  return null;
end $$;

drop trigger if exists movements_indent_recalc on public.movements;
create trigger movements_indent_recalc
  after insert or delete on public.movements
  for each row execute function public.indent_recalc();

-- ---------- 5. Gate passes (group several stock OUT entries) ----------
create table if not exists public.gate_passes (
  id         bigint generated always as identity primary key,
  gp_no      text unique,
  vehicle    text,
  note       text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id)
);

create table if not exists public.gate_pass_items (
  gate_pass_id bigint not null references public.gate_passes(id) on delete cascade,
  movement_id  bigint not null unique references public.movements(id) on delete cascade,
  primary key (gate_pass_id, movement_id)
);

create or replace function public.create_gate_pass(p_movements bigint[], p_vehicle text default null, p_note text default null)
returns public.gate_passes language plpgsql security definer set search_path = public as $$
declare gp public.gate_passes; ids bigint[]; n int;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'P0001'; end if;
  ids := array(select distinct unnest(p_movements));
  if coalesce(array_length(ids, 1), 0) = 0 then
    raise exception 'Select at least one stock OUT entry' using errcode = 'P0001';
  end if;
  select count(*) into n from public.movements where id = any(ids) and type = 'out';
  if n <> array_length(ids, 1) then
    raise exception 'Only stock OUT entries can go on a gate pass' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gate_pass_items where movement_id = any(ids)) then
    raise exception 'Some of these entries are already on a gate pass' using errcode = 'P0001';
  end if;

  insert into public.gate_passes (vehicle, note, created_by)
  values (nullif(trim(p_vehicle), ''), nullif(trim(p_note), ''), auth.uid())
  returning * into gp;
  update public.gate_passes set gp_no = 'GP-' || lpad(gp.id::text, 5, '0') where id = gp.id returning * into gp;
  insert into public.gate_pass_items (gate_pass_id, movement_id) select gp.id, unnest(ids);
  return gp;
end $$;

-- ---------- 6. Dashboard figures ----------
-- Stock IN / OUT value per day (India time)
drop view if exists public.daily_summary;
create view public.daily_summary with (security_invoker = true) as
select (created_at at time zone 'Asia/Kolkata')::date as day,
       coalesce(sum(qty * coalesce(cost, 0)) filter (where type = 'in'), 0)  as in_value,
       coalesce(sum(qty * coalesce(cost, 0)) filter (where type = 'out'), 0) as out_value,
       coalesce(sum(qty) filter (where type = 'in'), 0)  as in_qty,
       coalesce(sum(qty) filter (where type = 'out'), 0) as out_qty
from public.movements
group by 1;

-- Value of stock in the store at the end of each day,
-- at each product's latest purchase cost per unit
create or replace function public.stock_value_series(d_from date, d_to date)
returns table (day date, value numeric)
language sql stable security invoker set search_path = public as $$
  with days as (
    select generate_series(d_from, least(d_to, d_from + 400), interval '1 day')::date as day
  ),
  net as (
    select m.code, (m.created_at at time zone 'Asia/Kolkata')::date as d,
           sum(case when m.type = 'in' then m.qty else -m.qty end) as q
    from public.movements m
    where (m.created_at at time zone 'Asia/Kolkata')::date <= d_to
    group by 1, 2
  )
  select days.day, coalesce(sum(n.q * coalesce(i.last_cost, 0)), 0) as value
  from days
  left join net n on n.d <= days.day
  left join public.items i on i.code = n.code
  group by days.day
  order by days.day;
$$;

-- Live stock balance now also carries the last cost
drop view if exists public.stock_balance;
create view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(sum(m.qty) filter (where m.type = 'in'), 0)  as total_in,
       coalesce(sum(m.qty) filter (where m.type = 'out'), 0) as total_out,
       coalesce(sum(case when m.type = 'in' then m.qty else -m.qty end), 0) as balance
from public.items i
left join public.movements m on m.code = i.code
group by i.code;

-- ---------- 7. Security ----------
alter table public.indents         enable row level security;
alter table public.gate_passes     enable row level security;
alter table public.gate_pass_items enable row level security;

drop policy if exists "staff read indents"    on public.indents;
drop policy if exists "staff add indents"     on public.indents;
drop policy if exists "admin edit indents"    on public.indents;
drop policy if exists "staff read gate passes" on public.gate_passes;
drop policy if exists "staff read gate pass items" on public.gate_pass_items;

create policy "staff read indents"  on public.indents for select to authenticated using (true);
create policy "staff add indents"   on public.indents for insert to authenticated with check (created_by = auth.uid());
create policy "admin edit indents"  on public.indents for update to authenticated using (public.is_admin());
create policy "staff read gate passes"     on public.gate_passes     for select to authenticated using (true);
create policy "staff read gate pass items" on public.gate_pass_items for select to authenticated using (true);

grant select, insert, update on public.indents         to authenticated;
grant select                 on public.gate_passes     to authenticated;
grant select                 on public.gate_pass_items to authenticated;
grant select                 on public.daily_summary   to authenticated;
grant select                 on public.stock_balance   to authenticated;
grant execute on function public.create_gate_pass(bigint[], text, text) to authenticated;
grant execute on function public.stock_value_series(date, date)       to authenticated;
revoke all on public.indents, public.gate_passes, public.gate_pass_items, public.daily_summary, public.stock_balance from anon;
revoke execute on function public.create_gate_pass(bigint[], text, text) from anon, public;
revoke execute on function public.stock_value_series(date, date)       from anon, public;

-- ---------- 8. Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.indents;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.gate_pass_items;
exception when duplicate_object then null; end $$;
