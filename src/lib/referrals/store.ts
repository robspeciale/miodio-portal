// The referral code's one door to the database for SERVER work (rewards
// from the Stripe webhook, attribution after sign-up, the daily job).
//
// Rewards are "Write: Server" (migration 20261212109000_referrals.sql), so
// this store uses the server's secret key. The unit tests pass a pretend
// store held in memory instead (tests/referrals-earn.test.ts), so no
// database or network is needed there.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Offer, PaidInvoice, PriorEarning, Rule, NewEarning } from "./rules";

export type LiveReferral = {
  id: string;
  referrerId: string;
  referrerOrgId: string | null;
  status: "reserved" | "active" | "held";
  rule: Rule;
};

export type EarningRow = NewEarning & {
  referralId: string;
  referrerId: string;
  orgId: string;
  invoiceId: string;
  ruleId: string;
  payableAt: string;
};

export interface ReferralStore {
  // The company an invoice belongs to (null: not linked to a company yet).
  invoiceOrg(invoiceId: string): Promise<string | null>;
  // The company's live referral (not ended), with its locked rule and rates.
  referralForOrg(orgId: string): Promise<LiveReferral | null>;
  // Every paid invoice of the company with its lines.
  paidInvoices(orgId: string): Promise<PaidInvoice[]>;
  offers(): Promise<Map<string, Offer>>;
  priorEarnings(referralId: string): Promise<PriorEarning[]>;
  // Inserts the rewards; a line that already has one is skipped (a webhook
  // delivered twice). Answers how many were new.
  insertEarnings(rows: EarningRow[]): Promise<number>;
  // A reserved (registered) lead paid: its referral is now simply active.
  activate(referralId: string): Promise<void>;
  holdDays(): Promise<number>;
  // What was paid on an invoice, and how much of it was refunded.
  refundState(invoiceId: string): Promise<{ paidCents: number; refundedCents: number }>;
  reverseInvoice(invoiceId: string, reason: "refund" | "dispute"): Promise<{ reversed: number; credit_used: number }>;
}

class ReferralStoreError extends Error {
  constructor(public readonly code: string) {
    super(`referral store: ${code}`);
  }
}
// A database error stops the step with its short code only (never the
// message), so the webhook answers 500 and Stripe tries again.
function must<T>(r: { data: T | null; error: { code?: string } | null }): T | null {
  if (r.error) throw new ReferralStoreError(r.error.code ?? "db_error");
  return r.data;
}

type InvoiceJoin = {
  id: string; paid_at: string | null; created_at: string; kind: PaidInvoice["kind"]; quote_id: string | null;
  booking_id: string | null; credits: { kind: string } | null;
  invoice_items: { id: string; offer_id: string | null; amount_cents: number; credit_applied_cents: number; is_expense: boolean; position: number }[];
};

