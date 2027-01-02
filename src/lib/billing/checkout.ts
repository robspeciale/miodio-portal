// Buying a Clarity Session online: the payment confirms the time
// (Build spec, flow 2, part A).
//
//   1. The visitor picked a time; the Cal.com webhook saved the booking as
//      "held" (src/app/api/webhooks/calcom/route.ts).
//      Today that happens on its own page, /strategy-session/<code>
//      (src/lib/session-orders), which also sells it by bank transfer: that is
//      paid first and booked later, so it never holds a time.
//   2. startClarityCheckout() makes a Stripe Checkout Session in payment
//      mode, by card (it settles at once); the booking id in metadata,
//      expiring 30 minutes ahead (24 hours for an on-site session the team
//      approved; one picked in the website chat is paid right away, so it
//      also gets 30 minutes).
//      The hold ends at the same time. No Stripe invoice is made (Rob,
//      2026-12-14: no Stripe invoice fees); Stripe emails its receipt.
//   3. Stripe sends checkout.session.completed (paid): completeClarityCheckout()
//      confirms the booking in Cal.com (retried; the host is alerted if it
//      still fails, since the visitor has paid), records the portal's own
//      paid record (from the Checkout's lines), the payment, the referral
//      reward and a Clarity Session credit that ends 30 days after the
//      session.
//      (Bank payments for a held time, offered until 2027-01-02, may still be
//      on their way:) one completes the page unpaid: the time stays held, past the
//      end of the hold, until checkout.session.async_payment_succeeded (step 3
//      runs then) or _failed (failClarityCheckout lets the time go). Up to 4
//      business days: docs.stripe.com/payments/ach-direct-debit#timing.
//   4. Stripe sends checkout.session.expired, or the hold job finds a hold
//      past its end: releaseHold() declines it in Cal.com, marks it
//      "released" and emails the visitor a link to pick a time again. The
//      job first checks in Stripe that the session is not complete.
//   5. An on-site session can only be paid after a person with crm.manage
//      approved it (approveOnsite below), optionally with the travel line.
// The portal never refunds by itself.
import "server-only";
import { currentPriceCents } from "@/lib/billing/founding";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError, errorCode } from "./deps";
import { priceFor } from "./offers";
import { checkoutTax } from "./tax";
import { mirrorInvoice } from "./invoices";
import { confirmWithRetry } from "./calcom-api";
import { checkoutStatusOf } from "@/lib/agreements/proposal-pay";
import { bankFailedEmail, onsiteLinkEmail, releasedEmail } from "./emails";
import { paidLines } from "@/lib/session-orders/order";
import { miodioLook, sendPrep, sessionLineItem } from "@/lib/session-orders/shared";
import { signSession } from "../session-orders/sign";
import { orderUrl } from "@/lib/session-orders/store";
import type { BookingPaidLine, BookingRow } from "./store";

// Stripe accepts expires_at from 30 minutes to 24 hours after creation.
// A minute of margin keeps the request inside that window even if it takes
// a moment to reach Stripe.
export const REMOTE_HOLD_MS = 30 * 60_000 + 60_000;
export const ONSITE_HOLD_MS = 24 * 60 * 60_000 - 60_000;

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);

// The link a visitor follows to pay (it makes or reuses the Checkout Session).
export const payLink = (origin: string, bookingId: string) => `${origin}/api/billing/clarity-checkout?booking=${bookingId}`;

