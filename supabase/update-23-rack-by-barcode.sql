-- =====================================================================
-- Update 23: Stock of each barcode on each rack
--   * Every rack keeps its stock barcode by barcode, so the app knows
--     exactly which barcode is on which rack (no more best guess).
--   * Stock OUT takes the scanned barcode from the rack picked, and can't
--     take more of that barcode than the rack holds.
--   * Move between racks records which barcode was moved. Moves made before
--     this update are shared out to the barcodes that were on the rack at
--     that time (a move that held two barcodes becomes two moves).
--   * Goods back on a gate pass count as the barcode that went out on it
--     (Receive back opens the main barcode).
--   * Stock on each rack (all barcodes together) doesn't change.
-- Deploy the new code, then run ONCE in Supabase -> SQL Editor (after
-- update 22), at a time when nobody is saving an entry. Safe to run again.
-- The check at the end lists any barcode that comes out below zero on a
-- rack: correct those entries with Edit in the movement log.
-- =====================================================================

do $$ begin
  if to_regclass('public.rack_moves') is null then
    raise exception 'Run update 22 first';
  end if;
end $$;

-- ---------- 1. Barcode on rack moves ----------
alter table public.rack_moves add column if not exists barcode text;

-- ---------- 2. Every change of stock, barcode by barcode, rack by rack ----------
create or replace view public.rack_barcode_ledger with (security_invoker = true) as
-- Every Stock IN, gate pass return and opening stock: its barcode onto its rack
select m.code, coalesce(m.scanned_barcode, m.code) as barcode, public.rack_key(m.rack_no) as rack_no, m.qty, m.created_at as at
from public.movements m where m.type = 'in'
union all
-- Stock OUT that names its rack: the scanned barcode off that rack
select m.code, coalesce(m.scanned_barcode, m.code), public.rack_key(m.rack_no), -m.qty, m.created_at
from public.movements m where m.type = 'out' and m.rack_set
union all
-- Older Stock OUT: off the barcode and rack of the stock it used up
select o.code, coalesce(i.scanned_barcode, i.code), public.rack_key(i.rack_no), -u.qty, o.created_at
from public.lot_use u
join public.movements o on o.id = u.out_id and o.type = 'out' and not o.rack_set
join public.movements i on i.id = u.in_id
union all
-- Older Stock OUT not matched to any stock: off the barcode and rack it kept
select o.code, coalesce(o.scanned_barcode, o.code), public.rack_key(o.rack_no), -(o.qty - coalesce(u.used, 0)), o.created_at
from public.movements o
left join (select out_id, sum(qty) as used from public.lot_use group by out_id) u on u.out_id = o.id
where o.type = 'out' and not o.rack_set and o.qty > coalesce(u.used, 0)
union all
select r.code, coalesce(r.barcode, r.code), r.from_rack, -r.qty, r.created_at from public.rack_moves r where r.removed_at is null
union all
select r.code, coalesce(r.barcode, r.code), r.to_rack, r.qty, r.created_at from public.rack_moves r where r.removed_at is null;

grant select on public.rack_barcode_ledger to authenticated;
revoke all on public.rack_barcode_ledger from anon;

create or replace view public.rack_barcode_stock with (security_invoker = true) as
select code, barcode, rack_no, sum(qty) as qty
from public.rack_barcode_ledger
group by code, barcode, rack_no;

grant select on public.rack_barcode_stock to authenticated;
revoke all on public.rack_barcode_stock from anon;

-- Stock on each rack = all its barcodes together (same figures as update 22)
create or replace view public.rack_stock with (security_invoker = true) as
select code, rack_no, sum(qty) as qty
from public.rack_barcode_stock
group by code, rack_no;

grant select on public.rack_stock to authenticated;
revoke all on public.rack_stock from anon;

create or replace function public.rack_barcode_left(p_code text, p_barcode text, p_rack text)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(qty), 0) from public.rack_barcode_ledger
  where code = p_code and barcode = coalesce(nullif(btrim(p_barcode), ''), p_code)
    and rack_no is not distinct from public.rack_key(p_rack)
$$;
revoke all on function public.rack_barcode_left(text, text, text) from public, anon;
grant execute on function public.rack_barcode_left(text, text, text) to authenticated;

-- ---------- 3. Goods back on a gate pass: the barcode that went out on it ----------
create or replace function public.gate_pass_barcode(p_gp bigint, p_code text, p_barcode text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select bc from (
      select coalesce(o.scanned_barcode, o.code) as bc, sum(o.qty) as q
      from public.gate_pass_items gi join public.movements o on o.id = gi.movement_id
      where gi.gate_pass_id = p_gp and o.code = p_code and o.type = 'out'
      group by 1
    ) x
    order by (bc = coalesce(p_barcode, p_code)) desc, q desc, bc
    limit 1), coalesce(p_barcode, p_code))
