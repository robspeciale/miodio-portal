// The password rule must match Supabase Auth's settings (supabase/config.jsonc).
import { describe, expect, it } from "vitest";
import { isStrongPassword } from "../src/lib/auth/password";

describe("isStrongPassword", () => {
  it("accepts 10+ characters with lower case, upper case and a number", () => {
    expect(isStrongPassword("Abcdefghi1")).toBe(true);
  });

  it("refuses anything shorter or missing a kind of character", () => {
    expect(isStrongPassword("Abcdefgh1")).toBe(false); // 9 characters
    expect(isStrongPassword("abcdefghi1")).toBe(false); // no upper case
    expect(isStrongPassword("ABCDEFGHI1")).toBe(false); // no lower case
    expect(isStrongPassword("Abcdefghij")).toBe(false); // no number
  });
});
