// SERVER ONLY. Never import this file from a 'use client' component.
// Uses the Supabase service-role (secret) key, which can create and change logins.
import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;

export const adminConfigured = Boolean(url && secret);

export const supabaseAdmin = adminConfigured
  ? createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

// Checks the caller's login token and that they are an admin.
// Returns { user } on success, or { error, status } to send back.
export async function requireAdmin(request) {
  if (!supabaseAdmin) {
    return { status: 500, error: 'Server is missing SUPABASE_SERVICE_ROLE_KEY. Add it in Vercel → Settings → Environment Variables and redeploy.' };
  }
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return { status: 401, error: 'Not signed in.' };

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user) return { status: 401, error: 'Your session has expired. Sign in again.' };

  const { data: prof } = await supabaseAdmin.from('profiles').select('role').eq('id', data.user.id).single();
  if (prof?.role !== 'admin') return { status: 403, error: 'Only admins can manage users.' };

  return { user: data.user };
}
