// Paying a signed proposal on its link page (/o/<link code>), step 5 of
// the sign-and-pay flow.
//
//   1. The client picks what to pay (the deposit, everything, or later the
//      balance) and how (bank / ACH, or card; the price is the same).
//   2. startProposalCheckout() asks the database for the price (migration
//      20261213134000_proposal_pay.sql works it out from the saved quote,
//      never from the browser), then makes a Stripe Checkout Session for
//      exactly that amount, with the proposal number on the charge. Any
//      older open Checkout of the same proposal is closed in Stripe too.
//   3. Stripe sends checkout.session.completed (card: paid; bank: still
//      clearing), then for a bank payment checkout.session.async_payment_
//      succeeded or _failed a few days later. The webhook, and the link page
//      when the client comes back, call applyProposalCheckout(), which
//      records the outcome (only forward moves count).
// Step 6 (proposal-paid.ts) then records a paid payment in the portal
// (no Stripe invoice), the client, the CRM deal, the referral reward and
// the signer's Owner invitation.
import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveBankConsent, tickedAt } from "../billing/bank-consent";
import { formatCents } from "../billing/money";
import { bankOnceBox } from "../legal/words";

export type PayPart = "full" | "deposit" | "balance";
export type PayMethod = "ach" | "card";
export type PayStatus = "open" | "processing" | "paid" | "failed" | "expired";

// What the Checkout carries in its metadata, so the webhook knows it is a
// proposal payment (and which one) without guessing.
export const PROPOSAL_PAYMENT_KIND = "proposal_payment";

// Stripe's test keys start with sk_test_ (or rk_test_ for a restricted key).
// Test proposals may only be paid in test mode, and real ones only live.
export function isStripeTestMode(secretKey = process.env.STRIPE_SECRET_KEY ?? ""): boolean {
  return /^(sk|rk)_test_/.test(secretKey);
}

// What a Checkout Session says about its payment. A bank payment completes
// the Checkout before the money arrives, so "complete but unpaid" is
// "processing" until Stripe says the bank transfer succeeded or failed.
export function checkoutStatusOf(session: Stripe.Checkout.Session, event?: string): PayStatus {
  if (event === "checkout.session.async_payment_failed") return "failed";
  if (session.status === "expired") return "expired";
  if (session.status !== "complete") return "open";
  if (session.payment_status === "paid" || session.payment_status === "no_payment_required") return "paid";
  const intent = typeof session.payment_intent === "object" ? session.payment_intent : null;
  if (intent?.status === "succeeded") return "paid";
  if (intent?.status === "requires_payment_method" || intent?.status === "canceled") return "failed";
  return "processing";
}

const PART_NAMES: Record<PayPart, string> = { full: "paid in full", deposit: "deposit", balance: "balance" };

export type StartCheckout = {
  linkHash: string;
  tokenHash: string;
  part: PayPart;
  method: PayMethod;
  // Where Stripe sends the client back: the link page (its address holds
  // the link code, which only the client has).
  pageUrl: string;
  // The portal's address, for MioDio's logo on Stripe's page.
  origin: string;
  ip: string | null;
  userAgent: string;
  // By bank: the box they ticked ({text, at}), checked here word for word.
  bankBox?: unknown;
};

export class ProposalPayError extends Error {
  constructor(public readonly key: "notOpen" | "consent" | "stripe") {
    super(`proposal pay: ${key}`);
  }
}

