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
// Bank or card: the price is the same (card-fee.ts), but a plan is paid one
// way at a time, and each way has its own Stripe price. Which one a plan is
// on follows the way it is paid: the plan's own default payment method, else
// the company's default, else (nothing saved yet) the way picked when it was
// started. A switch never charges anything at once: like a plan change, it
// applies from the next renewal (a draft already made follows: fixDraft).
// Failed renewals are handled in webhook.ts: Stripe retries by itself, the
// Owner is alerted and sees a banner, and after the last retry the plan is
// past_due and the manager gets a task. Nothing is switched off by us.
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import { ensureCustomer } from "./customers";
import { currentPriceCents, priceFor } from "./offers";
import type { OfferRow } from "./store";
import { automaticTax, runningPlanTaxChange } from "./tax";
import { cardCents, planMethodOf, stripeTypesFor, type PlanPayMethod } from "./card-fee";

const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null);
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);
const PM_ID = /^pm_[A-Za-z0-9_]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
export async function customerMethod(deps: BillingDeps, customer: string): Promise<PlanPayMethod | null> {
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
    // Only the way this price is for (bank or card).
    payment_settings: { payment_method_types: stripeTypesFor(method), save_default_payment_method: "on_subscription" },
    ...(trial ? { trial_period_days: trial } : {}),
    metadata: { org_id: input.orgId, offer_id: offer.id, pay_method: method, base_cents: String(currentPriceCents(offer) ?? 0) },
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
    metadata: { org_id: orgId, offer_id: offer.id, pay_method: method, base_cents: String(currentPriceCents(offer) ?? 0) },
  });
  await mirrorSubscription(deps, sub);
}

// ---------------------------------------------------------------------
// Bank or card: keeping each plan on the matching price
// ---------------------------------------------------------------------
const ENDED = ["canceled", "incomplete_expired"];

// What a plan pays now: bank or card, and its BASE (bank) price in cents.
// Works for a plan on its offer's current prices and for one still on an
// older price after the catalog price changed ("grandfathered"): the base
// comes from the plan's own metadata (base_cents), else the price's
// metadata, else a bank price's own amount.
async function planPrice(deps: BillingDeps, sub: Stripe.Subscription, offer: OfferRow | null) {
  const item = sub.items?.data?.[0];
  const ref = item?.price as Stripe.Price | string | undefined;
  const priceId = idOf(ref ?? null);
  if (!item || !priceId) return null;
  const price = typeof ref === "object" && ref.unit_amount !== undefined ? ref
    : await deps.stripe.prices.retrieve(priceId).catch(() => null);
  if (!price) return null;
  const method: PlanPayMethod = priceId === offer?.stripe_card_price_id || price.metadata?.pay_method === "card"
    || sub.metadata?.pay_method === "card" ? "card" : "ach";
  const fromMeta = Number(sub.metadata?.base_cents ?? price.metadata?.base_cents);
  const base = Number.isInteger(fromMeta) && fromMeta >= 0 ? fromMeta
    : method === "ach" && typeof price.unit_amount === "number" ? price.unit_amount : null;
  if (base === null) return null;
  return { item, priceId, method, base, product: idOf(price.product as string | { id: string }) };
}

// The care plan offer of a plan: by its price, else by its metadata (a
// plan on an older price after the catalog price changed).
async function planOffer(deps: BillingDeps, sub: Stripe.Subscription): Promise<OfferRow | null> {
  const priceId = idOf(sub.items?.data?.[0]?.price ?? null);
  const offer = (priceId ? await deps.store.offerByPrice(priceId) : null)
    ?? (UUID.test(sub.metadata?.offer_id ?? "") ? await deps.store.offer(sub.metadata!.offer_id) : null);
  return offer?.offer_type === "care_plan" ? offer : null;
}

