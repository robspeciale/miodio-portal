// Earning and reversing referral rewards, called from the Stripe webhook
// (src/lib/billing/webhook.ts) through BillingDeps.referrals:
//
//   rewardsForPaidInvoice  invoice.paid: works out the rewards line by line
//                          (rules.ts), writes them as "pending" until the
//                          hold ends (setting hold_days, 30), and emails the
//                          referrer that a reward was earned. The daily job
//                          (GET /api/jobs/referrals) later turns each one
//                          into credit.
//   rewardsAfterRefund     a refund succeeded: when the invoice's money was
//                          refunded in full, its rewards are reversed.
//   rewardsAfterDispute    a dispute was lost: the same.
//
// Safe to run twice: a line that already earned is skipped by the database.
import "server-only";
import type { AlertEvent } from "@/lib/alerts/dispatch";
import { computeRewards, fullyRefunded } from "./rules";
import type { ReferralStore } from "./store";

export type ReferralDeps = {
  store: ReferralStore;
  alert: (event: AlertEvent) => void;
};

const DAY_MS = 86_400_000;

export async function rewardsForPaidInvoice(deps: ReferralDeps, invoiceId: string): Promise<number> {
  const { store } = deps;
  const orgId = await store.invoiceOrg(invoiceId);
  if (!orgId) return 0;
  const referral = await store.referralForOrg(orgId);
  if (!referral) return 0;
  const [history, offers, prior, holdDays] = await Promise.all([
    store.paidInvoices(orgId), store.offers(), store.priorEarnings(referral.id), store.holdDays(),
  ]);
  const invoice = history.find((h) => h.id === invoiceId);
  if (!invoice) return 0;

  // A registered lead that paid is no longer just reserved.
  if (referral.status === "reserved") await store.activate(referral.id);

  const earned = computeRewards({ rule: referral.rule, invoiceId, history, offers, prior });
  const payableAt = new Date(new Date(invoice.paidAt).getTime() + holdDays * DAY_MS).toISOString();
  const added = await store.insertEarnings(earned.map((e) => ({
    ...e, referralId: referral.id, referrerId: referral.referrerId, orgId, invoiceId, ruleId: referral.rule.id, payableAt,
  })));
  // The referrer hears about it (no amount or client details in the alert).
  if (added > 0 && referral.referrerOrgId) deps.alert({ type: "referralRewardEarned", referrerOrgId: referral.referrerOrgId });
  // A partner has no company: the partner alert goes to them (stage 3).
  else if (added > 0) deps.alert({ type: "partnerRewardEarned", referrerId: referral.referrerId });
  return added;
}

export async function rewardsAfterRefund(deps: ReferralDeps, invoiceId: string): Promise<number> {
  const { paidCents, refundedCents } = await deps.store.refundState(invoiceId);
  if (!fullyRefunded(paidCents, refundedCents)) return 0;
  return (await deps.store.reverseInvoice(invoiceId, "refund")).reversed;
}

export async function rewardsAfterDispute(deps: ReferralDeps, invoiceId: string): Promise<number> {
  return (await deps.store.reverseInvoice(invoiceId, "dispute")).reversed;
}
