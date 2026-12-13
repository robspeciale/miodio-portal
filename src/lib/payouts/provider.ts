// The ONE door to Stripe Global Payouts (Build spec "Stripe specifics" >
// Cash payouts; flow 8, steps 10 and 11). Server only.
//
// NOT SWITCHED ON YET: Stripe has to switch on MioDio's financial account
// first. Until the three environment variables below are set,
// isPayoutsConfigured() says no, the screens show "Cash payouts are not
// switched on yet", the monthly job builds no Stripe calls (it still
// records payouts that wait), and the webhook answers 503. Nothing here
// reaches Stripe in the tests: the job gets a pretend provider and this
// adapter runs against a fake Stripe library (tests/payouts-run.test.ts).
//
// Environment variables (.env.example):
//   STRIPE_PAYOUTS_SECRET_KEY      a RESTRICTED key for Global Payouts only
//                                  (accounts, account links, outbound payments)
//   STRIPE_FINANCIAL_ACCOUNT_ID    MioDio's financial account the money leaves (fa_...)
//   STRIPE_PAYOUTS_WEBHOOK_SECRET  the signing secret of the payouts
//                                  ("event destination") webhook, whsec_...
//
// How the pieces map to Stripe's v2 API (stripe-node 23, API 2026-11-18):
//   a referrer who picks cash   -> a v2 Account with the "recipient"
//                                  configuration (createRecipient)
//   "Add your bank account"     -> a v2 Account Link (account_onboarding):
//                                  Stripe's hosted form; the portal never
//                                  sees bank details, only the account id
//   a payout                    -> a v2 OutboundPayment from the financial
//                                  account to the recipient. Standard =
//                                  ACH (free to the referrer); instant = RTP
//                                  (the portal already took the instant fee
//                                  off the amount). The payout's own id is
//                                  the idempotency key, so a retry never
//                                  pays twice.
//   Stripe's answer later       -> thin webhook events
//                                  v2.money_management.outbound_payment.posted
//                                  / .failed / .returned, and
//                                  v2.core.account[configuration.recipient].capability_status_updated
import "server-only";
import Stripe from "stripe";
import { STRIPE_API_VERSION } from "../billing/config";

export function isPayoutsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.STRIPE_PAYOUTS_SECRET_KEY && env.STRIPE_FINANCIAL_ACCOUNT_ID && env.STRIPE_PAYOUTS_WEBHOOK_SECRET);
}

export class PayoutsNotConfigured extends Error {
  constructor() {
    super("Stripe Global Payouts is not configured");
  }
}

// What a Stripe event meant for the portal (see parseEvent).
export type PayoutEvent =
  | { kind: "payout"; eventId: string; type: string; stripePayoutId: string; result: "paid" | "failed" | "returned"; reason: string | null }
  | { kind: "recipient"; eventId: string; type: string; recipientId: string; ready: boolean }
  | { kind: "ignored"; eventId: string; type: string };

// Everything the portal asks of the payout service. The tests pass a fake.
export interface PayoutProvider {
  // A new recipient for a referrer (their email and display name only).
  createRecipient(input: { referrerId: string; email: string | null; name: string }): Promise<string>;
  // A one-time link to Stripe's hosted bank form for that recipient.
  onboardingLink(recipientId: string, returnUrl: string, refreshUrl: string): Promise<string>;
  // Sends one payout; answers Stripe's id for it.
  send(input: { payoutId: string; recipientId: string; netCents: number; method: "standard" | "instant" }): Promise<string>;
  // Checks a webhook's signature and reads what it says (throws on a bad signature).
  parseEvent(raw: string, signature: string | null): Promise<PayoutEvent>;
}

