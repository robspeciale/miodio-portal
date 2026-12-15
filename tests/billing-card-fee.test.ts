// The care plan card fee (Rob, 2026-12-14): a care plan paid by bank (ACH)
// costs its listed price; paid by card it costs (price + $0.30) / 0.971,
// the same rule as proposal payments. Each care plan offer has two Stripe
// prices, and a plan moves between them when the way it is paid changes.
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cardCents, planMethodOf, stripeTypesFor } from "../src/lib/billing/card-fee";
import { syncOffer } from "../src/lib/billing/offers";
import { ensureCustomer } from "../src/lib/billing/customers";
import {
  adjustDraftRenewal, changeCarePlan, choosePlanMethod, startCarePlan, syncPlanMethod,
} from "../src/lib/billing/subscriptions";
import { handleStripeEvent } from "../src/lib/billing/webhook";
import { OFFER_CARE, OFFER_MCC, ORG_A, fakeDeps } from "./billing-fakes";

// The test care plan costs $299.00 (29,900 cents): by card $308.24.
const BANK = 29_900;
const CARD = 30_824;

// A world with the care plan synced and client A's Stripe customer made.
async function setup() {
  const w = fakeDeps();
  await syncOffer(w.deps, OFFER_CARE);
  const customer = await ensureCustomer(w.deps, ORG_A);
  const offer = w.db.offers.find((o) => o.id === OFFER_CARE)!;
  return { ...w, customer, offer };
}

// Saves a payment method in the fake Stripe (as if the client added it).
function savePm(w: Awaited<ReturnType<typeof setup>>, id: string, type: "card" | "us_bank_account") {
  w.stripe.state.paymentMethods.set(id, { type, customer: w.customer });
}

const lastSubUpdate = (w: Awaited<ReturnType<typeof setup>>, sub: string) =>
  w.stripe.requests.findLast((r) => r.method === "POST" && r.path === `/v1/subscriptions/${sub}`);

describe("card price math", () => {
  it("is (price + $0.30) / 0.971, rounded half up to the cent", () => {
    expect(cardCents(10_000)).toBe(10_330); // $100.00 -> $103.30
    expect(cardCents(BANK)).toBe(CARD);
    expect(cardCents(0)).toBe(31);
    // Always covers Stripe's 2.9% + $0.30 on the card price.
    for (const base of [1, 999, 4_900, 29_900, 123_456]) {
      const card = cardCents(base);
      expect(card - Math.round(card * 0.029) - 30).toBeGreaterThanOrEqual(base - 1);
    }
  });

  it("maps Stripe's types to bank or card", () => {
    expect(planMethodOf("card")).toBe("card");
    expect(planMethodOf("us_bank_account")).toBe("ach");
    expect(stripeTypesFor("card")).toEqual(["card"]);
    expect(stripeTypesFor("ach")).toEqual(["us_bank_account"]);
  });
});

describe("care plan prices in Stripe", () => {
  it("a care plan gets a bank price and a card price; other offers get no card price", async () => {
    const w = await setup();
    expect(w.offer.stripe_price_id).toBeTruthy();
    expect(w.offer.stripe_card_price_id).toBeTruthy();
    expect(w.stripe.prices.get(w.offer.stripe_price_id!)!.unit_amount).toBe(BANK);
    expect(w.stripe.prices.get(w.offer.stripe_card_price_id!)!.unit_amount).toBe(CARD);
    const card = w.stripe.requests.find((r) => r.path === "/v1/prices" && r.body.unit_amount === String(CARD))!;
    expect(card.body["recurring[interval]"]).toBe("month");
    expect(card.body["metadata[pay_method]"]).toBe("card");
    const mcc = await syncOffer(w.deps, OFFER_MCC);
    expect(mcc.cardPriceId).toBeNull();
  });

  it("a new care plan price makes a new card price too and switches the old one off", async () => {
    const w = await setup();
    const oldCard = w.offer.stripe_card_price_id!;
    w.offer.list_price_cents = 39_900;
    const next = await syncOffer(w.deps, OFFER_CARE);
    expect(next.cardPriceId).not.toBe(oldCard);
    expect(w.stripe.prices.get(oldCard)!.active).toBe(false);
    expect(w.stripe.prices.get(next.cardPriceId!)!.unit_amount).toBe(cardCents(39_900));
    // Syncing again with nothing changed makes no new price.
    const count = w.stripe.prices.size;
    await syncOffer(w.deps, OFFER_CARE);
    expect(w.stripe.prices.size).toBe(count);
  });
});

