// The founding price ends by itself at 12:00 AM Eastern on March 31, 2027.
import { describe, expect, it } from "vitest";
import { currentPriceCents, foundingNote, sayableCents } from "@/lib/billing/founding";

const FULL = { list_price_cents: 1000000, founding_price_cents: 500000 };
const BEFORE = new Date("2027-03-31T03:59:59Z"), AFTER = new Date("2027-03-31T04:00:00Z");

describe("the founding price", () => {
  it("holds until the last second, in the exact approved words", () => {
    expect(currentPriceCents(FULL, BEFORE)).toBe(500000);
    expect(sayableCents(FULL, BEFORE)).toEqual([1000000, 500000]);
    expect(foundingNote(FULL, BEFORE)).toBe("Founding price: $5,000. Regular price $10,000 starts March 31, 2027.");
  });
  it("is gone from midnight on", () => {
    expect(currentPriceCents(FULL, AFTER)).toBe(1000000);
    expect(sayableCents(FULL, AFTER)).toEqual([1000000]);
    expect(foundingNote(FULL, AFTER)).toBeNull();
  });
  it("says nothing for an offer with one price", () => {
    const one = { list_price_cents: 100000, founding_price_cents: null };
    expect(currentPriceCents(one, BEFORE)).toBe(100000);
    expect(foundingNote(one, BEFORE)).toBeNull();
  });
});