// The real provider. Made only when the keys are there.
export function stripePayoutProvider(env: Record<string, string | undefined> = process.env): PayoutProvider {
  if (!isPayoutsConfigured(env)) throw new PayoutsNotConfigured();
  const stripe = new Stripe(env.STRIPE_PAYOUTS_SECRET_KEY!, {
    apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, appInfo: { name: "miodio-portal-payouts" },
  });
  const financialAccount = env.STRIPE_FINANCIAL_ACCOUNT_ID!;
  const webhookSecret = env.STRIPE_PAYOUTS_WEBHOOK_SECRET!;

  return {
    async createRecipient({ referrerId, email, name }) {
      const account = await stripe.v2.core.accounts.create({
        display_name: name.slice(0, 100),
        ...(email ? { contact_email: email } : {}),
        // A US person or company paid by bank transfer (cash payouts go to
        // US bank accounts at launch; plan "Defaults already chosen").
        identity: { country: "us" },
        configuration: { recipient: { capabilities: { bank_accounts: { local: { requested: true } } } } },
        metadata: { referrer_id: referrerId },
      } as Stripe.V2.Core.AccountCreateParams, { idempotencyKey: `recipient/${referrerId}` });
      return account.id;
    },

    async onboardingLink(recipientId, returnUrl, refreshUrl) {
      const link = await stripe.v2.core.accountLinks.create({
        account: recipientId,
        use_case: {
          type: "account_onboarding",
          account_onboarding: { configurations: ["recipient"], return_url: returnUrl, refresh_url: refreshUrl },
        },
      } as Stripe.V2.Core.AccountLinkCreateParams);
      return link.url;
    },

    async send({ payoutId, recipientId, netCents, method }) {
      const payment = await stripe.v2.moneyManagement.outboundPayments.create({
        amount: { value: netCents, currency: "usd" },
        from: { financial_account: financialAccount, currency: "usd" },
        to: {
          recipient: recipientId, currency: "usd",
          payout_method_options: { bank_account: { preferred_networks: [method === "instant" ? "rtp" : "ach"] } },
        },
        description: "MioDio referral rewards",
        statement_descriptor: "MIODIO REFERRALS",
        metadata: { payout_id: payoutId },
      }, { idempotencyKey: `payout/${payoutId}` });
      return payment.id;
    },

    async parseEvent(raw, signature) {
      if (!signature) throw new Error("no signature");
      // A thin event: only its type and the id of the object it is about.
      const note = stripe.parseEventNotification(raw, signature, webhookSecret) as unknown as {
        id: string; type: string; related_object?: { id?: string } | null;
      };
      const objectId = note.related_object?.id ?? "";
      const base = { eventId: note.id, type: note.type };
      if (note.type.startsWith("v2.money_management.outbound_payment.")) {
        const result = note.type.endsWith(".posted") ? "paid" : note.type.endsWith(".failed") ? "failed"
          : note.type.endsWith(".returned") ? "returned" : null;
        if (!result || !objectId) return { kind: "ignored", ...base };
        // The reason code, fetched fresh from Stripe (thin events carry none).
        let reason: string | null = null;
        if (result !== "paid") {
          const payment = await stripe.v2.moneyManagement.outboundPayments.retrieve(objectId) as unknown as {
            status_details?: { failed?: { reason?: string }; returned?: { reason?: string } };
          };
          reason = payment.status_details?.failed?.reason ?? payment.status_details?.returned?.reason ?? null;
        }
        return { kind: "payout", ...base, stripePayoutId: objectId, result, reason };
      }
      if (note.type.startsWith("v2.core.account") && note.type.includes("recipient") && objectId) {
        // Read the account again: is its bank capability active now?
        const account = await stripe.v2.core.accounts.retrieve(objectId, { include: ["configuration.recipient"] }) as unknown as {
          configuration?: { recipient?: { capabilities?: { bank_accounts?: { local?: { status?: string } } } } };
        };
        const ready = account.configuration?.recipient?.capabilities?.bank_accounts?.local?.status === "active";
        return { kind: "recipient", ...base, recipientId: objectId, ready };
      }
      return { kind: "ignored", ...base };
    },
  };
}
