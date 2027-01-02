// What a customer hears after paying for an online order
// (src/lib/orders/after.ts, and the extra part of the "payment received" email).
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

import { paidEmail, type PaidRecord } from "@/lib/agreements/proposal-paid";
import { bankEmail, orderPaymentMoved, type PlacedOrder } from "@/lib/orders/after";

const ORDER: PlacedOrder = {
  label: "MD-1001", title: "AI Fiber, Standard", email: "ana@example.test", name: "Ana Ruiz", link: "https://app.test/o/abc",
  timeline: ["Your order: building takes time."],
};
const db = {} as SupabaseClient;

describe("a bank payment for an order", () => {
  it("on its way: says it can take 4 business days and offers the free call", () => {
    const mail = bankEmail(ORDER, "processing", "cs_1");
    expect(mail.text).toContain("up to 4 business days");
    expect(mail.text).toContain("/book");
    expect(mail.text).not.toContain("Try again");
  });

  it("failed: nothing was charged, with the link to try again", () => {
    const mail = bankEmail(ORDER, "failed", "cs_1");
    expect(mail.text).toContain("Nothing was charged");
    expect(mail.text).toContain("https://app.test/o/abc");
    expect(mail.idempotencyKey).not.toBe(bankEmail(ORDER, "processing", "cs_1").idempotencyKey);
  });

  it("emails only for those two steps, only for orders, and never fails Stripe's message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const email = vi.fn(async () => {});
    const move = (status: string, load: () => Promise<PlacedOrder | null> = async () => ORDER) =>
      orderPaymentMoved(db, { status, quoteId: "q", checkoutId: "cs_1" }, { load, email });
    await move("paid"); await move("expired"); await move("processing", async () => null);
    expect(email).not.toHaveBeenCalled();
    await move("processing"); await move("failed");
    expect(email).toHaveBeenCalledTimes(2);
    await expect(move("failed", async () => { throw new Error("db"); })).resolves.toBeUndefined();
  });
});

describe("the payment received email of an order", () => {
  const RECORD: PaidRecord = {
    invoice_id: "i", newly: true, payment_id: "p", org_id: "o", quote_id: "q", part: "deposit", method: "card", amount_cents: 141_800,
    proposal_number: 1001, title: "AI Fiber, Standard", signer_email: "ana@example.test", signer_name: "Ana Ruiz", org_name: "Ruiz LLC", invitation_id: "v",
  };
  it("says what happens next, that building takes time, and offers the call", () => {
    const { text } = paidEmail(RECORD, true, { order: ORDER });
    expect(text).toContain("What happens next");
    expect(text).toContain("Your order: building takes time.");
    expect(text).toContain("/book");
  });
  it("not with the balance, and not for a proposal the team made", () => {
    expect(paidEmail({ ...RECORD, part: "balance" }, false, { order: ORDER }).text).not.toContain("What happens next");
    expect(paidEmail(RECORD, true).text).not.toContain("What happens next");
  });
});
