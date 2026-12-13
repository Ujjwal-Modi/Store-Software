-- =====================================================================
-- Update 15: Cost per unit is compulsory on opening stock
--   * Opening stock can't be saved without a cost per unit, and the cost
--     must be more than 0 (same rule as Stock IN). This undoes update 13.
-- Run ONCE in Supabase -> SQL Editor (after update 14). Safe to run again.
-- Existing entries are not changed: opening stock already saved without
-- a cost keeps it that way (see the check query at the end).
-- =====================================================================

-- ---------- Checks before a movement is saved (replaces the update-13 version) ----------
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

-- Opening stock already saved without a cost (fix with admin Remove, then enter again):
-- select i.name, m.code, m.qty, m.created_at from public.movements m join public.items i on i.code = m.code
-- where m.is_opening and (m.cost is null or m.cost <= 0) order by i.name;
