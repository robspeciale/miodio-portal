// The real outside world for the payout job (./run.ts) and the payouts
// webhook (./webhook.ts): the database through the server's secret key
// (payouts are "Write: Server"), notify() for statements, the alert sender,
// and Stripe Global Payouts when it is switched on.
//
// Each database step is one function in migration 20261213105000, which
// checks the rules itself. Errors stop the step with their short code only.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { alertAfter } from "../alerts/dispatch";
import { notify } from "../notifications/notify";
import { supabaseStore } from "../notifications/store";
import { payoutSettingsFrom, type Candidate } from "./rules";
import { isPayoutsConfigured, stripePayoutProvider } from "./provider";
import type { PayoutDeps, PrepareResult } from "./run";
import type { StatementNumbers } from "./emails";

class PayoutStoreError extends Error {
  constructor(public readonly code: string) {
    super(`payout store: ${code}`);
  }
}
function must<T>(r: { data: unknown; error: { code?: string } | null }): T {
  if (r.error) throw new PayoutStoreError(r.error.code ?? "db_error");
  return r.data as T;
}

type CandidateRow = {
  referrer_id: string; status: Candidate["status"]; method: Candidate["method"]; recipient_ready: boolean;
  has_w9: boolean; has_prior_payout: boolean;
  earnings: { id: string; amount_cents: number; flagged: boolean }[]; clawbacks: { id: string; amount_cents: number }[];
};

// The database half of the deps (also used by the webhook and actions).
export function payoutDb(db: SupabaseClient) {
  return {
    async settings() {
      const row = must<{ value: Record<string, unknown> } | null>(await db.from("settings").select("value").eq("key", "referrals").maybeSingle());
      return payoutSettingsFrom(row?.value);
    },
    async runStart(month: string) {
      return must<"build" | "done">(await db.rpc("payout_run_start", { p_month: month }));
    },
    async candidates(): Promise<Candidate[]> {
      return (must<CandidateRow[] | null>(await db.rpc("payout_candidates")) ?? []).map((r) => ({
        referrerId: r.referrer_id, status: r.status, method: r.method, recipientReady: r.recipient_ready,
        hasW9: r.has_w9, hasPriorPayout: r.has_prior_payout,
        earnings: r.earnings.map((e) => ({ id: e.id, amountCents: e.amount_cents, flagged: e.flagged })),
        clawbacks: r.clawbacks.map((e) => ({ id: e.id, amountCents: e.amount_cents })),
      }));
    },
    async createPayout(referrerId: string, month: string, d: Parameters<PayoutDeps["createPayout"]>[2]) {
      return must<string>(await db.rpc("payout_create", {
        p_referrer: referrerId, p_month: month, p_earnings: d.earningIds, p_clawbacks: d.clawbackIds,
        p_amount: d.amountCents, p_fee: d.feeCents, p_method: d.method, p_reasons: d.reasons,
      }));
    },
    async runFinish(month: string) {
      must(await db.rpc("payout_run_finish", { p_month: month }));
    },
    async toSend() {
      return (must<{ id: string }[] | null>(await db.rpc("payouts_to_send")) ?? []).map((r) => r.id);
    },
    async prepareSend(payoutId: string) {
      return must<PrepareResult>(await db.rpc("payout_prepare_send", { p_payout: payoutId }));
    },
    async markSent(payoutId: string, stripeId: string) {
      must(await db.rpc("payout_mark_sent", { p_payout: payoutId, p_stripe_id: stripeId }));
    },
    async claimStatements(month: string) {
      return must<boolean>(await db.rpc("payout_run_claim_statements", { p_month: month })) === true;
    },
    async statementReferrers() {
      return (must<{ referrer_id: string }[] | null>(await db.rpc("statement_referrers")) ?? []).map((r) => r.referrer_id);
    },
    async statement(referrerId: string, from: Date, to: Date, month: string) {
      const s = must<StatementNumbers>(await db.rpc("referrer_statement", {
        p_referrer: referrerId, p_from: from.toISOString(), p_to: to.toISOString(), p_month: month,
      }));
      const n = (x: unknown) => Number(x ?? 0);
      return { ...s, earned_cents: n(s.earned_cents), credited_cents: n(s.credited_cents), cash_paid_cents: n(s.cash_paid_cents),
        pending_cents: n(s.pending_cents), payable_cents: n(s.payable_cents), payout_cents: s.payout_cents === null ? null : n(s.payout_cents) };
    },
    async people(referrerId: string) {
      return (must<{ user_id: string; org_id: string | null; link: string }[] | null>(
        await db.rpc("referrer_alert_people", { p_referrer: referrerId })) ?? [])
        .map((p) => ({ userId: p.user_id, orgId: p.org_id, link: p.link }));
    },
  };
}

// Everything the daily job needs. Throws when the server key is missing
// (the route answers 503).
export function payoutDeps(): PayoutDeps {
  const db = createAdminClient();
  const notifyStore = supabaseStore();
  return {
    ...payoutDb(db),
    // Statements are "billing" alerts and are sent at once (a monthly
    // summary is never held for the daily digest).
    notify: (userId, payload, email) => notify(userId, "billing", payload, notifyStore, { email, instant: true }),
    alert: alertAfter,
    provider: isPayoutsConfigured() ? stripePayoutProvider() : null,
  };
}
