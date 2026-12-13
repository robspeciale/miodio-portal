// The email that carries the signed agreement PDF to both sides (the person
// who signed, and MioDio's own copy). Unlike alert emails, this one carries
// the document itself, as the plan promises ("Both sides get the signed PDF
// by email"), so it uses its own short layout instead of the alert layout
// (which tells people the email holds no details).
//
// Every piece of text is escaped before it goes into the HTML.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, type Email } from "@/lib/email/resend";
import { CONTACT_EMAIL, portalUrl } from "@/lib/email/templates/layout";

const t = createTranslator({ locale: "en", messages, namespace: "agreements.email" });

// The same email for each recipient; the caller sets "to".
export function signedAgreementEmail(input: {
  to: string;
  title: string;
  clientCompany: string;
  contractId: string;
  pdfBase64: string;
  fileName: string;
  // One-link proposals: the Verify page instead of the portal agreement page
  // (the client may not have a portal account yet).
  verifyUrl?: string;
}): Email {
  const link = input.verifyUrl ?? portalUrl(`/agreements/contract/${input.contractId}`);
  const linkLabel = input.verifyUrl ? t("verify") : t("open");
  const subject = t("subject", { title: input.title });
  const lines = [t("body", { company: input.clientCompany }), t("keep")];
  const html = [
    "<!doctype html>",
    '<html lang="en"><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Helvetica,Arial,sans-serif;color:#14161a">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">',
    `<p style="margin:0 0 20px;font-size:18px;font-weight:700">MioDio</p>`,
    `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${escapeHtml(subject)}</h1>`,
    ...lines.map((l) => `<p style="margin:0 0 12px;line-height:1.5">${escapeHtml(l)}</p>`),
    `<p style="margin:20px 0 0"><a href="${escapeHtml(link)}" style="color:#2f6bff">${escapeHtml(linkLabel)}</a></p>`,
    `<p style="margin:24px 0 0;font-size:12px;color:#5f6673">${escapeHtml(t("contact", { email: CONTACT_EMAIL }))}</p>`,
    "</div></body></html>",
  ].join("\n");
  const text = ["MioDio", "", subject, "", ...lines, "", `${linkLabel}: ${link}`, "", t("contact", { email: CONTACT_EMAIL })].join("\n");
  return {
    to: input.to,
    subject,
    html,
    text,
    // One email per recipient and agreement, even if the step runs again.
    idempotencyKey: `signed-agreement-${input.contractId}-${input.to}`,
    attachments: [{ filename: input.fileName, content: input.pdfBase64 }],
  };
}
