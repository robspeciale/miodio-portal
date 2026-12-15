// The bot-count rules for MioDio Command Center quotes (Rob, 2026-12-14/15),
// kept in one place so the screens and the tests agree with the database
// (supabase/migrations/20261215100000_mcc_bots.sql enforces the hard limit).
//   * MCC Starter: at most 5 bots.
//   * MCC Full: as many as the client needs within reason; usually up to
//     about 20. Not a hard cap, so the screen only warns past 20.

// Which MCC plan a quote is for, from the offer keys on its lines.
// Starter wins when both are on the quote, because its limit is the stricter one.
export type MccPlan = "starter" | "full" | null;
export function mccPlan(offerKeys: (string | null | undefined)[]): MccPlan {
  if (offerKeys.includes("mcc_starter")) return "starter";
  if (offerKeys.includes("mcc_full")) return "full";
  return null;
}

export const STARTER_MAX = 5; // hard limit (the database refuses a 6th)
export const FULL_USUAL = 20; // soft: the screen warns above this

// How many more bots may go on the quote (Infinity for Full, which has no hard cap).
export function botsLeft(plan: MccPlan, count: number): number {
  return plan === "starter" ? Math.max(0, STARTER_MAX - count) : Infinity;
}

// True when a Full quote has more bots than usual (show a gentle warning).
export function overUsual(plan: MccPlan, count: number): boolean {
  return plan === "full" && count > FULL_USUAL;
}
