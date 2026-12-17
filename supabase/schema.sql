-- =====================================================================
-- Barcode Stock Register — Supabase database setup
-- Run this whole file ONCE in Supabase → SQL Editor → New query → Run
-- =====================================================================

-- ---------- 1. Staff profiles (one row per login) ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  full_name  text,
  role       text not null default 'staff' check (role in ('staff', 'admin')),
  created_at timestamptz not null default now()
);

-- Create a profile automatically whenever a user is added in Supabase Auth
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Profiles for any users that already exist
insert into public.profiles (id, full_name)
select id, email from auth.users
on conflict (id) do nothing;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- 2. Items (one row per barcode) ----------
create table if not exists public.items (
  code       text primary key,                 -- the barcode number
  name       text not null,
  unit       text not null default 'pcs',
  category   text,
  rack_no    text,                              -- where it is kept
  min_stock  numeric not null default 0,       -- low-stock alert level (0 = off)
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id)
);

-- ---------- 3. Movements (every IN / OUT entry) ----------
create table if not exists public.movements (
  id         bigint generated always as identity primary key,
  code       text not null references public.items(code) on update cascade,
  type       text not null check (type in ('in', 'out')),
  qty        numeric not null check (qty > 0),
  party      text,        -- supplier (IN) or customer / destination (OUT)
  vehicle    text,
  doc_no     text,        -- invoice / GRN / challan number
  batch      text,
  rack_no    text,
  note       text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id)
);
-- Columns added in later updates (so re-running this file on an older database also works)
alter table public.items     add column if not exists rack_no text;
alter table public.movements add column if not exists rack_no text;
alter table public.movements add column if not exists designation text;   -- OUT: designation of the person
alter table public.movements add column if not exists plant text;         -- OUT: plant name

create index if not exists movements_code_idx    on public.movements (code);
create index if not exists movements_created_idx on public.movements (created_at desc);

-- ---------- 4. Block stock going below zero (safe even if two people scan at once) ----------
create or replace function public.check_stock()
returns trigger language plpgsql security definer set search_path = public as $$
declare bal numeric;
begin
  if new.type = 'out' then
    perform 1 from public.items where code = new.code for update;   -- lock this item
    select coalesce(sum(case when type = 'in' then qty else -qty end), 0)
      into bal from public.movements where code = new.code;
    if new.qty > bal then
      raise exception 'Not enough stock: only % available', bal using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists movements_check_stock on public.movements;
create trigger movements_check_stock
  before insert on public.movements
  for each row execute function public.check_stock();

-- ---------- 5. Remember the rack an item was last put IN to ----------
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

-- ---------- 5b. Live stock balance (calculated, never typed by hand) ----------
drop view if exists public.stock_balance;
create view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.created_at,
       coalesce(sum(m.qty) filter (where m.type = 'in'), 0)  as total_in,
       coalesce(sum(m.qty) filter (where m.type = 'out'), 0) as total_out,
       coalesce(sum(case when m.type = 'in' then m.qty else -m.qty end), 0) as balance
from public.items i
left join public.movements m on m.code = i.code
group by i.code;

-- ---------- 6. Security: only logged-in staff; deletes/edits only by admins ----------
alter table public.profiles  enable row level security;
alter table public.items     enable row level security;
alter table public.movements enable row level security;

drop policy if exists "staff read profiles"   on public.profiles;
drop policy if exists "admin edit profiles"   on public.profiles;
drop policy if exists "staff read items"      on public.items;
drop policy if exists "staff add items"       on public.items;
drop policy if exists "admin edit items"      on public.items;
drop policy if exists "admin delete items"    on public.items;
drop policy if exists "staff read movements"  on public.movements;
drop policy if exists "staff add movements"   on public.movements;
drop policy if exists "admin delete movements" on public.movements;

create policy "staff read profiles"    on public.profiles  for select to authenticated using (true);
create policy "admin edit profiles"    on public.profiles  for update to authenticated using (public.is_admin());

create policy "staff read items"       on public.items     for select to authenticated using (true);
create policy "staff add items"        on public.items     for insert to authenticated with check (created_by = auth.uid());
create policy "admin edit items"       on public.items     for update to authenticated using (public.is_admin());
create policy "admin delete items"     on public.items     for delete to authenticated using (public.is_admin());

create policy "staff read movements"   on public.movements for select to authenticated using (true);
create policy "staff add movements"    on public.movements for insert to authenticated with check (created_by = auth.uid());
create policy "admin delete movements" on public.movements for delete to authenticated using (public.is_admin());

-- Table access for logged-in users (the policies above still limit what each user can do)
grant usage on schema public to authenticated;
grant select, update                 on public.profiles      to authenticated;
grant select, insert, update, delete on public.items         to authenticated;
grant select, insert, delete         on public.movements     to authenticated;
grant select                         on public.stock_balance to authenticated;
revoke all on public.profiles, public.items, public.movements, public.stock_balance from anon;

-- ---------- 7. Live updates on every screen ----------
do $$ begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.movements;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- Indents, cost per unit, place, gate passes, dashboard (update 4)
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

-- ---------- Server access (secret / service_role key) ----------
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- =====================================================================
-- Stock IN against a gate pass, Gate passes screen (update 6)
-- =====================================================================

-- ---------- 1. Link a Stock IN to a gate pass ----------
alter table public.movements add column if not exists gate_pass_id bigint references public.gate_passes(id);
create index if not exists movements_gate_pass_idx on public.movements (gate_pass_id);

-- ---------- 2. Checks before a movement is saved (replaces the update-4 version) ----------
create or replace function public.movement_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
declare ind public.indents; gp public.gate_passes; went_out numeric; came_back numeric; iname text;
begin
  if new.type = 'out' then
    new.indent_id := null;
    new.gate_pass_id := null;
    select last_cost into new.cost from public.items where code = new.code;   -- value OUT at last purchase cost
    return new;
  end if;

  -- ----- Stock IN -----
  if new.indent_id is not null and new.gate_pass_id is not null then
    raise exception 'Choose either an indent or a gate pass, not both' using errcode = 'P0001';
  end if;

  -- A product that already has stock entries must come in against an indent or a gate pass
  if new.indent_id is null and new.gate_pass_id is null
     and exists (select 1 from public.movements where code = new.code) then
    raise exception 'This product is already registered: choose an indent or a gate pass' using errcode = 'P0001';
  end if;

  if new.indent_id is not null then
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

  if new.gate_pass_id is not null then
    select * into gp from public.gate_passes where id = new.gate_pass_id for update;   -- lock: two people can't over-receive
    if not found then
      raise exception 'Gate pass not found' using errcode = 'P0001';
    end if;
    select coalesce(sum(m.qty), 0) into went_out
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = gp.id and m.code = new.code and m.type = 'out';
    if went_out = 0 then
      select name into iname from public.items where code = new.code;
      raise exception 'Gate pass % does not have % on it', gp.gp_no, coalesce(iname, new.code) using errcode = 'P0001';
    end if;
    select coalesce(sum(qty), 0) into came_back
      from public.movements where gate_pass_id = gp.id and code = new.code and type = 'in';
    if came_back + new.qty > went_out then
      raise exception 'Gate pass %: only % can come back (% went out, % already received)',
        gp.gp_no, went_out - came_back, went_out, came_back using errcode = 'P0001';
    end if;
    -- Returned goods are valued at the item's last cost, not a new purchase price
    select last_cost into new.cost from public.items where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_prepare on public.movements;
create trigger movements_prepare
  before insert on public.movements
  for each row execute function public.movement_prepare();

-- ---------- 3. Gate pass figures ----------
-- One row per product per gate pass: how much went out, how much came back
drop view if exists public.gate_pass_summary;
drop view if exists public.gate_pass_lines;
create view public.gate_pass_lines with (security_invoker = true) as
select gi.gate_pass_id, m.code, i.name, i.unit,
       sum(m.qty)                          as out_qty,
       sum(m.qty * coalesce(m.cost, 0))    as out_value,
       coalesce((select sum(r.qty) from public.movements r
                 where r.gate_pass_id = gi.gate_pass_id and r.code = m.code and r.type = 'in'), 0) as in_qty
from public.gate_pass_items gi
join public.movements m on m.id = gi.movement_id
join public.items i     on i.code = m.code
group by gi.gate_pass_id, m.code, i.name, i.unit;

-- One row per gate pass
create view public.gate_pass_summary with (security_invoker = true) as
select g.id, g.gp_no, g.vehicle, g.note, g.created_at, g.created_by,
       p.full_name as created_by_name,
       count(l.code)                    as item_count,
       coalesce(sum(l.out_qty), 0)      as out_qty,
       coalesce(sum(l.out_value), 0)    as out_value,
       coalesce(sum(l.in_qty), 0)       as in_qty,
       (select string_agg(distinct m.party, ', ') from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id where gi.gate_pass_id = g.id) as issued_to,
       (select string_agg(distinct m.plant, ', ') from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id where gi.gate_pass_id = g.id) as plants,
       (select string_agg(distinct m.place, ', ') from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id where gi.gate_pass_id = g.id) as places,
       (select count(*)          from public.movements r where r.gate_pass_id = g.id and r.type = 'in') as in_entries,
       (select max(r.created_at) from public.movements r where r.gate_pass_id = g.id and r.type = 'in') as last_in_at
from public.gate_passes g
left join public.profiles p on p.id = g.created_by
left join public.gate_pass_lines l on l.gate_pass_id = g.id
group by g.id, p.full_name;

grant select on public.gate_pass_lines   to authenticated;
grant select on public.gate_pass_summary to authenticated;
revoke all on public.gate_pass_lines, public.gate_pass_summary from anon;
grant select on public.gate_pass_lines, public.gate_pass_summary to service_role;

-- ---------- 4. Live updates when a gate pass is created ----------
do $$ begin
  alter publication supabase_realtime add table public.gate_passes;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- Vendor register (update 7)
-- =====================================================================

-- ---------- 1. Vendor register ----------
create table if not exists public.vendors (
  id             bigint generated always as identity primary key,
  name           text not null,
  contact_person text,
  phone          text,
  email          text,
  gstin          text,
  address        text,
  note           text,
  created_at     timestamptz not null default now(),
  created_by     uuid default auth.uid() references public.profiles(id),
  updated_at     timestamptz not null default now()
);
create unique index if not exists vendors_name_key on public.vendors (lower(btrim(name)));   -- no duplicate names (any case)

