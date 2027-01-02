// The Stripe webhook (processWebhook) and the Strategy Session hold flow:
// signature check, each event handled once, Checkout completed / expired,
// care plan payment failures (banner, Owner alert, past_due and a manager
// alert after the last retry, nothing switched off), deposits turning a
// lead into a client, and the hold job. Fake Stripe network, memory store.
import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));

import { bookingConfirmer } from "../src/lib/billing/deps";
import { processWebhook } from "../src/lib/billing/webhook";
import { completeClarityCheckout, letGoOfHold, releaseExpiredHolds, startClarityCheckout } from "../src/lib/billing/checkout";
import { BOOKING_ID, ORG_A, ORG_LEAD, fakeDeps } from "./billing-fakes";

const SECRET = "whsec_test_fake";
let seq = 0;

// Builds a signed delivery of one event, as Stripe sends it.
function delivery(type: string, object: Record<string, unknown>, id = `evt_${++seq}`) {
  const payload = JSON.stringify({ id, object: "event", type, data: { object }, api_version: "2026-11-18.endive", created: 1 });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return { payload, signature, id };
}
const send = (w: ReturnType<typeof fakeDeps>, d: ReturnType<typeof delivery>) => processWebhook(d.payload, d.signature, SECRET, w.deps);

// A paid Strategy Session Checkout, with the invoice Checkout made for it.
function paidCheckout(w: ReturnType<typeof fakeDeps>) {
  w.stripe.invoices.set("in_cs", w.stripe.invoice("in_cs", {
    status: "paid", customer: "cus_new", subtotal: 49_700, total: 49_700, amount_paid: 49_700,
    metadata: { booking_id: BOOKING_ID, kind: "clarity_session" },
    lines: { data: [{ id: "il_cs", amount: 49_700, quantity: 1, description: "Strategy Session", metadata: {}, taxes: [], discount_amounts: [] }], has_more: false },
  }));
  w.db.bookings[0].stripe_checkout_session_id = "cs_1";
  return {
    id: "cs_1", object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 49_700,
    metadata: { booking_id: BOOKING_ID, kind: "clarity_session" }, invoice: "in_cs", payment_intent: "pi_cs", customer: "cus_new",
  };
}

describe("signature and replay", () => {
  it("a wrong or missing signature is refused with 400 and nothing is recorded", async () => {
    const w = fakeDeps();
    const d = delivery("invoice.paid", {});
    expect((await processWebhook(d.payload, "t=1,v1=bad", SECRET, w.deps)).status).toBe(400);
    expect((await processWebhook(d.payload, null, SECRET, w.deps)).status).toBe(400);
    expect((await processWebhook(d.payload, d.signature, undefined, w.deps)).status).toBe(400);
    expect((await processWebhook(d.payload + " ", d.signature, SECRET, w.deps)).status).toBe(400);
    expect(w.db.events.size).toBe(0);
  });

  it("an event we do not handle is answered 200 and ignored", async () => {
    const w = fakeDeps();
    expect((await send(w, delivery("customer.created", { id: "cus_x" }))).status).toBe(200);
    expect(w.db.events.size).toBe(0);
  });

  it("the same event delivered twice is handled once", async () => {
    const w = fakeDeps();
    const d = delivery("checkout.session.completed", paidCheckout(w));
    expect((await send(w, d)).status).toBe(200);
    const again = await send(w, d);
    expect(again).toEqual({ status: 200, body: { ok: true, duplicate: true } });
    expect(w.db.payments).toHaveLength(1);
    expect(w.db.credits).toHaveLength(1);
    expect(w.calls.confirm).toEqual(["calUid1"]);
  });

  it("a failure answers 500 and lets Stripe's retry in", async () => {
    const w = fakeDeps();
    w.deps.store.invoiceByStripeId = async () => { throw new Error("db down"); };
    const d = delivery("invoice.finalized", w.stripe.invoice("in_x", { metadata: { org_id: ORG_A } }));
    expect((await send(w, d)).status).toBe(500);
    expect(w.db.events.get(d.id)).toEqual({ processed: false, error: "error" });
    expect(await w.deps.store.claimEvent(d.id, "invoice.finalized")).toBe("process");
  });
});

