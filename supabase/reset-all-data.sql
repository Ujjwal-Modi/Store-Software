-- =====================================================================
-- RESET: delete ALL stock data, keep users and logins.
--   Deletes: products, stock IN/OUT entries, indents, gate passes, vendors, people.
--   Keeps:   users (logins, names, admin/staff roles).
--   Numbering starts again from IND-00001 and GP-00001.
-- THIS CANNOT BE UNDONE. Download the CSVs first if you may need the old data.
-- Run in Supabase -> SQL Editor.
-- =====================================================================

truncate table
  public.gate_pass_items,
  public.gate_passes,
  public.movements,
  public.indents,
  public.items,
  public.vendors,
  public.people
restart identity;

-- Edit history (update 17)
do $$ begin
  truncate table public.movement_edits restart identity;
exception when undefined_table then null; end $$;

-- Opening stock entry switched back ON (update 9), so the counting can start again
do $$ begin
  update public.app_settings set opening_stock_enabled = true;
exception when undefined_table then null; end $$;

-- Check: every count should be 0, users should still be there
select
  (select count(*) from public.items)       as products,
  (select count(*) from public.movements)   as stock_entries,
  (select count(*) from public.indents)     as indents,
  (select count(*) from public.gate_passes) as gate_passes,
  (select count(*) from public.vendors)     as vendors,
  (select count(*) from public.people)      as people,
  (select count(*) from public.profiles)    as users;
