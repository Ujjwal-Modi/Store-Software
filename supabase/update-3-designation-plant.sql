-- =====================================================================
-- Update 3: Designation and Plant name on Stock OUT
-- Run ONCE in Supabase -> SQL Editor (only if you already ran schema.sql
-- before this update). Safe to run again. Existing data is untouched.
-- =====================================================================

alter table public.movements add column if not exists designation text;
alter table public.movements add column if not exists plant text;
