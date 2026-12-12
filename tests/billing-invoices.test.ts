// Invoices, deposits, the offer catalog sync and the small money rules,
// against the fake Stripe network and the in-memory store (tests/billing-fakes.ts).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createInvoice, mirrorInvoice, preparePayment, recordOfflinePayment, sendInvoice, voidInvoice } from "../src/lib/billing/invoices";
import { createDepositInvoiceWith } from "../src/lib/billing/deposit";
import { syncOffer } from "../src/lib/billing/offers";
import { ensureCustomer, parseAddress } from "../src/lib/billing/customers";
import { allocateCredit, bankTransferFirst, creditRemaining, depositAmount, formatCents, parseDollars, paymentMethodOrder } from "../src/lib/billing/money";
import { BillingError } from "../src/lib/billing/deps";
import { OFFER_CARE, OFFER_MCC, OFFER_TRAVEL, ORG_A, ORG_LEAD, fakeDeps } from "./billing-fakes";

const QUOTE = "9a000000-0000-4000-8000-000000000001";
const CREDIT = "c1000000-0000-4000-8000-000000000001";

describe("money rules", () => {
  it("bank transfer is listed first from $1,000", () => {
    expect(bankTransferFirst(99_999, 100_000)).toBe(false);
    expect(bankTransferFirst(100_000, 100_000)).toBe(true);
    expect(paymentMethodOrder(100_000, 100_000)).toEqual(["us_bank_account", "card"]);
    expect(paymentMethodOrder(5_000, 100_000)).toEqual(["card", "us_bank_account"]);
  });

  it("credit skips expense lines and never goes past the credit", () => {
    const lines = [{ amountCents: 30_000, isExpense: true }, { amountCents: 20_000, isExpense: false }, { amountCents: 50_000, isExpense: false }];
    expect(allocateCredit(lines, 49_700)).toEqual({ perLine: [0, 20_000, 29_700], total: 49_700 });
    expect(allocateCredit([{ amountCents: 100, isExpense: false }], 500)).toEqual({ perLine: [100], total: 100 });
  });

  it("deposit is a whole percent of each line, rounded to the cent", () => {
    expect(depositAmount(300_000, 50)).toBe(150_000);
    expect(depositAmount(1_001, 40)).toBe(400);
    expect(() => depositAmount(100, 0)).toThrow(RangeError);
    expect(() => depositAmount(100, 50.5)).toThrow(RangeError);
  });

  it("an ended or void credit has nothing left", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    expect(creditRemaining({ amount_cents: 1000, status: "open", ends_at: null }, 300, now)).toBe(700);
    expect(creditRemaining({ amount_cents: 1000, status: "void", ends_at: null }, 0, now)).toBe(0);
    expect(creditRemaining({ amount_cents: 1000, status: "open", ends_at: "2026-12-31T00:00:00Z" }, 0, now)).toBe(0);
  });

  it("reads dollars typed by a person", () => {
    expect(parseDollars("1,500.5")).toBe(150_050);
    expect(parseDollars("$99")).toBe(9_900);
    expect(parseDollars("-5")).toBeNull();
    expect(parseDollars("1.234")).toBeNull();
    expect(formatCents(150_050)).toBe("$1,500.50");
  });

  it("accepts only a full US billing address", () => {
    expect(parseAddress({ line1: "1 Main", city: "Austin", state: "tx", postal_code: "78701" })).toMatchObject({ state: "TX", country: "US" });
    expect(parseAddress({ line1: "1 Main", city: "Austin", state: "TX", postal_code: "7870" })).toBeNull();
    expect(parseAddress({ line1: "", city: "Austin", state: "TX", postal_code: "78701" })).toBeNull();
  });
});

describe("Stripe customers", () => {
  it("needs a billing address first, then creates the customer once", async () => {
    const w = fakeDeps();
    w.db.orgs[0].billing_address = null;
    await expect(ensureCustomer(w.deps, ORG_A)).rejects.toMatchObject({ key: "needsAddress" });
    w.db.orgs[0].billing_address = { line1: "1 Main", city: "Austin", state: "TX", postal_code: "78701", country: "US" };
    const id = await ensureCustomer(w.deps, ORG_A);
    expect(await ensureCustomer(w.deps, ORG_A)).toBe(id);
    expect(w.stripe.requests.filter((r) => r.path === "/v1/customers")).toHaveLength(1);
  });
});

