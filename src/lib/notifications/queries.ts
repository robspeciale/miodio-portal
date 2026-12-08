// Reading a person's own alert settings, for the settings screen.
// Uses their own sign-in, so row-level security returns only their rows.
import "server-only";
import { createClient } from "../supabase/server";
import { ALWAYS_INSTANT, KINDS, effectivePrefs, type Kind, type Prefs } from "./routing";

export type MyAlertSettings = {
  prefs: Record<Kind, Prefs>;   // every kind, with defaults filled in
  digest: boolean;              // email in a daily digest (except approvals and security)
  digestHour: number;           // 0 to 23, in the person's time zone
  quietStart: string;           // "21:00"
  quietEnd: string;             // "08:00"
  timeZone: string;
  loadFailed: boolean;          // the database could not be read: defaults are shown
};

export async function getMyAlertSettings(userId: string): Promise<MyAlertSettings> {
  const supabase = await createClient();
  const [prefsRes, settingsRes] = await Promise.all([
    supabase.from("notification_preferences").select("kind, in_app, email, sms, push, digest").eq("user_id", userId),
    supabase.from("user_settings").select("time_zone, digest_hour, quiet_start, quiet_end").eq("user_id", userId).maybeSingle(),
  ]);
  const saved = new Map((prefsRes.data ?? []).map(({ kind, ...p }) => [kind as Kind, p as Prefs]));
  const prefs = Object.fromEntries(KINDS.map((k) => [k, effectivePrefs(k, saved.get(k))])) as Record<Kind, Prefs>;
  const s = settingsRes.data;
  return {
    prefs,
    // The screen offers one choice for all kinds that can wait.
    digest: KINDS.some((k) => !ALWAYS_INSTANT.includes(k) && prefs[k].digest),
    digestHour: s?.digest_hour ?? 8,
    quietStart: (s?.quiet_start ?? "21:00").slice(0, 5),
    quietEnd: (s?.quiet_end ?? "08:00").slice(0, 5),
    timeZone: s?.time_zone ?? "America/New_York",
    loadFailed: !!(prefsRes.error || settingsRes.error),
  };
}
