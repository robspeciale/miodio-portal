// Who must accept the Terms before going on (src/lib/terms/rules.ts).
import { describe, expect, it } from "vitest";
import { TERMS_VERSION, termsDue } from "@/lib/terms/rules";

describe("termsDue", () => {
  it("asks everyone who never accepted any Terms", () => {
    for (const never of [undefined, null, 1, {}]) expect(termsDue(never)).toBe(true);
  });

  it("leaves people alone who accepted the current version", () => {
    expect(termsDue(TERMS_VERSION)).toBe(false);
  });

  it("asks people who accepted an older version again", () => {
    expect(termsDue("An older version")).toBe(true);
  });
});
