// The signed agreement as a PDF, made with pdf-lib (pure JavaScript, no
// browser or outside service). The PDF holds:
//   1. the frozen agreement text, word for word, on US Letter pages;
//   2. the signature: the typed name and, when drawn, the drawn mark;
//   3. a last page, the signing record: every event (sent, viewed,
//      consented, signed) with its time, person, IP address and device, and
//      the SHA-256 fingerprint of the text that was signed.
//
// Pure function: it gets everything it prints and returns the bytes. The
// caller stores and sends them (src/lib/agreements/after-sign.ts).
import { buildDesignedPdf } from "./pdf-design";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type PdfEvent = {
  event: string;           // sent, viewed, consented, signed, downloaded
  at: string;              // ISO time
  who: string | null;      // email, or null for the server
  ip: string | null;
  ipSource: string | null; // portal_signed, edge, reported
  userAgent: string | null;
};

export type PdfInput = {
  contractId: string;
  title: string;
  body: string;            // the frozen text
  sha256: string;          // its fingerprint
  clientCompany: string;
  signature: {
    typedName: string;
    method: "typed" | "drawn" | "uploaded";
    // The signature picture (data URL): drawn, uploaded, or the typed name
    // drawn in a handwriting style. Printed whenever present.
    drawnPng: string | null;
    signedAt: string;
    email: string | null;
    consentVersion: string;
  };
  events: PdfEvent[];
  // One-link proposals: MioDio's adopted countersignature, printed beside
  // the client's.
  countersign?: { png: string | null; name: string; title: string; date: string };
  // Sealed files: the seal certificate's fingerprint and where to check it.
  seal?: { certSha256: string; verifyUrl: string };
  // One-link proposals: what the cover and the Acceptance page show.
  proposal?: {
    number: string;          // "MD-1001"
    title: string;           // the proposal's own title ("Website rebuild")
    signer: { name: string; title: string | null; email: string | null };
    client: { name: string; entity: string | null };
    totalCents: number;
    termsVersion?: string;
    // An online order: each box the client ticked, and when.
    confirmations?: { text: string; at: string }[];
    boxesCoverAll?: boolean; // one of those boxes agrees to all three documents
    // Each document's version and fingerprint, as kept with the signature.
    documents?: { title: string; version: string; sha256: string }[];
  };
};

// US Letter, with 54pt (3/4 inch) margins.
const PAGE: [number, number] = [612, 792];
const MARGIN = 54;
const WIDTH = PAGE[0] - MARGIN * 2;

// The built-in PDF fonts only know the "WinAnsi" characters (Latin letters
// and common punctuation). Anything else (an emoji, Chinese) would stop the
// PDF, so it becomes "?". The text itself is unchanged in the database; the
// fingerprint is always of the database text.
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
export function pdfSafe(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "\t") out += "    ";
    else if (ch === "\r") continue; // a Windows line end's first half: nothing to draw
    else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(ch)) out += ch;
    else out += "?";
  }
  return out;
}

// Splits one paragraph into lines that fit the width, breaking at spaces
// (and inside a word only when the word alone is too long).
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    // A single word wider than the line: cut it into pieces.
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > width) {
      let cut = rest.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  lines.push(line);
  return lines;
}

