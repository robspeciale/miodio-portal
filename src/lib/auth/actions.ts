"use server";
// Server actions for signing in, two-factor, passwords and signing out.
// They run on our server with the visitor's own sign-in cookies, so Supabase
// Auth and the database apply the visitor's own rights. No secret key here.
//
// Each form action returns a small "state": an error or notice KEY (the words
// live in messages/en.json under auth.errors / auth.signIn), never raw text.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { AuthError } from "@supabase/supabase-js";
import { getAuth } from "./session";
import { readPortalClaims } from "./claims";
import { homeFor, safeReturnPath, SET_PASSWORD, SIGN_IN, TEAM_HOME, type AuthState } from "./route-for";
import { isStrongPassword } from "./password";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { underLimit } from "@/lib/capture/rate-limit";
import { verifyTurnstile } from "@/lib/capture/turnstile";

export type ErrorKey =
  | "emailRequired" | "passwordRequired" | "invalidCredentials" | "tooManyRequests"
  | "googleUnavailable" | "codeFormat" | "codeInvalid" | "weakPassword" | "passwordMismatch"
  | "samePassword" | "lastAppRequired" | "needsCode" | "nameRequired"
  | "botCheck" | "botCheckUnavailable" | "generic";

export type FormState = {
  error?: ErrorKey;
  notice?: "linkSent" | "resetSent" | "signupSent";
  email?: string; // shown back in the notice ("a link is on its way to ...")
  // The sign-up form's other fields, given back so an error does not empty them.
  fullName?: string;
  company?: string;
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// The address of this portal, for links in emails and the Google return trip.
// Browsers send it with every server action (and Next.js checks it matches
// our own host). Supabase Auth also refuses any address not on its allow-list.
async function siteOrigin() {
  const h = await headers();
  return h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

// Turns a Supabase Auth error into one of our friendly message keys.
function toErrorKey(error: AuthError): ErrorKey {
  switch (error.code) {
    case "invalid_credentials":
      return "invalidCredentials";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "tooManyRequests";
    case "weak_password":
      return "weakPassword";
    case "same_password":
      return "samePassword";
    case "insufficient_aal":
      return "needsCode";
    case "mfa_verification_failed":
    case "mfa_challenge_expired":
      return "codeInvalid";
  }
  return error.status === 429 ? "tooManyRequests" : "generic";
}

// The start page for a freshly issued token (read from the token itself).
async function homeForToken(accessToken: string) {
  const { supabase } = await getAuth();
  const { data } = await supabase.auth.getClaims(accessToken);
  const state: AuthState = { signedIn: !!data?.claims, ...readPortalClaims(data?.claims) };
  return homeFor(state);
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const isCode = (code: string) => /^\d{6}$/.test(code);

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
// Limit: 5 tries per hour from one internet address (src/lib/capture/rate-limit.ts).
export async function signUpWithEmail(_prev: FormState, form: FormData): Promise<FormState> {
  const intent = text(form, "intent"); // "password" or "link"
  const email = text(form, "email").toLowerCase();
  const fullName = text(form, "full_name").slice(0, 120);
  const company = text(form, "company").slice(0, 200);
  if (!fullName) return { error: "nameRequired", email, fullName, company };
  if (!email.includes("@") || email.length > 320) return { error: "emailRequired", email, fullName, company };

  // The visitor's internet address, for the rate limit and the bot check.
  let ip: string | null;
  try {
    ip = clientIpFrom(await headers());
    if (!(await underLimit(createAdminClient(), "signup", ip))) return { error: "tooManyRequests", email, fullName, company };
  } catch {
    return { error: "generic", email, fullName, company };
  }

  // The bot check: the sign-up form's Turnstile widget put a one-time token
  // in the "cf-turnstile-response" field. Cloudflare must say it is genuine.
  // (Signing up with Google skips this: Google does its own checks.)
  const token = text(form, "cf-turnstile-response");
  if (!(await verifyTurnstile(token, ip))) return { error: "botCheck", email, fullName, company };

  const { supabase } = await getAuth();
  const emailRedirectTo = `${await siteOrigin()}/auth/callback`;
  // Saved on the account; signup_create_lead reads full_name and company.
  const data: Record<string, string | boolean> = { full_name: fullName, company };

  if (intent === "link") {
    // They chose emailed links: do not offer a password after each sign-in.
    data.password_prompt = "skipped";
    const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo, shouldCreateUser: true, data } });
    if (error) return { error: toErrorKey(error), email, fullName, company };
    return { notice: "signupSent", email };
  }

  const password = String(form.get("password") ?? "");
  if (!isStrongPassword(password)) return { error: "weakPassword", email, fullName, company };
  if (password !== String(form.get("confirm") ?? "")) return { error: "passwordMismatch", email, fullName, company };
  data.password_set = true; // chose a password: no offer to add one later
  const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo, data } });
  if (error) return { error: toErrorKey(error), email, fullName, company };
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

  const { supabase, state } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  // password_set: the person chose a password themselves, so the portal stops
  // offering to add one (src/app/auth/callback/route.ts).
  const { error } = await supabase.auth.updateUser({ password, data: { password_set: true } });
  if (error) return { error: toErrorKey(error) };
  // From Account > Security: back there, with a "saved" note.
  if (text(form, "from") === "security") redirect("/account/security?done=password");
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
export async function startEnrollment(): Promise<Enrollment> {
  const { supabase, state } = await getAuth();
  if (!state.signedIn) return { error: "generic" };

  // Clear away earlier setups that were never finished (for example a page
  // that was closed), so they do not pile up. Ones from the last minute are
  // left alone: another open tab (or a reload) may be showing them right now.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const aMinuteAgo = Date.now() - 60_000;
  for (const f of factors?.all ?? []) {
    if (f.factor_type === "totp" && f.status === "unverified" && Date.parse(f.created_at) < aMinuteAgo) {
      await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: "MioDio",
    // Supabase wants a different name for each app a person adds.
    friendlyName: `Authenticator app ${new Date().toISOString()}`,
  });
  if (error) return { error: toErrorKey(error) };
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

// Checks the first code from a newly added app. Success switches two-factor on
// and upgrades this sign-in to two-factor strength (aal2).
export async function confirmEnrollment(_prev: FormState, form: FormData): Promise<FormState> {
  const code = text(form, "code");
  if (!isCode(code)) return { error: "codeFormat" };
  const { supabase } = await getAuth();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: text(form, "factorId"), code });
  if (error) return { error: toErrorKey(error) };
  // Next: the person's recovery codes, shown once (src/app/account/recovery-codes).
  // From there, the team setup goes on to the dashboard and account security
  // goes back to the security page.
  redirect(`/account/recovery-codes?from=${text(form, "from") === "security" ? "security" : "team"}`);
}