export function supabaseReferralStore(db: SupabaseClient): ReferralStore {
  return {
    async invoiceOrg(invoiceId) {
      const row = must(await db.from("invoices").select("org_id").eq("id", invoiceId).maybeSingle()) as { org_id: string | null } | null;
      return row?.org_id ?? null;
    },

    async referralForOrg(orgId) {
      const ref = must(await db.from("referrals")
        .select("id, referrer_id, status, rule_id, referrers(org_id)")
        .eq("org_id", orgId).neq("status", "ended").maybeSingle()) as
        { id: string; referrer_id: string; status: LiveReferral["status"]; rule_id: string; referrers: { org_id: string | null } | null } | null;
      if (!ref) return null;
      const rule = must(await db.from("reward_rules")
        .select("id, duration, months, cap_cents, reward_rates(id, offer_id, kind, flat_cents, percent_bps)")
        .eq("id", ref.rule_id).single()) as {
          id: string; duration: Rule["duration"]; months: number | null; cap_cents: number | null;
          reward_rates: { id: string; offer_id: string | null; kind: "flat" | "percent"; flat_cents: number | null; percent_bps: number | null }[];
        };
      return {
        id: ref.id, referrerId: ref.referrer_id, referrerOrgId: ref.referrers?.org_id ?? null, status: ref.status,
        rule: {
          id: rule.id, duration: rule.duration, months: rule.months, capCents: rule.cap_cents,
          rates: rule.reward_rates.map((r) => ({ id: r.id, offerId: r.offer_id, kind: r.kind, flatCents: r.flat_cents, percentBps: r.percent_bps })),
        },
      };
    },

    async paidInvoices(orgId) {
      const rows = (must(await db.from("invoices")
        .select("id, paid_at, created_at, kind, quote_id, booking_id, credits(kind), invoice_items(id, offer_id, amount_cents, credit_applied_cents, is_expense, position)")
        .eq("org_id", orgId).eq("status", "paid")) ?? []) as unknown as InvoiceJoin[];
      return rows.map((r) => ({
        id: r.id, paidAt: r.paid_at ?? r.created_at, kind: r.kind, quoteId: r.quote_id, bookingId: r.booking_id,
        clarityCreditApplied: r.credits?.kind === "clarity_session",
        lines: [...r.invoice_items].sort((a, b) => a.position - b.position).map((i) => ({
          id: i.id, offerId: i.offer_id, amountCents: i.amount_cents, creditAppliedCents: i.credit_applied_cents, isExpense: i.is_expense,
        })),
      }));
    },

    async offers() {
      const rows = (must(await db.from("offers").select("id, key, offer_type")) ?? []) as { id: string; key: string; offer_type: Offer["type"] }[];
      return new Map(rows.map((o) => [o.id, { id: o.id, key: o.key, type: o.offer_type }]));
    },

    async priorEarnings(referralId) {
      const rows = (must(await db.from("reward_earnings")
        .select("offer_id, rate_kind, amount_cents, clarity_offset_cents, status").eq("referral_id", referralId)) ?? []) as
        { offer_id: string | null; rate_kind: "flat" | "percent"; amount_cents: number; clarity_offset_cents: number; status: string }[];
      return rows.map((r) => ({
        offerId: r.offer_id, rateKind: r.rate_kind, amountCents: r.amount_cents,
        clarityOffsetCents: r.clarity_offset_cents, reversed: r.status === "reversed",
      }));
    },

    async insertEarnings(rows) {
      if (!rows.length) return 0;
      const data = must(await db.from("reward_earnings").upsert(rows.map((r) => ({
        referral_id: r.referralId, referrer_id: r.referrerId, org_id: r.orgId, invoice_id: r.invoiceId,
        invoice_item_id: r.invoiceItemId, offer_id: r.offerId, rule_id: r.ruleId, rate_id: r.rateId,
        rate_kind: r.rateKind, base_cents: r.baseCents, amount_cents: r.amountCents,
        clarity_offset_cents: r.clarityOffsetCents, upgrade_offset_cents: r.upgradeOffsetCents, payable_at: r.payableAt,
      })), { onConflict: "invoice_item_id", ignoreDuplicates: true }).select("id")) as unknown[] | null;
      return data?.length ?? 0;
    },

    async activate(referralId) {
      must(await db.from("referrals").update({ status: "active" }).eq("id", referralId).eq("status", "reserved"));
    },

    async holdDays() {
      const row = must(await db.from("settings").select("value").eq("key", "referrals").maybeSingle()) as { value: Record<string, unknown> } | null;
      const days = row?.value?.hold_days;
      return typeof days === "number" && Number.isInteger(days) && days >= 0 ? days : 30;
    },

    async refundState(invoiceId) {
      const inv = must(await db.from("invoices").select("amount_paid_cents").eq("id", invoiceId).maybeSingle()) as { amount_paid_cents: number } | null;
      const refunds = (must(await db.from("payments").select("amount_cents")
        .eq("invoice_id", invoiceId).eq("kind", "refund").eq("status", "succeeded")) ?? []) as { amount_cents: number }[];
      return { paidCents: inv?.amount_paid_cents ?? 0, refundedCents: refunds.reduce((s, r) => s + r.amount_cents, 0) };
    },

    async reverseInvoice(invoiceId, reason) {
      return must(await db.rpc("referral_reverse_invoice", { p_invoice: invoiceId, p_reason: reason })) as { reversed: number; credit_used: number };
    },
  };
}
