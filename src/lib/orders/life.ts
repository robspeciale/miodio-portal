// The life of a signed order: work starts, the ready notice, handing over, and
// the customer cancelling. The database decides every step and amount
// (20270102153000_order_life.sql). This file does what follows from it: the
// refund in Stripe, the emails, and the reminders about an unpaid rest.
// The outside world comes in through `deps`: tests/orders-life.test.ts.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { longDate } from "../agreements/proposal-docs";
import { alertAfter } from "../alerts/dispatch";
import { formatCents } from "../billing/money";
import { getStripe } from "../billing/config";
import { billingDeps } from "../billing/deps";
import { issueRefund } from "../billing/refunds";
import { sendEmail, type Email } from "../email/resend";
import { brandedEmail } from "../email/templates/brand";
import { BANK_NO_FEE, FINISHED_WORK, LEGAL_EMAIL } from "../legal/words";
import { adminLinkReader, openProposalLink } from "../agreements/proposal-issue";
import { sessionKeys } from "../agreements/proposal-server";
import { createAdminClient } from "../supabase/admin";
import { closeCheckoutPage } from "./signing";

// What private.order_life() answers. Amounts are in cents, days are "2027-01-15".
export type OrderLife = {
  // null: it can't be cancelled here. clearing: not while a payment is on its way.
  cancel: "before" | "after" | "clearing" | null;
  paid: number; fee: number | null; refund: number | null; remaining: number; dueIfCancelled: string;
  startedAt: string | null; readyAt: string | null; previewUrl: string | null; reportBy: string | null; handedOverAt: string | null;
  cancelledAt: string | null; dueOn: string | null; lateOn: string | null;
};
// ... and after the customer cancelled.
export type CancelAnswer = { status: "changed" }
  | (OrderLife & { status: "cancelled"; when: "before" | "after"; quoteId: string; orgId: string; orderId: string | null });

// The order behind this browser's open session on /o/<code>, or null.
export async function loadOrderLife(code: string): Promise<OrderLife | null> {
  const keys = await sessionKeys(code);
  if (!keys) return null;
  const { data, error } = await createAdminClient().rpc("order_page_state", { p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash });
  if (error) console.error("order state failed", error.code);
  return (data as OrderLife | null) ?? null;
}

// Who gets the emails, and the order's own page.
export type OrderContact = { to: string; name: string | null; label: string; title: string; link: string | null };
export async function loadContact(db: SupabaseClient, quoteId: string): Promise<OrderContact | null> {
  const { data, error } = await db.from("quotes").select("title, proposal_number, signer_email, signer_name").eq("id", quoteId).maybeSingle();
  if (error) throw Object.assign(new Error("order contact"), { code: error.code });
  if (!data?.signer_email) return null;
  return {
    to: data.signer_email, name: data.signer_name, label: `MD-${data.proposal_number}`, title: data.title,
    link: await openProposalLink(adminLinkReader(db), quoteId).catch(() => null),
  };
}

// ------------------------------------------------------------------ emails
const hello = (name: string | null) => (name ? `Hi ${name.trim().split(/\s+/)[0]},` : "Hi,");

// A box with the amount and both ways to pay it.
const payParts = (o: OrderContact, cents: number, due: string) => (o.link ? {
  payBox: { label: `Due ${due}`, amount: formatCents(cents), caption: "Pay by card", button: { label: "Click to Pay", url: `${o.link}?pay=card` } },
  alternative: { text: BANK_NO_FEE, linkLabel: `Pay ${formatCents(cents)} by ACH here`, url: `${o.link}?pay=ach` },
} : {});
const PRIVATE_LINK = "This link is just for you. Please don't forward it.";

