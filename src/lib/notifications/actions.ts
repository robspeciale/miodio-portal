"use server";
// Saves the "Alerts" part of the settings screen, as the signed-in person.
// Row-level security lets people write only their own rows, and the
// database refuses switching security alerts off or delaying approvals.
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "../auth/session";
import { ALWAYS_INSTANT, KINDS, LOCKED_ON, effectivePrefs } from "./routing";

export type AlertSettingsState = { saved?: boolean; error?: "saveFailed" | "invalid" };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function saveAlertSettings(_prev: AlertSettingsState, form: FormData): Promise<AlertSettingsState> {
  const { supabase, claims, state } = await getAuth();
  if (!state.signedIn || !claims?.sub) redirect("/sign-in");
  const userId = claims.sub;

  // Each switch is a checkbox named "<kind>.<channel>", present only when on.
  const on = (kind: string, channel: string) => form.get(`${kind}.${channel}`) === "on";
  const digest = form.get("timing") === "digest";
  const digestHour = Number(form.get("digest_hour"));
  const quietStart = String(form.get("quiet_start") ?? "");
  const quietEnd = String(form.get("quiet_end") ?? "");
  if (!Number.isInteger(digestHour) || digestHour < 0 || digestHour > 23 || !TIME.test(quietStart) || !TIME.test(quietEnd)) {
    return { error: "invalid" };
  }

  const now = new Date().toISOString();
  const rows = KINDS.map((kind) => ({
    user_id: userId,
    kind,
    // effectivePrefs applies the fixed rules (security always on; approvals
    // and security never wait for the digest), so the database agrees.
    ...effectivePrefs(kind, {
      in_app: on(kind, "in_app"),
      email: on(kind, "email"),
      // Texts and push are not offered for security alerts.
      sms: kind !== LOCKED_ON && on(kind, "sms"),
      push: kind !== LOCKED_ON && on(kind, "push"),
      digest: digest && !ALWAYS_INSTANT.includes(kind),
    }),
    updated_at: now,
  }));

  const prefs = await supabase.from("notification_preferences").upsert(rows, { onConflict: "user_id,kind" });
  const settings = await supabase.from("user_settings").upsert(
    { user_id: userId, digest_hour: digestHour, quiet_start: quietStart, quiet_end: quietEnd, updated_at: now },
    { onConflict: "user_id" },
  );
  if (prefs.error || settings.error) return { error: "saveFailed" };
  // Show the saved values on the page straight away.
  refresh();
  return { saved: true };
}
