// The agreement of a Strategy Session, as one text: the Proposal, then the
// Nondisclosure Agreement and the Terms as its exhibits, then what they ticked
// and agreed to (the legal expert's answers A1 and A15: every purchase has a
// Proposal). It has the same layout as every MioDio proposal, so the signed
// PDF looks the same (agreements/pdf-design.ts). Its fingerprint is saved with
// the signature. Pure: tests/session-orders.test.ts.
import "server-only";
import { acceptanceText, dayInNewYork, fillNda, NDA_VERSION, sha256Hex, termsText, TERMS_VERSION, usd } from "../agreements/proposal-docs";
import { BINDING_NOTE, SESSION_PRICE_WORDS, SESSION_REFUND_SUMMARY } from "../legal/words";
import { baseCents, type Business, type Place, type SessionLine, type SessionSigned } from "./order";
import { lengthWords, PREP_POINTS } from "./prep";

export type AgreementFacts = {
  number: string; // "SS-1A2B3C4D"
  place: Place; address: string | null; minutes: number; lines: SessionLine[];
  name: string; email: string; business: Business;
  boxes: string[]; at: string;
};

const RESCHEDULING = PREP_POINTS.find((p) => p.title === "Rescheduling")!.text;

function proposalText(f: AgreementFacts): string {
  const onsite = f.place === "onsite";
  const list = (...items: string[]) => items.join("\n");
  const part = (heading: string, body: string) => `## ${heading}\n\n${body}`;
  return [
    `# Proposal ${f.number}: Strategy Session, ${f.place}`,
    `Prepared for ${f.business.company}.`,
    part("Purpose", "Map how the Client's business runs and recommend what to build first."),
    part("Included", list(
      `One Strategy Session of ${lengthWords(f.minutes)}, ${onsite ? `in person at ${f.address}` : "by video on Google Meet"}`,
      "A walk-through of how the Client's business runs today, using the Client's answers to the preparation questions",
      "A recommendation of what to build first",
      `A ${usd(150_000)} credit toward a build the Client buys within 30 days after the session`,
      ...(onsite ? ["MioDio's travel to the address above"] : []),
    )),
    part("Not included", list(
      "Building, setting up or changing anything",
      "More sessions, calls or visits",
      "Fees from other companies, such as AI, apps, hosting and phone services",
      "Any business result",
    )),
    part("Timeline", list(
      "The session is at the time the Client chooses. If the Client pays by bank, the Client chooses it after the payment clears.",
      RESCHEDULING,
    )),
    part("Price", `${f.lines.map((l) => `- ${l.description}: ${usd(l.amount_cents)}`).join("\n")}\n\nTotal: ${usd(baseCents(f.lines))}. Paid in full before the session, plus any sales tax.\n\n${SESSION_PRICE_WORDS}\n\n**${SESSION_REFUND_SUMMARY}**`),
  ].join("\n\n");
}

export function sessionAgreement(f: AgreementFacts): Pick<SessionSigned, "title" | "sha256" | "documents"> & { body: string } {
  const proposal = proposalText(f);
  const nda = fillNda({
    clientAddress: f.business.address, clientLegalName: f.business.company, clientEntity: f.business.entity,
    signerEmail: f.email, signerName: f.name, signerTitle: f.business.title,
    purpose: "how the Other Party's business runs and what MioDio could build for it",
  }, dayInNewYork(f.at));
  const terms = termsText();
  const body = [
    proposal,
    `# EXHIBIT A: MioDio Nondisclosure Agreement (version ${NDA_VERSION})\n\n${nda}`,
    `# EXHIBIT B: MioDio Terms of Service (${TERMS_VERSION})\n\n${terms}`,
    `# Acceptance and Signature\n\n${acceptanceText({ confirmations: f.boxes, signNote: BINDING_NOTE }).join("\n\n")}`,
  ].join("\n\n---\n\n");
  return {
    title: `Proposal ${f.number}, Nondisclosure Agreement and Terms of Service`,
    body, sha256: sha256Hex(body),
    documents: [
      { title: `Proposal ${f.number}`, version: "as signed", sha256: sha256Hex(proposal) },
      { title: "MioDio Nondisclosure Agreement", version: NDA_VERSION, sha256: sha256Hex(nda) },
      { title: "MioDio Terms of Service", version: TERMS_VERSION, sha256: sha256Hex(terms) },
    ],
  };
}
