// Everything the billing steps need from the outside world, in one object,
// so the tests can hand in pretend versions (a Stripe client whose network
// is faked, a store held in memory, a Cal.com stand-in, a recorded list of
// alerts and emails). Production code calls billingDeps() for the real ones.
import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAfter, type AlertEvent } from "@/lib/alerts/dispatch";
import { sendEmail, type Email } from "@/lib/email/resend";
import { getStripe } from "./config";
import { supabaseStore, type BillingStore } from "./store";
import { calcomClient, type CalcomClient } from "./calcom-api";
import { realCalendar } from "@/lib/calendar/real";
import { isCallUid } from "@/lib/calendar/store";
import { rewardsAfterDispute, rewardsAfterRefund, rewardsForPaidInvoice } from "@/lib/referrals/earn";
import { supabaseReferralStore } from "@/lib/referrals/store";
import { applyProposalCheckout } from "@/lib/agreements/proposal-pay";
import { orderPaymentMoved } from "@/lib/orders/after";
import { sessionOrderStore, type SessionOrderStore } from "@/lib/session-orders/store";
import { planStore, type PlanStore } from "@/lib/care-plans/life";
import { tellBuyer } from "./returned";
import { saveMandate, type BankSubject } from "./bank-consent";
import { afterProposalPaid, realAfterPaidDeps } from "@/lib/agreements/proposal-paid";

// What the webhook tells the referral program (src/lib/referrals/earn.ts).
// Optional, so the billing unit tests can leave it out.
export type ReferralHooks = {
  invoicePaid: (invoiceId: string) => Promise<unknown>;
  refunded: (invoiceId: string) => Promise<unknown>;
  disputeLost: (invoiceId: string) => Promise<unknown>;
};

export type BillingDeps = {
  stripe: Stripe;
  store: BillingStore;
  calcom: CalcomClient;
  // Sends an alert after the answer (never throws, never delays).
  alert: (event: AlertEvent) => void;
  // Sends one email (Resend). Skipped quietly when no key is set.
  email: (email: Email) => Promise<unknown>;
  now: () => Date;
  // Referral rewards: earned when an invoice is paid, reversed on a full
  // refund or a lost dispute.
  referrals?: ReferralHooks;
  // Proposal link payments (src/lib/agreements/proposal-pay.ts): records
  // what a proposal's Checkout Session says. Optional for the unit tests.
  proposals?: { checkout: (session: Stripe.Checkout.Session, event: string) => Promise<unknown> };
  // Strategy Sessions bought on their own page (src/lib/session-orders/pay.ts).
  // Optional for the unit tests.
  sessionOrders?: SessionOrderStore;
  // What customers agreed to before a care plan (src/lib/care-plans/life.ts),
  // and Stripe's ids of a bank payment (bank-consent.ts). Optional for the tests.
  plans?: PlanStore;
  // The bank took a payment back: tells a buyer who has no account yet.
  tellBuyer?: (invoiceId: string, disputeId: string) => Promise<void>;
  saveMandate?: (subject: BankSubject, subjectId: string, intentId: string) => Promise<void>;
};

// Confirms or lets go of a held session where it was booked. A time on our own
// calendar is confirmed there (the visitor gets the invitation then), and
// letting it go takes nothing more than its new status, which releaseHold
// sets. Everything else goes to Cal.com. The two kinds of id never look alike.
export function bookingConfirmer(calendar: () => { confirm(uid: string): Promise<boolean> }, calcom: CalcomClient): CalcomClient {
  return {
    async confirm(uid) {
      if (!isCallUid(uid)) return calcom.confirm(uid);
      try {
        return (await calendar().confirm(uid)) ? { ok: true } : { ok: false, code: "not_held" };
      } catch (error) {
        return { ok: false, code: errorCode(error) };
      }
    },
    decline: async (uid, reason) => (isCallUid(uid) ? { ok: true } : calcom.decline(uid, reason)),
  };
}

// The real outside world. Throws BillingNotConfigured without Stripe keys,
// and an error without the Supabase secret key.
export function billingDeps(): BillingDeps {
  const db = createAdminClient();
  const referralDeps = { store: supabaseReferralStore(db), alert: alertAfter };
  return {
    stripe: getStripe(),
    store: supabaseStore(db),
    calcom: bookingConfirmer(() => realCalendar(db), calcomClient()),
    alert: alertAfter,
    email: (e) => sendEmail(e),
    now: () => new Date(),
    referrals: {
      invoicePaid: (id) => rewardsForPaidInvoice(referralDeps, id),
      refunded: (id) => rewardsAfterRefund(referralDeps, id),
      disputeLost: (id) => rewardsAfterDispute(referralDeps, id),
    },
    sessionOrders: sessionOrderStore(db),
    plans: planStore(db),
    tellBuyer: (invoice, dispute) => tellBuyer(db, sendEmail, invoice, dispute),
    saveMandate: (subject, id, intent) => saveMandate(getStripe(), db, subject, id, intent),
    proposals: {
      checkout: (session, event) => {
        const after = realAfterPaidDeps(db);
        return applyProposalCheckout(db, session, event, (id) => afterProposalPaid(after, id), (move) => orderPaymentMoved(db, move));
      },
    },
  };
}

// Errors a person can do something about. The screens turn the key into
// words from messages/en.json ("billing.errors.<key>").
export type BillingErrorKey =
  | "notConfigured" | "notAllowed" | "needsAddress" | "badAddress" | "notFound" | "notPayable"
  | "noPrice" | "taxNotActive" | "taxNotConfirmed" | "badInput" | "hasPlan" | "consent" | "stripe" | "generic";

export class BillingError extends Error {
  constructor(public readonly key: BillingErrorKey) {
    super(`billing: ${key}`);
  }
}

// A short, safe code for the logs from any error: never Stripe's message,
// which can name the customer.
export function errorCode(error: unknown): string {
  if (error instanceof BillingError) return error.key;
  const e = error as { code?: unknown; type?: unknown };
  const pick = typeof e?.code === "string" ? e.code : typeof e?.type === "string" ? e.type : "error";
  return /^[A-Za-z0-9_.-]{1,60}$/.test(pick) ? pick : "error";
}