$$;
revoke all on function public.gate_pass_barcode(bigint, text, text) from public, anon, authenticated;

create or replace function public.movement_gp_barcode()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'in' and new.gate_pass_id is not null then
    new.scanned_barcode := public.gate_pass_barcode(new.gate_pass_id, new.code, new.scanned_barcode);
  end if;
  return new;
end $$;

drop trigger if exists movements_gp_barcode on public.movements;
create trigger movements_gp_barcode
  before insert on public.movements
  for each row execute function public.movement_gp_barcode();

-- Gate pass returns already saved
do $$
declare r record; codes text[] := '{}';
begin
  perform set_config('app.lots_busy', 'on', true);
  for r in
    select m.id, m.code, public.gate_pass_barcode(m.gate_pass_id, m.code, m.scanned_barcode) as bc
    from public.movements m
    where m.type = 'in' and m.gate_pass_id is not null
      and public.gate_pass_barcode(m.gate_pass_id, m.code, m.scanned_barcode) is distinct from coalesce(m.scanned_barcode, m.code)
  loop
    update public.movements set scanned_barcode = r.bc where id = r.id;
    codes := array_append(codes, r.code);
  end loop;
  perform set_config('app.lots_busy', 'off', true);
  perform public.rebuild_lots(c) from (select distinct unnest(codes) as c) x;
end $$;

-- ---------- 4. Moves made before this update: share out to the barcodes on the rack ----------
-- Moves not shared out yet are marked '#pending' and left out while each move is worked out, oldest first.
update public.rack_moves set barcode = '#pending' where barcode is null and removed_at is null;
update public.rack_moves set barcode = code where barcode is null;   -- undone moves

do $$
declare mv record; b record; need numeric; take numeric; first boolean;
begin
  for mv in
    select * from public.rack_moves where barcode = '#pending' order by created_at, id
  loop
    need := mv.qty; first := true;
    for b in
      select l.barcode, sum(l.qty) as qty
      from public.rack_barcode_ledger l
      where l.code = mv.code and l.rack_no is not distinct from mv.from_rack
        and l.at <= mv.created_at and l.barcode <> '#pending'
      group by l.barcode
      having sum(l.qty) > 0
      -- barcodes later taken out from the rack moved to come first, then the main barcode
      order by (select coalesce(sum(o.qty), 0) from public.movements o
                where o.code = mv.code and o.type = 'out' and o.rack_set and o.created_at > mv.created_at
                  and public.rack_key(o.rack_no) is not distinct from mv.to_rack
                  and coalesce(o.scanned_barcode, o.code) = l.barcode) desc,
               (l.barcode = mv.code) desc, sum(l.qty) desc, l.barcode
    loop
      exit when need <= 0;
      take := least(need, b.qty);
      if first then
        update public.rack_moves set barcode = b.barcode, qty = take where id = mv.id;
        first := false;
      else
        insert into public.rack_moves (code, barcode, from_rack, to_rack, qty, note, created_by, created_at)
        values (mv.code, b.barcode, mv.from_rack, mv.to_rack, take, mv.note, mv.created_by, mv.created_at);
      end if;
      need := need - take;
    end loop;
    if first then
      update public.rack_moves set barcode = mv.code where id = mv.id;   -- nothing found: main barcode
    elsif need > 0 then
      insert into public.rack_moves (code, barcode, from_rack, to_rack, qty, note, created_by, created_at)
      values (mv.code, mv.code, mv.from_rack, mv.to_rack, need, mv.note, mv.created_by, mv.created_at);
    end if;
  end loop;
end $$;

-- ---------- 5. No barcode can go below zero on a rack ----------
create or replace function public.movement_rack_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare r text; bc text; left_qty numeric; un text;
begin
  if coalesce(current_setting('app.lots_busy', true), 'off') = 'on' then return null; end if;
  bc := coalesce(new.scanned_barcode, new.code);

  if tg_op = 'INSERT' then
    if new.type <> 'out' then return null; end if;
    left_qty := public.rack_barcode_left(new.code, bc, new.rack_no);
    if left_qty < 0 then
      select unit into un from public.items where code = new.code;
      raise exception 'Not enough stock of barcode % on %: only % % there',
        bc, coalesce('rack ' || new.rack_no, 'stock without a rack number'), left_qty + new.qty, un using errcode = 'P0001';
    end if;
    return null;
  end if;

  -- An entry was edited (a merge of products is not checked here)
  if new.code is distinct from old.code then return null; end if;
  if new.qty = old.qty and new.rack_no is not distinct from old.rack_no and new.rack_set = old.rack_set
     and new.scanned_barcode is not distinct from old.scanned_barcode then return null; end if;
  if new.type = 'out' and not new.rack_set then return null; end if;   -- older Stock OUT: the total balance check covers it
  foreach r in array array[old.rack_no, new.rack_no] loop
    left_qty := public.rack_barcode_left(new.code, bc, r);
    if left_qty < 0 then
      raise exception 'Not enough stock of barcode % on % for this change: it would go to %',
        bc, coalesce('rack ' || public.rack_key(r), 'stock without a rack number'), left_qty using errcode = 'P0001';
    end if;
  end loop;
  return null;
