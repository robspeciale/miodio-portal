// Saves who ticked the Terms box (migration 20270102150000). Server only:
// it uses the secret key, because nobody else may write these records.
import "server-only";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { PRIVACY_VERSION, TERMS_VERSION } from "./rules";

// who: the signed-in person's id, or the email typed on the sign-up form
// (there is no account yet at that moment).
// Returns the record's id. Throws when it could not be saved: then the person
// must not go on, because there would be no proof that they agreed.
export async function recordAcceptance(who: { userId: string } | { email: string }): Promise<string> {
  const t = await getTranslations("terms");
  const h = await headers();
  const { data, error } = await createAdminClient().rpc("terms_accept", {
    p_user: "userId" in who ? who.userId : null,
    p_email: "email" in who ? who.email : null,
    p_terms_version: TERMS_VERSION,
    p_privacy_version: PRIVACY_VERSION,
    // The exact words shown next to the box, without the link marks.
    p_checkbox_text: t.markup("checkbox", { terms: (words) => words, privacy: (words) => words }),
    p_ip: clientIpFrom(h),
    p_user_agent: h.get("user-agent"),
  });
  if (error) throw Object.assign(new Error("Terms record failed"), { code: error.code });
  return data as string;
}

// After the click in the confirmation email: ties the sign-up's record to the
// new account. recordId comes from the account's own settings, so the
// database checks that it was made for this same email address.
// A failure is not a dead end: the person is asked on the next page instead.
export async function linkSignupAcceptance(userId: string, recordId: unknown): Promise<boolean> {
  if (typeof recordId !== "string" || !/^[0-9a-f-]{36}$/.test(recordId) || !process.env.SUPABASE_SECRET_KEY) return false;
  const { data, error } = await createAdminClient().rpc("terms_link_signup", { p_user: userId, p_record: recordId });
  if (error) console.error("terms record not linked", error.code ?? "unknown");
  return data === true;
}
