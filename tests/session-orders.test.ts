// A Strategy Session bought on its own page: prices and lines, the preparation
// page, paying by card for a held time, and paying by bank first (pretend
// Stripe and store; the database part is tests/db/session-orders.test.ts).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { completeClarityCheckout, startClarityCheckout } from "@/lib/billing/checkout";
import { processWebhook } from "@/lib/billing/webhook";
import { sessionAgreement } from "@/lib/session-orders/agreement";
import { baseCents, orderNumber, paidLines, sessionBoxes, type SessionLine, type SessionOrder } from "@/lib/session-orders/order";
import { closeBankCheckout, finishBooking, remindUnbooked, startBankCheckout } from "@/lib/session-orders/pay";
import { PREP_POINTS, PREP_QUESTIONS, readAnswers } from "@/lib/session-orders/prep";
import { finishUnsent, signSession, signedSessionPdf } from "@/lib/session-orders/sign";
import type { SessionOrderStore } from "@/lib/session-orders/store";
import { BANK_NO_FEE } from "@/lib/legal/words";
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
    prep: null, terms: null, business: null, agreement: null, countersignature_id: null, countersigned_at: null, agreement_sent_at: null, stripe_checkout_session_id: null, booking_id: null, paid_at: null, bank_failed_at: null, link_sent_at: null, reminded_at: null,
    created_at: "2027-01-01T00:00:00Z", ...over,
  };
  const paid = vi.fn(async (_id: string, lines: SessionLine[]) => { // as the database does it: once
    if (lines.length && order.status !== "paid" && order.status !== "booked") Object.assign(order, { status: "paid", method: "bank", paid_at: w.now.value.toISOString() });
    return "inv-1";
  });
  const refunded = vi.fn(async () => false);
  const auto = { on: false }; // may the portal sign for MioDio by itself?
  const store: SessionOrderStore = {
    countersign: async () => { if (auto.on && order.paid_at && !order.countersigned_at) Object.assign(order, { countersigned_at: w.now.value.toISOString(), countersignature_id: "sig-1" }); return order.countersigned_at !== null; },
    signaturePng: async () => null,
    unsent: async () => (order.paid_at && order.agreement && !order.agreement_sent_at ? [{ ...order }] : []),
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
  return { ...w, emails, w, auto, order, paid, refunded, send, checkoutBody };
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
  it("is the same for every way to pay, and the travel and tax never count as credit", () => {
    expect(baseCents(ONSITE)).toBe(250_000);
    expect(paidLines(ONSITE, 250_000)).toEqual(ONSITE);
    const lines = paidLines(ONSITE, 250_500);
    expect(lines.slice(2)).toEqual([{ offer_id: null, description: "Sales tax", amount_cents: 500, is_expense: true }]);
    expect(lines.filter((l) => !l.is_expense).reduce((s, l) => s + l.amount_cents, 0)).toBe(150_000);
    expect(BANK_NO_FEE).not.toMatch(/discount/i);
  });
});

// What someone signed at the payment button.
const signed = (method: "bank" | "card" = "bank"): Partial<SessionOrder> => {
  const at = "2027-01-02T15:00:00.000Z";
  const business = { title: "Owner", company: "Lee Plumbing LLC", entity: "a Florida limited liability company", address: "1 Main St, Sanford, FL" };
  const boxes = sessionBoxes({ method, total: "$1,500.00", number: "SS-ORDER-1", spanish: false });
  const { body, ...papers } = sessionAgreement({ number: "SS-0A1B2C3D", place: "remote", address: null, minutes: 90, lines: [ONSITE[0]], name: "Pat Lee", email: "pat@example.test", business, boxes, at });
  return { business, agreement: body, terms: { at, ip: "192.0.2.1", device: "test", language: "en", words: "v", signature: "Pat Lee", boxes: boxes.map((text) => ({ text, at })), ...papers, totalCents: 150_000 } };
};

