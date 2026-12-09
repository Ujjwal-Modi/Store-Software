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

  const { data: prof, error: pErr } = await supabaseAdmin.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
  if (pErr) {
    return {
      status: 500,
      error: 'The server could not read the profiles table: ' + pErr.message
        + (/permission denied/i.test(pErr.message) ? '. Run supabase/update-5-server-access.sql in Supabase → SQL Editor.' : ''),
    };
  }
  if (prof?.role !== 'admin') {
    // Can't see the profile? Check the key really is the secret (service_role) key before blaming the user.
    const test = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (!test.error && !prof) {
      return { status: 403, error: 'Your login has no profile row in the database. Run the Step 5 SQL in the setup guide to make yourself admin.' };
    }
    if (test.error) {
      return {
        status: 500,
        error: 'SUPABASE_SERVICE_ROLE_KEY in Vercel is not the secret (service_role) key of this Supabase project. '
          + 'Copy the secret key from Supabase → Project Settings → API Keys, paste it in Vercel → Settings → Environment Variables, then Redeploy.',
      };
    }
    return { status: 403, error: 'Only admins can manage users.' };
  }

  return { user: data.user };
}
