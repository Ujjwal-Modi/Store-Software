'use client';

import { useEffect, useState } from 'react';
import { supabase, configured } from '@/lib/supabase';
import Login from '@/components/Login';
import Register from '@/components/Register';

export default function Home() {
  const [session, setSession] = useState(undefined); // undefined = still checking

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (!configured) {
    return (
      <main className="band">
        <div className="wrap">
          <h1>Setup needed</h1>
          <p>
            Add <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> as environment
            variables (in <code>.env.local</code> on your computer, or in Vercel → Settings → Environment Variables),
            then redeploy.
          </p>
        </div>
      </main>
    );
  }
  if (session === undefined) return <main className="band"><p className="note">Loading…</p></main>;
  if (!session) return <Login />;
  return <Register session={session} />;
}