describe("Strategy Session Checkout", () => {
  it("a session less than a week away is cards only, ends in about 30 minutes, carries the booking id and makes no Stripe invoice", async () => {
    const w = fakeDeps();
    w.db.bookings[0].starts_at = "2027-01-06T15:00:00.000Z"; // 5 days away
    const url = await startClarityCheckout(w.deps, BOOKING_ID, "https://app.example.test");
    expect(url).toMatch(/^https:\/\//);
    const body = w.stripe.requests.find((r) => r.path === "/v1/checkout/sessions" && r.method === "POST")!.body;
    expect(body["allowed_payment_method_types[0]"]).toBe("card");
    expect(body["allowed_payment_method_types[1]"]).toBeUndefined();
    // Stripe refuses a card-only page while its Managed Payments is on, so it is off here.
    expect(body["managed_payments[enabled]"]).toBe("false");
    // Link would add Bank and Klarna to a page that is cards only.
    expect(body["wallet_options[link][display]"]).toBe("never");
    expect(body["metadata[booking_id]"]).toBe(BOOKING_ID);
    // Rob (2026-12-14): no Stripe invoice fees, so no post-payment invoice.
    expect(body["invoice_creation[enabled]"]).toBeUndefined();
    expect(body["payment_intent_data[receipt_email]"]).toBe("pat@example.test");
    const minutes = (Number(body.expires_at) * 1000 - w.now.value.getTime()) / 60_000;
    expect(minutes).toBeGreaterThanOrEqual(30);
    expect(minutes).toBeLessThanOrEqual(31);
    expect(w.db.bookings[0].stripe_checkout_session_id).toMatch(/^cs_/);
    expect(w.db.bookings[0].hold_expires_at).toBe(new Date(Number(body.expires_at) * 1000).toISOString());
  });

  it("an on-site request cannot be paid before it is approved", async () => {
    const w = fakeDeps();
    w.db.bookings[0].booking_type = "clarity_onsite";
    await expect(startClarityCheckout(w.deps, BOOKING_ID, "https://x.test")).rejects.toMatchObject({ key: "notPayable" });
  });

  it("completed: confirmed in Cal.com, invoice and payment recorded, a 30-day credit from the session date", async () => {
    const w = fakeDeps();
    await send(w, delivery("checkout.session.completed", paidCheckout(w)));
    expect(w.db.bookings[0]).toMatchObject({ status: "confirmed" });
    expect(w.db.bookings[0].paid_at).toBeTruthy();
    expect(w.db.invoices[0]).toMatchObject({ kind: "clarity_session", booking_id: BOOKING_ID, status: "paid", total_cents: 49_700 });
    expect(w.db.payments[0]).toMatchObject({ kind: "payment", status: "succeeded", amount_cents: 49_700, stripe_payment_intent_id: "pi_cs" });
    expect(w.db.credits[0]).toMatchObject({ kind: "clarity_session", amount_cents: 49_700, ends_at: "2027-02-09T15:00:00.000Z" });
  });

  it("completed without a Stripe invoice: the portal's own paid record from the Checkout's lines, payment, credit and referral", async () => {
    const w = fakeDeps();
    const rewarded: string[] = [];
    w.deps.referrals = { invoicePaid: async (id) => { rewarded.push(id); }, refunded: async () => 0, disputeLost: async () => 0 };
    w.db.offers.find((o) => o.key === "clarity_remote")!.stripe_price_id = "price_remote";
    w.stripe.state.lineItems = [{ id: "li_1", object: "item", description: "Strategy Session", amount_total: 49_700, price: { id: "price_remote" }, quantity: 1 }];
    w.db.bookings[0].stripe_checkout_session_id = "cs_2";
    const session = { id: "cs_2", object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 49_700,
      metadata: { booking_id: BOOKING_ID, kind: "clarity_session" }, invoice: null, payment_intent: "pi_2", customer: null };
    await send(w, delivery("checkout.session.completed", session));
    expect(w.db.bookings[0]).toMatchObject({ status: "confirmed" });
    expect(w.db.invoices).toHaveLength(1);
    expect(w.db.invoices[0]).toMatchObject({ kind: "clarity_session", booking_id: BOOKING_ID, status: "paid", total_cents: 49_700, stripe_invoice_id: null });
    expect(w.db.items[0]).toMatchObject({ offer_id: w.db.offers.find((o) => o.key === "clarity_remote")!.id, amount_cents: 49_700, is_expense: false });
    expect(w.db.payments[0]).toMatchObject({ invoice_id: w.db.invoices[0].id, amount_cents: 49_700, stripe_payment_intent_id: "pi_2" });
    expect(w.db.credits[0]).toMatchObject({ kind: "clarity_session", amount_cents: 49_700 });
    expect(rewarded).toEqual([w.db.invoices[0].id]);
    // The hold job running it again records nothing new.
    await send(w, delivery("checkout.session.completed", session));
    expect(w.db.invoices).toHaveLength(1);
    expect(w.db.payments).toHaveLength(1);
  });

  it("if Cal.com cannot confirm, the paid booking stays held (never released) and the host is alerted", async () => {
    const w = fakeDeps({ calcom: () => ({ ok: false, code: "http_500" }) });
    await send(w, delivery("checkout.session.completed", paidCheckout(w)));
    expect(w.db.bookings[0].status).toBe("held");
    expect(w.db.bookings[0].paid_at).toBeTruthy();
    expect(w.alerts).toContainEqual(expect.objectContaining({ type: "billingConfirmFailed", bookingId: BOOKING_ID }));
    // The hold job later: still paid, so it never releases it.
    w.db.bookings[0].hold_expires_at = "2027-01-01T00:00:00.000Z";
    await releaseExpiredHolds(w.deps);
    expect(w.calls.decline).toEqual([]);
    expect(w.db.bookings[0].status).toBe("held");
  }, 10_000);

  it("expired: the hold is declined in Cal.com, released, and the visitor gets a rebook email", async () => {
    const w = fakeDeps();
    w.db.bookings[0].stripe_checkout_session_id = "cs_1";
    await send(w, delivery("checkout.session.expired", { id: "cs_1", object: "checkout.session", status: "expired", metadata: { booking_id: BOOKING_ID } }));
    expect(w.calls.decline).toEqual(["calUid1"]);
    expect(w.db.bookings[0].status).toBe("released");
    expect(w.emails).toHaveLength(1);
  });

  it("an older session expiring does not release a booking that has a newer one", async () => {
    const w = fakeDeps();
    w.db.bookings[0].stripe_checkout_session_id = "cs_new";
    await send(w, delivery("checkout.session.expired", { id: "cs_old", object: "checkout.session", metadata: { booking_id: BOOKING_ID } }));
    expect(w.db.bookings[0].status).toBe("held");
  });
});

// A bank (ACH) payment completes the Checkout at once, but the money takes up
// to 4 business days and can still fail (Rob, 2027-01-01: hold the time meanwhile).
describe("paying a Strategy Session by bank", () => {
  // A bank payment Stripe has accepted, still on its way.
  const onItsWay = (w: ReturnType<typeof fakeDeps>) => {
    w.stripe.state.paymentIntents.set("pi_bank", { status: "processing", type: "us_bank_account" });
    w.stripe.state.lineItems = [{ id: "li_1", object: "item", description: "Strategy Session", amount_total: 49_700, price: null, quantity: 1 }];
    const session = {
      id: "cs_bank", object: "checkout.session", status: "complete", payment_status: "unpaid", amount_total: 49_700,
      metadata: { booking_id: BOOKING_ID, kind: "clarity_session" }, invoice: null, payment_intent: "pi_bank" as unknown, customer: null,
    };
    w.stripe.sessions.set("cs_bank", session);
    Object.assign(w.db.bookings[0], { stripe_checkout_session_id: "cs_bank", hold_expires_at: "2027-01-01T12:31:00.000Z" });
    w.now.value = new Date("2027-01-04T12:00:00.000Z"); // days later
    return session;
  };
  const bodyOf = (w: ReturnType<typeof fakeDeps>) => w.stripe.requests.find((r) => r.path === "/v1/checkout/sessions" && r.method === "POST")!.body;

  it("is offered next to cards when the session is still a week away after the payment page closes", async () => {
    const w = fakeDeps(); // now: January 1, 12:00; the page closes at 12:31
    w.db.bookings[0].starts_at = "2027-01-08T12:31:00.000Z";
    await startClarityCheckout(w.deps, BOOKING_ID, "https://x.test");
    expect(bodyOf(w)["allowed_payment_method_types[0]"]).toBe("card");
    expect(bodyOf(w)["allowed_payment_method_types[1]"]).toBe("us_bank_account");
    // Typing in account numbers would add days of checking: bank sign-in only.
    expect(bodyOf(w)["payment_method_options[us_bank_account][verification_method]"]).toBe("instant");
    // Link would still add Klarna.
    expect(bodyOf(w)["wallet_options[link][display]"]).toBe("never");
    // The page after paying must not promise a confirmed session.
    expect(bodyOf(w).success_url).toBe("https://x.test/pay/submitted");
  });

  it("is not offered a minute short of that", async () => {
    const w = fakeDeps();
    w.db.bookings[0].starts_at = "2027-01-08T12:30:00.000Z";
    await startClarityCheckout(w.deps, BOOKING_ID, "https://x.test");
    expect(bodyOf(w)["allowed_payment_method_types[1]"]).toBeUndefined();
    expect(bodyOf(w).success_url).toBe("https://x.test/pay/done");
  });

  it("keeps the time held, unconfirmed, while the money is on its way", async () => {
    const w = fakeDeps();
    await send(w, delivery("checkout.session.completed", onItsWay(w)));
    expect(await releaseExpiredHolds(w.deps)).toEqual({ released: 0, confirmed: 0 });
    expect(w.db.bookings[0]).toMatchObject({ status: "held", paid_at: null });
    expect(w.calls).toEqual({ confirm: [], decline: [] });
    expect(w.db.payments).toHaveLength(0);
  });

  it("books the session when the money arrives, recorded as a bank payment", async () => {
    const w = fakeDeps();
    const session = onItsWay(w);
    w.stripe.state.paymentIntents.set("pi_bank", { status: "succeeded", type: "us_bank_account" });
    await send(w, delivery("checkout.session.async_payment_succeeded", { ...session, payment_status: "paid" }));
    expect(w.db.bookings[0].status).toBe("confirmed");
    expect(w.calls.confirm).toEqual(["calUid1"]);
    expect(w.db.payments).toHaveLength(1);
    expect(w.db.payments[0]).toMatchObject({ method: "us_bank_account", status: "succeeded", amount_cents: 49_700 });
    expect(w.db.credits).toHaveLength(1);
  });

  it("frees the time and tells the visitor when the bank payment fails", async () => {
    const w = fakeDeps();
    await send(w, delivery("checkout.session.async_payment_failed", onItsWay(w)));
    expect(w.db.bookings[0].status).toBe("released");
    expect(w.calls.decline).toEqual(["calUid1"]);
    expect(w.emails).toEqual([expect.objectContaining({ to: "pat@example.test", subject: "Your bank payment did not go through" })]);
  });

  it("an older page's failed payment does not free a time with a newer page", async () => {
    const w = fakeDeps();
    const session = onItsWay(w);
    w.db.bookings[0].stripe_checkout_session_id = "cs_new";
    await send(w, delivery("checkout.session.async_payment_failed", session));
    expect(w.db.bookings[0].status).toBe("held");
  });

  it("the hold job frees the time when Stripe's message about the failure never came", async () => {
    const w = fakeDeps();
    const session = onItsWay(w);
    session.payment_intent = { id: "pi_bank", object: "payment_intent", status: "requires_payment_method" };
    expect(await releaseExpiredHolds(w.deps)).toEqual({ released: 1, confirmed: 0 });
    expect(w.db.bookings[0].status).toBe("released");
  });
});

describe("a session picked in the website chat (our own calendar)", () => {
  const portal = () => {
    const w = fakeDeps();
    Object.assign(w.db.bookings[0], { cal_event_type_id: "portal", cal_booking_uid: "a".repeat(32) });
    return w;
  };
  const url = "https://app.example.test";

  it("onsite is paid within half an hour too, with the onsite line", async () => {
    const w = portal();
    Object.assign(w.db.bookings[0], { booking_type: "clarity_onsite", approved_at: "2027-01-01T12:00:00.000Z", travel_included: true });
    await startClarityCheckout(w.deps, BOOKING_ID, url);
    expect(w.db.bookings[0].hold_expires_at).toBe("2027-01-01T12:31:00.000Z");
    expect([...w.stripe.sessions.values()]).toHaveLength(1);
  });

  it("picking another time ends the old payment page, without an email", async () => {
    const w = portal();
    await startClarityCheckout(w.deps, BOOKING_ID, url);
    expect(await letGoOfHold(w.deps, BOOKING_ID)).toBe(true);
    expect(w.db.bookings[0]).toMatchObject({ status: "released", stripe_checkout_session_id: null });
    expect([...w.stripe.sessions.values()][0].status).toBe("expired");
    expect(w.emails).toHaveLength(0);
  });

  it("a hold that was just paid for is kept and confirmed", async () => {
    const w = portal();
    await startClarityCheckout(w.deps, BOOKING_ID, url);
    Object.assign([...w.stripe.sessions.values()][0], { status: "complete", payment_status: "paid" });
    expect(await letGoOfHold(w.deps, BOOKING_ID)).toBe(false);
    expect(w.db.bookings[0]).toMatchObject({ status: "confirmed" });
  });

  it("paid after the time was let go: the host is told", async () => {
    const w = portal();
    await startClarityCheckout(w.deps, BOOKING_ID, url);
    w.db.bookings[0].status = "released";
    const session = { ...[...w.stripe.sessions.values()][0], status: "complete", payment_status: "paid" };
    await completeClarityCheckout(w.deps, session as never, null);
    expect(w.db.bookings[0].status).toBe("released");
    expect(w.alerts).toContainEqual(expect.objectContaining({ type: "billingConfirmFailed", bookingId: BOOKING_ID }));
  });

  it("is confirmed on our own calendar, everything else in Cal.com", async () => {
    const confirm = vi.fn(async () => true);
    const calcom = { confirm: vi.fn(async () => ({ ok: true as const })), decline: vi.fn(async () => ({ ok: true as const })) };
    const both = bookingConfirmer(() => ({ confirm }), calcom);
    expect(await both.confirm("a".repeat(32))).toEqual({ ok: true });
    expect(await both.decline("a".repeat(32), "x")).toEqual({ ok: true });
    expect(calcom.confirm).not.toHaveBeenCalled();
    await both.confirm("calUid1");
    expect(calcom.confirm).toHaveBeenCalledWith("calUid1");
    confirm.mockResolvedValue(false);
    expect(await both.confirm("a".repeat(32))).toEqual({ ok: false, code: "not_held" });
  });
});

describe("the hold job", () => {
  it("expires an open session in Stripe, then releases the hold", async () => {
    const w = fakeDeps();
    await startClarityCheckout(w.deps, BOOKING_ID, "https://x.test");
    w.now.value = new Date(w.now.value.getTime() + 40 * 60_000);
    expect(await releaseExpiredHolds(w.deps)).toEqual({ released: 1, confirmed: 0 });
    const session = w.db.bookings[0].stripe_checkout_session_id;
    expect(w.stripe.requests.some((r) => r.path === `/v1/checkout/sessions/${session}/expire`)).toBe(true);
    expect(w.db.bookings[0].status).toBe("released");
  });

  it("a session that was paid but whose webhook is late is completed, not released", async () => {
    const w = fakeDeps();
    const session = paidCheckout(w);
    w.stripe.sessions.set("cs_1", session);
    w.db.bookings[0].hold_expires_at = "2027-01-01T00:00:00.000Z";
    expect(await releaseExpiredHolds(w.deps)).toEqual({ released: 0, confirmed: 1 });
    expect(w.db.bookings[0].status).toBe("confirmed");
    expect(w.calls.decline).toEqual([]);
  });
});

describe("care plan payment failures", () => {
  const failed = (next: number | null) => ({
    ...fakeDeps().stripe.invoice("in_plan", { status: "open", customer: "cus_a", total: 29_900, amount_remaining: 29_900 }),
    next_payment_attempt: next,
    parent: { type: "subscription_details", subscription_details: { subscription: "sub_plan" } },
  });

  it("first failure: banner and an Owner alert; last retry: past_due and a manager alert; nothing is switched off", async () => {
    const w = fakeDeps();
    w.db.orgs[0].stripe_customer_id = "cus_a";
    w.db.subscriptions.push({ id: "s1", org_id: ORG_A, offer_id: null, stripe_subscription_id: "sub_plan", stripe_price_id: null,
      status: "active", current_period_end: null, trial_end: null, cancel_at_period_end: false, automatic_tax: false });

    await send(w, delivery("invoice.payment_failed", failed(1_900_000_000)));
    expect(w.db.subscriptions[0].payment_failed_at).toBeTruthy();
    expect(w.db.subscriptions[0].status).toBe("active");
    expect(w.alerts).toEqual([{ type: "billingPaymentFailed", orgId: ORG_A }]);

    await send(w, delivery("invoice.payment_failed", failed(1_900_100_000)));
    expect(w.alerts).toHaveLength(1); // the Owner is told once

    await send(w, delivery("invoice.payment_failed", failed(null)));
    expect(w.db.subscriptions[0]).toMatchObject({ status: "past_due" });
    expect(w.db.subscriptions[0].retries_exhausted_at).toBeTruthy();
    expect(w.alerts).toContainEqual({ type: "billingPlanPastDue", orgId: ORG_A });
    // Never cancels or pauses anything in Stripe.
    expect(w.stripe.requests.filter((r) => r.path.startsWith("/v1/subscriptions") && r.method !== "GET")).toEqual([]);
  });

  it("a paid renewal clears the banner", async () => {
    const w = fakeDeps();
    w.db.orgs[0].stripe_customer_id = "cus_a";
    w.db.subscriptions.push({ id: "s1", org_id: ORG_A, offer_id: null, stripe_subscription_id: "sub_plan", stripe_price_id: null,
      status: "past_due", current_period_end: null, trial_end: null, cancel_at_period_end: false, automatic_tax: false,
      payment_failed_at: "2027-01-01T00:00:00Z", retries_exhausted_at: "2027-01-02T00:00:00Z" });
    await send(w, delivery("invoice.paid", { ...failed(null), status: "paid" }));
    expect(w.db.subscriptions[0]).toMatchObject({ payment_failed_at: null, retries_exhausted_at: null });
  });
});

describe("deposits", () => {
  it("a paid deposit turns a lead company into a client", async () => {
    const w = fakeDeps();
    await send(w, delivery("invoice.paid", w.stripe.invoice("in_dep", {
      status: "paid", customer: "cus_lead", total: 150_000, amount_paid: 150_000, metadata: { org_id: ORG_LEAD, kind: "deposit" },
    })));
    expect(w.db.orgs.find((o) => o.id === ORG_LEAD)!.status).toBe("client");
    expect(w.db.invoices[0]).toMatchObject({ kind: "deposit", status: "paid" });
  });
});
