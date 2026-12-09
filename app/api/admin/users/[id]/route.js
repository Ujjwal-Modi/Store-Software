import { NextResponse } from 'next/server';
import { supabaseAdmin, requireAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

const fail = (status, error) => NextResponse.json({ error }, { status });

// PATCH /api/admin/users/:id → change name, role, password, or turn access on/off
// Body can contain any of: { full_name, role, password, active }
export async function PATCH(request, { params }) {
  const auth = await requireAdmin(request);
  if (auth.error) return fail(auth.status, auth.error);

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const self = id === auth.user.id;

  // Protect against an admin locking themselves out
  if (self && body.role === 'staff') return fail(400, 'You can’t remove your own admin role. Ask another admin.');
  if (self && body.active === false) return fail(400, 'You can’t turn off your own login.');

  const profileChanges = {};
  if (typeof body.full_name === 'string') {
    const n = body.full_name.trim();
    if (!n) return fail(400, 'Name can’t be empty.');
    profileChanges.full_name = n;
  }
  if (body.role === 'admin' || body.role === 'staff') profileChanges.role = body.role;

  if (Object.keys(profileChanges).length) {
    const { error } = await supabaseAdmin.from('profiles').update(profileChanges).eq('id', id);
    if (error) return fail(500, error.message);
  }

  const authChanges = {};
  if (body.password !== undefined) {
    if (String(body.password).length < 8) return fail(400, 'Password must be at least 8 characters.');
    authChanges.password = String(body.password);
  }
  // "Turn off" blocks sign-in (about 100 years); "Turn on" lifts it. Their past entries stay in the log.
  if (body.active === false) authChanges.ban_duration = '876000h';
  if (body.active === true) authChanges.ban_duration = 'none';
  if (profileChanges.full_name) authChanges.user_metadata = { full_name: profileChanges.full_name };

  if (Object.keys(authChanges).length) {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(id, authChanges);
    if (error) return fail(400, error.message);
  }

  return NextResponse.json({ ok: true });
}