alter table public.movements add column if not exists vendor_id bigint references public.vendors(id);
create index if not exists movements_vendor_idx on public.movements (vendor_id);

-- Find a vendor by name, or add it to the register
create or replace function public.vendor_for(p_name text)
returns bigint language plpgsql security definer set search_path = public as $$
declare n text; vid bigint;
begin
  n := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  if n = '' then return null; end if;
  select id into vid from public.vendors where lower(btrim(name)) = lower(n);
  if vid is null then
    insert into public.vendors (name, created_by) values (n, auth.uid())
    on conflict ((lower(btrim(name)))) do nothing
    returning id into vid;
    if vid is null then   -- someone added the same name at the same moment
      select id into vid from public.vendors where lower(btrim(name)) = lower(n);
    end if;
  end if;
  return vid;
end $$;

-- Before a movement is saved: link Stock IN to its vendor (gate pass returns are not purchases)
create or replace function public.movement_vendor()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'in' and new.gate_pass_id is null and btrim(coalesce(new.party, '')) <> '' then
    new.vendor_id := public.vendor_for(new.party);
    select name into new.party from public.vendors where id = new.vendor_id;   -- store the register's spelling
  else
    new.vendor_id := null;
  end if;
  return new;
end $$;

drop trigger if exists movements_vendor on public.movements;
create trigger movements_vendor
  before insert on public.movements
  for each row execute function public.movement_vendor();

-- Keep updated_at fresh when vendor details are edited
create or replace function public.vendor_touch()
returns trigger language plpgsql as $$
begin
  new.name := regexp_replace(btrim(new.name), '\s+', ' ', 'g');
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists vendors_touch on public.vendors;
create trigger vendors_touch
  before insert or update on public.vendors
  for each row execute function public.vendor_touch();

-- ---------- 2. Link existing stock IN entries to vendors ----------
insert into public.vendors (name, created_at)
select distinct on (lower(n)) n, first_at
from (
  select regexp_replace(btrim(party), '\s+', ' ', 'g') as n, min(created_at) over (partition by lower(regexp_replace(btrim(party), '\s+', ' ', 'g'))) as first_at
  from public.movements
  where type = 'in' and gate_pass_id is null and btrim(coalesce(party, '')) <> ''
) s
order by lower(n), n
on conflict ((lower(btrim(name)))) do nothing;

update public.movements m set vendor_id = v.id
from public.vendors v
where m.type = 'in' and m.gate_pass_id is null and m.vendor_id is null
  and btrim(coalesce(m.party, '')) <> ''
  and lower(btrim(v.name)) = lower(regexp_replace(btrim(m.party), '\s+', ' ', 'g'));

-- ---------- 3. Vendor figures ----------
drop view if exists public.vendor_summary;
drop view if exists public.vendor_products;

-- One row per vendor per product
create view public.vendor_products with (security_invoker = true) as
select m.vendor_id, m.code, i.name, i.category, i.unit,
       count(*)                          as entries,
       sum(m.qty)                        as qty,
       sum(m.qty * coalesce(m.cost, 0))  as value,
       max(m.created_at)                 as last_in_at,
       (array_agg(m.cost order by m.created_at desc) filter (where m.cost is not null))[1] as last_rate
from public.movements m
join public.items i on i.code = m.code
where m.type = 'in' and m.vendor_id is not null
group by m.vendor_id, m.code, i.name, i.category, i.unit;

-- One row per vendor
create view public.vendor_summary with (security_invoker = true) as
select v.id, v.name, v.contact_person, v.phone, v.email, v.gstin, v.address, v.note,
       v.created_at, v.created_by, p.full_name as created_by_name, v.updated_at,
       count(vp.code)                      as product_count,
       coalesce(sum(vp.entries), 0)        as entries,
       coalesce(sum(vp.value), 0)          as total_value,
       (select min(m.created_at) from public.movements m where m.vendor_id = v.id) as first_in_at,
       max(vp.last_in_at)                  as last_in_at,
       string_agg(distinct vp.category, ', ') as categories
from public.vendors v
left join public.profiles p on p.id = v.created_by
left join public.vendor_products vp on vp.vendor_id = v.id
group by v.id, p.full_name;

-- ---------- 4. Security ----------
alter table public.vendors enable row level security;
drop policy if exists "staff read vendors" on public.vendors;
drop policy if exists "staff add vendors"  on public.vendors;
drop policy if exists "admin edit vendors" on public.vendors;
drop policy if exists "admin delete vendors" on public.vendors;
create policy "staff read vendors"   on public.vendors for select to authenticated using (true);
create policy "staff add vendors"    on public.vendors for insert to authenticated with check (created_by = auth.uid());
create policy "admin edit vendors"   on public.vendors for update to authenticated using (public.is_admin());
create policy "admin delete vendors" on public.vendors for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.vendors to authenticated;
grant select on public.vendor_products, public.vendor_summary to authenticated;
revoke all on public.vendors, public.vendor_products, public.vendor_summary from anon;
grant all on public.vendors to service_role;
grant select on public.vendor_products, public.vendor_summary to service_role;
revoke execute on function public.vendor_for(text) from anon, public;
grant execute on function public.vendor_for(text) to authenticated, service_role;

-- ---------- 5. Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.vendors;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- AFTER creating your own login, make yourself admin (change the email):
--   update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'you@teakay.biz');
-- =====================================================================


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


-- =====================================================================
-- Update 9: Opening stock
--   * Staff and admins can enter the stock already lying in the store,
--     one entry per product, without an indent or gate pass.
--   * Opening stock counts in the balance and stock value, but NOT in the
--     daily Stock IN figures or vendor reports.
--   * Cost per unit is compulsory (update 15). It becomes the product's last cost only
--     if the product has no purchase cost yet.
--   * Only admins can remove a wrong entry (same as any movement) and only
--     admins can switch opening stock entry on or off.
-- Run ONCE in Supabase -> SQL Editor (after update 8). Safe to run again.
-- Existing data is not changed.
-- =====================================================================

-- ---------- 1. Mark a movement as opening stock ----------
-- Opening stock is saved as type 'in' with is_opening = true, so every
-- balance, stock value and "not below zero" check keeps working as it is.
alter table public.movements add column if not exists is_opening boolean not null default false;

-- Only one opening stock entry per product (also safe if two people save at once)
create unique index if not exists movements_one_opening_per_item
  on public.movements (code) where is_opening;

