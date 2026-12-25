// Who may use the team's calendar: a signed-in team member who passed
// two-factor, and is not looking at the portal as a client (then everything
// is read-only). Every calendar action and route asks this first.
import "server-only";
import { getAuth } from "../auth/session";
import { routeFor } from "../auth/route-for";
import { createAdminClient } from "../supabase/admin";
import { check } from "./store";

export async function teamMember() {
  const { supabase, state, claims, email } = await getAuth();
  const id = claims?.sub as string | undefined;
  if (!id || !state.staffRole || state.viewingAs || routeFor("/team/calendar", state)) return null;
  const row = (await supabase.from("staff_members").select("full_name").eq("user_id", id).maybeSingle()).data as { full_name: string | null } | null;
  return { id, name: row?.full_name || email, supabase };
}

// A line in the audit log (never the Google key).
export async function auditCalendar(action: string, userId: string, summary: string) {
  check(await createAdminClient().rpc("log_audit_event", {
    p_action: action, p_org: null, p_target_table: "calendar_connections", p_target_id: userId, p_summary: summary, p_details: {},
  }));
}