describe("starting and running a plan", () => {
  it("with nothing saved: the team's pick decides, and the plan may only be paid that way", async () => {
    const w = await setup();
    const bankSub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    const bankReq = w.stripe.requests.findLast((r) => r.path === "/v1/subscriptions")!;
    expect(bankReq.body["items[0][price]"]).toBe(w.offer.stripe_price_id);
    expect(bankReq.body["payment_settings[payment_method_types][0]"]).toBe("us_bank_account");
    expect(bankReq.body["payment_settings[payment_method_types][1]"]).toBeUndefined();
    expect(bankSub).toBeTruthy();

    await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "card" });
    const cardReq = w.stripe.requests.findLast((r) => r.path === "/v1/subscriptions")!;
    expect(cardReq.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
    expect(cardReq.body["payment_settings[payment_method_types][0]"]).toBe("card");
  });

  it("a saved default way to pay wins over the team's pick", async () => {
    const w = await setup();
    savePm(w, "pm_card1", "card");
    w.stripe.state.defaultPaymentMethod = "pm_card1";
    await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "ach" });
    expect(w.stripe.requests.findLast((r) => r.path === "/v1/subscriptions")!.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
  });

  it("refuses an unknown pay method", async () => {
    const w = await setup();
    await expect(startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "cash" as never })).rejects.toThrow();
  });

  it("moves to the card price when the plan is paid by card, never charging anything now", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    savePm(w, "pm_card1", "card");
    const s = w.stripe.subscriptions.get(sub)!;
    Object.assign(s, { status: "active", default_payment_method: "pm_card1" });
    expect(await syncPlanMethod(w.deps, s as unknown as Stripe.Subscription)).toBe(true);
    const req = lastSubUpdate(w, sub)!;
    expect(req.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
    expect(req.body.proration_behavior).toBe("none");
    expect(req.body["payment_settings[payment_method_types][0]"]).toBe("card");
    // The mirror row shows the card price.
    expect(w.db.subscriptions.find((r) => r.stripe_subscription_id === sub)!.stripe_price_id).toBe(w.offer.stripe_card_price_id);
    // Already right: nothing more is sent.
    const before = w.stripe.requests.length;
    expect(await syncPlanMethod(w.deps, w.stripe.subscriptions.get(sub) as unknown as Stripe.Subscription)).toBe(false);
    expect(w.stripe.requests.filter((r) => r.method === "POST").length).toBe(
      w.stripe.requests.slice(0, before).filter((r) => r.method === "POST").length);
  });

  it("moves back to the bank price when a bank account pays it", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "card" });
    savePm(w, "pm_bank1", "us_bank_account");
    const s = w.stripe.subscriptions.get(sub)!;
    Object.assign(s, { status: "active", default_payment_method: "pm_bank1" });
    expect(await syncPlanMethod(w.deps, s as unknown as Stripe.Subscription)).toBe(true);
    expect(lastSubUpdate(w, sub)!.body["items[0][price]"]).toBe(w.offer.stripe_price_id);
  });

  it("with nothing saved, leaves the plan as it is", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "card" });
    expect(await syncPlanMethod(w.deps, w.stripe.subscriptions.get(sub) as unknown as Stripe.Subscription)).toBe(false);
  });

  it("changing the plan keeps the way it is paid", async () => {
    const w = await setup();
    savePm(w, "pm_card1", "card");
    w.stripe.state.defaultPaymentMethod = "pm_card1";
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    await changeCarePlan(w.deps, ORG_A, sub, OFFER_CARE);
    expect(lastSubUpdate(w, sub)!.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
  });
});

describe("the client picks what pays the plan", () => {
  it("makes it the default for the company and the plan, then moves the price", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    w.stripe.subscriptions.get(sub)!.status = "active";
    savePm(w, "pm_card1", "card");
    await choosePlanMethod(w.deps, ORG_A, "pm_card1");
    expect(w.stripe.state.defaultPaymentMethod).toBe("pm_card1");
    expect(w.stripe.subscriptions.get(sub)!.default_payment_method).toBe("pm_card1");
    expect(lastSubUpdate(w, sub)!.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
  });

  it("refuses a method of another customer", async () => {
    const w = await setup();
    w.stripe.state.paymentMethods.set("pm_other", { type: "card", customer: "cus_someone_else" });
    await expect(choosePlanMethod(w.deps, ORG_A, "pm_other")).rejects.toThrow();
    await expect(choosePlanMethod(w.deps, ORG_A, "not-a-pm")).rejects.toThrow();
  });
});

