// Refunds: started by a person with refunds.issue (admins and superadmins;
// flow 2, step 9; Build spec testing item 7), and by the customer's own
// cancellation of an order before work starts (legal answer A2). The caller checked the permission. Stripe then sends
// refund.created / refund.updated and the webhook records the refund as a
// new row in public.payments (payments are never edited).
import "server-only";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";

export async function issueRefund(
  deps: BillingDeps,
  input: { paymentId: string; amountCents: number | null; reason: string; requestedBy: string;
    // For a refund that is tried again until it worked: a name that belongs to
    // this one refund. Stripe is asked first whether it was made already.
    once?: string },
): Promise<string> {
  const payment = await deps.store.payment(input.paymentId);
  if (!payment || payment.kind !== "payment" || payment.status !== "succeeded" || !payment.stripe_payment_intent_id) {
    throw new BillingError("notFound");
  }
  const amount = input.amountCents;
  if (amount !== null && (!Number.isInteger(amount) || amount < 1 || amount > payment.amount_cents)) throw new BillingError("badInput");
  if (input.once) {
    const made = await deps.stripe.refunds.list({ payment_intent: payment.stripe_payment_intent_id, limit: 100 });
    const same = made.data.find((r) => r.metadata?.once === input.once);
    if (same) return same.id;
  }
  const refund = await deps.stripe.refunds.create(
    {
      payment_intent: payment.stripe_payment_intent_id,
      ...(amount !== null ? { amount } : {}),
      reason: "requested_by_customer",
      metadata: { requested_by: input.requestedBy, payment_id: payment.id, ...(input.once ? { once: input.once } : {}) },
    },
    // A double click within the same minute asks Stripe once.
    { idempotencyKey: input.once ? `${input.once}-${payment.id}` : `refund-${payment.id}-${amount ?? "full"}-${Math.floor(deps.now().getTime() / 60_000)}` },
  );
  // Who asked, in the audit log (the reason is the team's own words, kept
  // in the summary because it explains the money movement).
  await deps.store.audit("billing.refund_requested", payment.org_id, "payments", payment.id,
    `Refund requested: ${input.reason.slice(0, 200)}`, { amount_cents: amount ?? payment.amount_cents, stripe_refund: refund.id, requested_by: input.requestedBy });
  return refund.id;
}
