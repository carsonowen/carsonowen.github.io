/**
 * The shared feed's Supabase project. The URL and publishable key are public by
 * design (they're in every page that uses them); what a signed-in person can
 * read is decided by row-level security in supabase/schema.sql.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

/** Null when the build has no Supabase settings (then the app explains, instead of crashing). */
export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'flipscore.auth' } }) : null;
