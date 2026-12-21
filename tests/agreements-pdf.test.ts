// The signed agreement PDF (src/lib/agreements/pdf.ts): it opens as a PDF,
// has the text pages plus the signing-record page, takes a drawn signature,
// and never fails on characters the built-in fonts cannot draw.
import { describe, expect, it } from "vitest";
import { PDFDict, PDFDocument, PDFName, PDFPage, StandardFonts } from "pdf-lib";
import { vi } from "vitest";
import { buildSignedPdf, pdfSafe, wrap, type PdfInput } from "../src/lib/agreements/pdf";

// A real 1 x 1 pixel PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const input: PdfInput = {
  contractId: "c0ffee00-0000-4000-8000-000000000001",
  title: "MioDio Command Center Agreement",
  body: "1. WHAT YOU ARE BUYING\nA long line ".repeat(200) + "\n\nEmoji 🎉 and 漢字 are replaced.",
  sha256: "a".repeat(64),
  clientCompany: "Acme Co",
  signature: {
    typedName: "Ann Owner", method: "drawn", drawnPng: PNG, signedAt: "2026-12-12T15:00:00Z",
    email: "ann@example.test", consentVersion: "esign-2026-12-12",
  },
  events: [
    { event: "sent", at: "2026-12-12T14:00:00Z", who: null, ip: null, ipSource: null, userAgent: null },
    { event: "viewed", at: "2026-12-12T14:30:00Z", who: "ann@example.test", ip: "192.0.2.44", ipSource: "portal_signed", userAgent: "Test" },
    { event: "consented", at: "2026-12-12T15:00:00Z", who: "ann@example.test", ip: "192.0.2.44", ipSource: "portal_signed", userAgent: "Test" },
    { event: "signed", at: "2026-12-12T15:00:00Z", who: "ann@example.test", ip: "192.0.2.44", ipSource: "portal_signed", userAgent: "Test" },
  ],
};

describe("signed agreement PDF", () => {
  it("opens as a PDF with the text pages and a last signing-record page", async () => {
    const bytes = await buildSignedPdf(input);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
    expect(doc.getTitle()).toBe(input.title);
    expect(doc.getSubject()).toBe(`Signed agreement ${input.contractId}`);
  });

  it("works with a typed signature only, and with a broken drawing", async () => {
    const typed = await buildSignedPdf({ ...input, signature: { ...input.signature, method: "typed", drawnPng: null } });
    expect((await PDFDocument.load(typed)).getPageCount()).toBeGreaterThanOrEqual(2);
    const broken = await buildSignedPdf({ ...input, signature: { ...input.signature, drawnPng: "data:image/png;base64,AAAA" } });
    expect((await PDFDocument.load(broken)).getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it("replaces characters the fonts cannot draw, keeps the rest", () => {
    expect(pdfSafe("Café – “ok” 🎉\t漢")).toBe("Café – “ok” ?    ?");
  });

  it("wraps long text to the page width, cutting only words that cannot fit", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const lines = wrap("word ".repeat(100).trim(), font, 10, 200);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(font.widthOfTextAtSize(l, 10)).toBeLessThanOrEqual(200);
    expect(wrap("x".repeat(300), font, 10, 100).every((l) => font.widthOfTextAtSize(l, 10) <= 100)).toBe(true);
  });
});

describe("agreement text written in Markdown", () => {
  it("draws headings, bold words, bullets and lines without the Markdown marks", async () => {
    // Catch every piece of text drawn on the pages.
    const drawn: string[] = [];
    const spy = vi.spyOn(PDFPage.prototype, "drawText").mockImplementation(function (this: PDFPage, text: string) {
      drawn.push(text);
    });
    try {
      await buildSignedPdf({
        ...input,
        body: "# MUTUAL NDA\r\n## 1. Definitions\n**1.1 Communication.** A \"**Communication**\" is any exchange.\n- first item\n---\nEnd.",
      });
    } finally {
      spy.mockRestore();
    }
    const text = drawn.join(" ");
    expect(text).not.toContain("**");
    expect(text).not.toMatch(/(^| )#/);
    expect(text).not.toContain("---");
    expect(text).not.toContain("?"); // the Windows line end is not drawn as "?"
    expect(drawn).toContain("MUTUAL");
    expect(drawn).toContain("Communication");
    expect(drawn).toContain("•");
  });

});

describe("the designed look", () => {
  it("uses the Geist fonts, and a proposal gets a cover page and a page count in the footer", async () => {
    const drawn: string[] = [];
    const spy = vi.spyOn(PDFPage.prototype, "drawText").mockImplementation(function (this: PDFPage, text: string) {
      drawn.push(text);
    });
    let bytes: Uint8Array;
    try {
      bytes = await buildSignedPdf({
        ...input,
        body: "# Proposal MD-1001: Test\n\n## Price\n\n- AI Fibers: $100.00\n\nTotal: $100.00. Deposit due at signing: $50.00 (50%).\n\n---\n\n# Acceptance and Signature\n\nBy signing, Client accepts.",
        proposal: {
          number: "MD-1001", title: "Test", signer: { name: "Ann Owner", title: "Owner", email: "ann@example.test" },
          client: { name: "Acme Co", entity: "a Florida limited liability company" }, totalCents: 10000,
        },
      });
    } finally {
      spy.mockRestore();
    }
    // Fonts are embedded under their own names (with a subset prefix).
    const doc = await PDFDocument.load(bytes);
    const fontNames = doc.context.enumerateIndirectObjects()
      .map(([, obj]) => (obj instanceof PDFDict ? obj.get(PDFName.of("BaseFont"))?.toString() : undefined))
      .filter(Boolean);
    expect(fontNames.some((n) => /Geist/.test(n!))).toBe(true);
    // Spaced-out labels are drawn letter by letter, so look at all the text.
    const all = drawn.join("");
    expect(all).not.toContain("Page 1 of"); // the cover has no footer
    expect(all).toContain(`Page 2 of ${doc.getPageCount()}`);
    expect(drawn).toContain("$100.00");                // the total box
    expect(drawn).toContain("Acceptance");              // the acceptance page heading
  });
});

describe("deliverables grid", () => {
  it("splits 'Name: what it does' lines, and keeps other lines whole", async () => {
    const { splitItem } = await import("../src/lib/agreements/pdf-design");
    expect(splitItem("Sales: Turns notes into proposals")).toEqual({ name: "Sales", text: "Turns notes into proposals" });
    expect(splitItem("- Five-page website")).toEqual({ name: "Five-page website", text: "" });
  });

  it("draws several deliverables as numbered cards", async () => {
    const drawn: string[] = [];
    const spy = vi.spyOn(PDFPage.prototype, "drawText").mockImplementation(function (this: PDFPage, text: string) {
      drawn.push(text);
    });
    try {
      await buildSignedPdf({
        ...input,
        body: "# Proposal MD-1001: Test\n\n## Deliverables\n\nSales: Drafts proposals\nOps: Keeps schedules\n\n## Price\n\n- X: $1.00\n\nTotal: $1.00. Deposit due at signing: $0.50 (50%).",
        proposal: { number: "MD-1001", title: "Test", signer: { name: "Ann", title: null, email: null }, client: { name: "Acme", entity: null }, totalCents: 100 },
      });
    } finally {
      spy.mockRestore();
    }
    // The card numbers and the names on their own, without the colon.
    expect(drawn).toEqual(expect.arrayContaining(["1", "2", "Sales", "Ops", "Drafts"]));
    expect(drawn).not.toContain("Sales:");
  });
});
