// The Stripe customer of a company, and its billing address.
//
// Each company (organizations row) has at most one Stripe customer
// (organizations.stripe_customer_id). Its billing address is asked for
// before the first payment and copied to Stripe, so sales tax can be worked
// out the day the switch is turned on (Build spec, "Sales tax").
import "server-only";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import { customerTax } from "./tax";
import type { BillingAddress } from "./store";

// US states and territories Stripe Tax can place (two-letter codes).
const STATES = new Set(
  ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK " +
    "OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP").split(" "),
);

// Reads and checks an address from a form. US addresses only at launch
// (USD only, and Stripe Tax registrations are by US state). Null when
// something is missing or wrong.
export function parseAddress(input: Record<string, unknown>): BillingAddress | null {
  const s = (k: string, max: number) => {
    const v = typeof input[k] === "string" ? (input[k] as string).trim() : "";
    return v.length <= max ? v : null;
  };
  const line1 = s("line1", 200), line2 = s("line2", 200), city = s("city", 100);
  const state = s("state", 2)?.toUpperCase() ?? null;
  const postal = s("postal_code", 10);
  if (!line1 || line2 === null || !city || !state || !STATES.has(state) || !postal || !/^\d{5}(-\d{4})?$/.test(postal)) return null;
  return { line1, line2: line2 || null, city, state, postal_code: postal, country: "US" };
}

// The address as Stripe wants it.
const stripeAddress = (a: BillingAddress) => ({
  line1: a.line1, line2: a.line2 ?? undefined, city: a.city, state: a.state, postal_code: a.postal_code, country: a.country,
});

// The company's Stripe customer id, created the first time. Refuses with
// "needsAddress" while the company has no billing address: the screens
// ask for it before the first payment.
export async function ensureCustomer(deps: BillingDeps, orgId: string): Promise<string> {
  const org = await deps.store.org(orgId);
  if (!org) throw new BillingError("notFound");
  if (org.stripe_customer_id) return org.stripe_customer_id;
  if (!org.billing_address) throw new BillingError("needsAddress");
  const { salesTaxEnabled } = await deps.store.settings();
  const customer = await deps.stripe.customers.create(
    {
      name: org.name,
      address: stripeAddress(org.billing_address),
      metadata: { org_id: org.id },
      ...customerTax(salesTaxEnabled),
    },
    // The same key on a retry: Stripe makes the customer only once.
    { idempotencyKey: `customer-${org.id}` },
  );
  await deps.store.setOrgCustomer(org.id, customer.id);
  return customer.id;
}

// Saves a company's billing address, and copies it to its Stripe customer
// when it has one. The caller has checked org.settings or billing.pay.
export async function saveBillingAddress(deps: BillingDeps, orgId: string, address: BillingAddress): Promise<void> {
  const org = await deps.store.org(orgId);
  if (!org) throw new BillingError("notFound");
  if (org.stripe_customer_id) {
    const { salesTaxEnabled } = await deps.store.settings();
    try {
      await deps.stripe.customers.update(org.stripe_customer_id, {
        name: org.name, address: stripeAddress(address), ...customerTax(salesTaxEnabled),
      });
    } catch (error) {
      // With sales tax on, Stripe refuses an address it cannot place.
      if ((error as { code?: string }).code === "customer_tax_location_invalid") throw new BillingError("badAddress");
      throw error;
    }
  }
  await deps.store.setOrgBillingAddress(orgId, address);
}
