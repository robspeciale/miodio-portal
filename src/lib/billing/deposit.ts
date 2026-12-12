// The deposit invoice after a contract is signed (flow 5, step 8, and flow
// 2 for the GrokBot Command Center bought online).
//
// Called by the quotes and contracts code once the Owner has signed:
//
//   import { createDepositInvoice } from "@/lib/billing/deposit";
//   const { invoiceId } = await createDepositInvoice({
//     orgId,                 // the client company
//     quoteId,               // the accepted quote (saved on the invoice)
//     lines: [               // the quote's lines at their FULL price
//       { offerId: "<offers.id or null>", description: "GrokBot Command Center Starter", amountCents: 250000 },
//     ],
//     depositPercent: 50,    // 50 for packages and AI Fibers, 40 for custom software
//   });
//
// What it does:
//   * each line is billed at depositPercent of its amount (rounded to the
//     cent), named "Deposit (50%): <description>";
//   * an open credit (the Clarity Session credit) comes off first;
//   * the invoice is finalized and emailed at once, and the Owner pays it in
//     the portal (Billing) by card or bank transfer;
//   * when Stripe reports it paid, the webhook turns a lead company into a
//     client (src/lib/billing/webhook.ts). Creating the project and opening
//     the kickoff booking stay with the quotes and contracts code.
// Calling it twice for the same quote creates ONE invoice (the quote id is
// the idempotency key Stripe keeps for 24 hours).
//
// Throws BillingError: "needsAddress" when the company has no billing
// address yet (ask for it, then call again), "notConfigured" without Stripe
// keys, "badInput" for bad lines.
import "server-only";
import { billingDeps, BillingError, type BillingDeps } from "./deps";
import { isBillingConfigured } from "./config";
import { createInvoice } from "./invoices";
import { depositAmount } from "./money";

// The quote id must be a real id: it is written into the invoice's metadata.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DepositLine = { offerId: string | null; description: string; amountCents: number };

export type DepositInput = {
  orgId: string;
  quoteId: string;
  lines: DepositLine[];
  depositPercent: number;
};

export type DepositResult = { invoiceId: string; stripeInvoiceId: string; totalCents: number };

export async function createDepositInvoice(input: DepositInput): Promise<DepositResult> {
  if (!isBillingConfigured()) throw new BillingError("notConfigured");
  return createDepositInvoiceWith(billingDeps(), input);
}

// The same, with the outside world handed in (used by the tests).
export async function createDepositInvoiceWith(deps: BillingDeps, input: DepositInput): Promise<DepositResult> {
  if (!UUID.test(String(input.quoteId)) || !Array.isArray(input.lines) || input.lines.length === 0
      || !Number.isInteger(input.depositPercent) || input.depositPercent < 1 || input.depositPercent > 100) {
    throw new BillingError("badInput");
  }
  // Asked before for this quote (a retry, or the team's "Finish signing
  // steps" button)? Hand back the invoice that already exists instead of
  // billing the client a second time.
  const existing = await deps.store.depositInvoiceForQuote(input.quoteId);
  if (existing) {
    return { invoiceId: existing.id, stripeInvoiceId: existing.stripe_invoice_id, totalCents: existing.total_cents };
  }
  const lines = input.lines.map((l) => ({
    offerId: l.offerId,
    description: `Deposit (${input.depositPercent}%): ${l.description}`.slice(0, 500),
    amountCents: depositAmount(l.amountCents, input.depositPercent),
  }));
  return createInvoice(deps, {
    orgId: input.orgId,
    kind: "deposit",
    quoteId: input.quoteId,
    lines,
    applyCredit: true,
    finalize: true,
    idempotencyKey: `deposit-${input.quoteId}`,
  });
}
