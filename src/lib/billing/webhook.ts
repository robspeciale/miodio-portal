// What the portal does with each Stripe event (Build spec, "Integrations",
// Stripe row): checkout completed and expired; invoice finalized, paid,
// failed; payment succeeded, processing, failed; refund; dispute;
// subscription created, updated, cancelled; plus saved payment methods.
//
// The route (src/app/api/webhooks/stripe/route.ts) has ALREADY checked the
// signature and claimed the event id once in private.stripe_events before
// calling handleStripeEvent. Each handler is also safe to run twice, so a
// retried event never doubles anything.
//
// Rules that matter here:
//   * a failed care plan renewal alerts the Owner and sets the banner flag;
//     after Stripe's last retry the plan is marked past_due and the manager
//     gets a task. Nothing is ever switched off automatically.
//   * refunds are only recorded here, never started (refunds.ts).
import "server-only";
import type Stripe from "stripe";
import { planMoved } from "../care-plans/life";
import { errorCode, type BillingDeps } from "./deps";
import { mirrorInvoice } from "./invoices";
import { adjustDraftRenewal, mirrorSubscription, syncCustomerPlans, syncPlanMethod } from "./subscriptions";
import { mirrorPaymentMethod } from "./payment-methods";
import { completeClarityCheckout, expireClarityCheckout, failClarityCheckout } from "./checkout";
import { SESSION_ORDER_KIND, sessionOrderCheckout } from "@/lib/session-orders/pay";
import type { PaymentRow } from "./store";

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);

// The events this file handles; everything else is answered 200 and ignored.
export const HANDLED_EVENTS = [
  "checkout.session.completed", "checkout.session.expired",
  // Bank (ACH) payments clear days later (proposals and Strategy Sessions).
  "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "invoice.finalized", "invoice.paid", "invoice.payment_failed", "invoice.voided", "invoice.marked_uncollectible", "invoice.updated",
  "payment_intent.succeeded", "payment_intent.processing", "payment_intent.payment_failed",
  "refund.created", "refund.updated",
  "charge.dispute.created", "charge.dispute.closed",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "payment_method.attached", "payment_method.detached",
  // Bank or card for care plans (subscriptions.ts): the company's default way
  // to pay changed, and a renewal draft to check before it is charged.
  "customer.updated", "invoice.created",
] as const;

export async function handleStripeEvent(deps: BillingDeps, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.expired":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed": {
      const session = event.data.object;
      // A proposal link payment: its own records (src/lib/agreements/proposal-pay.ts).
      if (session.metadata?.kind === "proposal_payment") {
        await deps.proposals?.checkout(session, event.type);
        return;
      }
      // A Strategy Session paid by bank, before a time is picked.
      if (session.metadata?.kind === SESSION_ORDER_KIND) return sessionOrderCheckout(deps, session, event.type, event.id);
      if (event.type === "checkout.session.expired") return expireClarityCheckout(deps, session);
      if (event.type === "checkout.session.async_payment_failed") return failClarityCheckout(deps, session);
      // Completed, or its bank payment arrived (does nothing while it is unpaid).
      return completeClarityCheckout(deps, session, event.id);
    }

    case "invoice.finalized":
    case "invoice.voided":
    case "invoice.marked_uncollectible":
    case "invoice.updated":
      await mirrorInvoice(deps, event.data.object);
      return;
    case "invoice.paid":
      return invoicePaid(deps, event.data.object);
    case "invoice.payment_failed":
      return invoiceFailed(deps, event.data.object);

    case "payment_intent.succeeded":
    case "payment_intent.processing":
    case "payment_intent.payment_failed":
      return paymentIntent(deps, event.data.object, event.id);

    case "refund.created":
    case "refund.updated":
      return refund(deps, event.data.object, event.id);

    case "charge.dispute.created":
    case "charge.dispute.closed":
      return dispute(deps, event.data.object, event.id);

    case "customer.subscription.created":
    case "customer.subscription.updated":
      // Copy it, then keep it on its bank or card price.
      await mirrorSubscription(deps, event.data.object);
      await syncPlanMethod(deps, event.data.object);
      await planMoved(deps, event.data.object); // "Your care plan is active", once
      return;
    case "customer.subscription.deleted":
      return mirrorSubscription(deps, event.data.object);
    case "customer.updated":
      await syncCustomerPlans(deps, event.data.object.id);
      return;
    case "invoice.created":
      await adjustDraftRenewal(deps, event.data.object);
      return;

    case "payment_method.attached":
      return mirrorPaymentMethod(deps, event.data.object);
    case "payment_method.detached":
      return deps.store.deletePaymentMethod(event.data.object.id);

    default:
      return;
  }
}