// Makes (or reuses) the Checkout Session of a held Clarity Session and
// returns Stripe's payment page address.
export async function startClarityCheckout(deps: BillingDeps, bookingId: string, origin: string): Promise<string> {
  const { stripe, store } = deps;
  const booking = await store.booking(bookingId);
  if (!booking || (booking.booking_type !== "clarity_remote" && booking.booking_type !== "clarity_onsite")) {
    throw new BillingError("notFound");
  }
  if (booking.status !== "held" || booking.paid_at) throw new BillingError("notPayable");
  const onsite = booking.booking_type === "clarity_onsite";
  // An on-site request cannot be paid before it is approved.
  if (onsite && !booking.approved_at) throw new BillingError("notPayable");

  // A session made before and still open: send the visitor back to it.
  if (booking.stripe_checkout_session_id) {
    const existing = await stripe.checkout.sessions.retrieve(booking.stripe_checkout_session_id);
    if (existing.status === "open" && existing.url) return existing.url;
    if (existing.status === "complete") throw new BillingError("notPayable");
    // Expired: make a fresh one below (only while the hold still stands).
    if (booking.hold_expires_at && new Date(booking.hold_expires_at) <= deps.now()) throw new BillingError("notPayable");
  }

  // Bought on its own page: the price they saw there. Otherwise the catalog's.
  const order = await deps.sessionOrders?.ofBooking(booking.id) ?? null;
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = order?.lines ? [sessionLineItem(order)] : [];
  if (!lineItems.length) {
    const offer = await store.offerByKey(booking.booking_type);
    if (!offer) throw new BillingError("noPrice");
    lineItems.push({ price: await priceFor(deps, offer.id), quantity: 1 });
    if (onsite && booking.travel_included) {
      const travel = await store.offerByKey("onsite_travel");
      if (!travel) throw new BillingError("noPrice");
      lineItems.push({ price: await priceFor(deps, travel.id), quantity: 1 });
    }
  }

  const settings = await store.settings();
  const org = booking.org_id ? await store.org(booking.org_id) : null;
  const expires = new Date(deps.now().getTime() + (onsite && booking.cal_event_type_id !== "portal" ? ONSITE_HOLD_MS : REMOTE_HOLD_MS));
  const meta = { booking_id: booking.id, kind: "clarity_session", ...(booking.org_id ? { org_id: booking.org_id } : {}) };

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    allowed_payment_method_types: ["card"],
    // We pick the payment method ourselves (above). Stripe refuses that while
    // its Managed Payments is on, which is the default for our account, so
    // it is switched off for this page (same as proposal-pay.ts).
    managed_payments: { enabled: false },
    // Stripe's Link wallet comes along with cards and adds its own Bank and
    // Klarna to the page, so Link is hidden (as in proposal-pay.ts).
    wallet_options: { link: { display: "never" } },
    line_items: lineItems,
    expires_at: Math.floor(expires.getTime() / 1000),
    metadata: meta,
    // Stripe's receipt goes here once paid (live mode).
    payment_intent_data: { receipt_email: booking.attendee_email, metadata: meta },
    // The company's Stripe customer when it has one; otherwise Stripe makes
    // one from the visitor's email (linked to the company later).
    ...(org?.stripe_customer_id
      ? { customer: org.stripe_customer_id }
      : { customer_email: booking.attendee_email, customer_creation: "always" as const }),
    success_url: order ? `${orderUrl(order.code)}?paid={CHECKOUT_SESSION_ID}` : `${origin}/pay/done`,
    cancel_url: order ? orderUrl(order.code) : `${origin}/pay/cancelled`,
    ...(order ? { branding_settings: miodioLook(origin) } : {}),
    ...checkoutTax(settings.salesTaxEnabled),
  });
  await store.updateBooking(booking.id, { stripe_checkout_session_id: session.id, hold_expires_at: expires.toISOString() });
  if (!session.url) throw new BillingError("stripe");
  return session.url;
}

// Confirms a paid booking (in Cal.com, or on our own calendar: deps.ts). On failure the booking stays held
// but paid (paid_at), the hold job tries again, and the host is alerted.
export async function confirmPaid(deps: BillingDeps, booking: BookingRow): Promise<boolean> {
  if (booking.status === "confirmed") return true;
  if (booking.status !== "held") {
    // Paid, but the time was let go or cancelled meanwhile: a person must sort it out.
    deps.alert({ type: "billingConfirmFailed", bookingId: booking.id, orgId: booking.org_id });
    return false;
  }
  const result = await confirmWithRetry(deps.calcom, booking.cal_booking_uid);
  if (result.ok) {
    await deps.store.updateBooking(booking.id, { status: "confirmed" });
    // The session is confirmed: its host now hears that the brief is ready.
    if (booking.org_id) deps.alert({ type: "leadBrief", orgId: booking.org_id });
    return true;
  }
  console.error("clarity confirm failed", result.code);
  deps.alert({ type: "billingConfirmFailed", bookingId: booking.id, orgId: booking.org_id });
  return false;
}

