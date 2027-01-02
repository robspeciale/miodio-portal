// The designed signed-agreement PDF: MioDio's brand look (Geist fonts, Mio
// Ink and Cursor Blue, the logo), modeled on the proposal PDF miodio-sign
// made with WeasyPrint. It is drawn with pdf-lib, so no browser or outside
// program is needed on the server.
//
// What a one-link proposal's PDF holds, in order:
//   1. a dark cover page (logo, title, who it is prepared for, date);
//   2. the Proposal: numbered sections, the price table and a total box;
//   3. Exhibit A (the NDA) and Exhibit B (the Terms), each from a new page;
//   4. the Acceptance and Signature page: who signs, the ticked boxes, the
//      acceptance words, both signatures and each document's fingerprint;
//   5. the signing record: every event with its time, person, IP and device.
// Every page after the cover has the logo header and a "Page N of M"
// footer that also carries the agreement id and its SHA-256 fingerprint.
//
// Only the drawing is designed: the words are the signed text, line for
// line. The text is simple Markdown ("# heading", "**bold**", "- item"), and
// its marks are turned into formatting instead of being printed.
//
// Other (portal) agreements get the same look without the cover and the
// proposal-only parts.
import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import type { PdfInput } from "./pdf";

// ---------------------------------------------------------------------------
// Brand: colors, fonts and the logo (from the MioDio brand kit files).

const hex = (h: string): RGB => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  ink: hex("#0D0E11"),      // Mio Ink: text and the cover
  blue: hex("#0A84FF"),     // Cursor Blue: the one accent
  grey: hex("#646A75"),     // Dio Grey (light pages): labels, small print
  line: hex("#E1E2E6"),     // thin lines
  surface: hex("#F5F6F8"),  // the light box behind the acceptance words
  coverMuted: hex("#969CA8"),
  coverSoft: hex("#C9CDD6"),
  coverLine: hex("#333740"),
  white: rgb(1, 1, 1),
};

// The logo's three parts (from MioDio-Logo-Color.svg in the brand kit):
// "Mio", the cursor bar, and "Dio". Drawn as shapes, never retyped. Units
// are the SVG's; the word sits on y = 0 and is 4182 units wide.
const LOGO = {
  mio: "M0 -1000H226L520 -374.47L814 -1000H1040V0H828V-548.94L570 0H470L212 -548.94V0H0ZM2038 -380C2038 -127.84 1921 14 1713 14C1505 14 1388 -127.84 1388 -380C1388 -632.16 1505 -774 1713 -774C1921 -774 2038 -632.16 2038 -380ZM1114 -760H1326V0H1114ZM1832.36 -380C1832.36 -520.17 1791.18 -594 1713 -594C1634.82 -594 1593.64 -520.17 1593.64 -380C1593.64 -239.83 1634.82 -166 1713 -166C1791.18 -166 1832.36 -239.83 1832.36 -380ZM1114 -1078H1326V-866H1114Z",
  cursor: "M2134 -1078H2240V120H2134Z",
  dio: "M2344 0V-1000H2680C2992.48 -1000 3184 -810 3184 -500C3184 -190 2992.48 0 2680 0ZM4182 -380C4182 -127.84 4065 14 3857 14C3649 14 3532 -127.84 3532 -380C3532 -632.16 3649 -774 3857 -774C4065 -774 4182 -632.16 4182 -380ZM2556 -180H2670C2845.16 -180 2972 -314.4 2972 -500C2972 -685.6 2845.16 -820 2670 -820H2556ZM3258 -760H3470V0H3258ZM3976.36 -380C3976.36 -520.17 3935.18 -594 3857 -594C3778.82 -594 3737.64 -520.17 3737.64 -380C3737.64 -239.83 3778.82 -166 3857 -166C3935.18 -166 3976.36 -239.83 3976.36 -380ZM3258 -1078H3470V-866H3258Z",
  width: 4182,
  top: 1078, // how far the tallest part rises above the word's base line
};

// Draws the logo with its left edge at x and its top at `top`, `width`
// points wide. "color" is for light pages, "reversed" for the dark cover.
function drawLogo(page: PDFPage, x: number, top: number, width: number, kind: "color" | "reversed") {
  const scale = width / LOGO.width;
  const base = top - LOGO.top * scale; // the SVG's y = 0, in page points
  const mio = kind === "color" ? C.ink : C.white;
  const dio = kind === "color" ? hex("#8A8F99") : C.grey;
  page.drawSvgPath(LOGO.mio, { x, y: base, scale, color: mio });
  page.drawSvgPath(LOGO.cursor, { x, y: base, scale, color: C.blue });
  page.drawSvgPath(LOGO.dio, { x, y: base, scale, color: dio });
}

