// The proposal and its NDA as PDFs, to read or save BEFORE signing
// (/o/<code>/documents/proposal or /nda). They hold exactly the text that is
// signed on the page. Like the signed copy (../../pdf), this works only with
// the session cookie of this link.
import { fillNda, NDA_VERSION, proposalText, todayInNewYork } from "@/lib/agreements/proposal-docs";
import { proposalLabel } from "@/lib/agreements/proposal-link";
import { factsOf, readQuote, sessionKeys, sessionState } from "@/lib/agreements/proposal-server";
import { pdfAnswer, textPdf } from "@/lib/agreements/text-pdf";

export async function GET(_request: Request, { params }: RouteContext<"/o/[code]/documents/[doc]">) {
  const { code, doc } = await params;
  const keys = await sessionKeys(code);
  const session = keys ? await sessionState(keys) : null;
  const quote = session && !session.signed ? await readQuote(session.quote_id) : null;
  if (!quote || (doc !== "proposal" && doc !== "nda")) {
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  const label = proposalLabel(quote.proposal_number);
  return doc === "proposal"
    ? pdfAnswer(await textPdf(`Proposal ${label}`, proposalText(factsOf(quote))), `${label}-proposal.pdf`)
    : pdfAnswer(await textPdf(`MioDio Nondisclosure Agreement, version ${NDA_VERSION}`, fillNda(factsOf(quote), todayInNewYork())), `${label}-nda.pdf`);
}
