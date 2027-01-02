// The Strategy Session purchases in the database (migration
// 20270102140000_session_orders.sql). Uses the server's secret-key client: the
// code in the page's address is the key to one purchase, so whoever calls this
// has that code, or has checked who is asking.
import "server-only";
import { currentPriceCents } from "@/lib/billing/founding";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isBillingConfigured } from "../billing/config";
import { readRules } from "../calendar/rules";
import { portalUrl } from "../email/templates/layout";
import { isOrderCode, type Place, type SessionLine, type SessionOrder } from "./order";

export function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("session order store"), { code: result.error.code ?? "db_error" });
  return result.data;
}

export const orderUrl = (code: string) => portalUrl(`/strategy-session/${code}`);

export async function orderByCode(db: SupabaseClient, code: unknown): Promise<SessionOrder | null> {
  if (!isOrderCode(code)) return null;
  return check(await db.from("session_orders").select("*").eq("code", code).maybeSingle()) as SessionOrder | null;
}
export async function orderBy(db: SupabaseClient, column: "id" | "booking_id", value: string): Promise<SessionOrder | null> {
  return check(await db.from("session_orders").select("*").eq(column, value).maybeSingle()) as SessionOrder | null;
}

// Changes a purchase, only while it is still in one of these states. False: it moved on meanwhile.
export async function updateOrder(db: SupabaseClient, id: string, from: SessionOrder["status"][], patch: Partial<SessionOrder>): Promise<boolean> {
  return (check(await db.from("session_orders").update(patch).eq("id", id).in("status", from).select("id")) as unknown[]).length > 0;
}

// What a session costs, from the catalog. Null: it can't be paid for online
// now (no Stripe keys, or a price is missing).
export async function sessionLines(db: SupabaseClient): Promise<Record<Place, SessionLine[]> | null> {
  if (!isBillingConfigured()) return null;
  const rows = check(await db.from("offers").select("id, key, offer_type, list_price_cents, founding_price_cents")
    .in("key", ["clarity_remote", "clarity_onsite", "onsite_travel"]).eq("active", true)) as {
      id: string; key: string; offer_type: string; list_price_cents: number | null; founding_price_cents: number | null }[];
  const line = (key: string, description: string): SessionLine | null => {
    const o = rows.find((r) => r.key === key);
    const cents = o && currentPriceCents(o);
    return o && cents ? { offer_id: o.id, description, amount_cents: cents, is_expense: o.offer_type === "expense" } : null;
  };
  const remote = line("clarity_remote", "Strategy Session, remote");
  const onsite = line("clarity_onsite", "Strategy Session, onsite");
  const travel = line("onsite_travel", "Onsite travel");
  return remote && onsite && travel ? { remote: [remote], onsite: [onsite, travel] } : null;
}

export async function sessionMinutes(db: SupabaseClient): Promise<Record<Place, number>> {
  const row = check(await db.from("settings").select("value").eq("key", "booking_calendar").maybeSingle()) as { value: unknown } | null;
  const rules = readRules(row?.value);
  return { remote: rules.remoteMinutes, onsite: rules.onsiteMinutes };
}

// Have they booked a Clarity Call (in this chat, or as this customer)? Then
// the page does not suggest one again. An address
// typed on the website doesn't count: the page would tell strangers about it.
export async function hasCall(db: SupabaseClient, order: Pick<SessionOrder, "intake_session_id" | "org_id" | "channel" | "email">): Promise<boolean> {
  const calls = () => db.from("bookings").select("id").eq("booking_type", "plan_review").in("status", ["held", "confirmed"]).limit(1);
  const asks = [
    ...(order.intake_session_id ? [calls().eq("intake_session_id", order.intake_session_id)] : []),
    ...(order.channel === "portal" && order.org_id ? [calls().eq("org_id", order.org_id)] : []),
    ...(order.channel === "portal" && order.email ? [calls().ilike("attendee_email", order.email.replace(/[\\%_]/g, "\\$&"))] : []),
  ];
  return (await Promise.all(asks)).some((r) => (check(r) as unknown[]).length > 0);
}

