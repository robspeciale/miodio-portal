// Sales tax is OFF at launch: while it is off, NO request the billing code
// sends to Stripe may carry "automatic_tax" (Build spec, "Stripe specifics >
// Sales tax"). This test runs every billing step that talks to Stripe
// against a fake network that records each request body, then reads them
// all. It also checks that tax.ts is the only file that writes the word, and
// that the switch can be turned on only with Stripe Tax "active" plus the
// superadmin's tick.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ensureCustomer, saveBillingAddress } from "../src/lib/billing/customers";
import { createInvoice, mirrorInvoice, preparePayment, recordOfflinePayment, sendInvoice, voidInvoice } from "../src/lib/billing/invoices";
import { createDepositInvoiceWith } from "../src/lib/billing/deposit";
import { approveOnsite, startClarityCheckout } from "../src/lib/billing/checkout";
import { applyTaxToRunningPlans, changeCarePlan, setCancelAtPeriodEnd, startCarePlan } from "../src/lib/billing/subscriptions";
import { syncOffer } from "../src/lib/billing/offers";
import { startSetup } from "../src/lib/billing/payment-methods";
import { automaticTax, canTurnOnSalesTax, checkoutTax, customerTax, sumTaxes } from "../src/lib/billing/tax";
import {
  ADDRESS, BOOKING_ID, OFFER_CARE, OFFER_MCC, OFFER_TRAVEL, ORG_A, ORG_LEAD, fakeDeps,
} from "./billing-fakes";

const QUOTE = "9a000000-0000-4000-8000-000000000001";
const ONSITE = "b0000000-0000-4000-8000-000000000002";

// Runs every step that sends something to Stripe. Returns the recorder.
async function runEverything(taxOn: boolean) {
  const w = fakeDeps({ taxOn });
  const { deps, db } = w;
  db.credits.push({ id: "c1000000-0000-4000-8000-000000000001", org_id: ORG_A, booking_id: null, kind: "goodwill", amount_cents: 10_000, ends_at: null });
  db.bookings.push({ ...db.bookings[0], id: ONSITE, booking_type: "clarity_onsite", cal_booking_uid: "calUid2" });

  await syncOffer(deps, OFFER_MCC);
  await ensureCustomer(deps, ORG_A);
  await saveBillingAddress(deps, ORG_A, ADDRESS);
  const draft = await createInvoice(deps, {
    orgId: ORG_A, kind: "one_off", applyCredit: true, lines: [
      { offerId: OFFER_MCC, description: "Build", amountCents: 300_000 },
      { offerId: OFFER_TRAVEL, description: "Travel", amountCents: 25_000 },
      { offerId: null, description: "Extra hour", amountCents: 15_000 },
    ],
  });
  await mirrorInvoice(deps, await sendInvoice(deps, draft.stripeInvoiceId)); // as the Send button does
  await preparePayment(deps, draft.invoiceId);
  await recordOfflinePayment(deps, draft.invoiceId, "check 1001", "u1");
  const other = await createInvoice(deps, { orgId: ORG_A, kind: "one_off", lines: [{ offerId: null, description: "x", amountCents: 100 }] });
  await voidInvoice(deps, other.invoiceId);
  await createDepositInvoiceWith(deps, {
    orgId: ORG_LEAD, quoteId: QUOTE, depositPercent: 50,
    lines: [{ offerId: OFFER_MCC, description: "Growth package", amountCents: 300_000 }],
  });
  await startClarityCheckout(deps, BOOKING_ID, "https://app.example.test");
  await approveOnsite(deps, ONSITE, true, "u1", "https://app.example.test");
  const sub = await startCarePlan(deps, { orgId: ORG_A, offerId: OFFER_CARE, trialDays: 30 });
  db.subscriptions.find((s) => s.stripe_subscription_id === sub)!.status = "active";
  await changeCarePlan(deps, ORG_A, sub, OFFER_CARE);
  await setCancelAtPeriodEnd(deps, ORG_A, sub, true);
  await startSetup(deps, ORG_A);
  // The switch is not flipped here, so running plans are left alone.
  await applyTaxToRunningPlans(deps, taxOn);
  return w;
}