-- ---------- 2. App settings (on/off switch) ----------
create table if not exists public.app_settings (
  id                    int primary key default 1 check (id = 1),   -- always exactly one row
  opening_stock_enabled boolean not null default true,
  updated_at            timestamptz not null default now(),
  updated_by            uuid references public.profiles(id)
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

create or replace function public.settings_touch()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.id := 1;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists app_settings_touch on public.app_settings;
create trigger app_settings_touch
  before update on public.app_settings
  for each row execute function public.settings_touch();

alter table public.app_settings enable row level security;
drop policy if exists "staff read settings" on public.app_settings;
drop policy if exists "admin edit settings" on public.app_settings;
create policy "staff read settings" on public.app_settings for select to authenticated using (true);
create policy "admin edit settings" on public.app_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, update on public.app_settings to authenticated;
revoke all on public.app_settings from anon;

-- ---------- 3. Checks before a movement is saved (replaces the update-6 version) ----------
create or replace function public.movement_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
declare ind public.indents; gp public.gate_passes; went_out numeric; came_back numeric; iname text;
        enabled boolean; prev_qty numeric; prev_at timestamptz; prev_by text; prev_unit text;
begin
  if new.type = 'out' then
    new.indent_id := null;
    new.gate_pass_id := null;
    new.is_opening := false;
    select last_cost into new.cost from public.items where code = new.code;   -- value OUT at last purchase cost
    return new;
  end if;

  -- ----- Opening stock -----
  if new.is_opening then
    select opening_stock_enabled into enabled from public.app_settings where id = 1;
    if not coalesce(enabled, true) then
      raise exception 'Opening stock entry is switched off. Ask an admin to switch it on.' using errcode = 'P0001';
    end if;
    if new.indent_id is not null or new.gate_pass_id is not null then
      raise exception 'Opening stock is not linked to an indent or a gate pass' using errcode = 'P0001';
    end if;
    -- Cost per unit is compulsory on opening stock (update 15)
    if new.cost is null or new.cost <= 0 then
      raise exception 'Enter the cost per unit for opening stock (more than 0)' using errcode = 'P0001';
    end if;

    perform 1 from public.items where code = new.code for update;   -- lock this item
    if not found then
      raise exception 'Product % not found', new.code using errcode = 'P0001';
    end if;

    select m.qty, m.created_at, coalesce(p.full_name, 'someone'), i.unit
      into prev_qty, prev_at, prev_by, prev_unit
      from public.movements m
      join public.items i on i.code = m.code
      left join public.profiles p on p.id = m.created_by
      where m.code = new.code and m.is_opening
      limit 1;
    if found then
      raise exception 'Opening stock already entered by % on % (% %). Ask an admin to remove it if it is wrong.',
        prev_by, to_char(prev_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'), prev_qty, prev_unit
        using errcode = 'P0001';
    end if;

    new.party := null;        -- not a purchase: no vendor
    new.vendor_id := null;
    return new;
  end if;

  -- ----- Stock IN -----
  if new.indent_id is not null and new.gate_pass_id is not null then
    raise exception 'Choose either an indent or a gate pass, not both' using errcode = 'P0001';
  end if;

  -- A product that already has stock entries must come in against an indent or a gate pass
  if new.indent_id is null and new.gate_pass_id is null
     and exists (select 1 from public.movements where code = new.code) then
    raise exception 'This product is already registered: choose an indent or a gate pass' using errcode = 'P0001';
  end if;

  if new.indent_id is not null then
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

  if new.gate_pass_id is not null then
    select * into gp from public.gate_passes where id = new.gate_pass_id for update;   -- lock: two people can't over-receive
    if not found then
      raise exception 'Gate pass not found' using errcode = 'P0001';
    end if;
    select coalesce(sum(m.qty), 0) into went_out
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = gp.id and m.code = new.code and m.type = 'out';
    if went_out = 0 then
      select name into iname from public.items where code = new.code;
      raise exception 'Gate pass % does not have % on it', gp.gp_no, coalesce(iname, new.code) using errcode = 'P0001';
    end if;
    select coalesce(sum(qty), 0) into came_back
      from public.movements where gate_pass_id = gp.id and code = new.code and type = 'in';
    if came_back + new.qty > went_out then
      raise exception 'Gate pass %: only % can come back (% went out, % already received)',
        gp.gp_no, went_out - came_back, went_out, came_back using errcode = 'P0001';
    end if;
    -- Returned goods are valued at the item's last cost, not a new purchase price
    select last_cost into new.cost from public.items where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_prepare on public.movements;
create trigger movements_prepare
  before insert on public.movements
  for each row execute function public.movement_prepare();

-- ---------- 4. Last cost: opening stock never overwrites a real purchase cost ----------
create or replace function public.sync_cost()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'in' and new.cost is not null then
    if new.is_opening then
      update public.items set last_cost = new.cost where code = new.code and last_cost is null;
    else
      update public.items set last_cost = new.cost where code = new.code;
    end if;
  end if;
  return new;
end $$;

-- ---------- 5. Dashboard: daily Stock IN figures leave out opening stock ----------
-- Same columns as before; opening_qty / opening_value added at the end.
create or replace view public.daily_summary with (security_invoker = true) as
select (created_at at time zone 'Asia/Kolkata')::date as day,
       coalesce(sum(qty * coalesce(cost, 0)) filter (where type = 'in' and not is_opening), 0) as in_value,
       coalesce(sum(qty * coalesce(cost, 0)) filter (where type = 'out'), 0)                  as out_value,
       coalesce(sum(qty) filter (where type = 'in' and not is_opening), 0)                    as in_qty,
       coalesce(sum(qty) filter (where type = 'out'), 0)                                      as out_qty,
       coalesce(sum(qty) filter (where is_opening), 0)                                        as opening_qty,
       coalesce(sum(qty * coalesce(cost, 0)) filter (where is_opening), 0)                    as opening_value
from public.movements
group by 1;

-- ---------- 6. Stock balance: show each product's opening stock ----------
-- Same columns as update 8; opening_qty / opening_at added at the end.
-- opening_qty is empty (null) for products with no opening stock yet.
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(sum(m.qty) filter (where m.type = 'in'), 0)  as total_in,
       coalesce(sum(m.qty) filter (where m.type = 'out'), 0) as total_out,
       coalesce(sum(case when m.type = 'in' then m.qty else -m.qty end), 0) as balance,
       i.critical,
       sum(m.qty) filter (where m.is_opening)        as opening_qty,
       max(m.created_at) filter (where m.is_opening) as opening_at
from public.items i
left join public.movements m on m.code = i.code
group by i.code;

grant select on public.daily_summary, public.stock_balance to authenticated;
revoke all on public.daily_summary, public.stock_balance from anon;

-- ---------- 7. Live updates (menu hides/shows as soon as an admin flips the switch) ----------
do $$ begin
  alter publication supabase_realtime add table public.app_settings;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- To switch opening stock entry OFF later (or use the admin switch in the app):
--   update public.app_settings set opening_stock_enabled = false;
-- =====================================================================

-- =====================================================================
-- Update 10: Vendor and invoice / GRN no. on opening stock
--   * Opening stock entries can now carry a vendor name and an invoice /
--     GRN number (both optional). A new vendor name is added to the vendor
--     register, and the opening stock shows under that vendor.
-- Run ONCE in Supabase -> SQL Editor (after update 9). Safe to run again.
-- Existing data is not changed.
-- =====================================================================

-- ---------- Checks before a movement is saved (replaces the update-9 version) ----------
create or replace function public.movement_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
declare ind public.indents; gp public.gate_passes; went_out numeric; came_back numeric; iname text;
        enabled boolean; prev_qty numeric; prev_at timestamptz; prev_by text; prev_unit text;
begin
  if new.type = 'out' then
    new.indent_id := null;
    new.gate_pass_id := null;
    new.is_opening := false;
    select last_cost into new.cost from public.items where code = new.code;   -- value OUT at last purchase cost
    return new;
  end if;

  -- ----- Opening stock -----
  if new.is_opening then
    select opening_stock_enabled into enabled from public.app_settings where id = 1;
    if not coalesce(enabled, true) then
      raise exception 'Opening stock entry is switched off. Ask an admin to switch it on.' using errcode = 'P0001';
    end if;
    if new.indent_id is not null or new.gate_pass_id is not null then
      raise exception 'Opening stock is not linked to an indent or a gate pass' using errcode = 'P0001';
    end if;
    -- Cost per unit is compulsory on opening stock (update 15)
    if new.cost is null or new.cost <= 0 then
      raise exception 'Enter the cost per unit for opening stock (more than 0)' using errcode = 'P0001';
    end if;

    perform 1 from public.items where code = new.code for update;   -- lock this item
    if not found then
      raise exception 'Product % not found', new.code using errcode = 'P0001';
    end if;

    select m.qty, m.created_at, coalesce(p.full_name, 'someone'), i.unit
      into prev_qty, prev_at, prev_by, prev_unit
      from public.movements m
      join public.items i on i.code = m.code
      left join public.profiles p on p.id = m.created_by
      where m.code = new.code and m.is_opening
      limit 1;
    if found then
      raise exception 'Opening stock already entered by % on % (% %). Ask an admin to remove it if it is wrong.',
        prev_by, to_char(prev_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'), prev_qty, prev_unit
        using errcode = 'P0001';
    end if;

    -- Vendor name and invoice / GRN no. are kept; the vendor is linked by the vendor trigger
    return new;
  end if;

  -- ----- Stock IN -----
  if new.indent_id is not null and new.gate_pass_id is not null then
    raise exception 'Choose either an indent or a gate pass, not both' using errcode = 'P0001';
  end if;

  -- A product that already has stock entries must come in against an indent or a gate pass
  if new.indent_id is null and new.gate_pass_id is null
     and exists (select 1 from public.movements where code = new.code) then
    raise exception 'This product is already registered: choose an indent or a gate pass' using errcode = 'P0001';
  end if;

  if new.indent_id is not null then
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

  if new.gate_pass_id is not null then
    select * into gp from public.gate_passes where id = new.gate_pass_id for update;   -- lock: two people can't over-receive
    if not found then
      raise exception 'Gate pass not found' using errcode = 'P0001';
    end if;
    select coalesce(sum(m.qty), 0) into went_out
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = gp.id and m.code = new.code and m.type = 'out';
    if went_out = 0 then
      select name into iname from public.items where code = new.code;
      raise exception 'Gate pass % does not have % on it', gp.gp_no, coalesce(iname, new.code) using errcode = 'P0001';
    end if;
    select coalesce(sum(qty), 0) into came_back
      from public.movements where gate_pass_id = gp.id and code = new.code and type = 'in';
    if came_back + new.qty > went_out then
      raise exception 'Gate pass %: only % can come back (% went out, % already received)',
        gp.gp_no, went_out - came_back, went_out, came_back using errcode = 'P0001';
    end if;
    -- Returned goods are valued at the item's last cost, not a new purchase price
    select last_cost into new.cost from public.items where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_prepare on public.movements;
create trigger movements_prepare
  before insert on public.movements
  for each row execute function public.movement_prepare();

-- =====================================================================
-- Update 11: Speed (running stock totals, faster gate pass and stock
-- value figures, extra indexes)
-- =====================================================================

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


-- Refresh the database's statistics so it picks the fast way to search
analyze public.movements;
analyze public.items;
analyze public.item_totals;
analyze public.indents;
analyze public.gate_pass_items;


-- =====================================================================
-- Update 12: People register (who stock is issued to)
--   * Every Stock OUT is linked to a person. A name that isn't in the
--     register yet is added to it automatically, with its designation.
--   * Picking a person on Stock OUT fills the designation. Changing the
--     designation (or correcting the name of the chosen person) on the
--     entry updates the person in the register.
--   * Goods received back on a gate pass are linked to the person they
--     were issued to, so each person shows issued and returned stock.
--   * People screen: list, designation filter, details, log and charts.
--     Only admins can edit a person's details there.
--   * Existing Stock OUT entries are linked to people from their
--     "Issued to" name (latest designation used).
-- Run ONCE in Supabase -> SQL Editor (after update 11). Safe to run again.
-- Existing entries keep their quantities and values.
-- =====================================================================

begin;

-- ---------- 1. People register ----------
create table if not exists public.people (
  id          bigint generated always as identity primary key,
  name        text not null,
  designation text,
  note        text,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references public.profiles(id),
  updated_at  timestamptz not null default now()
);
create unique index if not exists people_name_key on public.people (lower(name));   -- no duplicate names (any case)
create index if not exists people_designation_idx on public.people (lower(designation));

alter table public.movements add column if not exists person_id bigint references public.people(id) on delete set null;
create index if not exists movements_person_idx on public.movements (person_id, created_at desc);

-- Tidy spaces in name / designation, keep updated_at fresh
create or replace function public.people_touch()
returns trigger language plpgsql as $$
begin
  new.name := regexp_replace(btrim(coalesce(new.name, '')), '\s+', ' ', 'g');
  if new.name = '' then
    raise exception 'Person name can''t be empty' using errcode = 'P0001';
  end if;
  new.designation := nullif(regexp_replace(btrim(coalesce(new.designation, '')), '\s+', ' ', 'g'), '');
  new.note := nullif(btrim(coalesce(new.note, '')), '');
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists people_touch on public.people;
create trigger people_touch
  before insert or update on public.people
  for each row execute function public.people_touch();

-- A person renamed: their Stock OUT entries show the new name
create or replace function public.people_sync_name()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name then
    update public.movements set party = new.name
      where person_id = new.id and type = 'out' and party is distinct from new.name;
  end if;
  return null;
end $$;

drop trigger if exists people_sync_name on public.people;
create trigger people_sync_name
  after update of name on public.people
  for each row execute function public.people_sync_name();

-- Find a person by name, or add them. A designation given here becomes their designation.
create or replace function public.person_for(p_name text, p_designation text)
returns bigint language plpgsql security definer set search_path = public as $$
declare n text; d text; pid bigint;
begin
  n := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  d := nullif(regexp_replace(btrim(coalesce(p_designation, '')), '\s+', ' ', 'g'), '');
  if n = '' then return null; end if;
  select id into pid from public.people where lower(name) = lower(n);
  if pid is null then
    insert into public.people (name, designation, created_by) values (n, d, auth.uid())
    on conflict ((lower(name))) do nothing
    returning id into pid;
    if pid is null then   -- someone added the same name at the same moment
      select id into pid from public.people where lower(name) = lower(n);
    end if;
  end if;
  -- Same name typed with different capitals / a designation given: keep what was typed now
  update public.people set name = n, designation = coalesce(d, designation)
    where id = pid and (name <> n or (d is not null and designation is distinct from d));
  return pid;
end $$;

-- Before a movement is saved: link it to a person
--   Stock OUT: by person_id (the person picked on the entry, whose name may have been corrected)
--              or by the "Issued to" name. The designation entered updates the person.
--   Received back on a gate pass: the person the goods went out to.
create or replace function public.movement_person()
returns trigger language plpgsql security definer set search_path = public as $$
declare n text; d text; pid bigint; other bigint;
begin
  if new.type = 'out' then
    n := regexp_replace(btrim(coalesce(new.party, '')), '\s+', ' ', 'g');
    d := nullif(regexp_replace(btrim(coalesce(new.designation, '')), '\s+', ' ', 'g'), '');
    if n = '' then
      new.person_id := null;
      return new;
    end if;
    select id into other from public.people where lower(name) = lower(n);
    if new.person_id is not null and (other is null or other = new.person_id) then
      perform 1 from public.people where id = new.person_id for update;
      if not found then
        raise exception 'That person is no longer in the people register. Pick the name again.' using errcode = 'P0001';
      end if;
      update public.people set name = n, designation = coalesce(d, designation)
        where id = new.person_id and (name is distinct from n or (d is not null and designation is distinct from d));
      pid := new.person_id;
    else
      pid := public.person_for(n, d);
    end if;
    new.person_id := pid;
    select name, designation into new.party, new.designation from public.people where id = pid;   -- store the register's spelling
  elsif new.gate_pass_id is not null then
    select m.person_id into new.person_id
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = new.gate_pass_id and m.code = new.code and m.type = 'out' and m.person_id is not null
      order by m.id limit 1;
  else
    new.person_id := null;
  end if;
  return new;
end $$;

drop trigger if exists movements_person on public.movements;
create trigger movements_person
  before insert on public.movements
  for each row execute function public.movement_person();

-- Running totals (update 11) only need adding up again when quantity, type or product change,
-- not when a person is renamed or linked
do $$ begin
  if exists (select 1 from pg_proc where proname = 'item_totals_sync' and pronamespace = 'public'::regnamespace) then
    drop trigger if exists movements_totals on public.movements;
    create trigger movements_totals
      after insert or update of code, qty, type, is_opening or delete on public.movements
      for each row execute function public.item_totals_sync();
  end if;
end $$;

-- ---------- 2. Link existing entries to people ----------
lock table public.movements in share row exclusive mode;

-- One person per "Issued to" name, with the latest designation given for them
insert into public.people (name, designation, created_at, created_by)
select distinct on (lower(n)) n, d, first_at, null
from (
  select regexp_replace(btrim(party), '\s+', ' ', 'g') as n,
         nullif(btrim(coalesce(designation, '')), '') as d,
         created_at,
         min(created_at) over (partition by lower(regexp_replace(btrim(party), '\s+', ' ', 'g'))) as first_at
  from public.movements
  where type = 'out' and btrim(coalesce(party, '')) <> ''
) s
order by lower(n), (d is null), created_at desc
on conflict ((lower(name))) do nothing;

update public.movements m set person_id = p.id, party = p.name
from public.people p
where m.type = 'out' and m.person_id is null
  and btrim(coalesce(m.party, '')) <> ''
  and lower(p.name) = lower(regexp_replace(btrim(m.party), '\s+', ' ', 'g'));

update public.movements r set person_id = (
    select m.person_id
    from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
    where gi.gate_pass_id = r.gate_pass_id and m.code = r.code and m.type = 'out' and m.person_id is not null
    order by m.id limit 1)
where r.type = 'in' and r.gate_pass_id is not null and r.person_id is null;

-- ---------- 3. People figures ----------
drop view if exists public.people_summary;
create view public.people_summary with (security_invoker = true) as
select p.id, p.name, p.designation, p.note, p.created_at, p.created_by, pr.full_name as created_by_name, p.updated_at,
       count(m.id) filter (where m.type = 'out')                                  as out_entries,
       coalesce(sum(m.qty * coalesce(m.cost, 0)) filter (where m.type = 'out'), 0) as out_value,
       count(m.id) filter (where m.type = 'in')                                   as return_entries,
       coalesce(sum(m.qty * coalesce(m.cost, 0)) filter (where m.type = 'in'), 0)  as returned_value,
       max(m.created_at) filter (where m.type = 'out')                            as last_out_at
from public.people p
left join public.profiles pr on pr.id = p.created_by
left join public.movements m on m.person_id = p.id
group by p.id, pr.full_name;

-- ---------- 4. Security ----------
alter table public.people enable row level security;
drop policy if exists "staff read people"   on public.people;
drop policy if exists "staff add people"    on public.people;
drop policy if exists "admin edit people"   on public.people;
drop policy if exists "admin delete people" on public.people;
create policy "staff read people"   on public.people for select to authenticated using (true);
create policy "staff add people"    on public.people for insert to authenticated with check (created_by = auth.uid());
create policy "admin edit people"   on public.people for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin delete people" on public.people for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.people to authenticated;
grant select on public.people_summary to authenticated;
revoke all on public.people, public.people_summary from anon;
grant all on public.people to service_role;
grant select on public.people_summary to service_role;
revoke execute on function public.person_for(text, text) from public, anon, authenticated;

-- ---------- 5. Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.people;
exception when duplicate_object then null; end $$;

commit;

analyze public.people;
analyze public.movements;


-- =====================================================================
-- Place register and Plants screen (update 14)
-- =====================================================================
begin;

-- ---------- 1. Place register ----------
create table if not exists public.places (
  id          bigint generated always as identity primary key,
  name        text not null,
  note        text,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references public.profiles(id),
  updated_at  timestamptz not null default now()
);
create unique index if not exists places_name_key on public.places (lower(name));   -- no duplicate names (any case)

alter table public.movements add column if not exists place_id bigint references public.places(id) on delete set null;
create index if not exists movements_place_idx on public.movements (place_id);
create index if not exists movements_plant_idx on public.movements (plant, created_at desc);

-- Tidy spaces, keep updated_at fresh
create or replace function public.places_touch()
returns trigger language plpgsql as $$
begin
  new.name := regexp_replace(btrim(coalesce(new.name, '')), '\s+', ' ', 'g');
  if new.name = '' then
    raise exception 'Place name can''t be empty' using errcode = 'P0001';
  end if;
  new.note := nullif(btrim(coalesce(new.note, '')), '');
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists places_touch on public.places;
create trigger places_touch
  before insert or update on public.places
  for each row execute function public.places_touch();

-- A place renamed: its entries show the new name
create or replace function public.places_sync_name()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name then
    update public.movements set place = new.name
      where place_id = new.id and place is distinct from new.name;
  end if;
  return null;
end $$;

drop trigger if exists places_sync_name on public.places;
create trigger places_sync_name
  after update of name on public.places
  for each row execute function public.places_sync_name();

-- Find a place by name, or add it
create or replace function public.place_for(p_name text)
returns bigint language plpgsql security definer set search_path = public as $$
declare n text; pid bigint;
begin
  n := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  if n = '' then return null; end if;
  select id into pid from public.places where lower(name) = lower(n);
  if pid is null then
    insert into public.places (name, created_by) values (n, auth.uid())
    on conflict ((lower(name))) do nothing
    returning id into pid;
    if pid is null then   -- someone added the same place at the same moment
      select id into pid from public.places where lower(name) = lower(n);
    end if;
  end if;
  return pid;
end $$;

-- Before a movement is saved:
--   Stock OUT: link the place (adding it to the register if new), store the register's spelling.
--   Received back on a gate pass: the plant and place the goods went out to.
create or replace function public.movement_place()
returns trigger language plpgsql security definer set search_path = public as $$
declare pid bigint;
begin
  if new.type = 'out' then
    pid := public.place_for(new.place);
    new.place_id := pid;
    if pid is null then
      new.place := null;
    else
      select name into new.place from public.places where id = pid;
    end if;
  elsif new.gate_pass_id is not null then
    select m.plant, m.place, m.place_id into new.plant, new.place, new.place_id
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = new.gate_pass_id and m.code = new.code and m.type = 'out'
      order by m.id limit 1;
  else
    new.place_id := null;
  end if;
  return new;
end $$;

drop trigger if exists movements_place on public.movements;
create trigger movements_place
  before insert on public.movements
  for each row execute function public.movement_place();

-- ---------- 2. Existing entries ----------
lock table public.movements in share row exclusive mode;

insert into public.places (name, created_at, created_by)
select distinct on (lower(n)) n, first_at, null
from (
  select regexp_replace(btrim(place), '\s+', ' ', 'g') as n,
         min(created_at) over (partition by lower(regexp_replace(btrim(place), '\s+', ' ', 'g'))) as first_at
  from public.movements
  where type = 'out' and btrim(coalesce(place, '')) <> ''
) s
order by lower(n)
on conflict ((lower(name))) do nothing;

update public.movements m set place_id = p.id, place = p.name
from public.places p
where m.type = 'out' and m.place_id is null
  and btrim(coalesce(m.place, '')) <> ''
  and lower(p.name) = lower(regexp_replace(btrim(m.place), '\s+', ' ', 'g'));

update public.movements r set (plant, place, place_id) = (
    select m.plant, m.place, m.place_id
    from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
    where gi.gate_pass_id = r.gate_pass_id and m.code = r.code and m.type = 'out'
    order by m.id limit 1)
where r.type = 'in' and r.gate_pass_id is not null and r.plant is null;

-- ---------- 3. Figures ----------
-- Each place, and the plants it has been used for
drop view if exists public.place_summary;
create view public.place_summary with (security_invoker = true) as
select p.id, p.name, p.note, p.created_at,
       count(m.id) filter (where m.type = 'out') as out_entries,
       max(m.created_at) filter (where m.type = 'out') as last_out_at,
       array_remove(array_agg(distinct m.plant), null) as plants
from public.places p
left join public.movements m on m.place_id = p.id
group by p.id;

-- Each plant: stock issued and returned
drop view if exists public.plant_summary;
create view public.plant_summary with (security_invoker = true) as
select m.plant,
       count(*) filter (where m.type = 'out')                                  as out_entries,
       coalesce(sum(m.qty * coalesce(m.cost, 0)) filter (where m.type = 'out'), 0) as out_value,
       count(*) filter (where m.type = 'in')                                   as return_entries,
       coalesce(sum(m.qty * coalesce(m.cost, 0)) filter (where m.type = 'in'), 0)  as returned_value,
       count(distinct m.place_id)                                             as places,
       count(distinct m.person_id)                                            as people,
       max(m.created_at) filter (where m.type = 'out')                        as last_out_at
from public.movements m
where m.plant is not null
group by m.plant;

-- ---------- 4. Security ----------
alter table public.places enable row level security;
drop policy if exists "staff read places"   on public.places;
drop policy if exists "staff add places"    on public.places;
drop policy if exists "admin edit places"   on public.places;
drop policy if exists "admin delete places" on public.places;
create policy "staff read places"   on public.places for select to authenticated using (true);
create policy "staff add places"    on public.places for insert to authenticated with check (created_by = auth.uid());
create policy "admin edit places"   on public.places for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin delete places" on public.places for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.places to authenticated;
grant select on public.place_summary, public.plant_summary to authenticated;
revoke all on public.places, public.place_summary, public.plant_summary from anon;
grant all on public.places to service_role;
grant select on public.place_summary, public.plant_summary to service_role;
revoke execute on function public.place_for(text) from public, anon, authenticated;

-- ---------- 5. Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.places;
exception when duplicate_object then null; end $$;

commit;

analyze public.places;
analyze public.movements;

-- =====================================================================
-- Update 17: Edit a movement (with full history)
--   * An entry in the movement log can be corrected instead of removed and
--     typed again. Every change is kept in movement_edits: what changed
--     (old -> new), the reason, who and when. Removed entries are kept
--     there too, with the reason.
--   * Admin: can change quantity, cost per unit, vendor / issued to,
--     designation, plant, place, invoice / GRN no., rack and remarks on
--     any entry, and remove an entry (reason needed).
--   * Staff: can change the same fields except quantity and cost, only on
--     their own entries and only within 24 hours of saving them.
--   * Product, IN / OUT and opening stock can't be changed: remove the
--     entry and enter it again.
--   * Every change is checked like a new entry: stock can't go below zero,
--     a gate pass can't get back more than went out on it, and the indent
--     is worked out again.
-- Run ONCE in Supabase -> SQL Editor (after update 16). Safe to run again.
-- Existing entries are not changed.
-- =====================================================================

-- ---------- 1. Edit history ----------
create table if not exists public.movement_edits (
  id          bigint generated always as identity primary key,
  movement_id bigint not null,          -- kept even after the entry is removed
  code        text,
  action      text not null default 'edit' check (action in ('edit', 'remove')),
  changes     jsonb not null,           -- edit: { field: { "from": old, "to": new } }; remove: the whole entry
  reason      text,
  edited_by   uuid default auth.uid() references public.profiles(id) on delete set null,
  edited_at   timestamptz not null default now()
);
create index if not exists movement_edits_move_idx on public.movement_edits (movement_id, edited_at desc);
create index if not exists movement_edits_at_idx   on public.movement_edits (edited_at desc);

alter table public.movements add column if not exists edit_count int not null default 0;
alter table public.movements add column if not exists edited_at  timestamptz;

-- ---------- 2. Edit an entry ----------
create or replace function public.edit_movement(p_id bigint, p_changes jsonb, p_reason text)
returns public.movements language plpgsql security definer set search_path = public as $$
declare
  m public.movements; n public.movements;
  admin boolean := public.is_admin();
  why text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g');
  k text; diff jsonb := '{}'::jsonb; a jsonb; b jsonb;
  is_out boolean; is_ret boolean;
  bal numeric; newbal numeric; gpid bigint; gpno text; went_out numeric; came_back numeric;
  fields constant text[] := array['qty', 'cost', 'party', 'designation', 'plant', 'place', 'doc_no', 'rack_no', 'note'];
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'P0001'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Nothing changed' using errcode = 'P0001';
  end if;
  if length(why) < 3 then
    raise exception 'Enter the reason for the change' using errcode = 'P0001';
  end if;

  select code into k from public.movements where id = p_id;
  if not found then raise exception 'Entry not found. It may have been removed.' using errcode = 'P0001'; end if;
  perform 1 from public.items where code = k for update;              -- same lock as a new stock entry
  select * into m from public.movements where id = p_id for update;
  if not found then raise exception 'Entry not found. It may have been removed.' using errcode = 'P0001'; end if;

  if not admin then
    if m.created_by is distinct from auth.uid() then
      raise exception 'You can only edit entries you saved. Ask an admin.' using errcode = 'P0001';
    end if;
    if m.created_at < now() - interval '24 hours' then
      raise exception 'This entry is more than 24 hours old. Ask an admin to edit it.' using errcode = 'P0001';
    end if;
    if p_changes ? 'qty' or p_changes ? 'cost' then
      raise exception 'Only an admin can change the quantity or cost per unit' using errcode = 'P0001';
    end if;
  end if;

  for k in select jsonb_object_keys(p_changes) loop
    if not (k = any(fields)) then
      raise exception '% cannot be edited. Remove the entry and enter it again.', k using errcode = 'P0001';
    end if;
  end loop;

  is_out := m.type = 'out';
  is_ret := m.type = 'in' and m.gate_pass_id is not null;   -- received back on a gate pass
  n := m;

  -- ----- Fields typed on every entry -----
  if p_changes ? 'doc_no'  then n.doc_no  := nullif(btrim(coalesce(p_changes->>'doc_no', '')), ''); end if;
  if p_changes ? 'rack_no' then n.rack_no := nullif(btrim(coalesce(p_changes->>'rack_no', '')), ''); end if;
  if p_changes ? 'note'    then n.note    := nullif(btrim(coalesce(p_changes->>'note', '')), ''); end if;
  if m.type = 'in' and not m.is_opening and n.rack_no is null then
    raise exception 'Rack number is compulsory on Stock IN' using errcode = 'P0001';
  end if;

  -- ----- Quantity -----
  if p_changes ? 'qty' then
    begin
      n.qty := (p_changes->>'qty')::numeric;
    exception when others then
      raise exception 'Enter a valid quantity' using errcode = 'P0001';
    end;
    if n.qty is null or n.qty <= 0 then raise exception 'Quantity must be more than 0' using errcode = 'P0001'; end if;
  end if;

  -- ----- Cost per unit (purchases and opening stock only) -----
  if p_changes ? 'cost' and (p_changes->>'cost') is distinct from (m.cost::text) then
    if is_out or is_ret then
      raise exception 'The cost of this entry is set automatically from the last purchase cost' using errcode = 'P0001';
    end if;
    begin
      n.cost := (p_changes->>'cost')::numeric;
    exception when others then
      raise exception 'Enter a valid cost per unit' using errcode = 'P0001';
    end;
    if n.cost is null or n.cost <= 0 then raise exception 'Cost per unit must be more than 0' using errcode = 'P0001'; end if;
  end if;

  -- ----- Vendor / issued to, designation, plant, place -----
  if p_changes ? 'party' then
    if is_ret then
      raise exception 'Goods received back on a gate pass take the person from the gate pass' using errcode = 'P0001';
    end if;
    n.party := nullif(regexp_replace(btrim(coalesce(p_changes->>'party', '')), '\s+', ' ', 'g'), '');
  end if;
  if (p_changes ? 'designation' or p_changes ? 'plant' or p_changes ? 'place') and not is_out then
    if (p_changes->>'designation') is distinct from m.designation
       or (p_changes->>'plant') is distinct from m.plant
       or (p_changes->>'place') is distinct from m.place then
      raise exception 'Designation, plant and place can only be changed on Stock OUT entries' using errcode = 'P0001';
    end if;
  end if;

  if is_out then
    if p_changes ? 'designation' then n.designation := nullif(regexp_replace(btrim(coalesce(p_changes->>'designation', '')), '\s+', ' ', 'g'), ''); end if;
    if p_changes ? 'plant'       then n.plant       := nullif(btrim(coalesce(p_changes->>'plant', '')), ''); end if;
    if p_changes ? 'place'       then n.place       := nullif(regexp_replace(btrim(coalesce(p_changes->>'place', '')), '\s+', ' ', 'g'), ''); end if;
    if n.party is null       then raise exception 'Enter who the goods were issued to' using errcode = 'P0001'; end if;
    if n.designation is null then raise exception 'Enter the designation' using errcode = 'P0001'; end if;
    if n.plant is null       then raise exception 'Choose the plant name' using errcode = 'P0001'; end if;

    -- Link the person and place registers (new names are added, as on a new entry)
    if n.party is distinct from m.party or n.designation is distinct from m.designation then
      n.person_id := public.person_for(n.party, n.designation);
      select name, designation into n.party, n.designation from public.people where id = n.person_id;
    end if;
    if n.place is distinct from m.place then
      n.place_id := public.place_for(n.place);
      if n.place_id is null then n.place := null;
      else select name into n.place from public.places where id = n.place_id; end if;
    end if;
  elsif not is_ret and n.party is distinct from m.party then
    -- Stock IN / opening stock: link the vendor register
    n.vendor_id := public.vendor_for(n.party);
    if n.vendor_id is not null then select name into n.party from public.vendors where id = n.vendor_id; end if;
  end if;

  -- ----- What actually changed -----
  a := to_jsonb(m); b := to_jsonb(n);
  foreach k in array fields loop
    if (a->k) is distinct from (b->k) then
      diff := diff || jsonb_build_object(k, jsonb_build_object('from', a->k, 'to', b->k));
    end if;
  end loop;
  if diff = '{}'::jsonb then raise exception 'Nothing changed' using errcode = 'P0001'; end if;

  -- ----- Quantity checks, as on a new entry -----
  if n.qty <> m.qty then
    select coalesce(sum(case when type = 'in' then qty else -qty end), 0) into bal
      from public.movements where code = m.code;
    newbal := bal + case when is_out then m.qty - n.qty else n.qty - m.qty end;
    if newbal < 0 then
      raise exception 'Not enough stock for this change: the balance would be % (now %)', newbal, bal using errcode = 'P0001';
    end if;

    if is_out then
      -- An OUT on a gate pass can't go below what has already come back on it
      select gi.gate_pass_id, g.gp_no into gpid, gpno
        from public.gate_pass_items gi join public.gate_passes g on g.id = gi.gate_pass_id
        where gi.movement_id = m.id;
      if gpid is not null then
        perform 1 from public.gate_passes where id = gpid for update;
        select coalesce(sum(mm.qty), 0) - m.qty + n.qty into went_out
          from public.gate_pass_items gi join public.movements mm on mm.id = gi.movement_id
          where gi.gate_pass_id = gpid and mm.code = m.code and mm.type = 'out';
        select coalesce(sum(qty), 0) into came_back
          from public.movements where gate_pass_id = gpid and code = m.code and type = 'in';
        if came_back > went_out then
          raise exception 'Gate pass %: % already came back, so the quantity out can''t be less than that', gpno, came_back using errcode = 'P0001';
        end if;
      end if;
    elsif is_ret then
      -- Received back on a gate pass: not more than went out on it
      select gp_no into gpno from public.gate_passes where id = m.gate_pass_id for update;
      select coalesce(sum(mm.qty), 0) into went_out
        from public.gate_pass_items gi join public.movements mm on mm.id = gi.movement_id
        where gi.gate_pass_id = m.gate_pass_id and mm.code = m.code and mm.type = 'out';
      select coalesce(sum(qty), 0) - m.qty + n.qty into came_back
        from public.movements where gate_pass_id = m.gate_pass_id and code = m.code and type = 'in';
      if came_back > went_out then
        raise exception 'Gate pass %: only % went out, so not more than that can come back', gpno, went_out using errcode = 'P0001';
      end if;
    end if;
  end if;

  -- ----- Save -----
  update public.movements set
    qty = n.qty, cost = n.cost,
    party = n.party, designation = n.designation, plant = n.plant, place = n.place,
    person_id = n.person_id, place_id = n.place_id, vendor_id = n.vendor_id,
    doc_no = n.doc_no, rack_no = n.rack_no, note = n.note,
    edit_count = m.edit_count + 1, edited_at = now()
  where id = m.id
  returning * into n;

  -- The latest purchase sets the product's last cost and rack
  if m.type = 'in' and not is_ret and not exists (
       select 1 from public.movements x
       where x.code = m.code and x.type = 'in' and x.gate_pass_id is null and x.id > m.id) then
    if diff ? 'cost' then update public.items set last_cost = n.cost where code = m.code; end if;
    if diff ? 'rack_no' and n.rack_no is not null then update public.items set rack_no = n.rack_no where code = m.code; end if;
  end if;

  insert into public.movement_edits (movement_id, code, action, changes, reason, edited_by)
  values (m.id, m.code, 'edit', diff, why, auth.uid());

  return n;
end $$;

-- ---------- 3. Remove an entry (admin, with a reason) ----------
create or replace function public.remove_movement(p_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare why text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g');
begin
  if not public.is_admin() then raise exception 'Only an admin can remove an entry' using errcode = 'P0001'; end if;
  if length(why) < 3 then raise exception 'Enter the reason for removing this entry' using errcode = 'P0001'; end if;
  perform set_config('app.remove_reason', why, true);
  delete from public.movements where id = p_id;
  if not found then raise exception 'Entry not found. It may have been removed already.' using errcode = 'P0001'; end if;
  perform set_config('app.remove_reason', '', true);
end $$;

-- Every removed entry is kept in the history (also when removed the old way)
create or replace function public.movement_log_remove()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.movement_edits (movement_id, code, action, changes, reason, edited_by)
  values (old.id, old.code, 'remove', to_jsonb(old), nullif(current_setting('app.remove_reason', true), ''), auth.uid());
  return old;
end $$;

drop trigger if exists movements_log_remove on public.movements;
create trigger movements_log_remove
  after delete on public.movements
  for each row execute function public.movement_log_remove();

-- ---------- 4. Indent worked out again when a linked quantity changes ----------
drop trigger if exists movements_indent_recalc on public.movements;
create trigger movements_indent_recalc
  after insert or delete or update of qty on public.movements
  for each row execute function public.indent_recalc();

-- ---------- 5. Security ----------
alter table public.movement_edits enable row level security;
drop policy if exists "staff read movement edits" on public.movement_edits;
create policy "staff read movement edits" on public.movement_edits for select to authenticated using (true);

grant select on public.movement_edits to authenticated;
revoke all on public.movement_edits from anon;
grant all on public.movement_edits to service_role;

revoke execute on function public.edit_movement(bigint, jsonb, text) from public, anon;
revoke execute on function public.remove_movement(bigint, text)      from public, anon;
grant  execute on function public.edit_movement(bigint, jsonb, text) to authenticated;
grant  execute on function public.remove_movement(bigint, text)      to authenticated;

-- =====================================================================
-- Update 18: Product code (optional)
--   * Each product can have a product code, separate from its barcode.
--   * Entered on Stock IN, Opening stock and Edit product. Not required.
--   * Staff can set it during Stock IN / Opening stock through
--     set_item_product_code; admins can also change or clear it in
--     Edit product.
-- Run ONCE in Supabase -> SQL Editor (after update 17). Safe to run again.
-- Existing products are not changed.
-- =====================================================================

alter table public.items add column if not exists product_code text;

create index if not exists items_product_code_idx on public.items (lower(product_code));

-- Stock balance: same columns as before, product code added at the end
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(t.total_in, 0)  as total_in,
       coalesce(t.total_out, 0) as total_out,
       coalesce(t.total_in, 0) - coalesce(t.total_out, 0) as balance,
       i.critical,
       t.opening_qty,
       t.opening_at,
       i.product_code
from public.items i
left join public.item_totals t on t.code = i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;

-- Staff can set the product code during a stock entry (only this field)
create or replace function public.set_item_product_code(p_code text, p_product_code text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  update public.items set product_code = nullif(trim(p_product_code), '') where code = p_code;
  if not found then
    raise exception 'Product % not found', p_code;
  end if;
end;
$$;

revoke all on function public.set_item_product_code(text, text) from public, anon;
grant execute on function public.set_item_product_code(text, text) to authenticated;

-- =====================================================================
-- More than one barcode for a product (update 19)
-- =====================================================================
create table if not exists public.item_barcodes (
  barcode    text primary key check (barcode <> ''),
  code       text not null references public.items(code) on update cascade on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id)
);
create index if not exists item_barcodes_code_idx on public.item_barcodes (code);

alter table public.item_barcodes enable row level security;
drop policy if exists "staff read item barcodes"   on public.item_barcodes;
drop policy if exists "staff add item barcodes"    on public.item_barcodes;
drop policy if exists "admin delete item barcodes" on public.item_barcodes;
create policy "staff read item barcodes"   on public.item_barcodes for select to authenticated using (true);
create policy "staff add item barcodes"    on public.item_barcodes for insert to authenticated with check (created_by = auth.uid());
create policy "admin delete item barcodes" on public.item_barcodes for delete to authenticated using (public.is_admin());
grant select, insert, delete on public.item_barcodes to authenticated;
revoke all on public.item_barcodes from anon;

-- ---------- An extra barcode can't already be a product's barcode ----------
create or replace function public.item_barcode_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare owner_name text; owner_code text;
begin
  new.barcode := trim(new.barcode);
  if new.barcode = '' then
    raise exception 'Barcode is empty' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.items where code = new.code) then
    raise exception 'Product % not found', new.code using errcode = 'P0001';
  end if;
  select code, name into owner_code, owner_name from public.items where code = new.barcode;
  if found then
    if owner_code = new.code then
      raise exception 'Barcode % is already the main barcode of %', new.barcode, owner_name using errcode = 'P0001';
    end if;
    raise exception 'Barcode % is already registered as %', new.barcode, owner_name using errcode = 'P0001';
  end if;
  select i.name into owner_name from public.item_barcodes b join public.items i on i.code = b.code
    where b.barcode = new.barcode and (tg_op = 'INSERT' or b.barcode <> old.barcode);
  if found then
    raise exception 'Barcode % is already linked to %', new.barcode, owner_name using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists item_barcodes_check on public.item_barcodes;
create trigger item_barcodes_check
  before insert or update on public.item_barcodes
  for each row execute function public.item_barcode_check();

-- ---------- A new product's barcode can't already be an extra barcode ----------
create or replace function public.item_code_not_extra()
returns trigger language plpgsql security definer set search_path = public as $$
declare owner_name text;
begin
  if tg_op = 'UPDATE' and new.code = old.code then
    return new;
  end if;
  select i.name into owner_name from public.item_barcodes b join public.items i on i.code = b.code
    where b.barcode = new.code;
  if found then
    raise exception 'Barcode % is already linked to %', new.code, owner_name using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists items_code_not_extra on public.items;
create trigger items_code_not_extra
  before insert or update of code on public.items
  for each row execute function public.item_code_not_extra();

-- ---------- Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.item_barcodes;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- Stock value by vendor (update 20)
-- =====================================================================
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

-- =====================================================================
-- One opening entry per barcode, and merging products (update 21)
-- =====================================================================
drop index if exists public.movements_one_opening_per_item;
create unique index if not exists movements_one_opening_per_barcode
  on public.movements (code, coalesce(scanned_barcode, code)) where is_opening;

-- ---------- 2. Merge products into one (admin only; also used for later merges) ----------
create or replace function public.merge_products(p_keep text, p_from text[], p_name text default null)
returns void language plpgsql security definer set search_path = public as $$
declare f text; k public.items; s public.items;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an admin can merge products' using errcode = 'P0001';
  end if;
  select * into k from public.items where code = p_keep for update;
  if not found then
    raise exception 'Product % not found', p_keep using errcode = 'P0001';
  end if;

  foreach f in array p_from loop
    continue when f = p_keep;
    select * into s from public.items where code = f for update;
    if not found then
      raise exception 'Product % not found', f using errcode = 'P0001';
    end if;
    if lower(trim(coalesce(s.unit, ''))) <> lower(trim(coalesce(k.unit, ''))) then
      raise exception '% is in % but % is in %: units must match', s.name, s.unit, k.name, k.unit using errcode = 'P0001';
    end if;

    -- Entries remember the barcode they were made with, so its lots stay its own
    update public.movements set scanned_barcode = f where code = f and scanned_barcode is null;
    update public.movements set code = p_keep where code = f;
    update public.indents set code = p_keep where code = f;
    update public.movement_edits set code = p_keep where code = f;
    update public.item_barcodes set code = p_keep where code = f;

    update public.items set
      min_stock    = greatest(coalesce(min_stock, 0), coalesce(s.min_stock, 0)),
      critical     = coalesce(critical, false) or coalesce(s.critical, false),
      product_code = coalesce(product_code, s.product_code)
    where code = p_keep;

    delete from public.items where code = f;
    insert into public.item_barcodes (barcode, code) values (f, p_keep);
  end loop;

  if nullif(trim(p_name), '') is not null then
    update public.items set name = trim(p_name) where code = p_keep;
  end if;
  update public.indents i set product_name = it.name from public.items it where it.code = p_keep and i.code = p_keep;

  -- Last cost = latest purchase of any of its barcodes
  update public.items set last_cost = coalesce((
    select m.cost from public.movements m
    where m.code = p_keep and m.type = 'in' and m.gate_pass_id is null and m.cost is not null
    order by m.created_at desc, m.id desc limit 1), last_cost)
  where code = p_keep;

  perform public.rebuild_lots(p_keep);
  perform public.item_totals_rebuild(p_keep);
end $$;

revoke all on function public.merge_products(text, text[], text) from public, anon;
grant execute on function public.merge_products(text, text[], text) to authenticated;

-- =====================================================================
-- Update 22: Stock by rack
--   * One product can be kept on several racks. The app keeps the stock
--     of every product on every rack.
--   * Stock IN puts the quantity on the rack typed (as before).
--   * Stock OUT asks which rack the goods were taken from, and can't take
--     more than that rack holds.
--   * New "Move between racks": moves stock from one rack to another.
--     Total stock and stock value don't change.
--   * Opening stock: one entry per barcode per rack (was: per barcode).
--   * Stock OUT entries saved before this update are taken from the racks
--     of the stock they used up (oldest first), so the racks add up to the
--     stock balance from day one.
--   * Rack numbers are compared without caring about capitals or spaces.
-- Run ONCE in Supabase -> SQL Editor (after update 21), at a time when
-- nobody is saving an entry. Safe to run again. Existing entries are not
-- changed.
-- =====================================================================

do $$ begin
  if to_regclass('public.lot_use') is null then
    raise exception 'Run update 20 (and 21) first';
  end if;
end $$;

-- ---------- 1. Rack number in one standard form ----------
create or replace function public.rack_key(p text)
returns text language sql immutable as $$
  select nullif(upper(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')), '')
$$;

-- ---------- 2. Stock OUT entries that name the rack they came from ----------
-- Older Stock OUT entries kept the product's rack quietly; they don't count as "taken from" it.
alter table public.movements add column if not exists rack_set boolean not null default false;

-- ---------- 3. Moves between racks ----------
create table if not exists public.rack_moves (
  id            bigint generated always as identity primary key,
  code          text not null references public.items(code) on update cascade,
  from_rack     text,                    -- null = stock without a rack number
  to_rack       text not null,
  qty           numeric not null check (qty > 0),
  note          text,
  created_by    uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  removed_at    timestamptz,
  removed_by    uuid references public.profiles(id) on delete set null,
  remove_reason text
);
create index if not exists rack_moves_code_idx on public.rack_moves (code, created_at desc);

alter table public.rack_moves enable row level security;
drop policy if exists "staff read rack moves" on public.rack_moves;
create policy "staff read rack moves" on public.rack_moves for select to authenticated using (true);
grant select on public.rack_moves to authenticated;
revoke all on public.rack_moves from anon;

-- ---------- 4. Stock on each rack ----------
create or replace view public.rack_stock with (security_invoker = true) as
select code, rack_no, sum(qty) as qty
from (
  -- Every Stock IN, gate pass return and opening stock: onto its rack
  select m.code, public.rack_key(m.rack_no) as rack_no, m.qty
  from public.movements m where m.type = 'in'
  union all
  -- Stock OUT that names its rack
  select m.code, public.rack_key(m.rack_no), -m.qty
  from public.movements m where m.type = 'out' and m.rack_set
  union all
  -- Older Stock OUT: off the racks of the stock it used up
  select i.code, public.rack_key(i.rack_no), -u.qty
  from public.lot_use u
  join public.movements o on o.id = u.out_id and o.type = 'out' and not o.rack_set
  join public.movements i on i.id = u.in_id
  union all
  -- Older Stock OUT not matched to any stock: off the rack it kept
  select o.code, public.rack_key(o.rack_no), -(o.qty - coalesce(u.used, 0))
  from public.movements o
  left join (select out_id, sum(qty) as used from public.lot_use group by out_id) u on u.out_id = o.id
  where o.type = 'out' and not o.rack_set and o.qty > coalesce(u.used, 0)
  union all
  select r.code, r.from_rack, -r.qty from public.rack_moves r where r.removed_at is null
  union all
  select r.code, r.to_rack, r.qty from public.rack_moves r where r.removed_at is null
) x
group by code, rack_no;

grant select on public.rack_stock to authenticated;
revoke all on public.rack_stock from anon;

-- ---------- 4b. Lots show their rack (Stock OUT takes the rack of the scanned barcode without asking when it is clear) ----------
create or replace view public.lot_balance with (security_invoker = true) as
select i.id, i.code, i.created_at, i.party as vendor, i.vendor_id,
       coalesce(i.scanned_barcode, i.code) as barcode,
       i.is_opening, i.gate_pass_id, i.doc_no, i.qty,
       coalesce(i.cost, it.last_cost) as cost,
       i.qty - coalesce(u.used, 0) as left_qty,
       public.rack_key(i.rack_no) as rack_no
from public.movements i
join public.items it on it.code = i.code
left join (select in_id, sum(qty) as used from public.lot_use group by in_id) u on u.in_id = i.id
where i.type = 'in';

grant select on public.lot_balance to authenticated;
revoke all on public.lot_balance from anon;

create or replace function public.rack_left(p_code text, p_rack text)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select qty from public.rack_stock
                   where code = p_code and rack_no is not distinct from public.rack_key(p_rack)), 0)
$$;
revoke all on function public.rack_left(text, text) from public, anon;
grant execute on function public.rack_left(text, text) to authenticated;

-- ---------- 5. Rack number tidied on every entry; a Stock OUT always names its rack ----------
create or replace function public.movement_rack_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.rack_no := public.rack_key(new.rack_no);
    new.rack_set := new.type = 'out';
  elsif new.rack_no is distinct from old.rack_no then
    new.rack_no := public.rack_key(new.rack_no);
    if new.type = 'out' then new.rack_set := true; end if;   -- rack chosen when the entry was edited
  end if;
  return new;
end $$;

drop trigger if exists movements_rack_prepare on public.movements;
create trigger movements_rack_prepare
  before insert or update of rack_no on public.movements
  for each row execute function public.movement_rack_prepare();

-- ---------- 6. No rack can go below zero ----------
create or replace function public.movement_rack_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare r text; left_qty numeric; un text;
begin
  if coalesce(current_setting('app.lots_busy', true), 'off') = 'on' then return null; end if;

  if tg_op = 'INSERT' then
    if new.type <> 'out' then return null; end if;
    left_qty := public.rack_left(new.code, new.rack_no);
    if left_qty < 0 then
      select unit into un from public.items where code = new.code;
      raise exception 'Not enough stock on %: only % % there',
        coalesce('rack ' || new.rack_no, 'stock without a rack number'), left_qty + new.qty, un using errcode = 'P0001';
    end if;
    return null;
  end if;

  -- An entry was edited (a merge of products is not checked here)
  if new.code is distinct from old.code then return null; end if;
  if new.qty = old.qty and new.rack_no is not distinct from old.rack_no and new.rack_set = old.rack_set then return null; end if;
  if new.type = 'out' and not new.rack_set then return null; end if;   -- older Stock OUT: the total balance check covers it
  foreach r in array array[old.rack_no, new.rack_no] loop
    left_qty := public.rack_left(new.code, r);
    if left_qty < 0 then
      raise exception 'Not enough stock on % for this change: it would go to %',
        coalesce('rack ' || public.rack_key(r), 'stock without a rack number'), left_qty using errcode = 'P0001';
    end if;
  end loop;
  return null;
end $$;

drop trigger if exists movements_rack_guard on public.movements;
create trigger movements_rack_guard
  after insert or update on public.movements
  for each row execute function public.movement_rack_guard();

-- ---------- 7. Move stock between racks ----------
create or replace function public.move_rack(p_code text, p_from text, p_to text, p_qty numeric, p_note text default null)
returns public.rack_moves language plpgsql security definer set search_path = public as $$
declare f text := public.rack_key(p_from); t text := public.rack_key(p_to); left_qty numeric; un text; r public.rack_moves;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'P0001'; end if;
  select unit into un from public.items where code = p_code for update;   -- same lock as a stock entry
  if not found then raise exception 'Product % not found', p_code using errcode = 'P0001'; end if;
  if t is null then raise exception 'Enter the rack to move to' using errcode = 'P0001'; end if;
  if f is not distinct from t then raise exception 'Choose two different racks' using errcode = 'P0001'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be more than 0' using errcode = 'P0001'; end if;
  left_qty := public.rack_left(p_code, f);
  if p_qty > left_qty then
    raise exception 'Not enough stock on %: only % % there', coalesce('rack ' || f, 'stock without a rack number'), left_qty, un using errcode = 'P0001';
  end if;
  insert into public.rack_moves (code, from_rack, to_rack, qty, note)
  values (p_code, f, t, p_qty, nullif(regexp_replace(btrim(coalesce(p_note, '')), '\s+', ' ', 'g'), ''))
  returning * into r;
  return r;
end $$;

revoke all on function public.move_rack(text, text, text, numeric, text) from public, anon;
grant execute on function public.move_rack(text, text, text, numeric, text) to authenticated;

-- Undo a wrong move (admin, with a reason; the move stays in the history as removed)
create or replace function public.remove_rack_move(p_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.rack_moves; why text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'); left_qty numeric;
begin
  if not public.is_admin() then raise exception 'Only an admin can undo a rack move' using errcode = 'P0001'; end if;
  if length(why) < 3 then raise exception 'Enter the reason' using errcode = 'P0001'; end if;
  select * into r from public.rack_moves where id = p_id;
  if not found or r.removed_at is not null then raise exception 'Rack move not found. It may have been undone already.' using errcode = 'P0001'; end if;
  perform 1 from public.items where code = r.code for update;
  left_qty := public.rack_left(r.code, r.to_rack);
  if left_qty < r.qty then
    raise exception 'Only % left on rack %, so this move can''t be undone', left_qty, r.to_rack using errcode = 'P0001';
  end if;
  update public.rack_moves set removed_at = now(), removed_by = auth.uid(), remove_reason = why where id = p_id;
end $$;

revoke all on function public.remove_rack_move(bigint, text) from public, anon;
grant execute on function public.remove_rack_move(bigint, text) to authenticated;

-- ---------- 8. Opening stock: one entry per barcode per rack ----------
drop index if exists public.movements_one_opening_per_item;
drop index if exists public.movements_one_opening_per_barcode;
create unique index if not exists movements_one_opening_per_rack
  on public.movements (code, coalesce(scanned_barcode, code), coalesce(public.rack_key(rack_no), '')) where is_opening;

-- ---------- 9. Opening stock check: same barcode and same rack (replaces the update-16 version) ----------
create or replace function public.movement_prepare()
returns trigger language plpgsql security definer set search_path = public as $$
declare ind public.indents; gp public.gate_passes; went_out numeric; came_back numeric; iname text;
        enabled boolean; prev_qty numeric; prev_at timestamptz; prev_by text; prev_unit text;
begin
  if new.type = 'out' then
    new.indent_id := null;
    new.gate_pass_id := null;
    new.is_opening := false;
    select last_cost into new.cost from public.items where code = new.code;   -- value OUT at last purchase cost
    return new;
  end if;

  -- ----- Opening stock -----
  if new.is_opening then
    select opening_stock_enabled into enabled from public.app_settings where id = 1;
    if not coalesce(enabled, true) then
      raise exception 'Opening stock entry is switched off. Ask an admin to switch it on.' using errcode = 'P0001';
    end if;
    if new.indent_id is not null or new.gate_pass_id is not null then
      raise exception 'Opening stock is not linked to an indent or a gate pass' using errcode = 'P0001';
    end if;
    if public.rack_key(new.rack_no) is null then
      raise exception 'Enter the rack number' using errcode = 'P0001';
    end if;
    -- Cost per unit is compulsory on opening stock (update 15)
    if new.cost is null or new.cost <= 0 then
      raise exception 'Enter the cost per unit for opening stock (more than 0)' using errcode = 'P0001';
    end if;

    perform 1 from public.items where code = new.code for update;   -- lock this item
    if not found then
      raise exception 'Product % not found', new.code using errcode = 'P0001';
    end if;

    select m.qty, m.created_at, coalesce(p.full_name, 'someone'), i.unit
      into prev_qty, prev_at, prev_by, prev_unit
      from public.movements m
      join public.items i on i.code = m.code
      left join public.profiles p on p.id = m.created_by
      where m.code = new.code and m.is_opening
        and coalesce(m.scanned_barcode, m.code) = coalesce(new.scanned_barcode, new.code)
        and public.rack_key(m.rack_no) is not distinct from public.rack_key(new.rack_no)
      limit 1;
    if found then
      raise exception 'Opening stock on rack % already entered by % on % (% %). Ask an admin to remove it if it is wrong.',
        coalesce(public.rack_key(new.rack_no), '(none)'), prev_by, to_char(prev_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'), prev_qty, prev_unit
        using errcode = 'P0001';
    end if;

    -- Vendor name and invoice / GRN no. are kept; the vendor is linked by the vendor trigger
    return new;
  end if;

  -- ----- Stock IN -----
  if new.indent_id is not null and new.gate_pass_id is not null then
    raise exception 'Choose either an indent or a gate pass, not both' using errcode = 'P0001';
  end if;

  -- A product that already has stock entries must come in against an indent or a gate pass;
  -- a new product must come in against an indent
  if new.indent_id is null and new.gate_pass_id is null then
    if exists (select 1 from public.movements where code = new.code) then
      raise exception 'This product is already registered: choose an indent or a gate pass' using errcode = 'P0001';
    end if;
    raise exception 'A new product must come in against an indent: choose the indent' using errcode = 'P0001';
  end if;

  if new.indent_id is not null then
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

  if new.gate_pass_id is not null then
    select * into gp from public.gate_passes where id = new.gate_pass_id for update;   -- lock: two people can't over-receive
    if not found then
      raise exception 'Gate pass not found' using errcode = 'P0001';
    end if;
    select coalesce(sum(m.qty), 0) into went_out
      from public.gate_pass_items gi join public.movements m on m.id = gi.movement_id
      where gi.gate_pass_id = gp.id and m.code = new.code and m.type = 'out';
    if went_out = 0 then
      select name into iname from public.items where code = new.code;
      raise exception 'Gate pass % does not have % on it', gp.gp_no, coalesce(iname, new.code) using errcode = 'P0001';
    end if;
    select coalesce(sum(qty), 0) into came_back
      from public.movements where gate_pass_id = gp.id and code = new.code and type = 'in';
    if came_back + new.qty > went_out then
      raise exception 'Gate pass %: only % can come back (% went out, % already received)',
        gp.gp_no, went_out - came_back, went_out, came_back using errcode = 'P0001';
    end if;
    -- Returned goods are valued at the item's last cost, not a new purchase price
    select last_cost into new.cost from public.items where code = new.code;
  end if;
  return new;
end $$;

drop trigger if exists movements_prepare on public.movements;
create trigger movements_prepare
  before insert on public.movements
  for each row execute function public.movement_prepare();

-- ---------- 10. Merging products also moves their rack moves ----------
create or replace function public.merge_products(p_keep text, p_from text[], p_name text default null)
returns void language plpgsql security definer set search_path = public as $$
declare f text; k public.items; s public.items;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an admin can merge products' using errcode = 'P0001';
  end if;
  select * into k from public.items where code = p_keep for update;
  if not found then
    raise exception 'Product % not found', p_keep using errcode = 'P0001';
  end if;

  foreach f in array p_from loop
    continue when f = p_keep;
    select * into s from public.items where code = f for update;
    if not found then
      raise exception 'Product % not found', f using errcode = 'P0001';
    end if;
    if lower(trim(coalesce(s.unit, ''))) <> lower(trim(coalesce(k.unit, ''))) then
      raise exception '% is in % but % is in %: units must match', s.name, s.unit, k.name, k.unit using errcode = 'P0001';
    end if;

    -- Entries remember the barcode they were made with, so its lots stay its own
    update public.movements set scanned_barcode = f where code = f and scanned_barcode is null;
    update public.movements set code = p_keep where code = f;
    update public.indents set code = p_keep where code = f;
    update public.movement_edits set code = p_keep where code = f;
    update public.item_barcodes set code = p_keep where code = f;
    update public.rack_moves set code = p_keep where code = f;

    update public.items set
      min_stock    = greatest(coalesce(min_stock, 0), coalesce(s.min_stock, 0)),
      critical     = coalesce(critical, false) or coalesce(s.critical, false),
      product_code = coalesce(product_code, s.product_code)
    where code = p_keep;

    delete from public.items where code = f;
    insert into public.item_barcodes (barcode, code) values (f, p_keep);
  end loop;

  if nullif(trim(p_name), '') is not null then
    update public.items set name = trim(p_name) where code = p_keep;
  end if;
  update public.indents i set product_name = it.name from public.items it where it.code = p_keep and i.code = p_keep;

  -- Last cost = latest purchase of any of its barcodes
  update public.items set last_cost = coalesce((
    select m.cost from public.movements m
    where m.code = p_keep and m.type = 'in' and m.gate_pass_id is null and m.cost is not null
    order by m.created_at desc, m.id desc limit 1), last_cost)
  where code = p_keep;

  perform public.rebuild_lots(p_keep);
  perform public.item_totals_rebuild(p_keep);
end $$;

-- ---------- 11. Stock balance: same columns as before, racks holding stock added at the end ----------
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(t.total_in, 0)  as total_in,
       coalesce(t.total_out, 0) as total_out,
       coalesce(t.total_in, 0) - coalesce(t.total_out, 0) as balance,
       i.critical,
       t.opening_qty,
       t.opening_at,
       i.product_code,
       coalesce(v.stock_value, 0) as stock_value,
       r.racks
from public.items i
left join public.item_totals t on t.code = i.code
left join (
  select code, sum(left_qty * coalesce(cost, 0)) as stock_value
  from public.lot_balance where left_qty > 0 group by code
) v on v.code = i.code
left join (
  select code, string_agg(coalesce(rack_no, 'No rack'), ', ' order by qty desc, rack_no) as racks
  from public.rack_stock where qty > 0 group by code
) r on r.code = i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;

-- ---------- 12. Opening stock total adds up all opening entries of a product ----------
create or replace function public.item_totals_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and not new.is_opening then
    insert into public.item_totals as t (code, total_in, total_out)
    values (new.code,
            case when new.type = 'in'  then new.qty else 0 end,
            case when new.type = 'out' then new.qty else 0 end)
    on conflict (code) do update set
      total_in  = t.total_in  + excluded.total_in,
      total_out = t.total_out + excluded.total_out;
  elsif tg_op = 'DELETE' and not old.is_opening then
    update public.item_totals set
      total_in  = total_in  - case when old.type = 'in'  then old.qty else 0 end,
      total_out = total_out - case when old.type = 'out' then old.qty else 0 end
    where code = old.code;
  elsif tg_op = 'DELETE' then
    perform public.item_totals_rebuild(old.code);
  else   -- opening stock saved, or an entry changed: add the product up again
    perform public.item_totals_rebuild(new.code);
    if tg_op = 'UPDATE' and old.code is distinct from new.code then perform public.item_totals_rebuild(old.code); end if;
  end if;
  return null;
end $$;

select public.item_totals_rebuild(code) from public.items
where code in (select code from public.movements where is_opening group by code having count(*) > 1);
