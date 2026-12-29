// After someone changes how their account is protected: write it in the audit
// log, and tell the person, so a change they did not make never goes unseen.
// Server only.
import "server-only";
import { after } from "next/server";
import { getTranslations } from "next-intl/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { notify } from "@/lib/notifications/notify";

// The same list as public.account_security_log (migration 20261229010000).
export type SecurityChange =
  | "email_change_asked" | "email_changed" | "google_connected" | "google_disconnected"
  | "password_changed" | "app_added" | "app_removed" | "key_added" | "key_removed"
  | "passkey_added" | "passkey_removed";

// userId must come from the person's own verified sign-in (or from the emailed
// link Supabase just checked), never from a form.
// Best effort: the change itself is already done, so a problem here is written
// to the server's log and never shown as if the change had failed.
export async function recordChange(userId: string, change: SecurityChange): Promise<void> {
  try {
    const { data, error } = await createAdminClient().rpc("account_security_log", { p_user: userId, p_change: change });
    if (error) console.error("account_security_log failed", change, error.code);
    if (data === false) return; // already written down, so no second alert
  } catch {
    console.error("account_security_log failed", change);
  }
  const t = await getTranslations("auth.securityAlert");
  const payload = { title: t(change), body: t("body"), link: "/account/security" };
  // The alert goes out after the page has answered, so nobody waits for it.
  after(async () => {
    try {
      await notify(userId, "security", payload);
    } catch {
      // Nothing to do: alerts may not be set up (local development).
    }
  });
}