// Geist and Geist Mono (SIL Open Font License, src/assets/fonts). Read once
// per server, then kept.
const FONT_FILES = {
  regular: "Geist-Regular.ttf",
  medium: "Geist-Medium.ttf",
  semibold: "Geist-SemiBold.ttf",
  bold: "Geist-Bold.ttf",
  mono: "GeistMono-Regular.ttf",
  monoMedium: "GeistMono-Medium.ttf",
} as const;
type FontName = keyof typeof FONT_FILES;
type Fonts = Record<FontName, PDFFont>;
let fontBytes: Promise<Record<FontName, Uint8Array>> | null = null;
function loadFontBytes() {
  fontBytes ??= (async () => {
    const dir = path.join(process.cwd(), "src", "assets", "fonts");
    const entries = await Promise.all(
      (Object.keys(FONT_FILES) as FontName[]).map(async (name) => [name, new Uint8Array(await readFile(path.join(dir, FONT_FILES[name])))] as const),
    );
    return Object.fromEntries(entries) as Record<FontName, Uint8Array>;
  })().catch((e) => {
    fontBytes = null; // try again next time
    throw e;
  });
  return fontBytes;
}

// ---------------------------------------------------------------------------
// Page geometry (points; 72 points = 1 inch). US Letter.

const PAGE: [number, number] = [612, 792];
const LEFT = 54;                    // 0.75 in
const RIGHT = PAGE[0] - 50;         // 0.7 in right margin
const WIDTH = RIGHT - LEFT;
const TOP = PAGE[1] - 86;           // content starts below the header
const BOTTOM = 66;                  // content stops above the footer

// Text the fonts can draw: control characters (a Windows "\r", a tab)
// would show as boxes, so they become nothing or spaces.
export function cleanText(text: string): string {
  return text.replace(/\t/g, "    ").replace(/[\u0000-\u001f\u007f]/g, "");
}

// Times as people read them: "December 14, 2026" and "5:52 PM ET".
function nyDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}
function nyTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/New_York", timeZoneName: "short" });
}
const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---------------------------------------------------------------------------
// The writer: text top to bottom, new pages as needed.

type Piece = { text: string; bold: boolean; w: number };
type RichOptions = {
  size?: number; font?: FontName; boldFont?: FontName; color?: RGB;
  x?: number; width?: number; lineGap?: number; after?: number;
};

class Writer {
  page!: PDFPage;
  y = TOP;
  constructor(readonly doc: PDFDocument, readonly f: Fonts) {}

  newPage() {
    this.page = this.doc.addPage(PAGE);
    this.y = TOP;
  }
  // Makes room for `height` points, starting a new page when they do not fit.
  need(height: number) {
    if (this.y - height < BOTTOM) this.newPage();
  }
  gap(points: number) {
    this.y -= points;
  }

  width(text: string, size: number, font: FontName, tracking = 0) {
    return this.f[font].widthOfTextAtSize(text, size) + tracking * Math.max(0, [...text].length - 1);
  }
  // Text with extra space between the letters (labels in Geist Mono).
  tracked(text: string, x: number, y: number, size: number, font: FontName, color: RGB, tracking = 0, page = this.page) {
    if (!tracking) {
      page.drawText(text, { x, y, size, font: this.f[font], color });
      return;
    }
    for (const ch of text) {
      page.drawText(ch, { x, y, size, font: this.f[font], color });
      x += this.f[font].widthOfTextAtSize(ch, size) + tracking;
    }
  }

  // Splits text into lines of words; each word is pieces, so "**bold**"
  // can start or stop inside a word. Every "**" flips bold on or off.
  layout(text: string, o: Required<Pick<RichOptions, "size" | "font" | "boldFont" | "width">>): Piece[][][] {
    const fontOf = (b: boolean) => (b ? o.boldFont : o.font);
    const space = this.width(" ", o.size, o.font);
    const words: Piece[][] = [];
    let bold = false;
    for (const raw of cleanText(text).split(" ")) {
      const word: Piece[] = [];
      raw.split("**").forEach((part, i) => {
        if (i > 0) bold = !bold;
        if (!part) return;
        // A piece wider than a whole line is cut into pieces that fit.
        let rest = part;
        while (rest) {
          let cut = rest.length;
          while (cut > 1 && this.width(rest.slice(0, cut), o.size, fontOf(bold)) > o.width) cut--;
          word.push({ text: rest.slice(0, cut), bold, w: this.width(rest.slice(0, cut), o.size, fontOf(bold)) });
          rest = rest.slice(cut);
        }
      });
      if (word.length) words.push(word);
    }
    const lines: Piece[][][] = [[]];
    let used = 0;
    for (const word of words) {
      const w = word.reduce((sum, p) => sum + p.w, 0);
      const line = lines[lines.length - 1];
      if (line.length && used + space + w > o.width) {
        lines.push([word]);
        used = w;
      } else {
        used += (line.length ? space : 0) + w;
        line.push(word);
      }
    }
    return lines;
  }

