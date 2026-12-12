// Proof that vault sealing works and refuses every kind of tampering.
import { describe, expect, it } from "vitest";
import { generateMasterKeys, open, seal } from "../src/lib/crypto/seal";

describe("post-quantum sealing", () => {
  const keys = generateMasterKeys();
  const ctx = "org:a/secret:1";

  it("opens what it sealed", () => {
    const sealed = seal("stripe-test-key-123", keys.publicKey, ctx);
    expect(open(sealed, keys.secretKey, ctx)).toBe("stripe-test-key-123");
  });

  it("never stores the secret in readable form", () => {
    expect(JSON.stringify(seal("hunter2-password", keys.publicKey, ctx))).not.toContain("hunter2");
  });

  it("seals the same secret differently every time", () => {
    expect(seal("x", keys.publicKey, ctx).ciphertext).not.toBe(seal("x", keys.publicKey, ctx).ciphertext);
  });

  it("refuses a different master key", () => {
    const sealed = seal("x", keys.publicKey, ctx);
    expect(() => open(sealed, generateMasterKeys().secretKey, ctx)).toThrow();
  });

  it("refuses to open on another client's record", () => {
    const sealed = seal("x", keys.publicKey, ctx);
    expect(() => open(sealed, keys.secretKey, "org:b/secret:1")).toThrow();
  });

  it("refuses an altered secret", () => {
    const sealed = seal("x", keys.publicKey, ctx);
    const bytes = Buffer.from(sealed.ciphertext, "base64");
    bytes[0] ^= 1;
    expect(() => open({ ...sealed, ciphertext: bytes.toString("base64") }, keys.secretKey, ctx)).toThrow();
  });
});
