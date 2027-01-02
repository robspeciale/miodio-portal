// The documents signed on the proposal link page
// (src/lib/agreements/proposal-docs.ts): the NDA's blanks, the Terms, the
// acceptance words, and the one signed text with its fingerprint.
import { describe, expect, it } from "vitest";
import {
  NDA_VERSION, TERMS_EFFECTIVE, TERMS_LAST_UPDATED, TERMS_VERSION, acceptanceText, adoptionStatement, dayInNewYork, fillNda, ndaMissing, proposalText, sha256Hex, signedBundle, termsText, todayInNewYork,
  type ProposalFacts,
} from "@/lib/agreements/proposal-docs";

const facts: ProposalFacts = {
  proposalNumber: 1001,
  title: "Website rebuild",
  purpose: "A new five-page website",
  scope: "Design and build",
  deliverables: "Home page\nContact page",
  timeline: "Week 1: design",
  totalCents: 500000,
  depositPercent: 50,
  allowPayInFull: true,
  lines: [{ description: "Custom software", quantity: 1, unitPriceCents: 500000 }],
  signerName: "Ann Owner",
  signerTitle: "Owner",
  signerEmail: "ann@example.com",
  clientLegalName: "Ann Co LLC",
  clientEntity: "a Florida limited liability company",
  clientAddress: "1 Main St, Orlando, FL 32801",
};

describe("the NDA", () => {
  it("fills every blank and names the signer in the signatures part", () => {
    const nda = fillNda(facts, "2026-12-13");
    expect(nda).not.toMatch(/\[[A-Z][A-Z ,]+\]/);
    expect(nda).not.toMatch(/FILL-IN CHECKLIST/);
    expect(nda).toContain("Ann Co LLC");
    expect(nda).toContain("a Florida limited liability company");
    expect(nda).toContain("December 13, 2026");
    expect(nda).toContain("the one electronic signature of Ann Owner, Owner");
  });

  it("joins an address typed on several lines, so the bold text stays whole", () => {
    const nda = fillNda({ ...facts, clientAddress: "111 Main Street\r\n\nOrlando, FL 32801 " }, "2026-12-13");
    expect(nda).toContain("with an address at **111 Main Street, Orlando, FL 32801**, acting through");
  });

  it("refuses to fill with a blank left", () => {
    expect(() => fillNda({ ...facts, clientEntity: null }, "2026-12-13")).toThrow(/ENTITY TYPE/);
    expect(ndaMissing({ signerTitle: "", clientEntity: null, clientAddress: "x", purpose: " " }))
      .toEqual(["signerTitle", "clientEntity", "purpose"]);
    expect(ndaMissing(facts)).toEqual([]);
  });
});

describe("the Terms and the acceptance", () => {
  it("fills the Terms' dates and names its version in the acceptance", () => {
    expect(termsText()).not.toMatch(/\[date (posted|effective)\]/);
    expect(acceptanceText().join(" ")).toContain(`MioDio Terms of Service, ${TERMS_VERSION}`);
  });
});

// Runs only on GitHub, which checks a change just before it is published.
// It fails while the new Terms are a draft with no dates, so they can't go
// live that way. To fix it: set both dates in proposal-docs.ts.
describe.runIf(process.env.GITHUB_ACTIONS === "true")("before publishing", () => {
  it("has the two dates of the Terms", () => {
    expect(TERMS_EFFECTIVE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(TERMS_LAST_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("version 2.0 of the documents", () => {
  const terms = termsText();
  const nda = fillNda(facts, "2027-01-02");

  it("uses the new name, address and portal", () => {
    expect([NDA_VERSION, TERMS_VERSION]).toEqual(["2.0", "Version 2.0"]);
    for (const text of [terms, nda]) {
      expect(text).toContain("755 Monroe Rd, Unit 470067, Sanford, FL 32747");
      expect(text).not.toMatch(/Emerald Forest|pay\.miodiollc\.com|workspace/i);
    }
    expect(terms).not.toContain("Mutual");
    expect(nda).toMatch(/^# NONDISCLOSURE AGREEMENT\n/);
    expect(nda).not.toMatch(/mutual (nda|non-?disclosure)/i);
  });

  it("numbers every section once, and points only to sections that exist", () => {
    const numbers = [...terms.matchAll(/^\**(\d+\.\d+) /gm)].map((m) => m[1]);
    const chapters = [...terms.matchAll(/^## (\d+)\. /gm)].map((m) => m[1]);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(chapters).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 1)));
    for (const [, target] of terms.matchAll(/Sections? (\d+(?:\.\d+)?)/g)) {
      expect([...numbers, ...chapters]).toContain(target);
    }
  });
});

describe("the signed text", () => {
  it("holds all three documents and the acceptance, with a stable fingerprint", () => {
    const a = signedBundle(facts, "2026-12-13");
    const b = signedBundle(facts, "2026-12-13");
    expect(a.sha256).toBe(sha256Hex(a.body));
    expect(a.sha256).toBe(b.sha256);
    expect(a.body).toContain("# Proposal MD-1001: Website rebuild");
    expect(a.body).toContain("EXHIBIT A: MioDio Nondisclosure Agreement");
    expect(a.body).toContain("EXHIBIT B: MioDio Terms of Service");
    expect(a.body).toContain("# Acceptance and Signature");
    expect(a.title).toBe("Proposal MD-1001, NDA and Terms of Service");
    expect(signedBundle({ ...facts, totalCents: 1 }, "2026-12-13").sha256).not.toBe(a.sha256);
  });

  it("states the price, the deposit and pay in full", () => {
    const text = proposalText(facts);
    expect(text).toContain("- Custom software: $5,000.00");
    expect(text).toContain("Deposit due at signing: $2,500.00 (50%), or the full amount.");
  });

  it("dates by New York time", () => {
    // 03:00 UTC on Dec 14 is still Dec 13 in New York.
    expect(todayInNewYork(new Date("2026-12-14T03:00:00Z"))).toBe("2026-12-13");
  });

  it("gives a saved moment its New York day, in winter and in summer", () => {
    // 7:40 PM on Jan 1 in Florida is saved as Jan 2, 00:40 UTC.
    expect(dayInNewYork("2027-01-02T00:40:46.123+00:00")).toBe("2027-01-01");
    expect(dayInNewYork("2027-01-01T20:00:00Z")).toBe("2027-01-01");
    // Summer time is an hour closer to UTC.
    expect(dayInNewYork("2027-07-02T03:59:00Z")).toBe("2027-07-01");
    expect(dayInNewYork("2027-07-02T04:00:00Z")).toBe("2027-07-02");
  });
});

describe("MioDio's own signature", () => {
  it("authorizes the portal's address, not the old payment site", () => {
    const words = adoptionStatement("January 1, 2027");
    expect(words).toContain("app.miodiollc.com");
    expect(words).not.toContain("pay.miodiollc.com");
    expect(words).toContain("Date: January 1, 2027.");
  });
});
