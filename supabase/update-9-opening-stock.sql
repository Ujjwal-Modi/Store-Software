-- =====================================================================
-- Update 9: Opening stock
--   * Staff and admins can enter the stock already lying in the store,
--     one entry per product, without an indent or gate pass.
--   * Opening stock counts in the balance and stock value, but NOT in the
--     daily Stock IN figures or vendor reports.
--   * Cost per unit is required. It becomes the product's last cost only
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
    if new.cost is null or new.cost < 0 then
      raise exception 'Enter the cost per unit for opening stock' using errcode = 'P0001';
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
