"use server";
// Server actions for two-factor recovery codes: making a set after an
// authenticator app is set up, making a new set from the security page, and
// signing in with a code when the authenticator app is lost.
//
// HOW A RECOVERY CODE SIGNS SOMEONE IN (the design, in plain words)
//   Supabase Auth only gives a sign-in two-factor strength ("aal2") after a
//   real check of a real factor (an authenticator code). Our database and
//   screens rely on that: staff see nothing below aal2. We never fake or mint
//   an aal2 token. So a recovery code works like this instead:
//     1. The person signs in as usual (password, link, Google or passkey):
//        normal strength, "aal1". The code screen offers "Use a recovery code".
//     2. Our server checks the code: at most 5 tries per 15 minutes, compared
//        in constant time against slow salted fingerprints (./codes.ts), and
//        marks it used, once (the database makes sure only one try can win).
//     3. With Supabase's admin API (the server's secret key) the server
//        REMOVES the person's lost authenticator app. A recovery code is
//        proof enough for that; it is what the code is for.
//     4. The person continues at aal1 with no authenticator, and goes straight
//        to setting up a new one: team members to the required setup screen
//        (nothing else opens until it is done), clients to Account security.
//        Setting up the new app is a real factor check, which gives aal2 the
//        normal way, and a fresh set of recovery codes.
//   Supabase's documentation says removing a verified factor signs the
//   person out of every session (newer Supabase Auth versions lower the
//   sessions to aal1 instead). Both are handled: if this session survived,
//   it is refreshed so its token says "no authenticator"; if not, the person
//   is signed out here and asked to sign in again, then set up a new app.
//   Every use and every new set writes an audit entry and sends a security
//   alert (the alert after the response, so it never slows the person down).
import { after } from "next/server";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getAuth } from "@/lib/auth/session";
import { readPortalClaims } from "@/lib/auth/claims";
import { homeFor, SETUP_2FA, SIGN_IN } from "@/lib/auth/route-for";
import { createAdminClient } from "@/lib/supabase/admin";
import { notify } from "@/lib/notifications/notify";
import { findMatch, hashCode, newCodes, normalizeCode } from "./codes";

export type RecoveryErrorKey =
  | "format" | "invalid" | "tooMany" | "needsCode" | "codeFormat" | "codeInvalid" | "generic";

export type RecoveryState = { error?: RecoveryErrorKey; codes?: string[] };

// What the "your recovery codes" page should show after an app is set up.
export type SetupResult =
  | { codes: string[] }        // a new set, to show once
  | { status: "current" }      // the set is newer than the newest app: already shown
  | { status: "needsCode" }    // a new set is due, but a fresh authenticator code is needed first
  | { status: "noApp" }        // no authenticator app: recovery codes do not apply
  | { error: "generic" };

type Supabase = Awaited<ReturnType<typeof getAuth>>["supabase"];

// Makes a new set: 10 codes, their slow fingerprints, and stores the
// fingerprints (the database refuses unless this session entered an
// authenticator code in the last 5 minutes). Returns the plain codes, which
// exist only in this reply to the browser and are never stored.
async function storeNewCodes(supabase: Supabase): Promise<RecoveryState> {
  const codes = newCodes();
  const hashes = await Promise.all(codes.map(hashCode));
  const { error } = await supabase.rpc("recovery_codes_issue", { p_hashes: hashes });
  // 42501 = "insufficient_privilege": no fresh code in this session.
  if (error) return { error: error.code === "42501" ? "needsCode" : "generic" };
  return { codes };
}

// Sends a security alert to the person after the response is sent.
// Best effort: a failed alert never undoes or blocks what just happened
// (the audit entry is already written by the database).
async function alertLater(userId: string, kind: "used" | "regenerated") {
  const t = await getTranslations("recovery.alert");
  const payload = { title: t(`${kind}Title`), body: t(`${kind}Body`), link: "/account/security" };
  after(async () => {
    try {
      await notify(userId, "security", payload);
    } catch {
      // Nothing to do: notifications may not be set up (for example no
      // server key in local development).
    }
  });
}

// ---------------------------------------------------------------------------
// After setting up an authenticator app (/account/recovery-codes)
// ---------------------------------------------------------------------------

