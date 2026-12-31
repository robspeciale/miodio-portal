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

  it("understands how people say thousands: grand, thousand, and one unit for a whole range", () => {
    const range = "I can't say yet if $8,000 to $10,000 covers it.";
    for (const said of ["8 to 10 grand", "maybe 8 to 10 thousand", "8-10k", "$8-10k", "between 8 and 10 grand"]) {
      expect(checkPrices(range, LISTED, said), said).toEqual({ ok: true });
    }
    expect(checkPrices("A $6,000 job is a big one to lose.", LISTED, "a reroof is 6 grand")).toEqual({ ok: true });
    // Said the same way back, the first number has no unit of its own.
    expect(checkPrices("Only a fixed quote can speak to that $5-7k.", LISTED, "5-7k")).toEqual({ ok: true });
    // Other amounts still fail, and so do small numbers that are not money.
    expect(checkPrices("AI Fibers are $9,000.", LISTED, "8 to 10 grand").ok).toBe(false);
    expect(checkPrices("That is $8,000.", LISTED, "8 to 10 people").ok).toBe(false);
  });

  it("a range that starts below a thousand stays below it", () => {
    for (const said of ["My budget is $500 to $1k", "between 500 and 1 grand", "900 to 1.5k"]) {
      expect(checkPrices("AI Fibers will cost $500,000.", LISTED, said).ok, said).toBe(false);
      expect(checkPrices("AI Fibers will cost $900,000.", LISTED, said).ok, said).toBe(false);
    }
    expect(checkPrices("So $500 to $1,000.", LISTED, "My budget is $500 to $1k")).toEqual({ ok: true });
  });

  it("an invented price in everyday words is a price too", () => {
    expect(checkPrices("AI Fibers run about 3 grand.", LISTED, "").ok).toBe(false);
    expect(checkPrices("AI Fibers run about 3 thousand dollars.", LISTED, "").ok).toBe(false);
    expect(checkPrices("So about 6 grand is comfortable.", LISTED, "6 grand")).toEqual({ ok: true });
  });

  it("an answer with no amounts passes", () => {
    expect(checkPrices("The team will quote that after a Strategy Session.", LISTED, "")).toEqual({ ok: true });
  });

  it("adding up: 'up to' the person's own count times their own amount passes, when the caller allows it", () => {
    const said = "We miss ten calls a week. A typical job is $450.";
    const sum = "So that's up to $4,500 a week walking away.";
    expect(checkPrices(sum, LISTED, said, { ownMath: true })).toEqual({ ok: true });
    expect(checkPrices("That is up to about $4,500 a week.", LISTED, said, { ownMath: true })).toEqual({ ok: true });
    expect(checkPrices(sum, LISTED, "we miss 8 to 10 calls, 450 each", { ownMath: true })).toEqual({ ok: true });
    // Only for a caller that allows it (the Intake Chat).
    expect(checkPrices(sum, LISTED, said).ok).toBe(false);
  });

  it("adding up: a wrong sum, one without 'up to', and one from a single number still fail", () => {
    const said = "We miss 10 calls a week. A typical job is $450.";
    const own = { ownMath: true };
    expect(checkPrices("That's up to $5,000 a month... no, up to $18,000.", LISTED, said, own).ok).toBe(false);
    expect(checkPrices("AI Fibers are $4,500.", LISTED, said, own).ok).toBe(false);
    expect(checkPrices("You lose $4,500 a week.", LISTED, said, own).ok).toBe(false);
    // The amount itself is not a count: 450 x $450.
    expect(checkPrices("That's up to $202,500.", LISTED, "a job is 450", own).ok).toBe(false);
    expect(checkPrices("That's up to $4,500.", LISTED, "a job is $450", own).ok).toBe(false);
  });

  it("adding up: 'twenty-five' is one count, not a twenty and a five", () => {
    const own = { ownMath: true };
    const said = "We miss twenty-five calls a week, $450 a job.";
    expect(checkPrices("That's up to $11,250 a week.", LISTED, said, own)).toEqual({ ok: true });
    expect(checkPrices("That's up to $9,000 a week.", LISTED, said, own).ok).toBe(false);
    expect(checkPrices("That's up to $90,000.", LISTED, "two hundred calls at $450", own)).toEqual({ ok: true });
    expect(checkPrices("That's up to $900.", LISTED, "two hundred calls at $450", own).ok).toBe(false);
  });

  it("adding up: the count and the amount may be the same number when both were said", () => {
    const own = { ownMath: true };
    expect(checkPrices("That's up to $1,600 a week.", LISTED, "40 jobs a week, $40 a job", own)).toEqual({ ok: true });
    expect(checkPrices("That's up to $1,600.", LISTED, "each job is $40", own).ok).toBe(false);
  });
});
