// The price guard (src/lib/ai/price-guard.ts): an AI answer may only state
// listed catalog prices or amounts the person typed themselves.
import { describe, expect, it } from "vitest";
import { checkPrices, findAmounts } from "@/lib/ai/price-guard";

// Listed prices in the starting catalog: Clarity $1,500, MioDio Command
// Center Starter $2,500 and Full $5,000, on-site travel $1,000.
const LISTED = [150000, 250000, 500000, 100000];

describe("findAmounts", () => {
  it("reads the common ways of writing dollars", () => {
    const got = findAmounts("$1,500 or $2.5k, maybe 3,000 dollars, USD 400 and $99.50").map((a) => a.cents);
    expect(got).toEqual([150000, 250000, 300000, 40000, 9950]);
  });

  it("ignores plain numbers that are not money", () => {
    expect(findAmounts("We cut 12 hours a week across 3 people in 2026.")).toEqual([]);
  });

  it("counts $1,500 USD once", () => {
    expect(findAmounts("It is $1,500 USD.")).toHaveLength(1);
  });
});

describe("checkPrices", () => {
  it("passes listed prices", () => {
    expect(checkPrices("A Strategy Session is $1,500 and Starter is $2,500.", LISTED, "")).toEqual({ ok: true });
  });

  it("fails an invented price for a quoted offer", () => {
    const r = checkPrices("AI Fibers usually run about $3,000.", LISTED, "");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.offending.map((a) => a.text)).toEqual(["$3,000"]);
  });

  it("lets the AI repeat an amount the person typed", () => {
    expect(checkPrices("With a $7,000 budget, AI Fibers fit well.", LISTED, "my budget is about 7k dollars")).toEqual({ ok: true });
  });

  it("a plain number the person typed counts as their figure; one in the AI's answer is not a price", () => {
    expect(checkPrices("$4,000 is workable.", LISTED, "around 4000 maybe")).toEqual({ ok: true });
    expect(checkPrices("At $800 a job, two jobs cover it.", LISTED, "a gig is like 800")).toEqual({ ok: true });
    expect(checkPrices("$6,000 is workable.", LISTED, "about 6k")).toEqual({ ok: true });
    // Small counts ("12 people") never become an allowed price.
    expect(checkPrices("That is $12 a day.", LISTED, "we are 12 people").ok).toBe(false);
    expect(checkPrices("AI Fibers are $3,000.", LISTED, "around 4000 maybe").ok).toBe(false);
  });

  it("an answer with no amounts passes", () => {
    expect(checkPrices("The team will quote that after a Strategy Session.", LISTED, "")).toEqual({ ok: true });
  });
});