describe("what they sign", () => {
  it("is one text: the Proposal with its lists and price, both other documents, and every box", () => {
    const { agreement, terms } = signed();
    expect(agreement).toContain("# Proposal SS-0A1B2C3D: Strategy Session, remote");
    for (const part of ["## Included", "## Not included", "## Timeline", "- Strategy Session, onsite: $1,500.00", "Total: $1,500.00.", "# EXHIBIT A: ", "# EXHIBIT B: ", "Lee Plumbing LLC", "January 2, 2027"]) expect(agreement).toContain(part);
    expect(agreement).not.toMatch(/\[[A-Z ]{6,}\]/); // no blank left open
    for (const b of terms!.boxes) expect(agreement).toContain(b.text);
    expect(terms!.documents).toHaveLength(3);
  });
  it("asks for the bank's authorization by bank only, and the Spanish box in Spanish only", () => {
    const words = (method: "bank" | "card", spanish: boolean) => sessionBoxes({ method, total: "$1,500.00", number: orderNumber({ id: "0a1b2c3d-1111" }), spanish });
    expect(words("bank", false).at(-1)).toContain("one time debit of $1,500.00 for order SS-0A1B2C3D by MioDio LLC");
    expect(words("card", false)).toHaveLength(3);
    expect(words("card", true).at(-1)).toContain("están en inglés");
  });
  it("makes a signed PDF", async () => {
    const s = setup({ ...signed(), id: "0a1b2c3d-0000-4000-8000-000000000000", paid_at: "2027-01-02T16:00:00Z", countersigned_at: "2027-01-02T16:00:01Z" });
    expect(Buffer.from(await signedSessionPdf(s.order, null)).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("MioDio's signature", () => {
  it("comes by itself once allowed, and both sides get one copy", async () => {
    const s = setup({ ...signed(), status: "paid", paid_at: "2027-01-02T16:00:00Z" });
    s.auto.on = true;
    expect(await signSession(s.deps, "order-1", true)).toBe(true);
    expect(s.emails.map((e) => e.subject)).toEqual([expect.stringMatching(/^Signed: Proposal SS-/), expect.stringMatching(/^Signed: /)]);
    expect(s.emails[0].text).toContain("fully non-refundable");
    expect(await finishUnsent(s.deps)).toBe(0);
    expect(s.emails).toHaveLength(2);
  });
  it("waits for a person when it isn't allowed: one alert, no copy, and the job stays quiet", async () => {
    const s = setup({ ...signed(), status: "paid", paid_at: "2027-01-02T16:00:00Z" });
    expect(await signSession(s.deps, "order-1", true)).toBe(false);
    expect(await finishUnsent(s.deps)).toBe(0);
    expect(s.alerts).toEqual([{ type: "sessionToSign", orgId: null }]);
    expect(s.emails).toEqual([]);
  });
  it("never comes before the payment", async () => {
    const s = setup(signed());
    s.auto.on = true;
    expect(await signSession(s.deps, "order-1")).toBe(false);
    expect(s.order.countersigned_at).toBeNull();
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
  it("has the legal expert's eight points", () => {
    expect(PREP_POINTS).toHaveLength(8);
    expect(PREP_POINTS.find((p) => p.title === "Rescheduling")!.text).toContain("48 hours");
  });
});

describe("by card: a time is held, then paid", () => {
  it("charges the price the page showed, returns there, and books it with a credit for the session only", async () => {
    const s = setup({ booking_id: BOOKING_ID, lines: ONSITE, place: "onsite" });
    await startClarityCheckout(s.deps, BOOKING_ID, "https://x.test");
    expect(s.checkoutBody()).toMatchObject({ "line_items[0][price_data][unit_amount]": "250000", "allowed_payment_method_types[0]": "card" });
    expect(s.checkoutBody().success_url).toContain(`/strategy-session/${CODE}?paid=`);
    const session = { ...[...s.stripe.sessions.values()][0], status: "complete", payment_status: "paid", amount_total: 250_000, payment_intent: "pi_c" };
    s.stripe.state.paymentIntents.set("pi_c", { status: "succeeded", type: "card" });
    await completeClarityCheckout(s.deps, session as never, null);
    await completeClarityCheckout(s.deps, session as never, null);
    expect(s.order).toMatchObject({ status: "booked", method: "card" });
    expect(s.db.bookings[0].status).toBe("confirmed");
    expect(s.db.credits).toEqual([expect.objectContaining({ amount_cents: 150_000 })]);
    expect(s.emails.map((e) => e.subject)).toEqual(["Preparing for your Strategy Session"]); // once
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
    expect(s.emails.map((e) => e.subject)).toEqual(["Preparing for your Strategy Session"]);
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
