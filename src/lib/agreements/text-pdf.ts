// A document as a plain PDF, word for word, to read or keep before signing
// (the legal expert's answers A7 and A8: every document can be downloaded).
// It says on every page that it is not signed. The signed copy is made by
// pdf.ts.
import { PDFDocument, StandardFonts } from "pdf-lib";
import { drawMarkdownLine, pdfSafe, Writer } from "./pdf";

export async function textPdf(title: string, text: string, footer = "Copy to read and keep. Not signed."): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(title));
  doc.setProducer("MioDio portal");
  doc.setCreator("MioDio portal");
  const w = new Writer(doc, {
    regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold),
  }, `${pdfSafe(title)}  ·  ${footer}`);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) w.space(6);
    else drawMarkdownLine(w, line);
  }
  return doc.save();
}

// Shown in the browser, where it can be saved.
export const pdfAnswer = (bytes: Uint8Array, fileName: string) => new Response(Buffer.from(bytes), {
  headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${fileName}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
