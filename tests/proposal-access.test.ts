// The pure helpers behind the proposal link's emailed code and session
// (src/lib/agreements/proposal-access.ts).
import { describe, expect, it } from "vitest";
import {
  cleanOneTimeCode, hashOneTimeCode, hashSessionToken, isSessionToken, makeOneTimeCode, makeSessionToken, maskEmail,
} from "@/lib/agreements/proposal-access";
import { routeFor } from "@/lib/auth/route-for";

describe("one-time codes", () => {
  it("are always 6 digits", () => {
    for (let i = 0; i < 200; i++) expect(makeOneTimeCode()).toMatch(/^\d{6}$/);
  });

  it("accept typed digits with spaces, refuse anything else", () => {
    expect(cleanOneTimeCode(" 123 456 ")).toBe("123456");
    expect(cleanOneTimeCode("12345")).toBeNull();
    expect(cleanOneTimeCode("12345a")).toBeNull();
    expect(cleanOneTimeCode(null)).toBeNull();
  });

  it("hash differently per link", () => {
    const a = hashOneTimeCode("a".repeat(64), "123456");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOneTimeCode("b".repeat(64), "123456")).not.toBe(a);
  });
});

describe("session tokens", () => {
  it("are 43 URL-safe characters and hash to hex", () => {
    const token = makeSessionToken();
    expect(isSessionToken(token)).toBe(true);
    expect(isSessionToken("short")).toBe(false);
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("maskEmail", () => {
  it("hides all but the first letter of the name", () => {
    expect(maskEmail("ann@example.com")).toBe("a**@example.com");
    expect(maskEmail("a@example.com")).toBe("a**@example.com");
    expect(maskEmail("not an email")).toBe("");
    expect(maskEmail(null)).toBe("");
  });
});

describe("the link page", () => {
  it("opens for anyone: signed out, a client, or staff without two-factor", () => {
    const out = { signedIn: false, staffRole: null, aal: null, hasTwoFactor: false } as const;
    const client = { signedIn: true, staffRole: null, aal: "aal1", hasTwoFactor: false } as const;
    const staff = { signedIn: true, staffRole: "manager", aal: "aal1", hasTwoFactor: false } as const;
    for (const state of [out, client, staff]) expect(routeFor("/o/abc", state)).toBeNull();
  });
});
