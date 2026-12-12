// Building an agreement's text (src/lib/agreements/merge.ts and the pure
// part of src/lib/agreements/build.ts): merge fields, money, the deposit
// split, the fingerprint, and that both starting templates in the
// migration use only known merge fields.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const {
  MERGE_FIELDS, buildMergeValues, formatCents, mergeTemplate, parseDollars, quoteReference, sha256Hex, splitDeposit, unknownFields,
} = await import("../src/lib/agreements/merge");
const { prepareContract } = await import("../src/lib/agreements/build");

const quote = {
  id: "1a2b3c4d-0000-4000-8000-000000000001",
  title: "GrokBot Command Center Full",
  scope: "Set up the full command center.",
  depositPercent: 50,
  lines: [{ name: "GrokBot Command Center Full", description: null, quantity: 1, unitPriceCents: 500000 }],
};
const today = new Date("2026-12-12T15:00:00Z");

describe("money", () => {
  it("formats whole cents as dollars", () => {
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(125050)).toBe("$1,250.50");
    expect(formatCents(500000)).toBe("$5,000.00");
  });

  it("reads typed prices into cents and refuses anything else", () => {
    expect(parseDollars("1,250.5")).toBe(125050);
    expect(parseDollars("$900")).toBe(90000);
    expect(parseDollars("0.07")).toBe(7);
    for (const bad of ["", "abc", "1.234", "-5", "1e5", "99999999999"]) expect(parseDollars(bad)).toBeNull();
  });

  it("splits a deposit so deposit + balance is the total exactly", () => {
    expect(splitDeposit(500000, 50)).toEqual({ deposit: 250000, balance: 250000 });
    expect(splitDeposit(333333, 40)).toEqual({ deposit: 133333, balance: 200000 });
  });
});

describe("merging", () => {
  it("swaps every known field and refuses unknown ones", () => {
    const values = buildMergeValues(quote, "Acme Co", today);
    expect(mergeTemplate("Hi {{ client_company }}, total {{total}}", values)).toBe("Hi Acme Co, total $5,000.00");
    expect(unknownFields("{{client_company}} {{clinet_company}}")).toEqual(["clinet_company"]);
    expect(() => mergeTemplate("{{nope}}", values)).toThrow(/Unknown merge fields: nope/);
  });

  it("fills every field from the quote", () => {
    const values = buildMergeValues(quote, "Acme Co", today);
    expect(Object.keys(values).sort()).toEqual(Object.keys(MERGE_FIELDS).sort());
    expect(values).toMatchObject({
      client_company: "Acme Co",
      effective_date: "December 12, 2026",
      quote_reference: "Q-1A2B3C4D",
      deposit_percent: "50",
      deposit_amount: "$2,500.00",
      balance_amount: "$2,500.00",
      line_items: "- GrokBot Command Center Full: 1 x $5,000.00 = $5,000.00",
    });
    expect(quoteReference(quote.id)).toBe("Q-1A2B3C4D");
  });

  it("the fingerprint is SHA-256 of the UTF-8 text, as the database computes it", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("Café – ok")).toHaveLength(64);
  });

  it("prepares a contract: merged text, its fingerprint, the title without the draft note", () => {
    const prepared = prepareContract(
      { id: "t1", title: "Services Agreement (DRAFT – needs attorney review)", body: "For {{client_company}}: {{total}}" },
      quote, "Acme Co", today);
    expect(prepared).toEqual({
      templateId: "t1", title: "Services Agreement", body: "For Acme Co: $5,000.00", sha256: sha256Hex("For Acme Co: $5,000.00"),
    });
    expect(() => prepareContract({ id: "t", title: "x", body: "x" }, { ...quote, lines: [] }, "Acme", today)).toThrow();
  });

  it("both starting templates in the migration use only known fields", () => {
    const sql = readFileSync(join(__dirname, "../supabase/migrations/20261212101000_quotes_contracts_signatures.sql"), "utf8");
    const bodies = sql.split("$tpl$").filter((_, i) => i % 2 === 1);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(unknownFields(body)).toEqual([]);
      expect(body).toMatch(/DRAFT – needs attorney review/);
      expect(body).toMatch(/Florida law governs/);
    }
  });
});

describe("consent wording", () => {
  it("every consent point shown has its words, and the version is stored-safe", async () => {
    const messages = (await import("../messages/en.json")).default as unknown as
      { agreements: { consent: { points: Record<string, string> } } };
    const { CONSENT_POINTS, CONSENT_VERSION } = await import("../src/lib/agreements/consent");
    for (const p of CONSENT_POINTS) expect(messages.agreements.consent.points[p]).toBeTruthy();
    // The database accepts only this shape (signatures.consent_version).
    expect(CONSENT_VERSION).toMatch(/^[a-z0-9.-]{1,40}$/);
  });
});
