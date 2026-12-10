-- =====================================================================
-- Update 6: Stock IN against a gate pass + Gate passes screen
--   * A Stock IN can be linked to a gate pass (goods coming back that
--     went out on that gate pass).
--   * A product that is already registered must be received against an
--     indent OR a gate pass (not both).
--   * Gate pass: the product must be on it, and the total received back
--     can never be more than the quantity that went out on it.
-- Run ONCE in Supabase -> SQL Editor. Safe to run again. No data is changed.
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
