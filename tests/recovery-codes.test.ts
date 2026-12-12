// Two-factor recovery codes: making, tidying and checking them
// (src/lib/recovery/codes.ts). No database needed.
import { describe, expect, it } from "vitest";
import { CODE_COUNT, CODE_FORMAT, codeMatches, findMatch, hashCode, newCodes, normalizeCode } from "../src/lib/recovery/codes";

describe("recovery codes", () => {
  it("come in sets of 10 different codes, written xxxx-xxxx", () => {
    const codes = newCodes();
    expect(codes).toHaveLength(CODE_COUNT);
    expect(new Set(codes).size).toBe(CODE_COUNT);
    for (const code of codes) expect(code).toMatch(CODE_FORMAT);
    // Look-alike letters are never used.
    expect(codes.join("")).not.toMatch(/[ilou]/);
    // Two sets share nothing (40 random bits each).
    const other = new Set(newCodes());
    expect(codes.some((c) => other.has(c))).toBe(false);
  });

  it("use every character of the alphabet over many codes (no stuck bits)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) for (const c of newCodes()) for (const ch of c.replace("-", "")) seen.add(ch);
    expect(seen.size).toBe(32);
  });

  it("are read the way people type them", () => {
    expect(normalizeCode("K7M2-X9QD")).toBe("k7m2-x9qd");
    expect(normalizeCode(" k7m2 x9qd ")).toBe("k7m2-x9qd");
    expect(normalizeCode("k7m2x9qd")).toBe("k7m2-x9qd");
    // o is read as 0; i and l as 1.
    expect(normalizeCode("oilo-abcd")).toBe("0110-abcd");
    expect(normalizeCode("k7m2-x9q")).toBeNull();       // too short
    expect(normalizeCode("k7m2-x9qdd")).toBeNull();     // too long
    expect(normalizeCode("k7m2-x9qu")).toBeNull();      // u is not in the alphabet
    expect(normalizeCode("123456")).toBeNull();         // an authenticator code, not a recovery code
  });

  it("are stored only as a salted scrypt fingerprint", async () => {
    const [code] = newCodes();
    const a = await hashCode(code);
    const b = await hashCode(code);
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(a).not.toContain(code);
    expect(a).not.toBe(b); // each code has its own salt
    expect(await codeMatches(code, a)).toBe(true);
    expect(await codeMatches(code, b)).toBe(true);
  });

  it("match only the right code, and odd stored values never match", async () => {
    const [code, other] = newCodes();
    const stored = await hashCode(code);
    expect(await codeMatches(other, stored)).toBe(false);
    expect(await codeMatches(code, "not-a-hash")).toBe(false);
    expect(await codeMatches(code, stored.replace("scrypt$16384", "scrypt$1"))).toBe(false); // too weak to accept
    expect(await codeMatches(code, stored.replace("scrypt$16384", "scrypt$99999999"))).toBe(false); // too costly
    expect(await codeMatches(code, stored.slice(0, -4))).toBe(false); // cut short
  });

  it("finds which stored code a typed code matches", async () => {
    const codes = newCodes().slice(0, 3);
    const stored = await Promise.all(codes.map(async (c, i) => ({ id: `id-${i}`, code_hash: await hashCode(c) })));
    expect(await findMatch(codes[2], stored)).toBe("id-2");
    expect(await findMatch(normalizeCode(codes[1].toUpperCase())!, stored)).toBe("id-1");
    expect(await findMatch(newCodes()[0], stored)).toBeNull();
    expect(await findMatch(codes[0], [])).toBeNull();
  });
});
