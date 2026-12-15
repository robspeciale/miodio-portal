// Unit tests for the branded proposal emails (src/lib/agreements/proposal-emails.ts
// and src/lib/email/templates/brand.ts): the amounts and link are right,
// a part payment says what is left, and typed text can't add markup.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { codeEmail, paymentRequestEmail, proposalEmail } from "../src/lib/agreements/proposal-emails";

const URL = "https://pay.example.com/o/abc123";

describe("branded proposal emails", () => {
  it("a payment request shows the bank and card prices, the link, and what is left after a part payment", () => {
    const e = paymentRequestEmail({
      to: "ann@example.com", signerName: "Ann Owner", proposalNumber: 1001, title: "Website build",
      amountCents: 200000, cardCents: 206004, remainingCents: 500000, note: "Milestone 2 is done.", url: URL, requestId: "r1",
    });
    expect(e.subject).toBe("Payment request for MioDio proposal MD-1001: $2,000.00");
    expect(e.idempotencyKey).toBe("payment-request-r1");
    // Card on the button, the agreed price by bank as the text link.
    expect(e.html).toContain(`${URL}?pay=card`);
    expect(e.html).toContain(`${URL}?pay=ach`);
    expect(e.text).toContain("Payment due: $2,060.04 (Pay by card)");
    expect(e.text).toContain("Prefer to pay by bank transfer (ACH)?");
    expect(e.text).toContain("Pay $2,000.00 by ACH here");
    expect(e.text).toContain("After this payment, $3,000.00 of the balance is left.");
    expect(e.text).toContain("Hi Ann,");
    expect(e.text).toContain("Milestone 2 is done.");
  });

  it("asking for the whole balance leaves out the 'left after' line", () => {
    const e = paymentRequestEmail({
      to: "a@b.co", signerName: null, proposalNumber: 7, title: "T", amountCents: 5000, cardCents: 5180,
      remainingCents: 5000, note: null, url: URL, requestId: "r2",
    });
    expect(e.text).not.toContain("is left");
    expect(e.text).toContain("Balance due: $51.80");
    expect(e.text).toContain("Hi,");
  });

  it("a named payment puts its name over the amount and in the subject", () => {
    const e = paymentRequestEmail({
      to: "a@b.co", signerName: "Ann", proposalNumber: 1001, title: "T", amountCents: 5000, cardCents: 5180,
      remainingCents: 5000, note: null, url: URL, requestId: "r3", paymentName: "Second installment",
    });
    expect(e.subject).toBe("Second installment for MioDio proposal MD-1001");
    expect(e.text).toContain("Second installment\nBalance due: $51.80");
  });

  it("escapes everything typed by people", () => {
    const e = proposalEmail({
      to: "a@b.co", signerName: "<b>Eve</b>", proposalNumber: 1, title: "<script>x</script>", clientName: "A & B",
      totalCents: 100, validUntil: "2027-01-13", url: URL, quoteId: "q",
    });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.html).toContain("A &amp; B");
    expect(e.text).toContain("Open until: January 13, 2027");
  });

  it("the code email carries the code", () => {
    const e = codeEmail({ to: "a@b.co", signerName: "Ann", proposalNumber: 1001, code: "123456" });
    expect(e.subject).toBe("Your MioDio code: 123456");
    expect(e.html).toContain("123456");
  });
});
