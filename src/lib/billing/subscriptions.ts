// Care plans: Stripe Billing subscriptions (flow 6).
//
//   startCarePlan    a plan for a company; a plan bundled with a build
//                    starts with its free month as a trial
//   changeCarePlan   switch to another care plan offer; with no proration,
//                    the new price applies from the next renewal
//   cancelCarePlan   ends at the next renewal (cancel_at_period_end), and
//                    can be taken back until then (resumeCarePlan)
//   mirrorSubscription  Stripe's subscription -> public.subscriptions
// Failed renewals are handled in webhook.ts: Stripe retries by itself, the
// Owner is alerted and sees a banner, and after the last retry the plan is
// past_due and the manager gets a task. Nothing is switched off by us.
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import { ensureCustomer } from "./customers";
import { priceFor } from "./offers";
import { automaticTax, runningPlanTaxChange } from "./tax";

const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null);
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);
const STATUSES = ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"];

// Starts a care plan. The caller checked billing.manage_plan.
export async function startCarePlan(deps: BillingDeps, input: { orgId: string; offerId: string; trialDays?: number }): Promise<string> {
  const offer = await deps.store.offer(input.offerId);
  if (!offer || offer.offer_type !== "care_plan" || !offer.active) throw new BillingError("notFound");
  const trial = input.trialDays ?? 0;
  if (!Number.isInteger(trial) || trial < 0 || trial > 90) throw new BillingError("badInput");
  const customer = await ensureCustomer(deps, input.orgId);
  const price = await priceFor(deps, offer.id);
  const { salesTaxEnabled } = await deps.store.settings();
  const sub = await deps.stripe.subscriptions.create({
    customer,
    items: [{ price }],
    collection_method: "charge_automatically",
    // The first invoice waits for the Owner to add a way to pay in Billing.
    payment_behavior: "default_incomplete",
    payment_settings: { payment_method_types: ["card", "us_bank_account"], save_default_payment_method: "on_subscription" },
    ...(trial ? { trial_period_days: trial } : {}),
    metadata: { org_id: input.orgId, offer_id: offer.id },
    ...automaticTax(salesTaxEnabled),
  });
  await mirrorSubscription(deps, sub);
  return sub.id;
}

// The subscription row of a company, checked to belong to it.
async function ownSubscription(deps: BillingDeps, orgId: string, stripeSubscriptionId: string) {
  const row = await deps.store.subscriptionByStripeId(stripeSubscriptionId);
  if (!row || row.org_id !== orgId) throw new BillingError("notFound");
  return row;
}

// Switches the plan to another care plan offer from the next renewal.
export async function changeCarePlan(deps: BillingDeps, orgId: string, stripeSubscriptionId: string, offerId: string): Promise<void> {
  await ownSubscription(deps, orgId, stripeSubscriptionId);
  const offer = await deps.store.offer(offerId);
  if (!offer || offer.offer_type !== "care_plan" || !offer.active) throw new BillingError("notFound");
  const price = await priceFor(deps, offer.id);
  const current = await deps.stripe.subscriptions.retrieve(stripeSubscriptionId);
  const item = current.items.data[0];
  if (!item) throw new BillingError("generic");
  const sub = await deps.stripe.subscriptions.update(stripeSubscriptionId, {
    items: [{ id: item.id, price }],
    // No proration: nothing is charged now, and the next renewal bills the
    // new price ("changes take effect at the next renewal", flow 6).
    proration_behavior: "none",
    metadata: { org_id: orgId, offer_id: offer.id },
  });
  await mirrorSubscription(deps, sub);
}

// Cancels at the next renewal (true), or takes the cancellation back (false).
export async function setCancelAtPeriodEnd(deps: BillingDeps, orgId: string, stripeSubscriptionId: string, cancel: boolean): Promise<void> {
  await ownSubscription(deps, orgId, stripeSubscriptionId);
  const sub = await deps.stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: cancel });
  await mirrorSubscription(deps, sub);
}

// Copies one Stripe subscription into public.subscriptions. Skips plans of
// customers we do not know.
export async function mirrorSubscription(deps: BillingDeps, sub: Stripe.Subscription): Promise<void> {
  const customer = idOf(sub.customer);
  const metaOrg = sub.metadata?.org_id;
  const existing = await deps.store.subscriptionByStripeId(sub.id);
  const orgId = existing?.org_id ?? (metaOrg && /^[0-9a-f-]{36}$/i.test(metaOrg) ? metaOrg : null)
    ?? (customer ? (await deps.store.orgByCustomer(customer))?.id ?? null : null);
  if (!orgId) return;
  const item = sub.items?.data?.[0];
  const priceId = idOf(item?.price ?? null);
  const offer = priceId ? await deps.store.offerByPrice(priceId) : null;
  await deps.store.upsertSubscription({
    org_id: orgId,
    offer_id: offer?.id ?? existing?.offer_id ?? null,
    stripe_subscription_id: sub.id,
    stripe_price_id: priceId,
    status: STATUSES.includes(sub.status) ? sub.status : "active",
    // The renewal date lives on the subscription's item in this API version.
    current_period_end: iso(item?.current_period_end),
    trial_end: iso(sub.trial_end),
    cancel_at_period_end: sub.cancel_at_period_end,
    automatic_tax: sub.automatic_tax?.enabled === true,
  });
}

// After the sales tax switch changes: running plans follow it. Turning it
// ON sends automatic_tax enabled to each running plan (Build spec: "updates
// the care plans that are already running"). Turning it OFF again only
// touches plans that had tax on (none at launch), to switch it off there.
export async function applyTaxToRunningPlans(deps: BillingDeps, enabled: boolean): Promise<number> {
  let changed = 0;
  for (const row of await deps.store.runningSubscriptions()) {
    if (row.automatic_tax === enabled) continue;
    const sub = await deps.stripe.subscriptions.update(row.stripe_subscription_id, runningPlanTaxChange(enabled));
    await mirrorSubscription(deps, sub);
    changed++;
  }
  return changed;
}
