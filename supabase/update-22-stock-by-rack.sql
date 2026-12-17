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