  // Height that rich() would use for this text.
  measure(text: string, o: RichOptions = {}) {
    const size = o.size ?? 10;
    const lines = this.layout(text, { size, font: o.font ?? "regular", boldFont: o.boldFont ?? "semibold", width: o.width ?? WIDTH });
    return lines.length * size * (o.lineGap ?? 1.45) + (o.after ?? size * 0.55);
  }

  // Draws one paragraph of Markdown-ish text, wrapped to the width.
  rich(text: string, o: RichOptions = {}) {
    const size = o.size ?? 10;
    const font = o.font ?? "regular";
    const boldFont = o.boldFont ?? "semibold";
    const x0 = o.x ?? LEFT;
    const lineHeight = size * (o.lineGap ?? 1.45);
    const space = this.width(" ", size, font);
    for (const line of this.layout(text, { size, font, boldFont, width: o.width ?? WIDTH })) {
      this.need(lineHeight);
      this.y -= lineHeight;
      let x = x0;
      for (const word of line) {
        for (const p of word) {
          this.page.drawText(p.text, { x, y: this.y + size * 0.28, size, font: this.f[p.bold ? boldFont : font], color: o.color ?? C.ink });
          x += p.w;
        }
        x += space;
      }
    }
    this.y -= o.after ?? size * 0.55;
  }

  // A mono label in Cursor Blue, such as "02 / SCOPE" or "EXHIBIT A".
  eyebrow(text: string, color = C.blue) {
    this.need(14);
    this.y -= 9;
    this.tracked(text.toUpperCase(), LEFT, this.y, 7.5, "monoMedium", color, 0.9);
    this.y -= 7;
  }

  hline(y: number, color: RGB, thickness = 0.6, x1 = LEFT, x2 = RIGHT, page = this.page) {
    page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness, color });
  }
}

// ---------------------------------------------------------------------------
// Pieces of the design.

function drawCover(w: Writer, p: NonNullable<PdfInput["proposal"]>, signedAt: string) {
  w.newPage();
  const page = w.page;
  const [pw, ph] = PAGE;
  const x = 58; // 0.8 in
  page.drawRectangle({ x: 0, y: 0, width: pw, height: ph, color: C.ink });
  drawLogo(page, x, ph - 61, 150, "reversed");

  // The middle block, starting about 4.2 in from the top.
  let y = ph - 300;
  w.tracked("PROPOSAL AND AGREEMENT", x, y, 8.5, "mono", C.coverMuted, 1.2, page);
  y -= 22;
  const titleSize = p.title.length > 60 ? 28 : 36;
  const titleWidth = pw - x * 2;
  const lines = w.layout(p.title, { size: titleSize, font: "semibold", boldFont: "semibold", width: titleWidth });
  lines.forEach((line, i) => {
    y -= titleSize * (i === 0 ? 0.9 : 1.06);
    let lx = x;
    const space = w.width(" ", titleSize, "semibold");
    for (const word of line) {
      for (const piece of word) {
        page.drawText(piece.text, { x: lx, y, size: titleSize, font: w.f.semibold, color: C.white });
        lx += piece.w;
      }
      lx += space;
    }
    // The brand's blue full stop after the title.
    if (i === lines.length - 1) page.drawText(".", { x: lx - space, y, size: titleSize, font: w.f.semibold, color: C.blue });
  });
  y -= 30;
  page.drawRectangle({ x, y, width: 45, height: 4, color: C.blue });
  y -= 32;
  w.tracked("PREPARED FOR", x, y, 8, "mono", C.coverMuted, 1.2, page);
  y -= 22;
  page.drawText(cleanText(p.signer.name), { x, y, size: 16, font: w.f.semibold, color: C.white });
  y -= 18;
  page.drawText(cleanText(p.client.name), { x, y, size: 12, font: w.f.regular, color: C.coverSoft });

  // The cover's foot: who prepared it, the number and the date.
  const footY = 54;
  w.hline(footY + 16, C.coverLine, 0.6, x, pw - x, page);
  w.tracked(`PREPARED BY MIODIO LLC  |  PROPOSAL ${p.number}`, x, footY, 7.5, "mono", C.coverMuted, 0.8, page);
  const date = nyDate(signedAt).toUpperCase();
  w.tracked(date, pw - x - w.width(date, 7.5, "mono", 0.8), footY, 7.5, "mono", C.coverMuted, 0.8, page);
}

