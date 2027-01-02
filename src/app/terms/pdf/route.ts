// The Terms of Service as a PDF (/terms/pdf), to keep.
import { termsText, TERMS_VERSION } from "@/lib/agreements/proposal-docs";
import { pdfAnswer, textPdf } from "@/lib/agreements/text-pdf";

export async function GET() {
  return pdfAnswer(await textPdf(`MioDio Terms of Service, ${TERMS_VERSION}`, termsText()), "miodio-terms-of-service.pdf");
}