// Called once when the recovery codes page opens. Every newly set up
// authenticator gets a fresh set of codes; opening the page again later does
// not make another set (the set is then newer than the newest app).
export async function issueAfterSetup(): Promise<SetupResult> {
  const { supabase, state } = await getAuth();
  if (!state.signedIn || state.viewingAs) return { error: "generic" };

  const [status, factors] = await Promise.all([
    supabase.rpc("recovery_codes_status").single<{ total: number; remaining: number; created_at: string | null }>(),
    supabase.auth.mfa.listFactors(),
  ]);
  if (status.error || factors.error) return { error: "generic" };
  const apps = factors.data.totp; // verified authenticator apps only
  if (apps.length === 0) return { status: "noApp" };
  const newestApp = Math.max(...apps.map((f) => Date.parse(f.created_at)));
  const setMade = status.data.created_at ? Date.parse(status.data.created_at) : 0;
  if (setMade >= newestApp) return { status: "current" };

  const made = await storeNewCodes(supabase);
  if (made.codes) return { codes: made.codes };
  return made.error === "needsCode" ? { status: "needsCode" } : { error: "generic" };
}

// ---------------------------------------------------------------------------
// A new set from the security page (needs a fresh authenticator code)
// ---------------------------------------------------------------------------

export async function regenerateCodes(_prev: RecoveryState, form: FormData): Promise<RecoveryState> {
  const code = String(form.get("code") ?? "").trim();
  if (!/^\d{6}$/.test(code)) return { error: "codeFormat" };
  const { supabase, claims, state } = await getAuth();
  if (!state.signedIn || !claims?.sub || state.viewingAs) return { error: "generic" };

  // The fresh check: a code from the person's authenticator app, right now.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp[0];
  if (!factor) return { error: "generic" };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) return { error: error.code === "mfa_verification_failed" || error.code === "mfa_challenge_expired" ? "codeInvalid" : "generic" };

  const made = await storeNewCodes(supabase);
  if (made.codes) await alertLater(String(claims.sub), "regenerated");
  return made;
}

// ---------------------------------------------------------------------------
// Signing in with a recovery code (both code screens)
// ---------------------------------------------------------------------------

export async function signInWithRecoveryCode(_prev: RecoveryState, form: FormData): Promise<RecoveryState> {
  const code = normalizeCode(String(form.get("code") ?? ""));
  if (!code) return { error: "format" };

  const { supabase, claims, state } = await getAuth();
  if (!state.signedIn || !claims?.sub) redirect(SIGN_IN);
  // Only for a sign-in that still owes its two-factor step.
  if (state.aal === "aal2") return { error: "generic" };
  const userId = String(claims.sub);

  // Only people with an authenticator app have anything to recover.
  const { data: own } = await supabase.auth.mfa.listFactors();
  if (!own || own.totp.length === 0) return { error: "generic" };

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return { error: "generic" };
  }

  // 1. Count this try; at most 5 per 15 minutes per person.
  const attempt = await admin.rpc("recovery_code_attempt", { p_user: userId });
  if (attempt.error) return { error: "generic" };
  if (attempt.data !== true) return { error: "tooMany" };

  // 2. Compare with the person's unused codes (constant time, see ./codes.ts).
  const unused = await admin.rpc("recovery_code_unused", { p_user: userId });
  if (unused.error) return { error: "generic" };
  const match = await findMatch(code, (unused.data ?? []) as { id: string; code_hash: string }[]);
  if (!match) return { error: "invalid" };

  // 3. Use it up, once (if two tries arrive together, only one wins).
  // The database writes the audit entry here.
  const redeemed = await admin.rpc("recovery_code_redeem", { p_user: userId, p_code: match });
  if (redeemed.error || typeof redeemed.data !== "number" || redeemed.data < 0) return { error: "invalid" };

  // 4. Remove the lost authenticator app(s) so a new one can be set up. If
  // this fails the code is already used; the person can try another one
  // (they have the rest of the set) or ask the team.
  const listed = await admin.auth.admin.mfa.listFactors({ userId });
  if (listed.error) return { error: "generic" };
  for (const f of listed.data.factors) {
    if ((f.factor_type as string) === "recovery_code") continue; // Supabase's own (not used here)
    const removed = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
    if (removed.error) return { error: "generic" };
  }
  await alertLater(userId, "used");

  // 5. Carry on at normal strength, straight to setting up a new app.
  const { data: fresh, error: refreshError } = await supabase.auth.refreshSession();
  if (refreshError || !fresh.session) {
    // Supabase signed this person out everywhere: clear this browser's
    // cookies too, and ask them to sign in again.
    await supabase.auth.signOut({ scope: "local" });
    redirect(`${SIGN_IN}?recovered=1`);
  }
  const { data } = await supabase.auth.getClaims(fresh.session.access_token);
  const next = homeFor({ signedIn: true, ...readPortalClaims(data?.claims) });
  if (next === SETUP_2FA) redirect(`${SETUP_2FA}?recovered=1`);
  // Clients: Account security, with the "add a new app" box already open.
  redirect(state.staffRole ? next : "/account/security?done=recovered");
}