// The header and footer on every page but the cover, drawn once the page
// count is known.
function drawRunning(w: Writer, input: PdfInput, headLabel: string, skipFirst: boolean) {
  const pages = w.doc.getPages();
  pages.forEach((page, i) => {
    if (skipFirst && i === 0) return;
    const [, ph] = PAGE;
    // Header: the logo, and the proposal's number and title on the right.
    drawLogo(page, LEFT, ph - 34, 72, "color");
    let label = cleanText(headLabel).toUpperCase();
    while (label.length > 8 && w.width(label, 6.8, "mono", 0.5) > WIDTH - 100) label = `${label.slice(0, -2).trimEnd()}…`;
    w.tracked(label, RIGHT - w.width(label, 6.8, "mono", 0.5), ph - 52, 6.8, "mono", C.grey, 0.5, page);
    w.hline(ph - 60, C.ink, 0.75, LEFT, RIGHT, page);
    // Footer: who prepared it, the page number, and the agreement's id and
    // fingerprint (so any printed page can be matched to the record).
    w.hline(52, C.line, 0.6, LEFT, RIGHT, page);
    w.tracked("Prepared by MioDio LLC  |  miodiollc.com", LEFT, 40, 6.8, "mono", C.grey, 0.4, page);
    const n = `Page ${i + 1} of ${pages.length}`;
    w.tracked(n, RIGHT - w.width(n, 6.8, "mono", 0.4), 40, 6.8, "mono", C.grey, 0.4, page);
    const id = `Agreement ${input.contractId}  ·  SHA-256 ${input.sha256}`;
    page.drawText(id, { x: LEFT, y: 28, size: 5.2, font: w.f.mono, color: hex("#9AA0AA") });
  });
}

// A heading with a little room kept for at least two lines after it.
function heading(w: Writer, text: string, size: number, before: number) {
  w.need(before + size * 1.3 + 30);
  w.gap(before);
  w.rich(text, { size, font: "semibold", boldFont: "semibold", lineGap: 1.2, after: size * 0.4 });
}

// The deliverables as numbered cards, two to a row (Grok's bot grid). A
// line written "Name: what it does" shows the name bold and the rest
// under it; any other line is all name.
export function splitItem(line: string): { name: string; text: string } {
  const clean = line.replace(/^\s*[-*]\s+/, "").trim();
  const m = /^(.{1,80}?):\s+(.+)$/.exec(clean);
  return m ? { name: m[1].trim(), text: m[2].trim() } : { name: clean, text: "" };
}
function itemGrid(w: Writer, items: string[]) {
  const gutter = 22;
  const colWidth = (WIDTH - gutter) / 2;
  const numberWidth = 16;
  const inner = colWidth - numberWidth;
  const cell = (item: { name: string; text: string }) =>
    w.measure(item.name, { size: 10.2, font: "semibold", width: inner, after: 0, lineGap: 1.3 }) +
    (item.text ? 3 + w.measure(item.text, { size: 8.6, width: inner, after: 0, lineGap: 1.42 }) : 0);
  const parsed = items.map(splitItem);
  w.gap(2);
  for (let i = 0; i < parsed.length; i += 2) {
    const pair = parsed.slice(i, i + 2);
    const h = Math.max(...pair.map(cell)) + 16;
    w.need(h);
    const top = w.y;
    pair.forEach((item, j) => {
      const x = LEFT + j * (colWidth + gutter);
      // A thin line over each card, and its number in Cursor Blue.
      w.hline(top, C.line, 0.6, x, x + colWidth);
      w.page.drawText(String(i + j + 1), { x, y: top - 14.5, size: 7.5, font: w.f.monoMedium, color: C.blue });
      w.y = top - 3;
      w.rich(item.name, { size: 10.2, font: "semibold", boldFont: "semibold", x: x + numberWidth, width: inner, after: 0, lineGap: 1.3 });
      if (item.text) {
        w.gap(3);
        w.rich(item.text, { size: 8.6, color: C.grey, x: x + numberWidth, width: inner, after: 0, lineGap: 1.42 });
      }
    });
    w.y = top - h;
  }
  w.gap(6);
}

// The price lines as a table, and the total in a dark box.
function priceTable(w: Writer, rows: { name: string; amount: string }[]) {
  const size = 9.8;
  // The table and the total box under it stay on one page when they fit.
  w.need(Math.min(rows.length * 24 + 120, TOP - BOTTOM));
  w.gap(4);
  for (const r of rows) {
    const h = w.measure(r.name, { size, width: WIDTH - 110, after: 0 }) + 10;
    w.need(h);
    w.hline(w.y, C.line);
    w.gap(3);
    const top = w.y;
    w.rich(r.name, { size, width: WIDTH - 110, after: 0 });
    w.page.drawText(r.amount, { x: RIGHT - w.width(r.amount, size, "mono"), y: top - size * 1.45 + size * 0.28, size, font: w.f.mono, color: C.ink });
    w.gap(7);
  }
  w.hline(w.y, C.line);
  w.gap(14);
}

