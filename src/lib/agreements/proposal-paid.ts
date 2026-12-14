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
import { escapeHtml, sendEmail, type Email } from "@/lib/email/resend";
import { alertAfter } from "@/lib/alerts/dispatch";
import { rewardsForPaidInvoice } from "@/lib/referrals/earn";
import { supabaseReferralStore } from "@/lib/referrals/store";
import { sendInvitation } from "@/lib/invitations/send";
import { CONTACT_EMAIL, portalUrl } from "@/lib/email/templates/layout";
import { formatCents } from "@/lib/billing/money";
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
};

// The "payment received" email to the signer: what was paid, for which
// proposal, and where to see it (their portal account, once they accept
// the invitation).
export function paidEmail(r: PaidRecord, invited: boolean): Email {
  const label = `MD-${r.proposal_number}`;
  const amount = formatCents(Number(r.amount_cents));
  const subject = t("subject", { label });
  const hello = r.signer_name ? t("hello", { name: r.signer_name }) : t("helloNoName");
  const lines = [
    t("body", { amount, part: t(`part.${r.part}`), label, title: r.title }),
    r.method === "ach" ? t("bank") : t("card"),
    invited ? t("invited") : t("portal"),
  ];
  const link = portalUrl("/billing");
  const html = [
    `<p>${escapeHtml(hello)}</p>`,
    ...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    invited ? "" : `<p><a href="${escapeHtml(link)}">${escapeHtml(t("open"))}</a></p>`,
    `<p style="font-size:12px;color:#5f6673">${escapeHtml(t("contact", { email: CONTACT_EMAIL }))}</p>`,
  ].join("\n");
  const text = [hello, "", ...lines, "", invited ? "" : `${t("open")}: ${link}`, t("contact", { email: CONTACT_EMAIL })].join("\n");
  return { to: r.signer_email ?? "", subject, html, text };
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

  if (record.newly && record.signer_email) {
    if (record.invitation_id) {
      await deps.invite({
        id: record.invitation_id, email: record.signer_email, token, origin: portalUrl(), orgName: record.org_name, role: "owner",
      }).catch((e) => console.error("proposal invite failed", e instanceof Error ? e.name : "error"));
    }
    await deps.email(paidEmail(record, Boolean(record.invitation_id)))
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
  };
}
