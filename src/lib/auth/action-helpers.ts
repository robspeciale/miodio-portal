// Small helpers shared by the sign-in actions (./actions.ts) and the account
// security actions (./security-actions.ts). A "use server" file may only
// export actions the browser can call, so these live in their own file.
import "server-only";
import { headers } from "next/headers";
import type { AuthError } from "@supabase/supabase-js";
import { readPortalClaims } from "./claims";
import { homeFor, type AuthState } from "./route-for";
import { getAuth } from "./session";
import type { ErrorKey } from "./actions";

// The address of this portal, for links in emails and the Google return trip.
// Browsers send it with every server action (and Next.js checks it matches
// our own host). Supabase Auth also refuses any address not on its allow-list.
export async function siteOrigin() {
  const h = await headers();
  return h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

// Turns a Supabase Auth error into one of our friendly message keys.
export function toErrorKey(error: AuthError): ErrorKey {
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
    case "mfa_factor_name_conflict":
      return "nameTaken";
    case "too_many_enrolled_mfa_factors":
      return "tooManyMethods";
    case "email_exists":
    case "email_address_invalid":
    case "email_address_not_authorized":
      return "emailUnavailable";
  }
  return error.status === 429 ? "tooManyRequests" : "generic";
}

// The start page for a freshly issued token (read from the token itself).
export async function homeForToken(accessToken: string) {
  const { supabase } = await getAuth();
  const { data } = await supabase.auth.getClaims(accessToken);
  const state: AuthState = { signedIn: !!data?.claims, ...readPortalClaims(data?.claims) };
  return homeFor(state);
}

export const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
export const isCode = (code: string) => /^\d{6}$/.test(code);
