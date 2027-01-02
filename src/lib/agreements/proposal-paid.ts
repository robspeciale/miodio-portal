// Step 6 of the sign-and-pay flow: what happens once a proposal payment is
// paid (Stripe said so in the webhook, or when the client came back).
//
//   1. The database records it in one go (migration
//      20261213135000_proposal_paid.sql, public.proposal_paid_record): a
//      portal-only paid record with the quote's lines (no Stripe invoice,
//      so no Stripe invoice fee), the payment, a lead company becomes a
//      client, the CRM deal is won, and the signer gets an Owner invitation
//      when they have no account in the company yet.
//   2. Here, right after: the referral reward for the payment, the
//      invitation email, and a short "payment received" email.
// Everything is safe to run again: the database hands back the record it
// made the first time (newly = false), the referral program skips lines
// that already earned, and the emails only go out the first time.
import "server-only";
import { createTranslator } from "next-intl";
import type { SupabaseClient } from "@supabase/supabase-js";
import messages from "../../../messages/en.json";
import { sendEmail, type Email } from "@/lib/email/resend";
import { brandedEmail } from "@/lib/email/templates/brand";
import { adminLinkReader, openProposalLink } from "./proposal-issue";
import { alertAfter } from "@/lib/alerts/dispatch";
import { rewardsForPaidInvoice } from "@/lib/referrals/earn";
import { supabaseReferralStore } from "@/lib/referrals/store";
import { sendInvitation } from "@/lib/invitations/send";
import { portalUrl } from "@/lib/email/templates/layout";
import { formatCents } from "@/lib/billing/money";
import { callOffer, loadPlacedOrder, nextSteps, type PlacedOrder } from "@/lib/orders/after";
import { signPaidOrder } from "@/lib/orders/signing";
import { hashInviteToken, newInviteToken } from "@/lib/invitations/token";

const t = createTranslator({ locale: "en", messages, namespace: "proposal.paidEmail" });

export type PaidRecord = {
  invoice_id: string; newly: boolean; payment_id: string; org_id: string; quote_id: string;
  part: "full" | "deposit" | "balance"; method: "ach" | "card"; amount_cents: number;
  proposal_number: number; title: string; signer_email: string | null; signer_name: string | null;
  org_name: string; invitation_id: string | null;
};

export type AfterPaidDeps = {
  db: SupabaseClient;
  // The referral reward for one paid record (src/lib/referrals/earn.ts).
  referral: (invoiceId: string) => Promise<unknown>;
  // Sends the Owner invitation (src/lib/invitations/send.ts).
  invite: (invite: { id: string; email: string; token: string; origin: string; orgName: string; role: "owner" }) => Promise<unknown>;
  email: (email: Email) => Promise<unknown>;
  // The proposal's link, for the email (null when this server can't open it).
  link?: (quoteId: string) => Promise<string | null>;
  // A requested payment's name ("Second installment"), for the email.
  paymentName?: (paymentId: string) => Promise<string | null>;
  // The bank price still unpaid on the proposal, for the email.
  remaining?: (quoteId: string) => Promise<number | null>;
  // The online order behind the proposal, for "what happens next" (null: the team made it).
  order?: (quoteId: string) => Promise<Pick<PlacedOrder, "timeline"> | null>;
  // An online order: MioDio's signature is next, now that it is paid.
  // `first`: false when this payment was recorded before.
  sign?: (quoteId: string, first: boolean) => Promise<unknown>;
};

