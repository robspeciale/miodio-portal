// The database side of notify(): small reads and writes with the server
// secret key. Kept apart from notify.ts so the rules there can be tested
// with a pretend store (tests/notify.test.ts).
import "server-only";
import { createAdminClient } from "../supabase/admin";
import type { NotifyStore } from "./notify";
import type { Kind, Prefs } from "./routing";

// Stops on any database error, so a failure is never mistaken for "nothing there".
function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error || r.data === null) throw new Error(`notifications: ${r.error?.message ?? "no data"}`);
  return r.data;
}

export function supabaseStore(): NotifyStore {
  const db = createAdminClient();
  return {
    async loadRecipient(userId) {
      // The email address comes from Supabase Auth (the person's sign-in address).
      const { data, error } = await db.auth.admin.getUserById(userId);
      if (error || !data.user) return null;
      const rows = check(await db.from("notification_preferences")
        .select("kind, in_app, email, sms, push, digest").eq("user_id", userId)) as ({ kind: Kind } & Prefs)[];
      const prefs: Partial<Record<Kind, Prefs>> = {};
      for (const { kind, ...p } of rows) prefs[kind] = p;
      return { email: data.user.email ?? null, prefs };
    },

    async insertNotification(row) {
      return check<{ id: string }>(await db.from("notifications").insert(row).select("id").single()).id;
    },

    async insertDeliveries(rows) {
      return check(await db.from("notification_deliveries").insert(rows).select("id, channel, status"));
    },

    async updateDelivery(id, patch) {
      const { error } = await db.from("notification_deliveries")
        .update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(`notifications: ${error.message}`);
    },

    async listDigestItems(userId) {
      const rows = check(await db.from("notification_deliveries")
        .select("id, notifications(title, body, link)")
        .eq("user_id", userId).eq("status", "waiting_digest").order("created_at")) as unknown as
        { id: string; notifications: { title: string; body: string | null; link: string | null } }[];
      return rows.map((r) => ({ deliveryId: r.id, ...r.notifications }));
    },

    async listDigestUsers() {
      const waiting = check(await db.from("notification_deliveries")
        .select("user_id").eq("status", "waiting_digest")) as { user_id: string }[];
      const ids = [...new Set(waiting.map((w) => w.user_id))];
      if (ids.length === 0) return [];
      const settings = check(await db.from("user_settings")
        .select("user_id, time_zone, digest_hour").in("user_id", ids)) as
        { user_id: string; time_zone: string; digest_hour: number }[];
      const byUser = new Map(settings.map((s) => [s.user_id, s]));
      // No settings row yet: the defaults (Eastern time, 8 AM).
      return ids.map((id) => ({
        userId: id,
        timeZone: byUser.get(id)?.time_zone ?? "America/New_York",
        digestHour: byUser.get(id)?.digest_hour ?? 8,
      }));
    },

    async listPushSubscriptions(userId) {
      return check(await db.from("push_subscriptions")
        .select("id, endpoint, p256dh, auth").eq("user_id", userId));
    },

    async removePushSubscription(id) {
      const { error } = await db.from("push_subscriptions").delete().eq("id", id);
      if (error) throw new Error(`notifications: ${error.message}`);
    },

    async markPushSubscriptionUsed(id) {
      const { error } = await db.from("push_subscriptions")
        .update({ last_used_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(`notifications: ${error.message}`);
    },
  };
}
