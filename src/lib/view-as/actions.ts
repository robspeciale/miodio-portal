"use server";
// Server actions for "view as client": start a session, end it, and record
// each page opened while viewing.
//
// The database does the checking (migration 20261208000200): only holders of
// impersonate.view_as (superadmins) after two-factor can start one, the
// reason must be 10 to 500 characters, and each start and end goes in the
// audit log. These actions only add the cookie that carries the session id.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { CLIENT_HOME, VIEW_AS_PAGE } from "@/lib/auth/route-for";
import { isUuid } from "@/lib/approvals/queries";
import { VIEW_AS_COOKIE, encodeViewAsCookie, parseViewAsCookie, viewAsCookieOptions } from "./cookie";

export type StartState = {
  error?: "pickCompany" | "reasonShort" | "reasonLong" | "notAllowed" | "generic";
  org?: string; // the choices come back with an error, so they are not lost
  reason?: string;
};

// Ends the session named in the cookie (if any) and removes the cookie.
async function endCurrent(): Promise<void> {
  const store = await cookies();
  const current = parseViewAsCookie(store.get(VIEW_AS_COOKIE)?.value, Date.now());
  if (current) {
    // As the superadmin themselves (no x-view-as header): end_view_as only
    // ends a session that belongs to the caller.
    const supabase = await createClient({ viewAs: false });
    await supabase.rpc("end_view_as", { p_session: current.sessionId });
  }
  store.delete(VIEW_AS_COOKIE);
}

// The start form sends: org (the company id) and reason.
export async function startViewAs(_prev: StartState, form: FormData): Promise<StartState> {
  const org = String(form.get("org") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (!isUuid(org)) return { error: "pickCompany", reason };
  if (reason.length < 10) return { error: "reasonShort", org, reason };
  if (reason.length > 500) return { error: "reasonLong", org, reason };

  // A new session replaces any earlier one in this browser.
  await endCurrent();

  const supabase = await createClient({ viewAs: false });
  const { data: sessionId, error } = await supabase.rpc("start_view_as", { p_org: org, p_reason: reason });
  if (error || typeof sessionId !== "string") {
    // For the server log: the database's error code and message only (no
    // reason text, no personal details).
    console.error("start_view_as failed:", error?.code, error?.message);
    return { error: error?.code === "42501" ? "notAllowed" : "generic", org, reason };
  }
  // The end time comes from the database (30 minutes after the start), so
  // the cookie and the banner agree with the rule the database enforces.
  const { data: row } = await supabase
    .from("impersonation_sessions").select("expires_at").eq("id", sessionId).maybeSingle();
  const now = Date.now();
  const expiresAt = row?.expires_at ? Date.parse(row.expires_at as string) : now + 30 * 60 * 1000;

  (await cookies()).set(VIEW_AS_COOKIE, encodeViewAsCookie(sessionId, expiresAt), viewAsCookieOptions(expiresAt, now));
  redirect(CLIENT_HOME);
}

// "End now" in the banner (and on the view-as page).
export async function endViewAs(): Promise<void> {
  await endCurrent();
  redirect(`${VIEW_AS_PAGE}?ended=1`);
}

// "Every page opened is logged" (the plan's view-as rules). The banner calls
// this once for each page the superadmin opens while viewing. The database
// accepts it only inside a live view-as session. Errors are ignored: a
// missing log line must never block the page.
export async function logViewAsPage(path: string): Promise<void> {
  if (typeof path !== "string" || !/^\/[A-Za-z0-9/_-]{0,199}$/.test(path)) return;
  const supabase = await createClient();
  await supabase.rpc("log_view_as_page", { p_path: path });
}
