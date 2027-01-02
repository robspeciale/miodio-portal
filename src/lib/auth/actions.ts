"use server";
// Server actions for signing in, two-factor, passwords and signing out.
// They run on our server with the visitor's own sign-in cookies, so Supabase
// Auth and the database apply the visitor's own rights. No secret key here.
//
// Each form action returns a small "state": an error or notice KEY (the words
// live in messages/en.json under auth.errors / auth.signIn), never raw text.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./session";
import { homeForToken, isCode, siteOrigin, text, toErrorKey } from "./action-helpers";
import { homeFor, safeReturnPath, SET_PASSWORD, SIGN_IN, TEAM_HOME } from "./route-for";
import { editPath, needsConfirm, readEdit } from "./fresh";
import { recordChange } from "./security-log";
import { verifyAnyApp } from "./two-factor";
import { recoveryCodesDue } from "@/lib/recovery/due";
import { isStrongPassword } from "./password";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { underLimit } from "@/lib/capture/rate-limit";
import { verifyTurnstile } from "@/lib/capture/turnstile";
import { recordAcceptance } from "@/lib/terms/record";

export type ErrorKey =
  | "emailRequired" | "passwordRequired" | "invalidCredentials" | "tooManyRequests"
  | "googleUnavailable" | "codeFormat" | "codeInvalid" | "weakPassword" | "passwordMismatch"
  | "samePassword" | "lastMethodRequired" | "needsCode" | "nameRequired"
  | "nameEmpty" | "nameTaken" | "tooManyMethods" | "emailUnavailable" | "sameEmail"
  | "passwordOnly" | "passwordWrong" | "googleOnly" | "keyFailed"
  | "termsRequired" | "termsChanged"
  | "botCheck" | "botCheckUnavailable" | "generic";

export type FormState = {
  error?: ErrorKey;
  notice?: "linkSent" | "resetSent" | "signupSent";
  email?: string; // shown back in the notice ("a link is on its way to ...")
  // The sign-up form's other fields, given back so an error does not empty them.
  fullName?: string;
  company?: string;
  terms?: boolean; // the Terms box was ticked
};

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

// "Continue with Google": Supabase sends the browser to Google, and Google
// sends it back to /auth/callback with a one-time code.
// (The unused first argument is the form's previous state; React passes it.)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function signInWithGoogle(_prev: FormState): Promise<FormState> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${await siteOrigin()}/auth/callback` },
  });
  if (error || !data.url) return { error: "googleUnavailable" };
  redirect(data.url);
}