function totalBox(w: Writer, total: string, rest: string) {
  const innerWidth = WIDTH - 40;
  const restHeight = w.measure(rest, { size: 9.5, width: innerWidth, after: 0, color: C.white });
  const h = 18 + 10 + 30 + restHeight + 12;
  w.need(h + 8);
  const top = w.y;
  w.page.drawRectangle({ x: LEFT, y: top - h, width: WIDTH, height: h, color: C.ink });
  w.page.drawRectangle({ x: LEFT, y: top - h, width: 4, height: h, color: C.blue });
  w.tracked("TOTAL", LEFT + 22, top - 22, 7.2, "mono", C.coverMuted, 1.1);
  w.page.drawText(total, { x: LEFT + 22, y: top - 52, size: 24, font: w.f.semibold, color: C.white });
  w.y = top - 60;
  w.rich(rest, { size: 9.5, x: LEFT + 22, width: innerWidth, color: C.coverSoft, after: 0 });
  w.y = top - h - 14;
}

// One signature: the picture over a line, a label under it, and the date
// on its own line to the right.
async function signatureBlock(w: Writer, png: string | null, fallback: string, label: string, date: string) {
  const sigWidth = 250;
  const dateX = LEFT + 290;
  w.need(110);
  const lineY = w.y - 64;
  const bytes = pngBytes(png);
  let drew = false;
  if (bytes) {
    try {
      const image = await w.doc.embedPng(bytes);
      const scale = Math.min(220 / image.width, 56 / image.height, 1);
      w.page.drawImage(image, { x: LEFT + 4, y: lineY + 4, width: image.width * scale, height: image.height * scale });
      drew = true;
    } catch {
      // A broken picture never stops the PDF: the label and record stand.
    }
  }
  if (!drew) {
    // No picture: the typed signature (or the SAMPLE note), kept inside the
    // signature line's width.
    const size = fallback.length > 40 ? 9 : 12;
    w.y = lineY + 6 + w.measure(fallback, { size, width: sigWidth - 8, after: 0, lineGap: 1.25 });
    w.rich(fallback, { size, x: LEFT + 4, width: sigWidth - 8, font: "semibold", after: 0, lineGap: 1.25 });
  }
  w.hline(lineY, C.ink, 1.1, LEFT, LEFT + sigWidth);
  w.page.drawText(cleanText(date), { x: dateX, y: lineY + 5, size: 9.6, font: w.f.regular, color: C.ink });
  w.hline(lineY, C.ink, 1.1, dateX, RIGHT);
  w.y = lineY - 2;
  w.rich(label, { size: 7.8, color: C.grey, width: sigWidth, after: 0, lineGap: 1.35 });
  const labelBottom = w.y;
  w.y = lineY - 2;
  w.rich("Date signed", { size: 7.8, color: C.grey, x: dateX, width: RIGHT - dateX, after: 0 });
  w.y = Math.min(labelBottom, w.y) - 16;
}

function pngBytes(dataUrl: string | null): Uint8Array | null {
  const prefix = "data:image/png;base64,";
  if (!dataUrl?.startsWith(prefix)) return null;
  return Uint8Array.from(Buffer.from(dataUrl.slice(prefix.length), "base64"));
}

// A two-column row: a grey label and its value.
function factRow(w: Writer, label: string, value: string, o: { mono?: boolean; labelWidth?: number } = {}) {
  const lw = o.labelWidth ?? 92;
  const top = w.y;
  w.rich(label, { size: 8.8, color: C.grey, width: lw - 8, after: 0, lineGap: 1.5 });
  const leftBottom = w.y;
  w.y = top;
  w.rich(value, { size: 8.8, x: LEFT + lw, width: WIDTH - lw, after: 0, lineGap: 1.5, font: o.mono ? "mono" : "regular" });
  w.y = Math.min(leftBottom, w.y) - 2;
}

// ---------------------------------------------------------------------------
// The agreement text (Markdown) in the designed look.

type Mode = "proposal" | "exhibit" | "plain";

