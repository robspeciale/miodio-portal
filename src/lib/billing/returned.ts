// A bank took a payment back after it had cleared (the legal answer A14). The
// company's Owners hear it as an alert (alerts.ts). Someone who bought on the
// website and has not opened their account yet gets this email instead.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Email } from "../email/resend";
import { brandedEmail } from "../email/templates/brand";
import { LEGAL_EMAIL, MIODIO_ADDRESS } from "../legal/words";

export async function tellBuyer(db: SupabaseClient, email: (e: Email) => Promise<unknown>, invoiceId: string, disputeId: string): Promise<void> {
  const { data, error } = await db.from("invoices")
    .select("org_id, proposal_payments(quotes(signer_email)), session_orders(email), bookings(attendee_email)").eq("id", invoiceId).maybeSingle();
  if (error) throw Object.assign(new Error("returned payment"), { code: error.code });
  const row = data as unknown as {
    org_id: string | null; proposal_payments: { quotes: { signer_email: string | null } | null } | null;
    session_orders: { email: string | null } | null; bookings: { attendee_email: string | null } | null;
  } | null;
  const to = row?.proposal_payments?.quotes?.signer_email ?? row?.session_orders?.email ?? row?.bookings?.attendee_email;
  if (!to || !row?.org_id) return;
  const members = await db.from("org_members").select("user_id", { count: "exact", head: true }).eq("org_id", row.org_id).eq("role", "owner").eq("status", "active");
  if (members.error) throw Object.assign(new Error("returned payment"), { code: members.error.code });
  if (members.count) return; // they got the alert
  const { html, text } = brandedEmail({
    preview: "That amount is due again.", eyebrow: "Payment", heading: "Your bank took back a payment",
    paragraphs: [
      "A payment you made to MioDio was returned or disputed after it had cleared, so that amount is due again. We may pause your services until it is paid.",
      `Is this a mistake, or is something wrong with the charge? Please write to ${LEGAL_EMAIL} so we can fix it together.`,
    ],
    notes: [MIODIO_ADDRESS],
  });
  await email({ to, subject: "Your bank took back a payment to MioDio", html, text, idempotencyKey: `payment-returned-${disputeId}` });
}
