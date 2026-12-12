// Who is chatting: the visitor's Supabase sign-in, usually anonymous.
//
// The site's chat signs the visitor in anonymously with the portal's
// Supabase project (supabase.auth.signInAnonymously() with the publishable
// key), so the visitor has a user id from the first message, and sends the
// access token as "Authorization: Bearer <token>". Supabase keeps the same
// user id when the visitor later confirms an email, so the chat stays theirs.
// Here the server asks Supabase Auth whether the token is genuine and whose
// it is. Anything off (missing, expired, forged) means "nobody".
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function visitorFrom(db: Pick<SupabaseClient, "auth">, authorization: string | null): Promise<string | null> {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9._-]{20,4096})$/)?.[1];
  if (!token) return null;
  try {
    const { data, error } = await db.auth.getUser(token);
    return error || !data.user ? null : data.user.id;
  } catch {
    return null;
  }
}
