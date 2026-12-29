// Does this person need a (new) set of recovery codes? Yes when they have
// none, or when the set is older than every app and key they have now: that
// happens after a recovery code removed the old ones. Adding a second app or
// key does not cancel the codes the person already saved.
// null: could not find out just now. Never treat that as "yes": making a new
// set would cancel a good one. Server only.
import "server-only";
import type { getAuth } from "@/lib/auth/session";
import { myMethods } from "@/lib/auth/two-factor";

type Supabase = Awaited<ReturnType<typeof getAuth>>["supabase"];

export async function recoveryCodesDue(supabase: Supabase): Promise<boolean | null> {
  const [{ apps, keys }, { data: codes, error }] = await Promise.all([
    myMethods(supabase),
    supabase.rpc("recovery_codes_status").single<{ created_at: string | null }>(),
  ]);
  if (error || apps.length + keys.length === 0) return null;
  if (!codes.created_at) return true;
  const oldest = Math.min(...[...apps, ...keys].map((m) => Date.parse(m.created_at)));
  return Date.parse(codes.created_at) < oldest;
}