// checkout.session.completed with payment_status "paid", or a bank payment
// that arrived (checkout.session.async_payment_succeeded). Safe to run twice
// (the hold job may run it for a session whose webhook was late).
export async function completeClarityCheckout(deps: BillingDeps, session: Stripe.Checkout.Session, eventId: string | null): Promise<void> {
  const { store } = deps;
  if (session.payment_status !== "paid") return;
  const bookingId = session.metadata?.booking_id;
  const booking = bookingId ? await store.booking(bookingId) : null;
  if (!booking) return; // not one of ours

  if (!booking.paid_at) await store.updateBooking(booking.id, { paid_at: deps.now().toISOString() });
  await confirmPaid(deps, booking);

  // The paid record. A Checkout made before 2026-12-14 still had Stripe
  // make an invoice: copy that one. Otherwise the portal records its own,
  // from the Checkout's lines matched to their offers.
  const order = await deps.sessionOrders?.ofBooking(booking.id) ?? null;
  const stripeInvoiceId = idOf(session.invoice);
  let invoiceId: string | null;
  if (stripeInvoiceId) {
    invoiceId = await mirrorInvoice(deps, await deps.stripe.invoices.retrieve(stripeInvoiceId), { bookingId: booking.id });
  } else {
    const lines: BookingPaidLine[] = order?.lines ? paidLines(order.lines, session.amount_total ?? 0) : [];
    const items = lines.length ? [] : (await deps.stripe.checkout.sessions.listLineItems(session.id, { limit: 20 })).data;
    for (const item of items) {
      const offer = item.price?.id ? await store.offerByPrice(item.price.id) : null;
      lines.push({
        offer_id: offer?.id ?? null, description: (item.description || offer?.name || "Strategy Session").slice(0, 500),
        amount_cents: item.amount_total, is_expense: offer?.offer_type === "expense",
      });
    }
    invoiceId = lines.length ? await store.recordBookingPaid(booking.id, lines) : null;
    // The referral reward (the invoice.paid webhook does this for Stripe
    // invoices). Safe to repeat: a line that already earned is skipped.
    if (invoiceId) await deps.referrals?.invoicePaid(invoiceId);
  }

  await recordSessionPayment(deps, session, booking.org_id, invoiceId, eventId);
  await creditSession(deps, booking, invoiceId);

  // Remember the Stripe customer Checkout used for this company.
  const customer = idOf(session.customer);
  if (booking.org_id && customer) await store.setOrgCustomer(booking.org_id, customer);

  // Bought on its own page: that page now says it is booked, and they get the
  // preparation page by email (once: only the first time the purchase moves on).
  if (order && await deps.sessionOrders?.update(order.id, ["open"], { status: "booked", method: "card", paid_at: deps.now().toISOString() })) {
    await sendPrep(deps, order, booking);
    await signSession(deps, order.id, true);
  }
}

// The payment of a Strategy Session (once, whichever of the webhook or the hold job got here first).
export async function recordSessionPayment(
  deps: BillingDeps, session: Stripe.Checkout.Session, orgId: string | null, invoiceId: string | null, eventId: string | null,
): Promise<void> {
  const pi = idOf(session.payment_intent);
  if (!pi || !(invoiceId || orgId) || await deps.store.hasPayment(pi, "payment", "succeeded")) return;
  const paid = await deps.stripe.paymentIntents.retrieve(pi, { expand: ["latest_charge"] });
  const charge = typeof paid.latest_charge === "object" ? paid.latest_charge : null;
  await deps.store.insertPayment({
    org_id: orgId, invoice_id: invoiceId, kind: "payment", status: "succeeded",
    method: charge?.payment_method_details?.type === "us_bank_account" ? "us_bank_account" : "card",
    amount_cents: session.amount_total ?? 0, fee_cents: null, failure_reason: null, note: null,
    stripe_payment_intent_id: pi, stripe_charge_id: null, stripe_refund_id: null, stripe_dispute_id: null,
    stripe_event_id: eventId, recorded_by: null,
  });
}

// The Clarity Session credit: the session fee without travel, ending N
// days after the session (30 at launch). One per booking.
export async function creditSession(deps: BillingDeps, booking: BookingRow, invoiceId: string | null): Promise<void> {
  const { store } = deps;
  let creditCents = 0;
  if (invoiceId) {
    creditCents = (await store.invoiceItems(invoiceId)).filter((i) => !i.is_expense).reduce((s, i) => s + i.amount_cents, 0);
  } else {
    const offer = await store.offerByKey(booking.booking_type);
    creditCents = (offer && currentPriceCents(offer)) ?? 0;
  }
  if (creditCents > 0) {
    const { clarityCreditDays } = await store.settings();
    const ends = new Date(new Date(booking.starts_at).getTime() + clarityCreditDays * 86_400_000);
    await store.insertCredit({
      org_id: booking.org_id, booking_id: booking.id, kind: "clarity_session", amount_cents: creditCents, ends_at: ends.toISOString(),
    });
  }
}

// Ends an unpaid hold: declines it in Cal.com, marks it released and
// emails the visitor a link to pick a time again. `bankFailed`: they did pay,
// by bank, but the payment did not go through.
export async function releaseHold(deps: BillingDeps, booking: BookingRow, bankFailed = false): Promise<void> {
  if (booking.status !== "held" || booking.paid_at) return;
  const declined = await deps.calcom.decline(booking.cal_booking_uid,
    bankFailed ? "The bank payment did not go through." : "The time was not paid for before the hold ended.");
  if (!declined.ok) console.error("clarity decline failed", declined.code);
  await deps.store.updateBooking(booking.id, { status: "released" });
  const email = bankFailed ? bankFailedEmail : releasedEmail;
  const order = await deps.sessionOrders?.ofBooking(booking.id) ?? null;
  await deps.email(email(booking.attendee_email, booking.id, order ? orderUrl(order.code) : undefined)).catch((e) => console.error("release email failed", errorCode(e)));
}

