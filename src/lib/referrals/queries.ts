// What the referral screens read, always with the signed-in person's own
// session: the database's read rules and functions decide what they get
// (migration 20261212109000_referrals.sql).
//   Client "Refer and earn" (/refer): their program, referrals (first name
//     and status only), rewards, registered leads, rates and credit.
//   Team "Affiliates" (/team/affiliates): everyone who can refer, the rules,
//     the registered-leads queue, reservations and holds, the settings.
import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { creditRemaining } from "@/lib/billing/money";

async function db() {
  return createClient();
}

// Reads that fail show as empty rather than breaking the page; the error
// code is logged (never the data).
function rows<T>(r: { data: unknown; error: { code?: string } | null }, what: string): T[] {
  if (r.error) console.error(`referrals: ${what} failed`, r.error.code ?? "unknown");
  return (r.data ?? []) as T[];
}

// ---------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------
// referrer_id and code stay empty until the Owner accepts the terms.
export type Program = {
  referrer_id: string | null; code: string | null; status: string; clicks: number;
  accepted: boolean;     // accepted the current terms
  is_customer: boolean;  // only current customers can join
  can_accept: boolean;   // this person is the company's Owner
  running: boolean;      // the program has not ended
};

// The company's place in the program (needs referrals.share).
export const getProgram = cache(async (orgId: string): Promise<Program | null> => {
  const { data, error } = await (await db()).rpc("referral_my_program", { p_org: orgId });
  if (error) return null;
  return data as Program | null;
});

export type MyReferral = {
  id: string; first_name: string | null; status: "registered" | "review" | "joined" | "client" | "ended";
  joined_at: string; reserved_until: string | null; earned_cents: number; pending_cents: number;
};
export async function listMyReferrals(orgId: string): Promise<MyReferral[]> {
  return rows<MyReferral>(await (await db()).rpc("referral_my_referrals", { p_org: orgId }), "referrals")
    .map((r) => ({ ...r, earned_cents: Number(r.earned_cents), pending_cents: Number(r.pending_cents) }));
}

export type MyReward = {
  id: string; first_name: string | null; offer_name: string | null; amount_cents: number; credit_cents: number | null;
  status: "pending" | "payable" | "paid" | "reversed"; payable_at: string; created_at: string;
};
export async function listMyRewards(orgId: string): Promise<MyReward[]> {
  return rows<MyReward>(await (await db()).rpc("referral_my_rewards", { p_org: orgId }), "rewards");
}

export type MyClaim = { id: string; name: string; company: string; status: "in_review" | "approved" | "declined"; decline_reason: string | null; created_at: string };
export async function listMyClaims(referrerId: string): Promise<MyClaim[]> {
  return rows<MyClaim>(await (await db()).from("referral_claims")
    .select("id, name, company, status, decline_reason, created_at").eq("referrer_id", referrerId)
    .order("created_at", { ascending: false }).limit(50), "claims");
}

export type RateView = { offer_id: string | null; offer_name: string | null; kind: "flat" | "percent"; flat_cents: number | null; percent_bps: number | null };
export type RuleView = {
  id: string; scope: string; referrer_id: string | null; duration: "first_purchase" | "months"; months: number | null;
  cap_cents: number | null; credit_bonus_percent: number | null; rates: RateView[];
};
type RuleRow = Omit<RuleView, "rates"> & {
  reward_rates: { offer_id: string | null; kind: "flat" | "percent"; flat_cents: number | null; percent_bps: number | null; offers: { name: string } | null }[];
};
const RULE_COLS = "id, scope, referrer_id, duration, months, cap_cents, credit_bonus_percent, reward_rates(offer_id, kind, flat_cents, percent_bps, offers(name))";
const toRule = (r: RuleRow): RuleView => ({
  ...r,
  // The offer rates first, "every other purchase" last.
  rates: [...r.reward_rates].sort((a, b) => Number(a.offer_id === null) - Number(b.offer_id === null))
    .map((x) => ({ offer_id: x.offer_id, offer_name: x.offers?.name ?? null, kind: x.kind, flat_cents: x.flat_cents, percent_bps: x.percent_bps })),
});

// The live rules this person may read. For a client: their custom rule (if
// any) and the client default; for the team: every live rule.
export async function listLiveRules(): Promise<RuleView[]> {
  return rows<RuleRow>(await (await db()).from("reward_rules").select(RULE_COLS).is("retired_at", null), "rules").map(toRule);
}

