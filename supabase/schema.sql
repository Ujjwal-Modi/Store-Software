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
-- AFTER creating your own login, make yourself admin (change the email):
--   update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'you@teakay.biz');
-- =====================================================================
