// Permission to take money from a bank account (the legal answer A14). Beside
// Stripe's own authorization, the customer ticks our box. We keep the exact
// words, when and where it was ticked, and later Stripe's ids of the payment
// and of its mandate (Stripe's name for the authorization).
import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";

export type BankSubject = "proposal_payment" | "session_order" | "invoice" | "care_plan";
// What the page sends: the words of the box and when it was ticked.
export type BankTick = { text: string; at: string };

// Ticked, with exactly these words? Then when it was, never later than now.
export function tickedAt(tick: unknown, words: string, now = new Date()): string | null {
  const t = tick as Partial<BankTick> | null;
  const at = typeof t?.at === "string" ? Date.parse(t.at) : NaN;
  return t?.text === words && !Number.isNaN(at) ? new Date(Math.min(at, now.getTime())).toISOString() : null;
}

export async function saveBankConsent(db: SupabaseClient, c: {
  subject: BankSubject; subjectId: string; orgId: string | null; userId?: string | null; email?: string | null;
  words: string; tickedAt: string; ip: string | null; userAgent: string | null;
}): Promise<void> {
  const { error } = await db.from("bank_authorizations").insert({
    subject: c.subject, subject_id: c.subjectId, org_id: c.orgId, user_id: c.userId ?? null, email: c.email ?? null,
    words: c.words, ticked_at: c.tickedAt, ip: c.ip, user_agent: c.userAgent?.slice(0, 500) ?? null,
  });
  if (error) throw Object.assign(new Error("bank consent not saved"), { code: error.code });
}

// Once Stripe has the payment: its ids, on the newest permission for it.
export async function saveMandate(stripe: Stripe, db: SupabaseClient, subject: BankSubject, subjectId: string, intentId: string): Promise<void> {
  const { data, error } = await db.from("bank_authorizations").select("id, stripe_mandate_id")
    .eq("subject", subject).eq("subject_id", subjectId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw Object.assign(new Error("bank consent not read"), { code: error.code });
  if (!data || data.stripe_mandate_id) return; // not paid by bank, or already saved
  const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] });
  const charge = typeof intent.latest_charge === "object" ? intent.latest_charge : null;
  const mandate = charge?.payment_method_details?.us_bank_account?.mandate;
  const saved = await db.from("bank_authorizations").update({
    stripe_payment_intent_id: intentId, stripe_mandate_id: typeof mandate === "string" ? mandate : mandate?.id ?? null,
  }).eq("id", data.id);
  if (saved.error) throw Object.assign(new Error("mandate not saved"), { code: saved.error.code });
}
