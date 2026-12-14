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
import { rewardsAfterDispute, rewardsAfterRefund, rewardsForPaidInvoice } from "@/lib/referrals/earn";
import { supabaseReferralStore } from "@/lib/referrals/store";
import { applyProposalCheckout } from "@/lib/agreements/proposal-pay";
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
};

// The real outside world. Throws BillingNotConfigured without Stripe keys,
// and an error without the Supabase secret key.
export function billingDeps(): BillingDeps {
  const db = createAdminClient();
  const referralDeps = { store: supabaseReferralStore(db), alert: alertAfter };
  return {
    stripe: getStripe(),
    store: supabaseStore(db),
    calcom: calcomClient(),
    alert: alertAfter,
    email: (e) => sendEmail(e),
    now: () => new Date(),
    referrals: {
      invoicePaid: (id) => rewardsForPaidInvoice(referralDeps, id),
      refunded: (id) => rewardsAfterRefund(referralDeps, id),
      disputeLost: (id) => rewardsAfterDispute(referralDeps, id),
    },
    proposals: {
      checkout: (session, event) => {
        const after = realAfterPaidDeps(db);
        return applyProposalCheckout(db, session, event, (id) => afterProposalPaid(after, id));
      },
    },
  };
}

// Errors a person can do something about. The screens turn the key into
// words from messages/en.json ("billing.errors.<key>").
export type BillingErrorKey =
  | "notConfigured" | "notAllowed" | "needsAddress" | "badAddress" | "notFound" | "notPayable"
  | "noPrice" | "taxNotActive" | "taxNotConfirmed" | "badInput" | "stripe" | "generic";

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
