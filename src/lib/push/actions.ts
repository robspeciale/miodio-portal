"use server";
// Saving and removing "this device gets phone alerts", as the signed-in
// person. Called by the Phone app control on /account/notifications
// (src/components/pwa/phone-alerts.tsx) after the browser has subscribed.
//
// The rows live in push_subscriptions (migration 20261208000900): row-level
// security lets people see, add and remove only their own.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "../auth/session";
import { createAdminClient } from "../supabase/admin";
import { isPushServiceUrl, parseSubscription } from "./subscription";

export type PushActionResult = { ok: true } | { ok: false; error: "invalid" | "saveFailed" | "removeFailed" };

// Signed in, or off to the sign-in page.
async function signedIn() {
  const auth = await getAuth();
  if (!auth.state.signedIn || !auth.claims?.sub) redirect("/sign-in");
  return auth;
}

// Turn on: save this device's push address and keys for the signed-in person.
export async function savePushSubscription(input: unknown): Promise<PushActionResult> {
  const { supabase, claims } = await signedIn();
  const sub = parseSubscription(input);
  if (!sub) return { ok: false, error: "invalid" };
  // Which browser it is ("Chrome on Android"...), so a device list can show it later.
  const userAgent = ((await headers()).get("user-agent") ?? "").slice(0, 400) || null;

  // Replace any older copy for this device (its keys may have changed), then add it.
  const removed = await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
  if (removed.error) return { ok: false, error: "saveFailed" };
  const added = await supabase.from("push_subscriptions").insert({
    endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent,
  });
  if (added.error) return { ok: false, error: "saveFailed" };

  // One device, one person: if someone else turned on alerts in this same
  // browser before (a shared computer, a handed-down phone), they stop
  // getting their alerts here. People cannot see each other's rows, so the
  // server's own key does this, only for this exact device address.
  try {
    const admin = createAdminClient();
    const { error } = await admin.from("push_subscriptions").delete()
      .eq("endpoint", sub.endpoint).neq("user_id", String(claims!.sub));
    if (error) return { ok: false, error: "saveFailed" };
  } catch {
    return { ok: false, error: "saveFailed" };
  }
  return { ok: true };
}

// Turn off: forget this device for the signed-in person.
export async function removePushSubscription(endpoint: unknown): Promise<PushActionResult> {
  const { supabase } = await signedIn();
  if (typeof endpoint !== "string" || !isPushServiceUrl(endpoint)) return { ok: false, error: "invalid" };
  const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
  return error ? { ok: false, error: "removeFailed" } : { ok: true };
}

// Is this device saved for the signed-in person? (The browser may still hold
// a subscription that belongs to someone who used it before, or that the
// server removed because the push service said it was gone.)
export async function checkPushSubscription(endpoint: unknown): Promise<boolean> {
  const { supabase } = await signedIn();
  if (typeof endpoint !== "string" || !isPushServiceUrl(endpoint)) return false;
  const { data } = await supabase.from("push_subscriptions").select("id").eq("endpoint", endpoint).maybeSingle();
  return !!data;
}
