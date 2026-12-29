"use server";
// Server actions for Account > Security: confirming it is really you, changing
// the sign-in email, connecting Google, and removing sign-in methods.
//
// THE RULE for every change here: the person must have proved who they are in
// the last 15 minutes (./fresh.ts). If not, they are sent to /account/confirm
// first and come back afterwards. Supabase Auth also has its own rule on top:
// with two-step verification on, it refuses most changes without it.
import { redirect } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import type { FormState } from "./actions";
import { siteOrigin, text, toErrorKey } from "./action-helpers";
import { editPath, needsConfirm, readEdit, type Edit } from "./fresh";
import { SIGN_IN } from "./route-for";
import { recordChange } from "./security-log";
import { getAuth } from "./session";
import { myMethods } from "./two-factor";

const PAGE = "/account/security";

// Who is asking, once they have confirmed it is really them.
async function confirmed(edit: Edit) {
  const auth = await getAuth();
  if (!auth.state.signedIn || typeof auth.claims?.sub !== "string") redirect(SIGN_IN);
  // Viewing as a client: these settings are hidden, so nothing may change.
  if (auth.state.viewingAs) redirect(PAGE);
  if (needsConfirm(auth.claims, auth.state)) redirect(`/account/confirm?to=${edit}`);
  return { ...auth, userId: auth.claims.sub };
}

// ---------------------------------------------------------------------------
// "Confirm it's you" for people without two-step verification
// (people who have it use verifyCode in ./actions.ts, or a security key)
// ---------------------------------------------------------------------------

export async function confirmWithPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state, email } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  if (state.viewingAs) redirect(PAGE);
  const password = String(form.get("password") ?? "");
  if (!password) return { error: "passwordOnly" };
  // Signing in again with the same address is the check. The new sign-in
  // carries the current time, which is what isFresh looks at.
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: error.code === "invalid_credentials" ? "passwordWrong" : toErrorKey(error) };
  redirect(editPath(readEdit(text(form, "to"))));
}

export async function confirmWithLink(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state, email } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  if (state.viewingAs) redirect(PAGE);
  const to = readEdit(text(form, "to")) ?? "manage";
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: `${await siteOrigin()}/auth/callback?next=confirm&to=${to}` },
  });
  if (error) return { error: toErrorKey(error) };
  return { notice: "linkSent", email };
}

// ---------------------------------------------------------------------------
// Changing the sign-in email
// ---------------------------------------------------------------------------

// Step 1: ask. Nothing changes yet. Supabase emails a link to BOTH addresses,
// and the change happens only once both have been confirmed.
export async function changeEmail(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, userId, email: current } = await confirmed("email");
  const email = text(form, "email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) return { error: "emailRequired", email };
  if (email === current.toLowerCase()) return { error: "sameEmail", email };
  const { error } = await supabase.auth.updateUser({ email });
  if (error) return { error: toErrorKey(error), email };
  await recordChange(userId, "email_change_asked");
  redirect(`${PAGE}?done=email-asked`);
}

export type EmailChangeState = { result?: "half" | "done" | "invalid"; signedIn?: boolean };

// Step 2: the button on /auth/email-change, where both emailed links lead.
// It works on any device, signed in or not: the one-time token from the email
// is the proof.
export async function confirmEmailChange(_prev: EmailChangeState, form: FormData): Promise<EmailChangeState> {
  const token = text(form, "token_hash");
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(token)) return { result: "invalid" };
  // A client with no cookies. Supabase answers the second link with a new,
  // weaker sign-in (no second step); it must not replace the one in this
  // browser, or a team member would be thrown back to the code screen.
  const once = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await once.auth.verifyOtp({ token_hash: token, type: "email_change" });
  if (error) return { result: "invalid" };
  // No sign-in in the answer: this was the first of the two links.
  if (!data.session || !data.user) return { result: "half" };

  const userId = data.user.id;
  await once.auth.signOut({ scope: "local" }); // that extra sign-in is not needed
  await recordChange(userId, "email_changed"); // also updates the team list's copy
  // Same person signed in here? Then get a token that carries the new address.
  const { supabase, claims } = await getAuth();
  const mine = claims?.sub === userId;
  if (mine) await supabase.auth.refreshSession();
  return { result: "done", signedIn: mine };
}