// The visitor picks another time in the chat while a time is still held for
// them: lets the old one go, without the "your hold ended" email. False when it
// cannot be let go, because it was paid for after all.
export async function letGoOfHold(deps: BillingDeps, bookingId: string): Promise<boolean> {
  const booking = await deps.store.booking(bookingId);
  if (!booking || booking.status === "released" || booking.status === "cancelled") return true;
  if (booking.status !== "held" || booking.paid_at) return false;
  const sessionId = booking.stripe_checkout_session_id;
  if (sessionId) {
    const session = await deps.stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === "complete") {
      await completeClarityCheckout(deps, session, null);
      return false;
    }
    if (session.status === "open") {
      // First forget the session, so Stripe's "expired" message sends no email.
      await deps.store.updateBooking(booking.id, { stripe_checkout_session_id: null });
      try {
        await deps.stripe.checkout.sessions.expire(sessionId); // refused by Stripe when it was just paid
      } catch (error) {
        await deps.store.updateBooking(booking.id, { stripe_checkout_session_id: sessionId });
        throw error;
      }
    }
  }
  await deps.calcom.decline(booking.cal_booking_uid, "The visitor picked another time.");
  await deps.store.updateBooking(booking.id, { status: "released" });
  return true;
}

// checkout.session.expired: the visitor did not pay in time.
export const expireClarityCheckout = (deps: BillingDeps, session: Stripe.Checkout.Session) => endCheckout(deps, session, false);
// checkout.session.async_payment_failed: the bank payment did not go through.
export const failClarityCheckout = (deps: BillingDeps, session: Stripe.Checkout.Session) => endCheckout(deps, session, true);

async function endCheckout(deps: BillingDeps, session: Stripe.Checkout.Session, bankFailed: boolean): Promise<void> {
  const bookingId = session.metadata?.booking_id;
  const booking = bookingId ? await deps.store.booking(bookingId) : null;
  // Only the booking's current session ends it (an older one may expire later).
  if (!booking || booking.stripe_checkout_session_id !== session.id) return;
  await releaseHold(deps, booking, bankFailed);
}

// The hold job (every 5 minutes): every held booking past its end.
//   * paid but not confirmed yet: try confirming again;
//   * its Checkout Session completed (the webhook is late): complete it;
//   * paid by bank, still on its way: leave it held; failed: release it;
//   * otherwise: expire the session in Stripe so it can no longer be paid,
//     then release the hold.
export async function releaseExpiredHolds(deps: BillingDeps): Promise<{ released: number; confirmed: number }> {
  let released = 0, confirmed = 0;
  for (const booking of await deps.store.expiredHolds(deps.now())) {
    try {
      if (booking.paid_at) {
        if (await confirmPaid(deps, booking)) confirmed++;
        continue;
      }
      if (booking.stripe_checkout_session_id) {
        const session = await deps.stripe.checkout.sessions.retrieve(booking.stripe_checkout_session_id, { expand: ["payment_intent"] });
        if (session.status === "complete") {
          if (session.payment_status === "paid") {
            await completeClarityCheckout(deps, session, null);
            confirmed++;
          } else if (checkoutStatusOf(session) === "failed") {
            await releaseHold(deps, booking, true);
            released++;
          }
          continue; // a bank payment on its way: never release that time
        }
        if (session.status === "open") await deps.stripe.checkout.sessions.expire(session.id);
      }
      await releaseHold(deps, booking);
      released++;
    } catch (error) {
      // One booking's problem must not stop the others; the next run retries.
      console.error("hold job: booking failed", errorCode(error));
    }
  }
  return { released, confirmed };
}

// A person with crm.manage approves an on-site request (the caller checked
// it), optionally adding the travel line. The Checkout Session is made
// here, so the hold and the payment link both end 24 hours from now; the
// visitor gets the link by email and the approver sees it on screen.
export async function approveOnsite(
  deps: BillingDeps, bookingId: string, travel: boolean, approverId: string, origin: string,
): Promise<string> {
  const booking = await deps.store.booking(bookingId);
  if (!booking || booking.booking_type !== "clarity_onsite") throw new BillingError("notFound");
  if (booking.status !== "held" || booking.approved_at) throw new BillingError("notPayable");
  await deps.store.updateBooking(booking.id, {
    approved_at: deps.now().toISOString(), approved_by: approverId, travel_included: travel,
  });
  await startClarityCheckout(deps, booking.id, origin);
  const link = payLink(origin, booking.id);
  await deps.email(onsiteLinkEmail(booking.attendee_email, booking.id, link)).catch((e) => console.error("onsite email failed", errorCode(e)));
  return link;
}
