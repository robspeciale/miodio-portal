// What follows a step of a running order: the refund, the emails and the
// reminders (src/lib/orders/life.ts). The rules: tests/db/order-life.test.ts.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { issueRefund } from "@/lib/billing/refunds";
import { cancelAfterWork, cancelBeforeWork } from "@/lib/legal/words";
import { orderStep } from "@/lib/orders/team";
import { afterCustomerCancel, customerCancelledEmail, readyEmail, remindUnpaid, reminderEmail, settleCancels } from "@/lib/orders/life";

const who = { to: "ana@example.test", name: "Ana Ruiz", label: "MD-7", title: "AI Fiber", link: "https://app.example.test/o/x" };
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

// A database that answers each function with what the test says.
const fake = (answers: Record<string, unknown>) => {
  const rpc = vi.fn(async (name: string, args?: object) => { void args; return { data: answers[name] ?? null, error: null }; });
  return {
    db: { rpc } as never, rpc,
    contact: async () => who, email: vi.fn(async () => {}), alert: vi.fn(), closeCheckout: vi.fn(async () => {}), refund: vi.fn(async () => {}),
  };
};
const waiting = [{ quote: "q1", checkouts: ["cs_1"], refunds: [{ payment: "p2", cents: 100 }, { payment: "p1", cents: 50 }] }];

describe("the words on the cancel screen", () => {
  it("are the approved ones", () => {
    expect(cancelBeforeWork("$500.00", "$500.00")).toBe("If you cancel now, MioDio keeps $500.00 and refunds $500.00.");
    expect(cancelAfterWork("January 2, 2027", "$1,000.00", "January 17, 2027")).toBe(
      "Work on this order started on January 2, 2027. If you cancel now, there is no refund, and the remaining balance of $1,000.00 is due by January 17, 2027.");
  });
});

describe("the refund after a cancellation", () => {
  it("closes the payment pages, refunds each part, then marks it done", async () => {
    const d = fake({ order_cancels_to_settle: waiting });
    expect(await settleCancels(d, "q1")).toBe(1);
    expect(d.closeCheckout).toHaveBeenCalledWith("cs_1");
    expect(d.refund.mock.calls).toEqual([["q1", "p2", 100], ["q1", "p1", 50]]);
    expect(d.rpc).toHaveBeenLastCalledWith("order_cancel_settled", { p_quote: "q1" });
  });
  it("a refund that fails is left for the next run", async () => {
    quiet();
    const d = fake({ order_cancels_to_settle: waiting });
    d.refund.mockRejectedValueOnce(new Error("no"));
    expect(await settleCancels(d)).toBe(0);
    expect(d.rpc).toHaveBeenCalledTimes(1);
  });
  it("a second try finds the refund Stripe already made", async () => {
    const create = vi.fn(async () => ({ id: "re_new" }));
    const stripe = { refunds: { create, list: async () => ({ data: [{ id: "re_1", metadata: { once: "order-cancel-q1" } }] }) } };
    const deps = { stripe, store: { payment: async () => ({ id: "p1", kind: "payment", status: "succeeded", amount_cents: 200, stripe_payment_intent_id: "pi_1" }), audit: async () => {} } };
    const ask = { paymentId: "p1", amountCents: 50, reason: "x", requestedBy: "customer" };
    expect(await issueRefund(deps as never, { ...ask, once: "order-cancel-q1" })).toBe("re_1");
    expect(create).not.toHaveBeenCalled();
    expect(await issueRefund(deps as never, { ...ask, once: "order-cancel-q2" })).toBe("re_new");
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("the team and the customer hear about it even if the refund has to wait", async () => {
    quiet();
    const d = fake({ order_cancels_to_settle: waiting });
    d.refund.mockRejectedValue(new Error("no"));
    await afterCustomerCancel(d, { status: "cancelled", when: "before", quoteId: "q1", orgId: "o", orderId: null, fee: 50, refund: 150, remaining: 50, dueOn: null } as never);
    expect(d.alert).toHaveBeenCalledTimes(1);
    expect(d.email).toHaveBeenCalledTimes(1);
  });
});

describe("the emails", () => {
  it("cancelled before work: what is kept and refunded, and nothing to pay", () => {
    const e = customerCancelledEmail(who, "q1", { when: "before", fee: 50000, refund: 150000, remaining: 0, dueOn: null });
    expect(e.text).toContain("MioDio keeps $500.00 and refunds $1,500.00");
    expect(e.text).not.toContain("pay=card");
    expect(customerCancelledEmail(who, "q1", { when: "before", fee: 0, refund: 0, remaining: 0, dueOn: null }).text).toContain("nothing to refund");
  });
  it("cancelled after work started: asks for the rest, with its due day", () => {
    const e = customerCancelledEmail(who, "q1", { when: "after", fee: null, refund: 0, remaining: 100000, dueOn: "2027-01-17" });
    expect(e.text).toContain("The remaining balance of $1,000.00 is due by January 17, 2027.");
    expect(e.text).toContain("pay=card");
  });
  it("the ready notice: the preview, the rest, and how long they can report a mismatch", () => {
    const e = readyEmail(who, "q1", { remaining: 100000, previewUrl: "https://preview.example.test", reportBy: "2027-01-11" });
    for (const part of ["https://preview.example.test", "January 11, 2027", "corp@miodiollc.com", "pay=ach"]) expect(e.text).toContain(part);
    expect(readyEmail(who, "q1", { remaining: 0, previewUrl: null, reportBy: "2027-01-11" }).text).not.toContain("pay=ach");
  });
  it("a reminder says late only when it is", () => {
    const r = { quote: "q1", org: "o", n: 1, dueOn: "2027-01-04", lateOn: "2027-01-11", late: false, cancelled: false, ready: true, remaining: 100000 };
    const soon = reminderEmail(who, r);
    expect(`${soon.subject} ${soon.text}`.toLowerCase()).not.toMatch(/\blate\b/);
    expect(reminderEmail(who, { ...r, n: 2, late: true }).subject).toContain("Late payment");
    expect(reminderEmail(who, { ...r, cancelled: true, ready: false, dueOn: "2027-01-17" }).text).toContain("is due by January 17, 2027");
  });
  it("each reminder is marked only after it went out", async () => {
    quiet();
    const r = { quote: "q1", org: "o", n: 2, dueOn: "2027-01-04", lateOn: "2027-01-11", late: true, cancelled: false, ready: true, remaining: 1 };
    const d = fake({ order_reminders_due: [r] });
    expect(await remindUnpaid(d)).toBe(1);
    expect(d.rpc).toHaveBeenLastCalledWith("order_reminded", { p_quote: "q1", p_n: 2 });
    const broken = fake({ order_reminders_due: [r] });
    broken.email.mockRejectedValue(new Error("no"));
    expect(await remindUnpaid(broken)).toBe(0);
    expect(broken.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("where a running order is", () => {
  const at = (change: object, cancelled: string | null = null) => orderStep({ quotes: {
    status: "accepted", proposal_number: 1, countersigned_at: "x", cancelled_at: cancelled, proposal_payments: [{ status: "paid" }], contracts: [],
    order_progress: { work_started_at: null, ready_at: null, handed_over_at: null, cancelled_at: null, ...change } } });
  it("names each step", () => {
    expect(at({ work_started_at: "x" })).toBe("working");
    expect(at({ work_started_at: "x", ready_at: "x" })).toBe("ready");
    expect(at({ work_started_at: "x", ready_at: "x", handed_over_at: "x" })).toBe("handedOver");
    expect(at({ cancelled_at: "x" }, "x")).toBe("customerCancelled");
  });
});
