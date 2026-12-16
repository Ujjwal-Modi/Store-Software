-- =====================================================================
-- Update 19: More than one barcode for a product
--   * A product keeps its main barcode and can have extra barcodes
--     (for example the same product from another company).
--   * Scanning an extra barcode opens the product it belongs to, so
--     stock, indents and gate passes stay on that one product.
--   * A barcode can belong to only one product.
--   * Staff can link a barcode; only an admin can remove one.
-- Run ONCE in Supabase -> SQL Editor (after update 18). Safe to run again.
-- No data is changed.
-- =====================================================================

create table if not exists public.item_barcodes (
  barcode    text primary key check (barcode <> ''),
  code       text not null references public.items(code) on update cascade on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles(id)
);
create index if not exists item_barcodes_code_idx on public.item_barcodes (code);

alter table public.item_barcodes enable row level security;
drop policy if exists "staff read item barcodes"   on public.item_barcodes;
drop policy if exists "staff add item barcodes"    on public.item_barcodes;
drop policy if exists "admin delete item barcodes" on public.item_barcodes;
create policy "staff read item barcodes"   on public.item_barcodes for select to authenticated using (true);
create policy "staff add item barcodes"    on public.item_barcodes for insert to authenticated with check (created_by = auth.uid());
create policy "admin delete item barcodes" on public.item_barcodes for delete to authenticated using (public.is_admin());
grant select, insert, delete on public.item_barcodes to authenticated;
revoke all on public.item_barcodes from anon;

-- ---------- An extra barcode can't already be a product's barcode ----------
create or replace function public.item_barcode_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare owner_name text; owner_code text;
begin
  new.barcode := trim(new.barcode);
  if new.barcode = '' then
    raise exception 'Barcode is empty' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.items where code = new.code) then
    raise exception 'Product % not found', new.code using errcode = 'P0001';
  end if;
  select code, name into owner_code, owner_name from public.items where code = new.barcode;
  if found then
    if owner_code = new.code then
      raise exception 'Barcode % is already the main barcode of %', new.barcode, owner_name using errcode = 'P0001';
    end if;
    raise exception 'Barcode % is already registered as %', new.barcode, owner_name using errcode = 'P0001';
  end if;
  select i.name into owner_name from public.item_barcodes b join public.items i on i.code = b.code
    where b.barcode = new.barcode and (tg_op = 'INSERT' or b.barcode <> old.barcode);
  if found then
    raise exception 'Barcode % is already linked to %', new.barcode, owner_name using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists item_barcodes_check on public.item_barcodes;
create trigger item_barcodes_check
  before insert or update on public.item_barcodes
  for each row execute function public.item_barcode_check();

-- ---------- A new product's barcode can't already be an extra barcode ----------
create or replace function public.item_code_not_extra()
returns trigger language plpgsql security definer set search_path = public as $$
declare owner_name text;
begin
  if tg_op = 'UPDATE' and new.code = old.code then
    return new;
  end if;
  select i.name into owner_name from public.item_barcodes b join public.items i on i.code = b.code
    where b.barcode = new.code;
  if found then
    raise exception 'Barcode % is already linked to %', new.code, owner_name using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists items_code_not_extra on public.items;
create trigger items_code_not_extra
  before insert or update of code on public.items
  for each row execute function public.item_code_not_extra();

-- ---------- Live updates ----------
do $$ begin
  alter publication supabase_realtime add table public.item_barcodes;
exception when duplicate_object then null; end $$;
