// The card fee on care plans (Rob, 2026-12-14): the same rule as proposal
// payments. Paying by bank (ACH) costs the plan's listed price; paying by
// card costs (price + $0.30) / 0.971, which covers Stripe's card fee.
//
// Each care plan offer therefore has TWO monthly Stripe prices (offers.ts):
//   stripe_price_id       the bank price (the listed price)
//   stripe_card_price_id  the card price (cardCents of the listed price)
// A running plan uses the one that matches the company's default way to
// pay, and switches when that changes (subscriptions.ts, syncPlanMethod).
// No import of server-only here: these are plain math helpers.

export type PlanPayMethod = "ach" | "card";

// The card price of a bank price: (base + $0.30) / 0.971, rounded half up
// to the cent, in whole-number math so no floating point rounding creeps
// in. The same formula as the proposal pay code and miodio-sign.
//   Example: $100.00 (10000 cents) -> (10000 + 30) / 0.971 = 10329.556...
//   -> rounds to 10330 cents = $103.30.
export function cardCents(baseCents: number): number {
  return Math.floor((2 * (baseCents + 30) * 1000 + 971) / (2 * 971));
}

// Stripe's payment method type -> our two choices. Anything that is not a
// card (a US bank account) is priced as bank.
export function planMethodOf(stripeType: string | null | undefined): PlanPayMethod {
  return stripeType === "card" ? "card" : "ach";
}

// The one Stripe payment method type a plan priced for `method` may be
// paid with, so a card is never charged the bank price.
export function stripeTypesFor(method: PlanPayMethod): ("card" | "us_bank_account")[] {
  return method === "card" ? ["card"] : ["us_bank_account"];
}