describe("offer sync", () => {
  it("creates the product and a tax-exclusive price, and keeps them when nothing changed", async () => {
    const w = fakeDeps();
    const first = await syncOffer(w.deps, OFFER_MCC);
    expect(first.priceId).toMatch(/^price_/);
    const price = w.stripe.requests.find((r) => r.path === "/v1/prices")!;
    expect(price.body).toMatchObject({ unit_amount: "300000", currency: "usd", tax_behavior: "exclusive" });
    await syncOffer(w.deps, OFFER_MCC);
    expect(w.stripe.requests.filter((r) => r.path === "/v1/prices" && r.method === "POST")).toHaveLength(1);
  });

  it("a price change makes a NEW Stripe price and switches the old one off", async () => {
    const w = fakeDeps();
    const first = await syncOffer(w.deps, OFFER_MCC);
    w.db.offers.find((o) => o.id === OFFER_MCC)!.founding_price_cents = 250_000;
    const second = await syncOffer(w.deps, OFFER_MCC);
    expect(second.priceId).not.toBe(first.priceId);
    expect(second.productId).toBe(first.productId);
    expect(w.stripe.prices.get(first.priceId!)!.active).toBe(false);
    const setDefault = w.stripe.requests.findLast((r) => r.path === `/v1/products/${first.productId}` && r.body.default_price);
    expect(setDefault?.body.default_price).toBe(second.priceId);
  });

  it("a care plan price is monthly; a quoted offer has no price", async () => {
    const w = fakeDeps();
    await syncOffer(w.deps, OFFER_CARE);
    expect(w.stripe.requests.find((r) => r.path === "/v1/prices")!.body["recurring[interval]"]).toBe("month");
    const mcc = w.db.offers.find((o) => o.id === OFFER_MCC)!;
    Object.assign(mcc, { pricing: "quoted", list_price_cents: null });
    expect((await syncOffer(w.deps, OFFER_MCC)).priceId).toBeNull();
  });
});

describe("invoices", () => {
  it("accepts card and US bank account, sent by email, never auto-charged", async () => {
    const w = fakeDeps();
    await createInvoice(w.deps, { orgId: ORG_A, kind: "one_off", lines: [{ offerId: null, description: "Work", amountCents: 50_000 }] });
    const inv = w.stripe.requests.find((r) => r.path === "/v1/invoices" && r.method === "POST")!;
    expect(inv.body).toMatchObject({
      "payment_settings[payment_method_types][0]": "card",
      "payment_settings[payment_method_types][1]": "us_bank_account",
      collection_method: "send_invoice", auto_advance: "false", days_until_due: "14",
    });
  });

  it("a credit becomes a one-time coupon limited to the non-expense lines' products", async () => {
    const w = fakeDeps();
    w.db.credits.push({ id: CREDIT, org_id: ORG_A, booking_id: null, kind: "clarity_session", amount_cents: 49_700, ends_at: null });
    await createInvoice(w.deps, {
      orgId: ORG_A, kind: "deposit", applyCredit: true, lines: [
        { offerId: OFFER_TRAVEL, description: "Travel", amountCents: 25_000 },
        { offerId: OFFER_MCC, description: "Build", amountCents: 150_000 },
      ],
    });
    const coupon = w.stripe.requests.find((r) => r.path === "/v1/coupons")!;
    const mccProduct = w.db.offers.find((o) => o.id === OFFER_MCC)!.stripe_product_id;
    expect(coupon.body).toMatchObject({ amount_off: "49700", duration: "once", "applies_to[products][0]": mccProduct });
    expect(coupon.body["applies_to[products][1]"]).toBeUndefined();
    const lines = w.stripe.requests.filter((r) => r.path === "/v1/invoiceitems");
    expect(lines.map((l) => l.body["metadata[credit_applied_cents]"])).toEqual(["0", "49700"]);
    expect(lines.map((l) => l.body["metadata[is_expense]"])).toEqual(["true", "false"]);
  });

  it("refuses bad lines", async () => {
    const w = fakeDeps();
    for (const lines of [[], [{ offerId: null, description: "", amountCents: 100 }], [{ offerId: null, description: "x", amountCents: -1 }],
      [{ offerId: null, description: "x", amountCents: 1.5 }], [{ offerId: "not-a-uuid", description: "x", amountCents: 100 }]]) {
      await expect(createInvoice(w.deps, { orgId: ORG_A, kind: "one_off", lines })).rejects.toBeInstanceOf(BillingError);
    }
    expect(w.stripe.requests.filter((r) => r.path === "/v1/invoices")).toHaveLength(0);
  });

  it("send, pay in the portal (bank first from $1,000), record an offline payment, void another", async () => {
    const w = fakeDeps();
    const a = await createInvoice(w.deps, { orgId: ORG_A, kind: "one_off", lines: [{ offerId: null, description: "Work", amountCents: 150_000 }] });
    expect(w.db.invoices[0].status).toBe("draft");
    await mirrorInvoice(w.deps, await sendInvoice(w.deps, a.stripeInvoiceId));
    expect(w.db.invoices[0].status).toBe("open");
    const pay = await preparePayment(w.deps, a.invoiceId);
    expect(pay).toMatchObject({ amountDueCents: 150_000, bankFirst: true });
    expect(pay.clientSecret).toContain("secret");
    await recordOfflinePayment(w.deps, a.invoiceId, "Check 1001", "user-1");
    expect(w.db.invoices[0].status).toBe("paid");
    expect(w.db.payments[0]).toMatchObject({ kind: "offline", method: "offline", amount_cents: 150_000, note: "Check 1001", recorded_by: "user-1" });

    const b = await createInvoice(w.deps, { orgId: ORG_A, kind: "one_off", lines: [{ offerId: null, description: "x", amountCents: 100 }] });
    await voidInvoice(w.deps, b.invoiceId);
    expect(w.db.invoices.find((i) => i.id === b.invoiceId)!.status).toBe("void");
    expect(w.stripe.requests.some((r) => r.method === "DELETE" && r.path === `/v1/invoices/${b.stripeInvoiceId}`)).toBe(true);
  });
});

