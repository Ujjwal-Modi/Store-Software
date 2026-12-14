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