// Writes text top to bottom, adding pages as needed.
export class Writer {
  page!: PDFPage;
  y = 0;
  constructor(private doc: PDFDocument, private fonts: { regular: PDFFont; bold: PDFFont }, private footer: string) {
    this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage(PAGE);
    this.y = PAGE[1] - MARGIN;
    // Every page carries the agreement id and fingerprint at the bottom.
    this.page.drawText(this.footer, { x: MARGIN, y: MARGIN / 2, size: 7, font: this.fonts.regular, color: rgb(0.4, 0.4, 0.4) });
  }
  space(points: number) {
    if (this.y - points < MARGIN) this.newPage();
    else this.y -= points;
  }
  paragraph(text: string, { size = 10, bold = false, gap = 4 } = {}) {
    const font = bold ? this.fonts.bold : this.fonts.regular;
    const lineHeight = size * 1.35;
    for (const line of wrap(pdfSafe(text), font, size, WIDTH)) {
      if (this.y - lineHeight < MARGIN) this.newPage();
      this.y -= lineHeight;
      this.page.drawText(line, { x: MARGIN, y: this.y, size, font, color: rgb(0.08, 0.09, 0.1) });
    }
    this.y -= gap;
  }
  // One line of the agreement text, which is written in simple Markdown:
  // "**bold**" words are drawn bold and the "**" marks are left out. The
  // line is wrapped to the page width word by word. A word can be part bold
  // ("**Agreement**\"" has a plain quote mark after it), so each word is
  // kept as pieces, each with its own font. `indent` moves the paragraph
  // right (list items).
  rich(text: string, { size = 10, gap = 4, indent = 0, allBold = false } = {}) {
    type Piece = { text: string; bold: boolean; w: number };
    const lineHeight = size * 1.35;
    const width = WIDTH - indent;
    const font = (b: boolean) => (b ? this.fonts.bold : this.fonts.regular);
    const measure = (t: string, b: boolean) => font(b).widthOfTextAtSize(t, size);
    const space = measure(" ", false);

    // 1. Words, each a list of pieces. Every "**" flips bold on or off.
    const words: Piece[][] = [];
    let bold = false;
    for (const raw of pdfSafe(text).split(" ")) {
      const word: Piece[] = [];
      raw.split("**").forEach((part, i) => {
        if (i > 0) bold = !bold;
        const b = allBold || bold;
        if (!part) return;
        // A piece wider than a whole line is cut with the plain wrap.
        for (const cut of wrap(part, font(b), size, width)) word.push({ text: cut, bold: b, w: measure(cut, b) });
      });
      if (word.length) words.push(word);
    }

    // 2. Lines: words go on the current line while they fit.
    const lines: Piece[][][] = [[]];
    let used = 0;
    for (const word of words) {
      const w = word.reduce((sum, p) => sum + p.w, 0);
      const line = lines[lines.length - 1];
      if (line.length && used + space + w > width) {
        lines.push([word]);
        used = w;
      } else {
        used += (line.length ? space : 0) + w;
        line.push(word);
      }
    }

    // 3. Draw them.
    for (const line of lines) {
      if (this.y - lineHeight < MARGIN) this.newPage();
      this.y -= lineHeight;
      let x = MARGIN + indent;
      for (const word of line) {
        for (const piece of word) {
          this.page.drawText(piece.text, { x, y: this.y, size, font: font(piece.bold), color: rgb(0.08, 0.09, 0.1) });
          x += piece.w;
        }
        x += space;
      }
    }
    this.y -= gap;
  }
  // A thin line across the page ("---" in the text).
  rule() {
    this.space(8);
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: PAGE[0] - MARGIN, y: this.y }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
    this.space(10);
  }
}

// Draws one line of the agreement text. The text is simple Markdown, so:
//   "# Title" / "## Section" / "### Part" become bold headings;
//   "---" becomes a thin line;
//   "- item" becomes a bullet point;
//   "**words**" become bold (see Writer.rich).
// Only the drawing changes: the text and its fingerprint stay as signed.
export function drawMarkdownLine(w: Writer, line: string) {
  const heading = /^(#{1,3})\s+(.*)$/.exec(line);
  if (heading) {
    const level = heading[1].length;
    w.space(level === 1 ? 10 : 6);
    w.rich(heading[2], { size: level === 1 ? 14 : level === 2 ? 12 : 11, allBold: true, gap: 6 });
  } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
    w.rule();
  } else if (/^\s*[-*]\s+/.test(line)) {
    w.rich(`•  ${line.replace(/^\s*[-*]\s+/, "")}`, { indent: 10 });
  } else {
    w.rich(line);
  }
}

// Turns "data:image/png;base64,...." into bytes (null if it is not one).
function pngBytes(dataUrl: string | null): Uint8Array | null {
  const prefix = "data:image/png;base64,";
  if (!dataUrl?.startsWith(prefix)) return null;
  return Uint8Array.from(Buffer.from(dataUrl.slice(prefix.length), "base64"));
}

// Draws a PNG data URL at most 220 x 70 points, keeping its shape. A broken
// picture never stops the PDF: the typed name below it still stands.
async function drawPng(doc: PDFDocument, w: Writer, dataUrl: string | null, fallback: string) {
  const png = pngBytes(dataUrl);
  if (!png) return;
  try {
    const image = await doc.embedPng(png);
    const scale = Math.min(220 / image.width, 70 / image.height, 1);
    const h = image.height * scale;
    if (w.y - h - 10 < MARGIN) w.newPage();
    w.y -= h + 4;
    w.page.drawImage(image, { x: MARGIN, y: w.y, width: image.width * scale, height: h });
    w.y -= 6;
  } catch {
    w.paragraph(fallback);
  }
}

