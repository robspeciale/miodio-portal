// Saved cards and bank accounts (billing.manage_methods: the Owner).
//
// Adding one: the browser shows Stripe's Payment Element in "setup" mode
// with the client secret from startSetup(); the card or bank details go
// straight to Stripe. Stripe then sends payment_method.attached and the
// webhook copies the display details (type, brand, last four) into
// public.payment_methods (mirrorPaymentMethod). The first method saved
// becomes the default for care plan renewals.
// Removing one: detach it in Stripe; the webhook removes our copy.
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import { ensureCustomer } from "./customers";

export async function startSetup(deps: BillingDeps, orgId: string): Promise<string> {
  const customer = await ensureCustomer(deps, orgId);
  const intent = await deps.stripe.setupIntents.create({
    customer,
    allowed_payment_method_types: ["card", "us_bank_account"],
    usage: "off_session", // so care plan renewals can use it later
    metadata: { org_id: orgId },
  });
  if (!intent.client_secret) throw new BillingError("stripe");
  return intent.client_secret;
}

export async function removeMethod(deps: BillingDeps, orgId: string, stripePaymentMethodId: string): Promise<void> {
  const org = await deps.store.org(orgId);
  if (!org?.stripe_customer_id) throw new BillingError("notFound");
  const pm = await deps.stripe.paymentMethods.retrieve(stripePaymentMethodId);
  // Only a method of this company's own customer.
  const owner = typeof pm.customer === "string" ? pm.customer : pm.customer?.id;
  if (owner !== org.stripe_customer_id) throw new BillingError("notFound");
  await deps.stripe.paymentMethods.detach(stripePaymentMethodId);
  await deps.store.deletePaymentMethod(stripePaymentMethodId);
}

// payment_method.attached: copy the display details and make it the
// default when the customer has none yet.
export async function mirrorPaymentMethod(deps: BillingDeps, pm: Stripe.PaymentMethod): Promise<void> {
  const customer = typeof pm.customer === "string" ? pm.customer : pm.customer?.id;
  if (!customer || (pm.type !== "card" && pm.type !== "us_bank_account")) return;
  const org = await deps.store.orgByCustomer(customer);
  if (!org) return;
  const card = pm.card;
  const bank = pm.us_bank_account;
  await deps.store.upsertPaymentMethod({
    org_id: org.id,
    stripe_payment_method_id: pm.id,
    type: pm.type === "card" ? "card" : "us_bank_account",
    brand: (card?.brand ?? bank?.bank_name ?? null)?.slice(0, 40) ?? null,
    last4: card?.last4 ?? bank?.last4 ?? null,
    exp_month: card?.exp_month ?? null,
    exp_year: card?.exp_year ?? null,
  });
  const c = await deps.stripe.customers.retrieve(customer);
  if (!("deleted" in c && c.deleted) && !(c as Stripe.Customer).invoice_settings?.default_payment_method) {
    await deps.stripe.customers.update(customer, { invoice_settings: { default_payment_method: pm.id } });
  }
}