// Puts one plan on the price that matches how it is paid. Does nothing when
// it already is, or when nothing is saved yet. A plan on its offer's
// current price moves to the offer's other price; a plan still on an older
// price keeps its own amount (the
// same by bank and by card). Then any renewal draft already made is fixed too
// (fixDraft). Returns true when it switched. Safe to run again and again
// (the webhook runs it on every plan and customer change).
export async function syncPlanMethod(deps: BillingDeps, sub: Stripe.Subscription): Promise<boolean> {
  if (ENDED.includes(sub.status)) return false;
  const offer = await planOffer(deps, sub);
  if (!offer) return false;
  const now = await planPrice(deps, sub, offer);
  const method = await planMethod(deps, sub);
  if (!now || !method || method === now.method) return false;
  const current = currentPriceCents(offer);
  const onCatalog = current === now.base && !!offer.stripe_price_id && !!offer.stripe_card_price_id;
  const amount = method === "card" ? cardCents(now.base) : now.base;
  if (!onCatalog && !now.product) return false;
  const updated = await deps.stripe.subscriptions.update(sub.id, {
    items: [onCatalog
      ? { id: now.item.id, price: method === "card" ? offer.stripe_card_price_id! : offer.stripe_price_id! }
      // An older price: the same amount as before, made just for this plan.
      : { id: now.item.id, price_data: {
          currency: "usd", product: now.product!, unit_amount: amount, tax_behavior: "exclusive", recurring: { interval: "month" },
        } }],
    // Nothing is charged now: the next renewal bills the new price.
    proration_behavior: "none",
    payment_settings: { payment_method_types: stripeTypesFor(method) },
    metadata: { ...(sub.metadata ?? {}), pay_method: method, base_cents: String(now.base) },
  });
  await mirrorSubscription(deps, updated);
  // A renewal draft Stripe already made still asks for the old way to pay: fix it.
  const drafts = await deps.stripe.invoices.list({ subscription: sub.id, status: "draft", limit: 10 });
  for (const inv of drafts.data) await fixDraft(deps, inv, method);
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
// made, it may still only be paid the old way: let it follow the plan.
// syncPlanMethod does the same for a switch made after this event.
export async function adjustDraftRenewal(deps: BillingDeps, inv: Stripe.Invoice): Promise<void> {
  if (inv.status !== "draft" || inv.billing_reason !== "subscription_cycle") return;
  const subId = idOf(inv.parent?.subscription_details?.subscription ?? null);
  if (!subId) return;
  const sub = await deps.stripe.subscriptions.retrieve(subId);
  if (!(await planOffer(deps, sub))) return;
  const method = await planMethod(deps, sub);
  // The plan itself moves for the next renewals, and takes its drafts along.
  if (method && !(await syncPlanMethod(deps, sub))) await fixDraft(deps, inv, method);
}

// One renewal draft, paid the way the plan is paid now. The amount is the
// same either way (card-fee.ts).
async function fixDraft(deps: BillingDeps, inv: Stripe.Invoice, method: PlanPayMethod): Promise<void> {
  if (inv.status !== "draft" || inv.billing_reason !== "subscription_cycle") return;
  await deps.stripe.invoices.update(inv.id, { payment_settings: { payment_method_types: stripeTypesFor(method) } });
}

// Cancels at the next renewal (true), or takes the cancellation back (false).
export async function setCancelAtPeriodEnd(deps: BillingDeps, orgId: string, stripeSubscriptionId: string, cancel: boolean): Promise<void> {
  const row = await ownSubscription(deps, orgId, stripeSubscriptionId);
  // Never paid, so there is no month to finish: it ends at once.
  const sub = cancel && row.status === "incomplete" ? await deps.stripe.subscriptions.cancel(stripeSubscriptionId)
    : await deps.stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: cancel });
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
  const offer = (priceId ? await deps.store.offerByPrice(priceId) : null)
    ?? (UUID.test(sub.metadata?.offer_id ?? "") ? await deps.store.offer(sub.metadata!.offer_id) : null);
  // What it really costs and how it is paid (a plan keeps its price when
  // the catalog changes, so the Billing page reads these).
  const ref = item?.price as Stripe.Price | string | undefined;
  const price = typeof ref === "object" && typeof ref.unit_amount === "number" ? ref
    : priceId ? await deps.stripe.prices.retrieve(priceId).catch(() => null) : null;
  const payMethod: PlanPayMethod = sub.metadata?.pay_method === "card" || price?.metadata?.pay_method === "card"
    || (!!priceId && priceId === offer?.stripe_card_price_id) ? "card" : "ach";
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
    pay_method: payMethod,
    amount_cents: typeof price?.unit_amount === "number" ? price.unit_amount * Math.max(1, item?.quantity ?? 1) : null,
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
