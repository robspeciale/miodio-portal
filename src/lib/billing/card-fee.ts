// What a card costs compared with the bank. Since 2027-01-02: the same (the
// legal expert's answer A10). Debit and prepaid cards may never pay more, and
// a credit card may only after Stripe has had 30 days' notice, as its own line
// once we know it is a credit card.
//
// Each care plan offer still has TWO monthly Stripe prices (offers.ts), now
// with the same amount, because a plan is paid one way at a time:
//   stripe_price_id       paid by bank
//   stripe_card_price_id  paid by card
// A running plan uses the one that matches the company's default way to
// pay, and switches when that changes (subscriptions.ts, syncPlanMethod).
// No import of server-only here: these are plain math helpers.

export type PlanPayMethod = "ach" | "card";

// The price by card of a regular price. The database's copy is
// private.proposal_card_cents.
export const cardCents = (baseCents: number): number => baseCents;

// Stripe's payment method type -> our two choices. Anything that is not a
// card (a US bank account) is priced as bank.
export function planMethodOf(stripeType: string | null | undefined): PlanPayMethod {
  return stripeType === "card" ? "card" : "ach";
}

// The one Stripe payment method type a plan priced for `method` may be
// paid with, so its record always says how it is paid.
export function stripeTypesFor(method: PlanPayMethod): ("card" | "us_bank_account")[] {
  return method === "card" ? ["card"] : ["us_bank_account"];
}