// The email form. Its buttons share one form and say what to do in "intent":
// "password" signs in, "link" emails a sign-in link, "reset" emails a link to
// set a new password.
export async function signInWithEmail(_prev: FormState, form: FormData): Promise<FormState> {
  const intent = text(form, "intent");
  const email = text(form, "email").toLowerCase();
  if (!email.includes("@")) return { error: "emailRequired" };
  const { supabase } = await getAuth();
  const callback = `${await siteOrigin()}/auth/callback`;

  if (intent === "link") {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      // Accounts are created by the team or the website, never by this form.
      options: { emailRedirectTo: callback, shouldCreateUser: false },
    });
    // "No account with that email" is shown exactly like success, so this form
    // never tells a stranger who has an account (plan: "Abuse limits").
    if (error && error.code !== "otp_disabled" && error.code !== "user_not_found") {
      return { error: toErrorKey(error), email };
    }
    return { notice: "linkSent", email };
  }

  if (intent === "reset") {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${callback}?next=set-password` });
    if (error && toErrorKey(error) === "tooManyRequests") return { error: "tooManyRequests", email };
    return { notice: "resetSent", email };
  }

  const password = String(form.get("password") ?? "");
  if (!password) return { error: "passwordRequired", email };
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.session) return { error: error ? toErrorKey(error) : "generic", email };
  redirect(await homeForToken(data.session.access_token));
}

// ---------------------------------------------------------------------------
// Creating an account (the /sign-up page)
// ---------------------------------------------------------------------------

// Any visitor may create an account (Rob, December 8, 2026). They pick how
// to sign in: Google (signInWithGoogle above, which creates the account on
// first use), a password, or emailed links. Either way they first prove
// they own the email address: the account opens only from the link in the
// email. /auth/callback then makes their free lead account
// (public.signup_create_lead) from the name and company typed here.
//
// The answer is the same "check your inbox" whether or not the address
// already has an account, so this form never tells a stranger who is signed
// up (plan: "Abuse limits"). Supabase sends nothing new to an existing
// password account; an existing account asking for a link gets a sign-in link.
//
// The Terms box must be ticked. The tick is saved here, before the email goes
// out, and tied to the account when the emailed link is opened (see
// src/lib/terms/record.ts). Google sign-ups tick it right after Google.
// Limit: 5 tries per hour from one internet address (src/lib/capture/rate-limit.ts).
export async function signUpWithEmail(_prev: FormState, form: FormData): Promise<FormState> {
  const intent = text(form, "intent"); // "password" or "link"
  const email = text(form, "email").toLowerCase();
  const fullName = text(form, "full_name").slice(0, 120);
  const company = text(form, "company").slice(0, 200);
  const terms = form.get("terms") === "on";
  // What was typed, given back with every error so the form stays filled in.
  const typed = { email, fullName, company, terms };
  if (!fullName) return { error: "nameRequired", ...typed };
  if (!email.includes("@") || email.length > 320) return { error: "emailRequired", ...typed };

  if (!terms) return { error: "termsRequired", ...typed };

  // The visitor's internet address, for the rate limit and the bot check.
  let ip: string | null;
  try {
    ip = clientIpFrom(await headers());
    if (!(await underLimit(createAdminClient(), "signup", ip))) return { error: "tooManyRequests", ...typed };
  } catch {
    return { error: "generic", ...typed };
  }

  // The bot check: the sign-up form's Turnstile widget put a one-time token
  // in the "cf-turnstile-response" field. Cloudflare must say it is genuine.
  // (Signing up with Google skips this: Google does its own checks.)
  const token = text(form, "cf-turnstile-response");
  if (!(await verifyTurnstile(token, ip))) return { error: "botCheck", ...typed };

  const password = String(form.get("password") ?? "");
  if (intent !== "link") {
    if (!isStrongPassword(password)) return { error: "weakPassword", ...typed };
    if (password !== String(form.get("confirm") ?? "")) return { error: "passwordMismatch", ...typed };
  }

  // Save the tick first: no proof that they agreed, no account.
  let termsRecord: string;
  try {
    termsRecord = await recordAcceptance({ email });
  } catch {
    return { error: "generic", ...typed };
  }

  const { supabase } = await getAuth();
  const emailRedirectTo = `${await siteOrigin()}/auth/callback`;
  // Saved on the account; signup_create_lead reads full_name and company, and
  // /auth/callback reads terms_record.
  const data: Record<string, string | boolean> = { full_name: fullName, company, terms_record: termsRecord };

  if (intent === "link") {
    // They chose emailed links: do not offer a password after each sign-in.
    data.password_prompt = "skipped";
    const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo, shouldCreateUser: true, data } });
    if (error) return { error: toErrorKey(error), ...typed };
    return { notice: "signupSent", email };
  }

  data.password_set = true; // chose a password: no offer to add one later
  const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo, data } });
  if (error) return { error: toErrorKey(error), ...typed };
  return { notice: "signupSent", email };
}

// After a passkey sign-in in the browser: go to this person's start page.
export async function goHome(): Promise<void> {
  const { state } = await getAuth();
  redirect(state.signedIn ? homeFor(state) : SIGN_IN);
}

// Sign out on this device only, then back to the sign-in page.
export async function signOut(): Promise<void> {
  const { supabase } = await getAuth();
  await supabase.auth.signOut({ scope: "local" });
  redirect(SIGN_IN);
}

// ---------------------------------------------------------------------------
// Passwords (invites and resets land on /auth/set-password)
// ---------------------------------------------------------------------------

export async function setPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const password = String(form.get("password") ?? "");
  if (!isStrongPassword(password)) return { error: "weakPassword" };
  if (password !== String(form.get("confirm") ?? "")) return { error: "passwordMismatch" };

  const { supabase, state, claims } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  const fromSecurity = text(form, "from") === "security";
  if (state.viewingAs) redirect("/account/security");
  // The person must have proved who they are in the last 15 minutes. Invite and
  // reset links are such a proof themselves, so they pass straight through.
  if (needsConfirm(claims, state)) redirect("/account/confirm?to=password");
  // Did they have a password of their own before? (Read before saving.)
  const hadPassword = (claims?.user_metadata as { password_set?: unknown } | undefined)?.password_set === true;
  // password_set: the person chose a password themselves, so the portal stops
  // offering to add one (src/app/auth/callback/route.ts).
  const { error } = await supabase.auth.updateUser({ password, data: { password_set: true } });
  if (error) return { error: toErrorKey(error) };
  // Write it down and tell the person, except on a brand-new account's first
  // password, where the alert would only be noise.
  if (fromSecurity || hadPassword) await recordChange(String(claims?.sub), "password_changed");
  // From Account > Security: back there, with a "saved" note.
  if (fromSecurity) redirect("/account/security?done=password");
  // Team members go on to two-factor setup (or the dashboard); clients home.
  redirect(homeFor(state));
}

// "Not now" on the offer to add a password (after an emailed-link sign-in;
// see src/app/auth/callback/route.ts). Remembered in the person's own account
// settings so the offer does not come back; they can still add a password
// from Account > Security at any time.
export async function skipPasswordPrompt(): Promise<void> {
  const { supabase, state } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  await supabase.auth.updateUser({ data: { password_prompt: "skipped" } });
  redirect(homeFor(state));
}

// ---------------------------------------------------------------------------
// Two-factor (authenticator app, TOTP)
// ---------------------------------------------------------------------------

export type Enrollment = { factorId: string; qrCode: string; secret: string } | { error: ErrorKey };

// Starts adding an authenticator app: returns the QR code (an SVG picture as a
// data: address) and the same key as text. Nothing is switched on until the
// person types a code from the app (confirmEnrollment below).
// "name" is what the person calls this app ("Work phone"), to tell several
// apart; without one, the page shows only the date.
export async function startEnrollment(name = ""): Promise<Enrollment> {
  const { supabase, state, claims } = await getAuth();
  if (!state.signedIn || state.viewingAs) return { error: "generic" };
  // The person must have confirmed it is them (./fresh.ts).
  if (needsConfirm(claims, state)) return { error: "needsCode" };
  const chosen = String(name).trim().slice(0, 60);

  // Clear away earlier setups that were never finished (for example a page
  // that was closed), so they do not pile up. Ones from the last minute are
  // left alone: another open tab (or a reload) may be showing them right now.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const aMinuteAgo = Date.now() - 60_000;
  for (const f of factors?.all ?? []) {
    if (f.factor_type === "totp" && f.status === "unverified"
        && (Date.parse(f.created_at) < aMinuteAgo || (chosen !== "" && f.friendly_name === chosen))) {
      await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: "MioDio",
    // Supabase wants a different name for each app a person adds.
    friendlyName: chosen || `Authenticator app ${new Date().toISOString()}`,
  });
  if (error) return { error: toErrorKey(error) };
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

// Checks the first code from a newly added app. Success switches two-factor on
// and upgrades this sign-in to two-factor strength (aal2).
export async function confirmEnrollment(_prev: FormState, form: FormData): Promise<FormState> {
  const code = text(form, "code");
  if (!isCode(code)) return { error: "codeFormat" };
  const { supabase, claims } = await getAuth();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: text(form, "factorId"), code });
  if (error) return { error: toErrorKey(error) };
  await recordChange(String(claims?.sub), "app_added");
  // Already have recovery codes (this is a second method)? They keep working.
  const fromSecurity = text(form, "from") === "security";
  if (fromSecurity && (await recoveryCodesDue(supabase)) === false) redirect("/account/security?done=app");
  // Next: the person's recovery codes, shown once (src/app/account/recovery-codes).
  // From there, the team setup goes on to the dashboard and account security
  // goes back to the security page.
  redirect(`/account/recovery-codes?from=${fromSecurity ? "security" : "team"}`);
}

// Where to go after the second step was entered, by code or by key.
async function goOn(form: FormData, accessToken: string): Promise<never> {
  const from = text(form, "from");
  // "Confirm it's you" on the way to a change in Account > Security.
  if (from === "confirm") redirect(editPath(readEdit(text(form, "to"))));
  // The set-password page asks for the code first when it has to; go back there.
  if (from === "set-password") redirect(SET_PASSWORD);
  if (from === "set-password-security") redirect(`${SET_PASSWORD}?from=security`);
  // A team member who came for a fresh code (to reveal a saved login) goes
  // back to the page they came from, if it is a plain team page.
  const home = await homeForToken(accessToken);
  const next = safeReturnPath(text(form, "next"));
  redirect(next && home === TEAM_HOME ? next : home);
}

// Asks for the code at sign-in (people who already have an app).
export async function verifyCode(_prev: FormState, form: FormData): Promise<FormState> {
  const code = text(form, "code");
  if (!isCode(code)) return { error: "codeFormat" };
  const { supabase } = await getAuth();
  const checked = await verifyAnyApp(supabase, code);
  if ("error" in checked) return { error: checked.error ? toErrorKey(checked.error) : "generic" };
  return goOn(form, checked.accessToken);
}

// After a security key worked in the browser. The browser's sign-in is already
// two-step strength (Supabase checked the key); this only decides where to go.
export async function continueAfterKey(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state } = await getAuth();
  if (state.aal !== "aal2") return { error: "keyFailed" };
  const { data } = await supabase.auth.getSession();
  if (!data.session) return { error: "keyFailed" };
  return goOn(form, data.session.access_token);
}
