// Checks that a tampered or missing theme cookie can't break the page.
import { describe, expect, it } from "vitest";
import { parseTheme } from "../src/lib/theme";

describe("parseTheme", () => {
  it("keeps valid choices", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("system")).toBe("system");
  });
  it("falls back to dark for anything else", () => {
    expect(parseTheme(undefined)).toBe("dark");
    expect(parseTheme("<script>")).toBe("dark");
  });
});
