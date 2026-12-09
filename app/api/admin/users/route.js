import { NextResponse } from 'next/server';
import { supabaseAdmin, requireAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

const fail = (status, error) => NextResponse.json({ error }, { status });

// GET /api/admin/users → list all logins with name, role and status
export async function GET(request) {
  const auth = await requireAdmin(request);
  if (auth.error) return fail(auth.status, auth.error);

  const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) return fail(500, error.message);
  const { data: profiles, error: pErr } = await supabaseAdmin.from('profiles').select('id, full_name, role');
  if (pErr) return fail(500, pErr.message);
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));

  const users = data.users
    .map((u) => ({
      id: u.id,
      email: u.email,
      full_name: byId[u.id]?.full_name || '',
      role: byId[u.id]?.role || 'staff',
      active: !(u.banned_until && new Date(u.banned_until) > new Date()),
      last_sign_in_at: u.last_sign_in_at,
      created_at: u.created_at,
    }))
    .sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email));

  return NextResponse.json({ users });
}

// POST /api/admin/users → create a new login
export async function POST(request) {
  const auth = await requireAdmin(request);
  if (auth.error) return fail(auth.status, auth.error);

  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const full_name = String(body.full_name || '').trim();
  const role = body.role === 'admin' ? 'admin' : 'staff';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Enter a valid email address.');
  if (password.length < 8) return fail(400, 'Password must be at least 8 characters.');
  if (!full_name) return fail(400, 'Enter the person’s name.');

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true, // can sign in straight away, no email verification needed
    user_metadata: { full_name },
  });
  if (error) {
    return fail(400, /already|registered|exists/i.test(error.message) ? 'A login with this email already exists.' : error.message);
  }

  // The database trigger creates the profile; set the name and role on it.
  const { error: upErr } = await supabaseAdmin
    .from('profiles')
    .upsert({ id: data.user.id, full_name, role }, { onConflict: 'id' });
  if (upErr) return fail(500, 'Login created, but saving name/role failed: ' + upErr.message);

  return NextResponse.json({ ok: true, id: data.user.id });
}
