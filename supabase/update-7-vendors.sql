-- =====================================================================
-- Update 7: Vendor register
--   * Every Stock IN (not a gate pass return) with a vendor name is linked
--     to a vendor. A name that isn't in the register yet is added to it
--     automatically.
--   * Vendors screen: vendor details, products bought from each vendor,
--     and all their stock IN entries.
--   * Existing stock IN entries are linked to vendors from their supplier name.
-- Run ONCE in Supabase -> SQL Editor (after update 6). Safe to run again.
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
