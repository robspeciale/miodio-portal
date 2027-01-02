// The cash payout rules (Build spec flow 8, steps 7 to 11; owner's
// decisions, December 2026), as plain functions with no database and no
// network, so each rule is unit-tested on its own (tests/payouts-rules.test.ts).
//
// The monthly job (./run.ts) asks decidePayout() what to do for each
// referrer, then public.payout_create checks the same rules again in the
// database before it saves anything (migration 20261213105000), so a bug
// here can never pay out more than the database allows.
//
// Money is whole cents (USD).

// The payout settings (the "referrals" settings row; only rewards.manage,
// that is superadmins, changes them). Starting values: owner's decisions.
export type PayoutSettings = {
  minPayoutCents: number;   // a smaller balance rolls over to next month ($50)
  approvalCents: number;    // a payout ABOVE this waits for approval ($500)
  instantFeeCents: number;  // what an instant transfer costs the referrer ($2.50)
};
export const DEFAULT_PAYOUT_SETTINGS: PayoutSettings = { minPayoutCents: 5000, approvalCents: 50000, instantFeeCents: 250 };

// Reads the settings row's JSON; anything missing or odd falls back to the
// starting value.
export function payoutSettingsFrom(value: Record<string, unknown> | null | undefined): PayoutSettings {
  const n = (x: unknown, d: number) => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : d);
  return {
    minPayoutCents: n(value?.min_payout_cents, DEFAULT_PAYOUT_SETTINGS.minPayoutCents),
    approvalCents: n(value?.approval_cents, DEFAULT_PAYOUT_SETTINGS.approvalCents),
    instantFeeCents: n(value?.instant_fee_cents, DEFAULT_PAYOUT_SETTINGS.instantFeeCents),
  };
}

export type PayoutMethod = "standard" | "instant";
export type ApprovalReason = "over_limit" | "first_payout" | "fraud_flag";

// Everything known about one referrer with payable cash (public.payout_candidates).
export type Candidate = {
  referrerId: string;
  status: "active" | "paused" | "removed";
  method: PayoutMethod;
  recipientReady: boolean;  // a Stripe recipient with a bank account, ready
  hasW9: boolean;           // a signed W-9 on file
  hasPriorPayout: boolean;  // an earlier payout was sent or paid
  // Payable cash rewards not in a payout yet. flagged: its referral was
  // held by the fraud checks at some point.
  earnings: { id: string; amountCents: number; flagged: boolean }[];
  // Rewards paid out in cash earlier and reversed since (a refund or a lost
  // dispute): taken off this payout (step 12).
  clawbacks: { id: string; amountCents: number }[];
};

// Why a referrer gets no payout this month. The cash stays payable and
// rolls over; nothing is lost.
export type SkipReason = "not_active" | "no_w9" | "no_bank" | "under_minimum";

export type Decision =
  | { action: "skip"; reason: SkipReason; balanceCents: number }
  | {
      action: "pay";
      amountCents: number;   // rewards minus clawbacks
      feeCents: number;      // the instant fee, or 0
      netCents: number;      // what reaches the bank
      method: PayoutMethod;
      reasons: ApprovalReason[]; // empty: it goes out on its own
      earningIds: string[];
      clawbackIds: string[];
    };

const sum = (xs: { amountCents: number }[]) => xs.reduce((s, x) => s + x.amountCents, 0);

// The one decision per referrer, in the order the rules apply:
//   1. A paused referrer is not paid (the cash waits). Someone who left the
//      program still gets what they earned.
//   2. No W-9, no cash (step 11): the cash stays payable until one is signed.
//   3. No bank account ready at Stripe: it waits too.
//   4. The balance (rewards minus clawbacks) under the minimum rolls over.
//   5. Instant transfer: the fee comes off the payout (the referrer pays it).
//   6. It waits for a superadmin when it is above the approval amount, when
//      it is the referrer's first payout, or when a referral behind it was
//      held by the fraud checks (step 9). Otherwise it goes out by itself.
export function decidePayout(c: Candidate, s: PayoutSettings): Decision {
  const balanceCents = sum(c.earnings) - sum(c.clawbacks);
  if (c.status === "paused") return { action: "skip", reason: "not_active", balanceCents };
  if (!c.hasW9) return { action: "skip", reason: "no_w9", balanceCents };
  if (!c.recipientReady) return { action: "skip", reason: "no_bank", balanceCents };
  if (c.earnings.length === 0 || balanceCents < s.minPayoutCents) return { action: "skip", reason: "under_minimum", balanceCents };

  const feeCents = c.method === "instant" ? s.instantFeeCents : 0;
  // A fee as large as the payout would leave nothing to send.
  if (balanceCents - feeCents <= 0) return { action: "skip", reason: "under_minimum", balanceCents };

  const reasons: ApprovalReason[] = [];
  if (balanceCents > s.approvalCents) reasons.push("over_limit");
  if (!c.hasPriorPayout) reasons.push("first_payout");
  if (c.earnings.some((e) => e.flagged)) reasons.push("fraud_flag");

  return {
    action: "pay", amountCents: balanceCents, feeCents, netCents: balanceCents - feeCents, method: c.method, reasons,
    earningIds: c.earnings.map((e) => e.id), clawbackIds: c.clawbacks.map((x) => x.id),
  };
}

// A reward taken as credit, with the rule's credit bonus (the owner can set
// credit to be worth more than cash). Same rounding as the database's
// private.referral_add_credit: half a cent rounds away from zero.
export function creditWithBonus(amountCents: number, bonusPercent: number | null | undefined): number {
  return amountCents + Math.round((amountCents * (bonusPercent ?? 0)) / 100);
}

// The month a run belongs to: the 1st of `now`'s month, in UTC, as
// "YYYY-MM-01" (the database's run_month).
export function runMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// The month a statement covers: the calendar month before the run month,
// as [from, to) in UTC.
export function statementPeriod(month: string): { from: Date; to: Date } {
  const [y, m] = month.split("-").map(Number);
  return { from: new Date(Date.UTC(y, m - 2, 1)), to: new Date(Date.UTC(y, m - 1, 1)) };
}

// The 1099-NEC threshold the accountant files at (IRS: $600 through 2025,
// $2,000 for payments made in 2026, per the owner's note). The database's
// public.payout_tax_year_report uses the same numbers.
export function threshold1099Cents(year: number): number {
  return year >= 2026 ? 200_000 : 60_000;
}