describe("sales tax off (launch)", () => {
  it("no request body sent to Stripe mentions automatic_tax or tax location checks", async () => {
    const { stripe } = await runEverything(false);
    const posts = stripe.requests.filter((r) => r.method === "POST");
    // Sanity: the run really made the requests we care about.
    for (const path of ["/v1/invoices", "/v1/checkout/sessions", "/v1/subscriptions", "/v1/customers", "/v1/prices", "/v1/invoiceitems"]) {
      expect(posts.some((r) => r.path === path)).toBe(true);
    }
    expect(stripe.requests.length).toBeGreaterThan(20);
    for (const r of stripe.requests) {
      expect(r.raw, `${r.method} ${r.path}`).not.toMatch(/automatic_tax|validate_location|billing_address_collection/);
    }
  });

  it("every invoice line and price is tax-exclusive (tax would be added on top, never inside)", async () => {
    const { stripe } = await runEverything(false);
    for (const r of stripe.requests.filter((x) => x.method === "POST" && (x.path === "/v1/prices" || x.path === "/v1/invoiceitems"))) {
      expect(r.body.tax_behavior ?? r.body["price_data[tax_behavior]"]).toBe("exclusive");
    }
  });

  it("only src/lib/billing/tax.ts builds an automatic_tax request field (the column of the same name aside)", () => {
    const root = join(__dirname, "../src");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /automatic_tax\s*:\s*\{/.test(readFileSync(p, "utf8"))) hits.push(p.slice(root.length + 1));
      }
    };
    walk(root);
    expect(hits).toEqual(["lib/billing/tax.ts"]);
  });
});

describe("sales tax on", () => {
  it("invoices, Checkout Sessions and new care plans ask Stripe Tax; customers are checked", async () => {
    const { stripe } = await runEverything(true);
    const posts = (path: string) => stripe.requests.filter((r) => r.method === "POST" && r.path === path);
    for (const path of ["/v1/invoices", "/v1/checkout/sessions", "/v1/subscriptions"]) {
      expect(posts(path).length).toBeGreaterThan(0);
      for (const r of posts(path)) expect(r.body["automatic_tax[enabled]"], path).toBe("true");
    }
    for (const r of posts("/v1/checkout/sessions")) expect(r.body.billing_address_collection).toBe("required");
    for (const r of posts("/v1/customers")) expect(r.body["tax[validate_location]"]).toBe("immediately");
  });

  it("flipping the switch on updates running plans that do not have it yet", async () => {
    const w = fakeDeps({ taxOn: true });
    w.db.subscriptions.push({ id: "s1", org_id: ORG_A, offer_id: OFFER_CARE, stripe_subscription_id: "sub_running", stripe_price_id: null,
      status: "active", current_period_end: null, trial_end: null, cancel_at_period_end: false, automatic_tax: false });
    expect(await applyTaxToRunningPlans(w.deps, true)).toBe(1);
    const update = w.stripe.requests.find((r) => r.path === "/v1/subscriptions/sub_running" && r.method === "POST");
    expect(update?.body["automatic_tax[enabled]"]).toBe("true");
    expect(w.db.subscriptions[0].automatic_tax).toBe(true);
  });
});

describe("tax helpers", () => {
  it("off adds nothing at all, not even enabled: false", () => {
    expect(automaticTax(false)).toEqual({});
    expect(checkoutTax(false)).toEqual({});
    expect(customerTax(false)).toEqual({});
    expect(automaticTax(true)).toEqual({ automatic_tax: { enabled: true } });
  });

  it("the switch turns on only when Stripe Tax is active AND the superadmin ticked the box", () => {
    expect(canTurnOnSalesTax("active", true)).toBe(true);
    expect(canTurnOnSalesTax("active", false)).toBe(false);
    expect(canTurnOnSalesTax("pending", true)).toBe(false);
    expect(canTurnOnSalesTax(null, true)).toBe(false);
  });

  it("sums Stripe's tax amounts", () => {
    expect(sumTaxes([{ amount: 120 }, { amount: 30 }])).toBe(150);
    expect(sumTaxes(null)).toBe(0);
  });
});
