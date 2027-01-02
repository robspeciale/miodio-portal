// The documents a client signs on the proposal link page (sign-and-pay
// flow, step 3), with the same words miodio-sign used:
//   1. the Proposal (this quote: purpose, scope, deliverables, timeline, price);
//   2. the MioDio Mutual Non-Disclosure Agreement, filled in per proposal;
//   3. the MioDio Terms of Service.
// One electronic signature signs all three (the acceptance block below).
// Before that, the signer agrees to use electronic records (the "Before you
// sign" disclosure).
//
// Every signature stores the version and SHA-256 fingerprint of what was
// signed, so change a VERSION whenever its words change.
// Pure functions: tested in tests/proposal-docs.test.ts.
import { BUILD_REFUND_SUMMARY } from "../legal/words";
import { listMarkdown } from "./list-sections";
import { createHash } from "node:crypto";
import { NDA_TEMPLATE } from "./proposal-docs/nda-template";
import { TERMS_OF_SERVICE } from "./proposal-docs/terms-of-service";

export const NDA_VERSION = "2026-12-10"; // the template's version in miodio-sign
export const TERMS_VERSION = "Effective December 1, 2026";
// "Last updated:" in the Terms. Fixed (not "today"), so the Terms'
// fingerprint stays the same from day to day.
export const TERMS_LAST_UPDATED = "2026-12-13";
// The "Before you sign" disclosure's version (miodio-sign's), stored with each consent.
export const DISCLOSURE_VERSION = "erd-2026-12-11";
// Where the Terms link points: the portal's own page (src/app/terms).
export const TERMS_PATH = "/terms";

// Who signs for MioDio, on every proposal.
export const COUNTERSIGNER = { company: "MioDio LLC", name: "Robert Speciale", title: "Managing Member" } as const;

export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// "2026-12-13" -> "December 13, 2026".
export function longDate(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}

// Today in New York, as "YYYY-MM-DD" (MioDio is in Florida).
export const todayInNewYork = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
// The New York day of a saved moment, as "YYYY-MM-DD". Saved times are in
// UTC, where an evening in Florida is already the next day.
export const dayInNewYork = (iso: string) => todayInNewYork(new Date(iso));

// What the documents need to know about the proposal.
export type ProposalFacts = {
  proposalNumber: number;
  title: string;
  purpose: string | null;
  scope: string | null;
  deliverables: string | null; // what is included
  notIncluded?: string | null;
  timeline: string | null;
  // An online order: the words next to each box, and when MioDio signs.
  confirmations?: string[] | null;
  signNote?: string | null;
  totalCents: number;
  depositPercent: number;
  allowPayInFull: boolean;
  // items: the price of each part inside a package.
  lines: { description: string; quantity: number; unitPriceCents: number; items?: { name: string; cents: number }[] | null }[];
  signerName: string;
  signerTitle: string | null;
  signerEmail: string;
  clientLegalName: string;
  clientEntity: string | null;
  clientAddress: string | null;
};

