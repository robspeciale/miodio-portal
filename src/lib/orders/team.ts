// The team's list of orders (/team/orders). Read with the person's own
// session, so the database decides which ones they see.
import "server-only";
import { getAuth } from "../auth/session";
import type { Reason } from "./order";
import { readOrderSettings, type OrderSettings } from "./settings";

export type TeamOrder = {
  id: string; org_id: string | null; quote_id: string | null; intake_session_id: string | null;
  channel: "website" | "portal"; kind: "placed" | "needs_price";
  lines: { offer: string; name: string; quantity: number; unit_cents: number }[];
  unlisted: string[]; reasons: Reason[]; total_cents: number; buyer_name: string; buyer_email: string;
  waiver_text: string | null; agreed_at: string | null; reviewed_at: string | null; created_at: string;
  organizations: { name: string } | null;
  quotes: { status: string; proposal_number: number } | null;
};

export async function listOrders(): Promise<TeamOrder[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("orders")
    .select("id, org_id, quote_id, intake_session_id, channel, kind, lines, unlisted, reasons, total_cents, buyer_name, buyer_email, waiver_text, agreed_at, reviewed_at, created_at, organizations(name), quotes(status, proposal_number)")
    .order("created_at", { ascending: false }).limit(200);
  if (error) throw Object.assign(new Error("orders"), { code: error.code });
  return data as unknown as TeamOrder[];
}

export async function loadOrderSettings(): Promise<OrderSettings> {
  const { supabase } = await getAuth();
  const { data } = await supabase.from("settings").select("value").eq("key", "orders").maybeSingle();
  return readOrderSettings(data?.value);
}