// A session that was paid back can't be booked any more.
export async function isRefunded(db: SupabaseClient, orderId: string): Promise<boolean> {
  const rows = check(await db.from("payments").select("id, invoices!inner(session_order_id)").eq("invoices.session_order_id", orderId)
    .eq("kind", "refund").in("status", ["succeeded", "processing"]).limit(1)) as unknown[];
  return rows.length > 0;
}

// What the billing code needs of it (billing/deps.ts).
export type SessionOrderStore = {
  byId(id: string): Promise<SessionOrder | null>;
  ofBooking(bookingId: string): Promise<SessionOrder | null>;
  update(id: string, from: SessionOrder["status"][], patch: Partial<SessionOrder>): Promise<boolean>;
  company(id: string): Promise<string>; // whose it is: a new lead when nobody is known
  paid(id: string, lines: SessionLine[]): Promise<string>; // the bank payment arrived: its paid record
  refunded(id: string): Promise<boolean>; // the bank payment was given back
  unbooked(paidBefore: Date): Promise<SessionOrder[]>; // paid, no time picked, not reminded yet
  countersign(id: string): Promise<boolean>; // MioDio's signature, when the portal may sign by itself. True: it is signed
  signaturePng(id: string): Promise<string | null>; // the picture of MioDio's signature
  unsent(): Promise<SessionOrder[]>; // paid, and the signed copy did not go out yet
};
export const sessionOrderStore = (db: SupabaseClient): SessionOrderStore => ({
  byId: (id) => orderBy(db, "id", id),
  ofBooking: (id) => orderBy(db, "booking_id", id),
  update: (id, from, patch) => updateOrder(db, id, from, patch),
  company: async (id) => check(await db.rpc("session_order_company", { p_order: id })) as string,
  paid: async (id, lines) => check(await db.rpc("session_order_paid", { p_order: id, p_lines: lines })) as string,
  refunded: (id) => isRefunded(db, id),
  unbooked: async (before) => check(await db.from("session_orders").select("*").eq("status", "paid").is("reminded_at", null)
    .lt("paid_at", before.toISOString()).limit(50)) as SessionOrder[],
  countersign: async (id) => check(await db.rpc("session_order_countersign", { p_order: id })) as boolean,
  signaturePng: async (id) => (check(await db.from("countersignatures").select("image_png").eq("id", id).maybeSingle()) as { image_png: string } | null)?.image_png ?? null,
  unsent: async () => check(await db.from("session_orders").select("*").not("paid_at", "is", null).not("agreement", "is", null)
    .is("agreement_sent_at", null).order("paid_at").limit(20)) as SessionOrder[],
});

// Starts a purchase, or goes on with the one this chat already has: an unpaid
// one takes the new details, a paid one is left as it is.
export type OrderStart = Partial<Pick<SessionOrder, "place" | "address" | "name" | "email" | "time_zone" | "wanted_start" | "org_id">>;
export async function startOrder(db: SupabaseClient, who: { sessionId: string; userId: string; channel: SessionOrder["channel"] }, details: OrderStart): Promise<SessionOrder> {
  const last = check(await db.from("session_orders").select("*").eq("intake_session_id", who.sessionId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle()) as SessionOrder | null;
  if (last && last.status !== "booked") {
    if (last.status === "open" && Object.keys(details).length) await updateOrder(db, last.id, ["open"], details);
    return last;
  }
  // Booked, and still to come: their page shows it.
  if (last?.booking_id) {
    const live = check(await db.from("bookings").select("id").eq("id", last.booking_id).in("status", ["held", "confirmed"])
      .gt("ends_at", new Date().toISOString()).maybeSingle());
    if (live) return last;
  }
  return check(await db.from("session_orders").insert({
    code: randomBytes(16).toString("hex"), intake_session_id: who.sessionId, user_id: who.userId, channel: who.channel, ...details,
  }).select("*").single()) as SessionOrder;
}
