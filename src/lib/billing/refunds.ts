// Refunds: only ever started by a person with refunds.issue (admins and
// superadmins), never automatically (flow 2, step 9; Build spec testing
// item 7). The caller checked the permission. Stripe then sends
// refund.created / refund.updated and the webhook records the refund as a
// new row in public.payments (payments are never edited).
import "server-only";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";

export async function issueRefund(
  deps: BillingDeps,
  input: { paymentId: string; amountCents: number | null; reason: string; requestedBy: string },
): Promise<string> {
  const payment = await deps.store.payment(input.paymentId);
  if (!payment || payment.kind !== "payment" || payment.status !== "succeeded" || !payment.stripe_payment_intent_id) {
    throw new BillingError("notFound");
  }
  const amount = input.amountCents;
  if (amount !== null && (!Number.isInteger(amount) || amount < 1 || amount > payment.amount_cents)) throw new BillingError("badInput");
  const refund = await deps.stripe.refunds.create(
    {
      payment_intent: payment.stripe_payment_intent_id,
      ...(amount !== null ? { amount } : {}),
      reason: "requested_by_customer",
      metadata: { requested_by: input.requestedBy, payment_id: payment.id },
    },
    // A double click within the same minute asks Stripe once.
    { idempotencyKey: `refund-${payment.id}-${amount ?? "full"}-${Math.floor(deps.now().getTime() / 60_000)}` },
  );
  // Who asked, in the audit log (the reason is the team's own words, kept
  // in the summary because it explains the money movement).
  await deps.store.audit("billing.refund_requested", payment.org_id, "payments", payment.id,
    `Refund requested: ${input.reason.slice(0, 200)}`, { amount_cents: amount ?? payment.amount_cents, stripe_refund: refund.id, requested_by: input.requestedBy });
  return refund.id;
}