describe("createDepositInvoice", () => {
  it("bills each quote line at the deposit percent, takes the credit off, finalizes and sends it once", async () => {
    const w = fakeDeps();
    w.db.credits.push({ id: CREDIT, org_id: ORG_LEAD, booking_id: null, kind: "clarity_session", amount_cents: 49_700, ends_at: null });
    const r = await createDepositInvoiceWith(w.deps, {
      orgId: ORG_LEAD, quoteId: QUOTE, depositPercent: 50,
      lines: [{ offerId: OFFER_MCC, description: "Growth package", amountCents: 300_000 }, { offerId: null, description: "Setup", amountCents: 10_001 }],
    });
    const lines = w.stripe.requests.filter((x) => x.path === "/v1/invoiceitems");
    expect(lines.map((l) => l.body.description)).toEqual(["Deposit (50%): Growth package", "Deposit (50%): Setup"]);
    expect(lines[0].body["price_data[unit_amount]"]).toBe("150000");
    expect(lines[1].body.amount).toBe("5001");
    const invoice = w.stripe.requests.find((x) => x.path === "/v1/invoices" && x.method === "POST")!;
    expect(invoice.body).toMatchObject({ "metadata[kind]": "deposit", "metadata[quote_id]": QUOTE, "metadata[credit_id]": CREDIT });
    expect(w.stripe.requests.some((x) => x.path.endsWith("/finalize"))).toBe(true);
    expect(w.stripe.requests.some((x) => x.path.endsWith("/send"))).toBe(true);
    expect(w.db.invoices[0]).toMatchObject({ kind: "deposit", quote_id: QUOTE, org_id: ORG_LEAD, status: "open" });
    expect(r.stripeInvoiceId).toMatch(/^in_/);
  });

  it("refuses a bad percent, no lines or a bad quote id before calling Stripe", async () => {
    const w = fakeDeps();
    const line = [{ offerId: null, description: "x", amountCents: 100 }];
    for (const input of [
      { orgId: ORG_A, quoteId: QUOTE, depositPercent: 0, lines: line },
      { orgId: ORG_A, quoteId: QUOTE, depositPercent: 101, lines: line },
      { orgId: ORG_A, quoteId: QUOTE, depositPercent: 50, lines: [] },
      { orgId: ORG_A, quoteId: "nope", depositPercent: 50, lines: line },
    ]) {
      await expect(createDepositInvoiceWith(w.deps, input)).rejects.toBeInstanceOf(Error);
    }
    expect(w.stripe.requests).toHaveLength(0);
  });
});
