// One care plan for the person who is signed in: may they start it or change
// to it, and what would it cost, in words. The page, the documents and the
// agreement all ask here, so they can never say different things.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getLocale } from "next-intl/server";
import { can } from "../auth/permissions";
import { isBillingConfigured } from "../billing/config";
import { billingDeps } from "../billing/deps";
import { currentPriceCents } from "../billing/offers";
import { customerMethod } from "../billing/subscriptions";
import { requester, type Requester } from "../new-work/requester";
import { freeDays, runningPlan } from "../orders/portal";
import { loadOwned } from "../orders/store";
import type { PlanFacts, PlanMethod } from "./plan";

export type PlanView = {
  who: Requester & { email: string };
  offer: { id: string; key: string; name: string };
  // new: start it. change: from the plan they have now.
  subscription: string | null;
  trialDays: number;
  offered: { id: string; by: string | null } | null; // the team set it up for them
  methods: PlanMethod[]; // the way they already pay, or both when nothing is saved
  facts: PlanFacts;
};
export type PlanRefusal = "notAllowed" | "notFound" | "hasPlan" | "notNow";

export async function loadPlan(db: SupabaseClient, key: string): Promise<PlanView | PlanRefusal> {
  const who = await requester();
  if (!who?.email || !isBillingConfigured() || !(await can("billing.manage_plan", who.orgId))) return "notAllowed";
  const deps = billingDeps();
  const [offer, running, org] = await Promise.all([
    db.from("offers").select("id").eq("key", key).eq("offer_type", "care_plan").eq("active", true).maybeSingle()
      .then(({ data, error }) => { if (error) throw error; return data ? deps.store.offer(data.id) : null; }),
    runningPlan(who.orgId), deps.store.org(who.orgId),
  ]);
  const cents = offer && currentPriceCents(offer);
  if (!offer || !cents) return "notFound";
  // A plan that is ending, unpaid or not started yet can't be changed.
  const renews = running && (running.status === "trialing" ? running.trial_end : running.current_period_end);
  if (running?.offer_id === offer.id) return "hasPlan";
  if (running && (running.cancel_at_period_end || !["active", "trialing"].includes(running.status) || !renews)) return "notNow";

  const [offered, owned, saved, language] = await Promise.all([
    db.from("care_plan_agreements").select("id, trial_days, offered_by").eq("org_id", who.orgId).eq("offer_id", offer.id).eq("status", "offered").maybeSingle()
      .then(({ data, error }) => { if (error) throw error; return data as { id: string; trial_days: number; offered_by: string | null } | null; }),
    loadOwned(db, who.orgId),
    org?.stripe_customer_id ? customerMethod(deps, org.stripe_customer_id) : null,
    getLocale(),
  ]);
  const trialDays = running ? 0 : Math.max(offered?.trial_days ?? 0, await freeDays(db, who.orgId, key, owned));
  const now = running ? (running.pay_method === "card" ? "card" : "ach") : saved;
  return {
    who: { ...who, email: who.email.toLowerCase() }, offer: { id: offer.id, key, name: offer.name },
    subscription: running?.stripe_subscription_id ?? null, trialDays, offered: offered && { id: offered.id, by: offered.offered_by },
    methods: now ? [now === "card" ? "card" : "bank"] : ["bank", "card"],
    facts: {
      plan: offer.name, description: offer.description ?? null, cents, spanish: language === "es",
      freeUntil: trialDays ? new Date(deps.now().getTime() + trialDays * 86_400_000).toISOString() : null,
      changeOn: renews || null,
    },
  };
}
