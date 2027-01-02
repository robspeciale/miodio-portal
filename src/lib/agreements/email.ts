// The email that carries the signed agreement PDF to both sides (the person
// who signed, and MioDio's own copy). Unlike alert emails, this one carries
// the document itself, as the plan promises ("Both sides get the signed PDF
// by email"), so it uses its own short layout instead of the alert layout
// (which tells people the email holds no details).
//
// Every piece of text is escaped before it goes into the HTML.
import { BUILD_REFUND_SUMMARY } from "../legal/words";
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { Email } from "@/lib/email/resend";
import { portalUrl } from "@/lib/email/templates/layout";
import { brandedEmail } from "@/lib/email/templates/brand";

const t = createTranslator({ locale: "en", messages, namespace: "agreements.email" });

// The same email for each recipient; the caller sets "to". Branded frame
// (src/lib/email/templates/brand.ts).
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
  // One-link proposals, the signer's copy only: their proposal link, where
  // they pay the deposit and the balance.
  proposalUrl?: string;
}): Email {
  const subject = t("subject", { title: input.title });
  const portalLink = portalUrl(`/agreements/contract/${input.contractId}`);
  const { html, text } = brandedEmail({
    preview: t("body", { company: input.clientCompany }),
    eyebrow: t("eyebrow"),
    heading: input.title,
    paragraphs: [
      t("body", { company: input.clientCompany }), t("keep"),
      // A build: the refund rules, exactly as on the page they signed (legal answer A2).
      ...(input.proposalUrl ? [BUILD_REFUND_SUMMARY] : []),
    ],
    button: input.proposalUrl
      ? { label: t("openProposal"), url: input.proposalUrl }
      : input.verifyUrl ? undefined : { label: t("open"), url: portalLink },
    notes: input.verifyUrl ? [`${t("verify")}: ${input.verifyUrl}`] : [],
  });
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
