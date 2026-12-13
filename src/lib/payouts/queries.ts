// What the partner and payout screens read, always with the signed-in
// person's own session: the database's read rules and functions decide
// what they get (migration 20261213105000_partners_payouts.sql).
//   Partner (/partner): their program, application, referrals (first name,
//     city, what they bought), rewards, payouts and cash balance.
//   Client (/refer) and partner: the money facts of a referrer (credit or
//     cash, transfer speed, bank account state, W-9).
//   Team (/team/affiliates/partners and /payouts): applications, partners,
//     runs, payouts and what is behind each, the program and 1099 reports.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { payoutSettingsFrom, type PayoutSettings } from "./rules";

async function db() {
  return createClient();
}

// Reads that fail show as empty; only the error code is logged.
function rows<T>(r: { data: unknown; error: { code?: string } | null }, what: string): T[] {
  if (r.error) console.error(`partners: ${what} failed`, r.error.code ?? "unknown");
  return (r.data ?? []) as T[];
}

// ---------------------------------------------------------------------
// Partner
// ---------------------------------------------------------------------
export type PartnerProgram = {
  referrer_id: string; status: "active" | "paused" | "removed"; brand_name: string | null; code: string | null; clicks: number;
  reward_form: "credit" | "cash"; payout_method: "standard" | "instant"; recipient_status: "none" | "pending" | "ready";
  terms_version: string | null; w9_on_file: boolean; tin_last4: string | null;
};

// The partner's program. A partner approved by email is linked to this
// account first (the first sign-in with that confirmed address).
export async function getPartnerProgram(): Promise<PartnerProgram | null> {
  const supabase = await db();
  await supabase.rpc("partner_link_account");
  const { data, error } = await supabase.rpc("partner_my_program");
  if (error) return null;
  return data as PartnerProgram | null;
}

export type Application = { id: string; status: "in_review" | "approved" | "declined"; decline_reason: string | null; created_at: string };
export async function myLatestApplication(): Promise<Application | null> {
  return rows<Application>(await (await db()).from("partner_applications")
    .select("id, status, decline_reason, created_at").order("created_at", { ascending: false }).limit(1), "application")[0] ?? null;
}

export type PartnerReferral = {
  id: string; first_name: string | null; city: string | null; status: "registered" | "review" | "joined" | "client" | "ended";
  joined_at: string; reserved_until: string | null; bought: string[]; earned_cents: number; pending_cents: number;
};
export async function listPartnerReferrals(): Promise<PartnerReferral[]> {
  return rows<PartnerReferral>(await (await db()).rpc("partner_my_referrals"), "referrals")
    .map((r) => ({ ...r, bought: r.bought ?? [], earned_cents: Number(r.earned_cents), pending_cents: Number(r.pending_cents) }));
}

export type PartnerReward = {
  id: string; first_name: string | null; offer_name: string | null; amount_cents: number; credit_cents: number | null;
  status: "pending" | "payable" | "paid" | "reversed"; form: "credit" | "cash" | null; payable_at: string; created_at: string;
};
export async function listPartnerRewards(): Promise<PartnerReward[]> {
  return rows<PartnerReward>(await (await db()).rpc("partner_my_rewards"), "rewards");
}

// ---------------------------------------------------------------------
// Any referrer's money facts (partner, or a client company)
// ---------------------------------------------------------------------
export type PayoutRow = {
  id: string; referrer_id: string; run_month: string; amount_cents: number; fee_cents: number; net_cents: number;
  method: "standard" | "instant"; status: string; approval_reasons: string[]; hold_reason: string | null;
  created_at: string; sent_at: string | null; paid_at: string | null;
};
const PAYOUT_COLS = "id, referrer_id, run_month, amount_cents, fee_cents, net_cents, method, status, approval_reasons, hold_reason, created_at, sent_at, paid_at";

export type ReferrerMoney = {
  canManage: boolean;            // this person makes the money choices (partner; client Owner)
  rewardForm: "credit" | "cash";
  method: "standard" | "instant";
  recipient: "none" | "pending" | "ready";
  w9: { on_file: boolean; tin_last4: string | null };
  payableCents: number;          // payable cash, not in a payout yet
  pendingCents: number;          // still in the 30-day hold
  payouts: PayoutRow[];
  creditBonusPercent: number | null;
};