// The parts of the acceptance page, drawn when its heading is reached.
async function acceptancePage(w: Writer, input: PdfInput, words: string[]) {
  const p = input.proposal!;
  w.newPage();
  w.eyebrow("ACCEPTANCE");
  heading(w, "Acceptance and Signature", 17, 2);
  w.gap(2);
  factRow(w, "Client", `${p.client.name}${p.client.entity ? `, ${p.client.entity}` : ""}`);
  factRow(w, "Signer", `${p.signer.name}${p.signer.title ? `, ${p.signer.title}` : ""}${p.signer.email ? ` (${p.signer.email})` : ""}`);
  factRow(w, "Proposal", p.number, { mono: true });
  factRow(w, "Price", usd(p.totalCents));
  w.gap(8);
  w.rich("The signer ticked each box below before signing. The time of signing is in the signing record at the end of this file.", { size: 7.8, color: C.grey, after: 4 });
  for (const statement of [
    ...(p.confirmations ?? []).map((c) => `${c.text} (Checked at ${nyTime(c.at)}, ${nyDate(c.at)}.)`),
    // Their boxes cover all three documents; older ones had a box for each.
    ...(p.boxesCoverAll ? [] : [
      "I have read and agree to the MioDio Mutual Non-Disclosure Agreement (Exhibit A), which takes effect when I sign.",
      `I have read and agree to the MioDio Terms of Service${p.termsVersion ? `, ${p.termsVersion}` : ""} (Exhibit B).`,
    ]),
  ]) {
    w.need(16);
    const top = w.y;
    // A ticked box, drawn as lines (no special characters needed).
    w.page.drawRectangle({ x: LEFT, y: top - 12, width: 9, height: 9, borderColor: C.ink, borderWidth: 0.8 });
    w.page.drawLine({ start: { x: LEFT + 1.8, y: top - 7.6 }, end: { x: LEFT + 3.9, y: top - 10 }, thickness: 1.1, color: C.blue });
    w.page.drawLine({ start: { x: LEFT + 3.9, y: top - 10 }, end: { x: LEFT + 7.6, y: top - 4.6 }, thickness: 1.1, color: C.blue });
    w.rich(statement, { size: 8.8, x: LEFT + 15, width: WIDTH - 15, after: 3 });
  }
  w.gap(6);

  // The acceptance words in a light box with a dark rule on top.
  const inner = WIDTH - 28;
  const h = words.reduce((sum, t) => sum + w.measure(t, { size: 8.8, width: inner, after: 3, lineGap: 1.42 }), 0) + 18;
  w.need(h + 6);
  const top = w.y;
  w.page.drawRectangle({ x: LEFT, y: top - h, width: WIDTH, height: h, color: C.surface });
  w.hline(top, C.ink, 2);
  w.y = top - 8;
  for (const t of words) w.rich(t, { size: 8.8, x: LEFT + 14, width: inner, after: 3, lineGap: 1.42 });
  w.y = top - h - 26;

  // Both signatures.
  const s = input.signature;
  await signatureBlock(w, s.drawnPng, `/s/ ${s.typedName}`,
    `Signature of ${s.typedName}, for ${p.client.name}. Signed electronically${s.email ? ` by ${s.email}` : ""} at ${nyTime(s.signedAt)} (consent version ${s.consentVersion}).`,
    nyDate(s.signedAt));
  if (input.countersign) {
    const cs = input.countersign;
    await signatureBlock(w, cs.png, "SAMPLE (test proposal: no countersignature adopted)",
      `Signed for MioDio LLC by ${cs.name}, ${cs.title}.`, cs.date);
  }

  // What this one signature covers, with each document's fingerprint.
  if (p.documents?.length) {
    w.gap(4);
    w.rich("Documents this signature covers (SHA-256 of each document's text):", { size: 7.4, color: C.grey, after: 2 });
    for (const d of p.documents) {
      w.need(12);
      const rowTop = w.y;
      w.rich(d.title, { size: 7, color: C.grey, width: 150, after: 0, lineGap: 1.4 });
      const a = w.y;
      w.y = rowTop;
      w.rich(d.version, { size: 7, color: C.grey, x: LEFT + 155, width: 85, after: 0, lineGap: 1.4 });
      const b = w.y;
      w.y = rowTop;
      w.rich(d.sha256, { size: 6.2, color: C.grey, x: LEFT + 245, width: WIDTH - 245, font: "mono", after: 0, lineGap: 1.6 });
      w.y = Math.min(a, b, w.y) - 2;
    }
  }
}