export async function buildSignedPdf(input: PdfInput): Promise<Uint8Array> {
  return (await buildSignedPdfDocument(input)).save();
}

// The same PDF, unsaved, so it can be sealed (src/lib/agreements/seal).
export async function buildSignedPdfDocument(input: PdfInput): Promise<PDFDocument> {
  // The designed look (Geist fonts, logo, cover). If it cannot be made (a
  // font file missing on the server), the plain version below still is, so
  // a signed agreement always gets its PDF.
  try {
    return await buildDesignedPdf(input);
  } catch (e) {
    console.error("designed PDF failed, using the plain one", e instanceof Error ? e.message : e);
    return buildPlainPdfDocument(input);
  }
}

// The plain version: built-in Helvetica, no cover.
export async function buildPlainPdfDocument(input: PdfInput): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(input.title));
  doc.setSubject(`Signed agreement ${input.contractId}`);
  doc.setProducer("MioDio portal");
  doc.setCreator("MioDio portal");
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  const w = new Writer(doc, fonts, `Agreement ${input.contractId}  ·  SHA-256 ${input.sha256}`);

  // 1. The agreement text, line by line as frozen. Empty lines stay.
  w.paragraph(input.title, { size: 14, bold: true, gap: 10 });
  for (const paragraph of input.body.split(/\r?\n/)) {
    if (!paragraph.trim()) w.space(6);
    else drawMarkdownLine(w, paragraph);
  }

  // 2. The signature block.
  w.space(18);
  w.paragraph(`Signed for ${input.clientCompany}`, { size: 11, bold: true });
  await drawPng(doc, w, input.signature.drawnPng, "(signature picture could not be shown)");
  w.paragraph(`/s/ ${input.signature.typedName}`, { size: 13, bold: true });
  w.paragraph(`Signed electronically on ${input.signature.signedAt} (UTC)` +
    (input.signature.email ? ` by ${input.signature.email}` : "") +
    `, under electronic-signature consent version ${input.signature.consentVersion}.`);

  // 2b. MioDio's countersignature (one-link proposals).
  if (input.countersign) {
    w.space(14);
    w.paragraph("Signed for MioDio LLC", { size: 11, bold: true });
    if (input.countersign.png) await drawPng(doc, w, input.countersign.png, "(countersignature could not be shown)");
    else w.paragraph("SAMPLE (test proposal: no countersignature adopted)", { bold: true });
    w.paragraph(`${input.countersign.name}, ${input.countersign.title}`, { bold: true });
    w.paragraph(`Date signed by MioDio LLC: ${input.countersign.date}`);
  }

  // 3. The signing record, on its own last page.
  w.newPage();
  w.paragraph("Signing record", { size: 14, bold: true, gap: 8 });
  w.paragraph(`Agreement: ${input.title}`);
  w.paragraph(`Agreement id: ${input.contractId}`);
  w.paragraph(`SHA-256 fingerprint of the agreement text: ${input.sha256}`, { gap: 10 });
  w.paragraph("Anyone can check the text was not changed: the SHA-256 of the agreement text held by MioDio must equal the fingerprint above. Times are in UTC.", { size: 9, gap: 12 });
  if (input.seal) {
    w.paragraph("This file is sealed by MioDio LLC with a digital signature over the whole file, so any PDF reader shows if it was changed after sealing. " +
      `Seal certificate SHA-256: ${input.seal.certSha256}. Check this file at ${input.seal.verifyUrl}`, { size: 9, gap: 12 });
  }
  for (const e of input.events) {
    w.paragraph(`${e.event.toUpperCase()}  ·  ${e.at}`, { bold: true, gap: 1 });
    w.paragraph(`By: ${e.who ?? "MioDio portal (server)"}`, { size: 9, gap: 1 });
    w.paragraph(`IP address: ${e.ip ?? "not recorded"}${e.ipSource ? ` (${e.ipSource})` : ""}`, { size: 9, gap: 1 });
    w.paragraph(`Device: ${e.userAgent ?? "not recorded"}`, { size: 9, gap: 8 });
  }
  return doc;
}
