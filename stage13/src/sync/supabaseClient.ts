/** Stage 13: thin Supabase client wrapper. Only the browser-safe anon key is ever read here
 * (import.meta.env.VITE_*, Vite's standard client-exposed env convention) -- there is no
 * service-role key anywhere in this app, by design (see .env.example). Sign-in is optional;
 * the app works fully offline/guest without ever constructing this client.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null = null;

export function isSyncConfigured(): boolean {
  return !!(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSyncConfigured()) return null;
  if (!client) {
    client = createClient(import.meta.env.VITE_SUPABASE_URL as string, import.meta.env.VITE_SUPABASE_ANON_KEY as string, {
      // PKCE: the email-confirmation link returns ?code=... instead of #access_token=..., so it
      // never collides with this app's hash router (#home, #settings).
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
    });
  }
  return client;
}

/** Creates an account. When the project requires email confirmation (Supabase default), there
 * is no session yet: `needsConfirmation` tells the UI to ask the learner to check their inbox;
 * the confirmation link returns here with ?code=..., exchanged on the next start. */
export async function signUpWithPassword(email: string, password: string): Promise<{ error: string | null; needsConfirmation: boolean }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Sync is not configured on this deployment.', needsConfirmation: false };
  const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: `${location.origin}${location.pathname}` } });
  return { error: error?.message ?? null, needsConfirmation: !error && !data.session };
}

export async function signInWithPassword(email: string, password: string): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Sync is not configured on this deployment.' };
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  return { error: error?.message ?? null };
}

/** Removes the one-time ?code= (and any OAuth error params) from the address bar after the
 * client has consumed it, keeping the hash route. */
export function cleanAuthParamsFromUrl(): void {
  const url = new URL(location.href);
  let changed = false;
  for (const key of ['code', 'error', 'error_code', 'error_description']) {
    if (url.searchParams.has(key)) { url.searchParams.delete(key); changed = true; }
  }
  if (changed) history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

export async function signOut(): Promise<void> {
  const supabase = getSupabaseClient();
  await supabase?.auth.signOut();
}

export async function getCurrentUserId(): Promise<string | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}
