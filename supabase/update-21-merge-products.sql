-- =====================================================================
-- Update 21: Merge duplicate products (from the Product merge review sheet)
--   * 27 groups: the other products' barcodes become Other barcodes of
--     the main product, and all their entries, indents and edit history
--     move to it. Each Stock IN stays its own lot with its vendor, barcode
--     and cost, so Stock by vendor and stock value stay right.
--   * A product can now have one opening stock entry per barcode, so the
--     merged products keep each opening count at its own cost.
--   * The merged product keeps the higher low-stock level, the critical
--     mark if either had it, and the latest purchase cost.
-- Run ONCE in Supabase -> SQL Editor, AFTER updates 19 and 20.
-- All or nothing: if any product is missing or units differ, nothing
-- is changed and the error names the product.
-- =====================================================================

do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'movements' and column_name = 'scanned_barcode')
     or to_regclass('public.item_barcodes') is null then
    raise exception 'Run update 19 and update 20 first';
  end if;
end $$;

-- ---------- 1. One opening stock entry per barcode (was: per product) ----------
drop index if exists public.movements_one_opening_per_item;
create unique index if not exists movements_one_opening_per_barcode
  on public.movements (code, coalesce(scanned_barcode, code)) where is_opening;

-- ---------- 2. Merge products into one (admin only; also used for later merges) ----------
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

revoke all on function public.merge_products(text, text[], text) from public, anon;
grant execute on function public.merge_products(text, text[], text) to authenticated;

-- ---------- 3. The merges approved in the review sheet ----------
do $$ begin
  perform public.merge_products('7316573408222', array['7316579568685'], 'SKF BEARING 6212-2Z');
  perform public.merge_products('7316579630771', array['1240297532357'], 'SKF BEARING 32008 X/Q');
  perform public.merge_products('1511359232169', array['7045628844295'], 'NTN BEARING UC-206');
  perform public.merge_products('8915104954123', array['915124055143'], 'NTN BEARING UCP-210');
  perform public.merge_products('464970932011', array['6450289309735'], 'NTN BEARING UCFC-213');
  perform public.merge_products('7316571667034', array['9465861629880'], 'BEARING 6213-2Z');
  perform public.merge_products('7316471921113', array['4449498698932'], 'BEARING 6309-2Z');
  perform public.merge_products('9163068969201', array['7316571668352'], 'BEARING 6302-2Z');
  perform public.merge_products('2861126589209', array['7316571668468'], 'BEARING 6305-2Z');
  perform public.merge_products('8589049351769', array['1466260737374'], 'BEARING 32207');
  perform public.merge_products('9039569464605', array['8035359235106'], 'BEARING UCP-206');
  perform public.merge_products('2558404425630', array['NTNBEARINGJAPAN'], 'BEARING UCP-209');
  perform public.merge_products('5541350100118', array['1505875569052'], 'BEARING UCP-211');
  perform public.merge_products('4547359001648', array['3050246296364'], 'BEARING UCF-204');
  perform public.merge_products('4547359236804', array['7316571821825'], 'BEARING UCFC-204');
  perform public.merge_products('6187760264176', array['3366384808755'], 'DOMINO INK CARTRIDGE 2BK-125');
  perform public.merge_products('7316571667362', array['3715864630469', '51378242596'], 'BEARING 6205');
  perform public.merge_products('4054371394394', array['3663952022598'], 'BEARING 6214-2Z');
  perform public.merge_products('4637030142348', array['7316571665252'], 'BEARING 6209-2Z');
  perform public.merge_products('6176386801743', array['5970636425514'], 'BEARING 32012 X');
  perform public.merge_products('6925488432350', array['7351318007324'], 'NTN BEARING 23026');
  perform public.merge_products('1740909243006', array['9155691804949'], 'BEARING UCP-208');
  perform public.merge_products('1080963098771', array['6626140384975'], 'BOARD DUSTER');
  perform public.merge_products('10029695', array['8901255000147'], 'BATTERY AA');
  perform public.merge_products('5000394184916', array['89003169'], 'BATTERY AAA');
  perform public.merge_products('8901691015774', array['5000394118980'], 'BATTERY 9V');
  perform public.merge_products('8901057202411', array['8901057200523'], 'KANGARU PUNCHING MACHINE');
end $$;

-- ---------- 4. Check: the merged products, their barcodes and stock ----------
select s.name, s.code as main_barcode,
       (select string_agg(b.barcode, ', ' order by b.barcode) from public.item_barcodes b where b.code = s.code) as other_barcodes,
       s.balance, s.unit, round(s.stock_value, 2) as stock_value
from public.stock_balance s
where s.code in ('7316573408222', '7316579630771', '1511359232169', '8915104954123', '464970932011', '7316571667034', '7316471921113', '9163068969201', '2861126589209', '8589049351769', '9039569464605', '2558404425630', '5541350100118', '4547359001648', '4547359236804', '6187760264176', '7316571667362', '4054371394394', '4637030142348', '6176386801743', '6925488432350', '1740909243006', '1080963098771', '10029695', '5000394184916', '8901691015774', '8901057202411')
order by s.name;
