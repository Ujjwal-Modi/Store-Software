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
