"use server";
// The "accept our Terms" page's button (src/app/account/accept-terms).
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { homeForToken, text } from "@/lib/auth/action-helpers";
import { homeFor, SIGN_IN } from "@/lib/auth/route-for";
import type { FormState } from "@/lib/auth/actions";
import { recordAcceptance } from "./record";
import { TERMS_VERSION } from "./rules";

export async function acceptTerms(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, state, claims } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  // Nothing to accept (already done in another tab, or a team member).
  if (!state.termsDue) redirect(homeFor(state));
  if (form.get("terms") !== "on") return { error: "termsRequired" };
  // The page was opened before new Terms were published: show the new ones.
  if (text(form, "terms_version") !== TERMS_VERSION) return { error: "termsChanged" };
  try {
    await recordAcceptance({ userId: String(claims?.sub) });
  } catch {
    return { error: "generic" };
  }
  // A fresh sign-in token, which now says the Terms were accepted.
  const { data } = await supabase.auth.refreshSession();
  redirect(data.session ? await homeForToken(data.session.access_token) : SIGN_IN);
}