export async function getReferrerMoney(referrerId: string): Promise<ReferrerMoney | null> {
  const supabase = await db();
  const [ref, can, earnings, payouts, forms, rules] = await Promise.all([
    supabase.from("referrers").select("reward_form, payout_method, recipient_status").eq("id", referrerId).maybeSingle(),
    supabase.rpc("referral_can_manage", { p_referrer: referrerId }),
    supabase.from("reward_earnings").select("amount_cents, status, form, payout_id").eq("referrer_id", referrerId).in("status", ["pending", "payable"]),
    supabase.from("payouts").select(PAYOUT_COLS).eq("referrer_id", referrerId).order("created_at", { ascending: false }).limit(24),
    supabase.from("referrer_tax_forms").select("tin_last4").eq("referrer_id", referrerId).eq("status", "active").limit(1),
    supabase.from("reward_rules").select("scope, referrer_id, credit_bonus_percent").is("retired_at", null),
  ]);
  const r = ref.data as { reward_form: "credit" | "cash"; payout_method: "standard" | "instant"; recipient_status: ReferrerMoney["recipient"] } | null;
  if (!r) return null;
  const e = rows<{ amount_cents: number; status: string; form: string | null; payout_id: string | null }>(earnings, "earnings");
  const form = rows<{ tin_last4: string }>(forms, "tax form")[0];
  const live = rows<{ scope: string; referrer_id: string | null; credit_bonus_percent: number | null }>(rules, "rules");
  // Their own rule if they have one, else the default they can read.
  const rule = live.find((x) => x.referrer_id === referrerId) ?? live.find((x) => x.scope !== "referrer");
  return {
    canManage: can.data === true, rewardForm: r.reward_form, method: r.payout_method, recipient: r.recipient_status,
    w9: { on_file: !!form, tin_last4: form?.tin_last4 ?? null },
    payableCents: e.filter((x) => x.status === "payable" && x.form === "cash" && !x.payout_id).reduce((s, x) => s + x.amount_cents, 0),
    pendingCents: e.filter((x) => x.status === "pending").reduce((s, x) => s + x.amount_cents, 0),
    payouts: rows<PayoutRow>(payouts, "payouts"),
    creditBonusPercent: rule?.credit_bonus_percent ?? null,
  };
}

// ---------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------
export type ApplicationRow = Application & {
  user_id: string | null; email: string; name: string; brand_name: string | null; website: string | null;
  promotion: string | null; source: "portal" | "site"; reviewed_at: string | null;
};
export async function listApplications(): Promise<ApplicationRow[]> {
  return rows<ApplicationRow>(await (await db()).from("partner_applications")
    .select("id, user_id, email, name, brand_name, website, promotion, source, status, decline_reason, created_at, reviewed_at")
    .order("created_at", { ascending: false }).limit(100), "applications");
}

export type PartnerRow = { id: string; status: string; brand_name: string | null; user_id: string | null; reward_form: string; created_at: string };
export async function listPartners(): Promise<PartnerRow[]> {
  return rows<PartnerRow>(await (await db()).from("referrers")
    .select("id, status, brand_name, user_id, reward_form, created_at").eq("type", "partner")
    .order("created_at", { ascending: false }).limit(300), "partners");
}

export type RunRow = { run_month: string; built_at: string | null; payouts: number; total_cents: number };
export async function listRuns(): Promise<RunRow[]> {
  return rows<RunRow>(await (await db()).from("payout_runs").select("run_month, built_at, payouts, total_cents")
    .order("run_month", { ascending: false }).limit(12), "runs").map((r) => ({ ...r, total_cents: Number(r.total_cents) }));
}

export async function listAllPayouts(): Promise<PayoutRow[]> {
  return rows<PayoutRow>(await (await db()).from("payouts").select(PAYOUT_COLS)
    .order("created_at", { ascending: false }).limit(200), "payouts");
}

export type PayoutLine = {
  earning_id: string; company: string; invoice_number: string | null; offer_name: string | null; paid_at: string | null;
  amount_cents: number; clawback: boolean; was_held: boolean;
};
export async function payoutLines(payoutId: string): Promise<PayoutLine[]> {
  return rows<PayoutLine>(await (await db()).rpc("payout_lines", { p_payout: payoutId }), "payout lines");
}

export type ReportRow = { referrer_id: string; revenue_cents: number; earned_cents: number; paid_cents: number; credit_paid_cents: number; cash_paid_cents: number };
export async function programReport(): Promise<ReportRow[]> {
  return rows<ReportRow>(await (await db()).from("referral_program_report").select("*"), "report").map((r) => ({
    referrer_id: r.referrer_id, revenue_cents: Number(r.revenue_cents), earned_cents: Number(r.earned_cents),
    paid_cents: Number(r.paid_cents), credit_paid_cents: Number(r.credit_paid_cents), cash_paid_cents: Number(r.cash_paid_cents),
  }));
}

export type TaxYearRow = {
  referrer_id: string; name: string | null; type: string; paid_cents: number; fee_cents: number; payouts: number;
  w9_on_file: boolean; tin_last4: string | null; threshold_cents: number; reaches_threshold: boolean;
};
export async function taxYearReport(year: number): Promise<TaxYearRow[]> {
  return rows<TaxYearRow>(await (await db()).rpc("payout_tax_year_report", { p_year: year }), "1099 report")
    .map((r) => ({ ...r, paid_cents: Number(r.paid_cents), fee_cents: Number(r.fee_cents), payouts: Number(r.payouts) }));
}

// The payout amounts anyone signed in may be told (minimum, fee, approval).
export async function getPayoutSettings(): Promise<PayoutSettings> {
  const { data } = await (await db()).rpc("payout_public_settings");
  return payoutSettingsFrom(data as Record<string, unknown> | null);
}
