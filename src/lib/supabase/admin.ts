// Supabase client with the SERVER SECRET KEY, for the few jobs the Build spec
// marks "Write: Server": creating alerts, recording sends, sending invites.
// This key skips row-level security, so:
//   * it is only ever used in server code ("server-only" stops it reaching a
//     browser bundle), and only after that code has made its own check;
//   * the database gives it narrow rights, table by table (see migrations).
// SUPABASE_SECRET_KEY lives in the server's environment, never in the browser.
import "server-only";
import { createClient } from "@supabase/supabase-js";

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set on the server");
  // No session: this client acts as the server, never as a signed-in person.
  return createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
}