// Asks for the code at sign-in (people who already have an app).
export async function verifyCode(_prev: FormState, form: FormData): Promise<FormState> {
  const code = text(form, "code");
  if (!isCode(code)) return { error: "codeFormat" };
  const { supabase } = await getAuth();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp[0]; // verified authenticator apps only
  if (!factor) return { error: "generic" };
  const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) return { error: toErrorKey(error) };
  // The set-password page asks for the code first when it has to; go back there.
  if (text(form, "from") === "set-password") redirect(SET_PASSWORD);
  if (text(form, "from") === "set-password-security") redirect(`${SET_PASSWORD}?from=security`);
  // A team member who came for a fresh code (to reveal a saved login) goes
  // back to the page they came from, if it is a plain team page.
  const home = await homeForToken(data.access_token);
  const next = safeReturnPath(text(form, "next"));
  redirect(next && home === TEAM_HOME ? next : home);
}

// Removes an authenticator app (account security page).
export async function removeApp(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state } = await getAuth();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  // Rob's rule: a team member always keeps at least one app.
  if (state.staffRole && (factors?.totp.length ?? 0) <= 1) return { error: "lastAppRequired" };
  const { error } = await supabase.auth.mfa.unenroll({ factorId: text(form, "factorId") });
  if (error) return { error: toErrorKey(error) };
  // Get a fresh token, so its "has two-factor" claim is up to date.
  await supabase.auth.refreshSession();
  redirect("/account/security?done=app-removed");
}

// ---------------------------------------------------------------------------
// Passkeys (adding one happens in the browser; removing one happens here)
// ---------------------------------------------------------------------------

export async function removePasskey(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await getAuth();
  const { error } = await supabase.auth.passkey.delete({ passkeyId: text(form, "passkeyId") });
  if (error) return { error: toErrorKey(error) };
  redirect("/account/security?done=passkey-removed");
}
