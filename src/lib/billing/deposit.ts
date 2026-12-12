// STUB: replaced by the billing work at merge.
//
// The real createDepositInvoice (built in parallel by the billing work)
// creates the Stripe deposit invoice for a signed agreement: 50% for
// packages and AI Fibers, 40% for custom software, with an open Clarity
// Session credit taken off first. This stub only fixes the shape that
// src/lib/agreements/after-sign.ts calls, and creates NOTHING: it returns
// null, which after-sign treats as "no deposit invoice yet", so the signed
// agreement stays on the deal for the team to follow up.
//
// At merge: keep the billing work's file and delete this one. The billing
// version should be safe to call twice for the same quote (the team's
// "Finish signing steps" button may call it again).
import "server-only";

// One line of the accepted quote, as the deposit invoice needs it.
export type DepositLine = {
  offerId: string;
  description: string;
  quantity: number;
  unitPriceCents: number;
};

export type DepositInput = {
  orgId: string;
  quoteId: string;
  lines: DepositLine[];
  depositPercent: number;
};

// STUB: always "no invoice yet".
export async function createDepositInvoice(input: DepositInput): Promise<{ invoiceId: string } | null> {
  void input;
  return null;
}
