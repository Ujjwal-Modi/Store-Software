import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const configured = Boolean(url && key);

// The anon/publishable key is safe in the browser: Row Level Security in
// supabase/schema.sql decides what each logged-in user may read or write.
export const supabase = configured ? createClient(url, key) : null;