// The customer cancelled. Before work started: what MioDio keeps and gives
// back. After: the rest is due, so this is the payment request too.
export function customerCancelledEmail(o: OrderContact, quoteId: string, c: Pick<OrderLife, "fee" | "refund" | "remaining" | "dueOn"> & { when: "before" | "after" }): Email {
  const owes = c.when === "after" && c.remaining > 0 && c.dueOn;
  const { html, text } = brandedEmail({
    preview: owes ? `Your order is cancelled. ${formatCents(c.remaining)} is due by ${longDate(c.dueOn!)}.` : "Your order is cancelled.",
    eyebrow: `Order ${o.label}`,
    heading: "Your order is cancelled",
    greeting: hello(o.name),
    paragraphs: [
      `You cancelled your order: ${o.title}.`,
      ...(c.when === "before"
        ? c.refund
          ? [`MioDio keeps ${formatCents(c.fee ?? 0)} and refunds ${formatCents(c.refund)}, to the same card or bank account. Banks usually take 5 to 10 business days to show it.`]
          : [c.fee ? `MioDio keeps the ${formatCents(c.fee)} you paid, so there is nothing to refund.` : "You hadn't paid anything yet, so there is nothing to refund."]
        : ["Work on this order had already started, so there is no refund.", ...(owes ? [`The remaining balance of ${formatCents(c.remaining)} is due by ${longDate(c.dueOn!)}.`, FINISHED_WORK] : ["You've paid in full. We'll get in touch to hand over whatever work is finished."])]),
    ],
    ...(owes ? payParts(o, c.remaining, `by ${longDate(c.dueOn!)}`) : {}),
    notes: owes && o.link ? [PRIVATE_LINK] : [],
  });
  return { to: o.to, html, text, subject: `Your order ${o.label} is cancelled`, idempotencyKey: `order-customer-cancelled-${quoteId}` };
}

// The ready notice (Terms 4.6 and 4.7).
export function readyEmail(o: OrderContact, quoteId: string, l: Pick<OrderLife, "remaining" | "previewUrl" | "reportBy">): Email {
  const owes = l.remaining > 0;
  const { html, text } = brandedEmail({
    preview: owes ? "Your work is ready. Take a look, then pay the rest to get it." : "Your work is ready.",
    eyebrow: `Order ${o.label}`,
    heading: "Your work is ready",
    greeting: hello(o.name),
    paragraphs: [
      `We finished your order: ${o.title}.`,
      ...(l.previewUrl ? [`See it here: ${l.previewUrl}`] : []),
      owes ? "The rest of the price is due now. We hand over the finished work within 2 business days after that payment clears."
        : "You've paid in full, so we'll get in touch to hand it over.",
      `Does something not match the "Included" list in your proposal? Tell us which items by ${longDate(l.reportBy!)}, in the portal or by email to ${LEGAL_EMAIL}.`,
    ],
    ...(owes ? payParts(o, l.remaining, "now") : {}),
    notes: owes && o.link ? [PRIVATE_LINK] : [],
  });
  return { to: o.to, html, text, subject: `Your order ${o.label} is ready`, idempotencyKey: `order-ready-${quoteId}` };
}

export type Reminder = { quote: string; org: string; n: number; dueOn: string; lateOn: string; late: boolean; cancelled: boolean; ready: boolean; remaining: number };
export function reminderEmail(o: OrderContact, r: Reminder): Email {
  const amount = formatCents(r.remaining);
  const { html, text } = brandedEmail({
    preview: `${amount} is still due on your order.`,
    eyebrow: `Order ${o.label}`,
    heading: r.late ? "Your payment is late" : "A reminder about your payment",
    greeting: hello(o.name),
    paragraphs: [
      r.cancelled ? `You cancelled your order after work started: ${o.title}.` : `Your order is ready: ${o.title}.`,
      r.ready ? `The remaining balance of ${amount} became due when we told you the work was ready, on ${longDate(r.dueOn)}.`
        : `The remaining balance of ${amount} ${r.late ? "was" : "is"} due by ${longDate(r.dueOn)}.`,
      r.cancelled ? "We deliver whatever work was finished once you have paid in full." : "We hand over the finished work within 2 business days after your payment clears.",
      "Paid already? Then you can ignore this email. Questions? Just reply.",
    ],
    ...payParts(o, r.remaining, r.late || r.ready ? "now" : `by ${longDate(r.dueOn)}`),
    notes: o.link ? [PRIVATE_LINK] : [],
  });
  return { to: o.to, html, text, subject: `${r.late ? "Late payment" : "Payment reminder"} for order ${o.label}: ${amount}`, idempotencyKey: `order-reminder-${r.quote}-${r.ready ? "r" : "c"}${r.n}` };
}