// The "payment received" email to the signer, in the branded frame: what
// was paid, how, what is left, the proposal link (to pay the rest or
// download the signed copy) and where to see it in the portal.
export function paidEmail(r: PaidRecord, invited: boolean,
  extra: { link?: string | null; remainingCents?: number | null; paymentName?: string | null; order?: Pick<PlacedOrder, "timeline"> | null } = {}): Email {
  const label = `MD-${r.proposal_number}`;
  const amount = formatCents(Number(r.amount_cents));
  const subject = t("subject", { label });
  const hello = r.signer_name ? t("hello", { name: r.signer_name.trim().split(/\s+/)[0] }) : t("helloNoName");
  const left = extra.remainingCents ?? null;
  // The part paid, in words: the request's name when it had one.
  const part = extra.paymentName || t(`part.${r.part}`);
  // Only after the first payment of an online order; the balance comes at the end.
  const order = r.part === "balance" ? null : extra.order;
  const { html, text } = brandedEmail({
    preview: t("body", { amount, part, label, title: r.title }),
    eyebrow: `Proposal ${label}`,
    heading: t("heading"),
    greeting: hello,
    paragraphs: [
      t("body", { amount, part, label, title: r.title }),
      r.method === "ach" ? t("bank") : t("card"),
      invited ? t("invited") : t("portal"),
      ...(order ? nextSteps(order) : []),
    ],
    ...(order ? { alternative: callOffer() } : {}),
    summary: [
      { label: t("paidLabel"), value: amount },
      { label: t("methodLabel"), value: r.method === "ach" ? t("methodAch") : t("methodCard") },
      ...(left === null ? [] : [{ label: t("leftLabel"), value: left > 0 ? formatCents(left) : t("paidInFull"), strong: true }]),
    ],
    // The proposal link when we have it (pay the rest, download the signed
    // copy); otherwise the portal's Billing page.
    button: extra.link
      ? { label: left !== null && left > 0 ? t("openProposalPay") : t("openProposal"), url: extra.link }
      : invited ? undefined : { label: t("open"), url: portalUrl("/billing") },
    notes: extra.link ? [t("linkNote")] : [],
  });
  return { to: r.signer_email ?? "", subject, html, text, idempotencyKey: `proposal-paid-${r.payment_id}` };
}

// Runs step 6 for one Checkout. Returns the record, or null when the
// Checkout is not a paid proposal payment.
export async function afterProposalPaid(deps: AfterPaidDeps, checkoutSessionId: string): Promise<PaidRecord | null> {
  // The invitation's secret: only its fingerprint goes to the database,
  // and it is used only if an invitation is made now.
  const token = newInviteToken();
  const { data, error } = await deps.db.rpc("proposal_paid_record", {
    p_checkout_session: checkoutSessionId, p_invite_token_hash: hashInviteToken(token),
  });
  // A database error fails the webhook, so Stripe delivers it again.
  if (error) throw new Error(`proposal_paid_record: ${error.code ?? "failed"}`);
  const record = (data as PaidRecord[] | null)?.[0];
  if (!record) return null;

  // The referral reward (safe to repeat; a failure fails the webhook too).
  await deps.referral(record.invoice_id);
  await deps.sign?.(record.quote_id, record.newly);

  if (record.newly && record.signer_email) {
    if (record.invitation_id) {
      await deps.invite({
        id: record.invitation_id, email: record.signer_email, token, origin: portalUrl(), orgName: record.org_name, role: "owner",
      }).catch((e) => console.error("proposal invite failed", e instanceof Error ? e.name : "error"));
    }
    // The extras are nice to have: a failure leaves them out of the email.
    const [link, remainingCents, paymentName, order] = await Promise.all([
      deps.link?.(record.quote_id).catch(() => null) ?? null,
      deps.remaining?.(record.quote_id).catch(() => null) ?? null,
      deps.paymentName?.(record.payment_id).catch(() => null) ?? null,
      deps.order?.(record.quote_id).catch(() => null) ?? null,
    ]);
    await deps.email(paidEmail(record, Boolean(record.invitation_id), { link, remainingCents, paymentName, order }))
      .catch((e) => console.error("proposal paid email failed", e instanceof Error ? e.name : "error"));
  }
  return record;
}

// The real outside world, for the webhook and the link page.
export function realAfterPaidDeps(db: SupabaseClient): AfterPaidDeps {
  const referralDeps = { store: supabaseReferralStore(db), alert: alertAfter };
  return {
    db,
    referral: (invoiceId) => rewardsForPaidInvoice(referralDeps, invoiceId),
    invite: (invite) => sendInvitation(invite),
    email: (email) => sendEmail(email),
    link: (quoteId) => openProposalLink(adminLinkReader(db), quoteId),
    order: (quoteId) => loadPlacedOrder(db, quoteId),
    sign: (quoteId, first) => signPaidOrder(db, quoteId, first),
    paymentName: async (paymentId) => {
      const { data } = await db.rpc("proposal_payment_label", { p_payment: paymentId });
      return typeof data === "string" ? data : null;
    },
    remaining: async (quoteId) => {
      const [{ data: quote }, { data: paid }] = await Promise.all([
        db.from("quotes").select("total_cents").eq("id", quoteId).maybeSingle(),
        db.from("proposal_payments").select("base_cents").eq("quote_id", quoteId).eq("status", "paid"),
      ]);
      if (!quote) return null;
      const sum = (paid ?? []).reduce((n, p) => n + Number(p.base_cents), 0);
      return Math.max(Number(quote.total_cents) - sum, 0);
    },
  };
}