describe("webhook", () => {
  it("customer.updated moves the company's plans to match its new default", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    w.stripe.subscriptions.get(sub)!.status = "active";
    savePm(w, "pm_card1", "card");
    w.stripe.state.defaultPaymentMethod = "pm_card1";
    await handleStripeEvent(w.deps, { type: "customer.updated", data: { object: { id: w.customer } } } as unknown as Stripe.Event);
    expect(lastSubUpdate(w, sub)!.body["items[0][price]"]).toBe(w.offer.stripe_card_price_id);
  });

  it("a renewal draft priced for bank gets the card fee line when a card now pays", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    savePm(w, "pm_card1", "card");
    Object.assign(w.stripe.subscriptions.get(sub)!, { status: "active", default_payment_method: "pm_card1" });
    const draft = w.stripe.invoice("in_renew", {
      customer: w.customer, billing_reason: "subscription_cycle",
      parent: { subscription_details: { subscription: sub } },
      lines: { object: "list", has_more: false, data: [{ id: "il_1", amount: BANK, pricing: { price_details: { price: w.offer.stripe_price_id } } }] },
    });
    w.stripe.invoices.set("in_renew", draft);
    expect(await adjustDraftRenewal(w.deps, draft as unknown as Stripe.Invoice)).toBe("fee");
    const fee = w.stripe.requests.findLast((r) => r.path === "/v1/invoiceitems")!;
    expect(fee.body.amount).toBe(String(CARD - BANK));
    expect(fee.body.invoice).toBe("in_renew");
    // Not a renewal draft: left alone.
    expect(await adjustDraftRenewal(w.deps, { ...draft, status: "open" } as unknown as Stripe.Invoice)).toBe("none");
  });

  it("a renewal draft priced for card lets the bank account pay it when a bank account now pays", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE, payMethod: "card" });
    savePm(w, "pm_bank1", "us_bank_account");
    Object.assign(w.stripe.subscriptions.get(sub)!, { status: "active", default_payment_method: "pm_bank1" });
    const draft = w.stripe.invoice("in_renew2", {
      customer: w.customer, billing_reason: "subscription_cycle",
      parent: { subscription_details: { subscription: sub } },
      lines: { object: "list", has_more: false, data: [{ id: "il_2", amount: CARD, pricing: { price_details: { price: w.offer.stripe_card_price_id } } }] },
    });
    w.stripe.invoices.set("in_renew2", draft);
    expect(await adjustDraftRenewal(w.deps, draft as unknown as Stripe.Invoice)).toBe("allowBank");
  });

  it("a switch made after the renewal draft exists fixes that draft too, both ways", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    w.stripe.subscriptions.get(sub)!.status = "active";
    const draft = w.stripe.invoice("in_renew3", {
      customer: w.customer, billing_reason: "subscription_cycle", total: BANK,
      parent: { subscription_details: { subscription: sub } },
      lines: { object: "list", has_more: false, data: [{ id: "il_3", amount: BANK, quantity: 1, metadata: {}, pricing: { price_details: { price: w.offer.stripe_price_id } } }] },
    });
    w.stripe.invoices.set("in_renew3", draft);
    // invoice.created already ran: nothing to do while bank pays.
    expect(await adjustDraftRenewal(w.deps, draft as unknown as Stripe.Invoice)).toBe("none");
    // Now the client picks a card: the draft gets the card fee line.
    savePm(w, "pm_card1", "card");
    await choosePlanMethod(w.deps, ORG_A, "pm_card1");
    const lines = () => (w.stripe.invoices.get("in_renew3")!.lines as { data: { metadata: Record<string, string>; amount: number }[] }).data;
    expect(lines().filter((l) => l.metadata.card_fee === "true").map((l) => l.amount)).toEqual([CARD - BANK]);
    // Running it again adds no second fee line.
    await adjustDraftRenewal(w.deps, w.stripe.invoices.get("in_renew3") as unknown as Stripe.Invoice);
    expect(lines().filter((l) => l.metadata.card_fee === "true")).toHaveLength(1);
    // And back to the bank account: the fee line comes off.
    savePm(w, "pm_bank1", "us_bank_account");
    await choosePlanMethod(w.deps, ORG_A, "pm_bank1");
    expect(lines().filter((l) => l.metadata.card_fee === "true")).toHaveLength(0);
  });

  it("a plan still on an older price keeps its own amount when the way to pay changes", async () => {
    const w = await setup();
    const sub = await startCarePlan(w.deps, { orgId: ORG_A, offerId: OFFER_CARE });
    w.stripe.subscriptions.get(sub)!.status = "active";
    // The catalog price goes up; the running plan keeps $299.
    w.offer.list_price_cents = 39_900;
    await syncOffer(w.deps, OFFER_CARE);
    savePm(w, "pm_card1", "card");
    await choosePlanMethod(w.deps, ORG_A, "pm_card1");
    let req = lastSubUpdate(w, sub)!;
    expect(req.body["items[0][price_data][unit_amount]"]).toBe(String(CARD));
    expect(req.body["payment_settings[payment_method_types][0]"]).toBe("card");
    // The mirror still knows the plan's offer, and what it really costs.
    const row = () => w.db.subscriptions.find((r) => r.stripe_subscription_id === sub)!;
    expect(row().offer_id).toBe(OFFER_CARE);
    expect(row().pay_method).toBe("card");
    expect(row().amount_cents).toBe(CARD);
    // Back to bank: $299 again, bank only.
    savePm(w, "pm_bank1", "us_bank_account");
    await choosePlanMethod(w.deps, ORG_A, "pm_bank1");
    req = lastSubUpdate(w, sub)!;
    expect(req.body["items[0][price_data][unit_amount]"]).toBe(String(BANK));
    expect(req.body["payment_settings[payment_method_types][0]"]).toBe("us_bank_account");
    expect(row().pay_method).toBe("ach");
    expect(row().amount_cents).toBe(BANK);
  });
});
