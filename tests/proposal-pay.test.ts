// Paying a signed proposal on its link page (src/lib/agreements/proposal-pay.ts)
// and the webhook's proposal branch: test mode,
// what a Checkout Session's state means, the Checkout we ask Stripe for,
// and Stripe's news reaching the database. Fake Stripe network, fake database.
import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));

import {
  applyProposalCheckout, checkoutStatusOf, isStripeTestMode, startProposalCheckout,
} from "../src/lib/agreements/proposal-pay";
import { processWebhook } from "../src/lib/billing/webhook";
import { fakeDeps, fakeStripe } from "./billing-fakes";
import type { SupabaseClient } from "@supabase/supabase-js";

// A database that only answers rpc() calls, recording each one.
function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return { data: answers[fn]?.data ?? null, error: answers[fn]?.error ?? null };
    },
    from: (table: string) => ({ insert: async (row: Record<string, unknown>) => { calls.push({ fn: `insert ${table}`, args: row }); return { error: null }; } }),
  } as unknown as SupabaseClient;
  return { db, calls };
}

const session = (over: Record<string, unknown>) =>
  ({ id: "cs_1", object: "checkout.session", metadata: { kind: "proposal_payment" }, ...over }) as unknown as Stripe.Checkout.Session;

describe("modes and states", () => {
  it("test mode follows the secret key", () => {
    expect(isStripeTestMode("sk_test_abc")).toBe(true);
    expect(isStripeTestMode("rk_test_abc")).toBe(true);
    expect(isStripeTestMode("sk_live_abc")).toBe(false);
    expect(isStripeTestMode("")).toBe(false);
  });

  it("reads a Checkout Session's state, bank payments clearing until Stripe says", () => {
    expect(checkoutStatusOf(session({ status: "open" }))).toBe("open");
    expect(checkoutStatusOf(session({ status: "expired" }))).toBe("expired");
    expect(checkoutStatusOf(session({ status: "complete", payment_status: "paid" }))).toBe("paid");
    expect(checkoutStatusOf(session({ status: "complete", payment_status: "unpaid", payment_intent: "pi_1" }))).toBe("processing");
    expect(checkoutStatusOf(session({ status: "complete", payment_status: "unpaid", payment_intent: { status: "requires_payment_method" } }))).toBe("failed");
    expect(checkoutStatusOf(session({ status: "complete", payment_status: "unpaid" }), "checkout.session.async_payment_failed")).toBe("failed");
  });
});