async function drawBody(w: Writer, input: PdfInput) {
  const lines = input.body.split(/\r?\n/);
  let mode: Mode = input.proposal ? "proposal" : "plain";
  let section = 0;
  let inPrice = false;
  // Included ("Deliverables" on older proposals), Not included and Timeline are
  // typed one item per line: drawn as a list.
  let listSection = false;
  let gridSection = false; // Included: a grid when there is more than one
  let priceRows: { name: string; amount: string }[] = [];
  const flushPrice = () => {
    if (priceRows.length) priceTable(w, priceRows);
    priceRows = [];
  };
  const bodySize = () => (mode === "proposal" ? 10.2 : 9.2);
  const nextText = (i: number) => lines.slice(i + 1).find((l) => l.trim()) ?? "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);

    // Price lines ("- Name: $100.00") become a table while in the Price part.
    const price = inPrice ? /^-\s+(.*):\s+(\$[\d,]+\.\d\d)\s*$/.exec(line) : null;
    if (price) {
      priceRows.push({ name: price[1], amount: price[2] });
      continue;
    }
    flushPrice();

    if (h && h[1] === "#") {
      const text = h[2];
      inPrice = false;
      listSection = false;
      gridSection = false;
      if (input.proposal && /^Acceptance and Signature\b/.test(text)) {
        // The rest of the text is the acceptance words.
        const words = lines.slice(i + 1).filter((l) => l.trim() && !/^\s*-{3,}\s*$/.test(l));
        await acceptancePage(w, input, words);
        return;
      }
      const exhibit = /^EXHIBIT ([A-Z0-9]+):\s*(.*)$/.exec(text);
      if (exhibit) {
        mode = "exhibit";
        w.newPage();
        w.eyebrow(`EXHIBIT ${exhibit[1]}`);
        w.rich(exhibit[2], { size: 8.2, color: C.grey, after: 8 });
        continue;
      }
      const proposalTitle = /^Proposal (MD-\d+|SS-[0-9A-F]+):\s*(.*)$/.exec(text);
      if (mode === "proposal" && proposalTitle) {
        w.eyebrow(`PROPOSAL ${proposalTitle[1]}`);
        heading(w, proposalTitle[2], 20, 2);
        continue;
      }
      heading(w, text, mode === "proposal" ? 20 : 14.5, mode === "exhibit" ? 4 : 10);
      continue;
    }
    if (h && h[1] === "##") {
      if (mode === "proposal") {
        section++;
        inPrice = /^Price$/i.test(h[2].trim());
        listSection = /^(Deliverables|Included|Not included|Timeline)$/i.test(h[2].trim());
        gridSection = /^(Deliverables|Included)$/i.test(h[2].trim());
        // The Price heading stays with its table and total box.
        const priceLines = inPrice ? lines.slice(i + 1).findIndex((l) => /^Total:/.test(l)) : 0;
        w.need(inPrice ? 175 + Math.max(0, priceLines) * 12 : 100);
        w.gap(section === 1 ? 6 : 12);
        w.eyebrow(`${String(section).padStart(2, "0")} / ${inPrice ? "INVESTMENT" : h[2]}`);
        heading(w, h[2], 17, 0);
      } else {
        heading(w, h[2], mode === "exhibit" ? 10.8 : 11.5, 8);
      }
      continue;
    }
    if (h) {
      heading(w, h[2], 10, 6);
      continue;
    }
    // "---" between the parts: the next part starts its own page anyway.
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      if (!/^#\s+(EXHIBIT|Acceptance and Signature)/.test(nextText(i))) {
        w.need(16);
        w.gap(6);
        w.hline(w.y, C.line);
        w.gap(8);
      }
      continue;
    }
    // The total line under the price table.
    const total = inPrice ? /^Total:\s+(\$[\d,]+\.\d\d)\.\s*(.*)$/.exec(line) : null;
    if (total) {
      totalBox(w, total[1], total[2]);
      continue;
    }
    // Included: all the lines up to the next heading, as a grid.
    if (gridSection && mode === "proposal") {
      const items: string[] = [];
      let j = i;
      while (j < lines.length && !/^#/.test(lines[j]) && !/^\s*-{3,}\s*$/.test(lines[j])) {
        if (lines[j].trim()) items.push(lines[j]);
        j++;
      }
      gridSection = false;
      if (items.length > 1) {
        itemGrid(w, items);
        i = j - 1;
        continue;
      }
    }
    // Lists and quotes: a hanging indent.
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line) ?? (listSection && mode === "proposal" ? /^\s*(.*)$/.exec(line) : null);
    const numbered = /^\s*(\d+\.)\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      const marker = bullet ? "•" : numbered![1];
      const text = bullet ? bullet[1] : numbered![2];
      const size = bodySize();
      w.need(size * 1.5);
      const top = w.y;
      w.page.drawText(marker, { x: LEFT + 4, y: top - size * 1.45 + size * 0.28, size, font: w.f.regular, color: bullet ? C.blue : C.ink });
      w.rich(text, { size, x: LEFT + 18, width: WIDTH - 18, after: size * 0.35 });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      const size = bodySize();
      const top = w.y;
      w.rich(quote[1], { size, x: LEFT + 12, width: WIDTH - 12, color: C.grey });
      w.page.drawRectangle({ x: LEFT, y: w.y + size * 0.55, width: 2, height: Math.min(top - w.y, top - BOTTOM), color: C.line });
      continue;
    }
    // A table row: the cells side by side as text ("|" lines).
    if (/^\s*\|/.test(line)) {
      if (/^\s*\|[\s|:-]+\|\s*$/.test(line)) continue; // the |---| line
      const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean);
      w.rich(cells.join("      "), { size: bodySize() - 0.4 });
      continue;
    }
    w.rich(line, { size: bodySize() });
  }
  flushPrice();
}