// ---------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------

// Sends the browser to Google; it comes back to /auth/callback?next=google,
// which finishes the job (src/app/auth/callback/route.ts).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function connectGoogle(_prev: FormState): Promise<FormState> {
  const { supabase } = await confirmed("google");
  const { data, error } = await supabase.auth.linkIdentity({
    provider: "google",
    options: { redirectTo: `${await siteOrigin()}/auth/callback?next=google` },
  });
  if (error || !data.url) return { error: "googleUnavailable" };
  redirect(data.url);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function disconnectGoogle(_prev: FormState): Promise<FormState> {
  const { supabase, userId } = await confirmed("manage");
  const { data } = await supabase.auth.getUserIdentities();
  const google = data?.identities.find((i) => i.provider === "google");
  if (!google) redirect(PAGE);
  // Google is the only way this account is known to Supabase: removing it
  // would lock the person out, so Supabase refuses. Say why.
  if (data!.identities.length < 2) return { error: "googleOnly" };
  const { error } = await supabase.auth.unlinkIdentity(google);
  if (error) return { error: error.code === "single_identity_not_deletable" ? "googleOnly" : toErrorKey(error) };
  await recordChange(userId, "google_disconnected");
  redirect(`${PAGE}?done=google-removed`);
}

// ---------------------------------------------------------------------------
// Passkeys and security keys: added in the browser, finished here
// ---------------------------------------------------------------------------

// Called by the browser just before its prompt: sends the person to the check
// page when their last proof is too old (the page may have been open a while).
export async function checkRecent(kind: "passkey" | "key"): Promise<void> {
  await confirmed(kind === "key" ? "key" : "passkey");
}

// Called by the browser after its own passkey or key prompt worked. Checks
// that a new one really is there before writing it down.
export async function finishAdding(kind: "passkey" | "key"): Promise<void> {
  const { supabase, state, claims } = await getAuth();
  if (!state.signedIn || typeof claims?.sub !== "string") redirect(SIGN_IN);
  if (state.viewingAs) redirect(PAGE);
  const items = kind === "key" ? (await myMethods(supabase)).keys : (await supabase.auth.passkey.list()).data ?? [];
  if (!items.some((i) => Date.now() - Date.parse(i.created_at) < 5 * 60_000)) redirect(PAGE);
  await recordChange(claims.sub, kind === "key" ? "key_added" : "passkey_added");
  if (kind === "passkey") redirect(`${PAGE}?done=passkey`);
  // The first second step also comes with recovery codes; that page moves
  // straight on when the person already has a set.
  redirect("/account/recovery-codes?from=security-key");
}

export async function renamePasskey(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await confirmed("manage");
  const name = text(form, "name").slice(0, 60);
  if (!name) return { error: "nameEmpty" };
  const { error } = await supabase.auth.passkey.update({ passkeyId: text(form, "id"), friendlyName: name });
  if (error) return { error: toErrorKey(error) };
  redirect(`${PAGE}?done=passkey-renamed`);
}

export async function removePasskey(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, userId } = await confirmed("manage");
  const { error } = await supabase.auth.passkey.delete({ passkeyId: text(form, "id") });
  if (error) return { error: toErrorKey(error) };
  await recordChange(userId, "passkey_removed");
  redirect(`${PAGE}?done=passkey-removed`);
}

// Removes an authenticator app or a two-step security key.
export async function removeMethod(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state, userId } = await confirmed("manage");
  const { apps, keys } = await myMethods(supabase);
  const id = text(form, "id");
  const isKey = keys.some((k) => k.id === id);
  if (!isKey && !apps.some((a) => a.id === id)) redirect(PAGE); // already gone
  // Rob's rule: a team member always keeps two-step verification on.
  if (state.staffRole && apps.length + keys.length <= 1) return { error: "lastMethodRequired" };
  const { error } = await supabase.auth.mfa.unenroll({ factorId: id });
  if (error) return { error: toErrorKey(error) };
  await recordChange(userId, isKey ? "key_removed" : "app_removed");
  // Get a fresh token, so its "has two-factor" claim is up to date.
  await supabase.auth.refreshSession();
  redirect(`${PAGE}?done=${isKey ? "key-removed" : "app-removed"}`);
}
