// MioDio's own signature on a paid order, and giving the money back
// (src/lib/orders/signing.ts). The database part: tests/db/orders.test.ts.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { orderStep, ticked } from "@/lib/orders/team";
import { cancelledEmail, closeCheckoutPage, refundOrder, signPaidOrder } from "@/lib/orders/signing";

const paid = async (data: unknown, tell = true, error: unknown = null) => {
  const deps = { finish: vi.fn(), alert: vi.fn() };
  await signPaidOrder({ rpc: async () => ({ data, error }) } as never, "q1", tell, deps);
  return deps;
};

describe("after an order is paid", () => {
  it("signed by itself: the signed copy goes out, and nobody is asked", async () => {
    const d = await paid({ status: "signed", contract_id: "c1" });
    expect(d.finish).toHaveBeenCalledWith("c1");
    expect(d.alert).not.toHaveBeenCalled();
  });
  it("waiting: the team is asked once to sign it", async () => {
    const waiting = { status: "waiting", order_id: "o1", org_id: "org" };
    expect((await paid(waiting)).alert).toHaveBeenCalledWith({ type: "orderPlaced", orderId: "o1", orgId: "org", what: "toSign" });
    expect((await paid(waiting, false)).alert).not.toHaveBeenCalled();
  });
  it("any other proposal: nothing; a database error makes Stripe send it again", async () => {
    const d = await paid({ status: "none" });
    expect([d.finish, d.alert].every((f) => f.mock.calls.length === 0)).toBe(true);
    await expect(paid(null, true, { code: "XX000" })).rejects.toThrow("XX000");
  });
});

describe("cancelling", () => {
  it("refunds every payment; one that was already refunded counts as done", async () => {
    const refund = vi.fn(async (id: string) => { if (id === "p1") throw Object.assign(new Error("x"), { code: "charge_already_refunded" }); });
    const closeCheckout = vi.fn(async () => {});
    expect(await refundOrder({ fresh: true, checkouts: ["cs_1"], payments: ["p1", "p2"] }, { refund, closeCheckout })).toBe(true);
    expect(refund).toHaveBeenCalledTimes(2);
  });
  it("says so when a refund did not go through, after trying the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refund = vi.fn(async (id: string) => { if (id === "p1") throw new Error("no"); });
    expect(await refundOrder({ fresh: true, checkouts: [], payments: ["p1", "p2"] }, { refund, closeCheckout: vi.fn() })).toBe(false);
    expect(refund).toHaveBeenCalledTimes(2);
  });
  it("says so when a payment page could not be closed, and still refunds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refund = vi.fn(async () => {});
    expect(await refundOrder({ fresh: true, checkouts: ["cs_1"], payments: ["p1"] }, { refund, closeCheckout: async () => { throw new Error("no"); } })).toBe(false);
    expect(refund).toHaveBeenCalledTimes(1);
  });
  it("a page that was closed before is fine; one that may still take money is not", async () => {
    const page = (status: string) => ({ expire: async () => { throw new Error("no"); }, retrieve: async () => ({ status }) });
    await expect(closeCheckoutPage(page("expired"), "cs_1")).resolves.toBeUndefined();
    await expect(closeCheckoutPage(page("open"), "cs_1")).rejects.toThrow();
    await expect(closeCheckoutPage(page("complete"), "cs_1")).rejects.toThrow();
  });
  it("the email promises a refund only when something was paid", () => {
    const o = { to: "a@example.test", name: "Ana Ruiz", label: "MD-1", title: "AI Fiber", quoteId: "q1" };
    expect(cancelledEmail({ ...o, refunded: true }).text).toContain("refunded everything");
    expect(cancelledEmail({ ...o, refunded: false }).text).toContain("nothing to refund");
  });
});

describe("where an order is", () => {
  const quote = (change: object) => ({ quotes: { status: "accepted", proposal_number: 1, countersigned_at: null, cancelled_at: null, proposal_payments: [], contracts: [], ...change } });
  it("names each step", () => {
    expect(orderStep({ quotes: null })).toBeNull();
    expect(orderStep(quote({ status: "sent" }))).toBe("toSign");
    expect(orderStep(quote({ status: "void" }))).toBe("closed");
    expect(orderStep(quote({}))).toBe("toPay");
    expect(orderStep(quote({ proposal_payments: [{ status: "processing" }] }))).toBe("clearing");
    expect(orderStep(quote({ proposal_payments: [{ status: "paid" }, { status: "processing" }] }))).toBe("signForMioDio");
    expect(orderStep(quote({ proposal_payments: [{ status: "paid" }], countersigned_at: "x" }))).toBe("signed");
    expect(orderStep(quote({ proposal_payments: [{ status: "paid" }], cancelled_at: "x" }))).toBe("cancelled");
  });
  it("reads the ticked boxes from the signed agreement", () => {
    const boxes = [{ text: "I read it.", at: "2027-01-02T12:00:00Z" }];
    expect(ticked(quote({ contracts: [{ status: "void", signatures: [] }, { status: "signed", signatures: [{ checks: { confirmations: boxes } }] }] }))).toEqual(boxes);
    expect(ticked({ quotes: null })).toEqual([]);
  });
});