// The signing record (certificate), on its own last page.
function signingRecord(w: Writer, input: PdfInput) {
  w.newPage();
  w.eyebrow("CERTIFICATE");
  heading(w, "Signing record", 17, 2);
  w.gap(2);
  factRow(w, "Agreement", input.title, { labelWidth: 110 });
  factRow(w, "Agreement id", input.contractId, { mono: true, labelWidth: 110 });
  factRow(w, "Text fingerprint", `SHA-256 ${input.sha256}`, { mono: true, labelWidth: 110 });
  if (input.seal) factRow(w, "Seal certificate", `SHA-256 ${input.seal.certSha256}`, { mono: true, labelWidth: 110 });
  w.gap(8);
  w.rich("Anyone can check the text was not changed: the SHA-256 of the agreement text held by MioDio must equal the fingerprint above.", { size: 8.2, color: C.grey, after: 3 });
  if (input.seal) {
    w.rich(`This file is sealed by MioDio LLC with a digital signature over the whole file, so any PDF reader shows if it was changed after sealing. Check this file at ${input.seal.verifyUrl}`, { size: 8.2, color: C.grey, after: 3 });
  }
  w.gap(10);
  w.need(20);
  w.hline(w.y, C.ink, 0.75);
  w.gap(4);
  for (const e of input.events) {
    const rows = [
      `By: ${e.who ?? "MioDio portal (server)"}`,
      `IP address: ${e.ip ?? "not recorded"}${e.ipSource ? ` (${e.ipSource})` : ""}`,
      `Device: ${e.userAgent ?? "not recorded"}`,
    ];
    const height = rows.reduce((s, r) => s + w.measure(r, { size: 8, width: WIDTH - 130, after: 0, lineGap: 1.4 }), 0) + 16;
    w.need(height);
    const top = w.y;
    w.y = top - 4;
    w.eyebrow(e.event);
    w.rich(`${nyDate(e.at)}, ${nyTime(e.at)}`, { size: 7.8, color: C.ink, width: 120, after: 0, lineGap: 1.35 });
    w.rich(`${e.at} UTC`, { size: 6, color: C.grey, width: 120, after: 0, font: "mono", lineGap: 1.5 });
    const left = w.y;
    w.y = top - 6;
    for (const r of rows) w.rich(r, { size: 8, x: LEFT + 130, width: WIDTH - 130, after: 0, lineGap: 1.4 });
    w.y = Math.min(left, w.y) - 8;
    w.hline(w.y, C.line);
    w.gap(2);
  }
}

// ---------------------------------------------------------------------------

export async function buildDesignedPdf(input: PdfInput): Promise<PDFDocument> {
  const bytes = await loadFontBytes();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const entries = await Promise.all(
    (Object.keys(bytes) as FontName[]).map(async (name) => [name, await doc.embedFont(bytes[name], { subset: true })] as const),
  );
  const w = new Writer(doc, Object.fromEntries(entries) as Fonts);
  doc.setTitle(cleanText(input.title));
  doc.setAuthor("MioDio LLC");
  doc.setSubject(`Signed agreement ${input.contractId}`);
  doc.setProducer("MioDio portal");
  doc.setCreator("MioDio portal");

  if (input.proposal) {
    drawCover(w, input.proposal, input.signature.signedAt);
    w.newPage();
  } else {
    w.newPage();
    w.eyebrow("AGREEMENT");
    heading(w, input.title, 18, 2);
  }
  await drawBody(w, input);

  // Portal agreements: the signatures after the text.
  if (!input.proposal) {
    w.gap(16);
    w.eyebrow("SIGNATURE");
    const s = input.signature;
    await signatureBlock(w, s.drawnPng, `/s/ ${s.typedName}`,
      `Signature of ${s.typedName}, for ${input.clientCompany}. Signed electronically${s.email ? ` by ${s.email}` : ""} at ${nyTime(s.signedAt)} (consent version ${s.consentVersion}).`,
      nyDate(s.signedAt));
    if (input.countersign) {
      await signatureBlock(w, input.countersign.png, "SAMPLE (no countersignature adopted)",
        `Signed for MioDio LLC by ${input.countersign.name}, ${input.countersign.title}.`, input.countersign.date);
    }
  }
  signingRecord(w, input);

  const head = input.proposal ? `Proposal ${input.proposal.number}  |  ${input.proposal.title}` : input.title;
  drawRunning(w, input, head, !!input.proposal);
  return doc;
}