// The referral credit left for the company: referral credits minus what
// invoices used (the same sum as billing's openCredits). Needs billing.view.
// endsAt: the first day some of it ends, after a 60-day notice.
export async function referralCreditLeft(orgId: string): Promise<{ cents: number; endsAt: string | null }> {
  const supabase = await db();
  const credits = rows<{ id: string; amount_cents: number; status: string; ends_at: string | null }>(
    await supabase.from("credits").select("id, amount_cents, status, ends_at").eq("org_id", orgId).eq("kind", "referral"), "credits");
  if (!credits.length) return { cents: 0, endsAt: null };
  const used = rows<{ credit_id: string; credit_applied_cents: number }>(
    await supabase.from("invoices").select("credit_id, credit_applied_cents").in("credit_id", credits.map((c) => c.id)).neq("status", "void"), "credit use");
  const now = new Date();
  const left = credits.map((c) => ({
    endsAt: c.ends_at,
    cents: creditRemaining(c, used.filter((u) => u.credit_id === c.id).reduce((s, u) => s + u.credit_applied_cents, 0), now),
  })).filter((c) => c.cents > 0);
  return {
    cents: left.reduce((sum, c) => sum + c.cents, 0),
    endsAt: left.map((c) => c.endsAt).filter((d) => d !== null).sort()[0] ?? null,
  };
}

// ---------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------
export type Affiliate = {
  referrer_id: string; type: "client" | "partner"; name: string | null; status: string; reward_form: string;
  rule_id: string | null; custom: boolean; referrals: number; clients: number; revenue_cents: number;
  earned_cents: number; paid_cents: number; clicks: number;
};
export async function listAffiliates(): Promise<Affiliate[]> {
  return rows<Affiliate>(await (await db()).rpc("affiliates_overview"), "affiliates").map((a) => ({
    ...a, referrals: Number(a.referrals), clients: Number(a.clients), revenue_cents: Number(a.revenue_cents ?? 0),
    earned_cents: Number(a.earned_cents ?? 0), paid_cents: Number(a.paid_cents ?? 0), clicks: Number(a.clicks),
  }));
}

export type ClaimRow = MyClaim & { email: string; note: string | null; same_domain: boolean; referrer_id: string };
export async function listClaims(): Promise<ClaimRow[]> {
  return rows<ClaimRow>(await (await db()).from("referral_claims")
    .select("id, referrer_id, name, company, email, note, status, decline_reason, same_domain, created_at")
    .order("created_at", { ascending: false }).limit(100), "claims");
}

export type ReferralRow = {
  id: string; org_id: string; referrer_id: string; attribution: string; status: string; held_reason: string | null;
  reserved_until: string | null; created_at: string; organizations: { name: string; status: string } | null;
};
export async function listReferrals(): Promise<ReferralRow[]> {
  return rows<ReferralRow>(await (await db()).from("referrals")
    .select("id, org_id, referrer_id, attribution, status, held_reason, reserved_until, created_at, organizations(name, status)")
    .order("created_at", { ascending: false }).limit(300), "referrals");
}

// Every lead and client company, for "Referred by".
export async function listCompanies(): Promise<{ id: string; name: string; status: string }[]> {
  return rows<{ id: string; name: string; status: string }>(await (await db()).from("organizations")
    .select("id, name, status").neq("status", "past").order("name").limit(500), "companies");
}

// Offers that can have their own rate (never expenses), active or not.
export async function listRateOffers(): Promise<{ id: string; key: string; name: string }[]> {
  return rows<{ id: string; key: string; name: string }>(await (await db()).from("offers")
    .select("id, key, name").neq("offer_type", "expense").order("sort_order"), "offers");
}

// The payout amounts (cents) were added by the partners migration
// (20261213105000) to the same settings row.
export type ReferralSettings = {
  cookie_days: number; reservation_days: number; hold_days: number;
  min_payout_cents: number; approval_cents: number; instant_fee_cents: number;
};
export async function getReferralSettings(): Promise<ReferralSettings> {
  const { data } = await (await db()).from("settings").select("value").eq("key", "referrals").maybeSingle();
  const v = ((data as { value?: Record<string, unknown> } | null)?.value ?? {}) as Record<string, unknown>;
  const n = (x: unknown, d: number) => (typeof x === "number" ? x : d);
  return {
    cookie_days: n(v.cookie_days, 90), reservation_days: n(v.reservation_days, 90), hold_days: n(v.hold_days, 30),
    min_payout_cents: n(v.min_payout_cents, 5000), approval_cents: n(v.approval_cents, 50000), instant_fee_cents: n(v.instant_fee_cents, 250),
  };
}
