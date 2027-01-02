// A Strategy Session bought on its own page: prices and lines, the preparation
// page, paying by card for a held time, and paying by bank first (pretend
// Stripe and store; the database part is tests/db/session-orders.test.ts).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { completeClarityCheckout, startClarityCheckout } from "@/lib/billing/checkout";
import { processWebhook } from "@/lib/billing/webhook";
import { paidLines, priceOf, type SessionLine, type SessionOrder } from "@/lib/session-orders/order";
import { closeBankCheckout, finishBooking, remindUnbooked, startBankCheckout } from "@/lib/session-orders/pay";
import { PREP_QUESTIONS, prepParts, readAnswers } from "@/lib/session-orders/prep";
import type { SessionOrderStore } from "@/lib/session-orders/store";
import Stripe from "stripe";
import { BOOKING_ID, ORG_A, fakeDeps } from "./billing-fakes";

const ONSITE: SessionLine[] = [
  { offer_id: "o1", description: "Strategy Session, onsite", amount_cents: 150_000, is_expense: false },
  { offer_id: "o2", description: "Onsite travel", amount_cents: 100_000, is_expense: true },
];
const CODE = "c".repeat(32);

function setup(over: Partial<SessionOrder> = {}) {
  const w = fakeDeps();
  const order: SessionOrder = {
    id: "order-1", code: CODE, intake_session_id: null, user_id: null, org_id: null, made_lead: false, channel: "website", status: "open", method: null,
    place: "remote", address: null, name: "Pat Lee", email: "pat@example.test", time_zone: "America/New_York", wanted_start: null, lines: [ONSITE[0]],
    prep: null, terms: null, stripe_checkout_session_id: null, booking_id: null, paid_at: null, bank_failed_at: null, link_sent_at: null, reminded_at: null,
    created_at: "2027-01-01T00:00:00Z", ...over,
  };
  const paid = vi.fn(async (_id: string, lines: SessionLine[]) => { // as the database does it: once
    if (lines.length && order.status !== "paid" && order.status !== "booked") Object.assign(order, { status: "paid", method: "bank", paid_at: w.now.value.toISOString() });
    return "inv-1";
  });
  const refunded = vi.fn(async () => false);
  const store: SessionOrderStore = {
    byId: async (id) => (id === order.id ? { ...order } : null),
    ofBooking: async (id) => (id === order.booking_id ? { ...order } : null),
    update: async (_id, from, patch) => { if (!from.includes(order.status)) return false; Object.assign(order, patch); return true; },
    company: async () => { order.org_id = ORG_A; return ORG_A; },
    paid, refunded,
    unbooked: async (before) => (order.status === "paid" && !order.reminded_at && new Date(order.paid_at!) < before ? [{ ...order }] : []),
  };
  w.deps.sessionOrders = store;
  const send = (type: string, object: Record<string, unknown>) => {
    const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: "event", type, data: { object }, created: 1 });
    return processWebhook(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_x" }), "whsec_x", w.deps);
  };
  const checkoutBody = () => w.stripe.requests.filter((r) => r.method === "POST" && r.path === "/v1/checkout/sessions").at(-1)!.body;
  const emails = w.emails as { subject: string; text: string }[];
  return { ...w, emails, w, order, paid, refunded, send, checkoutBody };
}
// The bank page they opened, once Stripe says something about it.
const bankSession = (s: ReturnType<typeof setup>, payment_status: "paid" | "unpaid") => {
  s.stripe.state.paymentIntents.set("pi_b", { status: payment_status === "paid" ? "succeeded" : "processing", type: "us_bank_account" });
  return {
    id: s.order.stripe_checkout_session_id, object: "checkout.session", status: "complete", payment_status, amount_total: 150_000,
    metadata: { kind: "session_order", order_id: "order-1" }, payment_intent: "pi_b", customer: null,
  };
};

describe("what it costs", () => {
  it("a card covers its own fee; the travel and the fee never count as credit", () => {
    expect(priceOf(ONSITE, "bank")).toBe(250_000);
    expect(priceOf([ONSITE[0]], "card")).toBe(154_511);
    const lines = paidLines(ONSITE, "card", 257_497 + 500);
    expect(lines.slice(2)).toEqual([
      { offer_id: null, description: "Card processing", amount_cents: 7_497, is_expense: true },
      { offer_id: null, description: "Sales tax", amount_cents: 500, is_expense: true },
    ]);
    expect(lines.filter((l) => !l.is_expense).reduce((s, l) => s + l.amount_cents, 0)).toBe(150_000);
    expect(paidLines(ONSITE, "bank", 250_000)).toEqual(ONSITE);
  });
});

describe("the preparation page", () => {
  it("needs an answer to each question that isn't optional", () => {
    const all = Object.fromEntries(PREP_QUESTIONS.filter((q) => q.required).map((q) => [q.id, " yes "]));
    expect(readAnswers(all)).toHaveLength(3);
    expect(readAnswers({ ...all, tools: "  " })).toBeNull();
    expect(readAnswers({ ...all, slow: "x".repeat(1001) })).toBeNull();
    expect(readAnswers("nonsense")).toBeNull();
  });
  it("says how long it is, from the calendar's settings", () => {
    expect(prepParts("remote", 90)[0].lines[0]).toContain("90 minutes, by video");
    expect(prepParts("onsite", 180)[0].lines[0]).toContain("3 hours, at your business");
  });
});

