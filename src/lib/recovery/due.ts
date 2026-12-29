// Does this person need a (new) set of recovery codes? Yes when they have
// none, or when one of the set was used: using a code removes every app and
// key, so the person is starting over and gets a full set again. Adding or
// removing an app or key does not cancel the codes the person already saved.
// null: could not find out just now. Never treat that as "yes": making a new
// set would cancel a good one. Server only.
import "server-only";
import type { getAuth } from "@/lib/auth/session";
import { myMethods } from "@/lib/auth/two-factor";

type Supabase = Awaited<ReturnType<typeof getAuth>>["supabase"];

export async function recoveryCodesDue(supabase: Supabase): Promise<boolean | null> {
  const [{ apps, keys }, { data: codes, error }] = await Promise.all([
    myMethods(supabase),
    supabase.rpc("recovery_codes_status").single<{ total: number; remaining: number }>(),
  ]);
  if (error || apps.length + keys.length === 0) return null;
  return codes.total === 0 || codes.remaining < codes.total;
}
