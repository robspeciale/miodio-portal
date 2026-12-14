// Care plans: Stripe Billing subscriptions (flow 6).
//
//   startCarePlan    a plan for a company; a plan bundled with a build
//                    starts with its free month as a trial
//   changeCarePlan   switch to another care plan offer; with no proration,
//                    the new price applies from the next renewal
//   cancelCarePlan   ends at the next renewal (cancel_at_period_end), and
//                    can be taken back until then (resumeCarePlan)
//   mirrorSubscription  Stripe's subscription -> public.subscriptions
//   syncPlanMethod   keeps a plan on its bank or card price (card-fee.ts)
//   choosePlanMethod    the client picks which saved method pays the plan
//
// The card fee (Rob, 2026-12-14): a plan paid by bank (ACH) costs the
// listed price; paid by card it costs (price + $0.30) / 0.971. Which one
// a plan is on follows the way it is paid: the plan's own default payment
// method, else the company's default, else (nothing saved yet) the way the
// team picked when starting it. A plan may only be paid the way its price
// is for, so a card is never charged the bank price. A switch never
// charges anything at once: like a plan change, it applies from the next
// renewal (and see adjustDraftRenewal for a switch in the last hour).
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
import { planMethodOf, stripeTypesFor, type PlanPayMethod } from "./card-fee";

const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null);
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);
const PM_ID = /^pm_[A-Za-z0-9_]{1,200}$/;
const STATUSES = ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"];

// The type ("card" or bank) of a saved payment method, or null.
async function methodType(deps: BillingDeps, pm: string | { id: string } | null | undefined): Promise<PlanPayMethod | null> {
  const id = idOf(pm ?? null);
  if (!id) return null;
  const found = typeof pm === "object" && pm && "type" in pm ? (pm as Stripe.PaymentMethod)
    : await deps.stripe.paymentMethods.retrieve(id).catch(() => null);
  return found ? planMethodOf(found.type) : null;
}

// The company's default way to pay (the Stripe customer's default method).
async function customerMethod(deps: BillingDeps, customer: string): Promise<PlanPayMethod | null> {
  const c = await deps.stripe.customers.retrieve(customer);
  if ("deleted" in c && c.deleted) return null;
  return methodType(deps, (c as Stripe.Customer).invoice_settings?.default_payment_method);
}

// How a running plan is paid: its own default method, else the company's.
// Null when nothing is saved yet (the plan keeps the price it has).
async function planMethod(deps: BillingDeps, sub: Stripe.Subscription): Promise<PlanPayMethod | null> {
  const own = await methodType(deps, sub.default_payment_method as string | { id: string } | null);
  if (own) return own;
  const customer = idOf(sub.customer);
  return customer ? customerMethod(deps, customer) : null;
}

