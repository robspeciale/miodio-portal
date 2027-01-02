// A Strategy Session paid by bank (ACH), before a time is picked (Rob,
// 2027-01-02): no time is held while the payment clears, so nobody's slot is
// blocked for days.
//   1. startBankCheckout()     Stripe's page, for a bank account only
//   2. sessionOrderCheckout()  what Stripe says about it: on its way, paid
//      (the paid record, and the email with the link to book), or failed
//   3. finishBooking()         they picked a time: confirmed right away
//   4. remindUnbooked()        paid for 3 days and still no time: one reminder,
//      and the team is told
// By card the time is picked first: billing/checkout.ts.
// Tests: tests/session-orders.test.ts.
import "server-only";
import type Stripe from "stripe";
import { checkoutStatusOf } from "../agreements/proposal-pay";
import { confirmPaid, creditSession, recordSessionPayment } from "../billing/checkout";
import { BillingError, errorCode, type BillingDeps } from "../billing/deps";
import { checkoutTax } from "../billing/tax";
import { clearingEmail, failedEmail, linkEmail } from "./emails";
import { paidLines, type SessionOrder } from "./order";
import { miodioLook, sendPrep, sessionLineItem } from "./shared";
import { signSession } from "./sign";
import { orderUrl, type SessionOrderStore } from "./store";

export const SESSION_ORDER_KIND = "session_order";
export const REMIND_AFTER_MS = 3 * 24 * 60 * 60_000;

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);
const storeOf = (deps: BillingDeps): SessionOrderStore => {
  if (!deps.sessionOrders) throw new BillingError("notConfigured");
  return deps.sessionOrders;
};

// Their earlier bank page, before they pay another way. False: that one was
// paid after all (now recorded), so they must not pay again.
export async function closeBankCheckout(deps: BillingDeps, order: SessionOrder): Promise<boolean> {
  if (!order.stripe_checkout_session_id) return true;
  const session = await deps.stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id, { expand: ["payment_intent"] });
  if (session.status === "open") await deps.stripe.checkout.sessions.expire(session.id); // refused by Stripe when it was just paid
  const status = checkoutStatusOf(session);
  if (status !== "processing" && status !== "paid") return true;
  await sessionOrderCheckout(deps, session, "checkout.session.completed", null);
  return false;
}

// Returns Stripe's payment page. The order already has its lines, name and email.
export async function startBankCheckout(deps: BillingDeps, order: SessionOrder, origin: string): Promise<string> {
  const orders = storeOf(deps);
  if (!order.lines?.length || !order.email) throw new BillingError("notPayable");
  const orgId = await orders.company(order.id); // the paid record needs to be someone's
  const [settings, org] = await Promise.all([deps.store.settings(), deps.store.org(orgId)]);
  const metadata = { kind: SESSION_ORDER_KIND, order_id: order.id, org_id: orgId };
  const session = await deps.stripe.checkout.sessions.create({
    mode: "payment",
    allowed_payment_method_types: ["us_bank_account"],
    // They sign in to their bank. Typed account numbers would add days, while
    // Stripe checks them with tiny test deposits.
    payment_method_options: { us_bank_account: { verification_method: "instant" } },
    managed_payments: { enabled: false }, // we pick the payment method ourselves (see billing/checkout.ts)
    line_items: [sessionLineItem(order)],
    metadata,
    payment_intent_data: { receipt_email: order.email, metadata },
    ...(org?.stripe_customer_id ? { customer: org.stripe_customer_id } : { customer_email: order.email, customer_creation: "always" as const }),
    success_url: `${orderUrl(order.code)}?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: orderUrl(order.code),
    branding_settings: miodioLook(origin),
    ...checkoutTax(settings.salesTaxEnabled),
    // Two clicks, or two tabs, get the same payment page: never two payments.
  }, { idempotencyKey: `miodio-session-${order.id}-${order.stripe_checkout_session_id ?? "first"}` });
  if (!session.url || !(await orders.update(order.id, ["open"], { stripe_checkout_session_id: session.id, bank_failed_at: null }))) {
    throw new BillingError("stripe");
  }
  return session.url;
}

// What Stripe says about a bank payment. Safe to run more than once.
export async function sessionOrderCheckout(deps: BillingDeps, session: Stripe.Checkout.Session, event: string, eventId: string | null): Promise<void> {
  const orders = deps.sessionOrders;
  const order = orders && session.metadata?.order_id ? await orders.byId(session.metadata.order_id) : null;
  if (!orders || !order) return; // not one of ours
  const status = checkoutStatusOf(session, event);

  if (status === "processing") {
    if (await orders.update(order.id, ["open"], { status: "clearing", method: "bank" })) await deps.email(clearingEmail(order, session.id));
    return;
  }
  if (status === "failed") {
    if (order.stripe_checkout_session_id !== session.id) return; // an older try
    if (await orders.update(order.id, ["open", "clearing"], { status: "open", bank_failed_at: deps.now().toISOString() })) {
      await deps.email(failedEmail(order, session.id));
    }
    return;
  }
  if (status !== "paid") return; // closed without paying: their page is still there

  // The portal's paid record, the referral reward and the payment itself.
  const orgId = await orders.company(order.id);
  const invoiceId = await orders.paid(order.id, paidLines(order.lines ?? [], session.amount_total ?? 0));
  await deps.referrals?.invoicePaid(invoiceId);
  await recordSessionPayment(deps, session, orgId, invoiceId, eventId);
  const customer = idOf(session.customer);
  if (customer) await deps.store.setOrgCustomer(orgId, customer);
  if (!order.link_sent_at) {
    await deps.email(linkEmail(order));
    await orders.update(order.id, ["paid", "booked"], { link_sent_at: deps.now().toISOString() });
    await signSession(deps, order.id, true);
  }
}

// They picked a time for a session they paid for by bank.
export async function finishBooking(deps: BillingDeps, order: SessionOrder, bookingId: string): Promise<void> {
  const booking = await deps.store.booking(bookingId);
  if (!booking) throw new BillingError("notFound");
  await confirmPaid(deps, booking); // tried again by the hold job when the calendar is away
  await creditSession(deps, booking, await storeOf(deps).paid(order.id, [])); // the record it already has
  await sendPrep(deps, order, booking);
}

// Part of the 5-minute job. Each purchase gets one reminder, whatever happens.
export async function remindUnbooked(deps: BillingDeps): Promise<number> {
  const orders = deps.sessionOrders;
  if (!orders) return 0;
  let reminded = 0;
  for (const order of await orders.unbooked(new Date(deps.now().getTime() - REMIND_AFTER_MS))) {
    try {
      if (!(await orders.update(order.id, ["paid"], { reminded_at: deps.now().toISOString() })) || await orders.refunded(order.id)) continue;
      deps.alert({ type: "sessionUnbooked", orgId: order.org_id });
      await deps.email(linkEmail(order, true));
      reminded++;
    } catch (error) {
      console.error("session reminder failed", errorCode(error)); // one must not stop the others
    }
  }
  return reminded;
}