// The NDA with every blank filled. Throws when a blank is left (for
// example a company with no entity type), so it is never shown half done.
type NdaFacts = Pick<ProposalFacts, "clientAddress" | "clientLegalName" | "signerEmail" | "clientEntity" | "signerName" | "signerTitle" | "purpose">;
export function fillNda(p: NdaFacts, effectiveDate: string): string {
  const replacements: Record<string, string> = {
    "[EFFECTIVE DATE]": longDate(effectiveDate),
    "[OTHER PARTY ADDRESS]": p.clientAddress ?? "",
    "[OTHER PARTY COMPANY]": p.clientLegalName,
    "[OTHER PARTY EMAIL FOR NOTICES]": p.signerEmail,
    "[OTHER PARTY ENTITY TYPE AND STATE]": p.clientEntity ?? "",
    "[OTHER PARTY NAME]": p.signerName,
    "[OTHER PARTY TITLE]": p.signerTitle ?? "",
    "[PURPOSE OF DISCUSSIONS]": p.purpose ?? "",
  };
  // The fill-in checklist is for whoever fills the template, not the client.
  let text = NDA_TEMPLATE.replace(/^> \*\*FILL-IN CHECKLIST[^\n]*\n\n/m, "");
  // One signature on the page signs this NDA too (miodio-sign's wording).
  const signatures = text.indexOf("## Signatures");
  if (signatures >= 0) {
    text = text.slice(0, signatures) + [
      "## Signatures",
      "",
      `This Agreement is signed electronically. The Other Party signs it with the one electronic signature of ${p.signerName}${p.signerTitle ? `, ${p.signerTitle}` : ""}, on the Acceptance and Signature page of this document, and it takes effect when the Other Party signs, whether or not the Other Party pays or MioDio starts work. MioDio LLC signs this Agreement through its Managing Member, whose signature appears on the Acceptance and Signature page. The date and time of signing are in the attached signature certificate. Each Party acknowledges that it has read and understands this Agreement, including Section 12.3 (Jury Trial Waiver).`,
      "",
    ].join("\n");
  }
  for (const [blank, raw] of Object.entries(replacements)) {
    // Each blank sits inside one line of bold text, so a value typed on
    // several lines (an address) is joined with commas: a line break would
    // end the bold early and show stray ** marks.
    const value = raw.trim().split(/\s*\n\s*/).filter(Boolean).join(", ");
    if (!value.trim()) throw new Error(`NDA blank left unfilled: ${blank}`);
    text = text.split(blank).join(value);
  }
  const left = text.match(/\[[A-Z][A-Z ,]+\]/);
  if (left) throw new Error(`NDA blank left unfilled: ${left[0]}`);
  return text;
}

// What a proposal still needs before its NDA can be filled (the team page
// shows this before "Issue proposal"). Empty = ready.
export function ndaMissing(p: Pick<ProposalFacts, "signerTitle" | "clientEntity" | "clientAddress" | "purpose">): string[] {
  const missing: string[] = [];
  if (!p.signerTitle?.trim()) missing.push("signerTitle");
  if (!p.clientEntity?.trim()) missing.push("clientEntity");
  if (!p.clientAddress?.trim()) missing.push("clientAddress");
  if (!p.purpose?.trim()) missing.push("purpose");
  return missing;
}

// The Terms of Service, with "Last updated" filled in.
export const termsText = () => TERMS_OF_SERVICE.split("[date posted]").join(longDate(TERMS_LAST_UPDATED));

// The acceptance block above the signature (miodio-sign's wording). An
// online order adds the boxes the client ticked, word for word, and when
// MioDio signs, so both are part of what was signed.
export function acceptanceText(p: Pick<ProposalFacts, "confirmations" | "signNote"> = {}): string[] {
  return [
    "By checking the boxes above and signing below, Client:",
    "(a) accepts this Proposal, including its scope, price and payment terms;",
    "(b) agrees to the MioDio Mutual Non-Disclosure Agreement shown above, which takes effect when Client signs, whether or not Client pays or MioDio starts work;",
    `(c) agrees to the MioDio Terms of Service, ${TERMS_VERSION}, linked above;`,
    "(d) confirms that the person signing has authority to bind Client; and",
    "(e) agrees that this one electronic signature signs all three documents, and that electronic signatures and records are valid and binding under 15 U.S.C. 7001 et seq. and Section 668.50, Florida Statutes.",
    ...(p.confirmations?.length ? [`Client also checked each of these boxes: ${p.confirmations.map((c) => `"${c}"`).join(" ")}`] : []),
    ...(p.signNote?.trim() ? [p.signNote.trim()] : []),
    "If these documents conflict, the NDA controls confidentiality, this Proposal controls scope, price and schedule, and the Terms of Service control everything else.",
  ];
}

