// The emails of a care plan (the legal answer A9):
//   * it started: what they agreed to, and how to cancel;
//   * 7 days before a free month becomes paid;
//   * they cancelled it.
// Each goes out once: the agreement's row says so (PlanStore).
import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayInNewYork, longDate, usd } from "../agreements/proposal-docs";
import type { Email } from "../email/resend";
import { brandedEmail } from "../email/templates/brand";
import { portalUrl } from "../email/templates/layout";
import { MIODIO_ADDRESS, planEndsWords } from "../legal/words";

export type PlanAgreement = {
  id: string; org_id: string; email: string; disclosure: string; price_cents: number; stripe_subscription_id: string;
  terms: { plan: string; change: boolean };
};
export type PlanStore = {
  // Marks the newest agreement of this plan as confirmed, once. Null: already done, or not agreed in the portal.
  claimConfirmed(subscriptionId: string): Promise<PlanAgreement | null>;
  // Free months that end soon and have not had their email yet.
  endingSoon(before: string): Promise<(PlanAgreement & { trial_end: string })[]>;
  claimReminded(id: string): Promise<boolean>;
  // The email didn't go out: it is tried again next time.
  unclaim(id: string, which: "confirmed_at" | "reminded_at"): Promise<void>;
  newest(subscriptionId: string): Promise<PlanAgreement | null>;
};
type Deps = { plans?: PlanStore; email: (email: Email) => Promise<unknown>; now: () => Date };

const CANCEL_LINK = () => portalUrl("/billing#care-plan");
const day = (iso: string) => longDate(dayInNewYork(iso));

function email(to: string, subject: string, heading: string, paragraphs: string[], key: string): Email {
  const { html, text } = brandedEmail({ eyebrow: "Care plan", preview: paragraphs[0], heading, paragraphs, notes: [MIODIO_ADDRESS] });
  return { to, subject, html, text, idempotencyKey: `care-plan-${key}` };
}

export const startedEmail = (a: PlanAgreement) =>
  email(a.email, "Your MioDio care plan", "Your MioDio care plan", [
    a.terms.change ? `Your care plan changes to ${a.terms.plan}. ${a.disclosure}` : `Your ${a.terms.plan} care plan is active. ${a.disclosure}`,
    `Cancel anytime: ${CANCEL_LINK()}`,
  ], `started-${a.id}`);

export const freeEndsEmail = (a: PlanAgreement, trialEnd: string) =>
  email(a.email, `Your free MioDio care plan month ends on ${day(trialEnd)}`, `Your free month ends on ${day(trialEnd)}`, [
    `On ${day(trialEnd)}, MioDio will charge ${usd(a.price_cents)} for your ${a.terms.plan} care plan, and then every month until you cancel. To avoid the charge, cancel before ${day(trialEnd)}: ${CANCEL_LINK()}`,
  ], `free-ends-${a.id}`);

export const cancelledEmail = (to: string, subscriptionId: string, endsOn: string) =>
  email(to, "Your MioDio care plan is cancelled", "Your care plan is cancelled", [planEndsWords(day(endsOn))], `cancelled-${subscriptionId}-${endsOn}-${to}`);

// Called whenever Stripe says something about a plan, and right after it starts.
export async function planMoved(deps: Deps, sub: Pick<Stripe.Subscription, "id" | "status">): Promise<void> {
  if (!deps.plans || !["active", "trialing"].includes(sub.status)) return;
  const agreement = await deps.plans.claimConfirmed(sub.id);
  if (!agreement) return;
  try {
    await deps.email(startedEmail(agreement));
  } catch (error) {
    await deps.plans.unclaim(agreement.id, "confirmed_at");
    throw error;
  }
}

// Once a day. It looks 8 days ahead, so everyone hears at least 7 days before.
export async function remindFreeMonths(deps: Deps): Promise<number> {
  let sent = 0;
  for (const a of (await deps.plans?.endingSoon(new Date(deps.now().getTime() + 8 * 86_400_000).toISOString())) ?? []) {
    if (!(await deps.plans!.claimReminded(a.id))) continue;
    try {
      await deps.email(freeEndsEmail(a, a.trial_end));
      sent++;
    } catch (error) {
      await deps.plans!.unclaim(a.id, "reminded_at");
      console.error("free month email failed", error instanceof Error ? error.name : "error");
    }
  }
  return sent;
}

const COLUMNS = "id, org_id, email, disclosure, price_cents, stripe_subscription_id, terms";
const check = <T>(r: { data: T; error: { code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error("care plan agreements"), { code: r.error.code });
  return r.data;
};
export const planStore = (db: SupabaseClient): PlanStore => {
  const table = () => db.from("care_plan_agreements");
  const newest = async (sub: string) => check(await table().select(`${COLUMNS}, confirmed_at`).eq("stripe_subscription_id", sub).eq("status", "agreed")
    .order("agreed_at", { ascending: false }).limit(1).maybeSingle()) as (PlanAgreement & { confirmed_at: string | null }) | null;
  return {
    newest,
    async claimConfirmed(sub) {
      const row = await newest(sub);
      if (!row || row.confirmed_at) return null;
      const won = check(await table().update({ confirmed_at: new Date().toISOString() }).eq("id", row.id).is("confirmed_at", null).select("id"));
      return won?.length ? row : null;
    },
    async endingSoon(before) {
      const plans = check(await db.from("subscriptions").select("stripe_subscription_id, trial_end").eq("status", "trialing")
        .eq("cancel_at_period_end", false).gt("trial_end", new Date().toISOString()).lte("trial_end", before)) as { stripe_subscription_id: string; trial_end: string }[];
      const out: (PlanAgreement & { trial_end: string })[] = [];
      for (const p of plans) {
        // The newest agreement says what they will pay; one email for each free month.
        const row = await newest(p.stripe_subscription_id);
        const told = check(await table().select("id").eq("stripe_subscription_id", p.stripe_subscription_id).not("reminded_at", "is", null).limit(1));
        if (row && !told?.length) out.push({ ...row, trial_end: p.trial_end });
      }
      return out;
    },
    async claimReminded(id) {
      return Boolean(check(await table().update({ reminded_at: new Date().toISOString() }).eq("id", id).is("reminded_at", null).select("id"))?.length);
    },
    async unclaim(id, which) { check(await table().update({ [which]: null }).eq("id", id).select("id")); },
  };
};