describe("starting a payment", () => {
  const start = {
    payment_id: "11111111-1111-4111-8111-111111111111", amount_cents: 514_964, proposal_number: 1001,
    title: "Website build", signer_email: "ann@example.com", expired_sessions: ["cs_old"],
  };
  const args = {
    linkHash: "a".repeat(64), tokenHash: "b".repeat(64), part: "deposit" as const, method: "card" as const,
    pageUrl: "https://pay.example/o/CODE", origin: "https://pay.example", ip: "192.0.2.1", userAgent: "Browser",
  };

  it("asks Stripe for exactly the database's price, card only, with the proposal number, and closes the old Checkout", async () => {
    const s = fakeStripe();
    s.sessions.set("cs_old", { id: "cs_old", object: "checkout.session", status: "open" });
    const { db, calls } = fakeDb({ proposal_pay_start: { data: [start] } });
    const url = await startProposalCheckout(s.stripe, db, args);
    expect(url).toBe("https://checkout.stripe.test/pay");
    expect(s.sessions.get("cs_old")!.status).toBe("expired");

    const create = s.requests.find((r) => r.method === "POST" && r.path === "/v1/checkout/sessions")!;
    expect(create.body).toMatchObject({
      mode: "payment",
      "line_items[0][price_data][unit_amount]": "514964",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][product_data][name]": "Proposal MD-1001: Website build (deposit)",
      "allowed_payment_method_types[0]": "card",
      customer_email: "ann@example.com",
      success_url: "https://pay.example/o/CODE?paid={CHECKOUT_SESSION_ID}",
      cancel_url: "https://pay.example/o/CODE",
      "metadata[kind]": "proposal_payment",
      "metadata[proposal_number]": "MD-1001",
      "payment_intent_data[metadata][payment_id]": start.payment_id,
      "managed_payments[enabled]": "false",
      // Link would add Bank and Klarna although they picked card.
      "wallet_options[link][display]": "never",
      "branding_settings[display_name]": "MioDio LLC",
    });
    expect(create.body["allowed_payment_method_types[1]"]).toBeUndefined();
    // The browser never sends a price: only the part and method go to the database.
    expect(calls[0]).toMatchObject({ fn: "proposal_pay_start", args: { p_part: "deposit", p_method: "card" } });
    expect(calls[1]).toMatchObject({ fn: "proposal_pay_session", args: { p_payment: start.payment_id, p_checkout_session: "cs_1" } });
  });

  it("a bank payment offers ACH only, and needs the box for exactly this amount, saved first", async () => {
    const s = fakeStripe();
    const { db, calls } = fakeDb({ proposal_pay_start: { data: [{ ...start, amount_cents: 500_000, expired_sessions: [] }] } });
    const box = (amount: string) => ({ text: `I am authorized to use this bank account, and I authorize a one time debit of ${amount} for order MD-1001 by MioDio LLC through Stripe.`, at: "2027-01-02T12:00:00.000Z" });
    for (const bankBox of [undefined, null, box("$50.00")]) {
      await expect(startProposalCheckout(s.stripe, db, { ...args, method: "ach", bankBox })).rejects.toMatchObject({ key: "consent" });
    }
    expect(s.requests).toEqual([]);
    await startProposalCheckout(s.stripe, db, { ...args, method: "ach", bankBox: box("$5,000.00") });
    expect(calls.find((c) => c.fn === "insert bank_authorizations")!.args).toMatchObject({ subject: "proposal_payment", subject_id: start.payment_id, words: box("$5,000.00").text, ip: "192.0.2.1" });
    const create = s.requests.find((r) => r.path === "/v1/checkout/sessions")!;
    expect(create.body["allowed_payment_method_types[0]"]).toBe("us_bank_account");
    expect(create.body["line_items[0][price_data][unit_amount]"]).toBe("500000");
  });

  it("a part that is not open never reaches Stripe", async () => {
    const s = fakeStripe();
    const { db } = fakeDb({ proposal_pay_start: { error: { message: "That payment is not open" } } });
    await expect(startProposalCheckout(s.stripe, db, args)).rejects.toMatchObject({ key: "notOpen" });
    expect(s.requests).toEqual([]);
  });
});

describe("recording what Stripe says", () => {
  it("records paid, clearing, failed and expired; ignores other Checkouts", async () => {
    const { db, calls } = fakeDb({ proposal_pay_update: { data: "q1" } });
    expect(await applyProposalCheckout(db, session({ status: "complete", payment_status: "paid", payment_intent: "pi_1" }))).toBe("q1");
    await applyProposalCheckout(db, session({ status: "complete", payment_status: "unpaid", payment_intent: "pi_1" }));
    await applyProposalCheckout(db, session({ status: "complete", payment_status: "unpaid" }), "checkout.session.async_payment_failed");
    await applyProposalCheckout(db, session({ status: "expired" }));
    expect(calls.map((c) => c.args.p_status)).toEqual(["paid", "processing", "failed", "expired"]);
    expect(calls[0].args).toMatchObject({ p_checkout_session: "cs_1", p_payment_intent: "pi_1" });

    expect(await applyProposalCheckout(db, session({ status: "open" }))).toBeNull();
    expect(await applyProposalCheckout(db, session({ status: "complete", payment_status: "paid", metadata: { kind: "clarity_session" } }))).toBeNull();
    expect(calls).toHaveLength(4);
  });

  it("the webhook sends proposal Checkouts (bank clearing included) to the proposal records, not Clarity", async () => {
    const w = fakeDeps();
    const seen: string[] = [];
    w.deps.proposals = { checkout: async (s, event) => { seen.push(`${event}:${s.id}`); } };
    const SECRET = "whsec_test_fake";
    let n = 0;
    for (const type of ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"]) {
      const payload = JSON.stringify({
        id: `evt_p${++n}`, object: "event", type, api_version: "2026-11-18.endive", created: 1,
        data: { object: { id: "cs_p", object: "checkout.session", status: "complete", payment_status: "paid", metadata: { kind: "proposal_payment" } } },
      });
      const res = await processWebhook(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }), SECRET, w.deps);
      expect(res.status).toBe(200);
    }
    expect(seen).toEqual([
      "checkout.session.completed:cs_p", "checkout.session.async_payment_succeeded:cs_p",
      "checkout.session.async_payment_failed:cs_p", "checkout.session.expired:cs_p",
    ]);
    // The Clarity booking was not touched.
    expect(w.db.bookings[0].paid_at).toBeNull();
  });
});
