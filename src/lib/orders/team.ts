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
  reviewed_at: string | null; created_at: string;
  organizations: { name: string } | null;
  quotes: {
    status: string; proposal_number: number; countersigned_at: string | null; cancelled_at: string | null;
    // What happened after both sides signed (20270102153000_order_life.sql).
    order_progress?: { work_started_at: string | null; ready_at: string | null; handed_over_at: string | null; cancelled_at: string | null } | null;
    proposal_payments: { status: string }[];
    contracts: { status: string; signatures: { checks: { confirmations?: { text: string; at: string }[] } | null }[] }[];
  } | null;
};

// Where an order is: waiting for the customer, a payment that clears, MioDio's
// signature, or done. Null: it needs a price first, so there is no agreement.
export function orderStep(o: Pick<TeamOrder, "quotes">): "toSign" | "toPay" | "clearing" | "signForMioDio" | "signed"
  | "working" | "ready" | "handedOver" | "customerCancelled" | "cancelled" | "closed" | null {
  const q = o.quotes;
  if (!q) return null;
  const life = q.order_progress;
  if (life?.cancelled_at) return "customerCancelled";
  if (q.cancelled_at) return "cancelled";
  if (life?.handed_over_at) return "handedOver";
  if (life?.ready_at) return "ready";
  if (life?.work_started_at) return "working";
  if (q.status === "sent") return "toSign";
  if (q.status !== "accepted") return "closed"; // replaced by another order, or expired
  if (q.proposal_payments.some((p) => p.status === "paid")) return q.countersigned_at ? "signed" : "signForMioDio";
  return q.proposal_payments.some((p) => p.status === "processing") ? "clearing" : "toPay";
}

// The boxes the customer ticked, word for word, each with its time.
export const ticked = (o: Pick<TeamOrder, "quotes">) =>
  o.quotes?.contracts.find((c) => c.status === "signed")?.signatures[0]?.checks?.confirmations ?? [];

export async function listOrders(): Promise<TeamOrder[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("orders")
    .select("id, org_id, quote_id, intake_session_id, channel, kind, lines, unlisted, reasons, total_cents, buyer_name, buyer_email, reviewed_at, created_at, organizations(name), quotes(status, proposal_number, countersigned_at, cancelled_at, order_progress(work_started_at, ready_at, handed_over_at, cancelled_at), proposal_payments(status), contracts(status, signatures(checks)))")
    .order("created_at", { ascending: false }).limit(200);
  if (error) throw Object.assign(new Error("orders"), { code: error.code });
  return data as unknown as TeamOrder[];
}

// Paid Strategy Sessions that wait for MioDio's signature.
export type SessionToSign = { id: string; org_id: string | null; name: string; email: string; company: string; place: "remote" | "onsite"; paid_at: string };
export async function sessionsToSign(): Promise<SessionToSign[]> {
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("session_orders_to_sign");
  if (error) throw Object.assign(new Error("sessions to sign"), { code: error.code });
  return data as SessionToSign[];
}

export async function loadOrderSettings(): Promise<OrderSettings> {
  const { supabase } = await getAuth();
  const { data } = await supabase.from("settings").select("value").eq("key", "orders").maybeSingle();
  return readOrderSettings(data?.value);
}
