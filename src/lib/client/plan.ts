// "Your plan" and the coming call, for the client's home page. Read as the
// signed-in person, so the database decides what comes back (public.my_plan
// gives only the plan card, never the chat it came from).
import "server-only";
import { getAuth } from "@/lib/auth/session";
import type { PlanCardItem } from "@/lib/intake/plan-card";

export type MyCall = { starts: string; meetUrl: string | null; changeUrl: string | null };

// The services on the newest plan the chat showed them; empty when there is none.
export async function getMyPlan(orgId: string): Promise<PlanCardItem[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("my_plan", { p_org: orgId });
  if (error) throw new Error(`Client portal query failed: ${error.message}`);
  return (data as { items: PlanCardItem[] } | null)?.items ?? [];
}

// Their next free Clarity Call, from now until it is over.
export async function getMyCall(orgId: string): Promise<MyCall | null> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("bookings").select("starts_at, meet_url, cal_booking_uid, cal_event_type_id")
    .eq("org_id", orgId).eq("booking_type", "plan_review").eq("status", "confirmed")
    .gt("ends_at", new Date().toISOString()).order("starts_at").limit(1).maybeSingle();
  if (error) throw new Error(`Client portal query failed: ${error.message}`);
  const row = data as { starts_at: string; meet_url: string | null; cal_booking_uid: string; cal_event_type_id: string } | null;
  if (!row) return null;
  // Calls on our own calendar have a page to change them, until they start.
  const canChange = row.cal_event_type_id === "portal" && Date.parse(row.starts_at) > Date.now();
  return { starts: row.starts_at, meetUrl: row.meet_url, changeUrl: canChange ? `/book/${row.cal_booking_uid}` : null };
}