// ------------------------------------------------------------- after a step
export type LifeDeps = {
  db: SupabaseClient;
  contact: (quoteId: string) => Promise<OrderContact | null>;
  email: (e: Email) => Promise<unknown>;
  alert: (e: { quoteId: string; orderId: string | null; orgId: string }) => void;
  closeCheckout: (id: string) => Promise<unknown>;
  refund: (quoteId: string, paymentId: string, cents: number) => Promise<unknown>;
};
export const lifeDeps = (db: SupabaseClient): LifeDeps => ({
  db, contact: (id) => loadContact(db, id), email: sendEmail,
  alert: (e) => alertAfter({ type: "orderCancelled", ...e }),
  closeCheckout: (id) => closeCheckoutPage(getStripe().checkout.sessions, id),
  refund: (quoteId, paymentId, amountCents) =>
    issueRefund(billingDeps(), { paymentId, amountCents, reason: "Order cancelled by the customer", requestedBy: "customer", once: `order-cancel-${quoteId}` }),
});

// Closes the payment pages and gives back the money of cancelled orders. One
// that fails is tried again by the next 5-minute job, and never paid twice.
export async function settleCancels(deps: LifeDeps, quoteId: string | null = null): Promise<number> {
  const { data, error } = await deps.db.rpc("order_cancels_to_settle", { p_quote: quoteId });
  if (error) throw new Error(`order_cancels_to_settle: ${error.code ?? "failed"}`);
  let done = 0;
  for (const c of data as { quote: string; checkouts: string[]; refunds: { payment: string; cents: number }[] }[]) {
    try {
      for (const id of c.checkouts) await deps.closeCheckout(id);
      for (const r of c.refunds) await deps.refund(c.quote, r.payment, r.cents);
      const saved = await deps.db.rpc("order_cancel_settled", { p_quote: c.quote });
      if (saved.error) throw saved.error;
      done++;
    } catch (e) {
      console.error("order cancel not settled yet", (e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error"));
    }
  }
  return done;
}

// Right after a cancellation: the money, the customer's email, the team's alert.
// None of it can undo the cancellation, so a failure is only logged.
export async function afterCustomerCancel(deps: LifeDeps, a: Extract<CancelAnswer, { status: "cancelled" }>): Promise<void> {
  const quiet = (what: string) => (e: unknown) => console.error(what, (e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error"));
  deps.alert({ quoteId: a.quoteId, orderId: a.orderId, orgId: a.orgId });
  if (a.when === "before") await settleCancels(deps, a.quoteId).catch(quiet("order cancel settle failed"));
  await deps.contact(a.quoteId).then((o) => o && deps.email(customerCancelledEmail(o, a.quoteId, a))).catch(quiet("order cancelled email failed"));
}

// Once a day: reminds who still owes the rest. Each reminder goes out once.
export async function remindUnpaid(deps: Pick<LifeDeps, "db" | "contact" | "email">): Promise<number> {
  const { data, error } = await deps.db.rpc("order_reminders_due");
  if (error) throw new Error(`order_reminders_due: ${error.code ?? "failed"}`);
  let sent = 0;
  for (const r of data as Reminder[]) {
    try {
      const o = await deps.contact(r.quote);
      if (!o) continue;
      await deps.email(reminderEmail(o, r));
      const saved = await deps.db.rpc("order_reminded", { p_quote: r.quote, p_n: r.n });
      if (saved.error) throw saved.error;
      sent++;
    } catch (e) {
      console.error("order reminder failed", (e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error"));
    }
  }
  return sent;
}
