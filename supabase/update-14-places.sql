-- =====================================================================
-- Update 14: Place register and Plants screen
--   * Places are kept in a register. On Stock OUT the Place box is a
--     search box with a drop-down list. A place that isn't in the
--     register yet is added to it automatically when the entry is saved.
--   * Goods received back on a gate pass take the plant and place they
--     went out to, so each plant shows stock issued and stock returned.
--   * Plants screen: every plant with its stock OUT / returned figures;
--     open a plant to filter its entries by place and person.
--   * Existing places typed on Stock OUT are added to the register, and
--     existing gate pass returns get their plant and place filled in.
-- Run ONCE in Supabase -> SQL Editor (after update 13), at a time when
-- nobody is saving an entry. Safe to run again. Quantities and values
-- of existing entries are not changed.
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