describe("by card: a time is held, then paid", () => {
  it("charges the price the page showed, returns there, and books it with a credit for the session only", async () => {
    const s = setup({ booking_id: BOOKING_ID, lines: ONSITE, place: "onsite" });
    await startClarityCheckout(s.deps, BOOKING_ID, "https://x.test");
    expect(s.checkoutBody()).toMatchObject({ "line_items[0][price_data][unit_amount]": "257497", "allowed_payment_method_types[0]": "card" });
    expect(s.checkoutBody().success_url).toContain(`/strategy-session/${CODE}?paid=`);
    const session = { ...[...s.stripe.sessions.values()][0], status: "complete", payment_status: "paid", amount_total: 257_497, payment_intent: "pi_c" };
    s.stripe.state.paymentIntents.set("pi_c", { status: "succeeded", type: "card" });
    await completeClarityCheckout(s.deps, session as never, null);
    await completeClarityCheckout(s.deps, session as never, null);
    expect(s.order).toMatchObject({ status: "booked", method: "card" });
    expect(s.db.bookings[0].status).toBe("confirmed");
    expect(s.db.credits).toEqual([expect.objectContaining({ amount_cents: 150_000 })]);
    expect(s.emails.map((e) => e.subject)).toEqual(["Get ready for your Strategy Session"]); // once
  });
});

describe("by bank: paid first, booked later", () => {
  it("opens a page for a bank account only, and holds no time", async () => {
    const s = setup();
    expect(await startBankCheckout(s.deps, s.order, "https://x.test")).toContain("https://");
    expect(s.checkoutBody()).toMatchObject({
      "allowed_payment_method_types[0]": "us_bank_account", "line_items[0][price_data][unit_amount]": "150000", "metadata[kind]": "session_order",
      "payment_method_options[us_bank_account][verification_method]": "instant",
    });
    expect(s.checkoutBody()["allowed_payment_method_types[1]"]).toBeUndefined();
    expect(s.order.stripe_checkout_session_id).toBeTruthy();
  });

  it("on its way, then paid: the record, the payment and one email with the link", async () => {
    const s = setup();
    await startBankCheckout(s.deps, s.order, "https://x.test");
    await s.send("checkout.session.completed", bankSession(s, "unpaid"));
    expect(s.order.status).toBe("clearing");
    expect(s.emails[0].text).toContain("up to 4 business days");
    for (let i = 0; i < 2; i++) await s.send("checkout.session.async_payment_succeeded", bankSession(s, "paid"));
    expect(s.order).toMatchObject({ status: "paid", method: "bank" });
    expect(s.db.payments).toEqual([expect.objectContaining({ method: "us_bank_account", amount_cents: 150_000, invoice_id: "inv-1", org_id: ORG_A })]);
    expect(s.emails).toHaveLength(2);
    expect(s.emails[1].text).toContain(`/strategy-session/${CODE}`);
    // Stripe's other messages about this payment change nothing.
    await s.send("payment_intent.succeeded", { id: "pi_b", object: "payment_intent", metadata: { kind: "session_order" } });
    expect(s.db.payments).toHaveLength(1);
  });

  it("failed: they can try again, and hear about it; an older try changes nothing", async () => {
    const s = setup();
    await startBankCheckout(s.deps, s.order, "https://x.test");
    const first = bankSession(s, "unpaid");
    await s.send("checkout.session.completed", first);
    await s.send("checkout.session.async_payment_failed", first);
    expect(s.order).toMatchObject({ status: "open" });
    expect(s.order.bank_failed_at).not.toBeNull();
    expect(s.emails.at(-1)!.subject).toContain("didn't go through");
    await startBankCheckout(s.deps, s.order, "https://x.test");
    expect(s.order.bank_failed_at).toBeNull();
    await s.send("checkout.session.async_payment_failed", first);
    expect(s.order.bank_failed_at).toBeNull();
  });

  it("another way to pay closes the bank page; one just paid is never asked for twice", async () => {
    const s = setup();
    await startBankCheckout(s.deps, s.order, "https://x.test");
    expect(await closeBankCheckout(s.deps, s.order)).toBe(true);
    expect([...s.stripe.sessions.values()][0].status).toBe("expired");
    s.stripe.sessions.set(s.order.stripe_checkout_session_id!, bankSession(s, "unpaid"));
    expect(await closeBankCheckout(s.deps, s.order)).toBe(false);
    expect(s.order.status).toBe("clearing");
  });

  it("their time is confirmed right away, with the preparation page by email", async () => {
    const s = setup({ status: "paid", paid_at: "2027-01-01T00:00:00Z", org_id: ORG_A });
    Object.assign(s.db.bookings[0], { paid_at: "2027-01-01T00:00:00Z" });
    await finishBooking(s.deps, s.order, BOOKING_ID);
    expect(s.db.bookings[0].status).toBe("confirmed");
    expect(s.emails.map((e) => e.subject)).toEqual(["Get ready for your Strategy Session"]);
  });

  it("no time after 3 days: one reminder, and the team is told; never after a refund", async () => {
    const s = setup({ status: "paid", paid_at: "2027-01-01T12:00:00Z", org_id: ORG_A });
    s.now.value = new Date("2027-01-04T11:00:00Z");
    expect(await remindUnbooked(s.deps)).toBe(0);
    s.now.value = new Date("2027-01-04T13:00:00Z");
    expect(await remindUnbooked(s.deps)).toBe(1);
    expect(await remindUnbooked(s.deps)).toBe(0);
    expect(s.alerts).toEqual([{ type: "sessionUnbooked", orgId: ORG_A }]);
    expect(s.emails).toHaveLength(1);
    s.order.reminded_at = null;
    s.refunded.mockResolvedValue(true);
    expect(await remindUnbooked(s.deps)).toBe(0);
    expect(s.emails).toHaveLength(1);
  });
});