// An invoice was paid: copy it; a care plan renewal clears the banner; a
// paid deposit turns a lead company into a client (flow 2, part B, step 4).
async function invoicePaid(deps: BillingDeps, inv: Stripe.Invoice): Promise<void> {
  const invoiceId = await mirrorInvoice(deps, inv);
  if (!invoiceId) return;
  const row = await deps.store.invoice(invoiceId);
  const sub = idOf(inv.parent?.subscription_details?.subscription ?? null);
  // A plan paid by bank: Stripe's authorization, kept with what they ticked.
  const plan = sub && deps.saveMandate ? await deps.store.subscriptionByStripeId(sub) : null;
  if (plan?.pay_method === "ach" && inv.id) {
    const paid = await deps.stripe.invoicePayments.list({ invoice: inv.id, status: "paid", limit: 1 });
    const intent = idOf(paid.data[0]?.payment.payment_intent ?? null);
    if (intent) await deps.saveMandate!("care_plan", plan.id, intent);
  }
  if (sub) await deps.store.updateSubscription(sub, { payment_failed_at: null, retries_exhausted_at: null });
  if (row?.kind === "deposit" && row.org_id) await deps.store.markOrgClient(row.org_id);
  // Referral rewards for this payment, line by line (flow 8, step 5). A
  // failure here fails the event, so Stripe delivers it again (safe: a line
  // that already earned is skipped).
  await deps.referrals?.invoicePaid(invoiceId);
}

// A payment of an invoice failed. For a care plan: banner + Owner alert;
// after the last automatic retry (Stripe plans no further attempt):
// past_due + a task for the manager. Nothing is switched off.
async function invoiceFailed(deps: BillingDeps, inv: Stripe.Invoice): Promise<void> {
  const invoiceId = await mirrorInvoice(deps, inv);
  const sub = idOf(inv.parent?.subscription_details?.subscription ?? null);
  if (!invoiceId || !sub) return;
  const row = await deps.store.subscriptionByStripeId(sub);
  if (!row) return;
  const now = deps.now().toISOString();
  const lastRetry = inv.next_payment_attempt === null;
  await deps.store.updateSubscription(sub, {
    payment_failed_at: row.payment_failed_at ?? now,
    ...(lastRetry ? { status: "past_due", retries_exhausted_at: now } : {}),
  });
  // The Owner hears about the first failure (later retries show the banner).
  if (!row.payment_failed_at) deps.alert({ type: "billingPaymentFailed", orgId: row.org_id });
  if (lastRetry && !row.retries_exhausted_at) deps.alert({ type: "billingPlanPastDue", orgId: row.org_id });
}

// Which invoice a payment belongs to (in this API version a payment no
// longer names its invoice; Stripe's invoice payments list does).
async function invoiceOfPayment(deps: BillingDeps, paymentIntentId: string): Promise<string | null> {
  const list = await deps.stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: paymentIntentId }, limit: 1 });
  const stripeInvoice = idOf(list.data[0]?.invoice as string | { id: string } | undefined);
  if (!stripeInvoice) return null;
  const existing = await deps.store.invoiceByStripeId(stripeInvoice);
  if (existing?.id) return existing.id;
  return mirrorInvoice(deps, await deps.stripe.invoices.retrieve(stripeInvoice));
}

const METHODS: PaymentRow["method"][] = ["card", "us_bank_account"];
const methodOf = (type: string | null | undefined): PaymentRow["method"] =>
  METHODS.includes(type as PaymentRow["method"]) ? (type as PaymentRow["method"]) : "other";

