-- =====================================================================
-- Update 5: let the server (secret / service_role key) use the tables
-- Fixes "Only admins can manage users" / "no profile row" when you ARE admin.
-- Run ONCE in Supabase -> SQL Editor. Safe to run again. No data is changed
-- except making sure your own login is an admin (edit the email below).
-- =====================================================================

-- 1. The server's secret key may read and write the app's tables
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- 2. Make sure your own login has a profile row and is admin  (CHANGE THE EMAIL)
insert into public.profiles (id, full_name, role)
select id, 'Ujjwal Modi', 'admin' from auth.users where email = 'you@teakay.biz'
on conflict (id) do update set role = 'admin';

-- 3. Check: your email should show role = admin
select u.email, p.full_name, p.role
from auth.users u left join public.profiles p on p.id = u.id
order by u.created_at;
