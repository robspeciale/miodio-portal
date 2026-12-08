// Supabase client with the SECRET key, for server code only.
//
// The secret key skips row-level security, so it is used only where nobody
// is signed in and the server itself must write: the public routes the
// marketing site calls (newsletter, calculator, "email me my plan") and
// provider webhooks (Cal.com). Every use goes through a narrow database
// function or table right that migration 20261208001200 (and earlier ones)
// grant to service_role, and those writes land in the audit log.
//
// "server-only" makes the build fail if any browser code imports this file,
// so the key can never be shipped to a visitor.
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

export function createAdminClient(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  // Fail loudly (without printing either value) if the server is not set up.
  if (!url || !key) throw new Error("Supabase admin client is not configured");
  cached = createClient(url, key, {
    // No browser here: never store or refresh a sign-in session.
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return cached;
}