// Steps 1 and 2: records the payment and returns Stripe's payment page.
export async function startProposalCheckout(stripe: Stripe, db: SupabaseClient, args: StartCheckout): Promise<string> {
  const { data, error } = await db.rpc("proposal_pay_start", {
    p_link_hash: args.linkHash, p_token_hash: args.tokenHash, p_part: args.part, p_method: args.method,
    p_stripe_test: isStripeTestMode(), p_ip: args.ip, p_user_agent: args.userAgent,
  });
  const row = (data as {
    payment_id: string; amount_cents: number; proposal_number: number; title: string;
    signer_email: string | null; expired_sessions: string[] | null;
  }[] | null)?.[0];
  if (error || !row) throw new ProposalPayError("notOpen");

  // An older open Checkout is closed in Stripe too, so it can't be paid
  // as well. (It may already be closed: that's fine.)
  for (const old of row.expired_sessions ?? []) {
    await stripe.checkout.sessions.expire(old).catch(() => undefined);
  }

  const label = `MD-${row.proposal_number}`;
  const part = PART_NAMES[args.part];
  // Their permission to take this amount from the bank account (the legal
  // answer A14), saved before Stripe's page opens.
  if (args.method === "ach") {
    const words = bankOnceBox(formatCents(Number(row.amount_cents)), label);
    const at = tickedAt(args.bankBox, words);
    if (!at) throw new ProposalPayError("consent");
    await saveBankConsent(db, { subject: "proposal_payment", subjectId: row.payment_id, orgId: null, email: row.signer_email, words, tickedAt: at, ip: args.ip, userAgent: args.userAgent });
  }
  // The same facts on the Checkout and on the payment itself, for Stripe's
  // dashboard, receipts and the webhook.
  const metadata = {
    kind: PROPOSAL_PAYMENT_KIND, payment_id: row.payment_id, proposal_number: label, part: args.part, method: args.method,
  };
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Number(row.amount_cents),
          product_data: { name: `Proposal ${label}: ${row.title} (${part})`.slice(0, 250) },
        },
      }],
      // Bank and card are priced apart, so each Checkout offers just one.
      allowed_payment_method_types: [args.method === "card" ? "card" : "us_bank_account"],
      ...(row.signer_email ? { customer_email: row.signer_email } : {}),
      client_reference_id: row.payment_id,
      success_url: `${args.pageUrl}?paid={CHECKOUT_SESSION_ID}`,
      cancel_url: args.pageUrl,
      metadata,
      payment_intent_data: {
        // Stripe emails its receipt here once the payment succeeds (live mode).
        ...(row.signer_email ? { receipt_email: row.signer_email } : {}),
        description: `MioDio LLC proposal ${label}: ${row.title}, ${part}`.slice(0, 1000), metadata },
      // We pick the payment methods ourselves (above), so Stripe's Managed
      // Payments stays off for this page.
      managed_payments: { enabled: false },
      // Stripe's Link wallet comes along with cards and adds Bank and Klarna
      // to the page. They picked card or bank on our page, so Link is hidden.
      ...(args.method === "card" ? { wallet_options: { link: { display: "never" as const } } } : {}),
      // MioDio's look on Stripe's page (Stripe has no Geist; Inter is closest).
      branding_settings: {
        display_name: "MioDio LLC", button_color: "#0A84FF", background_color: "#FFFFFF", border_style: "rounded",
        font_family: "inter", logo: { type: "url", url: `${args.origin}/MioDio-Logo-Color.png` },
      },
    }, { idempotencyKey: `miodio-proposal-${row.payment_id}` });
  } catch (e) {
    // Stripe said no. The row stays without a Checkout; the next try
    // replaces it.
    console.error("proposal checkout failed", e instanceof Error ? e.name : "error");
    throw new ProposalPayError("stripe");
  }
  await db.rpc("proposal_pay_session", { p_payment: row.payment_id, p_checkout_session: session.id });
  if (!session.url) throw new ProposalPayError("stripe");
  return session.url;
}

// Step 3: records what Stripe says about a proposal Checkout. Returns the
// proposal's quote id when something changed (null when it is not ours or
// nothing moved). Safe to run more than once.
// When the payment is paid, afterPaid (step 6: src/lib/agreements/proposal-paid.ts)
// runs too, every time, since it is safe to repeat and may have failed before.
export async function applyProposalCheckout(
  db: SupabaseClient, session: Stripe.Checkout.Session, event?: string,
  afterPaid?: (checkoutSessionId: string) => Promise<unknown>,
  // The payment moved on for the first time (src/lib/orders/after.ts).
  moved?: (move: { status: string; quoteId: string; checkoutId: string }) => Promise<unknown>,
): Promise<string | null> {
  if (session.metadata?.kind !== PROPOSAL_PAYMENT_KIND) return null;
  const status = checkoutStatusOf(session, event);
  if (status === "open") return null;
  const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  const { data, error } = await db.rpc("proposal_pay_update", {
    p_checkout_session: session.id, p_status: status, p_payment_intent: intent,
  });
  if (error) throw new Error(`proposal_pay_update: ${error.code ?? "failed"}`);
  if (status === "paid" && afterPaid) await afterPaid(session.id);
  if (typeof data === "string" && moved) await moved({ status, quoteId: data, checkoutId: session.id });
  return (data as string | null) ?? null;
}