end $$;

-- ---------- 6. Move between racks: one barcode at a time ----------
drop function if exists public.move_rack(text, text, text, numeric, text);
create or replace function public.move_rack(p_code text, p_from text, p_to text, p_qty numeric, p_note text default null, p_barcode text default null)
returns public.rack_moves language plpgsql security definer set search_path = public as $$
declare f text := public.rack_key(p_from); t text := public.rack_key(p_to); bc text := nullif(btrim(coalesce(p_barcode, '')), '');
        n int; left_qty numeric; un text; r public.rack_moves;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'P0001'; end if;
  select unit into un from public.items where code = p_code for update;   -- same lock as a stock entry
  if not found then raise exception 'Product % not found', p_code using errcode = 'P0001'; end if;
  if t is null then raise exception 'Enter the rack to move to' using errcode = 'P0001'; end if;
  if f is not distinct from t then raise exception 'Choose two different racks' using errcode = 'P0001'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be more than 0' using errcode = 'P0001'; end if;
  if bc is null then   -- no barcode given: fine when the rack holds only one
    select count(*), min(barcode) into n, bc from public.rack_barcode_stock
      where code = p_code and rack_no is not distinct from f and qty > 0;
    if n > 1 then raise exception 'Choose the barcode to move' using errcode = 'P0001'; end if;
    bc := coalesce(bc, p_code);
  end if;
  left_qty := public.rack_barcode_left(p_code, bc, f);
  if p_qty > left_qty then
    raise exception 'Not enough stock of barcode % on %: only % % there', bc, coalesce('rack ' || f, 'stock without a rack number'), left_qty, un using errcode = 'P0001';
  end if;
  insert into public.rack_moves (code, barcode, from_rack, to_rack, qty, note)
  values (p_code, bc, f, t, p_qty, nullif(regexp_replace(btrim(coalesce(p_note, '')), '\s+', ' ', 'g'), ''))
  returning * into r;
  return r;
end $$;

revoke all on function public.move_rack(text, text, text, numeric, text, text) from public, anon;
grant execute on function public.move_rack(text, text, text, numeric, text, text) to authenticated;

create or replace function public.remove_rack_move(p_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.rack_moves; why text := regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'); left_qty numeric;
begin
  if not public.is_admin() then raise exception 'Only an admin can undo a rack move' using errcode = 'P0001'; end if;
  if length(why) < 3 then raise exception 'Enter the reason' using errcode = 'P0001'; end if;
  select * into r from public.rack_moves where id = p_id;
  if not found or r.removed_at is not null then raise exception 'Rack move not found. It may have been undone already.' using errcode = 'P0001'; end if;
  perform 1 from public.items where code = r.code for update;
  left_qty := public.rack_barcode_left(r.code, coalesce(r.barcode, r.code), r.to_rack);
  if left_qty < r.qty then
    raise exception 'Only % of barcode % left on rack %, so this move can''t be undone', left_qty, coalesce(r.barcode, r.code), r.to_rack using errcode = 'P0001';
  end if;
  update public.rack_moves set removed_at = now(), removed_by = auth.uid(), remove_reason = why where id = p_id;
end $$;

-- ---------- 7. Merging products keeps the barcode on rack moves ----------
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

    -- Entries and rack moves remember the barcode they were made with
    update public.movements set scanned_barcode = f where code = f and scanned_barcode is null;
    update public.rack_moves set barcode = f where code = f and barcode is null;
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

-- ---------- 8. Stock balance: same columns as before, barcode-by-rack switch added at the end ----------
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
       r.racks,
       true as rack_by_barcode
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

-- ---------- Check: any barcode below zero on a rack (should be none) ----------
select i.name, s.barcode, coalesce(s.rack_no, 'No rack') as rack, s.qty, i.unit
from public.rack_barcode_stock s join public.items i on i.code = s.code
where s.qty < 0
order by i.name, s.barcode, s.rack_no;