// Starts a care plan. The caller checked billing.manage_plan.
// payMethod is the team's pick for a company with no saved way to pay yet
// (bank by default); once one is saved, that one decides.
export async function startCarePlan(
  deps: BillingDeps, input: { orgId: string; offerId: string; trialDays?: number; payMethod?: PlanPayMethod },
): Promise<string> {
  const offer = await deps.store.offer(input.offerId);
  if (!offer || offer.offer_type !== "care_plan" || !offer.active) throw new BillingError("notFound");
  const trial = input.trialDays ?? 0;
  if (!Number.isInteger(trial) || trial < 0 || trial > 90) throw new BillingError("badInput");
  if (input.payMethod !== undefined && input.payMethod !== "ach" && input.payMethod !== "card") throw new BillingError("badInput");
  const customer = await ensureCustomer(deps, input.orgId);
  const method = (await customerMethod(deps, customer)) ?? input.payMethod ?? "ach";
  const price = await priceFor(deps, offer.id, method);
  const { salesTaxEnabled } = await deps.store.settings();
  const sub = await deps.stripe.subscriptions.create({
    customer,
    items: [{ price }],
    collection_method: "charge_automatically",
    // The first invoice waits for the Owner to add a way to pay in Billing.
    payment_behavior: "default_incomplete",
    // Only the way this price is for (bank, or card with the card fee).
    payment_settings: { payment_method_types: stripeTypesFor(method), save_default_payment_method: "on_subscription" },
    ...(trial ? { trial_period_days: trial } : {}),
    metadata: { org_id: input.orgId, offer_id: offer.id, pay_method: method },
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
  const current = await deps.stripe.subscriptions.retrieve(stripeSubscriptionId);
  const item = current.items.data[0];
  if (!item) throw new BillingError("generic");
  // The new plan's bank or card price, the same way as now.
  const method = (await planMethod(deps, current)) ?? (current.metadata?.pay_method === "card" ? "card" : "ach");
  const price = await priceFor(deps, offer.id, method);
  const sub = await deps.stripe.subscriptions.update(stripeSubscriptionId, {
    items: [{ id: item.id, price }],
    // No proration: nothing is charged now, and the next renewal bills the
    // new price ("changes take effect at the next renewal", flow 6).
    proration_behavior: "none",
    payment_settings: { payment_method_types: stripeTypesFor(method) },
    metadata: { org_id: orgId, offer_id: offer.id, pay_method: method },
  });
  await mirrorSubscription(deps, sub);
}

// ---------------------------------------------------------------------
// The card fee: keeping each plan on the right price
// ---------------------------------------------------------------------
const ENDED = ["canceled", "incomplete_expired"];

// Puts one plan on the price that matches how it is paid. Does nothing when
// it already is, when nothing is saved yet, or when its offer has no card
// price. Returns true when it switched. Safe to run again and again (the
// webhook runs it on every plan and customer change).
export async function syncPlanMethod(deps: BillingDeps, sub: Stripe.Subscription): Promise<boolean> {
  if (ENDED.includes(sub.status)) return false;
  const item = sub.items?.data?.[0];
  const currentPrice = idOf(item?.price ?? null);
  if (!item || !currentPrice) return false;
  const offer = await deps.store.offerByPrice(currentPrice);
  if (!offer || offer.offer_type !== "care_plan" || !offer.stripe_card_price_id || !offer.stripe_price_id) return false;
  const method = await planMethod(deps, sub);
  if (!method) return false;
  // Only switch between this offer's own two prices (a plan still on an
  // older, switched-off price keeps it until the team changes the plan).
  const isCard = currentPrice === offer.stripe_card_price_id;
  const isBank = currentPrice === offer.stripe_price_id;
  if (!isCard && !isBank) return false;
  if ((method === "card") === isCard) return false;
  const updated = await deps.stripe.subscriptions.update(sub.id, {
    items: [{ id: item.id, price: method === "card" ? offer.stripe_card_price_id : offer.stripe_price_id }],
    // Nothing is charged now: the next renewal bills the new price.
    proration_behavior: "none",
    payment_settings: { payment_method_types: stripeTypesFor(method) },
    metadata: { ...(sub.metadata ?? {}), pay_method: method },
  });
  await mirrorSubscription(deps, updated);
  return true;
}

// Runs syncPlanMethod on every plan of one Stripe customer (after the
// company's default way to pay changed).
export async function syncCustomerPlans(deps: BillingDeps, customer: string): Promise<number> {
  let changed = 0;
  const list = await deps.stripe.subscriptions.list({ customer, status: "all", limit: 100 });
  for (const sub of list.data) if (await syncPlanMethod(deps, sub)) changed++;
  return changed;
}

// The client picks which saved card or bank account pays the care plan
// (billing.manage_methods). It becomes the company's default and every
// running plan's own default, and the plans move to the matching price
// from the next renewal.
export async function choosePlanMethod(deps: BillingDeps, orgId: string, stripePaymentMethodId: string): Promise<void> {
  if (!PM_ID.test(stripePaymentMethodId)) throw new BillingError("badInput");
  const org = await deps.store.org(orgId);
  if (!org?.stripe_customer_id) throw new BillingError("notFound");
  const pm = await deps.stripe.paymentMethods.retrieve(stripePaymentMethodId);
  // Only a method of this company's own customer.
  if (idOf(pm.customer) !== org.stripe_customer_id) throw new BillingError("notFound");
  await deps.stripe.customers.update(org.stripe_customer_id, { invoice_settings: { default_payment_method: pm.id } });
  const list = await deps.stripe.subscriptions.list({ customer: org.stripe_customer_id, status: "all", limit: 100 });
  for (const sub of list.data) {
    if (ENDED.includes(sub.status)) continue;
    const updated = await deps.stripe.subscriptions.update(sub.id, { default_payment_method: pm.id });
    if (!(await syncPlanMethod(deps, updated))) await mirrorSubscription(deps, updated);
  }
}

// invoice.created: Stripe makes a renewal invoice about an hour before it
// charges it, as a draft. If the way to pay changed after that draft was
// made, its price is the old one. Fix the draft so the charge is right:
//   now card, priced for bank: add the card fee as its own line;
//   now bank, priced for card: let the bank account pay it this once (at
//     the card price; the plan is already moved for the next renewal).
// Returns what it did, for tests and logs.
export async function adjustDraftRenewal(deps: BillingDeps, inv: Stripe.Invoice): Promise<"none" | "fee" | "allowBank"> {
  if (inv.status !== "draft" || inv.billing_reason !== "subscription_cycle") return "none";
  const subId = idOf(inv.parent?.subscription_details?.subscription ?? null);
  if (!subId) return "none";
  const sub = await deps.stripe.subscriptions.retrieve(subId);
  await syncPlanMethod(deps, sub);
  const method = await planMethod(deps, sub);
  if (!method) return "none";
  const line = inv.lines?.data?.find((l) => idOf(l.pricing?.price_details?.price ?? null));
  const linePrice = idOf(line?.pricing?.price_details?.price ?? null);
  const offer = linePrice ? await deps.store.offerByPrice(linePrice) : null;
  if (!line || !offer?.stripe_card_price_id || !offer.stripe_price_id) return "none";
  if (method === "card" && linePrice === offer.stripe_price_id) {
    const [bank, card] = await Promise.all([
      deps.stripe.prices.retrieve(offer.stripe_price_id), deps.stripe.prices.retrieve(offer.stripe_card_price_id),
    ]);
    const fee = (card.unit_amount ?? 0) - (bank.unit_amount ?? 0);
    if (fee > 0) {
      await deps.stripe.invoiceItems.create({
        customer: idOf(inv.customer)!, invoice: inv.id, amount: fee, currency: "usd",
        description: "Card fee", metadata: { card_fee: "true" },
      }, { idempotencyKey: `care-card-fee-${inv.id}` });
    }
    await deps.stripe.invoices.update(inv.id, { payment_settings: { payment_method_types: ["card"] } });
    return "fee";
  }
  if (method === "ach" && linePrice === offer.stripe_card_price_id) {
    await deps.stripe.invoices.update(inv.id, { payment_settings: { payment_method_types: ["card", "us_bank_account"] } });
    return "allowBank";
  }
  return "none";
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