// A payment attempt moved: succeeded, on its way (a bank transfer), or failed.
async function paymentIntent(deps: BillingDeps, pi: Stripe.PaymentIntent, eventId: string): Promise<void> {
  // A proposal link payment is recorded by its own steps (proposal-paid.ts).
  // So is a Strategy Session paid by bank (src/lib/session-orders/pay.ts).
  // Only Stripe's ids of a bank payment are kept here (bank-consent.ts).
  const ownId = pi.metadata?.kind === "proposal_payment" ? pi.metadata.payment_id : pi.metadata?.kind === SESSION_ORDER_KIND ? pi.metadata.order_id : null;
  if (ownId) {
    if (pi.status === "succeeded" || pi.status === "processing") {
      await deps.saveMandate?.(pi.metadata.kind === SESSION_ORDER_KIND ? "session_order" : "proposal_payment", ownId, pi.id);
    }
    return;
  }
  const invoiceId = await invoiceOfPayment(deps, pi.id);
  const invoice = invoiceId ? await deps.store.invoice(invoiceId) : null;
  const customer = idOf(pi.customer);
  const orgId = invoice?.org_id ?? (customer ? (await deps.store.orgByCustomer(customer))?.id ?? null : null);
  // Not ours (no invoice, no known company), or a Checkout payment whose
  // invoice is not made yet: checkout.session.completed records that one.
  if (!invoiceId && !orgId) return;

  const status: PaymentRow["status"] =
    pi.status === "succeeded" ? "succeeded" : pi.status === "processing" ? "processing" : "failed";
  if (status === "succeeded" && (await deps.store.hasPayment(pi.id, "payment", "succeeded"))) return;

  // Fee and the way it was paid, from the charge (succeeded payments).
  let method = methodOf(pi.payment_method_types?.length === 1 ? pi.payment_method_types[0] : null); // the only way offered, if just one
  let fee: number | null = null;
  let chargeId: string | null = idOf(pi.latest_charge);
  if (status === "succeeded" && chargeId) {
    const full = await deps.stripe.paymentIntents.retrieve(pi.id, { expand: ["latest_charge.balance_transaction"] });
    const charge = typeof full.latest_charge === "object" ? full.latest_charge : null;
    method = methodOf(charge?.payment_method_details?.type);
    const bt = charge?.balance_transaction;
    fee = bt && typeof bt === "object" ? bt.fee : null;
    chargeId = charge?.id ?? chargeId;
  } else if (status === "failed") {
    method = methodOf(pi.last_payment_error?.payment_method?.type ?? method);
  }

  await deps.store.insertPayment({
    org_id: orgId, invoice_id: invoiceId, kind: "payment", status, method,
    amount_cents: status === "succeeded" ? pi.amount_received : pi.amount, fee_cents: fee,
    // Stripe's decline code only (e.g. "insufficient_funds"), never its
    // sentence, which can repeat what the bank said about the person.
    failure_reason: status === "failed" ? (pi.last_payment_error?.decline_code ?? pi.last_payment_error?.code ?? "failed").slice(0, 100) : null,
    note: null, stripe_payment_intent_id: pi.id, stripe_charge_id: chargeId, stripe_refund_id: null, stripe_dispute_id: null,
    stripe_event_id: eventId, recorded_by: null,
  });
  // "On its way" while a bank transfer clears.
  if (invoiceId) await deps.store.setInvoiceProcessing(invoiceId, status === "processing");
  if (invoiceId && status !== "failed") await deps.saveMandate?.("invoice", invoiceId, pi.id);
}

