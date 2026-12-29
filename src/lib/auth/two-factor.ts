// The second-step methods a person has, and checking an app code.
// Server only. Both work with the person's own sign-in, never the secret key.
import "server-only";
import type { AuthError } from "@supabase/supabase-js";
import type { getAuth } from "./session";

type Supabase = Awaited<ReturnType<typeof getAuth>>["supabase"];

export type Method = { id: string; name: string | null; created_at: string };
export type Methods = { apps: Method[]; keys: Method[] };

// Supabase wants a different name for every method, so ones added without a
// name got the date and time as one ("Authenticator app 2026-12-08T..."). Those
// are not worth showing.
const shownName = (name: string | undefined) =>
  !name || /\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(name) ? null : name;

// Only finished (verified) methods.
export async function myMethods(supabase: Supabase): Promise<Methods> {
  const { data } = await supabase.auth.mfa.listFactors();
  const list = (type: "totp" | "webauthn"): Method[] =>
    (data?.all ?? [])
      .filter((f) => f.factor_type === type && f.status === "verified")
      .map((f) => ({ id: f.id, name: shownName(f.friendly_name), created_at: f.created_at }));
  return { apps: list("totp"), keys: list("webauthn") };
}

// Checks a 6-digit code against each of the person's authenticator apps:
// someone with two apps may type the code from either one.
export async function verifyAnyApp(supabase: Supabase, code: string): Promise<{ accessToken: string } | { error: AuthError | null }> {
  const { apps } = await myMethods(supabase);
  let last: AuthError | null = null;
  for (const app of apps) {
    const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId: app.id, code });
    if (!error) return { accessToken: data.access_token };
    last = error;
    // Anything but "wrong code" (such as too many tries) will not get better.
    if (error.code !== "mfa_verification_failed") break;
  }
  return { error: last };
}
