"use server";
// Server actions for the TEAM "Affiliates" page (/team/affiliates).
//
// Each runs as the signed-in team member, through a database function that
// checks the key itself (migration 20261212109000):
//   affiliates.manage (admins, superadmins): review a registered lead, renew
//     a reservation, set "Referred by", lift or end a review hold
//   rewards.manage (superadmins): change rewards (one function for a
//     default, one person or many; the preview runs the same function
//     without saving) and the referral settings
// Every change lands in the audit log (row triggers, plus one entry per
// reward change listing each person with the old and new rule).
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/billing/queries";
import { listRateOffers } from "./queries";
import { parseRuleForm } from "./rule-form";
import type { ReferralErrorKey } from "./actions";

export type TeamReferralResult =
  | { ok: true; counts?: { people: number; custom: number; kept: number; moved: number }; applied?: boolean }
  | { ok: false; error: ReferralErrorKey };

// A team member after two-factor, not viewing as a client.
async function staff() {
  const auth = await getAuth();
  if (!auth.state.signedIn || !auth.state.staffRole || auth.state.aal !== "aal2" || auth.state.viewingAs) return null;
  return auth.supabase;
}

function fromDb(code: string | undefined): { ok: false; error: ReferralErrorKey } {
  if (code === "42501") return { ok: false, error: "notAllowed" };
  if (code === "22023") return { ok: false, error: "badInput" };
  if (code === "23514") return { ok: false, error: "self" };
  if (code === "P0002") return { ok: false, error: "notFound" };
  console.error("affiliates action failed", code ?? "unknown");
  return { ok: false, error: "generic" };
}

// Approve or decline a registered lead. Declining needs a reason (the
// referrer sees it).
export async function reviewClaimAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const claim = form.get("claim");
  const decision = form.get("decision");
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (!isUuid(claim) || (decision !== "approve" && decision !== "decline")) return { ok: false, error: "badInput" };
  if (decision === "decline" && !reason) return { ok: false, error: "reason" };
  const { error } = await db.rpc("referral_review_claim", { p_claim: claim, p_decision: decision, p_reason: reason || null });
  if (error) return fromDb(error.code);
  refresh();
  return { ok: true };
}

export async function renewReservationAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const referral = form.get("referral");
  if (!isUuid(referral)) return { ok: false, error: "badInput" };
  const { error } = await db.rpc("referral_renew_reservation", { p_referral: referral });
  if (error) return fromDb(error.code);
  refresh();
  return { ok: true };
}

// "Referred by" on any lead or client. An empty referrer removes it.
export async function setReferrerAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const org = form.get("org");
  const referrer = form.get("referrer");
  if (!isUuid(org) || (referrer !== "" && !isUuid(referrer))) return { ok: false, error: "badInput" };
  const { error } = await db.rpc("referral_set_referrer", { p_org: org, p_referrer: referrer || null });
  if (error) return fromDb(error.code);
  refresh();
  return { ok: true };
}

export async function resolveHoldAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const referral = form.get("referral");
  const keep = form.get("keep");
  if (!isUuid(referral) || (keep !== "true" && keep !== "false")) return { ok: false, error: "badInput" };
  const { error } = await db.rpc("referral_resolve_hold", { p_referral: referral, p_keep: keep === "true" });
  if (error) return fromDb(error.code);
  refresh();
  return { ok: true };
}

// The reward change: intent "preview" counts, "apply" saves. The same
// database function does both, so the preview's numbers are the applied ones.
//   target        client_default | partner_default | referrers
//   referrer      the ticked people (several); "all" ticks everyone
//   custom        keep | replace (people who already have custom rates)
// A change is for NEW referrals only: the terms promise that each referral
// keeps the amount that was in effect when it was made.
export async function rewardChangeAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const target = form.get("target");
  if (target !== "client_default" && target !== "partner_default" && target !== "referrers") return { ok: false, error: "badInput" };
  const offers = await listRateOffers();
  const rule = parseRuleForm((n) => form.get(n), offers.map((o) => o.id));
  if (!rule) return { ok: false, error: "badInput" };
  let referrers: string[] | null = null;
  if (target === "referrers" && form.get("all") !== "on") {
    referrers = form.getAll("referrer").filter(isUuid) as string[];
    if (!referrers.length) return { ok: false, error: "badInput" };
  }
  const apply = form.get("intent") === "apply";
  const { data, error } = await db.rpc("reward_change", {
    p_target: target, p_referrers: referrers, p_rule: rule, p_keep_custom: form.get("custom") !== "replace",
    p_move_existing: false, p_apply: apply,
  });
  if (error) return fromDb(error.code);
  if (apply) refresh();
  return { ok: true, counts: data as { people: number; custom: number; kept: number; moved: number }, applied: apply };
}

// The referral settings row (rewards.manage; the database refuses anyone else).
export async function saveReferralSettingsAction(_prev: TeamReferralResult | null, form: FormData): Promise<TeamReferralResult> {
  const db = await staff();
  if (!db) return { ok: false, error: "notAllowed" };
  const days = (name: string) => {
    const n = Number(form.get(name));
    return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null;
  };
  // Payout amounts are typed in dollars and kept in cents (whole cents only).
  const cents = (name: string, min: number, max: number) => {
    const dollars = Number(form.get(name));
    const c = Math.round(dollars * 100);
    return Number.isFinite(dollars) && Math.abs(dollars * 100 - c) < 1e-6 && c >= min && c <= max ? c : null;
  };
  const value = {
    cookie_days: days("cookie_days"), reservation_days: days("reservation_days"), hold_days: days("hold_days"),
    min_payout_cents: cents("min_payout", 100, 100000),
    approval_cents: cents("approval", 100, 10000000),
    instant_fee_cents: cents("instant_fee", 0, 10000),
  };
  if (Object.values(value).some((v) => v === null)) return { ok: false, error: "badInput" };
  const { data, error } = await db.from("settings").update({ value }).eq("key", "referrals").select("key");
  if (error) return fromDb(error.code);
  if (!data?.length) return { ok: false, error: "notAllowed" };
  refresh();
  return { ok: true };
}