// A refund was created or changed (only ever started by a person).
async function refund(deps: BillingDeps, r: Stripe.Refund, eventId: string): Promise<void> {
  const pi = idOf(r.payment_intent);
  const original = pi ? await deps.store.paymentByIntent(pi) : null;
  if (!original) return;
  const status: PaymentRow["status"] = r.status === "succeeded" ? "succeeded" : r.status === "failed" || r.status === "canceled" ? "failed" : "pending";
  await deps.store.insertPayment({
    org_id: original.org_id, invoice_id: original.invoice_id, kind: "refund", status, method: original.method,
    amount_cents: r.amount, fee_cents: null, failure_reason: r.failure_reason ?? null, note: null,
    stripe_payment_intent_id: pi, stripe_charge_id: idOf(r.charge), stripe_refund_id: r.id, stripe_dispute_id: null,
    stripe_event_id: eventId, recorded_by: null,
  });
  // A refund in full takes back the invoice's referral rewards (flow 8, step 12).
  if (status === "succeeded" && original.invoice_id) await deps.referrals?.refunded(original.invoice_id);
}

// The client's bank disputed a payment (opened, then won or lost).
async function dispute(deps: BillingDeps, d: Stripe.Dispute, eventId: string): Promise<void> {
  const pi = idOf(d.payment_intent);
  const original = pi ? await deps.store.paymentByIntent(pi) : null;
  if (!original) return;
  const seen = pi ? await deps.store.hasPayment(pi, "dispute", "open") || await deps.store.hasPayment(pi, "dispute", "lost") : false;
  const status: PaymentRow["status"] = d.status === "won" ? "won" : d.status === "lost" ? "lost" : "open";
  await deps.store.insertPayment({
    org_id: original.org_id, invoice_id: original.invoice_id, kind: "dispute", status, method: original.method,
    amount_cents: d.amount, fee_cents: null, failure_reason: d.reason?.slice(0, 100) ?? null, note: null,
    stripe_payment_intent_id: pi, stripe_charge_id: idOf(d.charge), stripe_refund_id: null, stripe_dispute_id: d.id,
    stripe_event_id: eventId, recorded_by: null,
  });
  // Said once, when the bank takes the money back.
  if (!seen && status !== "won" && original.org_id) {
    deps.alert({ type: "billingPaymentReturned", orgId: original.org_id, invoiceId: original.invoice_id });
    if (original.invoice_id) await deps.tellBuyer?.(original.invoice_id, d.id);
  }
  // A lost dispute takes back the invoice's referral rewards too.
  if (status === "lost" && original.invoice_id) await deps.referrals?.disputeLost(original.invoice_id);
}

// ---------------------------------------------------------------------
// One delivery, start to finish (the route calls this)
// ---------------------------------------------------------------------
// Steps (Build spec, "Webhook rules"):
//   1. Verify Stripe's signature over the RAW body BEFORE reading it
//      (Stripe-Signature header, STRIPE_WEBHOOK_SECRET). Bad: 400.
//   2. Claim the event id in private.stripe_events: a repeat that was
//      already processed answers 200 and changes nothing.
//   3. Handle it, then mark it processed. A failure answers 500 with a
//      short code, so Stripe delivers it again later (and the claim lets
//      that retry in).
// Answer: an HTTP status and a small JSON body.
export async function processWebhook(
  raw: string, signature: string | null, secret: string | undefined, deps: BillingDeps,
): Promise<{ status: number; body: { ok: boolean; error?: string; duplicate?: boolean } }> {
  if (!secret || !signature) return { status: 400, body: { ok: false, error: "bad_signature" } };
  let event: Stripe.Event;
  try {
    event = deps.stripe.webhooks.constructEvent(raw, signature, secret);
  } catch {
    return { status: 400, body: { ok: false, error: "bad_signature" } };
  }
  if (!(HANDLED_EVENTS as readonly string[]).includes(event.type)) return { status: 200, body: { ok: true } };

  const claim = await deps.store.claimEvent(event.id, event.type);
  if (claim === "duplicate") return { status: 200, body: { ok: true, duplicate: true } };
  if (claim === "busy") return { status: 409, body: { ok: false, error: "busy" } };
  try {
    await handleStripeEvent(deps, event);
    await deps.store.finishEvent(event.id, null);
    return { status: 200, body: { ok: true } };
  } catch (error) {
    const code = errorCode(error);
    console.error("stripe webhook failed", event.type, code);
    await deps.store.finishEvent(event.id, code).catch(() => undefined);
    return { status: 500, body: { ok: false, error: "server_error" } };
  }
}
