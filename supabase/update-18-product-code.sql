-- =====================================================================
-- Update 18: Product code (optional)
--   * Each product can have a product code, separate from its barcode.
--   * Entered on Stock IN, Opening stock and Edit product. Not required.
--   * Staff can set it during Stock IN / Opening stock through
--     set_item_product_code; admins can also change or clear it in
--     Edit product.
-- Run ONCE in Supabase -> SQL Editor (after update 17). Safe to run again.
-- Existing products are not changed.
-- =====================================================================

alter table public.items add column if not exists product_code text;

create index if not exists items_product_code_idx on public.items (lower(product_code));

-- Stock balance: same columns as before, product code added at the end
create or replace view public.stock_balance with (security_invoker = true) as
select i.code, i.name, i.unit, i.category, i.rack_no, i.min_stock, i.last_cost, i.created_at,
       coalesce(t.total_in, 0)  as total_in,
       coalesce(t.total_out, 0) as total_out,
       coalesce(t.total_in, 0) - coalesce(t.total_out, 0) as balance,
       i.critical,
       t.opening_qty,
       t.opening_at,
       i.product_code
from public.items i
left join public.item_totals t on t.code = i.code;

grant select on public.stock_balance to authenticated;
revoke all on public.stock_balance from anon;

-- Staff can set the product code during a stock entry (only this field)
create or replace function public.set_item_product_code(p_code text, p_product_code text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  update public.items set product_code = nullif(trim(p_product_code), '') where code = p_code;
  if not found then
    raise exception 'Product % not found', p_code;
  end if;
end;
$$;

revoke all on function public.set_item_product_code(text, text) from public, anon;
grant execute on function public.set_item_product_code(text, text) to authenticated;