// The "Before you sign" disclosure (miodio-sign's built-in wording).
export function disclosureSections(contact: string): { heading: string; text: string }[] {
  const sender = COUNTERSIGNER.company;
  return [
    { heading: "Using electronic records and signatures", text: `${sender} asks you to receive this document and sign it electronically instead of on paper. If you agree, your electronic signature has the same effect as a handwritten one, and the documents you receive this way count as delivered to you in writing.` },
    { heading: "You can choose paper instead", text: `You do not have to agree. To sign on paper instead, or to ask for a paper copy of any document after signing, contact ${contact}. You can get a paper copy on request at no charge.` },
    { heading: "Withdrawing your agreement", text: `You can withdraw this agreement at any time by emailing ${contact}, or before you sign by declining. Withdrawing does not undo a signature you already gave; it stops future records from being sent to you electronically.` },
    { heading: "What you need", text: "A current web browser and any PDF reader, on a device that can save files. You can download the signed document as soon as everyone has signed, and you will also receive it by email, so keep your email address up to date with the sender. Download and keep the signed copy: it is your record." },
    { heading: "This agreement covers", text: "This document and the notices about it that are sent to you through this site." },
  ];
}
export const CONSENT_STATEMENT =
  "I have read the disclosure above, I can open and save PDF files on this device, and I agree to use electronic records and signatures for this document.";

// Money as "$1,234.50".
export const usd = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The Proposal as text, in a fixed layout, so its fingerprint names
// exactly what was accepted.
export function proposalText(p: ProposalFacts): string {
  const part = (heading: string, body: string | null) => (body?.trim() ? `## ${heading}\n\n${body.trim()}\n\n` : "");
  const lines = p.lines
    .flatMap((l) => [`- ${l.description}${l.quantity !== 1 ? ` (x${l.quantity})` : ""}: ${usd(l.unitPriceCents * l.quantity)}`,
      ...(l.items ?? []).map((i) => `- Part of it: ${i.name}: ${usd(i.cents)}${l.quantity !== 1 ? " each" : ""}`)])
    .join("\n");
  const deposit = Math.round((p.totalCents * p.depositPercent) / 100);
  return `# Proposal MD-${p.proposalNumber}: ${p.title}\n\nPrepared for ${p.clientLegalName}.\n\n` +
    part("Purpose", p.purpose) + part("Scope", p.scope) + part("Timeline", p.timeline) +
    part("Included", listMarkdown(p.deliverables)) + part("Not included", listMarkdown(p.notIncluded ?? null)) +
    `## Price\n\n${lines}\n\nTotal: ${usd(p.totalCents)}. Deposit due at signing: ${usd(deposit)} (${p.depositPercent}%)` +
    `${p.allowPayInFull ? ", or the full amount" : ""}.` +
    `${p.depositPercent < 100 ? " The rest is due when MioDio sends the notice that the work is ready, and before MioDio hands over the work." : ""}\n\n` +
    `## Refunds\n\n**${BUILD_REFUND_SUMMARY}**\n`;
}

// The signed record: the three documents and the acceptance, as one text.
// Its SHA-256 goes into the database with the signature.
export function signedBundle(p: ProposalFacts, effectiveDate: string) {
  const body = [
    proposalText(p),
    `# EXHIBIT A: MioDio Mutual Non-Disclosure Agreement (version ${NDA_VERSION})\n\n${fillNda(p, effectiveDate)}`,
    `# EXHIBIT B: MioDio Terms of Service (${TERMS_VERSION})\n\n${termsText()}`,
    `# Acceptance and Signature\n\n${acceptanceText(p).join("\n\n")}`,
  ].join("\n\n---\n\n");
  return {
    title: `Proposal MD-${p.proposalNumber}, NDA and Terms of Service`,
    body,
    sha256: sha256Hex(body),
    // Each document's version and fingerprint, kept with the signature.
    versions: {
      proposal: sha256Hex(proposalText(p)),
      nda: { version: NDA_VERSION, sha256: sha256Hex(fillNda(p, effectiveDate)), effectiveDate },
      terms: { version: TERMS_VERSION, sha256: sha256Hex(termsText()) },
    },
  };
}
