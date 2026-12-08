// Supabase client with the server's SECRET key, for work no signed-in person
// does: storing automation runs, registering the vault's public key, alerts,
// invitations, public capture forms and
// scheduled jobs. The secret key skips row-level security, so the database
// gives it only narrow rights and a few server-only functions.
// Never import this from a page or component that runs in the browser.
import "server-only";
import { createClient } from "@supabase/supabase-js";

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("Supabase server key is not configured");
  return createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
}
